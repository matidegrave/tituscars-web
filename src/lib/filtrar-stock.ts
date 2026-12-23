import { CILINDRADA_RANGOS, POR_PAGINA, type Filtros } from "./filtros.ts";
import { coincide } from "./busqueda.ts";
import type { AutoCatalogo } from "./types.ts";

// Los filtros del catálogo EN MEMORIA, sobre el stock entero (~110 autos).
//
// POR QUÉ (23-dic-2026). Hasta acá cada combinación de filtros era una consulta
// a `catalogo_publico`. Un robot que no está en la lista del proxy recorrió
// 85.000 combinaciones distintas en 80 minutos y tiró la base que la web
// comparte con el sistema de gestión y el CRM. Bloquear por user-agent siempre
// deja pasar al próximo; filtrando acá, una combinación nueva no cuesta nada.
//
// Da lo mismo que daba la consulta: un dato vacío no entra en un rango ni en
// una lista, y al ordenar va donde lo pone Postgres (al final de menor a
// mayor, al principio de mayor a menor). Pruebas: npm run test:busqueda.

/** El auto como viene de la vista, con la columna de la búsqueda. */
export type AutoStock = AutoCatalogo & { busqueda?: string | null };

const enRango = (v: number | null | undefined, min?: number, max?: number): boolean =>
  (!min && !max) || (v != null && (!min || v >= min) && (!max || v <= max));
const enLista = (v: string | null | undefined, lista: string[]): boolean =>
  lista.length === 0 || (v != null && lista.includes(v));

export function pasaFiltros(a: AutoStock, f: Filtros): boolean {
  const motos = f.seccion === "motos";
  // Sección: /autos sin motos (la carrocería vacía cuenta como auto), /motos sólo motos.
  if ((a.carroceria === "moto") !== motos) return false;
  const cc = motos ? CILINDRADA_RANGOS.find((r) => r.value === f.cc) : undefined;
  return (
    coincide(a.busqueda ?? "", f.q) &&
    enLista(a.marca, f.marca) &&
    enLista(a.modelo, f.modelo) &&
    enRango(a.anio, f.anioMin, f.anioMax) &&
    enRango(a.precio_ars, f.precioMin, f.precioMax) &&
    enRango(a.km, undefined, f.kmMax) &&
    enLista(a.combustible, f.combustible) &&
    enLista(a.transmision, f.transmision) &&
    enLista(a.carroceria, f.carroceria) &&
    (!f.condicion || a.condicion === f.condicion) &&
    (!f.baja || a.precio_anterior != null) &&
    enRango(a.cilindrada, cc?.min, cc?.max)
  );
}

type Valor = string | number | boolean | null | undefined;
/** Menor a mayor, los vacíos al final (como Postgres). */
function subir(a: Valor, b: Valor): number {
  if (a == null || b == null) return a == null ? (b == null ? 0 : 1) : -1;
  return a < b ? -1 : a > b ? 1 : 0;
}
/** Mayor a menor, los vacíos al principio (como Postgres). */
const bajar = (a: Valor, b: Valor): number => subir(b, a);

/**
 * EL orden de "Bajaron de precio" (tandas 47 y 47d), uno solo para el
 * carrusel de la home y para /autos?orden=baja: primero los que tienen baja
 * reciente (precio_anterior), de la baja más nueva a la más vieja
 * (precio_bajo_en desc); a igual fecha, el que ingresó último. Después, los
 * que no bajaron, por fecha de ingreso.
 */
export function compararPorBaja(a: AutoCatalogo, b: AutoCatalogo): number {
  const bajaA = a.precio_anterior != null, bajaB = b.precio_anterior != null;
  if (bajaA !== bajaB) return bajaA ? -1 : 1;
  if (bajaA) {
    const porFecha = (b.precio_bajo_en ?? "").localeCompare(a.precio_bajo_en ?? "");
    if (porFecha !== 0) return porFecha;
  }
  return (b.fecha_ingreso ?? "").localeCompare(a.fecha_ingreso ?? "");
}

function comparador(orden: string): (a: AutoCatalogo, b: AutoCatalogo) => number {
  const ingreso = (a: AutoCatalogo, b: AutoCatalogo) => bajar(a.fecha_ingreso, b.fecha_ingreso);
  switch (orden) {
    case "baja":
      return compararPorBaja;
    case "precio_asc":
      return (a, b) => subir(a.precio_ars, b.precio_ars);
    case "precio_desc":
      return (a, b) => bajar(a.precio_ars, b.precio_ars);
    case "nuevos":
      return (a, b) => bajar(a.anio, b.anio);
    case "km":
      return (a, b) => subir(a.km, b.km);
    case "salon":
      // "En salón primero" (tanda 47d): no filtra; 'salon' antes que 'cita' y,
      // dentro de cada grupo, lo último que se subió.
      return (a, b) => Number(b.disponibilidad === "salon") - Number(a.disponibilidad === "salon") || ingreso(a, b);
    default:
      // Los impulsados (excepción manual de dirección) primero y, después, lo
      // último que se subió.
      return (a, b) => bajar(a.impulsado, b.impulsado) || ingreso(a, b);
  }
}

/** Los autos que pasan los filtros, ordenados y recortados a la página pedida. */
export function filtrarStock(stock: readonly AutoStock[], f: Filtros): { autos: AutoCatalogo[]; total: number } {
  const comparar = comparador(f.orden);
  // Desempate estable por id: sin esto, autos con el mismo precio o fecha se
  // repiten o se saltean entre tandas del scroll infinito.
  const autos = stock.filter((a) => pasaFiltros(a, f)).sort((a, b) => comparar(a, b) || subir(a.id, b.id));
  const desde = (f.page - 1) * POR_PAGINA;
  return { autos: autos.slice(desde, desde + POR_PAGINA), total: autos.length };
}
