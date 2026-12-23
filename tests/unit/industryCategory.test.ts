import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { CompanyCategoryKey } from "../../src/lib/companyCategories";
import {
  MAPPED_INDUSTRIES,
  buildIndustryTable,
  excludedIndustries,
  planIndustryMapping,
  resolveIndustry,
} from "../../src/lib/companies/industryCategory";

/** The 68 stored industry values over the unclassified-leader population (read from production 2026-12-22). */
const STORED_VALUES = [
  "Software de ordenador", "Servicios financieros", "Petróleo y energía", "Tecnología y servicios  de la Información",
  "Formación profesional y coaching", "Ámbito sanitario y hospitalario", "Recursos humanos", "Seguros", "Mercados de capitales",
  "Banca", "Agua, luz, gas", "Ingeniería civil", "Telecomunicaciones", "Alimentos y bebidas", "Bienes inmuebles",
  "Administración de educación", "Construcción", "Inalámbrico", "Productos farmacéuticos", "Diseño gráfico",
  "Logística y cadena de suministros", "Renovables y medio ambiente", "Transporte/camiones/ferrocarril", "Entretenimiento",
  "Marketing y publicidad", "Ingeniería industrial o mecánica", "Ocio, viajes y turismo", "Restaurantes", "Aerolíneas/aviación",
  "Artículos y equipamiento de oficina", "Biotecnología", "Consultoría de gestión", "Gestión de inversiones", "Impresión",
  "Productos químicos", "Publicación", "Salud, bienestar y fitness", "Servicio al consumidor", "Servicios individuales y familiares",
  "Banca de inversión", "Desarrollo del programas", "Diseño", "Dispositivos médicos", "Juegos de apuestas y casinos",
  "Producción de alimentos", "Relaciones públicas y comunicaciones", "Textiles", "Artículos deportivos", "Automoción",
  "Bienes de consumo", "Bienes inmuebles comerciales", "Contabilidad", "Deportes", "E-Learning", "Educación primaria/secundaria",
  "Educación superior", "Electrónica de consumo", "Investigación de mercado", "Maquinaria", "Materiales de construcción",
  "Medios de difusión", "Minería y metales", "Minoristas", "Nanotecnología", "Práctica médica", "Producción de medios",
  "Productos de papel y forestales", "Seguridad informática y de red",
];

/** EXCLUDED_CATEGORIES as written in discovery.ts. That file imports the database, so unit tests read its source. */
function realExcludedCategories(): CompanyCategoryKey[] {
  const src = readFileSync("src/lib/hiring/discovery.ts", "utf8");
  const m = /export const EXCLUDED_CATEGORIES: CompanyCategoryKey\[\] = \[([\s\S]*?)\];/.exec(src);
  assert.ok(m, "EXCLUDED_CATEGORIES literal not found in discovery.ts");
  const body = m[1].replace(/\/\/.*$/gm, "");
  return [...body.matchAll(/"([a-z_]+)"/g)].map((x) => x[1] as CompanyCategoryKey);
}

test("totality: the table holds exactly the 68 stored values and each resolves to a decision or a named ambiguity", () => {
  assert.equal(STORED_VALUES.length, 68);
  assert.deepEqual([...MAPPED_INDUSTRIES].sort(), [...STORED_VALUES].sort());
  for (const v of STORED_VALUES) assert.notEqual(resolveIndustry(v).kind, "unmapped", v);
});

test("a missing or unseen industry is a named unmapped outcome, never a category", () => {
  assert.deepEqual(resolveIndustry(null), { kind: "unmapped", reason: "no_industry", industry: null });
  assert.deepEqual(resolveIndustry("   "), { kind: "unmapped", reason: "no_industry", industry: null });
  assert.deepEqual(resolveIndustry("Zoología cuántica"), { kind: "unmapped", reason: "unknown_industry", industry: "Zoología cuántica" });
});

