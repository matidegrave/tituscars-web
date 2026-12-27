import { NextResponse, type NextRequest } from "next/server";
import { demasiadas, dentroDelLimite, ipDe } from "@/lib/rate-limit";
import { COOKIE_EQUIPO, UN_ANIO_S, valorEquipo } from "@/lib/equipo";
import {
  COOKIE_ANUNCIO,
  COOKIE_CAMPANA,
  COOKIE_ORIGEN,
  SIETE_DIAS_S,
  VALOR_PAUTA,
  esLlegadaDePauta,
  limpiarUtm,
} from "@/lib/origen";

/**
 * Router de la web antes de renderizar. En orden:
 *
 * 0. Llegada por un anuncio (utm_medium=paid): cookies tc_origen=pauta,
 *    tc_anuncio y tc_campana por 7 días, en la respuesta y ya en ESTE request
 *    (ver marcarPauta).
 * 1. Host: en producción, los *.vercel.app redirigen a tituscars.com (mismo
 *    path y query) para no competir con el dominio en Google. Los previews de
 *    ramas (VERCEL_ENV=preview) no se tocan.
 * 1b. ?equipo=1 / ?equipo=0: marca (o desmarca) el dispositivo como del equipo
 *    (no se mide) y vuelve a la misma URL sin el parámetro.
 * 2. Barra final: se saca acá (next.config tiene skipTrailingSlashRedirect)
 *    para que una URL vieja con barra resuelva en UN solo 308 y no en dos.
 * 3. Prefijo de idioma de Tienda Nube (/us/, /es/, …): se saca y se aplican
 *    las mismas reglas.
 * 4. URLs viejas de Tienda Nube: 308 a lo equivalente acá, SIN arrastrar su
 *    query (variant, utm, page, sort_by…). /search conserva sólo ?q=. Van acá
 *    y no en next.config porque aquellos redirects pasan toda la query.
 * 5. Cualquier otra ruta que no sea de esta web: 308 a /autos (URL vieja de
 *    Tienda Nube que no está en la lista). Nunca 404.
 * 6. Si sólo cambió la barra o el prefijo: 308 a la ruta limpia.
 * 7. Fichas de auto (/autos/:slug), ver resolverFicha.
 */

const DOMINIO = "https://tituscars.com";
const IDIOMA = /^\/(us|es|en|br|pt|ar)(?=\/|$)/;

type Regla = {
  prefijo: string;
  destino: string;
  /** Conserva ?q= (la búsqueda del catálogo). */
  conQ?: boolean;
  /** Sólo la ruta exacta, no lo que cuelga de ella. */
  exacta?: boolean;
};

/** Una categoría vieja (sólo la ruta exacta) -> /autos con ese filtro. */
function categorias(nombres: string[], filtro: string): Regla[] {
  return nombres.map((n) => ({ prefijo: `/${n}`, destino: `/autos?${filtro}`, exacta: true }));
}

/** Una categoría vieja (sólo la ruta exacta) -> su página /usados/... (tanda 42). */
function aUsados(nombres: string[], pagina: string): Regla[] {
  return nombres.map((n) => ({ prefijo: `/${n}`, destino: `/usados/${pagina}`, exacta: true }));
}

const REDIRECCIONES: Regla[] = [
  // Tienda Nube
  { prefijo: "/productos", destino: "/autos" },
  { prefijo: "/search", destino: "/autos", conQ: true },
  { prefijo: "/categorias", destino: "/autos" },
  { prefijo: "/categoria", destino: "/autos" },
  { prefijo: "/comprar", destino: "/autos" },
  { prefijo: "/carrito", destino: "/autos" },
  { prefijo: "/cart", destino: "/autos" },
  { prefijo: "/checkout", destino: "/autos" },
  { prefijo: "/account", destino: "/" },
  { prefijo: "/mi-cuenta", destino: "/" },
  // Categorías de Tienda Nube -> su página /usados/... (tanda 42) si tiene
  // una; si no, el mismo filtro en /autos. Sedán y hatchback son "autos"; las
  // pick-ups, "camionetas". Singular y plural.
  ...aUsados(["camionetas", "camioneta", "pickups", "pickup", "pick-ups", "pick-up"], "camionetas"),
  ...aUsados(["suv", "suvs"], "suv"),
  ...aUsados(["utilitarios", "utilitario"], "utilitarios"),
  // /motos ya es una página propia (WEB-MOTOS1); /moto (la vieja) va ahí.
  { prefijo: "/moto", destino: "/motos", exacta: true },
  ...aUsados(["sedan", "sedanes", "hatchback", "hatchbacks"], "autos"),
  ...categorias(["usados", "autos-usados", "usado"], "condicion=usado"),
  ...categorias(["0-km", "autos-0km", "nuevos"], "condicion=0km"),
  // /0km es la ruta vieja de ESTA web (tanda 1c/3), por si quedó indexada.
  { prefijo: "/0km", destino: "/autos?condicion=0km", exacta: true },
  // Titus no compra autos: el que quiere vender va a consigna (tanda 2).
  { prefijo: "/vende-tu-auto", destino: "/consigna", exacta: true },
];

