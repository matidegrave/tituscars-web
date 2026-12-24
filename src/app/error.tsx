"use client";

import Link from "next/link";

// Error de una página (auditoría 24-dic-2026): si la base no contesta y no hay
// datos guardados, en vez de la pantalla genérica de Next queda esto, dentro
// del marco del sitio (header, footer y el botón de WhatsApp siguen). "Reintentar"
// es un <a> común que recarga la página.
export default function ErrorDePagina({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center px-4 py-24 text-center">
      <h1 className="text-2xl font-bold tracking-tight">No pudimos cargar esta página</h1>
      <p className="mt-3 text-muted-foreground">
        Es un problema momentáneo de nuestro lado. Probá de nuevo en unos segundos o escribinos por WhatsApp.
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        <a
          href=""
          onClick={(e) => {
            e.preventDefault();
            reset();
            window.location.reload();
          }}
          className="inline-flex h-11 items-center rounded-lg bg-primary px-5 font-medium text-primary-foreground"
        >
          Reintentar
        </a>
        <Link href="/autos" className="inline-flex h-11 items-center rounded-lg border px-5 font-medium">
          Ver catálogo
        </Link>
      </div>
    </div>
  );
}
