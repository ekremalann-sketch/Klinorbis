// Hasta dosyası: istem → numune/çekim → sonuç → uzman onayı → hekim; muayene, reçete ve epikriz kayıtları; hizmet kalemleri ve vezne.
//
// Ayrı bir iş motoru yoktur: her istem ziyarete bağlı bir süreç zinciri adımıdır (lib/patient-visits.ts ile aynı parçalar).
// Durum değişikliği, zincir kaydı, bildirim ve denetim izi tek işlemde yazılır; her yazım kaydın okunan sürümünü ön koşul taşır.
//
// Sınırlar:
//  - Sistem tanı, tedavi veya öncelik önermez, sonucu yorumlamaz. "Aralık dışı" yalnız laboratuvarın girdiği iki sayıyla karşılaştırmadır.
//  - Muayene, sonuç ve rapor içeriği yalnız tedavi eden ekibe, istemi yürüten birime ve konsültan hekime açılır; vezne ve kayıt birimi görmez.
//  - Sonucu veya raporu giren kişi onaylayamaz.
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import type { getDb } from "../db";
import { orderEvents, orderResults, orderRevisions, processChainHops, processChains, serviceCatalog, staffAccounts, visitCharges, visitOrders, visitPayments, visitRecords } from "../db/schema";
import { commitAllWithAudit, requireRow } from "./audit";
import { demoWritesAllowed } from "./automation-policy";
import { openStepParts } from "./chain-tracker";
import { HOSPITAL_UNITS } from "./hospital-units";
import { unitLabelOf } from "./guided-intake";
import { institutionOf } from "./institution";
import { maskEmail, maskPersonNames, NAME_MASK, redactPII } from "./privacy";
import {
  atomically, canIntake, careClinician, change, clinicalUnits, fail, flowWriteScope, inGroup, isOpen, latest, loadVisit, localDay, ms, notice, openExitIfReady, raw, settingsMap, stepsOf, visibleVisits, visitReadScope, visitWrite, work,
  type Loaded, type Statement, type Visit, type Work,
} from "./patient-visits";
import { recordRead } from "./read-audit";
import { cleanText, type RequestActor } from "./security";
import { askNumber, rangeSide, readNumber, readResult } from "./tr-number";
import { isOrderKind, ORDER_FINAL, ORDER_PATHS, ORDER_STATUS, PAYMENT_METHODS, RECORD_KINDS, STEP_LABELS, type OrderKind, type RecordKind } from "./visit-steps";

type Db = ReturnType<typeof getDb>;
type Order = typeof visitOrders.$inferSelect;
type Service = typeof serviceCatalog.$inferSelect;
type Param = { name: string; unit: string | null; low: number | null; high: number | null };

const admin = (a: RequestActor) => a.role === "operations_manager";
const own = (a: RequestActor, unit: string) => a.unitCodes.includes(unit);
const SAMPLE_UNITS = ["NMK", "LAB"];
const filePath = (reference: string, tab = "") => `/hasta-dosyasi?ziyaret=${reference}${tab ? `&sekme=${tab}` : ""}`;
const list = (values: readonly string[]) => sql`(SELECT value FROM json_each(${JSON.stringify(values)}))`;
const ref = (prefix: string, now: Date) => `${prefix}-${localDay(now).replaceAll("-", "")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 6).toUpperCase()}`;

/** Klinik metin olduğu gibi saklanır; sessizce değiştirmek yerine kimlik, iletişim veya kişi adı içeren metin geri çevrilir. */
function clinicalText(value: unknown, field: string, min: number, max: number) {
  const text = cleanText(value, field, min, max);
  if (redactPII(text).detected.length || text.split(/[^\p{L}'’]+/u).some((w) => w && maskPersonNames(w) === NAME_MASK) || /ad[ıi]?\s*(ve\s+)?soyad[ıi]?\s*[:=]/iu.test(text))
    fail(422, `${field} alanına kişi adı, kimlik numarası veya iletişim bilgisi yazılamaz.`, "IDENTITY_IN_TEXT");
  return text;
}
const amount = (value: unknown, field: string) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0 || n > 100_000_000) fail(422, `${field} geçerli değil.`, "INVALID_AMOUNT");
  return n;
};
const numberOf = (value: unknown, field: string): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? { kind: "number" as const, value } : readNumber(String(value));
  if (n.kind === "ambiguous") return fail(422, `${field} iki türlü okunabilir: ${askNumber(n.options)} Hangisiyse öyle yazın.`, "NUMBER_AMBIGUOUS");
  if (n.kind !== "number" || !Number.isFinite(n.value) || Math.abs(n.value) > 1e9) return fail(422, `${field} sayı olmalı.`, "INVALID_NUMBER");
  return n.value;
};

// ---- Erişim ------------------------------------------------------------------------------------------------------
/** Eğitim veritabanında yönetici sentetik dosyaların tamamını görebilir; kurum veritabanında klinik içerik yöneticiye kapalıdır. */
const trainingAdmin = (a: RequestActor) => admin(a) && demoWritesAllowed();
const careTeam = (a: RequestActor, v: Visit) => ["clinician", "unit_manager"].includes(a.role) && (own(a, v.careUnit) || own(a, v.branchUnit));
const consultant = (a: RequestActor, v: Visit, orders: Order[]) => v.status === "acik" && a.role === "clinician" && orders.some((o) => o.kind === "konsultasyon" && o.status !== "iptal" && own(a, o.unitCode));
const readsContent = (a: RequestActor, v: Visit, orders: Order[]) => careTeam(a, v) || consultant(a, v, orders) || trainingAdmin(a);
/** Klinik metni (not, konsültasyon cevabı, işlem kaydı) okuyabilen görevler; büro görevlisi birimde olsa da okumaz. */
const clinicalRole = (a: RequestActor) => ["clinician", "unit_manager"].includes(a.role);
/** Tetkik adını hastayı izleyen birim ve istemi yürüten birim görür; kayıt, vezne, yönetim ve gözetim yalnız sayı görür. */
const seesName = (a: RequestActor, o: Pick<Order, "kind" | "unitCode" | "requestedUnit">) => own(a, o.unitCode) || own(a, o.requestedUnit) || (o.kind === "lab" && a.unitCodes.some((u) => SAMPLE_UNITS.includes(u))) || trainingAdmin(a);
const cashier = (a: RequestActor) => admin(a) || own(a, "VZN");

async function loadOrder(db: Db, actor: RequestActor, reference: string) {
  const [order] = await db.select().from(visitOrders).where(and(eq(visitOrders.reference, reference), eq(visitOrders.institution, institutionOf(actor)))).limit(1);
  if (!order) return fail(404, "İstem bulunamadı.", "ORDER_NOT_FOUND");
  const loaded = await loadVisit(db, order.visitReference);
  return { order, ...loaded, step: loaded.steps.find((s) => s.chain.reference === order.chainReference)! };
}

// ---- İstem açma --------------------------------------------------------------------------------------------------
async function servicesByCode(db: Db, actor: RequestActor, codes: string[]) {
  return db.select().from(serviceCatalog).where(and(eq(serviceCatalog.institution, institutionOf(actor)), eq(serviceCatalog.active, true), sql`${serviceCatalog.code} IN ${list(codes)}`));
}
function requireOrderer(actor: RequestActor, { visit, steps }: Loaded) {
  if (!careClinician(actor, visit)) fail(403, "İstemi ve hekim kaydını hastanın bulunduğu birimin hekimi girer.", "CARE_CLINICIAN_REQUIRED");
  if (visit.status !== "acik") fail(409, "Ziyaret kapanmış.", "VISIT_CLOSED");
  if (["acik", "reddedildi"].includes(latest(steps, "poliklinik")?.chain.status ?? "") && !visit.bedId) fail(409, "Önce hasta muayeneye alınmalı.", "NOT_ACCEPTED");
}
type Draft = { kind: OrderKind; code: string; name: string; unit: string; note: string | null; target: number | null };
function openOrder(db: Db, actor: RequestActor, w: Work, visit: Visit, d: Draft, priority: string, now: Date, set: Partial<Order> = {}) {
  const reference = ref("IST", now), due = d.target ? new Date(now.getTime() + d.target * 60_000) : null;
  const part = openStepParts(db, actor, { stepKind: d.kind, title: `${STEP_LABELS[d.kind]} · ${visit.patientCode}`, fromUnit: visit.careUnit, toUnit: d.unit, caller: reference, location: null, visitReference: visit.reference, priority, targetMinutes: d.target, reason: "İstem birime iletildi." }, now);
  w.statements.push(...part.statements, db.insert(visitOrders).values({
    reference, institution: institutionOf(actor), visitReference: visit.reference, chainReference: part.reference, kind: d.kind, serviceCode: d.code, serviceName: d.name, unitCode: d.unit, requestedUnit: visit.careUnit, priority, note: d.note,
    status: "istendi", dueAt: due, createdBy: actor.email, createdAt: now, updatedAt: now, ...set,
  }));
  w.audits.push(part.audit);
  return { reference, chainReference: part.reference };
}

