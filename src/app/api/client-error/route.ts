// Errores de JS que manda el navegador (ver lib/reporte-errores-script.ts).
// Se escriben en los runtime logs de Vercel con el prefijo [CLIENT-ERROR].
import { demasiadas, dentroDelLimite, ipDe } from "@/lib/rate-limit";
const CAMPOS = ["msg", "src", "line", "col", "stack", "ua", "url", "tipo"] as const;
const MAXIMO_BYTES = 10 * 1024;
const MAXIMO_CAMPO = 2000;

const vacia = () => new Response(null, { status: 204 });

// Ruido que no es de la web (auditoría 24-dic-2026: eran la mayoría de los
// [CLIENT-ERROR] y tapaban los reales):
// - el navegador de Facebook/Instagram en Android inyecta sus scripts
//   (iabjs://…, "Java object is gone") y reporta "Script error." sin datos;
// - navegadores manejados por programas (robots headless).
const RUIDO_MSG = /Java object is gone|iabjs:\/\/|^Script error\.?$/i;
const RUIDO_UA = /HeadlessChrome|PhantomJS|Puppeteer|Playwright|Selenium/i;

function esRuido(r: Record<string, string>): boolean {
  if (RUIDO_UA.test(r.ua ?? "")) return true;
  return RUIDO_MSG.test(r.msg ?? "") || /^iabjs:/i.test(r.src ?? "") || /iabjs:\/\//.test(r.stack ?? "");
}

export async function POST(request: Request) {
  // 10 reportes por minuto por IP; pasado eso, 429 sin loguear nada.
  if (!dentroDelLimite(`client-error:${ipDe(request)}`, 10, 60 * 1000)) return demasiadas();
  try {
    const texto = await request.text();
    if (texto.length > MAXIMO_BYTES) return vacia();

    const datos = JSON.parse(texto) as Record<string, unknown>;
    const registro: Record<string, string> = {};
    for (const campo of CAMPOS) {
      const valor = datos?.[campo];
      if (valor !== undefined && valor !== null) {
        registro[campo] = String(valor).slice(0, MAXIMO_CAMPO);
      }
    }
    if (esRuido(registro)) return vacia();
    console.error("[CLIENT-ERROR]", JSON.stringify(registro));
  } catch {
    // Cuerpo inválido: se ignora.
  }
  return vacia();
}
