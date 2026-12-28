// E2E del catálogo: buscar, ordenar y filtrar en /autos tiene que cambiar los
// resultados SIN recargar, con y sin las cookies de pauta y de equipo.
//
// Por qué existe: el 14-oct /autos pasó a ser estática (caché por combinación
// de filtros con un rewrite del proxy) y el router de Next empezó a reusar la
// página al cambiar la query: buscar "focus" u ordenar por mayor precio
// cambiaba la URL pero no los resultados hasta recargar.
//
// Uso (contra el build local, nunca contra tituscars.com):
//   npm run build && npx next start -p 3011
//   npm run test:e2e                      (BASE=http://localhost:3011 por defecto)
// Navegadores: WebKit con un iPhone y Chromium de compu. Si faltan:
//   npx playwright-core install webkit chromium
// /api/track se intercepta (no se registra nada).
//
// También cubre (regla 15-oct: proxy, /autos, caché/ISR/revalidate o links de
// WhatsApp no van a main sin este test completo):
//  - home, ficha, /autos y /usados/hasta-15-millones cargan y TODOS sus links de
//    venta van al número que corresponde: pauta + "(ref: V5)" con las cookies
//    de pauta, portales sin ref sin cookies o en modo equipo.
//  - llegada por anuncio (?utm_medium=paid&utm_content=<ID de Meta>) sin
//    cookies previas: el proxy las pone y el link sale con pauta + V5. Sólo en
//    Chromium: las cookies del proxy son Secure y WebKit no las guarda por
//    http://localhost (en WebKit lo cubren las cookies puestas a mano).
//  - POST /api/revalidate: 401 sin secreto o con uno incorrecto; con el
//    correcto 200 y la ficha (ISR) se regenera. Necesita REVALIDATE_SECRET igual
//    en `next start` y en el test (uno de prueba, NUNCA el de producción); sin
//    la variable ese caso se saltea y avisa.
//  - /informe/[token] (informe al consignante): estados sin datos, noindex, OG
//    genérico, sin caché ni cookies ni Pixel, y no embebible (DENY).
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, devices, webkit } from "playwright-core";

const BASE = process.env.BASE ?? "http://localhost:3011";
const PAUTA = "5493515303712";
const PORTALES = process.env.NEXT_PUBLIC_WHATSAPP ?? "5493513283316";
const ANUNCIO = "120251367706090443"; // public.anuncios_ref -> V5 (activo; W1 se pausó el 22-oct)

const ESCENARIOS = {
  "sin cookies": [],
  "pauta (tc_origen + tc_anuncio)": [
    { name: "tc_origen", value: "pauta" },
    { name: "tc_anuncio", value: ANUNCIO },
    { name: "tc_pauta_js", value: "1" },
  ],
  "equipo (tc_equipo)": [{ name: "tc_equipo", value: "1" }],
};

const NAVEGADORES = {
  "iPhone (WebKit)": { tipo: webkit, opciones: devices["iPhone 13"], buscador: "#filtro-busqueda-celu" },
  "compu (Chromium)": { tipo: chromium, opciones: { viewport: { width: 1366, height: 900 } }, buscador: null },
};

/** Las primeras fichas del listado (lo que se ve). */
const fichas = (page) =>
  page.$$eval('main a[href^="/autos/"]', (as) =>
    [...new Set(as.map((a) => a.getAttribute("href")))].slice(0, 6).join(",")
  );

/** Qué se busca: una marca con stock de sobra (era "focus" y se vendieron todos). */
const BUSCADO = "fiat";

for (const [nombreNav, nav] of Object.entries(NAVEGADORES)) {
  for (const [nombre, cookies] of Object.entries(ESCENARIOS)) {
    test(`/autos navega sin recargar — ${nombreNav}, ${nombre}`, async () => {
      const browser = await nav.tipo.launch();
      try {
        const ctx = await browser.newContext(nav.opciones);
        await ctx.addCookies(cookies.map((c) => ({ ...c, url: BASE })));
        await ctx.route("**/api/track", (r) => r.fulfill({ status: 204 }));
        const page = await ctx.newPage();
        const referencia = await ctx.newPage();

        // Lo que muestra la URL cargada de cero: los resultados correctos.
        const esperado = async (url) => {
          await referencia.goto(url);
          await referencia.waitForLoadState("networkidle");
          return fichas(referencia);
        };
        // Después de navegar (sin recargar), tiene que verse lo mismo.
        const verificar = async (paso, parteUrl) => {
          await page.waitForURL((u) => u.search.includes(parteUrl), { timeout: 10_000 });
          await page.waitForLoadState("networkidle");
          await page.waitForTimeout(500);
          const url = page.url();
          assert.equal(await fichas(page), await esperado(url), `${paso}: ${url} no muestra sus resultados`);
        };
        const aCatalogo = async () => {
          await page.goto(`${BASE}/autos`);
          await page.waitForLoadState("networkidle");
        };

        // 1. Buscador de la página
        await aCatalogo();
        const buscador = page.locator(nav.buscador ?? 'form[role="search"] input[name="q"]:visible').first();
        await buscador.fill(BUSCADO);
        await buscador.press("Enter");
        await verificar(`buscar '${BUSCADO}'`, `q=${BUSCADO}`);
        assert.match(await fichas(page), new RegExp(BUSCADO), `buscar '${BUSCADO}' no trajo ninguno`);

        // 1b. Lupa del header (tanda 50) desde otra página (en /autos la lupa
        // sólo lleva el foco al buscador de la página).
        await page.goto(`${BASE}/contacto`);
        await page.waitForLoadState("networkidle");
        const lupa = page.locator('summary[aria-label="Buscar autos"]:visible').first();
        assert.ok(await lupa.count(), "no se ve la lupa del header en /contacto");
        await lupa.click();
        const enHeader = page.locator('details[open] input[name="q"]').first();
        await enHeader.fill(BUSCADO);
        await enHeader.press("Enter");
        await verificar(`lupa del header '${BUSCADO}'`, `q=${BUSCADO}`);

        // 2. Orden: mayor precio
        await aCatalogo();
        await page.locator('select[name="orden"]:visible').first().selectOption("precio_desc");
        await verificar("orden mayor precio", "orden=precio_desc");

        // 3. Filtro (pestaña de condición)
        await aCatalogo();
        await page.locator('a[href^="/autos?condicion=0km"]:visible').first().click();
        await verificar("filtro 0km", "condicion=0km");
      } finally {
        await browser.close();
      }
    });
  }
}

// Venta esperada por escenario: número y ref del mensaje.
const VENTA = {
  "sin cookies": { numero: PORTALES, ref: null },
  "pauta (tc_origen + tc_anuncio)": { numero: PAUTA, ref: "V5" },
  "equipo (tc_equipo)": { numero: PORTALES, ref: null },
};

