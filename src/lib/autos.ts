import { unstable_cache } from "next/cache";
import { cache } from "react";
import { REVALIDAR_STOCK_S, TAG_STOCK, supabaseStock as supabase } from "@/lib/supabase";
import type { AutoCatalogo } from "@/lib/types";
import { compararPorBaja, filtrarStock, pasaFiltros, type AutoStock } from "@/lib/filtrar-stock";
import type { Filtros, Seccion } from "@/lib/filtros";
import type { FacetRow } from "@/lib/facets";

const TABLA = "catalogo_publico";

// Los señados no se muestran en la web (ni catálogo, ni home, ni ficha, ni
// sitemap): cada consulta a la vista los excluye con .neq("estado", "senado").

// Autos y motos (WEB-MOTOS1): /autos y los carruseles de autos de la home
// muestran todo menos carroceria = 'moto' (la carrocería vacía cuenta como
// auto); /motos y el bloque Motos de la home, sólo esas. El sitemap y los
// favoritos traen las dos; cada ficha vive en su sección (/autos o /motos).
const SIN_MOTOS = "carroceria.is.null,carroceria.neq.moto";

/** La consulta, recortada a la sección (autos: sin motos; motos: sólo motos). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- ver conFiltros
function deSeccion<Q extends { or: any; eq: any }>(query: Q, seccion: Seccion | undefined): Q {
  return seccion === "motos" ? query.eq("carroceria", "moto") : query.or(SIN_MOTOS);
}

export async function getTotalEnStock(seccion?: Seccion): Promise<number> {
  const { count } = await deSeccion(
    supabase.from(TABLA).select("*", { count: "exact", head: true }).neq("estado", "senado"),
    seccion
  );
  return count ?? 0;
}

export interface AutoParaSitemap {
  slug: string;
  carroceria: string | null;
  actualizado_en: string;
}

/** Slug + fecha de actualización de cada auto, para el sitemap (tanda 7). */
export async function getAutosParaSitemap(): Promise<AutoParaSitemap[]> {
  const { data } = await supabase.from(TABLA).select("slug, carroceria, actualizado_en").neq("estado", "senado");
  return data ?? [];
}

export async function getDestacados(limite = 8): Promise<AutoCatalogo[]> {
  // Los impulsados (excepción manual de dirección) entran a Destacados y van
  // primero; después, el orden de siempre.
  const { data: destacados } = await deSeccion(supabase.from(TABLA).select("*").neq("estado", "senado"), "autos")
    .or("destacado_web.eq.true,impulsado.eq.true")
    .order("impulsado", { ascending: false })
    .order("fecha_ingreso", { ascending: false })
    .limit(limite);

  if (destacados && destacados.length > 0) {
    return destacados;
  }

  const { data: recientes } = await deSeccion(supabase.from(TABLA).select("*").neq("estado", "senado"), "autos")
    .order("fecha_ingreso", { ascending: false })
    .limit(limite);

  return recientes ?? [];
}

/** Lo último que ingresó de la sección (por defecto, autos: sin motos). */
export async function getUltimosIngresos(limite = 12, seccion?: Seccion): Promise<AutoCatalogo[]> {
  const { data } = await deSeccion(supabase.from(TABLA).select("*").neq("estado", "senado"), seccion)
    .order("fecha_ingreso", { ascending: false })
    .limit(limite);

  return data ?? [];
}

export async function getAnios(seccion?: Seccion): Promise<number[]> {
  const { data } = await deSeccion(supabase.from(TABLA).select("anio").neq("estado", "senado"), seccion);
  const set = new Set((data ?? []).map((r) => r.anio as number));
  return Array.from(set).sort((a, b) => b - a);
}

export interface ResultadoCatalogo {
  autos: AutoCatalogo[];
  total: number;
}

