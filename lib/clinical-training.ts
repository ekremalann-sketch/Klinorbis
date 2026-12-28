// Eğitim verisi: ekranların dolu çalışması için sentetik ziyaret, istem, sonuç ve tahsilat kayıtları.
// Yalnız demoWritesAllowed() (ayrı eğitim veritabanı) altında yazar; kurum veritabanına hiçbir koşulda dokunmaz.
// Adım saatleri sırayla ilerletilir; şu andan sonraki adımlar yazılmaz. Böylece bugünün kayıtları her aşamada iş bırakır.
import { sql } from "drizzle-orm";
import type { getDb } from "../db";
import { isStateConflict } from "./audit";
import { demoWritesAllowed } from "./automation-policy";
import { unitLabelOf } from "./guided-intake";
import { STEP_LABELS } from "./visit-steps";
import { FLOW_TENANT, localDay, raw } from "./patient-visits";

type Db = ReturnType<typeof getDb>;
type Row = Record<string, string | number | null>;
type P = [name: string, unit: string | null, low: number | null, high: number | null, middle: number, spread: number];
const M = 60_000, DAY = 86_400_000, PAST_DAYS = 14;

const LAB: [code: string, name: string, specimen: string, target: number, price: number, params: P[]][] = [
  ["HMG", "Tam kan sayımı", "EDTA'lı kan", 60, 18000, [["Lökosit", "10³/µL", 4, 10, 7.4, 3], ["Hemoglobin", "g/dL", 12, 16, 13.6, 2], ["Hematokrit", "%", 36, 48, 41, 5], ["Trombosit", "10³/µL", 150, 400, 265, 90]]],
  ["BYK", "Biyokimya paneli", "Serum", 90, 42000, [["Glukoz", "mg/dL", 70, 100, 96, 28], ["Üre", "mg/dL", 17, 43, 31, 12], ["Kreatinin", "mg/dL", 0.6, 1.2, 0.9, 0.3], ["ALT", "U/L", 0, 40, 27, 16], ["Sodyum", "mmol/L", 136, 145, 140, 4], ["Potasyum", "mmol/L", 3.5, 5.1, 4.3, 0.6]]],
  ["TSH", "TSH", "Serum", 180, 21000, [["TSH", "mIU/L", 0.4, 4, 2.1, 1.6]]],
  ["IDR", "Tam idrar tetkiki", "İdrar", 60, 9500, [["Dansite", null, 1.005, 1.03, 1.017, 0.008], ["pH", null, 5, 8, 6.1, 0.8]]],
  ["CRP", "CRP", "Serum", 60, 14000, [["CRP", "mg/L", 0, 5, 4.2, 4]]],
  ["HBA", "HbA1c", "EDTA'lı kan", 240, 26000, [["HbA1c", "%", 4, 5.6, 5.7, 0.9]]],
];
const IMG: [code: string, name: string, unit: string, target: number, price: number][] = [
  ["GRF-AKC", "Akciğer grafisi", "RAD", 90, 32000], ["USG-BAT", "Batın ultrasonografisi", "RAD", 240, 88000], ["BT-TRK", "Toraks BT", "RAD", 360, 245000], ["MR-LMB", "Lomber MR", "RAD", 1440, 310000],
];
const PROCEDURES: [code: string, name: string, unit: string | null, price: number][] = [["ISL-EKG", "EKG çekimi", null, 15000], ["ISL-PNS", "Pansuman", null, 12000], ["ISL-ENJ", "Enjeksiyon uygulaması", null, 8000], ["ISL-SUT", "Sütür alınması", null, 16000]];
const BRANCHES: [unit: string, weight: number][] = [["DHL", 9], ["KRD", 6], ["GCR", 5], ["ORT", 6], ["NRL", 4], ["GOZ", 4], ["KBB", 4], ["CDH", 5], ["GAS", 3]];
const EXAM = ["Başvuru nedeni: Kontrol muayenesi.\nÖykü: Eğitim kaydı, sentetik öykü metni.\nBulgular: Hekimin girdiği sentetik bulgu metni.\nDeğerlendirme ve plan: Tetkik istendi, sonuçla yeniden görülecek.", "Başvuru nedeni: Poliklinik başvurusu.\nÖykü: Eğitim kaydı, sentetik öykü metni.\nBulgular: Sentetik muayene notu.\nDeğerlendirme ve plan: Hekim planı bu alana yazılır."];

