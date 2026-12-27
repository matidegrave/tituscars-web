import { unstable_cache } from "next/cache";
import { cache } from "react";
import { REVALIDAR_STOCK_S, TAG_STOCK, supabaseStock as supabase } from "@/lib/supabase";
import type { AutoCatalogo } from "@/lib/types";
import { compararPorBaja, filtrarStock, pasaFiltros, type AutoStock } from "@/lib/filtrar-stock";
import type { Filtros, Seccion } from "@/lib/filtros";
import type { FacetRow } from "@/lib/facets";

const TABLA = "catalogo_publico";

// ─── UNA consulta para todo (auditoría 24-dic-2026) ──────────────────────────
//
// POR QUÉ. Cada función de este archivo consultaba la vista por su cuenta
// (facets, años, conteo, destacados, bajas, similares, resumen del footer…) y
// en producción el caché de datos casi no las retenía: el 24-dic la web hacía
// 2.000-6.000 consultas por hora a `catalogo_publico` para ~105 autos, en la
// base que comparte con gestión y el CRM. Y sin timeout: cuando la base se
// trababa, /links, /autos y /motos colgaban hasta los 300 s.
//
// AHORA. Se trae la vista ENTERA (~0,6 MB) en una sola consulta y todo lo demás
// se calcula en memoria sobre ese arreglo. Dos fuentes del mismo dato:
//
// - "isr": `stockCacheado`, caché de datos de Next con el tag "stock". La usan
//   las páginas estáticas (home, fichas, /usados, /nosotros, sitemap) para que
//   el aviso de gestión (/api/revalidate) las regenere en el momento.
// - "rapida": la misma lista guardada en la memoria de cada instancia por
//   VIGENCIA_MEMORIA_MS. La usan las rutas dinámicas (/autos, /motos y sus
//   APIs, el footer), las que puede martillar un robot: la base recibe a lo
//   sumo una consulta por instancia por minuto, retenga o no el caché de
//   datos. Un cambio en gestión tarda hasta un minuto en verse en el listado
//   (menos si el aviso cae en el mismo proceso: ver `mem`); la ficha, en el
//   momento.
//
// En las dos: timeout de TIMEOUT_MS y, si la base falla, lo último que se supo
// (stale-if-error), sin volver a esperar el timeout por ESPERA_TRAS_FALLA_MS.
// Si no hay nada guardado, la página da error en vez de quedar colgada. Ojo:
// de una estática que venció por un aviso de gestión Next NO sirve la versión
// anterior, da 500 (medido el 27-dic-2026). Por eso el aviso VENCE la memoria
// en vez de borrarla: tiene que seguir ahí para cuando la base no contesta.
//
// Los señados no se muestran en la web (ni catálogo, ni home, ni ficha, ni
// sitemap): la consulta los excluye con .neq("estado", "senado").

const TIMEOUT_MS = 6000;
const VIGENCIA_MEMORIA_MS = 60 * 1000;

export type Fuente = "isr" | "rapida";

// La memoria vive en globalThis, no en una variable del módulo: Next arma una
// copia de este archivo por cada ruta (la de /api/revalidate no es la de
// /autos), así que con una variable suelta el aviso de gestión tocaba SU
// copia y el listado seguía con la vieja hasta vencer el minuto (medido el
// 24-dic-2026). Así, todas las rutas del mismo proceso comparten una sola.
type Memoria = {
  datos: { autos: AutoStock[]; leido: number } | null;
  pidiendo: Promise<AutoStock[]> | null;
  /** Cuándo falló la base por última vez (0 = nunca). */
  fallaEn: number;
};
const raiz = globalThis as typeof globalThis & { __titusStock?: Memoria };
const mem: Memoria = (raiz.__titusStock ??= { datos: null, pidiendo: null, fallaEn: 0 });

/** Con la base sin contestar no se vuelve a esperar el timeout en cada lectura. */
const ESPERA_TRAS_FALLA_MS = 15 * 1000;

function recordar(autos: AutoStock[]): AutoStock[] {
  mem.datos = { autos, leido: Date.now() };
  return autos;
}