test("lookup ignores spacing and case: the stored double-space value resolves from its single-space spelling", () => {
  const stored = resolveIndustry("Tecnología y servicios  de la Información");
  assert.equal(stored.kind, "ambiguous");
  assert.deepEqual(resolveIndustry("  tecnología y servicios de la información "), stored);
});

test("two entries that normalize to the same key make the table refuse to build", () => {
  const entry = { kind: "category", category: "health", basis: "judgement", note: "" } as const;
  assert.throws(() => buildIndustryTable({ "Salud": entry, "salud ": entry }), /normalize to/);
});

test("no industry ever yields a synthetic category or `independent`", () => {
  const banned = new Set(["unclassified", "no_company", "independent"]);
  for (const v of STORED_VALUES) {
    const r = resolveIndustry(v);
    const cats = r.kind === "category" ? [r.category] : r.kind === "ambiguous" ? [...r.candidates] : [];
    for (const c of cats) assert.ok(!banned.has(c), `${v} -> ${c}`);
  }
});

test("every ambiguity has two distinct candidates, a leaning among them, and a tie-breaker", () => {
  let seen = 0;
  for (const v of STORED_VALUES) {
    const r = resolveIndustry(v);
    if (r.kind !== "ambiguous") continue;
    seen += 1;
    assert.ok(new Set(r.candidates).size >= 2, `${v}: needs 2 distinct candidates`);
    assert.ok(r.candidates.includes(r.leaning), `${v}: leaning must be a candidate`);
    assert.ok(r.tieBreaker.trim().length > 20, `${v}: needs a tie-breaker`);
  }
  assert.ok(seen > 0);
});

test("the competitor bucket is never decided into an eligible category", () => {
  const excluded = realExcludedCategories();
  for (const v of ["Software de ordenador", "Tecnología y servicios  de la Información", "Desarrollo del programas"]) {
    const r = resolveIndustry(v);
    const decidedEligible = r.kind === "category" && !excluded.includes(r.category);
    assert.ok(!decidedEligible, `${v} must be ambiguous or an excluded category`);
    if (r.kind === "ambiguous") assert.ok(excluded.includes(r.leaning), `${v}: the suggestion must fail closed`);
  }
});

test("the industries decided INTO an excluded category are exactly the pinned two", () => {
  const excluded = realExcludedCategories();
  assert.ok(excluded.includes("software_services") && excluded.includes("other"), "parsed list looks wrong");
  assert.deepEqual(excludedIndustries(excluded), ["Diseño", "Diseño gráfico"]);
});

test("real estate stays energy_industry, the project's deliberate precedent", () => {
  for (const v of ["Bienes inmuebles", "Bienes inmuebles comerciales"]) {
    const r = resolveIndustry(v);
    assert.equal(r.kind === "category" && r.category, "energy_industry");
  }
});

const ROWS = Object.freeze([
  Object.freeze({ companyKey: "k1", industry: "Diseño" }),
  Object.freeze({ companyKey: "k2", industry: "Seguros" }),
  Object.freeze({ companyKey: "k3", industry: "Software de ordenador" }),
  Object.freeze({ companyKey: "k4", industry: null }),
  Object.freeze({ companyKey: "k5", industry: "Zoología cuántica" }),
]);

test("the planner is pure: frozen input, same call twice gives the same plan", () => {
  const excluded = realExcludedCategories();
  const a = planIndustryMapping(ROWS, excluded);
  const b = planIndustryMapping(ROWS, excluded);
  assert.deepEqual(a, b);
  assert.equal(ROWS.length, 5);
});

test("the planner writes only decided rows and takes exclusion from the list it is given", () => {
  const excluded = realExcludedCategories();
  const plan = planIndustryMapping(ROWS, excluded);
  assert.deepEqual(plan.map((p) => p.outcome), ["write", "write", "needs_decision", "unmapped", "unmapped"]);
  assert.equal(plan[0].outcome === "write" && plan[0].excluded, true);
  assert.equal(plan[1].outcome === "write" && plan[1].excluded, false);
  const lax = planIndustryMapping(ROWS, []);
  assert.equal(lax[0].outcome === "write" && lax[0].excluded, false);
});