/** Hekim istemi: aynı anda birden çok tetkik/işlem ya da bir konsültasyon. Öncelik hekimin girdisidir; sistem öncelik üretmez. */
export async function createOrders(db: Db, actor: RequestActor, reference: string, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const priority = input.priority === "Acil" ? "Acil" : input.priority === "Normal" ? "Normal" : fail(422, "Önceliği istemi yapan hekim seçer.", "PRIORITY_REQUIRED");
  const note = input.note ? clinicalText(input.note, "Klinik not", 3, 500) : null;
  const codes = Array.isArray(input.services) ? [...new Set(input.services.map((c) => String(c).toUpperCase()))].slice(0, 31) : [];
  const consult = input.consultUnit ? String(input.consultUnit).toUpperCase() : null;
  if (!codes.length && !consult) fail(422, "En az bir hizmet seçin.", "SERVICE_REQUIRED");
  if (codes.length > 30) fail(422, "Tek seferde en çok 30 hizmet istenir.", "TOO_MANY_SERVICES");
  if (consult && !inGroup(consult, "klinik")) fail(422, "Konsültasyon istenen birimi seçin.", "UNIT_REQUIRED");
  if (consult && !note) fail(422, "Konsültasyonun sorusunu yazın.", "NOTE_REQUIRED");
  const services = await servicesByCode(db, actor, codes);
  if (services.length !== codes.length || services.some((s) => !["lab", "goruntuleme", "islem"].includes(s.kind))) fail(422, "Seçilen hizmetlerden biri katalogda yok veya kapalı.", "SERVICE_NOT_FOUND");
  return atomically(async () => {
    const loaded = await loadVisit(db, reference), { visit } = loaded;
    requireOrderer(actor, loaded);
    if (visit.dischargeDecidedAt) fail(409, "Çıkış kararı verilmiş; önce karar geri alınmalı.", "DISCHARGE_DECIDED");
    if (consult === visit.careUnit) fail(422, "Hastanın bulunduğu birimden konsültasyon istenmez.", "SAME_UNIT");
    const existing = await db.select({ code: visitOrders.serviceCode, name: visitOrders.serviceName }).from(visitOrders).where(sql`visit_reference=${reference} AND status NOT IN ${list(ORDER_FINAL)}`);
    const settings = await settingsMap(db), target = (kind: string, value: number | null) => value ?? settings.get(kind)?.targetMinutes ?? null;
    const drafts: Draft[] = services.map((s) => ({ kind: s.kind as OrderKind, code: s.code, name: s.name, unit: s.unitCode ?? visit.careUnit, note, target: target(s.kind, s.targetMinutes) }));
    if (consult) { const [fee] = await servicesByCode(db, actor, [`KONS-${consult}`]); drafts.push({ kind: "konsultasyon", code: `KONS-${consult}`, name: `${unitLabelOf(consult)} konsültasyonu`, unit: consult, note, target: target("konsultasyon", fee?.targetMinutes ?? null) }); }
    const twice = drafts.find((d) => existing.some((e) => e.code === d.code));
    if (twice) fail(409, `${twice.name} için sonuçlanmamış istem var.`, "ORDER_ALREADY_OPEN");
    const now = new Date(), w = work(), refs: string[] = [];
    w.statements.push(...visitWrite(db, visit, now));
    for (const d of drafts) refs.push(openOrder(db, actor, w, visit, d, priority, now).reference);
    // Birim başına tek bildirim: panel istemi laboratuvara 10 ayrı bildirim olarak düşmez.
    for (const unit of new Set(drafts.map((d) => d.unit))) {
      const mine = drafts.filter((d) => d.unit === unit);
      w.statements.push(...await notice(db, actor, [unit], [], visit, `${priority === "Acil" ? "Acil · " : ""}Yeni istem: ${mine.length} hizmet`, `${visit.patientCode} · ${unitLabelOf(visit.careUnit)}`, `order:${refs[0]}:${unit}`, now, ORDER_PATHS[mine[0].kind]));
    }
    w.audits.push({ actor: actor.email, action: "order.create", resource: visit.reference, detail: `orders:${refs.join(",")}; priority:${priority}`.slice(0, 480) });
    await commitAllWithAudit(db, w.statements, w.audits);
    return { reference, orders: refs };
  });
}

// ---- İstem adımları ----------------------------------------------------------------------------------------------
type Rule = { kinds: OrderKind[]; from: string[]; who: (a: RequestActor, o: Order, v: Visit) => boolean; label: string };
const unitStaff = (a: RequestActor, o: Order) => own(a, o.unitCode);
const unitExpert = (a: RequestActor, o: Order) => own(a, o.unitCode) && a.role === "clinician";
const REPORTED = ["sonuc_girildi", "rapor_yazildi"];
/** Kim, hangi durumda, hangi adımı atabilir. Ekrandaki düğmeler ve sunucu denetimi aynı tablodan okur. */
const RULES: Record<string, Rule> = {
  collect: { kinds: ["lab"], from: ["istendi", "numune_reddedildi"], who: (a, o) => unitStaff(a, o) || a.unitCodes.some((u) => SAMPLE_UNITS.includes(u)) || own(a, o.requestedUnit), label: "Numune alındı" },
  receive: { kinds: ["lab"], from: ["numune_alindi"], who: unitStaff, label: "Numuneyi kabul et" },
  refuse: { kinds: ["lab"], from: ["numune_alindi"], who: unitStaff, label: "Numuneyi reddet" },
  run: { kinds: ["lab"], from: ["kabul_edildi"], who: unitStaff, label: "Çalışıldı" },
  result: { kinds: ["lab"], from: ["calisildi"], who: unitStaff, label: "Sonuç gir" },
  schedule: { kinds: ["goruntuleme"], from: ["istendi", "siraya_alindi"], who: unitStaff, label: "Randevu ver" },
  shoot: { kinds: ["goruntuleme"], from: ["istendi", "siraya_alindi"], who: unitStaff, label: "Çekim yapıldı" },
  report: { kinds: ["goruntuleme"], from: ["cekildi"], who: unitExpert, label: "Rapor yaz" },
  approve: { kinds: ["lab", "goruntuleme"], from: REPORTED, who: (a, o) => unitExpert(a, o) && o.resultedBy !== a.email, label: "Onayla" },
  return: { kinds: ["lab", "goruntuleme"], from: REPORTED, who: unitExpert, label: "Düzeltmeye gönder" },
  correct: { kinds: ["lab", "goruntuleme"], from: ["onaylandi"], who: unitExpert, label: "Onaylı sonucu düzelt" },
  take: { kinds: ["konsultasyon"], from: ["istendi"], who: unitExpert, label: "Üstlen" },
  answer: { kinds: ["konsultasyon"], from: ["istendi", "kabul_edildi"], who: (a, o) => unitExpert(a, o) && (!o.receivedBy || o.receivedBy === a.email), label: "Cevapla" },
  perform: { kinds: ["islem"], from: ["istendi"], who: (a, o) => own(a, o.unitCode) && ["clinician", "unit_manager"].includes(a.role), label: "Yapıldı olarak kaydet" },
  decline: { kinds: ["goruntuleme", "konsultasyon", "islem"], from: ["istendi", "siraya_alindi", "kabul_edildi"], who: unitStaff, label: "Geri çevir" },
  cancel: { kinds: ["lab", "goruntuleme", "konsultasyon", "islem"], from: ["istendi", "siraya_alindi", "numune_alindi", "numune_reddedildi", "kabul_edildi"], who: (a, o, v) => careClinician(a, v) || (o.createdBy === a.email && a.role === "clinician"), label: "İstemi iptal et" },
};
const allowed = (rule: Rule, a: RequestActor, o: Order, v: Visit) => rule.kinds.includes(o.kind as OrderKind) && rule.from.includes(o.status) && !(o.kind === "lab" && rule === RULES.cancel && o.status === "kabul_edildi") && rule.who(a, o, v);