/** Links de venta de la página ya hidratada: [{numero, texto}] (sin los de consignas). */
async function linksVenta(page) {
  await page.waitForLoadState("networkidle");
  // El número de pauta y la ref se ponen al hidratar (components/linea-whatsapp.tsx):
  // esperar la hidratación de verdad, no un tiempo fijo. Con el servidor cargado
  // WebKit a veces hidrata después de networkidle + 800 ms, y el test leía el
  // HTML estático (portales) o el replaceState tardío del router le cortaba el
  // goto siguiente ("interrupted by another navigation", 15 y 16-oct).
  await page.waitForFunction(() => window.__TITUS_HIDRATO === true, null, { timeout: 15_000 });
  await page.waitForLoadState("networkidle"); // /api/anuncios-ref (V5)
  await page.waitForTimeout(300);
  const hrefs = await page.$$eval('a[href*="wa.me/"]', (as) => as.map((a) => a.href));
  return hrefs
    .map((h) => {
      const u = new URL(h);
      return { numero: u.pathname.replace("/", ""), texto: u.searchParams.get("text") ?? "" };
    })
    .filter((l) => !/consignar/i.test(l.texto));
}

function verificarVenta(links, esperado, pagina) {
  assert.ok(links.length > 0, `${pagina}: no hay links de WhatsApp de venta`);
  for (const l of links) {
    assert.equal(l.numero, esperado.numero, `${pagina}: link a ${l.numero} ("${l.texto.slice(0, 60)}")`);
    if (esperado.ref) {
      assert.ok(l.texto.endsWith(`(ref: ${esperado.ref})`), `${pagina}: sin "(ref: ${esperado.ref})": "${l.texto}"`);
    } else {
      assert.doesNotMatch(l.texto, /\(ref: /, `${pagina}: ref de más: "${l.texto}"`);
    }
  }
}

/** Una ficha publicada (la primera del catálogo). */
async function unaFicha() {
  const html = await (await fetch(`${BASE}/autos`)).text();
  const slug = html.match(/href="(\/autos\/[^"?#]+)"/)?.[1];
  assert.ok(slug, "no encontré ninguna ficha en /autos");
  return slug;
}

const PAGINAS = ["/", "/autos", "/motos", "/usados/hasta-15-millones"];

test("/autos: los impulsados salen primero en el orden por defecto", async (t) => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return t.skip("sin NEXT_PUBLIC_SUPABASE_URL/ANON_KEY en el entorno del test");
  const res = await fetch(`${url}/rest/v1/catalogo_publico?select=slug&impulsado=eq.true&estado=neq.senado`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
  });
  assert.equal(res.status, 200, "consulta de impulsados");
  const impulsados = new Set((await res.json()).map((a) => `/autos/${a.slug}`));
  if (impulsados.size === 0) return t.skip("no hay autos impulsados en la vista");
  const html = await (await fetch(`${BASE}/autos`)).text();
  const slugs = [...new Set([...html.matchAll(/href="(\/autos\/[^"?#]+)"/g)].map((m) => m[1]))];
  const primeros = slugs.slice(0, impulsados.size);
  assert.deepEqual(new Set(primeros), impulsados, `primeros de /autos: ${primeros.join(", ")}`);
});

for (const [nombreNav, nav] of Object.entries(NAVEGADORES)) {
  for (const [nombre, cookies] of Object.entries(ESCENARIOS)) {
    test(`páginas y WhatsApp de venta — ${nombreNav}, ${nombre}`, async () => {
      const ficha = await unaFicha();
      const browser = await nav.tipo.launch();
      try {
        const ctx = await browser.newContext(nav.opciones);
        await ctx.addCookies(cookies.map((c) => ({ ...c, url: BASE })));
        await ctx.route("**/api/track", (r) => r.fulfill({ status: 204 }));
        const page = await ctx.newPage();
        for (const ruta of [...PAGINAS, ficha]) {
          const res = await page.goto(`${BASE}${ruta}`);
          assert.equal(res?.status(), 200, `${ruta}: status ${res?.status()}`);
          if (ruta === ficha || ruta.startsWith("/usados")) {
            assert.ok(await page.locator("h1").count(), `${ruta}: sin <h1>`);
          }
          if (ruta.startsWith("/usados")) {
            assert.ok(await page.locator('main a[href^="/autos/"]').count(), `${ruta}: sin autos listados`);
          }
          verificarVenta(await linksVenta(page), VENTA[nombre], ruta);
        }
      } finally {
        await browser.close();
      }
    });
  }
}

test("llegada por anuncio (utm_medium=paid + ID de Meta) — compu (Chromium)", async () => {
  const ficha = await unaFicha();
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    await ctx.route("**/api/track", (r) => r.fulfill({ status: 204 }));
    const page = await ctx.newPage();
    // Entra por la ficha (lo típico de un anuncio) y después recorre el sitio.
    await page.goto(`${BASE}${ficha}?utm_source=ig&utm_medium=paid&utm_content=${ANUNCIO}`);
    verificarVenta(await linksVenta(page), { numero: PAUTA, ref: "V5" }, `${ficha} (llegada)`);
    for (const ruta of PAGINAS) {
      await page.goto(`${BASE}${ruta}`);
      verificarVenta(await linksVenta(page), { numero: PAUTA, ref: "V5" }, `${ruta} (después de la llegada)`);
    }
  } finally {
    await browser.close();
  }
});

test("POST /api/revalidate: secreto y regeneración de la ficha", async (t) => {
  const post = (headers = {}) =>
    fetch(`${BASE}/api/revalidate`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ dominio: "E2E", motivo: "test e2e" }),
    });
  assert.equal((await post()).status, 401, "sin header tiene que dar 401");
  assert.equal((await post({ "x-revalidate-secret": "incorrecto" })).status, 401, "secreto incorrecto: 401");
  assert.equal((await fetch(`${BASE}/api/revalidate`)).status, 405, "GET: 405");

  const secreto = process.env.REVALIDATE_SECRET;
  if (!secreto) {
    t.skip("sin REVALIDATE_SECRET: no se prueba el 200 ni la regeneración");
    return;
  }
  const ficha = await unaFicha();
  const cache = async () => (await fetch(`${BASE}${ficha}`)).headers.get("x-nextjs-cache");
  await cache();
  assert.equal(await cache(), "HIT", `${ficha}: la ficha no sale del caché (ISR)`);
  assert.equal((await post({ "x-revalidate-secret": secreto })).status, 200, "secreto correcto: 200");
  assert.notEqual(await cache(), "HIT", `${ficha}: después del aviso sigue el HTML viejo`);
  assert.equal(await cache(), "HIT", `${ficha}: no volvió al caché después de regenerarse`);
  // El aviso también vacía el stock en memoria del listado (lib/autos.ts): /autos
  // lo vuelve a leer y tiene que seguir listando.
  assert.match(await (await fetch(`${BASE}/autos`)).text(), /href="\/autos\/[^"?#]+"/, "/autos quedó sin fichas después del aviso");
});

// ─── Seguridad (16-oct) ─────────────────────────────────────────────────────

test("headers de seguridad en páginas y API", async () => {
  const ficha = await unaFicha();
  for (const ruta of ["/", "/autos", ficha, "/usados/hasta-15-millones", "/api/version"]) {
    const h = (await fetch(`${BASE}${ruta}`)).headers;
    assert.equal(h.get("x-content-type-options"), "nosniff", `${ruta}: X-Content-Type-Options`);
    assert.equal(h.get("referrer-policy"), "strict-origin-when-cross-origin", `${ruta}: Referrer-Policy`);
    assert.equal(h.get("x-frame-options"), "DENY", `${ruta}: X-Frame-Options`);
    assert.match(h.get("strict-transport-security") ?? "", /max-age=\d{7,}/, `${ruta}: HSTS`);
    assert.match(h.get("content-security-policy-report-only") ?? "", /frame-ancestors 'none'/, `${ruta}: frame-ancestors`);
  }
});

// Cada caso usa su propia IP (x-real-ip): en Vercel ese header lo pone la
// plataforma; acá sirve para no mezclar la cuenta con los otros tests.
const ipDePrueba = () => `198.51.100.${Math.floor(Math.random() * 250) + 1}`;

test("rate limit de /api/track: 30 por minuto por IP", async () => {
  const ip = ipDePrueba();
  const estados = [];
  // Cuerpo con tipo inválido: el endpoint lo ignora (no registra ni simula nada).
  for (let i = 0; i < 31; i++) {
    const r = await fetch(`${BASE}/api/track`, { method: "POST", headers: { "x-real-ip": ip }, body: "{}" });
    estados.push(r.status);
  }
  assert.deepEqual(estados.slice(0, 30), Array(30).fill(204), "los primeros 30 tienen que entrar");
  assert.equal(estados[30], 429, "el 31 tiene que dar 429");
});

test("rate limit del formulario 'Te lo buscamos': 3 cada 10 min por IP", async () => {
  const ip = ipDePrueba();
  const estados = [];
  // Honeypot lleno: el servidor responde ok sin guardar (ni simular) nada.
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`${BASE}/api/busqueda-a-medida`, {
      method: "POST",
      headers: { "x-real-ip": ip, "content-type": "application/json" },
      body: JSON.stringify({ web: "bot" }),
    });
    estados.push(r.status);
  }
  assert.deepEqual(estados, [200, 200, 200, 429]);
  // El tope de 5 por hora no se prueba acá (haría falta esperar 10 min).
});