/** La vista entera, más nuevos primero. Tira error si la base no contesta en TIMEOUT_MS. */
async function leerStock(): Promise<AutoStock[]> {
  const { data, error } = await supabase
    .from(TABLA)
    .select("*")
    .neq("estado", "senado")
    .order("fecha_ingreso", { ascending: false })
    .abortSignal(AbortSignal.timeout(TIMEOUT_MS));
  if (error || !data) throw new Error(`catalogo_publico: ${error?.message ?? "sin datos"}`);
  return data as AutoStock[];
}

// Un error NO queda en el caché: unstable_cache sólo guarda lo que vuelve bien.
const stockCacheado = unstable_cache(leerStock, ["stock-completo-v1"], {
  tags: [TAG_STOCK],
  revalidate: REVALIDAR_STOCK_S,
});

function siFalla(e: unknown): AutoStock[] {
  console.error("[STOCK] la base no contestó:", e instanceof Error ? e.message : e);
  mem.fallaEn = Date.now();
  if (mem.datos) return mem.datos.autos;
  throw e;
}

/**
 * La base acaba de fallar: por ESPERA_TRAS_FALLA_MS no se la vuelve a consultar.
 * Una ficha lee el stock más de una vez (metadata, auto, similares) y cada
 * lectura esperaba su propio timeout (12 s medidos). Sigue lo último que se
 * supo o, si no hay nada, el error sale enseguida. Null = consultar normalmente.
 */
function trasUnaFalla(): Promise<AutoStock[]> | null {
  if (Date.now() - mem.fallaEn >= ESPERA_TRAS_FALLA_MS) return null;
  return mem.datos
    ? Promise.resolve(mem.datos.autos)
    : Promise.reject(new Error("catalogo_publico: la base no contestó hace instantes"));
}

// Una página estática armada con stock viejo (la base no contestó) quedaba
// guardada como buena hasta el próximo aviso de gestión o 1 h: un auto dado de
// baja justo en ese momento seguía con su ficha (medido el 27-dic-2026). Leer
// esto durante el armado le baja la vigencia a ESA página a PAGINA_VIEJA_S: en
// Next vale el revalidate más corto de todo lo que la página leyó.
const PAGINA_VIEJA_S = 60;
const marcarPaginaVieja = unstable_cache(async () => Date.now(), ["stock-viejo-v1"], {
  revalidate: PAGINA_VIEJA_S,
});

async function conStockViejo(autos: AutoStock[] | Promise<AutoStock[]>): Promise<AutoStock[]> {
  const viejo = await autos;
  try {
    await marcarPaginaVieja();
  } catch {
    // Sin la marca la página dura lo de siempre; el stock viejo sale igual.
  }
  return viejo;
}

async function stockIsr(): Promise<AutoStock[]> {
  const espera = trasUnaFalla();
  if (espera) return conStockViejo(espera);
  try {
    return recordar(await stockCacheado());
  } catch (e) {
    return conStockViejo(siFalla(e));
  }
}

function stockRapido(): Promise<AutoStock[]> {
  if (mem.datos && Date.now() - mem.datos.leido < VIGENCIA_MEMORIA_MS) return Promise.resolve(mem.datos.autos);
  // Con la base caída no se reintenta en cada visita.
  const espera = trasUnaFalla();
  if (espera) return espera;
  // Varias visitas a la vez esperan el mismo pedido.
  mem.pidiendo ??= stockCacheado()
    .then(recordar, siFalla)
    .finally(() => {
      mem.pidiendo = null;
    });
  return mem.pidiendo;
}

/** El stock entero (sin señados), más nuevos primero. */
export function getStock(fuente: Fuente = "isr"): Promise<AutoStock[]> {
  return fuente === "rapida" ? stockRapido() : stockIsr();
}

/**
 * El aviso de gestión llega a UN proceso: en ése, el listado no espera el
 * minuto (la memoria es una sola para todas sus rutas, ver `mem`). Los demás
 * procesos siguen con la suya hasta que vence. La memoria se VENCE, no se
 * borra: la próxima lectura va a la base y, si la base no contesta, sigue lo
 * último que se supo.
 */
export function vencerStockEnMemoria(): void {
  if (mem.datos) mem.datos.leido = 0;
  mem.fallaEn = 0;
}

