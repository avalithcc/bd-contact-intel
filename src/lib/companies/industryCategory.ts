/**
 * Stored `company.industry` (LinkedIn's Spanish taxonomy) -> `company_category` key.
 *
 * Why a table and not a model: a keyword/model judgement already got tender relevance wrong ("sistema" is also drainage
 * and CCTV). A fixed vocabulary mapped once, and reviewed by a human, beats a per-company guess.
 *
 * Every value that existed over the unclassified-leader population on 2026-12-22 (68 of them) is present. Three outcomes
 * exist and none of them is a silent default:
 *  - `category`: a decided mapping. `basis` says whether it follows rows already in `company_category` ("precedent",
 *    measured as the modal category among already-classified companies carrying the same industry) or is a judgement
 *    where the table has no usable precedent.
 *  - `ambiguous`: two or more categories fit and the choice is a human's. Never written. `leaning` is only a suggestion.
 *  - `unmapped`: no industry stored, or a value this table has never seen. Never written.
 *
 * A mapping is also an exclusion decision: EXCLUDED_CATEGORIES (src/lib/hiring/discovery.ts) keeps a company out of
 * discovery. That list is passed IN (this module stays DB-free so it can be unit tested), never copied here.
 */
import type { CompanyCategoryKey } from "@/lib/companyCategories";

/** Categories an industry may ever produce. `unclassified`/`no_company` are synthetic, `independent` means "a person". */
export type MappableCategory = Exclude<CompanyCategoryKey, "unclassified" | "no_company" | "independent">;

export type MappingBasis = "precedent" | "judgement";

export type IndustryResolution =
  | { kind: "category"; category: MappableCategory; basis: MappingBasis; note: string }
  | { kind: "ambiguous"; candidates: readonly MappableCategory[]; leaning: MappableCategory; tieBreaker: string; note: string }
  | { kind: "unmapped"; reason: "no_industry" | "unknown_industry"; industry: string | null };

type Entry = Exclude<IndustryResolution, { kind: "unmapped" }>;

const cat = (category: MappableCategory, basis: MappingBasis, note: string): Entry => ({ kind: "category", category, basis, note });
const amb = (leaning: MappableCategory, others: MappableCategory[], tieBreaker: string, note: string): Entry => ({
  kind: "ambiguous",
  candidates: [leaning, ...others],
  leaning,
  tieBreaker,
  note,
});

const SOFTWARE_TIEBREAK =
  "Do not write on industry alone. Read the company's own description: sells a product to others -> product_saas; builds software for clients -> software_services (excluded); neither -> other.";

/**
 * KEYS ARE THE STORED STRINGS, typos and double spaces included, so a diff against production is a plain string compare.
 * Lookup goes through industryKey(), so spacing and case never decide a match.
 * Notes cite "precedent N/M" = the modal category held N of M already-classified companies with that industry.
 */
