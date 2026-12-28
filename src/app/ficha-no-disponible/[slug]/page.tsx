import type { Metadata } from "next";
import { FichaNoDisponible } from "@/components/ficha/no-disponible";

// "Este auto ya no está disponible" + parecidos, para el que llega a una ficha
// que ya no existe. NO es una URL pública: src/proxy.ts reescribe
// /autos/<slug viejo> acá con status 404 (el navegador sigue viendo
// /autos/<slug>); entrar directo redirige a /autos (paso 5 del proxy).
// ISR: se genera en la primera visita y queda en caché hasta el próximo aviso
// de gestión (tag "stock") o 1 h de respaldo.
// = REVALIDAR_STOCK_S (lib/supabase.ts)
export const revalidate = 3600;
// Tope de la función (tanda chica, 27-dic); el default son 300 s. Peor caso:
// 6 s del stock (lib/autos.ts) + 8 s de los colores de los parecidos = 14 s.
export const maxDuration = 20;

export function generateStaticParams(): { slug: string }[] {
  return [];
}

export const metadata: Metadata = {
  title: "Auto no disponible | Titus Cars",
  robots: { index: false, follow: true },
};

export default async function FichaNoDisponiblePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return <FichaNoDisponible slug={slug} />;
}