// Autos y motos (WEB-MOTOS1): /autos y los carruseles de autos de la home
// muestran todo menos carroceria = 'moto' (la carrocería vacía cuenta como
// auto); /motos y el bloque Motos de la home, sólo esas. El sitemap y los
// favoritos traen las dos; cada ficha vive en su sección (/autos o /motos).
const esMoto = (a: AutoCatalogo) => a.carroceria === "moto";

/** El stock recortado a la sección (autos: sin motos; motos: sólo motos). */
function deSeccion<T extends AutoCatalogo>(autos: readonly T[], seccion: Seccion | undefined): T[] {
  return autos.filter((a) => esMoto(a) === (seccion === "motos"));
}

const porIngreso = (a: AutoCatalogo, b: AutoCatalogo) =>
  (b.fecha_ingreso ?? "").localeCompare(a.fecha_ingreso ?? "");

export async function getTotalEnStock(seccion?: Seccion): Promise<number> {
  return deSeccion(await getStock(), seccion).length;
}

export interface AutoParaSitemap {
  slug: string;
  carroceria: string | null;
  actualizado_en: string;
}

/** Slug + fecha de actualización de cada auto, para el sitemap (tanda 7). */
export async function getAutosParaSitemap(): Promise<AutoParaSitemap[]> {
  return (await getStock()).map(({ slug, carroceria, actualizado_en }) => ({ slug, carroceria, actualizado_en }));
}

export async function getDestacados(limite = 8): Promise<AutoCatalogo[]> {
  const autos = deSeccion(await getStock(), "autos");
  // Los impulsados (excepción manual de dirección) entran a Destacados y van
  // primero; después, el orden de siempre.
  const destacados = autos
    .filter((a) => a.destacado_web || a.impulsado)
    .sort((a, b) => Number(!!b.impulsado) - Number(!!a.impulsado) || porIngreso(a, b));
  return (destacados.length > 0 ? destacados : autos).slice(0, limite);
}

/** Lo último que ingresó de la sección (por defecto, autos: sin motos). */
export async function getUltimosIngresos(
  limite = 12,
  seccion?: Seccion,
  fuente: Fuente = "isr"
): Promise<AutoCatalogo[]> {
  return deSeccion(await getStock(fuente), seccion).slice(0, limite);
}

export async function getAnios(seccion?: Seccion, fuente: Fuente = "isr"): Promise<number[]> {
  const set = new Set(deSeccion(await getStock(fuente), seccion).map((a) => a.anio));
  return Array.from(set).sort((a, b) => b - a);
}

export interface ResultadoCatalogo {
  autos: AutoCatalogo[];
  total: number;
}

/** Cuántos autos dan estos filtros (botón "Ver N autos" del panel del celu). */
export async function contarAutos(filtros: Filtros, fuente: Fuente = "rapida"): Promise<number> {
  return (await getStock(fuente)).filter((a) => pasaFiltros(a, filtros)).length;
}

export async function getAutosPaginados(filtros: Filtros, fuente: Fuente = "isr"): Promise<ResultadoCatalogo> {
  return filtrarStock(await getStock(fuente), filtros);
}

/** Autos (sin motos) con baja de precio reciente, la baja más reciente primero (home, tanda 47). */
export async function getAutosConBaja(limite = 8): Promise<AutoCatalogo[]> {
  return deSeccion(await getStock(), "autos")
    .filter((a) => a.precio_anterior != null)
    .sort(compararPorBaja)
    .slice(0, limite);
}

export async function getFacetsBase(seccion?: Seccion, fuente: Fuente = "isr"): Promise<FacetRow[]> {
  return deSeccion(await getStock(fuente), seccion).map(({ marca, modelo, combustible, transmision, carroceria }) => ({
    marca,
    modelo,
    combustible,
    transmision,
    carroceria,
  }));
}

// cache(): generateMetadata y la página de la ficha piden el mismo auto en la
// misma request; así se busca una sola vez.
export const getAutoPorSlug = cache(async (slug: string): Promise<AutoCatalogo | null> => {
  return (await getStock()).find((a) => a.slug === slug) ?? null;
});