/**
 * URL absoluta en este mismo host. No se usa request.nextUrl.clone(): NextURL
 * recuerda si la URL original tenía barra final y se la vuelve a poner al
 * destino (/autos/ en vez de /autos).
 */
function urlDestino(request: NextRequest, pathname: string, search = ""): URL {
  return new URL(`${pathname}${search}`, request.url);
}

function redireccion(request: NextRequest, pathname: string): NextResponse | null {
  const regla = REDIRECCIONES.find(
    (r) => pathname === r.prefijo || (!r.exacta && pathname.startsWith(`${r.prefijo}/`))
  );
  if (!regla) return null;

  const [ruta, query] = regla.destino.split("?");
  const destino = urlDestino(request, ruta, query ? `?${query}` : "");
  const q = regla.conQ ? request.nextUrl.searchParams.get("q")?.trim() : "";
  if (q) destino.searchParams.set("q", q);
  return NextResponse.redirect(destino, 308);
}

// ─── Fichas ────────────────────────────────────────────────────────────────────
//
// - slug que existe: sigue a la página normal;
// - slug viejo (se editó el auto: cambia marca/modelo/versión/año pero no los
//   6 caracteres finales, que son el inicio del id): 308 al slug actual;
// - slug que no existe más: reescribe, con status 404, a
//   /ficha-no-disponible/<slug> ("ya no está disponible" + autos parecidos,
//   ISR). Un notFound() tirado desde la página, en cambio, sale como un
//   documento vacío que arma el cliente (pantalla en blanco sin JS). Antes el
//   slug viajaba en el header x-ficha-slug al 404 raíz, pero leer headers() en
//   un not-found hace dinámicas TODAS las páginas.

const RUTA_NO_DISPONIBLE = "/ficha-no-disponible";
const VIGENCIA_MS = 5 * 60 * 1000;
/** Un slug que no está vuelve a consultar la base sólo si la lista tiene más de esto. */
const RELEER_SI_FALTA_MS = 5 * 1000;
/** Con la base sin contestar no se reintenta (ni se esperan los 3 s) en cada ficha. */
const ESPERA_TRAS_FALLA_MS = 15 * 1000;

type AutoSlug = { id: string; slug: string; carroceria: string | null };

/** /motos para una moto, /autos para el resto (WEB-MOTOS2). */
function seccionDe(a: AutoSlug): "autos" | "motos" {
  return a.carroceria === "moto" ? "motos" : "autos";
}

// Lista de slugs vigentes en memoria por 5 min, para no sumar una consulta en
// cada visita. Si un slug no está, se vuelve a consultar antes de decidir (un
// auto recién publicado no puede dar 404), PERO como mucho una vez cada
// RELEER_SI_FALTA_MS: hasta el 27-dic-2026 cada pedido a una ficha inexistente
// era una consulta a la base (medido: 40 pedidos, 40 consultas), o sea que
// cualquiera que recorriera /autos/<lo-que-sea> le pegaba a la base de gestión
// sin tope. El 26-dic esta lista eran 1.467 de las 1.489 consultas de la web.
// Ahora son, por instancia, a lo sumo una cada 5 s. El costo: un auto publicado
// hace menos de 5 s puede dar "no disponible" si justo antes se pidió otro slug
// que no está.
// El aviso de gestión (/api/revalidate, tag "stock") NO limpia esta lista: vive
// en la memoria de cada instancia del proxy y revalidateTag no llega acá (y en
// el proxy fetch no cachea: next.tags y next.revalidate no tienen efecto). No
// hace falta para un auto nuevo ni para un slug cambiado (un slug que no está
// fuerza la consulta; el viejo lo redirige la ficha). Un auto que se baja
// puede seguir en la lista hasta 5 min: en ese rato la ficha, ya regenerada por
// el aviso, da el "ya no está disponible" de autos/[slug]/not-found.tsx.
let cache: { autos: AutoSlug[]; leido: number } | null = null;
let pidiendo: Promise<AutoSlug[] | null> | null = null;
let fallaEn = 0;

