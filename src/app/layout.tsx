import type { Metadata } from "next";
import { Geist } from "next/font/google";
import "./globals.css";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { ResenasBanner } from "@/components/resenas-banner";
import { WhatsappFloatingButton } from "@/components/whatsapp-floating-button";
import { OcultarEn } from "@/components/ocultar-en";
import { VersionGuard } from "@/components/version-guard";
import { MarcaHidratado } from "@/components/marca-hidratado";
import { MetaPixel } from "@/components/tracking/meta-pixel";
import { ModoEquipo } from "@/components/modo-equipo";
import { WhatsappEnApps } from "@/components/whatsapp-en-apps";
import { TransicionFicha } from "@/components/catalogo/transicion-ficha";
import { BarraSeleccion } from "@/components/vendedor/barra-seleccion";
import { LineaWhatsapp } from "@/components/linea-whatsapp";
import { SCRIPT_REPORTE_ERRORES } from "@/lib/reporte-errores-script";
import { PIXEL_ID, SNIPPET_PIXEL } from "@/lib/tracking";
import { SITE_URL } from "@/lib/config";

// Una sola fuente (Geist, la de todo el texto), con swap y preload. Geist Mono
// se sacó: no la usaba ningún elemento y se precargaba igual en cada página.
const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  display: "swap",
});

const nombreSitio = process.env.NEXT_PUBLIC_SITE_NAME ?? "Titus Cars";

const titulo = `${nombreSitio} — Autos usados y 0km en Córdoba`;
const descripcion =
  "Catálogo de autos usados y 0km en Córdoba. Peritados, con garantía y consigna virtual.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: titulo,
  description: descripcion,
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/brand/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/brand/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: "/brand/apple-touch-icon.png" }],
  },
  openGraph: {
    title: titulo,
    description: descripcion,
    type: "website",
    images: [{ url: "/brand/logo-horizontal@2x.png" }],
  },
};

// El Pixel va sólo en el deploy de producción (en local y en los previews, no);
// además el snippet se autolimita al host tituscars.com y a los dispositivos
// sin la marca de equipo (cookie tc_equipo o su respaldo en localStorage).
const RUTAS_SIN_MARCO = ["/links", "/informe/"];
// /informe/* (el informe al consignante) va además sin nada del sitio: sin
// Pixel, sin medición, sin localStorage/sessionStorage ni cookies. El snippet
// del Pixel del <head> se saltea solo en esa ruta (lib/tracking.ts).
const RUTAS_SIN_SITIO = ["/informe/"];

const pixelDeProduccion = Boolean(PIXEL_ID) && process.env.VERCEL_ENV === "production";

// El layout NO lee cookies ni headers: si lo hiciera, todas las páginas
// serían dinámicas (se renderizarían en cada visita). El modo equipo lo
// resuelve el snippet del Pixel y el WhatsApp de la visita, LineaWhatsapp, los
// dos en el navegador.
export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="es"
      className={`${geistSans.variable} h-full antialiased`}
    >
      <head>
        {/* Primero de todo, en ES5: registra errores aunque el bundle no corra. */}
        <script dangerouslySetInnerHTML={{ __html: SCRIPT_REPORTE_ERRORES }} />
        {/* Meta Pixel: la cola (fbq) existe antes de la hidratación; la librería
            se descarga recién después del load, sin competir con la foto. */}
        {pixelDeProduccion && <script dangerouslySetInnerHTML={{ __html: SNIPPET_PIXEL(PIXEL_ID) }} />}
      </head>
      <body className="flex min-h-full flex-col">
        <LineaWhatsapp>
          {/* /links (bio de Instagram/TikTok) va sola, sin el marco del sitio. */}
          <OcultarEn rutas={RUTAS_SIN_MARCO}>
            <SiteHeader />
          </OcultarEn>
          <main className="flex-1">{children}</main>
          <MarcaHidratado />
          <OcultarEn rutas={RUTAS_SIN_MARCO}>
            <ResenasBanner />
            <SiteFooter />
            <WhatsappFloatingButton />
          </OcultarEn>
          <OcultarEn rutas={RUTAS_SIN_SITIO}>
            <VersionGuard />
            <MetaPixel />
            <WhatsappEnApps />
            <TransicionFicha />
            <ModoEquipo />
            <BarraSeleccion />
          </OcultarEn>
        </LineaWhatsapp>
        {pixelDeProduccion && (
          // Sin JS no se puede ver la marca de equipo: el noscript va siempre.
          <OcultarEn rutas={RUTAS_SIN_SITIO}>
            <noscript>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                height="1"
                width="1"
                style={{ display: "none" }}
                alt=""
                src={`https://www.facebook.com/tr?id=${PIXEL_ID}&ev=PageView&noscript=1`}
              />
            </noscript>
          </OcultarEn>
        )}
      </body>
    </html>
  );
}