test("formulario 'Te lo buscamos': rechaza campos largos o desconocidos", async () => {
  const enviar = (cuerpo) =>
    fetch(`${BASE}/api/busqueda-a-medida`, {
      method: "POST",
      headers: { "x-real-ip": ipDePrueba(), "content-type": "application/json" },
      body: JSON.stringify(cuerpo),
    });
  assert.equal((await enviar({ observaciones: "x".repeat(1001) })).status, 400, "observaciones > 1000");
  assert.equal((await enviar({ modelos_buscados: "x".repeat(301) })).status, 400, "modelos_buscados > 300");
  assert.equal((await enviar({ datos: { inventado: "x" } })).status, 400, "clave desconocida en datos");
  assert.equal((await enviar({ origen: "otro" })).status, 400, "origen desconocido");
  assert.equal((await enviar("x".repeat(9000))).status, 400, "cuerpo > 8 KB");
});

// ─── Proxy (src/proxy.ts): bots, cookies de pauta y fichas que no existen ────

test("proxy: bloqueo de bots (tanda 46)", async () => {
  const ficha = await unaFicha();
  const pedir = (ruta, ua, metodo = "GET") =>
    fetch(`${BASE}${ruta}`, { method: metodo, redirect: "manual", headers: { "user-agent": ua } }).then((r) => r.status);
  const META = "meta-externalads/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)";
  const GOOGLE = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
  const PERSONA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
  assert.equal(await pedir("/autos?q=focus", META), 403, "bot en /autos con filtros: 403");
  assert.equal(await pedir("/api/track", META, "POST"), 403, "bot en /api/track: 403");
  assert.equal(await pedir("/autos", META), 200, "bot en /autos sin query: abierto");
  assert.equal(await pedir("/autos?utm_source=fb&utm_medium=paid", META), 200, "URL de anuncio: abierta");
  assert.equal(await pedir(ficha, META), 200, "bot en una ficha: abierta");
  assert.equal(await pedir("/", META), 200, "bot en la home: abierta");
  assert.equal(await pedir("/autos?q=focus", GOOGLE), 200, "Googlebot no se bloquea");
  assert.equal(await pedir("/autos?q=focus", PERSONA), 200, "una persona no se bloquea");
  assert.equal(await pedir("/motos?cc=300-599", META), 403, "bot en /motos con filtros: 403");
  assert.equal(await pedir("/motos", META), 200, "bot en /motos sin query: abierto");
});

test("proxy: tope de combinaciones de filtros por IP (23-dic)", async () => {
  const ip = `203.0.113.${1 + Math.floor(Math.random() * 250)}`;
  const pedir = (ruta) => fetch(`${BASE}${ruta}`, { headers: { "x-real-ip": ip, "user-agent": "Mozilla/5.0" } }).then(async (r) => (await r.arrayBuffer(), r.status));
  const estados = [];
  for (let i = 0; i < 45; i++) estados.push(await pedir(`/autos?km_max=${100000 + i}`));
  assert.deepEqual([...new Set(estados.slice(0, 40))], [200]);
  assert.deepEqual([...new Set(estados.slice(40))], [429]);
  assert.equal(await pedir("/autos"), 200, "el catálogo sin filtros nunca se frena");
});

test("proxy: cookies de pauta en la llegada por anuncio", async () => {
  const r = await fetch(`${BASE}/?utm_source=ig&utm_medium=paid&utm_content=${ANUNCIO}&utm_campaign=prueba`, {
    redirect: "manual",
  });
  assert.equal(r.status, 200);
  const cookies = r.headers.getSetCookie();
  const de = (nombre) => cookies.find((c) => c.startsWith(`${nombre}=`)) ?? "";
  assert.match(de("tc_origen"), /^tc_origen=pauta;/, "tc_origen=pauta");
  assert.match(de("tc_anuncio"), new RegExp(`^tc_anuncio=${ANUNCIO};`), "tc_anuncio = ID del anuncio");
  assert.match(de("tc_campana"), /^tc_campana=prueba;/, "tc_campana");
  for (const n of ["tc_origen", "tc_anuncio", "tc_campana"]) {
    assert.doesNotMatch(de(n), /HttpOnly/i, `${n} tiene que ser legible desde JS`);
    assert.match(de(n), /Secure/i, `${n} Secure`);
    assert.match(de(n), /SameSite=lax/i, `${n} SameSite=Lax`);
    assert.match(de(n), /Max-Age=604800/i, `${n} 7 días`);
  }
  // Sin utm_medium=paid no toca nada.
  const sin = await fetch(`${BASE}/?utm_source=ig&fbclid=abc`, { redirect: "manual" });
  assert.equal(sin.headers.getSetCookie().filter((c) => /^tc_(origen|anuncio|campana)=/.test(c)).length, 0);
});

test("proxy: ficha que no existe da 404 y /autos no se cachea", async () => {
  const r = await fetch(`${BASE}/autos/no-existe-este-auto-2001-zzzzzz`, { redirect: "manual" });
  assert.equal(r.status, 404, "ficha inexistente: 404");
  // /autos es dinámica (lee la query): nunca sale del caché de páginas.
  const a = await fetch(`${BASE}/autos?q=focus`);
  assert.notEqual(a.headers.get("x-nextjs-cache"), "HIT", "/autos?q=… no puede salir del caché de páginas");
  assert.match(a.headers.get("cache-control") ?? "", /no-store|private|max-age=0/, "/autos: sin caché compartida");
});

