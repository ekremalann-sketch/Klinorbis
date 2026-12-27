// Süre hatırlatmaları: hedefi aşan süreç zincirleri, yatış sayaçları (2 sa / 8 sa), tıbbi atık depo süresi, vadesi geçen
// periyodik kontroller ve DÖF terminleri. Yalnız haber verir: iş atamaz, kapatmaz, klinik öncelik üretmez.
//
// Her eşik için ops_reminders satırı ile bildirimler aynı atomik yazımdadır; satır varsa bildirim yeniden üretilmez.
import { MAIN_INSTITUTION } from "./institution";
import { sql } from "drizzle-orm";
import type { getDb } from "../db";
import { opsReminders } from "../db/schema";
import { admissionTimer, DECISION_LIMIT_MIN, DECISION_WARN_MIN, ER_LIMIT_MIN, ER_WARN_MIN, minutesText } from "./admission-timers";
import { isStateConflict } from "./audit";
import { automationStopped } from "./automation-policy";
import { bedReadySql } from "./bed-truth";
import { chainPathOf } from "./chain-path";
import { unitLabelOf } from "./guided-intake";
import { notificationStatements, roleRecipients, unitRecipients, type NotificationInput } from "./notifications";

type Db = ReturnType<typeof getDb>;
const MIN = 60_000, HOUR = 60 * MIN;
const BATCH = 200;
/** Hedef aşımından bu kadar dakika sonra operasyon yöneticisine yükselir (kurum ayarı niteliğinde ürün varsayılanı). */
export const REMINDER_SECOND_MINUTES = 30;

async function once(db: Db, key: string, recipients: string[], input: Omit<NotificationInput, "key">, now: Date) {
  const to = [...new Set(recipients)];
  if (!to.length) return 0;
  try {
    await db.batch([db.insert(opsReminders).values({ key, createdAt: now }), ...notificationStatements(db, to, { ...input, key }, now)] as unknown as Parameters<Db["batch"]>[0]);
    return 1;
  } catch (error) {
    if (isStateConflict(error)) return 0; // Bu eşik başka bir turda bildirildi.
    throw error;
  }
}
const pending = (key: ReturnType<typeof sql>) => sql`NOT EXISTS (SELECT 1 FROM ops_reminders m WHERE m.key=${key})`;
const cache = (load: (unit: string) => Promise<string[]>) => { const seen = new Map<string, Promise<string[]>>(); return (unit: string) => { if (!seen.has(unit)) seen.set(unit, load(unit)); return seen.get(unit)!; }; };

