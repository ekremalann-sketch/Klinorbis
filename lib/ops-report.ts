// Operasyon raporu: yalnız gerçek işlem kayıtlarından hesaplanır; kayıt yoksa değer null ("veri yok") döner.
// Yönetici ve gözetim rolleri kurum toplamını, birim sorumlusu yalnız kendi birimlerini görür. Klinik gösterge yoktur.
import { institutionOf, isMain } from "./institution";
import { sql } from "drizzle-orm";
import type { getDb } from "../db";
import { unitLabelOf } from "./guided-intake";
import { coordScope } from "./hospital-coordination";
import { SecurityError, type RequestActor } from "./security";
import { STEP_LABELS, type StepKind } from "./visit-steps";

type Db = ReturnType<typeof getDb>;
export type ReportRow = { group: string; label: string; value: number | null; unit: "adet" | "dk" | "sn"; note: string };
const median = (values: number[]) => { const v = values.filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b); return v.length ? Math.round(v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null; };

export async function operationsReport(db: Db, actor: RequestActor, days = 7, now = Date.now()) {
  if (!actor.canSeeAllUnits && actor.role !== "unit_manager") throw new SecurityError(403, "Raporu birim sorumlusu ve yönetim görür.", "REPORT_SCOPE_DENIED");
  if (!actor.canSeeAllUnits) await coordScope(actor, institutionOf(actor));
  const since = now - days * 86_400_000, all = actor.canSeeAllUnits, units = sql`(SELECT value FROM json_each(${JSON.stringify(actor.unitCodes)}))`;
  const own = institutionOf(actor), main = isMain(actor);
  // institution sütunu olan tablolarda kurum ve birim süzgeci birlikte uygulanır.
  const mine = (column: string) => sql`(${sql.raw(column.includes(".") ? `${column.split(".")[0]}.institution` : "institution")}=${own}${all ? sql`` : sql` AND ${sql.raw(column)} IN ${units}`})`;
  const rows: ReportRow[] = [], add = (group: string, label: string, value: number | null, unit: ReportRow["unit"], note: string) => rows.push({ group, label, value, unit, note });
  const count = async (q: ReturnType<typeof sql>) => Number((await db.all<{ n: number }>(q))[0]?.n ?? 0);

  const visits = await db.all<{ opened_at: number; closed_at: number | null; decided: number | null; outcome: string | null }>(sql`SELECT opened_at,closed_at,discharge_decided_at AS decided,outcome FROM patient_visits WHERE ${main ? sql`1=1` : sql`1=0`} AND opened_at>=${since} AND ${all ? sql`1=1` : sql`(care_unit IN ${units} OR branch_unit IN ${units})`}`);
  const exits = visits.filter((v) => v.closed_at && v.decided && v.outcome !== "ayrildi");
  add("Hasta akışı", "Açılan ziyaret", visits.length, "adet", "Takma adlı kayıtlar");
  add("Hasta akışı", "Çıkış kararından fiziksel çıkışa", median(exits.map((v) => (v.closed_at! - v.decided!) / 60_000)), "dk", `Ortanca · ${exits.length} çıkış`);
  const steps = await db.all<{ kind: string; wait: number | null; total: number | null }>(sql`SELECT c.step_kind AS kind,((SELECT MIN(h.created_at) FROM process_chain_hops h WHERE h.chain_reference=c.reference AND h.action='kabul_edildi')-c.created_at)/60000.0 AS wait,(c.closed_at-c.created_at)/60000.0 AS total
    FROM process_chains c WHERE c.visit_reference IS NOT NULL AND c.created_at>=${since} AND c.status<>'reddedildi' AND ${mine("c.current_unit_code")}`);
  for (const kind of [...new Set(steps.map((s) => s.kind))]) {
    const own = steps.filter((s) => s.kind === kind), waits = own.filter((s) => s.wait !== null).map((s) => s.wait!);
    add("Adım bekleme", STEP_LABELS[kind as StepKind] ?? kind, median(waits), "dk", `İletimden kabule ortanca · ${waits.length}/${own.length} adım`);
  }

  const jobs = await db.all<{ kind: string; created_at: number; done: number | null; bed_unit: string }>(sql`SELECT j.kind,j.created_at,(SELECT MIN(l.at) FROM simops_log l WHERE l.tenant=j.tenant AND l.resource=j.id AND l.action IN ('job.inspect','job.deliver')) AS done,b.unit AS bed_unit
    FROM simops_jobs j JOIN simops_beds b ON b.tenant=j.tenant AND b.id=j.bed WHERE j.tenant=${own} AND j.kind IN ('cleaning','transport') AND j.created_at>=${since} AND ${all ? sql`1=1` : sql`(b.unit IN ${units} OR j.unit IN ${units})`}`);
  for (const [kind, label] of [["cleaning", "Yatak dönüşü: ayrılıştan hazır yatağa"], ["transport", "Hasta nakli: istekten teslime"]] as const) {
    const own = jobs.filter((j) => j.kind === kind), done = own.filter((j) => j.done);
    add("Yatak ve taşıma", label, median(done.map((j) => (j.done! - j.created_at) / 60_000)), "dk", `Ortanca · ${done.length} biten, ${own.length - done.length} süren`);
  }

  add("SKS ve kalite", "Yapılan periyodik kontrol", await count(sql`SELECT count(*) n FROM sks_periodic_checks WHERE created_at>=${since} AND ${mine("unit_code")}`), "adet", "Dönem içinde");
  add("SKS ve kalite", "Uygunsuz sonuç", await count(sql`SELECT count(*) n FROM sks_periodic_checks WHERE created_at>=${since} AND status LIKE 'uygunsuz%' AND ${mine("unit_code")}`), "adet", "Kalite kaydı açılır");
  add("SKS ve kalite", "Açık olay, şikâyet ve DÖF", await count(sql`SELECT count(*) n FROM quality_incidents WHERE status NOT IN ('kapandi','reddedildi') AND ${mine("owner_unit")}`), "adet", "Şu an açık");
  add("SKS ve kalite", "Depoda bekleyen tıbbi atık", await count(sql`SELECT count(*) n FROM medical_waste_logs WHERE status='depoda' AND ${mine("unit_code")}`), "adet", "Şu an depoda");

  if (all && main) {
    const codes = await db.all<{ called_at: number; acked_at: number | null; arrived_at: number | null }>(sql`SELECT called_at,acked_at,arrived_at FROM emergency_codes WHERE drill=0 AND called_at>=${since}`);
    add("Renkli kodlar", "Gerçek çağrı", codes.length, "adet", "Tatbikatlar hariç");
    add("Renkli kodlar", "Çağrıdan varışa", median(codes.filter((c) => c.arrived_at).map((c) => (c.arrived_at! - c.called_at) / 1000)), "sn", "Ortanca");
  }
  const late = await db.all<{ unit: string; n: number }>(sql`SELECT current_unit_code AS unit,count(*) n FROM process_chains WHERE status IN ('acik','islemde','onay_bekliyor') AND sla_due_at IS NOT NULL AND sla_due_at<${now} AND ${mine("current_unit_code")} GROUP BY current_unit_code ORDER BY n DESC LIMIT 5`);
  add("Süreç işleri", "Hedefi aşan açık iş", late.reduce((n, x) => n + Number(x.n), 0), "adet", late.length ? late.map((x) => `${unitLabelOf(x.unit)} ${x.n}`).join(" · ") : "Geciken iş yok");
  add("Süreç işleri", "Depoda onay veya çıkış bekleyen istek", await count(sql`SELECT count(*) n FROM process_chains WHERE step_kind='depo' AND status IN ('acik','islemde') AND ${mine("current_unit_code")}`), "adet", "Şu an açık");
  return { days, generatedAt: now, scope: all ? "Tüm hastane" : actor.unitCodes.map(unitLabelOf).join(", "), rows };
}