// Tanda chica (27-dic): una ficha que no está ya no consulta la base en cada
// pedido (como mucho una vez cada 5 s por instancia; antes, una por pedido). Lo
// que se ve desde afuera: una tanda de fichas inexistentes sigue dando el 404
// de "no disponible" y, justo después, una ficha real y el listado andan igual.
test("proxy: una tanda de fichas inexistentes no rompe las fichas reales", async () => {
  const tanda = await Promise.all(
    Array.from({ length: 24 }, (_, i) =>
      fetch(`${BASE}/${i % 2 ? "motos" : "autos"}/no-existe-tanda-${i}-2001-zzzzz${i % 10}`, { redirect: "manual" })
    )
  );
  tanda.forEach((r, i) => assert.equal(r.status, 404, `ficha inexistente N.º ${i}: ${r.status}`));
  const ficha = await unaFicha();
  assert.equal((await fetch(`${BASE}${ficha}`, { redirect: "manual" })).status, 200, `${ficha}: la ficha real dejó de andar`);
  // La misma ficha inexistente, repetida: siempre 404, nunca un error.
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`${BASE}/autos/no-existe-este-auto-2001-zzzzzz`, { redirect: "manual" });
    assert.equal(r.status, 404, "ficha inexistente repetida: 404");
  }
});

// ─── /informe/[token]: informe al consignante (Bloque 3 de gestión) ──────────
// Sin informes enviados en la base de pruebas, se cubre lo que no depende de
// los datos: estados sin datos, noindex, OG genérico, sin caché, sin cookies,
// sin Pixel ni marco del sitio, y que sigue sin poder embeberse (DENY).

test("informe: token inválido o inexistente, sin marco, sin caché ni cookies, no embebible", async () => {
  const NO_ENCONTRADO = "No encontramos este informe.";
  for (const ruta of ["/informe/no-es-un-token", `/informe/${"0".repeat(36)}`]) {
    // Con utm de pauta: igual no tiene que poner ninguna cookie.
    const r = await fetch(`${BASE}${ruta}?utm_source=ig&utm_medium=paid&utm_content=${ANUNCIO}`, {
      redirect: "manual",
    });
    assert.equal(r.status, 200, `${ruta}: status`);
    const html = await r.text();
    assert.ok(html.includes(NO_ENCONTRADO), `${ruta}: "no encontramos este informe"`);
    assert.doesNotMatch(html, /token inv[aá]lido/i, `${ruta}: sin texto técnico`);
    assert.match(html, /<meta name="robots" content="noindex, nofollow"/, `${ruta}: noindex`);
    assert.match(html, /<meta property="og:title" content="Informe de publicación — Titus Cars"/, `${ruta}: OG genérico`);
    assert.doesNotMatch(html, /fbevents|connect\.facebook|facebook\.com\/tr/, `${ruta}: sin Pixel`);
    assert.doesNotMatch(html, /<header|<footer/, `${ruta}: sin el marco del sitio`);
    assert.equal(r.headers.getSetCookie().length, 0, `${ruta}: sin cookies`);
    const cc = r.headers.get("cache-control") ?? "";
    assert.match(cc, /private/, `${ruta}: Cache-Control private`);
    assert.match(cc, /no-store/, `${ruta}: Cache-Control no-store`);
    assert.equal(r.headers.get("x-frame-options"), "DENY", `${ruta}: X-Frame-Options DENY`);
    assert.match(r.headers.get("content-security-policy-report-only") ?? "", /frame-ancestors 'none'/, `${ruta}: frame-ancestors 'none'`);
  }
  // /informe sin token no es una ruta: al catálogo, como cualquier URL vieja.
  assert.equal((await fetch(`${BASE}/informe/`, { redirect: "manual" })).status, 308);
  // robots.txt NO bloquea /informe/ (la previsualización de WhatsApp lo respeta
  // y sin leer la página no hay OG ni se lee el noindex); /autos? sigue fuera.
  const robots = await (await fetch(`${BASE}/robots.txt`)).text();
  assert.doesNotMatch(robots, /informe/, "robots.txt: sin Disallow de /informe/");
  assert.match(robots, /Disallow: \/autos\?/, "robots.txt: /autos? sigue fuera");
});

