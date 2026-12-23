// Pruebas de los filtros del catálogo en memoria (src/lib/filtrar-stock.ts).
// Uso: npm run test:busqueda   (Node 22.18+/24 ejecuta el .ts directo)
import assert from "node:assert/strict";
import { test } from "node:test";
import { filtrarStock } from "../src/lib/filtrar-stock.ts";
import { filtrosVacios } from "../src/lib/filtros.ts";

const auto = (id, x = {}) => ({
  id, marca: "Fiat", modelo: "Cronos", anio: 2020, km: 50000, combustible: "Nafta", transmision: "manual", carroceria: "auto",
  condicion: "usado", precio_ars: 15_000_000, precio_anterior: null, precio_bajo_en: null, impulsado: false, disponibilidad: "cita",
  cilindrada: null, fecha_ingreso: "2026-12-01", busqueda: "fiatcronos2020", ...x,
});
const STOCK = [
  auto("a"),
  auto("b", { marca: "Ford", modelo: "Ka", precio_ars: 9_000_000, km: null, fecha_ingreso: "2026-12-05", busqueda: "fordka2020" }),
  auto("c", { precio_ars: null, anio: 2024, impulsado: true, fecha_ingreso: "2026-11-01" }),
  auto("d", { carroceria: null, transmision: null, disponibilidad: "salon", precio_ars: 20_000_000, precio_anterior: 21_000_000, precio_bajo_en: "2026-12-10" }),
  auto("m", { marca: "Honda", modelo: "Wave", carroceria: "moto", cilindrada: 110, precio_ars: 3_000_000, busqueda: "hondawave2020" }),
];
const ids = (f, seccion) => filtrarStock(STOCK, { ...filtrosVacios(seccion), ...f }).autos.map((a) => a.id).join("");

test("sección: las motos sólo en /motos y la carrocería vacía cuenta como auto", () => {
  assert.equal(ids({}), "cbad");
  assert.equal(ids({}, "motos"), "m");
});
test("listas, rangos y datos vacíos", () => {
  assert.equal(ids({ marca: ["Ford", "Honda"] }), "b");
  assert.equal(ids({ precioMin: 10_000_000 }), "ad"); // sin precio no entra
  assert.equal(ids({ kmMax: 60000 }), "cad"); // sin km no entra
  assert.equal(ids({ transmision: ["manual"] }), "cba");
  assert.equal(ids({ baja: true }), "d");
  assert.equal(ids({ q: "ford ka" }), "b");
  assert.equal(ids({ cc: "hasta-150" }, "motos"), "m");
  assert.equal(ids({ cc: "600-mas" }, "motos"), "");
});
test("órdenes, con los vacíos donde los pone la base", () => {
  assert.equal(ids({ orden: "precio_asc" }), "badc");
  assert.equal(ids({ orden: "precio_desc" }), "cdab");
  assert.equal(ids({ orden: "nuevos" }), "cabd");
  assert.equal(ids({ orden: "km" }), "acdb");
  assert.equal(ids({ orden: "salon" }), "dbac");
  assert.equal(ids({ orden: "baja" }), "dbac");
});
test("páginas de 24 sin repetir ni saltear", () => {
  const muchos = Array.from({ length: 50 }, (_, i) => auto(String(i).padStart(2, "0")));
  const paginas = [1, 2, 3].map((page) => filtrarStock(muchos, { ...filtrosVacios(), page }));
  assert.deepEqual(paginas.map((p) => p.autos.length), [24, 24, 2]);
  assert.equal(new Set(paginas.flatMap((p) => p.autos.map((a) => a.id))).size, 50);
  assert.equal(paginas[0].total, 50);
});
