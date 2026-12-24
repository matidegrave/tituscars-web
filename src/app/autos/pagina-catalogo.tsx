import { FiltrosPanel } from "@/components/catalogo/filtros-panel";
import { FiltrosDrawer } from "@/components/catalogo/filtros-drawer";
import { FiltrosActivos } from "@/components/catalogo/filtros-activos";
import { CondicionTabs } from "@/components/catalogo/condicion-tabs";
import { SeccionTabs, utmDe } from "@/components/catalogo/seccion-tabs";
import { OrdenSelect } from "@/components/catalogo/orden-select";
import { BarraCatalogoCelu } from "@/components/catalogo/barra-catalogo-celu";
import { CatalogoInfinito } from "@/components/catalogo/catalogo-infinito";
import {
  BuscadorCatalogo,
  ID_RESULTADOS,
} from "@/components/catalogo/buscador-catalogo";
import { EstadoVacio } from "@/components/catalogo/estado-vacio";
import { mensajeSimple, prellenadoDesdeFiltros } from "@/lib/aviso-busqueda";
import { TrackAlMontar } from "@/components/tracking/track-al-montar";
import { JsonLd } from "@/components/json-ld";
import { jsonLdListaAutos } from "@/lib/json-ld";
import { redirect } from "next/navigation";
import {
  contarAutos,
  getAnios,
  getAutosPaginados,
  getFacetsBase,
  getStock,
  getUltimosIngresos,
} from "@/lib/autos";
import { SinResultados } from "@/components/catalogo/sin-resultados";
import { TrackBusqueda } from "@/components/catalogo/track-busqueda";
import {
  carroceriaParecida,
  interpretarBusqueda,
  nombrePropio,
  normalizar,
  sugerirCorreccion,
} from "@/lib/busqueda";
import { listaSugerencias } from "@/lib/sugerencias";
import type { AutoCatalogo } from "@/lib/types";
import { conColores } from "@/lib/color-foto";
import { calcularFacets } from "@/lib/facets";
import {
  filtrosAParams,
  filtrosVacios,
  parseFiltros,
  urlCatalogo,
  type Filtros,
  type SearchParamsCatalogo,
  type Seccion,
} from "@/lib/filtros";

/** Los mismos filtros en /motos: sin los que no aplican a una moto. */
function aMotos(f: Filtros): Filtros {
  return { ...f, seccion: "motos", carroceria: [], combustible: [], transmision: [] };
}

/**
 * El catálogo con los filtros de `sp`, para /autos o /motos (WEB-MOTOS1)
 * (página dinámica: lee los filtros de searchParams).
 */