test("informe: los robots de previsualización leen el OG genérico y el noindex", async () => {
  const ROBOTS = {
    WhatsApp: "WhatsApp/2.23.20.0",
    Facebook: "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    Googlebot: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  };
  for (const [nombre, ua] of Object.entries(ROBOTS)) {
    const r = await fetch(`${BASE}/informe/${"0".repeat(36)}`, { redirect: "manual", headers: { "user-agent": ua } });
    assert.equal(r.status, 200, `${nombre}: status`);
    const html = await r.text();
    const og = html.match(/<meta property="og:title" content="([^"]*)"/)?.[1];
    assert.equal(og, "Informe de publicación — Titus Cars", `${nombre}: og:title genérico`);
    assert.doesNotMatch(html, /og:image" content="[^"]*storage\/v1/, `${nombre}: sin foto del auto en el OG`);
    assert.match(html, /<meta name="robots" content="noindex, nofollow"/, `${nombre}: noindex`);
  }
});

test("informe: en el iPhone no tiene scroll horizontal ni errores de consola", async () => {
  const navegador = await webkit.launch();
  try {
    const pagina = await (await navegador.newContext(devices["iPhone 13"])).newPage();
    const errores = [];
    pagina.on("console", (m) => m.type() === "error" && errores.push(m.text()));
    pagina.on("pageerror", (e) => errores.push(String(e)));
    await pagina.goto(`${BASE}/informe/${"0".repeat(36)}`, { waitUntil: "networkidle" });
    const m = await pagina.evaluate(() => ({
      ancho: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      guardado: localStorage.length + sessionStorage.length,
      cookies: document.cookie,
    }));
    assert.equal(m.ancho, 0, "sin scroll horizontal");
    assert.equal(m.guardado, 0, "sin localStorage ni sessionStorage");
    assert.equal(m.cookies, "", "sin cookies");
    assert.deepEqual(errores, [], "sin errores en consola");
  } finally {
    await navegador.close();
  }
});

// ─── /informe/preview: vista previa embebida en el ERP (contrato cerrado) ────
// Contrato: docs/informe-tanda-pagina-publica.md del repo de gestión. El ERP
// se simula con una página servida por Playwright (route, no sale a internet)
// en el origen exacto del ERP. Chromium no deja que una página https pública
// cargue http://localhost en un iframe, así que la web también va por un
// origen https inventado (WEB_PRUEBA, .test: no existe) que Playwright
// responde con este build. Nada sale a internet ni a tituscars.com.
const WEB_PRUEBA = "https://web.tituscars-prueba.test";

const ORIGENES_ERP = ["https://softwaretitus.vercel.app", "https://tituscars.vercel.app"];
const PREVIEW = "titus.informe.preview.";
const FRAME_ANCESTORS = `frame-ancestors ${ORIGENES_ERP.join(" ")}`;

// Datos INVENTADOS con la forma de informe_publico().datos (sin interno).
const DATOS_PRUEBA = {
  version: 1,
  generado_el: "2026-10-14",
  vehiculo: "Renault Duster Confort 1.6 4x2",
  anio: 2014,
  km: 76632,
  dominio: "AA000AA",
  tipo: "programado",
  numero: 4,
  periodo: { desde: "2026-09-30", hasta: "2026-10-14", dias_publicables: 15, dias_fuera: 0, recortado: false },
  dias_publicado: 53,
  precio: { actual: 14500000, moneda: "ARS", cambios_periodo: [], sin_cambios_desde: "desde que lo publicamos" },
  numeros: {
    visitas_total: 221,
    visitas_ml: 40,
    visitas_catalogo: 181,
    personas_catalogo: 170,
    consultas_total: 6,
    conversion: 2.7,
    favoritos: 3,
    compartidos: 1,
  },
  ml_hasta: "2026-10-12",
  serie: [10, 4, 10, 9, 18, 21, 16, 16, 22, 22, 16, 19, 20, 8, 10].map((v, i) => ({
    fecha: i === 0 ? "2026-09-30" : `2026-10-${String(i).padStart(2, "0")}`,
    visitas_catalogo: v,
    visitas_ml: i < 13 ? 0 : null,
    consultas_catalogo: [1, 0, 0, 0, 0, 2, 0, 1, 1, 1, 0, 0, 0, 0, 0][i],
  })),
  origen: [
    { fuente: "Instagram", visitas: 122 },
    { fuente: "Directo / guardado", visitas: 62 },
  ],
  segmento: {
    banda: "$12.000.000 a $17.000.000",
    n: 16,
    p25: 63,
    mediana: 113,
    p75: 198,
    posicion: "cuarto superior",
    conversion_mediana: 3.4,
  },
  youtube: { views_acumuladas: 900, views_periodo: 120 },
  portales: [
    { nombre: "Mercado Libre" },
    { nombre: "tituscars.com" },
    { nombre: "De Ruedas" },
    { nombre: "Clasificados La Voz" },
    { nombre: "Facebook Marketplace" },
  ],
};
const datosMsg = (datos = DATOS_PRUEBA, resumen = "La publicación tiene muy buena exposición.") => ({
  tipo: `${PREVIEW}datos`,
  version: 1,
  informe: { datos, resumen },
});

/** Un "ERP" en `origen` con un iframe a `ruta` de este build. */
async function abrirEnErp(contexto, origen, ruta = "/informe/preview") {
  await contexto.route(`${WEB_PRUEBA}/**`, async (r) =>
    r.fulfill({ response: await r.fetch({ url: r.request().url().replace(WEB_PRUEBA, BASE) }) })
  );
  const pagina = await contexto.newPage();
  await pagina.route(`${origen}/panel`, (r) =>
    r.fulfill({
      contentType: "text/html",
      body: `<!doctype html><body style="margin:0">
<iframe id="f" src="${WEB_PRUEBA}${ruta}" style="border:0;width:390px;height:2400px"></iframe>
<script>
  window.recibidos = [];
  addEventListener("message", (e) => {
    if (e.source === document.getElementById("f").contentWindow) recibidos.push({ origen: e.origin, data: e.data });
  });
  window.mandar = (m) => document.getElementById("f").contentWindow.postMessage(m, ${JSON.stringify(WEB_PRUEBA)});
</script></body>`,
    })
  );
  await pagina.goto(`${origen}/panel`);
  return pagina;
}

const recibidos = (pagina) => pagina.evaluate(() => window.recibidos);
async function esperarMensaje(pagina, tipo, desde = 0) {
  await pagina.waitForFunction(
    ([t, d]) => window.recibidos.slice(d).some((m) => m.data?.tipo === t),
    [tipo, desde],
    { timeout: 10_000 }
  );
  return (await recibidos(pagina)).slice(desde).find((m) => m.data?.tipo === tipo);
}

test("informe preview: headers (sólo esa ruta se puede embeber, y sólo desde el ERP)", async () => {
  const r = await fetch(`${BASE}/informe/preview`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("x-frame-options"), null, "preview: sin X-Frame-Options");
  assert.equal(r.headers.get("content-security-policy"), FRAME_ANCESTORS, "preview: CSP aplicada = frame-ancestors del ERP");
  assert.doesNotMatch(
    r.headers.get("content-security-policy-report-only") ?? "",
    /frame-ancestors/,
    "preview: el Report-Only no lo contradice"
  );
  const cc = r.headers.get("cache-control") ?? "";
  assert.match(cc, /private/);
  assert.match(cc, /no-store/);
  assert.match(await r.text(), /<meta name="robots" content="noindex, nofollow"/, "preview: noindex");
  for (const ruta of ["/informe/abc", `/informe/${"0".repeat(36)}`, "/informe/previewx", "/", "/autos"]) {
    const h = (await fetch(`${BASE}${ruta}`, { redirect: "manual" })).headers;
    assert.equal(h.get("x-frame-options"), "DENY", `${ruta}: X-Frame-Options DENY`);
    assert.equal(h.get("content-security-policy"), null, `${ruta}: sin la CSP de la vista previa`);
    assert.match(h.get("content-security-policy-report-only") ?? "", /frame-ancestors 'none'/, `${ruta}: frame-ancestors 'none'`);
  }
});

test("informe preview: el ERP la embebe, valida mensajes y nunca queda en blanco", async () => {
  const navegador = await chromium.launch();
  try {
    const contexto = await navegador.newContext({ viewport: { width: 390, height: 900 }, hasTouch: true });
    for (const origen of ORIGENES_ERP) {
      const erp = await abrirEnErp(contexto, origen);
      const marco = erp.frameLocator("#f");
      // lista, una vez, desde el origen real de la web.
      const lista = await esperarMensaje(erp, `${PREVIEW}lista`);
      assert.deepEqual(lista.data, { tipo: `${PREVIEW}lista`, version: 1 });
      assert.equal(lista.origen, WEB_PRUEBA);

      // datos válidos -> InformeVista + renderizado.
      let n = (await recibidos(erp)).length;
      await erp.evaluate((m) => window.mandar(m), datosMsg());
      const ok = await esperarMensaje(erp, `${PREVIEW}renderizado`, n);
      assert.deepEqual(ok.data, { tipo: `${PREVIEW}renderizado`, version: 1 });
      assert.equal(await marco.locator("h1").innerText(), DATOS_PRUEBA.vehiculo, `${origen}: dibuja el informe`);
      assert.ok((await marco.locator("body").innerText()).includes("muy buena exposición"));
      assert.equal(
        await marco.locator('[data-testid="como-leer"] p').first().innerText(),
        "Las visitas y consultas de arriba salen de Mercado Libre y de nuestro catálogo, que son los dos canales " +
          "que informan estadísticas. De Ruedas, Clasificados La Voz y Facebook Marketplace no las publican: tu auto " +
          "está publicado ahí también, pero esas visitas no se pueden contar. En la realidad, el auto se vio más " +
          "veces de las que figuran acá.",
        "cómo leer estos números"
      );

      // Cada datos reemplaza al anterior (el chico edita el resumen).
      n = (await recibidos(erp)).length;
      await erp.evaluate((m) => window.mandar(m), datosMsg(DATOS_PRUEBA, "Resumen editado por el chico."));
      await esperarMensaje(erp, `${PREVIEW}renderizado`, n);
      assert.ok((await marco.locator("body").innerText()).includes("Resumen editado por el chico."));
      assert.equal((await recibidos(erp)).filter((m) => m.data?.tipo === `${PREVIEW}lista`).length, 1, "lista una sola vez");
      await erp.close();
    }

    // Mensajes fuera del contrato: error visible + error al ERP.
    const erp = await abrirEnErp(contexto, ORIGENES_ERP[0]);
    const marco = erp.frameLocator("#f");
    await esperarMensaje(erp, `${PREVIEW}lista`);
    const sinVersion = { ...DATOS_PRUEBA };
    delete sinVersion.version;
    const CASOS = [
      [{ tipo: "x", version: 1 }, /tipo de mensaje inesperado/],
      [{ ...datosMsg(), version: 2 }, /versión de contrato no soportada/],
      ["texto suelto", /no es un objeto/],
      [datosMsg({ ...DATOS_PRUEBA, interno: { motivos: ["x"] } }), /datos\.interno no puede llegar a la vista previa/],
      [datosMsg(sinVersion), /informe\.datos\.version/],
      [datosMsg({ ...DATOS_PRUEBA, serie: "x" }), /informe\.datos\.serie/],
      [datosMsg({ ...DATOS_PRUEBA, periodo: { hasta: "2026-10-14" } }), /informe\.datos\.periodo\.desde/],
      [{ ...datosMsg(), informe: { datos: DATOS_PRUEBA, resumen: 3 } }, /informe\.resumen/],
    ];
    for (const [msg, motivo] of CASOS) {
      const n = (await recibidos(erp)).length;
      await erp.evaluate((m) => window.mandar(m), msg);
      const error = await esperarMensaje(erp, `${PREVIEW}error`, n);
      assert.match(error.data.motivo, motivo, `motivo al ERP: ${JSON.stringify(msg).slice(0, 60)}`);
      assert.equal(error.data.version, 1);
      const recuadro = marco.locator('[data-testid="preview-error"]');
      assert.ok(await recuadro.isVisible(), "error visible");
      assert.match(await recuadro.innerText(), /Vista previa no disponible/);
      assert.match(await recuadro.innerText(), motivo);
    }
    // «Cómo leer» nombra sólo los portales que este auto tiene (nunca afirma uno que no lista).
    let m = (await recibidos(erp)).length;
    const dosPortales = DATOS_PRUEBA.portales.filter((p) => p.nombre !== "Facebook Marketplace");
    await erp.evaluate((x) => window.mandar(x), datosMsg({ ...DATOS_PRUEBA, portales: dosPortales }));
    await esperarMensaje(erp, `${PREVIEW}renderizado`, m);
    assert.match(
      await marco.locator('[data-testid="como-leer"] p').first().innerText(),
      /\. De Ruedas y Clasificados La Voz no las publican: tu auto está publicado ahí también/
    );
    m = (await recibidos(erp)).length;
    const sinPortales = DATOS_PRUEBA.portales.filter((p) => !["De Ruedas", "Clasificados La Voz", "Facebook Marketplace"].includes(p.nombre));
    await erp.evaluate((x) => window.mandar(x), datosMsg({ ...DATOS_PRUEBA, portales: sinPortales }));
    await esperarMensaje(erp, `${PREVIEW}renderizado`, m);
    assert.equal(
      await marco.locator('[data-testid="como-leer"] p').first().innerText(),
      "Las visitas y consultas de arriba salen de Mercado Libre y de nuestro catálogo, que son los dos canales " +
        "que informan estadísticas.",
      "sin esos portales, no se nombra ninguno"
    );

    // Un datos válido después de un error vuelve a dibujar.
    const n = (await recibidos(erp)).length;
    await erp.evaluate((m) => window.mandar(m), datosMsg());
    await esperarMensaje(erp, `${PREVIEW}renderizado`, n);
    assert.equal(await marco.locator("h1").innerText(), DATOS_PRUEBA.vehiculo);

    // El gráfico se arrastra con el dedo (touch real por CDP): el día va en el
    // renglón fijo de arriba; sin día, sólo las visitas de la ficha.
    const cdp = await contexto.newCDPSession(erp);
    // A la vista antes de medir: «Cómo leer estos números» agrandó la tarjeta de arriba y el gráfico
    // quedaba fuera de la pantalla (el toque caía en el vacío).
    await marco.locator('[data-testid="grafico-dias"]').scrollIntoViewIfNeeded();
    const zona = await marco.locator('[data-testid="grafico-dias"]').boundingBox();
    const xDia = (i) => zona.x + ((i + 0.5) / DATOS_PRUEBA.serie.length) * zona.width;
    const toque = (type, x) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: zona.y + 20 }] });
    const lectura = marco.locator('[data-testid="lectura-dia"]');
    assert.equal(await lectura.innerText(), "En el período: 221 visitas", "sin día: sólo las visitas de la ficha");
    await toque("touchStart", xDia(2));
    assert.equal(await lectura.innerText(), "02/10 — 10 visitas", "toque en el espacio vacío sobre la barra");
    for (let i = 2; i <= 5; i++) await toque("touchMove", xDia(i));
    await toque("touchEnd");
    assert.equal(await lectura.innerText(), "05/10 — 21 visitas · 2 consultas por WhatsApp", "queda el último día");
  } finally {
    await navegador.close();
  }
});