export async function advanceOrder(db: Db, actor: RequestActor, reference: string, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const name = String(input.step ?? ""), rule = Object.hasOwn(RULES, name) ? RULES[name] : fail(422, "İstem adımı geçersiz.", "INVALID_STEP");
  const reason = ["refuse", "return", "correct", "decline", "cancel"].includes(name) ? clinicalText(input.reason, "Gerekçe", 5, 300) : null;
  const text = ["report", "answer", "perform"].includes(name) ? clinicalText(input.text, name === "report" ? "Rapor" : name === "answer" ? "Cevap" : "İşlem kaydı", 10, 4000) : null;
  const rows = name === "result" ? resultRows(input.results) : [];
  return atomically(async () => {
    const { order, visit, steps, step } = await loadOrder(db, actor, reference);
    // Aynı adımı iki kişi atarsa ikincisi "zaten yapıldı" yanıtı alır; yetki hatasıyla karışmaz.
    if (!rule.kinds.includes(order.kind as OrderKind)) fail(422, "Bu adım bu istem türünde yok.", "INVALID_STEP");
    if (name === "approve" && REPORTED.includes(order.status) && order.resultedBy === actor.email) fail(403, "Sonucu veya raporu giren kişi onaylayamaz; başka bir uzman onaylamalı.", "SELF_APPROVAL");
    if (!rule.who(actor, order, visit)) fail(403, name === "answer" && order.receivedBy ? `Bu isteği ${maskEmail(order.receivedBy)} üstlendi.` : "Bu adım biriminizin veya görevinizin yetkisinde değil.", "ORDER_ACCESS_DENIED");
    if (!allowed(rule, actor, order, visit)) fail(409, `Bu istem şu an "${ORDER_STATUS[order.status]}" durumunda; adım uygulanamaz.`, "ORDER_STATE");
    const now = new Date(), w = work(), set: Partial<Order> = {}, chainSet: Partial<typeof processChains.$inferInsert> = {};
    const history = await db.select().from(orderRevisions).where(eq(orderRevisions.orderReference, reference)).orderBy(orderRevisions.revision), current = history.at(-1), corrected = history.some((r) => r.approvedAt);
    let hop = `${rule.label}.`, tell: { units: string[]; people: (string | null)[]; title: string; path: string } | null = null, charge = false, closes = false, cancelled = false;
    if (name === "collect") {
      set.status = "numune_alindi"; set.collectedAt = now; set.collectedBy = actor.email; set.barcode = `N${localDay(now).slice(2).replaceAll("-", "")}${crypto.randomUUID().replaceAll("-", "").slice(0, 7).toUpperCase()}`;
      hop = "Numune alındı, barkod basıldı."; tell = { units: [order.unitCode], people: [], title: "Numune yolda", path: ORDER_PATHS.lab };
    }
    if (name === "receive") {
      if (String(input.barcode ?? "").trim().toUpperCase() !== order.barcode) fail(422, "Barkod bu istemin numunesiyle eşleşmiyor.", "BARCODE_MISMATCH");
      set.status = "kabul_edildi"; set.receivedAt = now; set.receivedBy = actor.email; chainSet.status = "islemde"; chainSet.currentOwner = actor.email; hop = "Numune barkodla kabul edildi."; charge = true;
    }
    if (name === "refuse") { set.status = "numune_reddedildi"; set.reason = reason; set.barcode = null; hop = "Numune reddedildi."; tell = { units: [order.requestedUnit], people: [order.createdBy, order.collectedBy], title: "Numune reddedildi, yeniden alınmalı", path: filePath(visit.reference, "istemler") }; }
    if (name === "run") { set.status = "calisildi"; set.performedAt = now; set.performedBy = actor.email; hop = "Numune çalışıldı."; }
    if (name === "result") { set.status = "sonuc_girildi"; set.resultedAt = now; set.resultedBy = actor.email; hop = "Sonuç girildi, uzman onayı bekliyor."; tell = { units: [order.unitCode], people: [], title: "Sonuç onayı bekliyor", path: ORDER_PATHS.lab }; }
    if (name === "schedule") {
      const at = Number(input.scheduledAt);
      if (!Number.isSafeInteger(at) || at < now.getTime() - 300_000 || at > now.getTime() + 180 * 86_400_000) fail(422, "Randevu saati şimdiden sonra ve en çok 180 gün içinde olmalı.", "INVALID_TIME");
      set.status = "siraya_alindi"; set.scheduledAt = new Date(at); hop = `Randevu verildi: ${new Date(at).toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Istanbul" })}`;
      tell = { units: [order.requestedUnit], people: [order.createdBy], title: "Görüntüleme randevusu verildi", path: filePath(visit.reference, "istemler") };
    }
    if (name === "shoot") { set.status = "cekildi"; set.performedAt = now; set.performedBy = actor.email; chainSet.status = "islemde"; chainSet.currentOwner = actor.email; hop = "Çekim yapıldı, rapor bekliyor."; charge = true; }
    if (name === "report") { set.status = "rapor_yazildi"; set.report = text; set.resultedAt = now; set.resultedBy = actor.email; hop = "Rapor yazıldı, onay bekliyor."; tell = { units: [order.unitCode], people: [], title: "Rapor onayı bekliyor", path: ORDER_PATHS.goruntuleme }; }
    if (name === "approve") { set.status = "onaylandi"; set.approvedAt = now; set.approvedBy = actor.email; hop = corrected ? "Düzeltilen sonuç onaylandı, hekime iletildi." : "Uzman onayladı, sonuç hekime iletildi."; closes = true; tell = { units: [], people: [order.createdBy], title: `${corrected ? "Sonuç düzeltildi" : "Sonuç hazır"}: ${order.serviceName}`, path: filePath(visit.reference, "sonuclar") }; }
    if (name === "return") { set.status = order.kind === "lab" ? "calisildi" : "cekildi"; set.reason = reason; hop = "Düzeltmeye gönderildi."; tell = { units: [], people: [order.resultedBy], title: "Sonuç düzeltmeye gönderildi", path: ORDER_PATHS[order.kind as OrderKind] }; }
    if (name === "correct") {
      // Onaylı sürüm dosyada kalır; yeni sürüm başka bir uzmanın onayından sonra geçerli olur. "Gördüm" bilgisi sıfırlanır.
      Object.assign(set, { status: order.kind === "lab" ? "calisildi" : "cekildi", reason, approvedAt: null, approvedBy: null, closedAt: null, seenAt: null, seenBy: null });
      Object.assign(chainSet, { status: "islemde", closedAt: null, currentOwner: actor.email }); hop = "Onaylı sonuç düzeltmeye alındı.";
      tell = { units: [], people: [order.createdBy], title: `Sonuç düzeltiliyor: ${order.serviceName}`, path: filePath(visit.reference, "sonuclar") };
    }
    if (name === "take") { set.status = "kabul_edildi"; set.receivedAt = now; set.receivedBy = actor.email; chainSet.currentOwner = actor.email; hop = "Konsültasyon üstlenildi."; tell = { units: [], people: [order.createdBy], title: "Konsültasyon üstlenildi", path: filePath(visit.reference, "istemler") }; }
    if (name === "answer") { set.status = "cevaplandi"; set.report = text; set.performedAt = now; set.performedBy = actor.email; hop = "Konsültasyon cevaplandı."; closes = charge = true; tell = { units: [], people: [order.createdBy], title: `Cevap hazır: ${order.serviceName}`, path: filePath(visit.reference, "sonuclar") }; }
    if (name === "perform") { set.status = "yapildi"; set.report = text; set.performedAt = now; set.performedBy = actor.email; hop = "İşlem yapıldı."; closes = charge = true; tell = { units: [], people: [order.createdBy], title: `İşlem yapıldı: ${order.serviceName}`, path: filePath(visit.reference, "islemler") }; }
    if (name === "decline" || name === "cancel") {
      set.status = "iptal"; set.reason = reason; closes = cancelled = true; hop = name === "cancel" ? "İstem iptal edildi." : "Birim geri çevirdi.";
      tell = name === "cancel" ? { units: [order.unitCode], people: [order.receivedBy], title: `İstem iptal edildi: ${order.serviceName}`, path: ORDER_PATHS[order.kind as OrderKind] } : { units: [], people: [order.createdBy], title: `Birim geri çevirdi: ${order.serviceName}`, path: filePath(visit.reference, "istemler") };
    }
    if (closes) { set.closedAt = now; chainSet.closedAt = now; chainSet.status = cancelled ? "reddedildi" : "tamamlandi"; }
    if (visit.status === "acik") w.statements.push(...visitWrite(db, visit, now));
    w.statements.push(
      ...requireRow(db, sql`SELECT 1 FROM visit_orders WHERE reference=${order.reference} AND version=${order.version} AND status=${order.status}`),
      db.update(visitOrders).set({ ...set, updatedAt: now, version: order.version + 1 }).where(eq(visitOrders.reference, order.reference)),
    );
    if (name === "result" || name === "report") {
      const revision = (current?.revision ?? 0) + 1;
      w.statements.push(db.insert(orderRevisions).values({ institution: order.institution, orderReference: reference, revision, report: name === "report" ? text : null, enteredBy: actor.email, enteredAt: now }));
      w.statements.push(...rows.map((r, i) => db.insert(orderResults).values({ institution: order.institution, orderReference: reference, revision, position: i, parameter: r.name, value: r.value, unitLabel: r.unit, refLow: r.low, refHigh: r.high, enteredBy: actor.email, enteredAt: now })));
    }
    if (name === "approve" && current) w.statements.push(db.update(orderRevisions).set({ approvedBy: actor.email, approvedAt: now }).where(eq(orderRevisions.id, current.id)));
    if (reason) w.statements.push(db.insert(orderEvents).values({ institution: order.institution, orderReference: reference, revision: ["return", "correct"].includes(name) ? current?.revision ?? null : null, step: name, reason, actor: actor.email, at: now }));
    change(db, actor, w, step, now, chainSet, { action: closes ? (cancelled ? "reddedildi" : "tamamlandi") : name === "receive" || name === "take" || name === "shoot" ? "kabul_edildi" : "ilerledi", reason: hop, receivedBy: chainSet.currentOwner ?? null, decision: cancelled ? "cancelled" : null }, `order.${name}`, `order:${order.reference}`);
    if (charge) w.statements.push(...await chargeStatement(db, actor, order, now));
    if (visit.status === "acik" && (closes || chainSet.status === "islemde")) await openExitIfReady(db, actor, w, await settingsMap(db), visit, steps, [step.chain.reference], 0, now);
    if (tell) w.statements.push(...await notice(db, actor, tell.units, tell.people, visit, tell.title, `${visit.patientCode} · ${tell.units.length ? STEP_LABELS[order.kind as OrderKind] : order.serviceName}`, `order:${order.reference}:${order.version}`, now, tell.path));
    await commitAllWithAudit(db, w.statements, w.audits);
    return { reference: order.reference, status: set.status, barcode: set.barcode ?? null };
  });
}
type ResultRow = { name: string; value: string; unit: string | null; low: number | null; high: number | null };
function resultRows(input: unknown): ResultRow[] {
  if (!Array.isArray(input) || !input.length || input.length > 40) return fail(422, "En az bir sonuç satırı girin.", "RESULT_REQUIRED");
  return input.map((raw) => {
    const r = raw as Record<string, unknown>, low = numberOf(r?.low, "Alt sınır"), high = numberOf(r?.high, "Üst sınır");
    if (low !== null && high !== null && low > high) fail(422, "Alt sınır üst sınırdan büyük olamaz.", "INVALID_RANGE");
    const name = clinicalText(r?.name, "Parametre", 1, 80), read = readResult(clinicalText(String(r?.value ?? ""), "Değer", 1, 200));
    if (read.kind === "ambiguous") return fail(422, `${name} sonucu iki türlü okunabilir: ${askNumber(read.options)} Hangisiyse öyle yazın.`, "NUMBER_AMBIGUOUS");
    return { name, value: read.text, unit: r?.unit ? cleanText(r.unit, "Birim", 1, 24) : null, low, high };
  });
}

/** İstem yapılmadan doğrudan kaydedilen işlem (ör. muayenede yapılan pansuman). */
export async function recordProcedure(db: Db, actor: RequestActor, reference: string, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const text = clinicalText(input.text, "İşlem kaydı", 10, 4000);
  const [service] = await servicesByCode(db, actor, [String(input.service ?? "").toUpperCase()]);
  if (service?.kind !== "islem") fail(422, "Yapılan işlemi katalogdan seçin.", "SERVICE_NOT_FOUND");
  return atomically(async () => {
    const loaded = await loadVisit(db, reference), { visit } = loaded;
    requireOrderer(actor, loaded);
    const now = new Date(), w = work();
    w.statements.push(...visitWrite(db, visit, now));
    const opened = openOrder(db, actor, w, visit, { kind: "islem", code: service.code, name: service.name, unit: visit.careUnit, note: null, target: null }, "Normal", now, { status: "yapildi", report: text, performedAt: now, performedBy: actor.email, closedAt: now });
    w.statements.push(db.update(processChains).set({ status: "tamamlandi", closedAt: now, currentOwner: actor.email }).where(eq(processChains.reference, opened.chainReference)),
      db.insert(processChainHops).values({ chainReference: opened.chainReference, hopIndex: 1, action: "tamamlandi", fromUnitCode: visit.careUnit, toUnitCode: visit.careUnit, givenBy: actor.email, receivedBy: actor.email, decision: null, reason: "İşlem yapıldı ve kaydedildi.", durationSec: 0, createdAt: now }));
    w.statements.push(...await chargeStatement(db, actor, { reference: opened.reference, visitReference: visit.reference, serviceCode: service.code, serviceName: service.name }, now));
    w.audits.push({ actor: actor.email, action: "order.perform", resource: opened.reference, detail: `visit:${visit.reference}; doğrudan kayıt` });
    await commitAllWithAudit(db, w.statements, w.audits);
    return { reference: opened.reference };
  });
}
export async function markSeen(db: Db, actor: RequestActor, reference: string) {
  await flowWriteScope(db, actor);
  return atomically(async () => {
    const { order, visit } = await loadOrder(db, actor, reference);
    if (!(actor.role === "clinician" && (careTeam(actor, visit) || order.createdBy === actor.email))) fail(403, "Sonucu istemi yapan birimin hekimi gördü olarak işaretler.", "CARE_CLINICIAN_REQUIRED");
    if (!["onaylandi", "cevaplandi", "yapildi"].includes(order.status) || order.seenAt) fail(409, "Sonuç henüz çıkmamış veya zaten görüldü.", "ORDER_STATE");
    const now = new Date();
    await commitAllWithAudit(db, [...requireRow(db, sql`SELECT 1 FROM visit_orders WHERE reference=${reference} AND version=${order.version}`), db.update(visitOrders).set({ seenAt: now, seenBy: actor.email, version: order.version + 1, updatedAt: now }).where(eq(visitOrders.reference, reference))], [{ actor: actor.email, action: "order.seen", resource: reference }]);
    return { reference };
  });
}