// ─── El stock entero, para filtrar en memoria (lib/filtrar-stock.ts) ─────────
//
// Una sola consulta para TODAS las combinaciones de filtros: sale del caché de
// datos (tag "stock", como el resto) y, además, cada instancia la guarda unos
// segundos para no leer ese caché en cada visita. El aviso de gestión no llega
// a esa memoria: un cambio puede tardar hasta VIGENCIA_STOCK_MS en verse en el
// listado (la ficha, enseguida).
const VIGENCIA_STOCK_MS = 15 * 1000;
let stockEnMemoria: { autos: AutoStock[]; hasta: number } | null = null;
let pidiendoStock: Promise<AutoStock[]> | null = null;

async function getStockCompleto(): Promise<AutoStock[]> {
  if (stockEnMemoria && stockEnMemoria.hasta > Date.now()) return stockEnMemoria.autos;
  // Varias visitas a la vez esperan el mismo pedido.
  pidiendoStock ??= (async () => {
    try {
      const { data, error } = await supabase
        .from(TABLA)
        .select("*")
        .neq("estado", "senado")
        .order("fecha_ingreso", { ascending: false });
      // Si la base no contesta, sigue lo último que se supo.
      if (error || !data) return stockEnMemoria?.autos ?? [];
      const autos = data as AutoStock[];
      stockEnMemoria = { autos, hasta: Date.now() + VIGENCIA_STOCK_MS };
      return autos;
    } finally {
      pidiendoStock = null;
    }
  })();
  return pidiendoStock;
}

/** Cuántos autos dan estos filtros (botón "Ver N autos" del panel del celu). */
export async function contarAutos(filtros: Filtros): Promise<number> {
  return (await getStockCompleto()).filter((a) => pasaFiltros(a, filtros)).length;
}

export async function getAutosPaginados(filtros: Filtros): Promise<ResultadoCatalogo> {
  return filtrarStock(await getStockCompleto(), filtros);
}

/** Autos (sin motos) con baja de precio reciente, la baja más reciente primero (home, tanda 47). */
export async function getAutosConBaja(limite = 8): Promise<AutoCatalogo[]> {
  const { data } = await deSeccion(supabase.from(TABLA).select("*").neq("estado", "senado"), "autos")
    .not("precio_anterior", "is", null);
  return [...((data ?? []) as AutoCatalogo[])].sort(compararPorBaja).slice(0, limite);
}

export async function getFacetsBase(seccion?: Seccion): Promise<FacetRow[]> {
  const { data } = await deSeccion(
    supabase.from(TABLA).select("marca, modelo, combustible, transmision, carroceria").neq("estado", "senado"),
    seccion
  );

  return data ?? [];
}

// cache(): generateMetadata y la página de la ficha piden el mismo auto en la
// misma request; así se consulta una sola vez.
export const getAutoPorSlug = cache(
  async (slug: string): Promise<AutoCatalogo | null> => {
    const { data } = await supabase
      .from(TABLA)
      .select("*")
      .neq("estado", "senado")
      .eq("slug", slug)
      .maybeSingle();

    return data;
  }
);

/**
 * Slug actual de un auto a partir de un slug viejo. El slug se arma con
 * marca + modelo + versión + año + los primeros 6 caracteres del id, así que
 * si se edita el auto cambia todo menos ese sufijo: se busca el auto cuyo slug
 * termina igual y cuyo id empieza con él. Solo si hay exactamente uno.
 */