test("informe preview: no se embebe desde otro origen; la del cliente no se embebe nunca", async () => {
  const navegador = await chromium.launch();
  try {
    const contexto = await navegador.newContext();
    // Otro sitio, y el ERP local (sólo vale en `next dev`, nunca en producción).
    for (const [origen, ruta] of [
      ["https://otro-sitio.example", "/informe/preview"],
      ["http://localhost:3000", "/informe/preview"],
      [ORIGENES_ERP[0], `/informe/${"0".repeat(36)}`],
    ]) {
      const pagina = await abrirEnErp(contexto, origen, ruta);
      await pagina.waitForTimeout(2500);
      assert.deepEqual(await recibidos(pagina), [], `${origen} -> ${ruta}: no carga (sin lista)`);
      const marco = pagina.frames().find((f) => f !== pagina.mainFrame());
      const texto = await marco?.evaluate(() => document.body?.innerText ?? "").catch(() => "");
      assert.ok(!/Esperando los datos|No encontramos este informe/.test(texto ?? ""), `${origen} -> ${ruta}: bloqueado`);
      await pagina.close();
    }
  } finally {
    await navegador.close();
  }
});

test("informe preview: abierta suelta, a los 10 s muestra el error", async () => {
  const navegador = await chromium.launch();
  try {
    const pagina = await navegador.newPage();
    const consola = [];
    pagina.on("console", (m) => m.type() === "error" && consola.push(m.text()));
    await pagina.goto(`${BASE}/informe/preview`);
    assert.ok(await pagina.locator('[data-testid="preview-esperando"]').isVisible(), "mientras espera, no en blanco");
    const recuadro = pagina.locator('[data-testid="preview-error"]');
    await recuadro.waitFor({ timeout: 12_000 });
    assert.match(await recuadro.innerText(), /Vista previa no disponible[\s\S]*no llegaron los datos de la vista previa/);
    assert.ok(
      consola.some((c) => c.includes("no llegaron los datos")),
      "también en consola"
    );
  } finally {
    await navegador.close();
  }
});