// ---- Hekim kayıtları ---------------------------------------------------------------------------------------------
/** Kayıt silinmez ve üzerine yazılmaz; düzeltme, öncekinin yerini alan yeni kayıttır. */
export async function addRecord(db: Db, actor: RequestActor, reference: string, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const kind = String(input.kind ?? "") as RecordKind;
  if (!Object.hasOwn(RECORD_KINDS, kind)) fail(422, "Kayıt türünü seçin.", "RECORD_KIND_REQUIRED");
  const body = clinicalText(input.body, RECORD_KINDS[kind], 10, 6000), replaces = input.replaces ? Number(input.replaces) : null;
  return atomically(async () => {
    const loaded = await loadVisit(db, reference), { visit } = loaded, now = new Date(), w = work();
    // Epikriz ve düzeltmesi hasta ayrıldıktan sonra da tamamlanabilir; diğer kayıtlar açık ziyarette yazılır.
    if (kind === "epikriz" && visit.status === "kapali") { if (!careClinician(actor, visit)) fail(403, "Epikrizi hastanın bulunduğu birimin hekimi yazar.", "CARE_CLINICIAN_REQUIRED"); }
    else if (kind === "izlem") { if (!careTeam(actor, visit)) fail(403, "İzlem notunu hastanın bulunduğu birimin ekibi yazar.", "CARE_TEAM_REQUIRED"); if (visit.status !== "acik") fail(409, "Ziyaret kapanmış.", "VISIT_CLOSED"); }
    else requireOrderer(actor, loaded);
    if (replaces) {
      const [old] = await db.select().from(visitRecords).where(and(eq(visitRecords.id, replaces), eq(visitRecords.visitReference, reference))).limit(1);
      if (!old || old.kind !== kind) return fail(404, "Düzeltilecek kayıt bulunamadı.", "RECORD_NOT_FOUND");
      if (old.author !== actor.email) fail(403, "Kaydı yalnız yazan kişi düzeltir.", "NOT_AUTHOR");
      const [used] = await db.select({ id: visitRecords.id }).from(visitRecords).where(eq(visitRecords.replacesId, replaces)).limit(1);
      if (used) fail(409, "Bu kayıt zaten düzeltilmiş; son sürümü düzeltin.", "RECORD_REPLACED");
    }
    if (visit.status === "acik") w.statements.push(...visitWrite(db, visit, now));
    w.statements.push(db.insert(visitRecords).values({ institution: institutionOf(actor), visitReference: reference, kind, body, replacesId: replaces, author: actor.email, unitCode: visit.careUnit, createdAt: now }));
    if (kind === "muayene" && !replaces) {
      const [fee] = await db.select().from(serviceCatalog).where(and(eq(serviceCatalog.institution, institutionOf(actor)), eq(serviceCatalog.kind, "muayene"), eq(serviceCatalog.active, true), sql`(unit_code IS NULL OR unit_code=${visit.careUnit})`)).orderBy(sql`unit_code IS NULL`).limit(1);
      if (fee) w.statements.push(raw("INSERT INTO visit_charges(institution,visit_reference,service_code,service_name,qty,price_minor,created_by,created_at,priced) SELECT ?1,?2,?3,?4,1,?5,?6,?7,?8 WHERE NOT EXISTS (SELECT 1 FROM visit_charges WHERE visit_reference=?2 AND service_code=?3)", institutionOf(actor), reference, fee.code, fee.name, fee.priceMinor ?? 0, actor.email, now.getTime(), fee.priceMinor === null ? 0 : 1));
    }
    w.audits.push({ actor: actor.email, action: `record.${kind}`, resource: reference, detail: replaces ? `düzeltme:${replaces}` : `uzunluk:${body.length}` });
    await commitAllWithAudit(db, w.statements, w.audits);
    return { reference };
  });
}

// ---- Hizmet kalemleri ve vezne -----------------------------------------------------------------------------------
async function chargeStatement(db: Db, actor: RequestActor, order: Pick<Order, "reference" | "visitReference" | "serviceCode" | "serviceName">, now: Date): Promise<Statement[]> {
  const [service] = await db.select({ price: serviceCatalog.priceMinor }).from(serviceCatalog).where(and(eq(serviceCatalog.institution, institutionOf(actor)), eq(serviceCatalog.code, order.serviceCode))).limit(1);
  // Dizi döner: ifade tek başına beklenirse (await) işlemden önce çalışırdı.
  return [db.insert(visitCharges).values({ institution: institutionOf(actor), visitReference: order.visitReference, serviceCode: order.serviceCode, serviceName: order.serviceName, orderReference: order.reference, qty: 1, priceMinor: service?.price ?? 0, priced: typeof service?.price === "number", createdBy: actor.email, createdAt: now }).onConflictDoNothing()];
}
const BALANCE = (reference: string) => sql`(SELECT COALESCE(SUM(qty*price_minor),0) FROM visit_charges WHERE visit_reference=${reference} AND status='gecerli')-(SELECT COALESCE(SUM(amount_minor),0) FROM visit_payments WHERE visit_reference=${reference} AND status='gecerli')`;
async function cashVisit(db: Db, actor: RequestActor, reference: string, refund = false) {
  await flowWriteScope(db, actor);
  if (!own(actor, "VZN")) fail(403, "Hizmet kalemi ve tahsilatı vezne birimi işler.", "CASHIER_REQUIRED");
  const { visit } = await loadVisit(db, reference);
  if (visit.status === "iptal" && !refund) fail(409, "İptal edilen ziyarete işlem yapılmaz.", "VISIT_CLOSED");
  return visit;
}
export async function addCharge(db: Db, actor: RequestActor, reference: string, input: Record<string, unknown>) {
  await cashVisit(db, actor, reference);
  const qty = Number(input.qty ?? 1), [service] = await servicesByCode(db, actor, [String(input.service ?? "").toUpperCase()]);
  if (!service) return fail(422, "Hizmeti katalogdan seçin.", "SERVICE_NOT_FOUND");
  if (service.priceMinor === null) fail(422, "Bu hizmetin fiyatı katalogda tanımlı değil.", "PRICE_MISSING");
  if (!Number.isInteger(qty) || qty < 1 || qty > 999) fail(422, "Adet 1 ile 999 arasında olmalı.", "INVALID_QTY");
  await atomically(async () => { await cashVisit(db, actor, reference); await commitAllWithAudit(db, [...requireRow(db, sql`SELECT 1 FROM patient_visits WHERE reference=${reference} AND status<>'iptal'`), db.insert(visitCharges).values({ institution: institutionOf(actor), visitReference: reference, serviceCode: service.code, serviceName: service.name, qty, priceMinor: service.priceMinor!, createdBy: actor.email, createdAt: new Date() })], [{ actor: actor.email, action: "charge.add", resource: reference, detail: `service:${service.code}; qty:${qty}` }]); });
  return { reference };
}
export async function voidCharge(db: Db, actor: RequestActor, reference: string, input: Record<string, unknown>) {
  await cashVisit(db, actor, reference);
  const id = Number(input.id), reason = clinicalText(input.reason, "Gerekçe", 5, 300);
  return atomically(async () => {
    const [row] = await db.select().from(visitCharges).where(and(eq(visitCharges.id, id), eq(visitCharges.visitReference, reference))).limit(1);
    if (!row) return fail(404, "Kalem bulunamadı.", "CHARGE_NOT_FOUND");
    if (row.status !== "gecerli") fail(409, "Bu kalem zaten iptal edilmiş.", "CHARGE_STATE");
    const total = row.qty * row.priceMinor, [bal] = await db.all<{ b: number }>(sql`SELECT ${BALANCE(reference)} b`);
    if (Number(bal.b) < total) fail(409, "Bu kalem tahsil edilmiş; önce tahsilat iptal edilmeli.", "CHARGE_PAID");
    await commitAllWithAudit(db, [...requireRow(db, sql`SELECT 1 FROM visit_charges WHERE id=${id} AND status='gecerli' AND (${BALANCE(reference)})>=${total}`), db.update(visitCharges).set({ status: "iptal", reason }).where(eq(visitCharges.id, id))], [{ actor: actor.email, action: "charge.void", resource: reference, detail: `kalem:${id}; ${reason}` }]);
    return { reference };
  });
}
export async function takePayment(db: Db, actor: RequestActor, reference: string, input: Record<string, unknown>) {
  await cashVisit(db, actor, reference);
  const value = amount(input.amountMinor, "Tutar"), method = String(input.method ?? "");
  if (!value) fail(422, "Tutar sıfırdan büyük olmalı.", "INVALID_AMOUNT");
  if (!Object.hasOwn(PAYMENT_METHODS, method)) fail(422, "Ödeme şeklini seçin.", "METHOD_REQUIRED");
  return atomically(async () => {
    await cashVisit(db, actor, reference);
    const [bal] = await db.all<{ b: number }>(sql`SELECT ${BALANCE(reference)} b`), now = new Date(), receiptNo = ref("MKB", now);
    if (Number(bal.b) < value) fail(409, "Tutar kalan bakiyeden büyük olamaz.", "OVERPAYMENT");
    await commitAllWithAudit(db, [...requireRow(db, sql`SELECT 1 FROM patient_visits WHERE reference=${reference} AND status<>'iptal'`), ...requireRow(db, sql`SELECT 1 WHERE (${BALANCE(reference)})>=${value}`), db.insert(visitPayments).values({ institution: institutionOf(actor), visitReference: reference, receiptNo, amountMinor: value, method, createdBy: actor.email, createdAt: now })], [{ actor: actor.email, action: "payment.take", resource: reference, detail: `makbuz:${receiptNo}; kurus:${value}; ${method}` }]);
    return { reference, receiptNo };
  });
}
export async function cancelPayment(db: Db, actor: RequestActor, reference: string, input: Record<string, unknown>) {
  await cashVisit(db, actor, reference, true); // iptal ziyarette de iade yapılabilir
  const id = Number(input.id), reason = clinicalText(input.reason, "Gerekçe", 5, 300);
  if (actor.role !== "unit_manager") fail(403, "Tahsilat iptalini vezne sorumlusu yapar.", "MANAGER_REQUIRED");
  return atomically(async () => {
    const [row] = await db.select().from(visitPayments).where(and(eq(visitPayments.id, id), eq(visitPayments.visitReference, reference))).limit(1);
    if (!row) return fail(404, "Tahsilat bulunamadı.", "PAYMENT_NOT_FOUND");
    if (row.createdBy === actor.email) fail(403, "Tahsilatı alan kişi iptal edemez.", "SELF_APPROVAL");
    if (row.status !== "gecerli") fail(409, "Bu tahsilat zaten iptal edilmiş.", "PAYMENT_STATE");
    await commitAllWithAudit(db, [...requireRow(db, sql`SELECT 1 FROM visit_payments WHERE id=${id} AND status='gecerli'`), db.update(visitPayments).set({ status: "iptal", reason, cancelledBy: actor.email }).where(eq(visitPayments.id, id))], [{ actor: actor.email, action: "payment.cancel", resource: reference, detail: `makbuz:${row.receiptNo}; ${reason}` }]);
    return { reference };
  });
}