const RAW_MAPPING: Record<string, Entry> = {
  // --- The competitor bucket. Precedent is NOT strong enough to decide it: of 237 classified "Software de ordenador"
  // companies only 45% are software_services, 18% product_saas, 19% other. Writing an eligible category would leak
  // competitors; writing software_services would hard-label ~55% of them wrongly. Both are the owner's call.
  "Software de ordenador": amb("software_services", ["product_saas", "other"], SOFTWARE_TIEBREAK, "precedent 106/237 software_services"),
  "Tecnología y servicios  de la Información": amb("software_services", ["product_saas", "other"], SOFTWARE_TIEBREAK, "precedent 46/80 software_services"),
  "Desarrollo del programas": amb("software_services", ["product_saas", "other"], SOFTWARE_TIEBREAK, "stored typo of software development; precedent n=2, split"),

  // --- Financial. `Servicios financieros` was named as a bank-vs-fintech tie, but every candidate here is eligible and the
  // table is decisive (60/74 fintech_payments), so precedent decides it and the choice cannot change an exclusion.
  "Servicios financieros": cat("fintech_payments", "precedent", "precedent 60/74 (banking_insurance only 3)"),
  "Mercados de capitales": cat("fintech_payments", "precedent", "precedent 5/8"),
  "Banca de inversión": cat("fintech_payments", "precedent", "precedent 5/7"),
  "Gestión de inversiones": cat("fintech_payments", "judgement", "n=1 precedent fintech_payments; same family as capital markets"),
  "Banca": amb("banking_insurance", ["fintech_payments"], "Neobank, wallet or payments product -> fintech_payments; chartered or traditional bank -> banking_insurance. Both eligible.", "precedent 19/32 banking_insurance vs 12/32 fintech_payments, under the 60% bar"),
  "Seguros": cat("banking_insurance", "precedent", "precedent 8/12"),

  // --- Real economy. Real estate is energy_industry on purpose (five existing rows); it is the "industry" bucket.
  "Petróleo y energía": cat("energy_industry", "precedent", "precedent 7/8"),
  "Agua, luz, gas": cat("energy_industry", "precedent", "precedent 3/3"),
  "Renovables y medio ambiente": cat("energy_industry", "precedent", "precedent 1/1"),
  "Bienes inmuebles": cat("energy_industry", "precedent", "real estate is filed energy_industry (5 existing rows)"),
  "Bienes inmuebles comerciales": cat("energy_industry", "precedent", "real estate, as above"),
  "Maquinaria": cat("energy_industry", "precedent", "precedent 1/1"),
  "Ingeniería civil": cat("energy_industry", "judgement", "no majority in the table (n=3, all different); infrastructure sits with industry"),
  "Ingeniería industrial o mecánica": cat("energy_industry", "judgement", "no majority in the table; like Maquinaria"),
  "Construcción": cat("energy_industry", "judgement", "no majority in the table; like real estate"),
  "Materiales de construcción": cat("energy_industry", "judgement", "no majority in the table; like real estate"),
  "Minería y metales": cat("energy_industry", "judgement", "no rows in the table; resources sit with energy_industry"),
  "Productos de papel y forestales": cat("energy_industry", "judgement", "no rows in the table; like agriculture (energy_industry)"),
  "Impresión": amb("other", ["product_saas", "energy_industry"], "Print-tech or software for print -> product_saas; a print shop or manufacturer -> energy_industry; otherwise other (excluded).", "n=2 precedent product_saas, under the n=3 bar and implausible for printers"),
  "Productos químicos": amb("energy_industry", ["ecommerce_retail"], "Manufacturer of industrial inputs -> energy_industry; consumer goods brand -> ecommerce_retail. Both eligible.", "n=1 precedent ecommerce_retail contradicts the industrial reading"),
  "Automoción": amb("energy_industry", ["ecommerce_retail", "travel_logistics"], "Manufacturer -> energy_industry; dealer or parts retailer -> ecommerce_retail; fleet or mobility service -> travel_logistics. All eligible.", "no rows in the table"),

  // --- Health.
  "Ámbito sanitario y hospitalario": cat("health", "judgement", "clinic networks and care providers are health"),
  "Productos farmacéuticos": cat("health", "precedent", "precedent 2/2"),
  "Biotecnología": cat("health", "judgement", "no rows in the table"),
  "Salud, bienestar y fitness": cat("health", "judgement", "no rows in the table"),
  "Dispositivos médicos": cat("health", "judgement", "no rows in the table"),
  "Práctica médica": cat("health", "judgement", "clinics are health"),
  "Nanotecnología": amb("other", ["health", "product_saas"], "Medical or diagnostics -> health; a software or platform product -> product_saas; materials research -> other (excluded).", "no rows in the table; one company"),

  // --- Retail, goods, food.
  "Alimentos y bebidas": cat("ecommerce_retail", "precedent", "precedent 5/6"),
  "Producción de alimentos": cat("ecommerce_retail", "precedent", "precedent 1/1"),
  "Restaurantes": cat("ecommerce_retail", "precedent", "precedent 1/1"),
  "Minoristas": cat("ecommerce_retail", "precedent", "precedent 6/10"),
  "Textiles": cat("ecommerce_retail", "precedent", "precedent 1/1"),
  "Bienes de consumo": cat("ecommerce_retail", "precedent", "precedent 1/1"),
  "Electrónica de consumo": cat("ecommerce_retail", "precedent", "precedent 1/1"),
  "Artículos deportivos": cat("ecommerce_retail", "judgement", "consumer goods, filed with the marketplaces"),
  "Artículos y equipamiento de oficina": cat("ecommerce_retail", "judgement", "consumer goods, filed with the marketplaces"),

  // --- Travel and logistics.
  "Logística y cadena de suministros": cat("travel_logistics", "precedent", "precedent 4/6"),
  "Transporte/camiones/ferrocarril": cat("travel_logistics", "precedent", "precedent 4/5"),
  "Aerolíneas/aviación": cat("travel_logistics", "precedent", "precedent 4/5"),
  "Ocio, viajes y turismo": cat("travel_logistics", "judgement", "travel platforms are filed travel_logistics; table split 2/4"),

  // --- Media and telecom.
  "Telecomunicaciones": cat("telecom_media", "judgement", "the category's own definition; table is noisy (n=4)"),
  "Inalámbrico": cat("telecom_media", "judgement", "wireless carriers; table is noise (n=2)"),
  "Marketing y publicidad": cat("telecom_media", "precedent", "precedent 2/3; marketing agencies and adtech are filed here"),
  "Relaciones públicas y comunicaciones": cat("telecom_media", "judgement", "like marketing agencies"),
  "Entretenimiento": cat("telecom_media", "judgement", "game studios are filed telecom_media"),
  "Juegos de apuestas y casinos": cat("telecom_media", "precedent", "precedent 2/2"),
  "Medios de difusión": cat("telecom_media", "precedent", "precedent 2/2"),
  "Producción de medios": cat("telecom_media", "judgement", "media"),
  "Publicación": cat("telecom_media", "judgement", "newspapers are filed telecom_media"),
  "Deportes": amb("other", ["telecom_media"], "Sports media or league -> telecom_media; club, venue or equipment -> other (excluded).", "n=1 precedent other"),

  // --- Education and government.
  "Administración de educación": cat("government_education", "judgement", "no majority in the table (n=3)"),
  "Educación primaria/secundaria": cat("government_education", "judgement", "schools"),
  "Educación superior": cat("government_education", "precedent", "precedent 1/1"),
  "E-Learning": amb("government_education", ["product_saas"], "Courses sold to learners -> government_education; a platform sold to companies -> product_saas. Both eligible.", "no rows in the table"),
  "Formación profesional y coaching": amb("other", ["government_education", "consulting_big4"], "Bootcamp or institute -> government_education; coaching or advisory firm -> consulting_big4; individual coach -> other (excluded).", "table scatters (other 5, software_services 5, consulting_big4 3 of 19)"),

  // --- Services.
  "Consultoría de gestión": cat("consulting_big4", "judgement", "the category's own definition"),
  "Contabilidad": cat("consulting_big4", "judgement", "accounting firms sit with Big4; table split n=4"),
  "Investigación de mercado": cat("consulting_big4", "judgement", "advisory research"),
  "Diseño": cat("software_services", "precedent", "precedent 10/13; EXCLUDED: design agencies are filed software_services"),
  "Diseño gráfico": cat("software_services", "precedent", "precedent 3/4; EXCLUDED: design agencies are filed software_services"),
  "Seguridad informática y de red": cat("product_saas", "precedent", "precedent 1/1"),
  "Recursos humanos": amb("software_services", ["product_saas", "other"], "HR software sold to companies -> product_saas; staffing or talent vendor (competes with us) -> software_services (excluded); advisory only -> other.", "precedent 9/18 software_services, 5 product_saas"),
  "Servicio al consumidor": amb("other", ["ecommerce_retail", "software_services"], "Call-centre or BPO vendor -> software_services (excluded); a retailer's service arm -> ecommerce_retail.", "n=1 precedent other"),
  "Servicios individuales y familiares": amb("other", ["health", "government_education"], "Care or therapy provider -> health; social programme -> government_education; otherwise other (excluded).", "n=1 precedent ecommerce_retail looks wrong"),
};