// ─── /motos (WEB-MOTOS1) ─────────────────────────────────────────────────────
// Las motos salen de /autos y viven en /motos, con filtro de cilindrada. Las
// motos esperadas salen de la vista (catalogo_publico, carroceria = 'moto').

async function motosDeLaVista(t) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    t.skip("sin NEXT_PUBLIC_SUPABASE_URL/ANON_KEY en el entorno del test");
    return null;
  }
  const res = await fetch(
    `${url}/rest/v1/catalogo_publico?select=slug,marca,modelo,anio,cilindrada&carroceria=eq.moto&estado=neq.senado`,
    { headers: { apikey: key, Authorization: `Bearer ${key}` } }
  );
  assert.equal(res.status, 200, "consulta de motos");
  const motos = await res.json();
  if (motos.length === 0) {
    t.skip("no hay motos en la vista");
    return null;
  }
  return motos;
}

// Fichas de autos (/autos/…) y de motos (/motos/…, WEB-MOTOS2).
const slugsDe = (html) => new Set([...html.matchAll(/href="\/(?:autos|motos)\/([^"?#]+)"/g)].map((m) => m[1]));

test("/motos: lista las motos con su cilindrada y /autos no las muestra", async (t) => {
  const motos = await motosDeLaVista(t);
  if (!motos) return;
  const r = await fetch(`${BASE}/motos`);
  assert.equal(r.status, 200, "/motos: 200");
  const html = await r.text();
  assert.match(html, /<title>Motos usadas en Córdoba \| Titus Cars<\/title>/, "title de /motos");
  assert.match(html, /<link rel="canonical" href="https:\/\/tituscars\.com\/motos"/, "canónico /motos");
  const enMotos = slugsDe(html);
  for (const m of motos) {
    assert.ok(enMotos.has(m.slug), `/motos no lista ${m.slug}`);
    if (m.cilindrada) assert.ok(html.includes(`${m.cilindrada} cc`), `/motos no muestra "${m.cilindrada} cc"`);
  }
  for (const s of enMotos) assert.ok(motos.some((x) => x.slug === s), `/motos lista algo que no es moto: ${s}`);

  // /autos (y filtrando por la marca de una moto): ninguna moto.
  for (const ruta of ["/autos", ...motos.map((m) => `/autos?marca=${encodeURIComponent(m.marca)}`)]) {
    const enAutos = slugsDe(await (await fetch(`${BASE}${ruta}`)).text());
    for (const m of motos) assert.ok(!enAutos.has(m.slug), `${ruta} muestra la moto ${m.slug}`);
  }
});

test("/motos: el filtro de cilindrada recorta por rango", async (t) => {
  const motos = await motosDeLaVista(t);
  if (!motos) return;
  const RANGOS = { "hasta-150": [0, 150], "151-299": [151, 299], "300-599": [300, 599], "600-mas": [600, 1e9] };
  for (const [cc, [min, max]] of Object.entries(RANGOS)) {
    const slugs = slugsDe(await (await fetch(`${BASE}/motos?cc=${cc}`)).text());
    for (const m of motos) {
      const entra = m.cilindrada != null && m.cilindrada >= min && m.cilindrada <= max;
      assert.equal(slugs.has(m.slug), entra, `/motos?cc=${cc}: ${m.slug} (${m.cilindrada} cc) ${entra ? "falta" : "sobra"}`);
    }
  }
});

test("/motos: redirecciones (/moto, carroceria=moto, buscar 'moto')", async () => {
  const destino = async (ruta) => {
    const r = await fetch(`${BASE}${ruta}`, { redirect: "manual" });
    const u = new URL(r.headers.get("location") ?? "/", BASE);
    return { status: r.status, location: `${u.pathname}${u.search}` };
  };
  assert.deepEqual(await destino("/moto"), { status: 308, location: "/motos" }, "/moto vieja -> /motos");
  const c = await destino("/autos?carroceria=moto&condicion=usado");
  assert.ok([307, 308].includes(c.status), `/autos?carroceria=moto: status ${c.status}`);
  assert.equal(c.location, "/motos?condicion=usado", "/autos?carroceria=moto -> /motos con el resto");
  const q = await destino("/autos?q=moto");
  assert.ok([307, 308].includes(q.status), `/autos?q=moto: status ${q.status}`);
  assert.equal(q.location, "/motos", "buscar 'moto' -> /motos");
});

test("/motos: ficha de moto con cilindrada y WhatsApp «me interesa la moto»", async (t) => {
  const motos = await motosDeLaVista(t);
  if (!motos) return;
  const m = motos[0];
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    await ctx.route("**/api/track", (r) => r.fulfill({ status: 204 }));
    const page = await ctx.newPage();
    const res = await page.goto(`${BASE}/motos/${m.slug}`);
    assert.equal(res?.status(), 200);
    assert.equal(
      await page.locator('header nav a[aria-current="page"]').first().innerText(),
      "Motos",
      "el header no marca «Motos» en la ficha de una moto"
    );
    const links = await linksVenta(page);
    const texto = await page.locator("main").innerText();
    if (m.cilindrada) assert.ok(texto.includes(`${m.cilindrada} cc`), "la ficha no muestra la cilindrada");
    assert.doesNotMatch(texto, /Transmisión|Combustible/, "la ficha de una moto no lleva combustible ni transmisión");
    const consulta = links.find((l) => l.texto.startsWith("Hola, me interesa la moto"));
    assert.ok(consulta, `sin «me interesa la moto»: ${links.map((l) => l.texto.slice(0, 50)).join(" | ")}`);
    assert.ok(
      consulta.texto.startsWith(`Hola, me interesa la moto ${m.marca} ${m.modelo} ${m.anio}`),
      `mensaje: "${consulta.texto}"`
    );
    verificarVenta(links, VENTA["sin cookies"], `/motos/${m.slug}`);
    assert.ok(consulta.texto.includes(`/motos/${m.slug}`), `el mensaje no lleva el link /motos/: "${consulta.texto}"`);
    // Pixel: los links de la ficha llevan content_category = moto.
    assert.ok(await page.locator('a[href*="wa.me/"][data-track-categoria="moto"]').count(), "sin data-track-categoria=moto");
  } finally {
    await browser.close();
  }
});

test("/motos: el filtro de cilindrada navega sin recargar, y a 360 px no hay scroll horizontal", async (t) => {
  const motos = await motosDeLaVista(t);
  if (!motos) return;
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    await ctx.route("**/api/track", (r) => r.fulfill({ status: 204 }));
    const page = await ctx.newPage();
    await page.goto(`${BASE}/motos`);
    await page.waitForLoadState("networkidle");
    // Sin carrocería, combustible ni transmisión en el panel de motos.
    const panel = await page.locator("aside").innerText();
    assert.doesNotMatch(panel, /Carrocería|Combustible|Transmisión/, "filtros que no van en /motos");
    assert.match(panel, /Cilindrada/, "falta el filtro de cilindrada");
    await page.locator("aside summary", { hasText: "Cilindrada" }).click();
    await page.locator('aside a[href*="cc=300-599"]').click();
    await page.waitForURL((u) => u.search.includes("cc=300-599"), { timeout: 10_000 });
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);
    const enPagina = slugsDe(await page.content());
    for (const m of motos) {
      const entra = m.cilindrada >= 300 && m.cilindrada <= 599;
      assert.equal(enPagina.has(m.slug), entra, `cc=300-599 sin recargar: ${m.slug} ${entra ? "falta" : "sobra"}`);
    }

    const celu = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });
    await celu.route("**/api/track", (r) => r.fulfill({ status: 204 }));
    const p360 = await celu.newPage();
    for (const ruta of ["/motos", "/", `/motos/${motos[0].slug}`]) {
      await p360.goto(`${BASE}${ruta}`);
      await p360.waitForLoadState("networkidle");
      const ancho = await p360.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(ancho <= 360, `${ruta} a 360 px: scrollWidth ${ancho}`);
    }
  } finally {
    await browser.close();
  }
});