// ---- Hizmet kataloğu ---------------------------------------------------------------------------------------------
export const SERVICE_KINDS = { muayene: "Muayene", lab: "Laboratuvar", goruntuleme: "Görüntüleme", konsultasyon: "Konsültasyon", islem: "İşlem / müdahale", diger: "Diğer hizmet" } as const;
const paramsOf = (s: Pick<Service, "parameters">): Param[] => { try { return JSON.parse(s.parameters) as Param[]; } catch { return []; } };
const canEditService = (a: RequestActor, unit: string | null) => admin(a) || (!!unit && a.role === "unit_manager" && own(a, unit));
export async function saveService(db: Db, actor: RequestActor, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const kind = String(input.kind ?? ""), unit = input.unitCode ? String(input.unitCode).toUpperCase() : null, consult = kind === "konsultasyon";
  if (consult && (!unit || !inGroup(unit, "klinik"))) fail(422, "Konsültasyonu veren branşı seçin.", "UNIT_REQUIRED");
  // Konsültasyon istemi branşla açılır; fiyat bu koddan bulunur, bu yüzden kod elle yazılmaz.
  const code = consult ? `KONS-${unit}` : String(input.code ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9ÇĞİÖŞÜ][A-Z0-9ÇĞİÖŞÜ._-]{1,23}$/.test(code) || (!consult && code.startsWith("KONS-"))) fail(422, "Kod 2–24 karakter; harf, rakam, nokta ve tire.", "INVALID_CODE");
  if (!Object.hasOwn(SERVICE_KINDS, kind)) fail(422, "Hizmet türünü seçin.", "INVALID_KIND");
  if (kind === "lab" || kind === "goruntuleme" ? !unit || !inGroup(unit, "tani") : unit && !HOSPITAL_UNITS.some((u) => u.code === unit)) fail(422, "Bu türe uygun birimi seçin.", "UNIT_REQUIRED");
  if (!canEditService(actor, unit)) fail(403, "Kataloğu operasyon yöneticisi veya hizmeti veren birimin sorumlusu düzenler.", "MANAGER_REQUIRED");
  const parameters = (Array.isArray(input.parameters) ? input.parameters : []).slice(0, 41).map((raw) => {
    const p = raw as Record<string, unknown>, low = numberOf(p.low, "Alt sınır"), high = numberOf(p.high, "Üst sınır");
    if (low !== null && high !== null && low > high) fail(422, "Alt sınır üst sınırdan büyük olamaz.", "INVALID_RANGE");
    return { name: cleanText(p.name, "Parametre", 1, 80), unit: p.unit ? cleanText(p.unit, "Birim", 1, 24) : null, low, high };
  });
  if (parameters.length > 40) fail(422, "En çok 40 parametre girilir.", "TOO_MANY_PARAMETERS");
  const minutes = numberOf(input.targetMinutes, "Hedef süre");
  if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 100_000)) fail(422, "Hedef süre 1–100000 dakika olmalı.", "INVALID_MINUTES");
  const price = input.priceMinor === null || input.priceMinor === undefined || input.priceMinor === "" ? null : amount(input.priceMinor, "Fiyat");
  const value = { kind, name: cleanText(input.name, "Hizmet adı", 2, 120), unitCode: unit, specimen: input.specimen ? cleanText(input.specimen, "Numune türü", 2, 60) : null, parameters: JSON.stringify(parameters), targetMinutes: minutes, priceMinor: price, active: input.active !== false, updatedBy: actor.email, updatedAt: new Date() };
  return atomically(async () => {
    const [old] = await db.select().from(serviceCatalog).where(and(eq(serviceCatalog.institution, institutionOf(actor)), eq(serviceCatalog.code, code))).limit(1);
    if (old && !canEditService(actor, old.unitCode)) fail(403, "Bu hizmet başka birimin.", "MANAGER_REQUIRED");
    if (old && old.kind !== kind && (consult || old.kind === "konsultasyon")) fail(409, "Bu kod konsültasyona ayrılmıştır.", "CATALOG_CONFLICT");
    if (old && Number(input.version) !== old.version) fail(409, "Bu hizmet kodu var veya başka biri tarafından değiştirildi; yenileyip tekrar deneyin.", "CATALOG_CONFLICT");
    const statements: Statement[] = old
      ? [...requireRow(db, sql`SELECT 1 FROM service_catalog WHERE id=${old.id} AND version=${old.version}`), db.update(serviceCatalog).set({ ...value, version: old.version + 1 }).where(eq(serviceCatalog.id, old.id))]
      : [db.insert(serviceCatalog).values({ institution: institutionOf(actor), code, ...value })];
    await commitAllWithAudit(db, statements, [{ actor: actor.email, action: "catalog.save", resource: `hizmet:${code}`, detail: `kind:${kind}; unit:${unit ?? "-"}; price:${price ?? "yok"}` }]);
    return { code };
  });
}

// ---- Görünümler --------------------------------------------------------------------------------------------------
/** Kişi yerine ekranda görünen ad: hesabın görev etiketi; hesabı olmayan eğitim kaydı birim kodu ve sırayla (Hekim DHL-1) görünür. */
async function labeler(db: Db) {
  const rows = await db.select({ email: staffAccounts.email, label: staffAccounts.displayLabel }).from(staffAccounts);
  const map = new Map(rows.map((r) => [r.email, r.label]));
  return (email: string | null | undefined) => {
    if (!email) return null;
    const training = /^egitim\.([a-z]+)\.(\d)@/.exec(email);
    return map.get(email) ?? (training ? `${inGroup(training[1].toUpperCase(), "klinik") ? "Hekim" : "Görevli"} ${training[1].toUpperCase()}-${training[2]}` : maskEmail(email));
  };
}
type Label = Awaited<ReturnType<typeof labeler>>;
type Extra = { results: (typeof orderResults.$inferSelect)[]; revisions: (typeof orderRevisions.$inferSelect)[]; events: (typeof orderEvents.$inferSelect)[] };
function orderView(actor: RequestActor, o: Order, v: Visit, label: Label, extra: Extra, services: Map<string, Service>, content: boolean, now: number) {
  const final = ORDER_FINAL.includes(o.status), unit = own(actor, o.unitCode) || trainingAdmin(actor), clinicalUnit = (own(actor, o.unitCode) && clinicalRole(actor)) || trainingAdmin(actor), inUnit = o.kind === "konsultasyon" || o.kind === "islem" ? clinicalUnit : unit, named = seesName(actor, o) || content, ready = ["onaylandi", "cevaplandi", "yapildi"].includes(o.status);
  const shown = (content && ready) || inUnit, due = o.dueAt ? ms(o.dueAt) : null, end = o.closedAt ? ms(o.closedAt) : now, writer = !["privacy_officer", "security_officer"].includes(actor.role);
  const service = services.get(o.serviceCode), mine = extra.results.filter((r) => r.orderReference === o.reference), last = Math.max(0, ...mine.map((r) => r.revision)), events = extra.events.filter((e) => e.orderReference === o.reference);
  const rowsOf = (revision: number) => mine.filter((r) => r.revision === revision).sort((a, b) => a.position - b.position).map((r) => ({ name: r.parameter, value: r.value, unit: r.unitLabel, low: r.refLow, high: r.refHigh, side: rangeSide(r.value, r.refLow, r.refHigh) }));
  const all = extra.revisions.filter((r) => r.orderReference === o.reference).sort((a, b) => a.revision - b.revision), approved = all.some((r) => r.approvedAt), correcting = approved && !final;
  // Tedavi ekibi yalnız onaylanmış sürümleri, istemi yürüten birim bütün sürümleri görür. Geçerli sürüm ayrıca listelenmez.
  const latest = all.at(-1), current = shown && (ready || REPORTED.includes(o.status));
  const previous = all.filter((r) => (inUnit || (content && r.approvedAt)) && !(current && r === latest)).map((r) => { const why = events.filter((e) => e.revision === r.revision).at(-1); return { revision: r.revision, results: rowsOf(r.revision), report: r.report, by: label(r.enteredBy), at: ms(r.enteredAt), approvedBy: label(r.approvedBy), approvedAt: r.approvedAt ? ms(r.approvedAt) : null, reason: why?.reason ?? null, reasonBy: label(why?.actor) }; });
  return {
    reference: o.reference, visit: v.reference, patientCode: v.patientCode, kind: o.kind as OrderKind, code: named ? o.serviceCode : "", name: named ? o.serviceName : STEP_LABELS[o.kind as OrderKind], unitCode: o.unitCode, unit: unitLabelOf(o.unitCode), requestedUnit: unitLabelOf(o.requestedUnit), priority: o.priority, note: content || clinicalUnit ? o.note : null,
    status: o.status, statusText: ORDER_STATUS[o.status] ?? o.status, final, ready, specimen: named ? service?.specimen ?? null : null, barcode: named ? o.barcode : null, scheduledAt: o.scheduledAt ? ms(o.scheduledAt) : null,
    createdAt: ms(o.createdAt), createdBy: label(o.createdBy), collectedAt: o.collectedAt ? ms(o.collectedAt) : null, receivedAt: o.receivedAt ? ms(o.receivedAt) : null, performedAt: o.performedAt ? ms(o.performedAt) : null, performedBy: label(o.performedBy), resultedAt: o.resultedAt ? ms(o.resultedAt) : null, resultedBy: label(o.resultedBy),
    approvedAt: o.approvedAt ? ms(o.approvedAt) : null, approvedBy: label(o.approvedBy), closedAt: o.closedAt ? ms(o.closedAt) : null, reason: content || inUnit ? o.reason : null, revision: latest?.revision ?? null, correcting, corrected: ready && all.filter((r) => r.approvedAt).length > 1, previous, dueAt: due, late: !!due && end > due && o.status !== "iptal", minutes: Math.max(0, Math.floor((end - ms(o.createdAt)) / 60_000)), seen: !!o.seenAt,
    report: current ? o.report : null, hidden: ready && !shown,
    results: current ? rowsOf(latest?.revision ?? last) : [],
    template: own(actor, o.unitCode) && service ? paramsOf(service) : [],
    actions: writer ? Object.entries(RULES).filter(([, rule]) => allowed(rule, actor, o, v)).map(([step, rule]) => ({ step, label: rule.label })) : [],
    canSee: writer && ready && !o.seenAt && actor.role === "clinician" && careTeam(actor, v),
  };
}
export type OrderView = ReturnType<typeof orderView>;
async function catalogMap(db: Db, actor: RequestActor) { return new Map((await db.select().from(serviceCatalog).where(eq(serviceCatalog.institution, institutionOf(actor)))).map((s) => [s.code, s])); }
async function extraOf(db: Db, references: string[]): Promise<Extra> {
  const refs = list(references), [results, revisions, events] = await Promise.all([db.select().from(orderResults).where(sql`order_reference IN ${refs}`), db.select().from(orderRevisions).where(sql`order_reference IN ${refs}`), db.select().from(orderEvents).where(sql`order_reference IN ${refs}`).orderBy(orderEvents.id)]);
  return { results, revisions, events };
}