/** The ONE key builder: used to index the table and to look values up. NFC, trimmed, whitespace collapsed, lower-cased. */
export function industryKey(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

export function buildIndustryTable(raw: Record<string, Entry>): ReadonlyMap<string, Entry> {
  const out = new Map<string, Entry>();
  for (const [stored, entry] of Object.entries(raw)) {
    const key = industryKey(stored);
    if (out.has(key)) throw new Error(`industry mapping has two entries that normalize to "${key}"`);
    out.set(key, entry);
  }
  return out;
}

const TABLE = buildIndustryTable(RAW_MAPPING);

/** The stored industry strings this module knows, as written above. */
export const MAPPED_INDUSTRIES: readonly string[] = Object.keys(RAW_MAPPING);

export function resolveIndustry(industry: string | null | undefined): IndustryResolution {
  if (industry == null || industry.trim() === "") return { kind: "unmapped", reason: "no_industry", industry: null };
  const hit = TABLE.get(industryKey(industry));
  return hit ?? { kind: "unmapped", reason: "unknown_industry", industry };
}

export type PlannedOutcome =
  | { companyKey: string; outcome: "write"; category: MappableCategory; excluded: boolean; basis: MappingBasis }
  | { companyKey: string; outcome: "needs_decision"; leaning: MappableCategory; candidates: readonly MappableCategory[]; leaningExcluded: boolean }
  | { companyKey: string; outcome: "unmapped"; reason: "no_industry" | "unknown_industry" };

/**
 * Pure: reads its inputs, returns new objects. Only `write` outcomes would ever become `company_category` rows.
 * `excluded` is EXCLUDED_CATEGORIES from discovery.ts, supplied by the caller.
 */
export function planIndustryMapping(
  rows: readonly { companyKey: string; industry: string | null }[],
  excluded: readonly CompanyCategoryKey[],
): PlannedOutcome[] {
  return rows.map(({ companyKey, industry }): PlannedOutcome => {
    const r = resolveIndustry(industry);
    if (r.kind === "category") {
      return { companyKey, outcome: "write", category: r.category, excluded: excluded.includes(r.category), basis: r.basis };
    }
    if (r.kind === "ambiguous") {
      return { companyKey, outcome: "needs_decision", leaning: r.leaning, candidates: [...r.candidates], leaningExcluded: excluded.includes(r.leaning) };
    }
    return { companyKey, outcome: "unmapped", reason: r.reason };
  });
}

/** Industries whose decided mapping lands in an excluded category: the list a reviewer must read as exclusions. */
export function excludedIndustries(excluded: readonly CompanyCategoryKey[]): string[] {
  return MAPPED_INDUSTRIES.filter((s) => {
    const r = resolveIndustry(s);
    return r.kind === "category" && excluded.includes(r.category);
  }).sort();
}
