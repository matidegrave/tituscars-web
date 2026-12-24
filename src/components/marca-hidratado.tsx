"use client";

import { useEffect } from "react";

/**
 * Avisa al script de errores del <head> (lib/reporte-errores-script.ts) que
 * React hidrató. Va en TODAS las rutas: antes lo hacía VersionGuard, que no se
 * monta en /informe/*, y cada informe abierto se reportaba como "React no
 * hidrató a los 8 s" aunque anduviera bien (auditoría 24-dic-2026).
 */
export function MarcaHidratado() {
  useEffect(() => {
    (window as Window & { __TITUS_HIDRATO?: boolean }).__TITUS_HIDRATO = true;
  }, []);
  return null;
}