async function visitRows(db: Db, actor: RequestActor, where: SQL, limit = 300) {
  const { patientVisits } = await import("../db/schema");
  return db.select().from(patientVisits).where(and(visibleVisits(actor), where)).orderBy(desc(patientVisits.openedAt)).limit(limit);
}
const dayStart = (now: number) => Date.parse(`${localDay(new Date(now))}T00:00:00+03:00`);
export const VISIT_STATE = { bekleyen: "Muayene bekliyor", islemde: "İşlemde", sonuc: "Sonuç bekliyor", yatan: "Yatıyor", cikis: "Çıkış işlemleri", taburcu: "Çıkış yaptı", iptal: "İptal", gelmedi: "Gelmedi" } as const;
export type VisitState = keyof typeof VISIT_STATE;

/** Ana ekran: bugün açılan ve hâlâ açık olan ziyaretler, saatlik geliş, birim yoğunluğu ve geciken istemler. */
export async function hospitalToday(db: Db, actor: RequestActor, query = "") {
  await visitReadScope(actor);
  const now = Date.now(), start = dayStart(now), q = query.trim().toUpperCase();
  const visits = await visitRows(db, actor, q ? sql`(patient_visits.patient_code LIKE ${`%${q}%`} OR patient_visits.reference LIKE ${`%${q}%`} OR EXISTS (SELECT 1 FROM visit_orders o WHERE o.visit_reference=patient_visits.reference AND o.barcode=${q}))` : sql`(patient_visits.opened_at>=${start} OR patient_visits.status='acik' OR patient_visits.closed_at>=${start})`, q ? 60 : 400);
  const refs = visits.map((v) => v.reference), [steps, orders, label] = await Promise.all([stepsOf(db, refs), db.select().from(visitOrders).where(sql`${visitOrders.visitReference} IN ${list(refs)} AND ${visitOrders.institution}=${institutionOf(actor)} AND ${visitOrders.status}<>'iptal'`), labeler(db)]);
  const byVisit = new Map<string, Order[]>();
  for (const o of orders) byVisit.set(o.visitReference, [...(byVisit.get(o.visitReference) ?? []), o]);
  const rows = visits.map((v) => {
    const s = steps.get(v.reference) ?? [], mine = byVisit.get(v.reference) ?? [], tests = mine.filter((o) => o.kind === "lab" || o.kind === "goruntuleme"), open = tests.filter((o) => !ORDER_FINAL.includes(o.status));
    const poli = latest(s, "poliklinik"), taken = poli?.hops.find((h) => h.action === "kabul_edildi"), waiting = v.status === "acik" && poli?.chain.status === "acik";
    const state: VisitState = v.status === "iptal" ? (v.outcome === "gelmedi" ? "gelmedi" : "iptal") : v.status === "kapali" ? "taburcu" : waiting ? "bekleyen" : v.dischargeDecidedAt ? "cikis" : open.length ? "sonuc" : v.bedId ? "yatan" : "islemde";
    return {
      reference: v.reference, patientCode: v.patientCode, entry: v.entry, queueNo: v.queueNo, branchCode: v.branchUnit, branch: unitLabelOf(v.branchUnit), unitCode: v.careUnit, unit: unitLabelOf(v.careUnit), bedId: v.bedId, state, openedAt: ms(v.openedAt), closedAt: v.closedAt ? ms(v.closedAt) : null,
      waitMinutes: poli ? Math.max(0, Math.floor(((taken ? ms(taken.createdAt) : v.closedAt ? ms(v.closedAt) : now) - ms(poli.chain.createdAt)) / 60_000)) : null, clinician: label(poli?.chain.currentOwner), tests: tests.length, testsReady: tests.length - open.length, unseen: tests.filter((o) => o.status === "onaylandi" && !o.seenAt).length,
      lateTests: open.filter((o) => o.dueAt && ms(o.dueAt) < now).length, provision: v.provision, now: s.filter((x) => isOpen(x.chain) && !isOrderKind(x.chain.stepKind)).map((x) => STEP_LABELS[x.chain.stepKind as keyof typeof STEP_LABELS]), calledAt: v.calledAt ? ms(v.calledAt) : null, room: v.calledRoom,
      queueStep: poli?.chain.reference ?? null, canTake: !!waiting && !["privacy_officer", "security_officer"].includes(actor.role) && (admin(actor) || own(actor, v.careUnit)),
    };
  });
  const today = rows.filter((r) => r.openedAt >= start), hour = (t: number) => new Date(t + 3 * 3_600_000).getUTCHours();
  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, count: today.filter((r) => hour(r.openedAt) === h).length }));
  const openRows = rows.filter((r) => !["taburcu", "iptal", "gelmedi"].includes(r.state));
  const units = [...new Set(openRows.map((r) => r.unitCode))].map((code) => { const u = openRows.filter((r) => r.unitCode === code), waits = u.filter((r) => r.state === "bekleyen").map((r) => r.waitMinutes ?? 0); return { code, name: unitLabelOf(code), waiting: waits.length, active: u.length - waits.length, longest: waits.length ? Math.max(...waits) : null }; }).sort((a, b) => b.waiting + b.active - a.waiting - a.active);
  const lateOrders = orders.filter((o) => !ORDER_FINAL.includes(o.status) && o.dueAt && ms(o.dueAt) < now).sort((a, b) => ms(a.dueAt!) - ms(b.dueAt!)).slice(0, 12)
    .map((o) => ({ reference: o.reference, visit: o.visitReference, patientCode: visits.find((v) => v.reference === o.visitReference)?.patientCode ?? "", name: seesName(actor, o) || ["clinician", "unit_manager"].includes(actor.role) && own(actor, visits.find((v) => v.reference === o.visitReference)?.careUnit ?? "") ? o.serviceName : STEP_LABELS[o.kind as OrderKind], unit: unitLabelOf(o.unitCode), status: ORDER_STATUS[o.status], lateMinutes: Math.floor((now - ms(o.dueAt!)) / 60_000) }));
  const readable = rows.map((r) => r.waitMinutes).filter((n, i): n is number => n !== null && rows[i].openedAt >= start && rows[i].state !== "bekleyen" && !["iptal", "gelmedi"].includes(rows[i].state));
  return {
    now, day: localDay(new Date(now)), query: q, training: demoWritesAllowed(), rows, hours, units, lateOrders, noTarget: orders.filter((o) => !ORDER_FINAL.includes(o.status) && !o.dueAt).length,
    totals: { arrived: today.length, bekleyen: openRows.filter((r) => r.state === "bekleyen").length, islemde: openRows.filter((r) => r.state === "islemde").length, sonuc: openRows.filter((r) => r.state === "sonuc").length, yatan: openRows.filter((r) => r.bedId).length, cikis: openRows.filter((r) => r.state === "cikis").length, taburcu: rows.filter((r) => r.state === "taburcu" && (r.closedAt ?? 0) >= start).length, medianWait: percentile(readable, 0.5) },
    actor: { role: actor.role, label: actor.label, unitCodes: actor.unitCodes, units: actor.unitCodes.map((u) => unitLabelOf(u)), canOpen: canIntake(actor) && !["privacy_officer", "security_officer"].includes(actor.role) }, branches: clinicalUnits(),
  };
}
export type HospitalToday = Awaited<ReturnType<typeof hospitalToday>>;

/** Birim iş listesi. Numune alma birimi bütün laboratuvar istemlerini, klinik birim kendi hastalarının numune ve işlemlerini görür. */
export async function worklist(db: Db, actor: RequestActor, kinds: OrderKind[], done: boolean) {
  await visitReadScope(actor);
  const now = Date.now(), units = list(actor.unitCodes), all = actor.canSeeAllUnits, nmk = actor.unitCodes.some((u) => SAMPLE_UNITS.includes(u));
  const scope = all ? sql`1=1` : sql`(unit_code IN ${units} OR requested_unit IN ${units}${nmk ? sql` OR kind='lab'` : sql``})`;
  const rows = await db.select().from(visitOrders).where(and(eq(visitOrders.institution, institutionOf(actor)), sql`kind IN ${list(kinds)}`, scope, done ? sql`status IN ${list(ORDER_FINAL)} AND closed_at>=${now - 7 * 86_400_000}` : sql`status NOT IN ${list(ORDER_FINAL)}`)).orderBy(done ? desc(visitOrders.closedAt) : visitOrders.createdAt).limit(300);
  const { patientVisits } = await import("../db/schema");
  const [visits, results, services, label] = await Promise.all([db.select().from(patientVisits).where(sql`reference IN ${list([...new Set(rows.map((r) => r.visitReference))])}`), extraOf(db, rows.map((r) => r.reference)), catalogMap(db, actor), labeler(db)]);
  const byRef = new Map(visits.map((v) => [v.reference, v]));
  const items = rows.map((o) => { const v = byRef.get(o.visitReference)!; return orderView(actor, o, v, label, results, services, careTeam(actor, v), now); })
    // Hekimin "Acil" girdisi önce, sonra istem zamanı. Sistem sıralama ölçütü üretmez.
    .sort((a, b) => done ? (b.closedAt ?? 0) - (a.closedAt ?? 0) : Number(b.priority === "Acil") - Number(a.priority === "Acil") || a.createdAt - b.createdAt);
  return { now, items, actor: { role: actor.role, unitCodes: actor.unitCodes }, units: [...new Set(items.map((i) => i.unit))] };
}
export type Worklist = Awaited<ReturnType<typeof worklist>>;