/** Aynı gün için aynı veriyi üreten sayı kaynağı. */
function seeded(text: string) {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
}
const staff = (unit: string, n: number) => `egitim.${unit.toLowerCase()}.${n}@egitim.invalid`;

/** Satırlar tek JSON parametresiyle yazılır; D1'in ifade başına 100 parametre sınırına takılmaz. */
function inserts(table: string, rows: Row[]) {
  if (!rows.length) return [];
  const columns = Object.keys(rows[0]), out = [];
  for (let i = 0; i < rows.length; i += 250) out.push(raw(`INSERT INTO ${table}(${columns.join(",")}) SELECT ${columns.map((c) => `json_extract(value,'$.${c}')`).join(",")} FROM json_each(?)`, JSON.stringify(rows.slice(i, i + 250))));
  return out;
}

type Tables = Record<"patient_visits" | "process_chains" | "process_chain_hops" | "visit_orders" | "order_results" | "visit_records" | "visit_charges" | "visit_payments" | "order_revisions", Row[]>;
const empty = (): Tables => ({ patient_visits: [], process_chains: [], process_chain_hops: [], visit_orders: [], order_results: [], visit_records: [], visit_charges: [], visit_payments: [], order_revisions: [] });

function buildDay(day: string, now: number, options: { queue: Map<string, number>; codes: string[]; beds: { id: string; unit: string }[] }) {
  const rand = seeded(`klinorbis:${day}`), start = Date.parse(`${day}T00:00:00+03:00`), today = start + DAY > now, t = empty(), compact = day.replaceAll("-", "");
  const between = (a: number, b: number) => a + rand() * (b - a), pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
  const weekend = [0, 6].includes(new Date(`${day}T12:00:00+03:00`).getUTCDay()), count = today ? 58 : weekend ? 18 : Math.round(between(44, 62));
  const opensAt = today ? Math.max(start, Math.min(start + 8 * 60 * M, now - 6 * 60 * M)) : start + 8 * 60 * M, closesAt = today ? now - 2 * M : start + 17 * 60 * M;
  let serial = 0, receipt = 0;
  const id = (prefix: string) => `${prefix}-${compact}-E${(++serial).toString(36).toUpperCase().padStart(5, "0")}`;
  const chain = (visit: string, code: string, kind: string, title: string, unit: string, from: string, steps: { at: number; action: string; by: string; text: string; status: string; owner?: string | null }[], due: number | null, priority: string | null, caller: string) => {
    const reference = id("ZNC"), seen = steps.filter((s) => s.at <= now), last = seen.at(-1)!;
    t.process_chains.push({ institution: FLOW_TENANT, reference, source_channel: "Uygulama", caller_ref: caller, request_type_code: kind, title: `${title} · ${code}`, location: null, intake_actor: steps[0].by, current_unit_code: unit, current_owner: seen.findLast((s) => s.owner !== undefined)?.owner ?? null, status: last.status, sla_due_at: due, created_at: steps[0].at, updated_at: last.at, closed_at: ["tamamlandi", "reddedildi"].includes(last.status) ? last.at : null, visit_reference: visit, step_kind: kind, priority });
    seen.forEach((s, i) => t.process_chain_hops.push({ chain_reference: reference, hop_index: i, action: s.action, from_unit_code: i ? unit : from, to_unit_code: unit, given_by: s.by, received_by: s.owner ?? null, decision: s.status === "reddedildi" ? "cancelled" : null, reason: s.text, duration_sec: i ? Math.round((s.at - seen[i - 1].at) / 1000) : 0, created_at: s.at }));
    return reference;
  };
  const arrivals = Array.from({ length: count }, () => opensAt + Math.pow(rand(), 1.35) * (closesAt - opensAt)).sort((a, b) => a - b).map(Math.floor);
  arrivals.forEach((opened, index) => {
    let r = rand() * BRANCHES.reduce((n, b) => n + b[1], 0);
    const unit = BRANCHES.find((b) => (r -= b[1]) < 0)?.[0] ?? "DHL", code = options.codes[index % options.codes.length], visit = index === 0 ? `ZYR-${compact}-E00000` : id("ZYR"), queue = (options.queue.get(unit) ?? 0) + 1;
    options.queue.set(unit, queue);
    const booked = rand() < 0.62, doctor = staff(unit, rand() < 0.5 ? 1 : 2), clerk = staff("KBL", 1), lost = rand() < 0.06, taken = opened + Math.round(between(6, 62) * M);
    const v: Row = { reference: visit, patient_code: code, entry: booked ? "randevu" : "basvuru", appointment_ref: booked ? `EGT-${compact}-${index + 1}` : null, branch_unit: unit, care_unit: unit, bed_id: null, queue_day: day, queue_no: queue, institution: FLOW_TENANT, provision: rand() < 0.9 ? "alindi" : "gerekmiyor", status: "acik", discharge_decided_at: null, discharge_decided_by: null, outcome: null, opened_by: clerk, opened_at: opened, closed_at: null, updated_at: opened, version: 1, called_at: null, called_room: null };
    t.patient_visits.push(v);
    const first = { at: opened, action: "yonlendirildi", by: clerk, text: booked ? "Randevusuna göre yönlendirildi." : "Hastanın seçtiği branşa yönlendirildi.", status: "acik" };
    if (lost && taken <= now) {
      const noShow = rand() < 0.65;
      chain(visit, code, "poliklinik", "Poliklinik muayenesi", unit, "KBL", [first, { at: taken, action: "reddedildi", by: clerk, text: noShow ? "Hasta çağrıldı, gelmedi." : "Hasta ayrılmak istedi.", status: "reddedildi", owner: null }], null, null, code);
      Object.assign(v, { status: "iptal", outcome: noShow ? "gelmedi" : "ayrildi", closed_at: taken, updated_at: taken, version: 2 }); return;
    }
    const ordered = taken + Math.round(between(6, 14) * M), chosen: { kind: string; code: string; name: string; unit: string; target: number; price: number; specimen?: string; params?: P[] }[] = [];
    if (rand() < 0.68) {
      for (const l of [...LAB].sort(() => rand() - 0.5).slice(0, 1 + Math.floor(rand() * 3))) chosen.push({ kind: "lab", code: l[0], name: l[1], unit: "LAB", target: l[3], price: l[4], params: l[5] });
      if (rand() < 0.42) { const g = pick(IMG); chosen.push({ kind: "goruntuleme", code: g[0], name: g[1], unit: g[2], target: g[3], price: g[4] }); }
      if (rand() < 0.12) { const other = pick(BRANCHES.filter((b) => b[0] !== unit))[0]; chosen.push({ kind: "konsultasyon", code: `KONS-${other}`, name: `${unitLabelOf(other)} konsültasyonu`, unit: other, target: 120, price: 45000 }); }
    }
    if (rand() < 0.22) { const p = pick(PROCEDURES); chosen.push({ kind: "islem", code: p[0], name: p[1], unit, target: 45, price: p[3] }); }
    let finished = ordered;
    const charge = (service: string, name: string, price: number, at: number, order: string | null, by: string) => { t.visit_charges.push({ institution: FLOW_TENANT, visit_reference: visit, service_code: service, service_name: name, order_reference: order, qty: 1, price_minor: price, status: "gecerli", reason: null, created_by: by, created_at: at }); return price; };
    let total = 0;
    if (taken <= now) { Object.assign(v, { called_at: taken - 2 * M, called_room: `${unit}-${doctor.includes(".1@") ? 1 : 2}`, version: 2, updated_at: taken }); }
    if (ordered <= now) { t.visit_records.push({ institution: FLOW_TENANT, visit_reference: visit, kind: "muayene", body: pick(EXAM), replaces_id: null, author: doctor, unit_code: unit, created_at: ordered }); total += charge("MUA", "Poliklinik muayenesi", 65000, ordered, null, doctor); }
    if (ordered <= now) for (const o of chosen) {
      const reference = id("IST"), urgent = rand() < 0.12 ? "Acil" : "Normal", tech = staff(o.unit, 1), expert = staff(o.unit, 2), slow = rand() < 0.12 ? 3 : 1;
      let c = ordered; const next = (a: number, b: number) => (c += Math.round(between(a, b) * M));
      const base = { at: ordered, action: "yonlendirildi", by: doctor, text: "İstem birime iletildi.", status: "acik" };
      const row: Row = { reference, institution: FLOW_TENANT, visit_reference: visit, chain_reference: "", kind: o.kind, service_code: o.code, service_name: o.name, unit_code: o.unit, requested_unit: unit, priority: urgent, note: o.kind === "konsultasyon" ? "Görüşünüz rica olunur (eğitim kaydı)." : null, status: "istendi", barcode: null, scheduled_at: null, collected_at: null, collected_by: null, received_at: null, received_by: null, performed_at: null, performed_by: null, resulted_at: null, resulted_by: null, approved_at: null, approved_by: null, closed_at: null, due_at: ordered + o.target * M, report: null, reason: null, seen_at: null, seen_by: null, created_by: doctor, created_at: ordered, updated_at: ordered, version: 1 };
      const steps: { at: number; action: string; by: string; text: string; status: string; owner?: string | null }[] = [base], did = (at: number, set: Row) => { if (at <= now) Object.assign(row, set, { updated_at: at, version: Number(row.version) + 1 }); return at <= now; };
      if (o.kind === "lab") {
        const collected = next(6, 22), received = next(6, 24), ran = next(12 * slow, 55 * slow), entered = next(3, 9), approved = next(4, 26);
        did(collected, { status: "numune_alindi", collected_at: collected, collected_by: staff("NMK", 1), barcode: `N${compact.slice(2)}${reference.slice(-6)}` }); steps.push({ at: collected, action: "ilerledi", by: staff("NMK", 1), text: "Numune alındı, barkod basıldı.", status: "acik" });
        if (did(received, { status: "kabul_edildi", received_at: received, received_by: tech })) total += charge(o.code, o.name, o.price, received, reference, tech);
        steps.push({ at: received, action: "kabul_edildi", by: tech, text: "Numune barkodla kabul edildi.", status: "islemde", owner: tech });
        did(ran, { status: "calisildi", performed_at: ran, performed_by: tech }); steps.push({ at: ran, action: "ilerledi", by: tech, text: "Numune çalışıldı.", status: "islemde" });
        if (did(entered, { status: "sonuc_girildi", resulted_at: entered, resulted_by: tech })) o.params!.forEach((p, i) => { const digits = p[5] < 0.05 ? 3 : p[5] < 2 ? 1 : 0, value = Math.max(0, p[4] + (rand() + rand() - 1) * p[5] * 1.15); t.order_results.push({ institution: FLOW_TENANT, order_reference: reference, revision: 1, position: i, parameter: p[0], value: value.toFixed(digits).replace(".", ","), unit_label: p[1], ref_low: p[2], ref_high: p[3], entered_by: tech, entered_at: entered }); });
        steps.push({ at: entered, action: "ilerledi", by: tech, text: "Sonuç girildi, uzman onayı bekliyor.", status: "islemde" });
        did(approved, { status: "onaylandi", approved_at: approved, approved_by: expert, closed_at: approved, ...(approved + 12 * M < now ? { seen_at: approved + 12 * M, seen_by: doctor } : {}) }); steps.push({ at: approved, action: "tamamlandi", by: expert, text: "Uzman onayladı, sonuç hekime iletildi.", status: "tamamlandi", owner: tech });
      } else if (o.kind === "goruntuleme") {
        const planned = next(4, 15), shot = next(15 * slow, 70 * slow), written = next(15, 50), approved = next(6, 35);
        did(planned, { status: "siraya_alindi", scheduled_at: shot }); steps.push({ at: planned, action: "ilerledi", by: tech, text: "Randevu verildi.", status: "acik" });
        if (did(shot, { status: "cekildi", performed_at: shot, performed_by: tech })) total += charge(o.code, o.name, o.price, shot, reference, tech);
        steps.push({ at: shot, action: "kabul_edildi", by: tech, text: "Çekim yapıldı, rapor bekliyor.", status: "islemde", owner: tech });
        did(written, { status: "rapor_yazildi", resulted_at: written, resulted_by: expert, report: "Teknik: Standart protokol.\nBulgular: Eğitim kaydı; rapor metni sentetiktir.\nSonuç: Raporu yazan uzmanın sonuç cümlesi bu alanda yer alır." }); steps.push({ at: written, action: "ilerledi", by: expert, text: "Rapor yazıldı, onay bekliyor.", status: "islemde" });
        did(approved, { status: "onaylandi", approved_at: approved, approved_by: staff(o.unit, 3), closed_at: approved, ...(approved + 15 * M < now ? { seen_at: approved + 15 * M, seen_by: doctor } : {}) }); steps.push({ at: approved, action: "tamamlandi", by: staff(o.unit, 3), text: "Uzman onayladı, sonuç hekime iletildi.", status: "tamamlandi", owner: tech });
      } else {
        const done = o.kind === "islem" ? next(4, 25) : next(20, 110), who = o.kind === "islem" ? doctor : staff(o.unit, 1);
        if (did(done, { status: o.kind === "islem" ? "yapildi" : "cevaplandi", performed_at: done, performed_by: who, closed_at: done, report: o.kind === "islem" ? "İşlem uygulandı, komplikasyon kaydedilmedi (eğitim kaydı)." : "Hasta değerlendirildi; görüş ve öneriler konsültan hekim tarafından yazıldı (eğitim kaydı).", seen_at: done + 5 * M < now ? done + 5 * M : null, seen_by: done + 5 * M < now ? doctor : null })) total += charge(o.code, o.name, o.price, done, reference, who);
        steps.push({ at: done, action: "tamamlandi", by: who, text: o.kind === "islem" ? "İşlem yapıldı." : "Konsültasyon cevaplandı.", status: "tamamlandi", owner: who });
      }
      if (row.resulted_at) t.order_revisions.push({ institution: FLOW_TENANT, order_reference: reference, revision: 1, report: row.report, entered_by: row.resulted_by, entered_at: row.resulted_at, approved_by: row.approved_by, approved_at: row.approved_at });
      row.chain_reference = chain(visit, code, o.kind, STEP_LABELS[o.kind as keyof typeof STEP_LABELS], o.unit, unit, steps, Number(row.due_at), urgent, reference); t.visit_orders.push(row); finished = Math.max(finished, c);
    }
    const bed = today && taken < now && options.beds.length && index % 9 === 4 ? options.beds.shift()! : null, admitted = !today && rand() < 0.07;
    if (bed) Object.assign(v, { care_unit: bed.unit, bed_id: bed.id });
    const decided = finished + Math.round(between(6, 24) * M), left = admitted ? decided + Math.round(between(20, 90) * 60 * M) : decided + Math.round(between(5, 22) * M), out = decided <= now && !bed;
    chain(visit, code, "poliklinik", "Poliklinik muayenesi", unit, "KBL", [first, { at: taken, action: "kabul_edildi", by: doctor, text: "Hasta muayeneye alındı.", status: "islemde", owner: doctor }, ...(bed ? [{ at: Math.min(ordered + 5 * M, now), action: "tamamlandi", by: doctor, text: "Hekim yatış kararı verdi.", status: "tamamlandi", owner: doctor }] : [{ at: decided, action: "tamamlandi", by: doctor, text: "Hekim çıkış kararı verdi.", status: "tamamlandi", owner: doctor }])], null, null, code);
    if (!out) return;
    Object.assign(v, { discharge_decided_at: decided, discharge_decided_by: doctor, updated_at: decided, version: Number(v.version) + 1 });
    if (admitted) v.bed_id = `${unit}-SIM-${100 + (index % 20)}`;
    chain(visit, code, "cikis", "Fiziksel çıkış", unit, unit, [{ at: decided, action: "yonlendirildi", by: doctor, text: "Fiziksel çıkış doğrulanacak.", status: "acik" }, { at: left, action: "tamamlandi", by: clerk, text: "Hastanın fiziksel çıkışı doğrulandı.", status: "tamamlandi", owner: null }], null, null, code);
    if (left > now) return;
    Object.assign(v, { status: "kapali", outcome: admitted ? "taburcu" : "ayaktan", closed_at: left, updated_at: left });
    t.visit_records.push({ institution: FLOW_TENANT, visit_reference: visit, kind: "epikriz", body: "Eğitim kaydı: hekimin yazdığı epikriz özeti.\nYapılan tetkik ve işlemler dosyada listelidir.\nKontrol ve öneriler hekim tarafından bu alana yazılır.", replaces_id: null, author: doctor, unit_code: unit, created_at: decided });
    if (total && rand() < 0.93) t.visit_payments.push({ institution: FLOW_TENANT, visit_reference: visit, receipt_no: `MKB-${compact}-E${(++receipt).toString().padStart(5, "0")}`, amount_minor: total, method: pick(["kart", "kart", "nakit", "kurum"]), status: "gecerli", reason: null, cancelled_by: null, created_by: staff("VZN", 1), created_at: Math.max(ordered, left - 3 * M) });
  });
  return t;
}

