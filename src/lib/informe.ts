/**
 * Informe de publicación al consignante (Bloque 3 de gestión). La página
 * pública es /informe/[token]: los datos salen de informe_publico(p_token)
 * (anon, SECURITY DEFINER), que ya devuelve `datos` sin `datos.interno` y sólo
 * informes enviados o vencidos. Contrato y reglas:
 * docs/informe-tanda-pagina-publica.md del repo de gestión.
 *
 * El snapshot (`datos`) lo arma el generador de gestión
 * (supabase/functions/_shared/informe.ts, version 1). Acá se lee con lo
 * mínimo que la página necesita y se descarta lo que no tenga la forma
 * esperada: nunca se renderiza un campo que no esté en este tipo.
 */

/** Token de la URL: hex de 36. Si no matchea, no se consulta la base. */
export const TOKEN_INFORME = /^[0-9a-f]{36}$/;

export interface DiaInforme {
  fecha: string; // AAAA-MM-DD
  visitas: number; // catálogo + Mercado Libre (null de ML cuenta 0)
  consultas: number; // WhatsApp del catálogo
}

export interface DatosInforme {
  generado_el: string;
  vehiculo: string;
  anio: number | null;
  km: number | null;
  dominio: string;
  tipo: "programado" | "a_pedido";
  numero: number | null;
  /** dias_publicables: días que el auto estuvo publicado dentro del período (null en informes viejos). */
  periodo: { desde: string; hasta: string; dias_publicables: number | null };
  dias_publicado: number | null;
  precio: {
    actual: number | null;
    moneda: "ARS" | "USD";
    cambios_periodo: { fecha: string; precio_anterior: number; precio_nuevo: number }[];
    /** Fecha AAAA-MM-DD desde la que no se toca el precio (informes nuevos), o la frase de los informes viejos. */
    sin_cambios_desde: string | null;
  };
  numeros: { visitas_total: number; consultas_total: number; conversion: number | null };
  ml_hasta: string | null;
  serie: DiaInforme[];
  origen: { fuente: string; visitas: number }[];
  segmento: { banda: string; n: number; p25: number; mediana: number; p75: number; posicion: string } | null;
  /** Puesto entre TODO el stock publicado (informes nuevos). Los viejos traen sólo `segmento`. */
  stock: { n: number; puesto: number; visitas_tipicas: number } | null;
  youtube: { views_acumuladas: number; views_periodo: number | null } | null;
  portales: string[];
  /** Visitas a la agencia del período que aprobó el consignatario (17/12). null = no hay o no se aprobó ninguna. */
  visitas: { vinieron: number; probaron: number; objeciones: { nombre: string; veces: number }[] } | null;
}

export interface Informe {
  datos: DatosInforme;
  resumen: string | null;
}

/** Lo que devuelve informe_publico: null, vencido, o el informe. */
export type ResultadoInforme = { estado: "no_encontrado" } | { estado: "vencido" } | ({ estado: "ok" } & Informe);

type Obj = Record<string, unknown>;

const esObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const fecha = (v: unknown): string | undefined => (typeof v === "string" && FECHA.test(v) ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const numONull = (v: unknown): number | null | undefined => (v === null || v === undefined ? null : num(v));
const texto = (v: unknown, max: number): string | undefined =>
  typeof v === "string" && v.length <= max ? v : undefined;

/** `datos` con la forma esperada, o el primer campo imprescindible que falta o no sirve. */
export function leerDatos(v: unknown): { datos: DatosInforme } | { falta: string } {
  if (!esObj(v)) return { falta: "datos" };
  const periodo = esObj(v.periodo) ? v.periodo : null;
  const numeros = esObj(v.numeros) ? v.numeros : null;
  const precio = esObj(v.precio) ? v.precio : {};
  const vehiculo = texto(v.vehiculo, 200);
  const dominio = texto(v.dominio, 20);
  const generado = fecha(v.generado_el);
  const desde = fecha(periodo?.desde);
  const hasta = fecha(periodo?.hasta);
  const visitas = num(numeros?.visitas_total);
  const consultas = num(numeros?.consultas_total);
  const falta = !vehiculo ? "vehiculo" : !dominio ? "dominio" : !generado ? "generado_el"
    : !desde ? "periodo.desde" : !hasta ? "periodo.hasta"
    : visitas === undefined ? "numeros.visitas_total" : consultas === undefined ? "numeros.consultas_total" : null;
  if (falta || !vehiculo || !dominio || !generado || !desde || !hasta || visitas === undefined || consultas === undefined) {
    return { falta: falta ?? "datos" };
  }

  const serie: DiaInforme[] = [];
  for (const d of Array.isArray(v.serie) ? v.serie : []) {
    if (!esObj(d) || !fecha(d.fecha)) continue;
    serie.push({
      fecha: d.fecha as string,
      visitas: (num(d.visitas_catalogo) ?? 0) + (num(d.visitas_ml) ?? 0),
      consultas: num(d.consultas_catalogo) ?? 0,
    });
  }

  const origen = (Array.isArray(v.origen) ? v.origen : [])
    .filter(esObj)
    .map((o) => ({ fuente: texto(o.fuente, 60), visitas: num(o.visitas) }))
    .filter((o): o is { fuente: string; visitas: number } => !!o.fuente && o.visitas !== undefined && o.visitas > 0);

  const s = esObj(v.segmento) ? v.segmento : null;
  const segmento =
    s && texto(s.banda, 80) && num(s.n) !== undefined && num(s.p25) !== undefined && num(s.mediana) !== undefined
      && num(s.p75) !== undefined && texto(s.posicion, 80)
      ? {
          banda: s.banda as string,
          n: s.n as number,
          p25: s.p25 as number,
          mediana: s.mediana as number,
          p75: s.p75 as number,
          posicion: s.posicion as string,
        }
      : null;

  const st = esObj(v.stock) ? v.stock : null;
  const stock =
    st && num(st.n) !== undefined && num(st.puesto) !== undefined && num(st.visitas_tipicas) !== undefined
      ? { n: st.n as number, puesto: st.puesto as number, visitas_tipicas: st.visitas_tipicas as number }
      : null;

  const yt = esObj(v.youtube) ? v.youtube : null;
  const youtube =
    yt && num(yt.views_acumuladas) !== undefined
      ? { views_acumuladas: yt.views_acumuladas as number, views_periodo: numONull(yt.views_periodo) ?? null }
      : null;

  const cambios = (Array.isArray(precio.cambios_periodo) ? precio.cambios_periodo : [])
    .filter(esObj)
    .map((c) => ({ fecha: fecha(c.fecha), precio_anterior: num(c.precio_anterior), precio_nuevo: num(c.precio_nuevo) }))
    .filter(
      (c): c is { fecha: string; precio_anterior: number; precio_nuevo: number } =>
        !!c.fecha && c.precio_anterior !== undefined && c.precio_nuevo !== undefined
    );

  return { datos: {
    generado_el: generado,
    vehiculo,
    anio: numONull(v.anio) ?? null,
    km: numONull(v.km) ?? null,
    dominio,
    tipo: v.tipo === "a_pedido" ? "a_pedido" : "programado",
    numero: numONull(v.numero) ?? null,
    periodo: { desde, hasta, dias_publicables: numONull(periodo?.dias_publicables) ?? null },
    dias_publicado: numONull(v.dias_publicado) ?? null,
    precio: {
      actual: numONull(precio.actual) ?? null,
      moneda: precio.moneda === "USD" ? "USD" : "ARS",
      cambios_periodo: cambios,
      sin_cambios_desde: texto(precio.sin_cambios_desde, 80) ?? null,
    },
    numeros: { visitas_total: visitas, consultas_total: consultas, conversion: numONull(numeros?.conversion) ?? null },
    ml_hasta: fecha(v.ml_hasta) ?? null,
    serie,
    origen,
    segmento,
    stock,
    youtube,
    visitas: leerVisitas(v.visitas),
    portales: (Array.isArray(v.portales) ? v.portales : [])
      .map((p) => (esObj(p) ? texto(p.nombre, 60) : undefined))
      .filter((p): p is string => !!p),
  } };
}

/** La respuesta cruda de informe_publico (jsonb o null) -> estado de la página. */
export function leerResultado(v: unknown): ResultadoInforme {
  if (!esObj(v)) return { estado: "no_encontrado" };
  if (v.vencido === true) return { estado: "vencido" };
  const leido = leerDatos(v.datos);
  if ("falta" in leido) return { estado: "no_encontrado" };
  return { estado: "ok", datos: leido.datos, resumen: leerResumen(v.resumen) };
}

/** El resumen que ve el cliente (null si vacío). */
export function leerResumen(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, 4000) : null;
}

/** Las visitas aprobadas: sólo números y nombres de objeción (nada escrito por el vendedor). */
function leerVisitas(v: unknown): DatosInforme["visitas"] {
  if (!esObj(v)) return null;
  const vinieron = num(v.vinieron);
  if (vinieron === undefined || vinieron < 1) return null;
  const objeciones = (Array.isArray(v.objeciones) ? v.objeciones : [])
    .filter(esObj)
    .map((o) => ({ nombre: texto(o.nombre, 60), veces: num(o.veces) }))
    .filter((o): o is { nombre: string; veces: number } => !!o.nombre && o.veces !== undefined && o.veces > 0);
  return { vinieron, probaron: Math.min(num(v.probaron) ?? 0, vinieron), objeciones };
}