export async function patientFile(db: Db, actor: RequestActor, reference: string) {
  await visitReadScope(actor);
  const [visit] = await visitRows(db, actor, sql`patient_visits.reference=${reference}`, 1);
  if (!visit) return fail(404, "Ziyaret bulunamadı veya biriminizle ilgisi yok.", "VISIT_NOT_FOUND");
  const now = Date.now(), [orders, records, charges, payments, services, label] = await Promise.all([
    db.select().from(visitOrders).where(eq(visitOrders.visitReference, reference)).orderBy(visitOrders.createdAt), db.select().from(visitRecords).where(eq(visitRecords.visitReference, reference)).orderBy(visitRecords.id),
    db.select().from(visitCharges).where(eq(visitCharges.visitReference, reference)).orderBy(visitCharges.id), db.select().from(visitPayments).where(eq(visitPayments.visitReference, reference)).orderBy(visitPayments.id), catalogMap(db, actor), labeler(db)]);
  const content = readsContent(actor, visit, orders), team = careTeam(actor, visit) || trainingAdmin(actor), money = cashier(actor) || own(actor, "KBL") || own(actor, "TBR") || team;
  if (content) await recordRead(actor, `visit-file:${reference}`);
  const shown = team || content ? orders : orders.filter((o) => seesName(actor, o));
  const results = await extraOf(db, shown.map((o) => o.reference)), replaced = new Set(records.map((r) => r.replacesId).filter(Boolean));
  const { steps } = await loadVisit(db, reference), write = careClinician(actor, visit) && visit.status === "acik" && (!!visit.bedId || !["acik", "reddedildi"].includes(latest(steps, "poliklinik")?.chain.status ?? ""));
  const valid = charges.filter((c) => c.status === "gecerli"), paid = payments.filter((p) => p.status === "gecerli"), sum = (xs: number[]) => xs.reduce((n, x) => n + x, 0), total = sum(valid.map((c) => c.qty * c.priceMinor)), got = sum(paid.map((p) => p.amountMinor));
  const history = content ? await visitRows(db, actor, sql`patient_visits.patient_code=${visit.patientCode} AND patient_visits.reference<>${reference}`, 10) : [];
  return {
    reference, patientCode: visit.patientCode, content, now, called: visit.calledAt ? { at: ms(visit.calledAt), room: visit.calledRoom } : null,
    hiddenOrders: { total: orders.length - shown.length, open: orders.filter((o) => !shown.includes(o) && !ORDER_FINAL.includes(o.status)).length }, orders: shown.map((o) => orderView(actor, o, visit, label, results, services, content, now)),
    records: content ? records.map((r) => ({ id: r.id, kind: r.kind as RecordKind, body: r.body, author: label(r.author), unit: unitLabelOf(r.unitCode), at: ms(r.createdAt), replaces: r.replacesId, replaced: replaced.has(r.id), canEdit: r.author === actor.email && !replaced.has(r.id) && (write || (r.kind === "epikriz" && visit.status !== "iptal")) })) : [],
    history: history.map((v) => ({ reference: v.reference, branch: unitLabelOf(v.branchUnit), at: ms(v.openedAt), status: v.status })),
    billing: money ? { total, paid: got, balance: visit.status === "iptal" ? -got : total - got, items: valid.length, named: own(actor, "VZN") || team, charges: (own(actor, "VZN") || team ? charges : []).map((c) => ({ id: c.id, code: c.serviceCode, name: c.serviceName, qty: c.qty, price: c.priceMinor, priced: c.priced, total: c.qty * c.priceMinor, status: c.status, reason: c.reason, at: ms(c.createdAt) })), payments: payments.map((p) => ({ id: p.id, receiptNo: p.receiptNo, amount: p.amountMinor, method: PAYMENT_METHODS[p.method as keyof typeof PAYMENT_METHODS] ?? p.method, status: p.status, reason: p.reason, by: label(p.createdBy), at: ms(p.createdAt), canCancel: p.status === "gecerli" && own(actor, "VZN") && actor.role === "unit_manager" && p.createdBy !== actor.email })) } : null,
    can: { order: write && !visit.dischargeDecidedAt, record: write, follow: careTeam(actor, visit) && visit.status === "acik", epikriz: careClinician(actor, visit) && (write || visit.status === "kapali"), cash: own(actor, "VZN") && visit.status !== "iptal" },
    services: write || own(actor, "VZN") ? [...services.values()].filter((s) => s.active).map((s) => ({ code: s.code, name: s.name, kind: s.kind, unit: s.unitCode ? unitLabelOf(s.unitCode) : null, specimen: s.specimen, price: own(actor, "VZN") ? s.priceMinor : null })).sort((a, b) => a.name.localeCompare(b.name, "tr")) : [],
    consultUnits: write ? clinicalUnits().filter((u) => u.code !== visit.careUnit) : [],
  };
}
export type PatientFile = Awaited<ReturnType<typeof patientFile>>;

export async function cashDesk(db: Db, actor: RequestActor, query = "") {
  await visitReadScope(actor);
  if (!cashier(actor)) fail(403, "Bu ekran vezne birimine açıktır.", "CASHIER_REQUIRED");
  const now = Date.now(), start = dayStart(now), q = query.trim().toUpperCase(), inst = institutionOf(actor);
  const rows = await db.all<{ reference: string; patient_code: string; branch_unit: string; status: string; opened_at: number; discharge_decided_at: number | null; total: number; paid: number; missing: number }>(sql`SELECT * FROM (SELECT v.reference,v.patient_code,v.branch_unit,v.status,v.opened_at,v.discharge_decided_at,
      (SELECT COALESCE(SUM(qty*price_minor),0) FROM visit_charges c WHERE c.visit_reference=v.reference AND c.status='gecerli') total,(SELECT COUNT(*) FROM visit_charges c WHERE c.visit_reference=v.reference AND c.status='gecerli' AND c.priced=0) missing,
      (SELECT COALESCE(SUM(amount_minor),0) FROM visit_payments p WHERE p.visit_reference=v.reference AND p.status='gecerli') paid
    FROM patient_visits v WHERE v.institution=${inst} AND (CASE WHEN v.status='iptal' THEN EXISTS (SELECT 1 FROM visit_payments p WHERE p.visit_reference=v.reference AND p.status='gecerli') ELSE EXISTS (SELECT 1 FROM visit_charges c WHERE c.visit_reference=v.reference) END)) WHERE ${q ? sql`(patient_code LIKE ${`%${q}%`} OR reference LIKE ${`%${q}%`})` : sql`(total>paid OR status='iptal' OR opened_at>=${start})`} ORDER BY status='iptal' DESC,(total>paid) DESC, discharge_decided_at IS NULL, opened_at DESC LIMIT 200`);
  const taken = await db.all<{ method: string; n: number; sum: number }>(sql`SELECT method,COUNT(*) n,SUM(amount_minor) sum FROM visit_payments WHERE institution=${inst} AND status='gecerli' AND created_at>=${start} GROUP BY method`);
  return { now, rows: rows.map((r) => ({ reference: r.reference, patientCode: r.patient_code, branch: unitLabelOf(r.branch_unit), open: r.status === "acik", leaving: !!r.discharge_decided_at && r.status === "acik", openedAt: r.opened_at, refund: r.status === "iptal" ? r.paid : 0, total: r.total, paid: r.paid, balance: r.status === "iptal" ? 0 : r.total - r.paid, missing: r.missing })), today: taken.map((t) => ({ method: PAYMENT_METHODS[t.method as keyof typeof PAYMENT_METHODS] ?? t.method, count: t.n, sum: t.sum })), canCash: own(actor, "VZN") };
}
export type CashDesk = Awaited<ReturnType<typeof cashDesk>>;

export async function catalogView(db: Db, actor: RequestActor) {
  await visitReadScope(actor);
  const rows = await db.select().from(serviceCatalog).where(eq(serviceCatalog.institution, institutionOf(actor))).orderBy(serviceCatalog.kind, serviceCatalog.name);
  return { kinds: SERVICE_KINDS, canAdd: admin(actor) || actor.role === "unit_manager", units: HOSPITAL_UNITS.filter((u) => admin(actor) || own(actor, u.code)).map((u) => ({ code: u.code, name: u.name })), items: rows.map((s) => ({ code: s.code, kind: s.kind, name: s.name, unitCode: s.unitCode, unit: s.unitCode ? unitLabelOf(s.unitCode) : null, specimen: s.specimen, parameters: paramsOf(s), targetMinutes: s.targetMinutes, priceMinor: s.priceMinor, active: s.active, version: s.version, canEdit: canEditService(actor, s.unitCode) })) };
}
export type CatalogView = Awaited<ReturnType<typeof catalogView>>;

