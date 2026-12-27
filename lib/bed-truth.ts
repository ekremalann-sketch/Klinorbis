// Yatak verisinin tek kaynağı: yatak panosu (simops_beds). Komuta merkezi, kapasite, raporlar ve hatırlatmalar bu
// dosyadaki kuralla sayar; hiçbir ekran kendi yatak hesabını tutmaz.
import { sql, type SQL } from "drizzle-orm";
import type { getDb } from "../db";
import { BOARD_STATES, boardState, type BoardStateKey } from "./bed-board";
import { unitLabelOf } from "./guided-intake";

type Db = ReturnType<typeof getDb>;
export const HOLD_MS = 30 * 60_000;
const HELD = (now: number) => sql`EXISTS (SELECT 1 FROM simops_reservations r JOIN simops_jobs j ON j.tenant=r.tenant AND j.id=r.job WHERE r.tenant=b.tenant AND r.bed=b.id AND (j.status='active' OR (j.status IN ('offered','queued','accepted') AND j.created_at>${now - HOLD_MS})))`;
/** "b" takma adlı simops_beds satırı şu an yeni hasta alabilir mi (hospital-coordination.bedReady ile aynı kural + ayırma yok). */
export const bedReadySql = (now: number): SQL => sql`(b.physical='departed' AND b.hbys='vacant' AND b.cleaning='ready' AND b.technical=1 AND b.staffed=1 AND b.review=0 AND b.observed_at IS NOT NULL AND b.observed_at<=${now + 60_000} AND NOT ${HELD(now)})`;

export type BedCounts = Record<BoardStateKey, number> & { toplam: number; ayrilmis: number };
export type UnitBeds = { unitCode: string; unitName: string; counts: BedCounts };
const empty = (): BedCounts => ({ toplam: 0, ayrilmis: 0, dolu: 0, kirli: 0, temizleniyor: 0, kontrol: 0, hazir: 0, engelli: 0 });

/** Birim birim yatak durumu. units verilirse yalnız o birimler (yetki kapsamı çağıranındır). */
export async function bedSummary(db: Db, units: string[] | null = null, now = Date.now()): Promise<{ total: BedCounts; units: UnitBeds[]; installed: boolean }> {
  const rows = await db.all<{ unit: string; physical: string; hbys: string; cleaning: string; technical: number; staffed: number; review: number; observed_at: number | null; ready: number; held: number }>(sql`SELECT b.unit,b.physical,b.hbys,b.cleaning,b.technical,b.staffed,b.review,b.observed_at,
    ${bedReadySql(now)} AS ready, ${HELD(now)} AS held FROM simops_beds b ${units ? sql`WHERE b.unit IN (SELECT value FROM json_each(${JSON.stringify(units)}))` : sql``}`);
  const total = empty(), by = new Map<string, BedCounts>();
  for (const r of rows) {
    const state = boardState({ ...r, ready: !!r.ready, stale: !r.observed_at }).key;
    const own = by.get(r.unit) ?? empty(); by.set(r.unit, own);
    for (const c of [total, own]) { c.toplam++; c[state]++; if (r.held) c.ayrilmis++; }
  }
  return { total, installed: rows.length > 0, units: [...by].map(([unitCode, counts]) => ({ unitCode, unitName: unitLabelOf(unitCode), counts })).sort((a, b) => a.unitName.localeCompare(b.unitName, "tr")) };
}
/** Doluluk yüzdesi: dolu ÷ (toplam − kullanılamaz). Yatak yoksa null ("veri yok"). */
export function occupancyPct(c: BedCounts): number | null { const usable = c.toplam - c.engelli; return usable > 0 ? Math.round((c.dolu / usable) * 100) : null; }
export { BOARD_STATES };