const readyFor = new WeakMap<object, string>();
/** Bugün ve önceki 14 gün için eksik eğitim günlerini yazar. Gün başına tek işlem: yarım kalan gün oluşmaz, tekrar çağrı kopya üretmez. */
export async function seedClinicalTraining(db: Db, now = Date.now()) {
  if (!demoWritesAllowed()) return { days: 0 };
  const binding = (globalThis as typeof globalThis & { __KLINORBIS_DB?: object }).__KLINORBIS_DB!, today = localDay(new Date(now));
  if (readyFor.get(binding) === today) return { days: 0 };
  const have = new Set((await db.all<{ d: string }>(sql`SELECT DISTINCT queue_day d FROM patient_visits WHERE reference LIKE 'ZYR-%-E00000'`)).map((r) => r.d));
  let days = 0;
  if (!have.has(today)) {
    // Önceki eğitim gününden açık kalan sentetik ziyaretler kapanır; kişilerin açtığı ziyaretlere dokunulmaz.
    const stale = "SELECT reference FROM patient_visits WHERE status='acik' AND opened_by LIKE 'egitim.%@egitim.invalid' AND queue_day<?";
    await (globalThis as typeof globalThis & { __KLINORBIS_DB?: D1Database }).__KLINORBIS_DB!.batch([
      raw(`UPDATE visit_orders SET status='iptal',reason='Eğitim günü kapandı.',closed_at=?2,updated_at=?2,version=version+1 WHERE status NOT IN ('onaylandi','cevaplandi','yapildi','iptal') AND visit_reference IN (${stale.replace("?", "?1")})`, today, now),
      raw(`UPDATE process_chains SET status='tamamlandi',closed_at=?2,updated_at=?2 WHERE status IN ('acik','islemde','onay_bekliyor') AND visit_reference IN (${stale.replace("?", "?1")})`, today, now),
      raw(`UPDATE patient_visits SET status='kapali',outcome='ayaktan',closed_at=MIN(?2,opened_at+14400000),version=version+1 WHERE status='acik' AND opened_by LIKE 'egitim.%@egitim.invalid' AND queue_day<?1`, today, now),
    ]);
  }
  const catalog: Row[] = [
    { code: "MUA", kind: "muayene", name: "Poliklinik muayenesi", unit_code: null, specimen: null, parameters: "[]", target_minutes: null, price_minor: 65000 },
    ...LAB.map((l) => ({ code: l[0], kind: "lab", name: l[1], unit_code: "LAB", specimen: l[2], parameters: JSON.stringify(l[5].map((p) => ({ name: p[0], unit: p[1], low: p[2], high: p[3] }))), target_minutes: l[3], price_minor: l[4] })),
    ...IMG.map((g) => ({ code: g[0], kind: "goruntuleme", name: g[1], unit_code: g[2], specimen: null, parameters: "[]", target_minutes: g[3], price_minor: g[4] })),
    ...PROCEDURES.map((p) => ({ code: p[0], kind: "islem", name: p[1], unit_code: p[2], specimen: null, parameters: "[]", target_minutes: 45, price_minor: p[3] })),
    ...BRANCHES.map((b) => ({ code: `KONS-${b[0]}`, kind: "konsultasyon", name: `${unitLabelOf(b[0])} konsültasyonu`, unit_code: b[0], specimen: null, parameters: "[]", target_minutes: 120, price_minor: 45000 })),
    { code: "YTK-GUN", kind: "diger", name: "Yatak ücreti (gün)", unit_code: null, specimen: null, parameters: "[]", target_minutes: null, price_minor: 180000 },
  ].map((r) => ({ institution: FLOW_TENANT, ...r, active: 1, updated_by: staff("KBL", 1), updated_at: now, version: 1 }));
  if (!(await db.all(sql`SELECT 1 FROM service_catalog WHERE institution=${FLOW_TENANT} LIMIT 1`)).length) await (globalThis as typeof globalThis & { __KLINORBIS_DB?: D1Database }).__KLINORBIS_DB!.batch(inserts("service_catalog", catalog)).catch((e) => { if (!isStateConflict(e)) throw e; });
  const busy = new Set((await db.all<{ c: string }>(sql`SELECT patient_code c FROM patient_visits WHERE status='acik'`)).map((r) => r.c));
  const taken = new Set((await db.all<{ b: string }>(sql`SELECT bed_id b FROM patient_visits WHERE status='acik' AND bed_id IS NOT NULL`)).map((r) => r.b));
  const beds = (await db.all<{ id: string; unit: string }>(sql`SELECT id,unit FROM simops_beds WHERE tenant=${FLOW_TENANT} AND hbys='occupied' ORDER BY id LIMIT 12`)).filter((b) => !taken.has(b.id)).slice(0, 6);
  for (let back = PAST_DAYS; back >= 0; back--) {
    const day = localDay(new Date(now - back * DAY));
    if (have.has(day)) continue;
    const queue = new Map((await db.all<{ u: string; n: number }>(sql`SELECT branch_unit u,MAX(queue_no) n FROM patient_visits WHERE queue_day=${day} GROUP BY branch_unit`)).map((r) => [r.u, r.n]));
    const codes = Array.from({ length: 480 }, (_, i) => `HST-SIM-${520 + ((i * 37 + back * 61) % 480)}`).filter((c, i, all) => !busy.has(c) && all.indexOf(c) === i);
    const tables = buildDay(day, now, { queue, codes, beds: back ? [] : [...beds] });
    const statements = (Object.keys(tables) as (keyof Tables)[]).flatMap((name) => inserts(name, tables[name]));
    try { await (globalThis as typeof globalThis & { __KLINORBIS_DB?: D1Database }).__KLINORBIS_DB!.batch(statements); days++; }
    catch (error) { if (!isStateConflict(error)) throw error; } // aynı anda başka istek yazdı
  }
  readyFor.set(binding, today);
  return { days };
}
