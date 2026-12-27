// Temizlik, taşıma ve inceleme işlerinin hedef süreleri kurum ayarıdır (flow_settings). Ayar girilmemiş hedefte
// COORD_RULES içindeki ürün varsayılanı kullanılır; ekranda "varsayılan" olarak belirtilir.
import { sql } from "drizzle-orm";
import type { getDb } from "../db";
import { COORD_RULES, type CoordRules } from "./coord-rules";
import { MAIN_INSTITUTION } from "./institution";

const FIELDS = { acceptMin: "kabul", doneMin: "bitirme", checkMin: "kontrol" } as const;
export const COORD_SETTINGS = Object.entries(COORD_RULES).flatMap(([kind, rule]) => (Object.entries(FIELDS) as [keyof typeof FIELDS, string][])
  .filter(([field]) => rule[field] > 0).map(([field, text]) => ({ key: `is-${kind}-${field}`, kind: kind as keyof CoordRules, field, label: `${rule.label} · ${text}`, defaultMinutes: rule[field] })));

export async function coordRules(db: ReturnType<typeof getDb>, institution = MAIN_INSTITUTION): Promise<CoordRules> {
  const rules = structuredClone(COORD_RULES) as unknown as CoordRules;
  if (institution !== MAIN_INSTITUTION) return rules; // Ayar tablosu ana kurumundur.
  const rows = await db.all<{ key: string; minutes: number | null }>(sql`SELECT step_kind AS key,target_minutes AS minutes FROM flow_settings WHERE step_kind LIKE 'is-%'`);
  for (const s of COORD_SETTINGS) { const own = rows.find((r) => r.key === s.key)?.minutes; if (own) rules[s.kind][s.field] = own; }
  return rules;
}