export async function runOpsReminders(db: Db, now = new Date()) {
  if (await automationStopped(db)) return { sent: 0, paused: true };
  const t = now.getTime();
  // Alıcılar kaydın kurumundan seçilir; anahtar "kurum|birim" biçimindedir.
  const opsOf = cache((institution) => roleRecipients(db, "operations_manager", institution));
  const managersOf = cache(async (key) => { const [institution, unit] = key.split("|"); const own = await unitRecipients(db, unit, ["unit_manager"], institution); return own.length ? own : opsOf(institution); });
  const managers = (institution: string, unit: string) => managersOf(`${institution}|${unit}`);
  let sent = 0;

  // 1) Süreç zincirleri: hedef aşılınca birim sorumlusu (ve işi üstlenen), 30 dk sonra operasyon yöneticisi.
  for (const level of [1, 2] as const) {
    const chains = await db.all<{ reference: string; title: string; current_unit_code: string; current_owner: string | null; sla_due_at: number; visit_reference: string | null; step_kind: string | null; institution: string }>(sql`SELECT reference,title,current_unit_code,current_owner,sla_due_at,visit_reference,step_kind,institution FROM process_chains c
      WHERE status IN ('acik','islemde','onay_bekliyor') AND sla_due_at<=${t - (level - 1) * REMINDER_SECOND_MINUTES * MIN} AND ${pending(sql`'chain-late:'||c.reference||':'||c.current_unit_code||':'||${level}`)} ORDER BY sla_due_at LIMIT ${BATCH}`);
    for (const c of chains) {
      const late = Math.floor((t - c.sla_due_at) / MIN), unit = unitLabelOf(c.current_unit_code);
      const to = level === 1 ? [...await managers(c.institution, c.current_unit_code), ...(c.current_owner ? [c.current_owner] : [])] : await opsOf(c.institution);
      sent += await once(db, `chain-late:${c.reference}:${c.current_unit_code}:${level}`, to, { kind: "escalation", title: level === 1 ? `Geciken iş: ${unit}` : `Yönetime yükseldi: ${unit}`, detail: `${c.title} · hedef süre ${minutesText(late)} aşıldı.`, path: chainPathOf({ reference: c.reference, visitReference: c.visit_reference, stepKind: c.step_kind }) }, now);
    }
  }

  // 2) Yatış bekleyenler: karardan 90. dk uyarı, 120. dk aşım; acilde 6. saat uyarı, 8. saat aşım.
  const admissions = await db.all<{ tenant: string; id: string; patient: string; target_unit: string; arrived_at: number; decided_at: number; recorded_by: string }>(sql`SELECT tenant,id,patient,target_unit,arrived_at,decided_at,recorded_by FROM simops_admissions
    WHERE placed_at IS NULL AND (decided_at<=${t - DECISION_WARN_MIN * MIN} OR arrived_at<=${t - ER_WARN_MIN * MIN}) ORDER BY decided_at LIMIT ${BATCH}`);
  const sentKeys = admissions.length ? new Set((await db.all<{ key: string }>(sql`SELECT key FROM ops_reminders WHERE key LIKE 'adm:%' AND created_at>${t - 7 * 24 * HOUR}`)).map((r) => r.key)) : new Set<string>();
  for (const a of admissions) {
    const timer = admissionTimer(a, t);
    const ready = (await db.all<{ id: string }>(sql`SELECT b.id FROM simops_beds b WHERE b.tenant=${a.tenant} AND b.unit=${a.target_unit} AND ${bedReadySql(t)} ORDER BY b.state_since, b.id LIMIT 3`)).map((b) => b.id);
    const bedText = ready.length ? `Uygun yatak var: ${ready.join(", ")}.` : "Hedef birimde şu an hazır yatak görünmüyor.";
    const ops = await opsOf(a.tenant), near = [...await managers(a.tenant, a.target_unit), ...await unitRecipients(db, "YTK", undefined, a.tenant), a.recorded_by];
    const steps: [string, boolean, string[], string, string][] = [
      ["d90", timer.decisionMinutes >= DECISION_WARN_MIN && timer.decisionMinutes < DECISION_LIMIT_MIN, near, "Yatış kararı 2 saate yaklaşıyor", `karardan beri ${minutesText(timer.decisionMinutes)}`],
      ["d120", timer.decisionMinutes >= DECISION_LIMIT_MIN, [...near, ...ops], ready.length ? "Yatış nakli 2 saati aştı" : "Yatış 2 saattir yatak bekliyor", `karardan beri ${minutesText(timer.decisionMinutes)}`],
      ["e6", timer.erMinutes >= ER_WARN_MIN && timer.erMinutes < ER_LIMIT_MIN, near, "Acilde kalış 8 saate yaklaşıyor", `gelişten beri ${minutesText(timer.erMinutes)}`],
      ["e8", timer.erMinutes >= ER_LIMIT_MIN, [...near, ...ops], "Acilde kalış 8 saati aştı", `gelişten beri ${minutesText(timer.erMinutes)}`],
    ];
    for (const [step, due, to, title, text] of steps) {
      const key = `adm:${a.tenant}:${a.id}:${step}`;
      if (due && !sentKeys.has(key)) sent += await once(db, key, to, { kind: "escalation", title: `${title}: ${unitLabelOf(a.target_unit)}`, detail: `${a.patient} · ${text}. ${bedText}`, path: "/yatak" }, now);
    }
  }

  // 3) Tıbbi atık: azami depo süresinin %80'i ve sonu.
  for (const [step, factor] of [["80", 0.8], ["100", 1]] as const) {
    const bags = await db.all<{ reference: string; unit_code: string; bag_tag: string; stored_at: number; max_hours: number; institution: string }>(sql`SELECT institution,reference,unit_code,bag_tag,stored_at,max_hours FROM medical_waste_logs w
      WHERE status='depoda' AND stored_at + max_hours*${HOUR * factor} <= ${t} AND ${pending(sql`'waste:'||w.reference||':'||w.max_hours||':'||${step}`)} ORDER BY stored_at LIMIT ${BATCH}`);
    for (const w of bags) {
      const left = Math.round((w.stored_at + w.max_hours * HOUR - t) / HOUR);
      const officers = await unitRecipients(db, "CEV", undefined, w.institution);
      sent += await once(db, `waste:${w.reference}:${w.max_hours}:${step}`, [...await managers(w.institution, w.unit_code), ...officers, ...(step === "100" ? await opsOf(w.institution) : [])], { kind: "escalation", title: step === "100" ? "Tıbbi atık depo süresi doldu" : "Tıbbi atık depo süresi dolmak üzere", detail: `${w.bag_tag} · ${unitLabelOf(w.unit_code)} · ${step === "100" ? `azami ${w.max_hours} saat aşıldı` : `kalan ${Math.max(0, left)} saat`}.`, path: "/sks-kalite?sekme=waste" }, now);
    }
  }

  // 4) Sonraki kontrol günü geçti ve aynı kontrol yeniden yapılmadı.
  const checks = await db.all<{ reference: string; title: string; unit_code: string; period: string; institution: string }>(sql`SELECT institution,reference,title,unit_code,period FROM sks_periodic_checks c WHERE due_at<=${t} AND due_at>${t - 30 * 24 * HOUR}
    AND NOT EXISTS (SELECT 1 FROM sks_periodic_checks n WHERE n.institution=c.institution AND n.unit_code=c.unit_code AND n.category=c.category AND n.title=c.title AND n.created_at>c.created_at)
    AND ${pending(sql`'sks-due:'||c.reference`)} ORDER BY due_at LIMIT ${BATCH}`);
  for (const c of checks) sent += await once(db, `sks-due:${c.reference}`, await managers(c.institution, c.unit_code), { kind: "task", title: `Periyodik kontrol günü geldi: ${unitLabelOf(c.unit_code)}`, detail: `${c.title} · ${c.period}`, path: "/sks-kalite" }, now);

  // 5) DÖF termini geçti.
  const actions = await db.all<{ reference: string; owner_unit: string; summary: string; institution: string }>(sql`SELECT institution,reference,owner_unit,summary FROM quality_incidents i WHERE status='dof_acildi' AND action_due_at<=${t} AND ${pending(sql`'dof-due:'||i.reference`)} LIMIT ${BATCH}`);
  for (const i of actions) sent += await once(db, `dof-due:${i.reference}`, [...await managers(i.institution, i.owner_unit), ...await unitRecipients(db, "KLT", ["unit_manager"], i.institution)], { kind: "escalation", title: `DÖF termini geçti: ${unitLabelOf(i.owner_unit)}`, detail: i.summary, path: "/sks-kalite?sekme=incidents" }, now);

  // 6) Depo: miadı geçen parti ve kurumun belirlediği uyarı gününe giren parti (ayar yoksa yalnız geçmiş miat).
  const day = (ms: number) => new Date(ms + 3 * HOUR).toISOString().slice(0, 10), today = day(t);
  const [warn] = await db.all<{ days: number | null }>(sql`SELECT target_minutes AS days FROM flow_settings WHERE step_kind='stok-miat'`);
  const limit = warn?.days ? day(t + warn.days * 24 * HOUR) : today;
  const lots = await db.all<{ id: number; lot: string; qty: number; expires_on: string; name: string; unit_label: string; store_unit: string }>(sql`SELECT l.id,l.lot,l.qty,l.expires_on,i.name,i.unit_label,i.store_unit FROM stock_lots l JOIN stock_items i ON i.code=l.item_code
    WHERE l.qty>0 AND i.active=1 AND l.expires_on IS NOT NULL AND (l.expires_on<${today} OR l.expires_on<=${limit}) AND ${pending(sql`'stock-exp:'||l.id||':'||CASE WHEN l.expires_on<${today} THEN 'gecti' ELSE 'yakin' END`)} ORDER BY l.expires_on LIMIT ${BATCH}`);
  for (const l of lots) {
    const expired = l.expires_on < today;
    sent += await once(db, `stock-exp:${l.id}:${expired ? "gecti" : "yakin"}`, await managers(MAIN_INSTITUTION, l.store_unit), { kind: expired ? "escalation" : "task", title: expired ? "Miadı geçen malzeme" : "Miadı yaklaşan malzeme", detail: `${l.name} · parti ${l.lot} · ${l.qty} ${l.unit_label} · ${l.expires_on.split("-").reverse().join(".")}`, path: "/depo" }, now);
  }

  return { sent, paused: false };
}