/** Null = no hay lista (base caída y nada guardado): la página resuelve sola. */
async function leerSlugs(): Promise<AutoSlug[] | null> {
  try {
    const url = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/catalogo_publico?select=id,slug,carroceria&estado=neq.senado`;
    const clave = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
    const res = await fetch(url, {
      headers: { apikey: clave, Authorization: `Bearer ${clave}` },
      cache: "no-store",
      // Con la base trabada, la ficha no espera: sigue con lo último que se supo.
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(String(res.status));
    const autos = (await res.json()) as AutoSlug[];
    cache = { autos, leido: Date.now() };
    return autos;
  } catch {
    fallaEn = Date.now();
    return cache?.autos ?? null;
  }
}

function slugsVigentes(forzar: boolean): Promise<AutoSlug[] | null> {
  const ahora = Date.now();
  if (cache && ahora - cache.leido < (forzar ? RELEER_SI_FALTA_MS : VIGENCIA_MS)) {
    return Promise.resolve(cache.autos);
  }
  if (ahora - fallaEn < ESPERA_TRAS_FALLA_MS) return Promise.resolve(cache?.autos ?? null);
  // Varios pedidos a la vez esperan la misma consulta.
  pidiendo ??= leerSlugs().finally(() => {
    pidiendo = null;
  });
  return pidiendo;
}

async function resolverFicha(
  request: NextRequest,
  seccion: "autos" | "motos",
  slug: string
): Promise<NextResponse> {
  const seguir = () => NextResponse.next({ request: { headers: request.headers } });

  let autos = await slugsVigentes(false);
  if (autos && !autos.some((a) => a.slug === slug)) autos = await slugsVigentes(true);
  // Sin datos (Supabase caído): que la página resuelva como siempre.
  if (!autos) return seguir();
  const auto = autos.find((a) => a.slug === slug);
  if (auto) {
    // Moto en /autos (links viejos, Google) o auto en /motos: 301 a su
    // sección, con la query (utm de un anuncio) intacta (WEB-MOTOS2).
    if (seccionDe(auto) !== seccion) {
      return NextResponse.redirect(
        urlDestino(request, `/${seccionDe(auto)}/${slug}`, request.nextUrl.search),
        301
      );
    }
    return seguir();
  }

  const sufijo = slug.match(/-([0-9a-f]{6})$/i)?.[1]?.toLowerCase();
  if (sufijo) {
    const candidatos = autos.filter(
      (a) => a.slug.endsWith(`-${sufijo}`) && a.id.startsWith(sufijo)
    );
    if (candidatos.length === 1) {
      const c = candidatos[0];
      return NextResponse.redirect(urlDestino(request, `/${seccionDe(c)}/${c.slug}`), 308);
    }
  }

  // Sólo letras, números y guiones: es una ruta y una clave de caché.
  const limpio = slug.toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 200) || "auto";
  return NextResponse.rewrite(urlDestino(request, `${RUTA_NO_DISPONIBLE}/${limpio}`), {
    status: 404,
    request: { headers: request.headers },
  });
}

// ─── Rutas propias ─────────────────────────────────────────────────────────────
//
// Lo que sirve esta web. Todo lo demás es una URL vieja (paso 5). Los archivos
// (con extensión: robots.txt, sitemap.xml, /brand/logo.png, /reels/x.mp4…)
// siempre pasan.
const RUTAS_PROPIAS =
  /^\/(?:$|autos(?:\/[^/]+)?$|motos(?:\/[^/]+)?$|consigna(?:\/whatsapp)?$|contacto$|financiacion$|nosotros$|links$|favoritos$|informe\/[^/]+$|usados\/[a-z0-9]+(?:-[a-z0-9]+)*$|ficha-no-disponible$|ml-callback$|api\/|_next\/|_vercel\/|\.well-known\/)/;

function esRutaPropia(pathname: string): boolean {
  return RUTAS_PROPIAS.test(pathname) || /\.[a-z0-9]+$/i.test(pathname);
}

// ─── Los crawlers en los filtros (tandas 46 y 46b) ───────────────────────────
//
// QUÉ PASÓ. El bot de Meta Ads ("meta-externalads") recorre /autos con miles de
// combinaciones de filtros (?marca=&modelo=&precio_min=&precio_max=…). Cada
// combinación es una página dinámica sin caché: consulta `catalogo_publico` y,
// como además ejecuta el JS, dispara /api/track. Medido en los logs: +25.000
// consultas y ~4.000 inserts en `web_eventos` cada 15 minutos. Eso saturó el
// proyecto de Supabase que COMPARTE con el sistema de gestión — timeouts y el
// login de gestión sin cargar. O sea: un bot de publicidad dejando sin sistema
// a la agencia.
//
// QUÉ SE CORTA: sólo /autos CON query y /api/track. Con 403, seco, antes de
// tocar la base.
//
// QUÉ QUEDA ABIERTO, a propósito: la home, las fichas (/autos/:slug), /usados/*
// y /autos SIN query. Meta tiene que poder revisar las landings de los anuncios,
// y esas son páginas contadas, no un árbol infinito.
//
// Y LA EXCEPCIÓN: si la query trae `utm_` o `fbclid` es la URL de un anuncio
// REAL —la que el bot tiene que poder revisar—, no una combinación de filtros
// que se inventó él. Esa pasa.
//
// ESTA ES LA PUERTA PARA LOS QUE NO LEEN robots.txt. A los que sí lo leen
// —Google y Bing— los frena `Disallow: /autos?` (src/app/robots.ts), y los links
// de filtros van con rel="nofollow" para no invitar a nadie a entrar.
// A QUIÉN SE LE CIERRA. Meta Ads fue el que tiró la base, pero el problema es
// de cualquiera que recorra combinaciones de filtros, así que la regla vale para
// todos (tanda 46b): los genéricos («bot», «crawler», «spider») más los que se
// vieron o se esperan por nombre.
const BOTS = [
  "meta-external",
  "meta-webindexer",
  "facebookexternalhit",
  "facebookcatalog",
  "bot",
  "crawler",
  "spider",
  "bytespider",
  "ahrefs",
  "semrush",
  "gptbot",
  "claudebot",
  "amazonbot",
  "python-requests",
  "scrapy",
];

// LA TERCERA PUERTA (23-dic-2026): un robot que no dice que lo es. Recorrió
// 85.000 combinaciones en 80 minutos y volvió a tirar la base de gestión. Ya no
// puede (los filtros se resuelven en memoria, lib/filtrar-stock.ts), pero cada
// página igual se cobra: pasado este ritmo por IP, 429. Una persona cambiando
// filtros no llega ni cerca. La cuenta es por instancia (lib/rate-limit.ts).
const FILTROS_POR_MINUTO = 40;

function frenarFiltros(request: NextRequest): Response | null {
  const { pathname, search } = request.nextUrl;
  if ((pathname !== "/autos" && pathname !== "/motos") || search.length <= 1) return null;
  const ip = ipDe(request);
  // En local (desarrollo y el e2e) todo llega de la misma IP: no se cuenta.
  if (/^(::1|127\.|::ffff:127\.)/.test(ip)) return null;
  if (dentroDelLimite(`filtros:${ip}`, FILTROS_POR_MINUTO, 60 * 1000)) return null;
  // Uno de cada 50, al log: con qué nombre se presenta (nunca la IP).
  if (Math.random() < 0.02) console.warn("[FILTROS] frenado:", request.headers.get("user-agent") ?? "sin user-agent");
  return demasiadas();
}

// ESTOS NO SE BLOQUEAN ACÁ. Los buscadores respetan robots.txt y ahí ya está el
// `Disallow: /autos?`: frenarlos con un 403 sería pegarle a los únicos crawlers
// que nos interesa tener contentos —de ellos viene el tráfico— y un 403 repetido
// es una señal fea para el ranking. Los de Google Ads van por el mismo motivo
// que Meta: son los que revisan que la landing de un anuncio exista y funcione,
// y un 403 ahí es un anuncio rechazado.
//
//   · googlebot / bingbot           — los buscadores.
//   · adsbot-google                 — revisa las landings de Google Ads.
//   · mediapartners-google          — AdSense.
//   · applebot                      — Siri y Spotlight.
//
// Van PRIMERO porque sus UA contienen «bot» y caerían en la lista de arriba.
const BOTS_PERMITIDOS = [
  "googlebot",
  "bingbot",
  "adsbot-google",
  "mediapartners-google",
  "applebot",
];

/**
 * Parámetros que delatan un anuncio real y no una combinación inventada por el
 * crawler: `utm_` y `gclid` (Google Ads) y `fbclid` (Meta). Esas URLs tienen que
 * poder revisarse.
 */
const QUERY_DE_ANUNCIO = ["utm_", "gclid", "fbclid"];

function bloquearCrawler(request: NextRequest): Response | null {
  const ua = (request.headers.get("user-agent") ?? "").toLowerCase();
  if (BOTS_PERMITIDOS.some((b) => ua.includes(b))) return null;
  if (!BOTS.some((b) => ua.includes(b))) return null;

  const { pathname, search } = request.nextUrl;
  if (pathname === "/api/track") return new Response(null, { status: 403 });
  // /motos con query es el mismo árbol de filtros (WEB-MOTOS1).
  if ((pathname === "/autos" || pathname === "/motos") && search.length > 1) {
    const q = search.toLowerCase();
    if (QUERY_DE_ANUNCIO.some((p) => q.includes(p))) return null;
    return new Response(null, { status: 403 });
  }
  return null;
}

// ─── Origen de la visita (tanda 51) ──────────────────────────────────────────
//
// Llegada por un anuncio (utm_medium=paid, lib/origen.ts): cookie
// tc_origen=pauta por 7 días. Se pone en la respuesta (sea cual sea: también
// en los 308) y además en el request que sigue a la página, porque la página
// de llegada se renderiza con las cookies del request: sin esto, el primer
// HTML saldría con el WhatsApp de portales. Una visita sin utm_medium=paid no
// la toca (ni la renueva ni la borra).
//
// Tanda 52: en la misma llegada, utm_content -> tc_anuncio y utm_campaign ->
// tc_campana (limpios, máx 60). Una llegada paga nueva los pisa (vale el
// último anuncio que tocó); si no trae alguno de los dos, queda el anterior.
//
// Legibles desde JS (oct-2026): el WhatsApp de la visita lo resuelve el
// navegador (components/linea-whatsapp.tsx) para que las páginas sean
// estáticas. Hasta esa tanda eran httpOnly: a quien todavía tiene las viejas
// se le vuelven a poner una vez, legibles (ver migrarCookies).

const COOKIES_PAUTA = [COOKIE_ORIGEN, COOKIE_ANUNCIO, COOKIE_CAMPANA];
const OPCIONES_PAUTA = {
  maxAge: SIETE_DIAS_S,
  path: "/",
  sameSite: "lax",
  secure: true,
  httpOnly: false,
} as const;

/**
 * Marca de que las cookies de pauta de este navegador ya son legibles. Sin
 * ella y con alguna cookie de pauta (de antes, httpOnly), se reponen igual
 * pero legibles. Se puede sacar cuando vencen las viejas (7 días después del
 * deploy de esta tanda).
 */
const COOKIE_LEGIBLES = "tc_pauta_js";

function migrarCookies(request: NextRequest, respuesta: NextResponse) {
  if (request.cookies.has(COOKIE_LEGIBLES)) return;
  const viejas = COOKIES_PAUTA.filter((n) => request.cookies.has(n));
  if (viejas.length === 0) return;
  for (const nombre of viejas) {
    respuesta.cookies.set(nombre, request.cookies.get(nombre)!.value, OPCIONES_PAUTA);
  }
  respuesta.cookies.set(COOKIE_LEGIBLES, "1", OPCIONES_PAUTA);
}

/** Cookies a poner en esta llegada paga (nombre -> valor), o null si no es una. */
function marcarPauta(request: NextRequest): Record<string, string> | null {
  const params = request.nextUrl.searchParams;
  if (!esLlegadaDePauta(params)) return null;
  const marcas: Record<string, string> = { [COOKIE_ORIGEN]: VALOR_PAUTA };
  const anuncio = limpiarUtm(params.get("utm_content"));
  if (anuncio) marcas[COOKIE_ANUNCIO] = anuncio;
  const campana = limpiarUtm(params.get("utm_campaign"));
  if (campana) marcas[COOKIE_CAMPANA] = campana;
  for (const [nombre, valor] of Object.entries(marcas)) request.cookies.set(nombre, valor);
  return marcas;
}

// ─── Proxy ─────────────────────────────────────────────────────────────────────

export async function proxy(request: NextRequest) {
  // El informe al consignante no lleva cookies (ni de pauta ni la migración).
  if (request.nextUrl.pathname.startsWith("/informe/")) return rutear(request);
  const marcas = marcarPauta(request);
  const respuesta = await rutear(request);
  if (respuesta instanceof NextResponse) {
    if (marcas) {
      for (const [nombre, valor] of Object.entries(marcas)) {
        respuesta.cookies.set(nombre, valor, OPCIONES_PAUTA);
      }
      respuesta.cookies.set(COOKIE_LEGIBLES, "1", OPCIONES_PAUTA);
    } else {
      migrarCookies(request, respuesta);
    }
  }
  return respuesta;
}

async function rutear(request: NextRequest): Promise<Response> {
  // 0. Los crawlers, afuera antes que nada (tandas 46 y 46b).
  const bloqueo = bloquearCrawler(request);
  if (bloqueo) return bloqueo;
  const freno = frenarFiltros(request);
  if (freno) return freno;

  // 1. *.vercel.app de producción -> tituscars.com
  const host = (request.headers.get("host") ?? "").toLowerCase();
  if (host.endsWith(".vercel.app") && process.env.VERCEL_ENV === "production") {
    return NextResponse.redirect(
      `${DOMINIO}${request.nextUrl.pathname}${request.nextUrl.search}`,
      308
    );
  }

  // 1b. Modo equipo (lib/equipo.ts): ?equipo=1 marca este dispositivo por un
  // año, ?equipo=0 la saca. Vuelve a la misma URL sin el parámetro (307: es
  // un paso técnico, no una URL que tenga que indexarse). La cookie se puede
  // leer desde el navegador para no cargar el Pixel ni mandar eventos.
  // ?equipo=1&v=luca guarda también el vendedor ("1.luca", ver lib/equipo.ts).
  const equipo = request.nextUrl.searchParams.get("equipo");
  if (equipo === "1" || equipo === "0") {
    const limpia = new URL(request.url);
    limpia.searchParams.delete("equipo");
    const vendedor = limpia.searchParams.get("v");
    limpia.searchParams.delete("v");
    const respuesta = NextResponse.redirect(limpia, 307);
    respuesta.cookies.set(COOKIE_EQUIPO, equipo === "1" ? valorEquipo(vendedor) : "0", {
      // "0" vive un rato: le avisa al navegador que borre el respaldo de localStorage.
      maxAge: equipo === "1" ? UN_ANIO_S : 300,
      path: "/",
      sameSite: "lax",
      secure: true,
      httpOnly: false,
    });
    respuesta.headers.set("Cache-Control", "no-store");
    return respuesta;
  }

  let pathname = request.nextUrl.pathname;

  // 2. Barra final (menos la raíz)
  if (pathname.length > 1 && pathname.endsWith("/")) pathname = pathname.replace(/\/+$/, "") || "/";

  // 3. Prefijo de idioma de Tienda Nube
  pathname = pathname.replace(IDIOMA, "") || "/";

  // 3b. /usados/Toyota -> /usados/toyota (las páginas para Google van en minúscula).
  if (pathname.startsWith("/usados/")) pathname = pathname.toLowerCase();

  // 4. URLs viejas
  const vieja = redireccion(request, pathname);
  if (vieja) return vieja;

  // 5. Cualquier otra ruta que no es de esta web (URLs viejas de Tienda Nube
  // que no están en la lista): 308 al catálogo, nunca 404. Va antes de
  // limpiar la barra para que /blog/ resuelva en un solo salto.
  if (!esRutaPropia(pathname)) return NextResponse.redirect(urlDestino(request, "/autos"), 308);

  // 6. Sólo cambió la barra o el prefijo: a la ruta limpia, con su query
  if (pathname !== request.nextUrl.pathname) {
    return NextResponse.redirect(urlDestino(request, pathname, request.nextUrl.search), 308);
  }

  // 7. Fichas
  const ficha = pathname.match(/^\/(autos|motos)\/([^/]+)$/);
  if (ficha) return resolverFicha(request, ficha[1] as "autos" | "motos", decodeURIComponent(ficha[2]));

  // Con las cookies del request (puede traer la de pauta recién puesta).
  return NextResponse.next({ request: { headers: request.headers } });
}

export const config = {
  // Todo menos los assets de Next (JS/CSS con hash e imágenes optimizadas) y
  // los archivos estáticos (imágenes, íconos, videos, fuentes, robots.txt,
  // sitemap.xml, manifest): no necesitan ninguna regla y cada invocación del
  // proxy se cobra. Las URLs viejas de Tienda Nube (.html y sin extensión)
  // siguen pasando por acá.
  matcher: [
    "/((?!_next/static|_next/image|.*\\.(?:png|jpe?g|gif|webp|avif|svg|ico|mp4|webm|woff2?|ttf|css|js|map|txt|xml|webmanifest)$).*)",
  ],
};
