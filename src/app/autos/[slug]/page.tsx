import type { Metadata } from "next";
import { PaginaFicha, metadataFicha, paramsFicha } from "@/components/ficha/pagina-ficha";

// Ficha de un auto. La página es compartida con /motos/[slug]
// (components/ficha/pagina-ficha.tsx); una moto pedida acá va con 301 a
// /motos/<slug> (proxy) o, de respaldo, con 308 (la página).
// = REVALIDAR_STOCK_S (lib/supabase.ts)
export const revalidate = 3600;
export const dynamicParams = true;
// Tope de la función (tanda chica, 27-dic): con la base trabada justo después de
// un aviso de gestión, regenerar una ficha tardó 12 s; el default son 300 s.
// Peor caso hoy: 6 s del stock (lib/autos.ts, una sola vez) + 8 s de los colores
// de los parecidos + 8 s de los de las fotos (lib/color-foto.ts) = 22 s.
export const maxDuration = 30;

export function generateStaticParams(): Promise<{ slug: string }[]> {
  return paramsFicha("autos");
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  return metadataFicha((await params).slug);
}

export default async function FichaAutoPage({ params }: { params: Promise<{ slug: string }> }) {
  return <PaginaFicha slug={(await params).slug} seccion="autos" />;
}