// ---- İstatistik --------------------------------------------------------------------------------------------------
/** En yakın sıra yöntemi; boş dizide değer üretilmez. */
export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(p * s.length) - 1)];
}
export async function clinicalStats(db: Db, actor: RequestActor, options: { from?: string | null; to?: string | null; branch?: string | null; unit?: string | null } = {}) {
  await visitReadScope(actor);
  if (!["operations_manager", "unit_manager", "clinician"].includes(actor.role)) fail(403, "İstatistikler yönetici, birim sorumlusu ve hekimlere açıktır.", "STATS_ROLE_REQUIRED");
  const now = Date.now(), today = localDay(new Date(now)), valid = (d?: string | null) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) ? d : null);
  const to = valid(options.to) ?? today, from = valid(options.from) ?? localDay(new Date(Date.parse(`${to}T12:00:00+03:00`) - 13 * 86_400_000));
  const a = Date.parse(`${from}T00:00:00+03:00`), b = Date.parse(`${to}T00:00:00+03:00`) + 86_400_000;
  if (a >= b || b - a > 93 * 86_400_000) fail(422, "Tarih aralığı en çok 93 gün olmalı ve başlangıç bitişten önce gelmeli.", "INVALID_RANGE");
  // Yönetici dışındakiler yalnız kendi birimlerinin verisini görür.
  const all = admin(actor), mine = list(actor.unitCodes), branch = options.branch?.toUpperCase() || null, unit = options.unit?.toUpperCase() || null;
  const visitScope = sql`v.institution=${institutionOf(actor)} AND v.opened_at>=${a} AND v.opened_at<${b}${all ? sql`` : sql` AND (v.branch_unit IN ${mine} OR v.care_unit IN ${mine} OR EXISTS (SELECT 1 FROM visit_orders x WHERE x.visit_reference=v.reference AND x.unit_code IN ${mine}))`}${branch ? sql` AND v.branch_unit=${branch}` : sql``}${unit ? sql` AND (v.care_unit=${unit} OR EXISTS (SELECT 1 FROM visit_orders x WHERE x.visit_reference=v.reference AND x.unit_code=${unit}))` : sql``}`;
  const visits = await db.all<{ branch: string; status: string; outcome: string | null; opened: number; closed: number | null; entry: string; wait: number | null; who: string | null }>(sql`SELECT v.branch_unit branch,v.status,v.outcome,v.opened_at opened,v.closed_at closed,v.entry,
      (SELECT MIN(h.created_at)-c.created_at FROM process_chains c JOIN process_chain_hops h ON h.chain_reference=c.reference AND h.action='kabul_edildi' WHERE c.visit_reference=v.reference AND c.step_kind='poliklinik') wait,
      (SELECT h.given_by FROM process_chains c JOIN process_chain_hops h ON h.chain_reference=c.reference AND h.action='kabul_edildi' WHERE c.visit_reference=v.reference AND c.step_kind='poliklinik' ORDER BY h.created_at LIMIT 1) who
    FROM patient_visits v WHERE ${visitScope} ORDER BY v.opened_at DESC LIMIT 20000`);
  const orders = await db.all<{ kind: string; code: string; name: string; unit: string; status: string; created: number; received: number | null; performed: number | null; approved: number | null; closed: number | null; due: number | null }>(sql`SELECT o.kind,o.service_code code,o.service_name name,o.unit_code unit,o.status,o.created_at created,o.received_at received,o.performed_at performed,o.approved_at approved,COALESCE((SELECT MIN(r.approved_at) FROM order_revisions r WHERE r.order_reference=o.reference),o.closed_at) closed,o.due_at due
    FROM visit_orders o JOIN patient_visits v ON v.reference=o.visit_reference WHERE o.institution=${institutionOf(actor)} AND ${visitScope}${all ? sql`` : sql` AND (o.unit_code IN ${mine} OR o.requested_unit IN ${mine})`}${unit ? sql` AND (o.unit_code=${unit} OR o.requested_unit=${unit})` : sql``} LIMIT 60000`);
  const label = await labeler(db), min = (x: number) => Math.round(x / 60_000), day = (t: number) => localDay(new Date(t));
  const stat = (values: number[]) => ({ n: values.length, p50: percentile(values, 0.5), p90: percentile(values, 0.9) });
  const waits = (rows: typeof visits) => stat(rows.filter((v) => v.wait !== null).map((v) => min(v.wait!)));
  const lost = (v: (typeof visits)[number]) => v.status === "iptal";
  const days: { day: string; total: number; booked: number; walkIn: number; lost: number }[] = [];
  for (let t = a; t < b; t += 86_400_000) { const d = day(t + 43_200_000), rows = visits.filter((v) => day(v.opened) === d); days.push({ day: d, total: rows.length, booked: rows.filter((v) => v.entry === "randevu").length, walkIn: rows.filter((v) => v.entry !== "randevu").length, lost: rows.filter(lost).length }); }
  const group = <T, R>(rows: T[], key: (r: T) => string | null, make: (k: string, rs: T[]) => R): R[] => { const m = new Map<string, T[]>(); for (const r of rows) { const k = key(r); if (k) m.set(k, [...(m.get(k) ?? []), r]); } return [...m].map(([k, rs]) => make(k, rs)); };
  const done = orders.filter((o) => o.closed && o.status !== "iptal"), open = orders.filter((o) => !ORDER_FINAL.includes(o.status)), took = (rows: typeof orders) => stat(rows.map((o) => min(o.closed! - o.created)));
  const kinds = { lab: "Laboratuvar", goruntuleme: "Görüntüleme", konsultasyon: "Konsültasyon", islem: "İşlem" } as Record<string, string>;
  return {
    from, to, branch, unit, now, limited: visits.length >= 20_000 || orders.length >= 60_000,
    totals: { visits: visits.length, daily: days.length ? Math.round((visits.length / days.length) * 10) / 10 : null, closed: visits.filter((v) => v.status === "kapali").length, admitted: visits.filter((v) => v.outcome === "taburcu").length, cancelled: visits.filter((v) => lost(v) && v.outcome !== "gelmedi").length, noShow: visits.filter((v) => v.outcome === "gelmedi").length, wait: waits(visits), stay: stat(visits.filter((v) => v.closed && v.status === "kapali" && v.outcome === "ayaktan").map((v) => min(v.closed! - v.opened))), test: took(done.filter((o) => o.kind === "lab" || o.kind === "goruntuleme")), pending: open.filter((o) => o.kind === "lab" || o.kind === "goruntuleme").length, late: open.filter((o) => o.due && o.due < now).length },
    days, branches: group(visits, (v) => v.branch, (code, rs) => ({ code, name: unitLabelOf(code), visits: rs.length, lost: rs.filter(lost).length, wait: waits(rs) })).sort((x, y) => y.visits - x.visits),
    hours: Array.from({ length: 24 }, (_, h) => ({ hour: h, count: visits.filter((v) => new Date(v.opened + 3 * 3_600_000).getUTCHours() === h).length })),
    clinicians: group(visits, (v) => v.who, (who, rs) => ({ name: label(who)!, branch: unitLabelOf(rs[0].branch), visits: rs.length, wait: waits(rs) })).sort((x, y) => y.visits - x.visits).slice(0, 40),
    tests: group(orders, (o) => o.kind, (kind, rs) => { const d = rs.filter((o) => o.closed && o.status !== "iptal"), timed = d.filter((o) => o.due); return { kind, name: kinds[kind] ?? kind, requested: rs.length, done: d.length, pending: rs.filter((o) => !ORDER_FINAL.includes(o.status)).length, cancelled: rs.filter((o) => o.status === "iptal").length, time: took(d), onTime: timed.length ? Math.round((timed.filter((o) => o.closed! <= o.due!).length / timed.length) * 100) : null }; }),
    services: group(orders, (o) => o.code, (code, rs) => ({ code, name: rs[0].name, unit: unitLabelOf(rs[0].unit), requested: rs.length, pending: rs.filter((o) => !ORDER_FINAL.includes(o.status)).length, time: took(rs.filter((o) => o.closed && o.status !== "iptal")) })).sort((x, y) => y.requested - x.requested).slice(0, 25),
    unitLoad: group(orders, (o) => o.unit, (code, rs) => ({ code, name: unitLabelOf(code), requested: rs.length, pending: rs.filter((o) => !ORDER_FINAL.includes(o.status)).length, late: rs.filter((o) => !ORDER_FINAL.includes(o.status) && o.due && o.due < now).length, time: took(rs.filter((o) => o.closed && o.status !== "iptal")) })).sort((x, y) => y.requested - x.requested),
    filters: { branches: clinicalUnits().filter((u) => all || own(actor, u.code)), units: HOSPITAL_UNITS.filter((u) => ["klinik", "tani"].some((g) => inGroup(u.code, g)) && (all || own(actor, u.code))).map((u) => ({ code: u.code, name: u.name })) },
  };
}
export type ClinicalStats = Awaited<ReturnType<typeof clinicalStats>>;

const cell = (value: unknown) => { const raw = redactPII(String(value ?? "")).maskedText.replace(/\r?\n/g, " "), text = typeof value === "string" && /^\s*[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw; return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; };
/** Excel'in Türkçe sürümünde doğrudan açılan, noktalı virgülle ayrılmış dosya. Hasta kodu içermez; yalnız toplu sayılar. */
export function statsCsv(s: ClinicalStats) {
  const none = "veri yok", t = (x: { n: number; p50: number | null; p90: number | null }) => [x.n, x.p50 ?? none, x.p90 ?? none], rows: unknown[][] = [
    ["Klinorbis istatistik", `${s.from} / ${s.to}`], ["Branş süzgeci", s.branch ? unitLabelOf(s.branch) : "Tümü"], ["Birim süzgeci", s.unit ? unitLabelOf(s.unit) : "Tümü"], [],
    ["ÖZET"], ["Başvuru", s.totals.visits], ["Günlük ortalama", s.totals.daily === null ? none : String(s.totals.daily).replace(".", ",")], ["Tamamlanan", s.totals.closed], ["İptal", s.totals.cancelled], ["Gelmeyen", s.totals.noShow], ["Sonuç bekleyen istem", s.totals.pending], ["Hedefi aşan istem", s.totals.late], [],
    ["SÜRELER (dakika)", "Kayıt", "Ortanca", "90. yüzdelik"], ["Muayene bekleme", ...t(s.totals.wait)], ["Tetkik sonuç süresi", ...t(s.totals.test)], ["Ayaktan ziyaret süresi", ...t(s.totals.stay)], [],
    ["GÜN", "Başvuru", "Randevulu", "Randevusuz", "İptal ve gelmeyen"], ...s.days.map((d) => [d.day, d.total, d.booked, d.walkIn, d.lost]), [],
    ["BRANŞ", "Başvuru", "İptal ve gelmeyen", "Ölçülen", "Bekleme ortanca", "Bekleme 90. yüzdelik"], ...s.branches.map((x) => [x.name, x.visits, x.lost, ...t(x.wait)]), [],
    ["HEKİM", "Branş", "Hasta", "Ölçülen", "Bekleme ortanca", "Bekleme 90. yüzdelik"], ...s.clinicians.map((x) => [x.name, x.branch, x.visits, ...t(x.wait)]), [],
    ["BİRİM", "İstem", "Bekleyen", "Hedefi aşan", "Tamamlanan", "Süre ortanca", "Süre 90. yüzdelik"], ...s.unitLoad.map((x) => [x.name, x.requested, x.pending, x.late, ...t(x.time)]), [],
    ["HİZMET", "Birim", "İstem", "Bekleyen", "Tamamlanan", "Süre ortanca", "Süre 90. yüzdelik"], ...s.services.map((x) => [x.name, x.unit, x.requested, x.pending, ...t(x.time)]),
  ];
  return `\uFEFF${rows.map((r) => r.map(cell).join(";")).join("\r\n")}`;
}