test("fichas de motos: 301 de /autos/<moto> a /motos/<moto> y de /motos/<auto> a /autos/<auto>", async (t) => {
  const motos = await motosDeLaVista(t);
  if (!motos) return;
  const m = motos[0];
  const r = await fetch(`${BASE}/autos/${m.slug}?utm_source=ig&utm_medium=paid`, { redirect: "manual" });
  assert.equal(r.status, 301, `/autos/<moto>: status ${r.status}`);
  const u = new URL(r.headers.get("location") ?? "/", BASE);
  assert.equal(u.pathname, `/motos/${m.slug}`, "/autos/<moto> -> /motos/<moto>");
  assert.equal(u.searchParams.get("utm_medium"), "paid", "el 301 conserva la query");

  const auto = (await unaFicha()).replace(/^\/autos\//, "");
  const a = await fetch(`${BASE}/motos/${auto}`, { redirect: "manual" });
  assert.equal(a.status, 301, `/motos/<auto>: status ${a.status}`);
  assert.equal(new URL(a.headers.get("location") ?? "/", BASE).pathname, `/autos/${auto}`, "/motos/<auto> -> /autos/<auto>");

  const no = await fetch(`${BASE}/motos/no-existe-esta-moto-2001-zzzzzz`, { redirect: "manual" });
  assert.equal(no.status, 404, "ficha de moto inexistente: 404");

  // Las cards de /motos y el sitemap ya apuntan a /motos/<slug>.
  const html = await (await fetch(`${BASE}/motos`)).text();
  assert.ok(html.includes(`href="/motos/${m.slug}"`), "la card de /motos no lleva a /motos/<slug>");
  const sitemap = await (await fetch(`${BASE}/sitemap.xml`)).text();
  assert.ok(sitemap.includes(`/motos/${m.slug}<`), "el sitemap no tiene /motos/<slug>");
  assert.ok(!sitemap.includes(`/autos/${m.slug}<`), "el sitemap todavía tiene /autos/<moto>");
});

test("«Te lo buscamos» en /motos: campos de moto y mensaje de moto", async (t) => {
  const motos = await motosDeLaVista(t);
  if (!motos) return;
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    await ctx.route("**/api/track", (r) => r.fulfill({ status: 204 }));
    // No se guarda nada: el POST del formulario se contesta acá.
    await ctx.route("**/api/busqueda-a-medida", (r) => r.fulfill({ status: 200, body: '{"ok":true}' }));
    const page = await ctx.newPage();
    await page.goto(`${BASE}/motos`);
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const form = page.locator("section", { hasText: "¿No encontraste el vehículo que buscás?" }).last();
    await form.locator("legend", { hasText: "Cilindrada" }).waitFor({ timeout: 10_000 });
    const texto = await form.innerText();
    assert.match(texto, /qué moto querés/, "el texto no habla de motos");
    assert.doesNotMatch(texto, /Combustible|Transmisión|carrocería|Entregás/, "campos de auto en el form de motos");
    await form.getByLabel("Marca", { exact: true }).fill("Honda");
    await form.getByLabel("Modelo", { exact: true }).fill("XR 150");
    await form.getByRole("button", { name: "Hasta 150 cc" }).click();
    await form.getByRole("button", { name: "$5M", exact: true }).click();
    const href = await form.locator('a[href*="wa.me/"]').getAttribute("href");
    const mensaje = new URL(href).searchParams.get("text") ?? "";
    assert.match(mensaje, /^Hola, estoy buscando una moto Honda XR 150\./, `mensaje: "${mensaje}"`);
    assert.match(mensaje, /Cilindrada: Hasta 150 cc/, `sin cilindrada: "${mensaje}"`);
    assert.match(mensaje, /Presupuesto: hasta \$5M/, `sin presupuesto: "${mensaje}"`);
  } finally {
    await browser.close();
  }
});

test("selector Autos | Motos: conserva condición y utm, marca el activo, 360 sin scroll", async (t) => {
  const motos = await motosDeLaVista(t);
  if (!motos) return;
  const html = await (await fetch(`${BASE}/autos?condicion=usado&utm_source=ig&utm_medium=paid&marca=fiat`)).text();
  const nav = html.match(/<nav aria-label="Autos o motos"[\s\S]*?<\/nav>/)?.[0] ?? "";
  assert.ok(nav, "no está el selector Autos | Motos en /autos");
  assert.match(nav, /href="\/motos\?condicion=usado&amp;utm_source=ig&amp;utm_medium=paid"/, `link a Motos: ${nav}`);
  const activo = (n) => (n.match(/<a [^>]*aria-current="page"[^>]*>/)?.[0] ?? "").match(/href="([^"]*)"/)?.[1];
  assert.equal(activo(nav), "/autos?condicion=usado&amp;utm_source=ig&amp;utm_medium=paid", `Autos activo: ${nav}`);
  const navM = (await (await fetch(`${BASE}/motos`)).text()).match(/<nav aria-label="Autos o motos"[\s\S]*?<\/nav>/)?.[0] ?? "";
  assert.equal(activo(navM), "/motos", `Motos activo en /motos: ${navM}`);

  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });
    await ctx.route("**/api/track", (r) => r.fulfill({ status: 204 }));
    const page = await ctx.newPage();
    await page.goto(`${BASE}/motos?condicion=usado`);
    const sel = await page.locator('nav[aria-label="Autos o motos"]').boundingBox();
    const cond = await page.getByRole("link", { name: "0 KM" }).first().boundingBox();
    assert.ok(sel && cond && sel.y + sel.height <= cond.y, "a 360 el selector no está en su fila arriba de Todos | Usados | 0 KM");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360, "scroll horizontal a 360");
    // Home: «Motos» hace que el buscador busque en /motos.
    await page.goto(`${BASE}/`);
    await page.locator('[aria-label="Buscar autos o motos"]').getByRole("button", { name: "Motos" }).click();
    await page.locator("#buscador-home").fill("benelli");
    await page.locator("#buscador-home").press("Enter");
    await page.waitForURL(/\/motos\?/, { timeout: 10_000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360, "scroll horizontal a 360");
  } finally {
    await browser.close();
  }
});