export async function PaginaCatalogo({ sp, seccion }: { sp: SearchParamsCatalogo; seccion?: Seccion }) {
  // Scroll infinito: siempre arranca en la primera tanda (un ?page= viejo se ignora).
  const filtros = { ...parseFiltros(sp, seccion), page: 1 };
  const motos = filtros.seccion === "motos";

  // Las motos viven en /motos: /autos?carroceria=moto (links viejos, la
  // sugerencia de antes) va ahí con el resto de los filtros.
  if (!motos && filtros.carroceria.includes("moto")) redirect(urlCatalogo(aMotos(filtros)));

  // Palabras de la búsqueda que son filtros ("camioneta diesel", "hilux
  // automatica"): se aplican como filtros y se busca el resto como texto.
  // Redirección en el servidor: anda igual sin JS.
  if (filtros.q) {
    const { filtros: f, resto, hayFiltros } = interpretarBusqueda(filtros.q);
    // "moto benelli" (o cualquier búsqueda con palabras-filtro en /motos):
    // a /motos con el resto como texto; carrocería, caja y combustible no
    // aplican a una moto.
    if (hayFiltros && (motos || f.carroceria.includes("moto"))) {
      redirect(
        urlCatalogo({
          ...aMotos(filtros),
          q: resto || undefined,
          condicion: f.condicion ?? filtros.condicion,
        })
      );
    }
    if (hayFiltros) {
      const unir = (a: string[], b: string[]) => [...a, ...b.filter((v) => !a.includes(v))];
      redirect(
        urlCatalogo({
          ...filtros,
          q: resto || undefined,
          carroceria: unir(filtros.carroceria, f.carroceria),
          transmision: unir(filtros.transmision, f.transmision),
          combustible: unir(filtros.combustible, f.combustible),
          condicion: f.condicion ?? filtros.condicion,
        })
      );
    }
  }

  // La base no contesta y no hay stock guardado (auditoría 24-dic): un aviso
  // en la página, renderizado en el servidor (anda sin JS), en vez de una
  // pantalla en blanco o una espera de minutos. Con el stock en memoria, todo
  // lo de abajo ya no vuelve a la base.
  try {
    await getStock("rapida");
  } catch {
    return <CatalogoNoDisponible motos={motos} />;
  }

  const claveFiltros = filtrosAParams(filtros).toString();

  const [facetRows, anios, resultado] = await Promise.all([
    getFacetsBase(filtros.seccion, "rapida"),
    getAnios(filtros.seccion, "rapida"),
    getAutosPaginados(filtros, "rapida").then(async (r) => ({ ...r, autos: await conColores(r.autos) })),
  ]);

  const { marcas, hayTransmision, hayCarroceria } = calcularFacets(facetRows);
  const { autos, total } = resultado;
  const sugerencias = listaSugerencias(marcas, filtros.seccion);

  // Búsqueda sin resultados: "¿Quisiste decir…?" y autos parecidos.
  let sinResultados: {
    sugerencia: { texto: string; href: string } | null;
    parecidos: AutoCatalogo[];
  } | null = null;
  // Buscó una moto desde /autos ("benelli"): si en /motos hay, la lleva ahí.
  if (total === 0 && filtros.q && !motos && (await contarAutos(aMotos(filtros))) > 0) {
    redirect(urlCatalogo(aMotos(filtros)));
  }

  if (total === 0 && filtros.q) {
    // Candidatos: marcas y modelos en stock. El modelo a veces trae la versión
    // entera ("T-Cross Trendline 1.6 Msi"): también cuentan su primera palabra
    // y las dos primeras ("T-Cross", "Onix Joy"), sumando cantidades.
    const porTexto = new Map<string, number>();
    const sumarCandidato = (texto: string, cantidad: number) => {
      const t = nombrePropio(texto.trim());
      if (t) porTexto.set(t, (porTexto.get(t) ?? 0) + cantidad);
    };
    for (const m of marcas) {
      sumarCandidato(m.marca, m.cantidad);
      for (const mo of m.modelos) {
        const palabras = mo.modelo.split(/\s+/);
        sumarCandidato(mo.modelo, mo.cantidad);
        if (palabras.length > 1) sumarCandidato(palabras[0], mo.cantidad);
        if (palabras.length > 2) sumarCandidato(palabras.slice(0, 2).join(" "), mo.cantidad);
      }
    }
    const candidatos = [...porTexto].map(([texto, cantidad]) => ({ texto, cantidad }));
    const correccion = sugerirCorreccion(filtros.q, candidatos);
    const compacto = normalizar(filtros.q).replace(/ /g, "");
    const marca = marcas.find((m) => compacto.includes(normalizar(m.marca).replace(/ /g, "")));
    const carroceria = motos ? null : carroceriaParecida(filtros.q);
    const buscarParecidos = (f: Partial<Filtros>) =>
      getAutosPaginados({ ...filtrosVacios(filtros.seccion), ...f }, "rapida").then((r) => conColores(r.autos.slice(0, 8)));
    const parecidos = marca
      ? await buscarParecidos({ marca: [marca.marca] })
      : carroceria
        ? await buscarParecidos({ carroceria: [carroceria] })
        : await getUltimosIngresos(8, filtros.seccion, "rapida").then(conColores);
    sinResultados = {
      sugerencia: correccion
        ? { texto: correccion.texto, href: urlCatalogo({ ...filtros, q: correccion.texto }) }
        : null,
      parecidos,
    };
  }

  return (
    // Fondo gris para que las tarjetas blancas se despeguen.
    <div className="bg-zinc-100">
      <TrackAlMontar tipo="vista_catalogo" datos={motos ? { categoria: "moto" } : undefined} />
      {/* Una por URL (key): registra la búsqueda recién enviada con su total. */}
      <TrackBusqueda key={claveFiltros} resultados={total} categoria={motos ? "moto" : undefined} />
      <JsonLd data={jsonLdListaAutos(autos)} />
      <div className="mx-auto w-full max-w-[1600px] px-4 py-8 sm:px-6">
        <div className="flex flex-col gap-8 lg:flex-row lg:items-start">
          <aside className="hidden w-[280px] shrink-0 rounded-xl border border-zinc-200 bg-white p-4 shadow-sm lg:sticky lg:top-[calc(var(--header-h)+1rem)] lg:flex lg:max-h-[calc(100vh-var(--header-h)-2rem)] lg:flex-col">
            <FiltrosPanel
              filtros={filtros}
              marcas={marcas}
              sugerencias={sugerencias}
              anios={anios}
              hayTransmision={hayTransmision}
              hayCarroceria={hayCarroceria}
            />
          </aside>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center justify-between gap-3 lg:grid lg:grid-cols-[1fr_auto_1fr]">
              <h1 className="text-2xl font-bold tracking-tight">{motos ? "Motos" : "Catálogo"}</h1>
              {/* Autos | Motos y Todos | Usados | 0 KM (WEB-MOTOS3): en el celu
                  cada selector en su fila, en la compu uno al lado del otro. */}
              <div className="flex w-full flex-col items-start gap-2 sm:w-auto sm:flex-row sm:items-center">
                <SeccionTabs
                  seccion={motos ? "motos" : "autos"}
                  condicion={filtros.condicion}
                  utm={utmDe(sp)}
                />
                <CondicionTabs filtros={filtros} />
              </div>
              <div className="hidden lg:block lg:justify-self-end">
                <OrdenSelect filtros={filtros} />
              </div>
            </div>

            {/* Celu: buscador a todo el ancho y, debajo, Filtros y orden mitad y
                mitad. Barra sticky que se esconde al bajar y vuelve al subir. */}
            {/* Hija directa de la columna del listado: sticky necesita que su
                contenedor sea el que tiene toda la lista. */}
            <BarraCatalogoCelu className="mt-2">
              <BuscadorCatalogo filtros={filtros} id="filtro-busqueda-celu" sugerencias={sugerencias} />
              <div className="mt-3 grid grid-cols-2 gap-2">
                <FiltrosDrawer
                  filtros={filtros}
                  marcas={marcas}
                  anios={anios}
                  hayTransmision={hayTransmision}
                  hayCarroceria={hayCarroceria}
                  total={total}
                />
                <OrdenSelect filtros={filtros} className="bg-background" />
              </div>
            </BarraCatalogoCelu>

            {/* Destino del scroll al buscar (debajo del header fijo). */}
            <div
              id={ID_RESULTADOS}
              className="mt-4 scroll-mt-[calc(var(--header-h)+1rem)]"
            >
              <FiltrosActivos filtros={filtros} />
            </div>

            <div className="mt-4">
              {sinResultados ? (
                <SinResultados
                  buscado={filtros.q ?? ""}
                  sugerencia={sinResultados.sugerencia}
                  parecidos={sinResultados.parecidos}
                  mensajeAviso={mensajeSimple(filtros.q ?? "")}
                  prellenado={prellenadoDesdeFiltros(filtros)}
                />
              ) : autos.length > 0 ? (
                <CatalogoInfinito
                  key={claveFiltros}
                  inicial={autos}
                  total={total}
                  filtros={filtros}
                  claveFiltros={claveFiltros}
                />
              ) : (
                <EstadoVacio prellenado={prellenadoDesdeFiltros(filtros)} filtros={filtros} />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function CatalogoNoDisponible({ motos }: { motos: boolean }) {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center px-4 py-24 text-center">
      <h1 className="text-2xl font-bold tracking-tight">
        No pudimos cargar {motos ? "las motos" : "el catálogo"}
      </h1>
      <p className="mt-3 text-muted-foreground">
        Es un problema momentáneo de nuestro lado. Probá de nuevo en unos segundos o escribinos por WhatsApp.
      </p>
      {/* Link común: recarga de verdad, con o sin JavaScript. */}
      <a
        href={motos ? "/motos" : "/autos"}
        className="mt-6 inline-flex h-11 items-center rounded-lg bg-primary px-5 font-medium text-primary-foreground"
      >
        Reintentar
      </a>
    </div>
  );
}