/**
 * Slug actual de un auto a partir de un slug viejo. El slug se arma con
 * marca + modelo + versión + año + los primeros 6 caracteres del id, así que
 * si se edita el auto cambia todo menos ese sufijo: se busca el auto cuyo slug
 * termina igual y cuyo id empieza con él. Solo si hay exactamente uno.
 */
export const getSlugActualPorSufijo = cache(async (slugViejo: string): Promise<string | null> => {
  const sufijo = slugViejo.match(/-([0-9a-f]{6})$/i)?.[1]?.toLowerCase();
  if (!sufijo) return null;
  const candidatos = (await getStock()).filter(
    (a) => a.slug.endsWith(`-${sufijo}`) && String(a.id).startsWith(sufijo)
  );
  return candidatos.length === 1 ? candidatos[0].slug : null;
});

function aSlug(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Autos para ofrecer en el 404 de una ficha (auto vendido o despublicado). El
 * auto ya no está en la vista, así que no hay precio para comparar: la marca
 * y el modelo se sacan del slug viejo. Primero mismo modelo, después misma
 * marca y, si no alcanza, los últimos ingresos.
 */
export async function getSimilaresParaSlug(slugViejo: string, limite = 4): Promise<AutoCatalogo[]> {
  const autos = await getStock();
  const slug = aSlug(slugViejo);
  const deLaMarca = autos.filter((a) => slug.startsWith(`${aSlug(a.marca)}-`));
  const delModelo = deLaMarca.filter((a) => slug.startsWith(`${aSlug(a.marca)}-${aSlug(a.modelo)}-`));

  const resultado: AutoCatalogo[] = [];
  for (const auto of [...delModelo, ...deLaMarca, ...autos]) {
    if (resultado.length >= limite) break;
    if (!resultado.some((r) => r.id === auto.id)) resultado.push(auto);
  }
  return resultado;
}

/** Misma marca; después (autos) misma carrocería; después lo último que entró. */
export async function getSimilares(auto: AutoCatalogo, limite = 4): Promise<AutoCatalogo[]> {
  // Una moto ofrece motos; un auto, autos (nunca se mezclan).
  const seccion: Seccion = esMoto(auto) ? "motos" : "autos";
  const otros = deSeccion(await getStock(), seccion).filter((a) => a.id !== auto.id);
  const porCarroceria =
    seccion === "autos" && auto.carroceria ? otros.filter((a) => a.carroceria === auto.carroceria) : [];

  const resultado: AutoCatalogo[] = [];
  for (const item of [...otros.filter((a) => a.marca === auto.marca), ...porCarroceria, ...otros]) {
    if (resultado.length >= limite) break;
    if (!resultado.some((r) => r.id === item.id)) resultado.push(item);
  }
  return resultado;
}

/** Autos en stock (no señados) con esos ids, para /favoritos. Sin los textos largos. */
export async function getAutosPorIds(ids: string[]): Promise<AutoCatalogo[]> {
  if (ids.length === 0) return [];
  const buscados = new Set(ids);
  return (await getStock("rapida"))
    .filter((a) => buscados.has(a.id))
    .map((a) => ({
      ...a,
      fotos: null,
      publicacion_texto: null,
      descripcion_items: null,
      descripcion_extra: null,
    }));
}

/** Lo justo de cada auto en stock para las páginas /usados (conteos, textos, sitemap y links). */
export interface AutoResumen {
  slug: string;
  marca: string;
  modelo: string;
  anio: number;
  carroceria: AutoCatalogo["carroceria"];
  transmision: AutoCatalogo["transmision"];
  combustible: AutoCatalogo["combustible"];
  condicion: AutoCatalogo["condicion"];
  precio_ars: number;
  actualizado_en: string;
}

// El footer lo usa en TODAS las páginas, las dinámicas incluidas: por defecto
// sale de la memoria (un minuto de atraso en los links del footer no importa).
// /usados y el sitemap piden "isr".
export async function getResumenStock(fuente: Fuente = "rapida"): Promise<AutoResumen[]> {
  return (await getStock(fuente)).map(
    ({ slug, marca, modelo, anio, carroceria, transmision, combustible, condicion, precio_ars, actualizado_en }) => ({
      slug,
      marca,
      modelo,
      anio,
      carroceria,
      transmision,
      combustible,
      condicion,
      precio_ars,
      actualizado_en,
    })
  );
}