export const getSlugActualPorSufijo = cache(
  async (slugViejo: string): Promise<string | null> => {
    const sufijo = slugViejo.match(/-([0-9a-f]{6})$/i)?.[1]?.toLowerCase();
    if (!sufijo) return null;

    const { data } = await supabase
      .from(TABLA)
      .select("id, slug")
      .neq("estado", "senado")
      .like("slug", `%-${sufijo}`)
      .limit(2);

    const candidatos = (data ?? []).filter((a) => String(a.id).startsWith(sufijo));
    return candidatos.length === 1 ? (candidatos[0].slug as string) : null;
  }
);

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
export async function getSimilaresParaSlug(
  slugViejo: string,
  limite = 4
): Promise<AutoCatalogo[]> {
  const { data } = await supabase
    .from(TABLA)
    .select("*")
    .neq("estado", "senado")
    .order("fecha_ingreso", { ascending: false });
  const autos = (data ?? []) as AutoCatalogo[];

  const slug = aSlug(slugViejo);
  const deLaMarca = autos.filter((a) => slug.startsWith(`${aSlug(a.marca)}-`));
  const delModelo = deLaMarca.filter((a) =>
    slug.startsWith(`${aSlug(a.marca)}-${aSlug(a.modelo)}-`)
  );

  const resultado: AutoCatalogo[] = [];
  for (const auto of [...delModelo, ...deLaMarca, ...autos]) {
    if (resultado.length >= limite) break;
    if (!resultado.some((r) => r.id === auto.id)) resultado.push(auto);
  }
  return resultado;
}

export async function getSimilares(
  auto: AutoCatalogo,
  limite = 4
): Promise<AutoCatalogo[]> {
  const resultado: AutoCatalogo[] = [];
  const idsUsados = new Set<string>([auto.id]);
  // Una moto ofrece motos; un auto, autos (nunca se mezclan).
  const seccion: Seccion = auto.carroceria === "moto" ? "motos" : "autos";
  const base = () => deSeccion(supabase.from(TABLA).select("*").neq("estado", "senado"), seccion);

  const { data: porMarca } = await base()
    .eq("marca", auto.marca)
    .neq("id", auto.id)
    .order("fecha_ingreso", { ascending: false })
    .limit(limite);

  for (const item of porMarca ?? []) {
    resultado.push(item);
    idsUsados.add(item.id);
  }

  if (resultado.length < limite && auto.carroceria && seccion === "autos") {
    const { data: porCarroceria } = await base()
      .eq("carroceria", auto.carroceria)
      .neq("id", auto.id)
      .order("fecha_ingreso", { ascending: false })
      .limit(limite);

    for (const item of porCarroceria ?? []) {
      if (resultado.length >= limite) break;
      if (idsUsados.has(item.id)) continue;
      resultado.push(item);
      idsUsados.add(item.id);
    }
  }

  if (resultado.length < limite) {
    const { data: recientes } = await base()
      .neq("id", auto.id)
      .order("fecha_ingreso", { ascending: false })
      .limit(limite + idsUsados.size);

    for (const item of recientes ?? []) {
      if (resultado.length >= limite) break;
      if (idsUsados.has(item.id)) continue;
      resultado.push(item);
      idsUsados.add(item.id);
    }
  }

  return resultado.slice(0, limite);
}

/** Autos en stock (no señados) con esos ids, para /favoritos. Sin los textos largos. */
export async function getAutosPorIds(ids: string[]): Promise<AutoCatalogo[]> {
  if (ids.length === 0) return [];
  const { data } = await supabase.from(TABLA).select("*").neq("estado", "senado").in("id", ids);
  return (data ?? []).map((a: AutoCatalogo) => ({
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

// Cacheado con el tag "stock" (lo vence el aviso de gestión, /api/revalidate)
// y 10 min de respaldo, como las páginas: el footer lo usa en todas, así que con
// menos les bajaría la revalidación a todas.
export const getResumenStock = unstable_cache(
  async (): Promise<AutoResumen[]> => {
    const { data } = await supabase
      .from(TABLA)
      .select("slug, marca, modelo, anio, carroceria, transmision, combustible, condicion, precio_ars, actualizado_en")
      .neq("estado", "senado");
    return (data ?? []) as AutoResumen[];
  },
  ["resumen-stock-v1"],
  { tags: [TAG_STOCK], revalidate: REVALIDAR_STOCK_S }
);
