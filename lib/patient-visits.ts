// Hasta akışı: karşılama/kayıt → poliklinik → tetkik → yatış → taburcu → çıkış → yatak temizliği.
//
// Ayrı bir iş motoru yoktur: her adım var olan süreç zinciri (process_chains) kaydıdır; ziyaret yalnız bu adımları bir araya
// getirir. Yatak, yatış sayacı ve temizlik mevcut yatak hattını (hospital-coordination) kullanır.
//
// Sınırlar:
//  - Hasta yalnız kurgusal kodla (HST-SIM-001) temsil edilir; bu dosyadaki adımlarda klinik içerik tutulmaz (hekim kaydı ve
//    sonuçlar lib/clinical-file.ts içindedir ve yalnız tedavi eden ekibe açılır).
//  - Branşı hasta/randevu belirler, önceliği ve kararları hekim girer; sistem klinik sınıflama veya öncelik üretmez.
//  - Hedef süre ve sorumlu birim kurum ayarıdır (flow_settings). Ayar yoksa süre üretilmez.
//  - Her yazım ziyaretin okunan sürümünü ön koşul taşır; adım, bildirim, yatak olayı ve denetim kaydı tek işlemdedir.
import { institutionOf, MAIN_INSTITUTION } from "./institution";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import type { getDb } from "../db";
import { appointments, flowSettings, patientVisits, processChains, visitOrders } from "../db/schema";
import { commitAllWithAudit, isStateConflict, requireRow, type AuditEntry } from "./audit";
import { automationStopped } from "./automation-policy";
import { changeParts, getChainWithHops, openStepParts, type Change } from "./chain-tracker";
import { bedOf, coordAdminRecipients, coordScope, coordUnitRecipients, readyBedsOf, staffBedEventParts } from "./hospital-coordination";
import { HOSPITAL_UNITS } from "./hospital-units";
import { unitLabelOf } from "./guided-intake";
import { notificationStatements } from "./notifications";
import { maskEmail, redactForDisplay } from "./privacy";
import { cleanText, SecurityError, type RequestActor } from "./security";
import { groupOf, unitExists } from "./unit-directory";
import { COORD_SETTINGS } from "./coord-settings";
import { DELIVERY_STEPS, DISCHARGE_STEPS, isOrderKind, PROVISION_ERRORS, STEP_LABELS, TEST_KINDS, type StepKind } from "./visit-steps";

type Db = ReturnType<typeof getDb>;
export type Visit = typeof patientVisits.$inferSelect;
export type Chain = typeof processChains.$inferSelect;
export type Hop = Awaited<ReturnType<typeof getChainWithHops>>["hops"][number];
export type Statement = Parameters<typeof commitAllWithAudit>[1][number];

export const FLOW_TENANT = MAIN_INSTITUTION;
const OPEN = ["acik", "islemde", "onay_bekliyor"];
const DEFAULT_UNIT: Partial<Record<StepKind, string>> = {
  provizyon: "PRV", "tetkik-gotur": "ULS", "tetkik-getir": "ULS", "yatis-tasima": "ULS",
  "taburcu-evrak": "TBR", "taburcu-ilac": "ECZ", "taburcu-ulasim": "ULS", "taburcu-vezne": "VZN",
};
const INTAKE_UNITS = ["KBL", "RND", "DNS", "HIL", "CAG", "ACS"];
const OVERSIGHT = ["privacy_officer", "security_officer"];
export const fail = (status: number, message: string, code: string): never => { throw new SecurityError(status, message, code); };
export const ms = (v: Date | number) => (v instanceof Date ? v.getTime() : Number(v));
const kindOf = (code: string) => HOSPITAL_UNITS.find((u) => u.code === code)?.kind ?? "operational";
export const inGroup = (code: string, group: string) => unitExists(code) && groupOf({ code, kind: kindOf(code) }) === group;
export const clinicalUnits = () => HOSPITAL_UNITS.filter((u) => groupOf(u) === "klinik").map((u) => ({ code: u.code, name: u.name }));
export const testUnits = () => HOSPITAL_UNITS.filter((u) => groupOf(u) === "tani").map((u) => ({ code: u.code, name: u.name }));

const admin = (a: RequestActor) => a.role === "operations_manager";
const member = (a: RequestActor, unit: string) => admin(a) || a.unitCodes.includes(unit);
export const canIntake = (a: RequestActor) => admin(a) || a.unitCodes.some((u) => INTAKE_UNITS.includes(u));
export const careClinician = (a: RequestActor, v: Visit) => a.role === "clinician" && a.unitCodes.includes(v.careUnit);

/** Okuma: gözetim rolleri salt okur; diğerleri yalnız bu kurumda görevliyse. */
export async function visitReadScope(actor: RequestActor) { if (!OVERSIGHT.includes(actor.role)) await coordScope(actor, FLOW_TENANT); }
export async function flowWriteScope(db: Db, actor: RequestActor) {
  if (OVERSIGHT.includes(actor.role)) fail(403, "Gözetim rolleri operasyon kayıtlarını değiştiremez.", "OPERATION_ROLE_REQUIRED");
  await coordScope(actor, FLOW_TENANT);
  if (await automationStopped(db)) fail(409, "Acil durdurma etkin; yeni işlem yapılamaz.", "AUTOMATION_PAUSED");
}

/** Okunan durum araya giren işlemle değiştiyse yeniden okuyup dener; durum artık uygun değilse işlemin kendi hatası döner. */
export async function atomically<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await run(); }
    catch (error) {
      if (!isStateConflict(error)) throw error;
      if (attempt >= 7) fail(409, "Kayıt bu sırada başka bir işlemle değişti; yenileyip tekrar deneyin.", "FLOW_CONFLICT");
      await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 25 * (attempt + 1))));
    }
  }
}

export type Loaded = { visit: Visit; steps: { chain: Chain; hops: Hop[] }[] };
export async function loadVisit(db: Db, reference: string): Promise<Loaded> {
  const [visit] = await db.select().from(patientVisits).where(eq(patientVisits.reference, reference)).limit(1);
  if (!visit) return fail(404, "Ziyaret bulunamadı.", "VISIT_NOT_FOUND");
  return { visit, steps: await stepsOf(db, [reference]).then((m) => m.get(reference) ?? []) };
}
export async function stepsOf(db: Db, references: string[]) {
  const out = new Map<string, { chain: Chain; hops: Hop[] }[]>();
  if (!references.length) return out;
  const list = JSON.stringify(references);
  const chains = await db.select().from(processChains).where(sql`${processChains.visitReference} IN (SELECT value FROM json_each(${list}))`).orderBy(processChains.createdAt, processChains.reference);
  const { processChainHops } = await import("../db/schema");
  const hops = chains.length ? await db.select().from(processChainHops).where(sql`${processChainHops.chainReference} IN (SELECT reference FROM process_chains WHERE visit_reference IN (SELECT value FROM json_each(${list})))`).orderBy(processChainHops.chainReference, processChainHops.hopIndex) : [];
  const byChain = new Map<string, Hop[]>();
  for (const h of hops) byChain.set(h.chainReference, [...(byChain.get(h.chainReference) ?? []), h]);
  for (const chain of chains) out.set(chain.visitReference!, [...(out.get(chain.visitReference!) ?? []), { chain, hops: byChain.get(chain.reference) ?? [] }]);
  return out;
}
export const isOpen = (c: Chain) => OPEN.includes(c.status);
export const latest = (steps: Loaded["steps"], kind: string) => steps.filter((s) => s.chain.stepKind === kind).at(-1);

export async function settingsMap(db: Db) { return new Map((await db.select().from(flowSettings)).map((r) => [r.stepKind, r])); }
export type Settings = Awaited<ReturnType<typeof settingsMap>>;
const unitFor = (settings: Settings, kind: StepKind) => settings.get(kind)?.unitCode ?? DEFAULT_UNIT[kind]!;

const visitPath = (reference: string) => `/hasta-akisi?ziyaret=${reference}`;
export async function notice(db: Db, actor: RequestActor, units: string[], extra: (string | null)[], visit: Pick<Visit, "reference">, title: string, detail: string, key: string, now: Date, path = visitPath(visit.reference)): Promise<Statement[]> {
  const to: string[] = extra.filter((e): e is string => !!e);
  for (const unit of units) {
    const own = await coordUnitRecipients(FLOW_TENANT, unit);
    to.push(...(own.length ? own : await coordAdminRecipients(FLOW_TENANT)));
  }
  return notificationStatements(db, [...new Set(to)].filter((e) => e !== actor.email), { kind: "task", title, detail, path, key }, now);
}

/** Ziyaretin okunan sürümü hâlâ geçerliyse yazılır; her adım sürümü artırır, böylece aynı ziyarette iki işlem üst üste binmez. */
export function visitWrite(db: Db, visit: Visit, now: Date, set: Partial<Visit> = {}): Statement[] {
  return [
    ...requireRow(db, sql`SELECT 1 FROM patient_visits WHERE reference=${visit.reference} AND version=${visit.version} AND status='acik'`),
    db.update(patientVisits).set({ ...set, version: visit.version + 1, updatedAt: now }).where(eq(patientVisits.reference, visit.reference)),
  ];
}
export type Work = { statements: Statement[]; audits: AuditEntry[] };
export const work = (): Work => ({ statements: [], audits: [] });
async function open(db: Db, actor: RequestActor, w: Work, settings: Settings, visit: Visit, kind: StepKind, toUnit: string, now: Date, options: { from?: string; type?: string; priority?: string | null; location?: string | null; reason?: string } = {}) {
  const from = options.from ?? visit.careUnit;
  const title = `${STEP_LABELS[kind]} · ${visit.patientCode}`;
  const part = openStepParts(db, actor, { stepKind: kind, title, fromUnit: from, toUnit, caller: options.type ?? visit.patientCode, location: options.location ?? null, visitReference: visit.reference, priority: options.priority ?? null,
    targetMinutes: settings.get(kind)?.targetMinutes ?? null, reason: options.reason ?? options.location ?? "Birime iletildi." }, now);
  w.statements.push(...part.statements, ...await notice(db, actor, [toUnit], [], visit, `${options.priority === "Acil" ? "Acil · " : ""}Yeni iş: ${STEP_LABELS[kind]}`, `${visit.patientCode} · ${options.location ?? unitLabelOf(from)}`, `flow:${part.reference}:0`, now));
  w.audits.push(part.audit);
  return part.reference;
}
export function change(db: Db, actor: RequestActor, w: Work, step: { chain: Chain; hops: Hop[] }, now: Date, set: Change["set"], hop: { action: Change["hop"]["action"]; reason: string; receivedBy?: string | null; decision?: string | null }, auditAction: string, detail = "") {
  const part = changeParts(db, actor, { chain: step.chain, hops: step.hops, now, set, hop: { action: hop.action, toUnitCode: step.chain.currentUnitCode, givenBy: actor.email, receivedBy: hop.receivedBy ?? null, decision: hop.decision ?? null, reason: hop.reason }, audit: { action: auditAction, detail: `step:${step.chain.stepKind}; visit:${step.chain.visitReference}${detail ? `; ${detail}` : ""}` } });
  w.statements.push(...part.statements);
  w.audits.push(part.audit);
}
const closeStep = (db: Db, actor: RequestActor, w: Work, step: { chain: Chain; hops: Hop[] }, now: Date, reason: string, detail = "") =>
  change(db, actor, w, step, now, { status: "tamamlandi", closedAt: now }, { action: "tamamlandi", reason, receivedBy: step.chain.currentOwner }, "chain.complete", detail);

/** Birimin geri çevirdiği adım; kararın geri alınmasıyla iptal edilen adım bu gruba girmez. */
const refused = (s: { chain: Chain; hops: Hop[] }) => s.chain.status === "reddedildi" && s.hops.at(-1)?.decision === "rejected";
/** Taburcu kararı verildiyse ve bekleyen/reddedilmiş adım kalmadıysa çıkış adımı açılır. */
export async function openExitIfReady(db: Db, actor: RequestActor, w: Work, settings: Settings, visit: Visit, steps: Loaded["steps"], closing: string[], opening: number, now: Date) {
  if (!visit.dischargeDecidedAt || opening) return;
  // Numunesi laboratuvara ulaşan veya çekimi biten istem hastayı bekletmez; sonucu sonradan çıkabilir.
  const holds = (c: Chain) => isOpen(c) && !(["lab", "goruntuleme"].includes(c.stepKind!) && c.status === "islemde");
  if (steps.some((s) => holds(s.chain) && !closing.includes(s.chain.reference))) return;
  if (DISCHARGE_STEPS.some((k) => { const last = latest(steps, k); return !!last && refused(last) && !closing.includes(last.chain.reference); })) return;
  await open(db, actor, w, settings, visit, "cikis", visit.careUnit, now, { reason: "Taburcu adımları bitti; fiziksel çıkış doğrulanacak.", location: visit.bedId ?? unitLabelOf(visit.careUnit) });
}

export const localDay = (now: Date) => new Date(now.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
const makeRef = (now: Date) => `ZYR-${localDay(now).replaceAll("-", "")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 6).toUpperCase()}`;
async function nextQueueNo(db: Db, unit: string, day: string) {
  const [row] = await db.select({ n: sql<number>`COALESCE(MAX(queue_no),0)` }).from(patientVisits).where(and(eq(patientVisits.branchUnit, unit), eq(patientVisits.queueDay, day)));
  return Number(row?.n ?? 0) + 1;
}

export async function openVisit(db: Db, actor: RequestActor, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  if (!canIntake(actor)) fail(403, "Ziyareti hasta kabul, randevu, danışma veya acil personeli açar.", "INTAKE_UNIT_REQUIRED");
  const patientCode = String(input.patientCode ?? "").trim().toUpperCase();
  if (!/^HST-SIM-\d{3}$/.test(patientCode)) fail(422, "Yalnız kurgusal hasta kodu (HST-SIM-001) kabul edilir; ad veya kimlik bilgisi yazmayın.", "SYNTHETIC_REQUIRED");
  const entry = input.entry === "randevu" ? "randevu" : input.entry === "basvuru" ? "basvuru" : fail(422, "Başvuru şeklini seçin: randevulu veya randevusuz.", "ENTRY_REQUIRED");
  let branch = String(input.branch ?? "").trim().toUpperCase(), appointmentRef: string | null = null;
  if (entry === "randevu") {
    appointmentRef = String(input.appointmentRef ?? "").trim().toUpperCase();
    if (!/^[A-Z0-9-]{3,40}$/.test(appointmentRef)) fail(422, "Randevu numarasını girin.", "APPOINTMENT_REQUIRED");
    const [appt] = await db.select({ unit: appointments.unitCode, status: appointments.status, patient: appointments.patientAlias }).from(appointments).where(and(eq(appointments.reference, appointmentRef), ne(appointments.source, "Eğitim"))).limit(1);
    if (appt) {
      if (["cancelled", "completed", "no_show"].includes(appt.status)) fail(409, "Bu randevu iptal edilmiş veya tamamlanmış.", "APPOINTMENT_CLOSED");
      if (appt.patient.trim().toUpperCase() !== patientCode) fail(409, "Bu randevu başka bir hasta koduna ait.", "APPOINTMENT_PATIENT_MISMATCH");
      branch = appt.unit; // Kayıtlı randevuda branş randevudan gelir.
    }
  }
  if (!inGroup(branch, "klinik")) fail(422, "Hastanın seçtiği branşı seçin.", "BRANCH_REQUIRED");
  const provision = String(input.provision ?? "");
  if (!["alindi", "gerekmiyor", "hata"].includes(provision)) fail(422, "Provizyon durumunu seçin.", "PROVISION_REQUIRED");
  const reasonKey = String(input.provisionError ?? "");
  if (provision === "hata" && !Object.hasOwn(PROVISION_ERRORS, reasonKey)) fail(422, "Provizyon hatasının nedenini seçin.", "PROVISION_REASON_REQUIRED");
  const fromUnit = actor.unitCodes.find((u) => INTAKE_UNITS.includes(u)) ?? "KBL";
  return atomically(async () => {
    const [existing] = await db.select({ reference: patientVisits.reference }).from(patientVisits).where(and(eq(patientVisits.patientCode, patientCode), eq(patientVisits.status, "acik"))).limit(1);
    if (existing) fail(409, `Bu hasta kodunun açık bir ziyareti var (${existing.reference}).`, "VISIT_ALREADY_OPEN");
    if (appointmentRef) { const [used] = await db.select({ reference: patientVisits.reference }).from(patientVisits).where(sql`appointment_ref=${appointmentRef} AND status<>'iptal'`).limit(1); if (used) fail(409, `Bu randevuyla zaten ziyaret açılmış (${used.reference}).`, "APPOINTMENT_USED"); }
    const now = new Date(), day = localDay(now), settings = await settingsMap(db);
    const visit: Visit = { reference: makeRef(now), patientCode, entry, appointmentRef, branchUnit: branch, careUnit: branch, bedId: null, queueDay: day, queueNo: await nextQueueNo(db, branch, day), provision, status: "acik",
      dischargeDecidedAt: null, dischargeDecidedBy: null, outcome: null, openedBy: actor.email, openedAt: now, closedAt: null, updatedAt: now, version: 1, institution: institutionOf(actor), calledAt: null, calledRoom: null };
    const w = work();
    if (appointmentRef) w.statements.push(...requireRow(db, sql`SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM patient_visits WHERE appointment_ref=${appointmentRef} AND status<>'iptal')`));
    w.statements.push(db.insert(patientVisits).values(visit));
    w.audits.push({ actor: actor.email, action: "visit.open", resource: visit.reference, detail: `entry:${entry}; branch:${branch}; provision:${provision}` });
    await open(db, actor, w, settings, visit, "poliklinik", branch, now, { from: fromUnit, location: `Sıra ${visit.queueNo}`, reason: entry === "randevu" ? "Randevusuna göre yönlendirildi." : "Hastanın seçtiği branşa yönlendirildi." });
    if (provision === "hata") await open(db, actor, w, settings, visit, "provizyon", unitFor(settings, "provizyon"), now, { from: fromUnit, location: PROVISION_ERRORS[reasonKey as keyof typeof PROVISION_ERRORS], reason: `Provizyon hatası: ${PROVISION_ERRORS[reasonKey as keyof typeof PROVISION_ERRORS]}` });
    await commitAllWithAudit(db, w.statements, w.audits);
    return { reference: visit.reference, queueNo: visit.queueNo, branch: unitLabelOf(branch) };
  });
}

/** Poliklinik "yanlış yönlendirme" diyerek geri çevirdiyse kayıt birimi hastanın yeni seçimiyle yeniden yönlendirir. */
export async function rerouteVisit(db: Db, actor: RequestActor, reference: string, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const branch = String(input.branch ?? "").trim().toUpperCase();
  if (!inGroup(branch, "klinik")) fail(422, "Hastanın seçtiği branşı seçin.", "BRANCH_REQUIRED");
  return atomically(async () => {
    const { visit, steps } = await loadVisit(db, reference);
    if (!canIntake(actor)) fail(403, "Yönlendirmeyi kayıt birimi değiştirir.", "INTAKE_UNIT_REQUIRED");
    if (!canReroute(visit, steps)) fail(409, "Yalnız polikliniğin geri çevirdiği ziyaret yeniden yönlendirilir.", "REROUTE_STATE");
    const now = new Date(), day = localDay(now), w = work(), queueNo = await nextQueueNo(db, branch, day);
    const next = { ...visit, branchUnit: branch, careUnit: branch, queueDay: day, queueNo };
    w.statements.push(...visitWrite(db, visit, now, { branchUnit: branch, careUnit: branch, queueDay: day, queueNo }));
    await open(db, actor, w, await settingsMap(db), next, "poliklinik", branch, now, { from: "KBL", location: `Sıra ${queueNo}`, reason: "Hastanın yeni seçimine göre yeniden yönlendirildi." });
    await commitAllWithAudit(db, w.statements, w.audits);
    return { reference, queueNo };
  });
}
const canReroute = (visit: Visit, steps: Loaded["steps"]) => visit.status === "acik" && !visit.dischargeDecidedAt && latest(steps, "poliklinik")?.chain.status === "reddedildi";

async function loadStep(db: Db, actor: RequestActor, chainReference: string) {
  const [row] = await db.select({ visit: processChains.visitReference }).from(processChains).where(eq(processChains.reference, chainReference)).limit(1);
  if (!row?.visit) return fail(404, "Adım bulunamadı.", "STEP_NOT_FOUND");
  const loaded = await loadVisit(db, row.visit);
  const step = loaded.steps.find((s) => s.chain.reference === chainReference)!;
  if (isOrderKind(step.chain.stepKind)) fail(409, "Bu istem kendi iş listesinden (laboratuvar, görüntüleme, konsültasyon) yürütülür.", "ORDER_STEP");
  if (!member(actor, step.chain.currentUnitCode)) fail(403, "Bu adım başka birimin sorumluluğunda.", "UNIT_ACCESS_DENIED");
  if (loaded.visit.status !== "acik" || !isOpen(step.chain)) fail(409, "Bu adım zaten kapanmış.", "STEP_CLOSED");
  return { ...loaded, step, kind: step.chain.stepKind as StepKind };
}

export async function acceptStep(db: Db, actor: RequestActor, chainReference: string, input: Record<string, unknown> = {}) {
  await flowWriteScope(db, actor);
  return atomically(async () => {
    const { visit, steps, step, kind } = await loadStep(db, actor, chainReference);
    if (step.chain.currentOwner || step.chain.status !== "acik") fail(409, step.chain.currentOwner === actor.email ? "Bu adımı zaten üstlendiniz." : `Bu adımı ${maskEmail(step.chain.currentOwner ?? "")} üstlendi.`, "ALREADY_ACCEPTED");
    if (kind === "cikis") fail(409, "Çıkış adımı tek işlemle doğrulanır.", "EXIT_DIRECT");
    // Hazır yatak yokken yatış kabulü bilinçli bir karardır: uyarı görülmeden ve gerekçe yazılmadan kabul edilmez.
    let noBed = "";
    if (kind === "yatis" && !(await readyBedsOf(FLOW_TENANT, step.chain.currentUnitCode)).length) {
      if (input.noBedConfirmed !== true) fail(409, "Biriminizde şu an hazır yatak yok. Hastayı yine de kabul edecekseniz onaylayın ve gerekçe yazın.", "NO_READY_BED");
      noBed = redactForDisplay(cleanText(input.reason, "Gerekçe", 5, 300));
    }
    const now = new Date(), w = work();
    w.statements.push(...visitWrite(db, visit, now));
    change(db, actor, w, step, now, { currentOwner: actor.email, status: "islemde" }, { action: "kabul_edildi", reason: noBed ? `Hazır yatak yokken kabul edildi: ${noBed}` : kind === "poliklinik" ? "Hasta muayeneye alındı." : "Birim işi kabul etti.", receivedBy: actor.email }, "chain.accept");
    w.statements.push(...await notice(db, actor, [], [step.chain.intakeActor], visit, `${STEP_LABELS[kind]} kabul edildi`, `${visit.patientCode} · ${unitLabelOf(step.chain.currentUnitCode)}`, `flow:${chainReference}:${step.hops.length}`, now));
    if (kind === "yatis" && input.transport !== false) {
      const settings = await settingsMap(db);
      if (!steps.some((s) => s.chain.stepKind === "yatis-tasima" && isOpen(s.chain))) await open(db, actor, w, settings, visit, "yatis-tasima", unitFor(settings, "yatis-tasima"), now, { location: `${unitLabelOf(visit.careUnit)} → ${unitLabelOf(step.chain.currentUnitCode)}`, type: `yatis:${step.chain.currentUnitCode}` });
    }
    await commitAllWithAudit(db, w.statements, w.audits);
    return { reference: visit.reference };
  });
}

/** Sıradaki hastayı odaya çağırır; sıra ekranı ve bekleme takibi bu kaydı kullanır. */
export async function callPatient(db: Db, actor: RequestActor, chainReference: string, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const room = cleanText(input.room, "Oda", 1, 20);
  if (!/^[\p{L}\d .\-/]+$/u.test(room)) fail(422, "Oda adında yalnız harf ve rakam kullanın.", "INVALID_ROOM");
  return atomically(async () => {
    const { visit, step, kind } = await loadStep(db, actor, chainReference);
    if (kind !== "poliklinik" || step.chain.status !== "acik") fail(409, "Yalnız sırada bekleyen hasta çağrılır.", "CALL_STATE");
    const now = new Date(), w = work();
    w.statements.push(...visitWrite(db, visit, now, { calledAt: now, calledRoom: room }));
    w.audits.push({ actor: actor.email, action: "visit.call", resource: visit.reference, detail: `queue:${visit.queueNo}; room:${room}` });
    await commitAllWithAudit(db, w.statements, w.audits);
    return { reference: visit.reference, queueNo: visit.queueNo };
  });
}

export async function rejectStep(db: Db, actor: RequestActor, chainReference: string, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const reason = redactForDisplay(cleanText(input.reason, "Ret gerekçesi", 5, 300));
  return atomically(async () => {
    const { visit, steps, step, kind } = await loadStep(db, actor, chainReference);
    if (kind === "cikis") fail(409, "Çıkış adımı reddedilmez; karar değiştiyse hekim taburcu kararını geri alır.", "EXIT_DIRECT");
    if (step.chain.currentOwner && step.chain.currentOwner !== actor.email && !["operations_manager", "unit_manager"].includes(actor.role)) fail(403, "Üstlenilmiş işi yalnız üstlenen kişi veya birim sorumlusu geri çevirebilir.", "NOT_OWNER");
    const now = new Date(), w = work();
    w.statements.push(...visitWrite(db, visit, now));
    change(db, actor, w, step, now, { status: "reddedildi", closedAt: now, currentOwner: null }, { action: "reddedildi", reason, decision: "rejected" }, "chain.reject");
    if (!DISCHARGE_STEPS.includes(kind)) await openExitIfReady(db, actor, w, await settingsMap(db), visit, steps, [chainReference], 0, now);
    w.statements.push(...await notice(db, actor, [visit.careUnit], [step.chain.intakeActor], visit, `Geri çevrildi: ${STEP_LABELS[kind]}`, `${visit.patientCode} · ${unitLabelOf(step.chain.currentUnitCode)}: ${reason}`, `flow:${chainReference}:${step.hops.length}`, now));
    await commitAllWithAudit(db, w.statements, w.audits);
    return { reference: visit.reference };
  });
}

function deliveryEvidence(input: Record<string, unknown>) {
  const receiver = String(input.receiver ?? "").trim().toUpperCase();
  if (input.identifiersVerified !== true || input.receiverConfirmed !== true || !/^PRS-SIM-[A-Z0-9-]{1,30}$/.test(receiver)) fail(422, "İki kimlik unsurunun doğrulanması, teslim alanın onayı ve personel kodu (PRS-SIM-004) gerekli.", "DELIVERY_CONFIRMATION");
  return receiver;
}

export async function finishStep(db: Db, actor: RequestActor, chainReference: string, input: Record<string, unknown> = {}) {
  await flowWriteScope(db, actor);
  return atomically(async () => {
    const { visit, steps, step, kind } = await loadStep(db, actor, chainReference);
    if (kind === "poliklinik") fail(409, "Muayene, hekimin çıkış veya yatış kararıyla kapanır.", "DECISION_REQUIRED");
    if (kind !== "cikis" && (step.chain.status !== "islemde" || !step.chain.currentOwner)) fail(409, "Önce adımı kabul edin.", "NOT_ACCEPTED");
    if (kind !== "cikis" && step.chain.currentOwner !== actor.email) fail(403, `Bu adımı ${maskEmail(step.chain.currentOwner!)} üstlendi; yalnız o tamamlayabilir.`, "NOT_OWNER");
    const now = new Date(), w = work(), settings = await settingsMap(db);
    const set: Partial<Visit> = {};
    let opening = 0, reason = `${STEP_LABELS[kind]} tamamlandı.`, notifyUnits = [visit.careUnit], detail = "";
    const before: Statement[] = [];
    const [type, target] = step.chain.callerRef.split(":");

    if (DELIVERY_STEPS.includes(kind)) { const receiver = deliveryEvidence(input); reason = `Teslim edildi · teslim alan ${receiver}`; detail = `receiver:${receiver}`; }
    if (kind === "tetkik-gotur") { await open(db, actor, w, settings, visit, "tetkik", target, now, { type: step.chain.callerRef, priority: step.chain.priority, location: `${unitLabelOf(visit.careUnit)} → ${unitLabelOf(target)}`, reason: "Teslim alındı; birimde sırada." }); opening++; notifyUnits = []; }
    if (kind === "tetkik") {
      reason = type === "numune" ? "İşlem bitti; sonuç HBYS üzerinden izlenir." : "Çekim/işlem bitti; sonuç HBYS üzerinden izlenir.";
      const carried = steps.some((s) => s.chain.stepKind === "tetkik-gotur" && s.chain.callerRef === step.chain.callerRef && s.chain.status === "tamamlandi");
      if (type !== "numune" && carried) { await open(db, actor, w, settings, visit, "tetkik-getir", unitFor(settings, "tetkik-getir"), now, { from: target, type: step.chain.callerRef, priority: step.chain.priority, location: `${unitLabelOf(target)} → ${unitLabelOf(visit.careUnit)}` }); opening++; }
    }
    if (kind === "provizyon") {
      const result = input.result === "alindi" ? "alindi" : input.result === "reddedildi" ? "reddedildi" : fail(422, "Provizyon sonucunu seçin.", "RESULT_REQUIRED");
      set.provision = result;
      reason = result === "alindi" ? "Provizyon alındı." : "Provizyon reddedildi; hasta kabul bilgilendirildi.";
      notifyUnits = ["KBL"];
    }
    if (kind === "yatis") {
      const unit = step.chain.currentUnitCode;
      if (steps.some((s) => s.chain.stepKind === "yatis-tasima" && isOpen(s.chain))) fail(409, "Hasta henüz birime teslim edilmedi; taşıma adımı sürüyor.", "TRANSPORT_OPEN");
      const bed = (await readyBedsOf(FLOW_TENANT, unit)).find((b) => b.id === input.bedId);
      if (!bed) return fail(409, "Yatak hazır değil veya başka işlemde; listeden hazır bir yatak seçin.", "BED_UNAVAILABLE");
      before.push(...await staffBedEventParts(actor, FLOW_TENANT, bed, "occupancy.confirmed", now.getTime()));
      before.push(...await admissionClose(actor, visit, now));
      set.careUnit = unit; set.bedId = bed.id;
      reason = `Hasta ${bed.id} yatağına yerleşti.`; detail = `bed:${bed.id}`; notifyUnits = [visit.careUnit];
    }
    if (kind === "cikis") {
      reason = "Hastanın fiziksel çıkışı doğrulandı.";
      set.status = "kapali"; set.closedAt = now; set.outcome = visit.bedId ? "taburcu" : "ayaktan"; notifyUnits = [];
      const bed = visit.bedId ? await bedOf(FLOW_TENANT, visit.bedId) : null;
      // Yatak panosundan "Hasta ayrıldı" işaretlendiyse temizlik zaten açıktır; ikinci olay üretilmez.
      if (bed && (bed.physical === "occupied" || bed.hbys === "occupied")) { before.push(...await staffBedEventParts(actor, FLOW_TENANT, bed, "departure.confirmed", now.getTime())); detail = `bed:${bed.id}`; }
      w.audits.push({ actor: actor.email, action: "visit.close", resource: visit.reference, detail: `outcome:${set.outcome}` });
    }
    const guard = visitWrite(db, visit, now, set);
    closeStep(db, actor, w, step, now, reason, detail);
    if (kind !== "cikis") await openExitIfReady(db, actor, w, settings, { ...visit, ...set }, steps, [chainReference], opening, now);
    w.statements.push(...await notice(db, actor, notifyUnits, kind === "cikis" ? [] : [step.chain.intakeActor], visit, `Tamamlandı: ${STEP_LABELS[kind]}`, `${visit.patientCode} · ${reason}`, `flow:${chainReference}:${step.hops.length}`, now));
    await commitAllWithAudit(db, [...guard, ...before, ...w.statements], w.audits);
    return { reference: visit.reference };
  });
}

/** Tetkik istemi HBYS'de yapılır; burada yalnız götürme, birim sırası ve geri getirme izlenir. Önceliği istemi yapan hekim girer. */
export async function requestTest(db: Db, actor: RequestActor, reference: string, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const kind = String(input.kind ?? ""), unit = String(input.unit ?? "").toUpperCase();
  if (!Object.hasOwn(TEST_KINDS, kind)) fail(422, "Tetkik türünü seçin.", "TEST_KIND_REQUIRED");
  if (!inGroup(unit, "tani")) fail(422, "Tetkik birimini seçin.", "TEST_UNIT_REQUIRED");
  const priority = input.priority === "Acil" ? "Acil" : input.priority === "Normal" ? "Normal" : fail(422, "Önceliği istemi yapan hekim seçer.", "PRIORITY_REQUIRED");
  return atomically(async () => {
    const { visit, steps } = await loadVisit(db, reference);
    if (!careClinician(actor, visit)) fail(403, "Tetkik takibini hastanın bulunduğu birimin hekimi başlatır.", "CARE_CLINICIAN_REQUIRED");
    if (visit.status !== "acik") fail(409, "Ziyaret kapanmış.", "VISIT_CLOSED");
    if (latest(steps, "poliklinik")?.chain.status === "acik") fail(409, "Önce hasta muayeneye alınmalı.", "NOT_ACCEPTED");
    if (visit.dischargeDecidedAt) fail(409, "Taburcu kararı verilmiş; önce karar geri alınmalı.", "DISCHARGE_DECIDED");
    const type = `${kind}:${unit}`;
    if (steps.some((s) => isOpen(s.chain) && s.chain.callerRef === type)) fail(409, "Bu birimde aynı türde açık tetkik zaten izleniyor.", "TEST_ALREADY_OPEN");
    const now = new Date(), w = work(), settings = await settingsMap(db), location = `${unitLabelOf(visit.careUnit)} → ${unitLabelOf(unit)}`;
    w.statements.push(...visitWrite(db, visit, now));
    if (input.transport === false) await open(db, actor, w, settings, visit, "tetkik", unit, now, { type, priority, location });
    else await open(db, actor, w, settings, visit, "tetkik-gotur", unitFor(settings, "tetkik-gotur"), now, { type, priority, location: `${kind === "numune" ? "Numune" : "Hasta"} · ${location}` });
    await commitAllWithAudit(db, w.statements, w.audits);
    return { reference };
  });
}

export const raw = (statement: string, ...args: unknown[]) => (globalThis as typeof globalThis & { __KLINORBIS_DB?: D1Database }).__KLINORBIS_DB!.prepare(statement).bind(...args);
const coordLog = (actor: RequestActor, action: string, resource: string, now: Date) => raw("INSERT INTO simops_log(tenant,actor,action,resource,at) VALUES(?,?,?,?,?)", FLOW_TENANT, actor.email, action, resource, now.getTime());
async function openAdmission(patient: string) { return raw("SELECT id,version FROM simops_admissions WHERE tenant=? AND patient=? AND placed_at IS NULL LIMIT 1", FLOW_TENANT, patient).first<{ id: string; version: number }>(); }
async function admissionClose(actor: RequestActor, visit: Visit, now: Date): Promise<Statement[]> {
  const row = await openAdmission(visit.patientCode);
  return row ? [raw("UPDATE simops_admissions SET placed_at=?,version=version+1 WHERE tenant=? AND id=? AND placed_at IS NULL", now.getTime(), FLOW_TENANT, row.id), coordLog(actor, "admission.placed", row.id, now)] : [];
}
function decisionTime(value: unknown, visit: Visit, now: Date) {
  if (value === undefined || value === null || value === "") return now;
  const at = Number(value);
  if (!Number.isSafeInteger(at) || at > now.getTime() + 60_000 || at < ms(visit.openedAt)) fail(422, "Karar saati ziyaretin açılışından sonra olmalı; ileri saat girilemez.", "INVALID_TIME");
  return new Date(Math.min(at, now.getTime()));
}
function requireDecision(actor: RequestActor, { visit, steps }: Loaded) {
  if (!careClinician(actor, visit)) fail(403, "Kararı hastanın bulunduğu birimin hekimi kaydeder.", "CARE_CLINICIAN_REQUIRED");
  if (visit.status !== "acik") fail(409, "Ziyaret kapanmış.", "VISIT_CLOSED");
  if (visit.dischargeDecidedAt) fail(409, "Taburcu kararı zaten kayıtlı.", "ALREADY_DECIDED");
  if (latest(steps, "poliklinik")?.chain.status === "acik") fail(409, "Önce hasta muayeneye alınmalı.", "NOT_ACCEPTED");
  if (steps.some((s) => s.chain.stepKind === "yatis" && isOpen(s.chain))) fail(409, "Açık bir yatış isteği var; önce sonuçlanmalı veya geri alınmalı.", "ADMISSION_OPEN");
}

/** Hekimin yatış kararının ZAMANI ve hedef birim. İçerik (tanı, gerekçe) kaydedilmez. Yatış sayacı aynı işlemde başlar. */
export async function decideAdmission(db: Db, actor: RequestActor, reference: string, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const unit = String(input.unit ?? "").toUpperCase();
  if (!inGroup(unit, "klinik")) fail(422, "Yatış yapılacak birimi seçin.", "UNIT_REQUIRED");
  return atomically(async () => {
    const loaded = await loadVisit(db, reference), { visit, steps } = loaded;
    requireDecision(actor, loaded);
    if (visit.bedId) fail(409, "Hasta zaten yatakta; birimler arası geçiş yatak panosundaki transferle yapılır.", "ALREADY_PLACED");
    const now = new Date(), at = decisionTime(input.decidedAt, visit, now), w = work(), settings = await settingsMap(db);
    w.statements.push(...visitWrite(db, visit, now));
    const poli = latest(steps, "poliklinik");
    if (poli && isOpen(poli.chain)) closeStep(db, actor, w, poli, now, "Hekim yatış kararı verdi.");
    const open0 = await openAdmission(visit.patientCode);
    w.statements.push(...(open0
      ? [raw("UPDATE simops_admissions SET target_unit=?,version=version+1 WHERE tenant=? AND id=? AND placed_at IS NULL", unit, FLOW_TENANT, open0.id), coordLog(actor, "admission.retargeted", open0.id, now)]
      : (() => { const id = `SIM-YTS-${crypto.randomUUID().slice(0, 8).toUpperCase()}`; return [raw("INSERT INTO simops_admissions(tenant,id,patient,target_unit,arrived_at,decided_at,recorded_by) VALUES(?,?,?,?,?,?,?)", FLOW_TENANT, id, visit.patientCode, unit, ms(visit.openedAt), at.getTime(), actor.email), coordLog(actor, "admission.decided", id, now)]; })()));
    await open(db, actor, w, settings, visit, "yatis", unit, now, { location: `${unitLabelOf(visit.careUnit)} → ${unitLabelOf(unit)}`, reason: `Yatış kararı ${at.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Istanbul" })}` });
    await commitAllWithAudit(db, w.statements, w.audits);
    return { reference };
  });
}
export async function cancelAdmission(db: Db, actor: RequestActor, reference: string, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const reason = redactForDisplay(cleanText(input.reason, "Gerekçe", 5, 300));
  return atomically(async () => {
    const { visit, steps } = await loadVisit(db, reference);
    if (!careClinician(actor, visit)) fail(403, "Yatış kararını hastanın bulunduğu birimin hekimi geri alır.", "CARE_CLINICIAN_REQUIRED");
    const last = latest(steps, "yatis"), row = await openAdmission(visit.patientCode);
    if (visit.status !== "acik" || visit.bedId || !last || (!isOpen(last.chain) && !row)) fail(409, "Geri alınacak yatış kararı yok.", "ADMISSION_STATE");
    const now = new Date(), w = work();
    w.statements.push(...visitWrite(db, visit, now));
    for (const s of steps.filter((x) => isOpen(x.chain) && ["yatis", "yatis-tasima"].includes(x.chain.stepKind!))) change(db, actor, w, s, now, { status: "reddedildi", closedAt: now, currentOwner: null }, { action: "reddedildi", reason, decision: "cancelled" }, "chain.reject");
    // Yerleşmemiş sayaç kapanır; karar ve geri alma simops_log ile denetim izinde kalır.
    if (row) w.statements.push(raw("DELETE FROM simops_admissions WHERE tenant=? AND id=? AND placed_at IS NULL", FLOW_TENANT, row.id), coordLog(actor, "admission.cancelled", row.id, now));
    w.statements.push(...await notice(db, actor, [last!.chain.currentUnitCode], [], visit, "Yatış kararı geri alındı", `${visit.patientCode} · ${reason}`, `flow:${last!.chain.reference}:iptal`, now));
    w.audits.push({ actor: actor.email, action: "visit.admission_cancel", resource: visit.reference, detail: reason });
    await commitAllWithAudit(db, w.statements, w.audits);
    return { reference };
  });
}

/** Hekimin taburcu/çıkış kararının zamanı ve gereken adımlar. Bütün adımlar bitince çıkış adımı kendiliğinden açılır. */
export async function decideDischarge(db: Db, actor: RequestActor, reference: string, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const wanted = Array.isArray(input.steps) ? [...new Set(input.steps.map(String))] : [];
  if (wanted.some((k) => !(DISCHARGE_STEPS as string[]).includes(k))) fail(422, "Taburcu adımı geçersiz.", "INVALID_STEP");
  return atomically(async () => {
    const loaded = await loadVisit(db, reference), { visit, steps } = loaded;
    requireDecision(actor, loaded);
    if (await openAdmission(visit.patientCode) && !visit.bedId) fail(409, "Sonuçlanmamış yatış kararı var; önce geri alın.", "ADMISSION_OPEN");
    const now = new Date(), at = decisionTime(input.decidedAt, visit, now), w = work(), settings = await settingsMap(db);
    const decided: Visit = { ...visit, dischargeDecidedAt: at, dischargeDecidedBy: actor.email };
    w.statements.push(...visitWrite(db, visit, now, { dischargeDecidedAt: at, dischargeDecidedBy: actor.email }));
    w.audits.push({ actor: actor.email, action: "visit.discharge_decision", resource: visit.reference, detail: `at:${at.toISOString()}; steps:${wanted.join(",") || "yok"}` });
    const poli = latest(steps, "poliklinik"), closing: string[] = [];
    if (poli && isOpen(poli.chain)) { closeStep(db, actor, w, poli, now, "Hekim çıkış kararı verdi."); closing.push(poli.chain.reference); }
    for (const k of wanted as StepKind[]) await open(db, actor, w, settings, decided, k, unitFor(settings, k), now, { location: visit.bedId ?? unitLabelOf(visit.careUnit), reason: "Hekimin taburcu kararıyla açıldı." });
    await openExitIfReady(db, actor, w, settings, decided, steps, closing, wanted.length, now);
    await commitAllWithAudit(db, w.statements, w.audits);
    return { reference };
  });
}
export async function undoDischarge(db: Db, actor: RequestActor, reference: string, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const reason = redactForDisplay(cleanText(input.reason, "Gerekçe", 5, 300));
  return atomically(async () => {
    const { visit, steps } = await loadVisit(db, reference);
    if (!careClinician(actor, visit)) fail(403, "Taburcu kararını hastanın bulunduğu birimin hekimi geri alır.", "CARE_CLINICIAN_REQUIRED");
    if (visit.status !== "acik" || !visit.dischargeDecidedAt) fail(409, "Geri alınacak taburcu kararı yok.", "DISCHARGE_STATE");
    const now = new Date(), w = work();
    w.statements.push(...visitWrite(db, visit, now, { dischargeDecidedAt: null, dischargeDecidedBy: null }));
    const affected = steps.filter((s) => isOpen(s.chain) && ([...DISCHARGE_STEPS, "cikis"] as string[]).includes(s.chain.stepKind!));
    for (const s of affected) change(db, actor, w, s, now, { status: "reddedildi", closedAt: now, currentOwner: null }, { action: "reddedildi", reason, decision: "cancelled" }, "chain.reject");
    w.statements.push(...await notice(db, actor, [...new Set(affected.map((s) => s.chain.currentUnitCode))], [], visit, "Taburcu kararı geri alındı", `${visit.patientCode} · ${reason}`, `flow:${visit.reference}:geri:${visit.version}`, now));
    w.audits.push({ actor: actor.email, action: "visit.discharge_undo", resource: visit.reference, detail: reason });
    await commitAllWithAudit(db, w.statements, w.audits);
    return { reference };
  });
}

/** Geri çevrilen taşıma, provizyon veya taburcu adımını hastanın bulunduğu birim yeniden ister. */
export async function retryStep(db: Db, actor: RequestActor, chainReference: string) {
  await flowWriteScope(db, actor);
  return atomically(async () => {
    const [row] = await db.select().from(processChains).where(eq(processChains.reference, chainReference)).limit(1);
    if (!row?.visitReference) return fail(404, "Adım bulunamadı.", "STEP_NOT_FOUND");
    const { visit, steps } = await loadVisit(db, row.visitReference), step = steps.find((s) => s.chain.reference === chainReference)!;
    if (!canRetry(actor, visit, steps, step)) fail(member(actor, visit.careUnit) || canIntake(actor) ? 409 : 403, "Bu adım yeniden istenemez.", "RETRY_STATE");
    const now = new Date(), w = work(), settings = await settingsMap(db), kind = step.chain.stepKind as StepKind;
    w.statements.push(...visitWrite(db, visit, now));
    await open(db, actor, w, settings, visit, kind, kind === "tetkik" ? step.chain.currentUnitCode : unitFor(settings, kind), now, { type: step.chain.callerRef, priority: step.chain.priority, location: step.chain.location, reason: "Yeniden istendi." });
    await commitAllWithAudit(db, w.statements, w.audits);
    return { reference: visit.reference };
  });
}
function canRetry(actor: RequestActor, visit: Visit, steps: Loaded["steps"], step: { chain: Chain; hops: Hop[] }) {
  const chain = step.chain;
  if (visit.status !== "acik" || !refused(step) || !["provizyon", "tetkik-gotur", "tetkik", "tetkik-getir", "yatis-tasima", ...DISCHARGE_STEPS].includes(chain.stepKind!)) return false;
  if (!(member(actor, visit.careUnit) || (chain.stepKind === "provizyon" && canIntake(actor)))) return false;
  if ((DISCHARGE_STEPS as string[]).includes(chain.stepKind!) && !visit.dischargeDecidedAt) return false;
  if (chain.stepKind === "yatis-tasima" && !steps.some((s) => s.chain.stepKind === "yatis" && s.chain.status === "islemde")) return false;
  return latest(steps.filter((s) => s.chain.callerRef === chain.callerRef), chain.stepKind!)?.chain.reference === chain.reference;
}

/** Hasta gelmedi / ayrıldı: açık adımlar gerekçeyle kapanır. Yatakta olan hasta için taburcu akışı kullanılır. */
export async function cancelVisit(db: Db, actor: RequestActor, reference: string, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const reason = redactForDisplay(cleanText(input.reason, "Gerekçe", 5, 300));
  return atomically(async () => {
    const { visit, steps } = await loadVisit(db, reference);
    if (!canCancel(actor, visit)) fail(visit.status === "acik" && !visit.bedId && !visit.dischargeDecidedAt ? 403 : 409, "Bu ziyaret iptal edilemez; yatakta olan veya taburcu kararı verilen hasta için çıkış akışı kullanılır.", "CANCEL_STATE");
    if (await openAdmission(visit.patientCode)) fail(409, "Sonuçlanmamış yatış kararı var; önce hekim geri almalı.", "ADMISSION_OPEN");
    // Para veya yapılmış hizmet askıda kalmasın: önce vezne tahsilatı iade eder ve kalemi iptal eder.
    const [cash] = await db.all<{ paid: number; done: number }>(sql`SELECT (SELECT COUNT(*) FROM visit_payments WHERE visit_reference=${reference} AND status='gecerli') paid,(SELECT COUNT(*) FROM visit_charges WHERE visit_reference=${reference} AND status='gecerli') done`);
    if (Number(cash.paid)) fail(409, "Bu ziyarette geçerli tahsilat var. Önce vezne tahsilatı iptal edip parayı iade etmeli.", "PAYMENT_EXISTS");
    if (Number(cash.done)) fail(409, "Bu ziyarette yapılmış hizmet var. Hasta ayrıldıysa çıkış kararı verilir; kalem yanlışsa önce vezne iptal eder.", "SERVICE_EXISTS");
    const now = new Date(), w = work();
    w.statements.push(...requireRow(db, sql`SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM visit_payments WHERE visit_reference=${reference} AND status='gecerli') AND NOT EXISTS (SELECT 1 FROM visit_charges WHERE visit_reference=${reference} AND status='gecerli')`));
    w.statements.push(...visitWrite(db, visit, now, { status: "iptal", closedAt: now, outcome: input.noShow === true ? "gelmedi" : "ayrildi" }));
    w.statements.push(db.update(visitOrders).set({ status: "iptal", reason, closedAt: now, updatedAt: now, version: sql`version+1` }).where(sql`visit_reference=${reference} AND status NOT IN ('onaylandi','cevaplandi','yapildi','iptal')`));
    for (const s of steps.filter((x) => isOpen(x.chain))) {
      change(db, actor, w, s, now, { status: "reddedildi", closedAt: now, currentOwner: null }, { action: "reddedildi", reason: isOrderKind(s.chain.stepKind) ? "Ziyaret iptal edildi." : reason, decision: "cancelled" }, "chain.reject");
      if (s.chain.currentOwner) w.statements.push(...await notice(db, actor, [], [s.chain.currentOwner], visit, "Ziyaret iptal edildi", `${visit.patientCode} · ${reason}`, `flow:${s.chain.reference}:iptal`, now));
    }
    w.audits.push({ actor: actor.email, action: "visit.cancel", resource: visit.reference, detail: reason });
    await commitAllWithAudit(db, w.statements, w.audits);
    return { reference };
  });
}
const canCancel = (actor: RequestActor, visit: Visit) => visit.status === "acik" && !visit.bedId && !visit.dischargeDecidedAt && (canIntake(actor) || member(actor, visit.careUnit));

export async function saveFlowSetting(db: Db, actor: RequestActor, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  if (!admin(actor)) fail(403, "Kurum ayarını operasyon yöneticisi değiştirir.", "MANAGER_REQUIRED");
  const kind = String(input.stepKind ?? "");
  if (!Object.hasOwn(STEP_LABELS, kind) && kind !== "stok-miat" && !COORD_SETTINGS.some((c) => c.key === kind)) fail(422, "Ayar bulunamadı.", "INVALID_STEP");
  const minutes = input.targetMinutes === null || input.targetMinutes === "" || input.targetMinutes === undefined ? null : Number(input.targetMinutes);
  if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 100_000)) fail(422, "Hedef 1 ile 100000 arasında tam sayı olmalı.", "INVALID_MINUTES");
  const unit = input.unitCode ? String(input.unitCode).toUpperCase() : null;
  if (unit && (!Object.hasOwn(DEFAULT_UNIT, kind) || !unitExists(unit))) fail(422, "Bu adımın birimi değiştirilemez veya birim geçersiz.", "INVALID_UNIT");
  const now = new Date(), value = { unitCode: unit, targetMinutes: minutes, updatedBy: actor.email, updatedAt: now };
  await commitAllWithAudit(db, [db.insert(flowSettings).values({ stepKind: kind, ...value }).onConflictDoUpdate({ target: flowSettings.stepKind, set: value })],
    [{ actor: actor.email, action: "flow.setting", resource: `flow:${kind}`, detail: `unit:${unit ?? "varsayılan"}; target:${minutes ?? "yok"}` }]);
  return { stepKind: kind };
}

// ---- Görünüm -----------------------------------------------------------------------------------------------------
export function visibleVisits(actor: RequestActor) {
  if (actor.canSeeAllUnits || actor.unitCodes.includes("KBL")) return sql`patient_visits.institution=${institutionOf(actor)}`;
  const units = sql`(SELECT value FROM json_each(${JSON.stringify(actor.unitCodes)}))`;
  return sql`patient_visits.institution=${institutionOf(actor)} AND (patient_visits.opened_by=${actor.email} OR patient_visits.care_unit IN ${units} OR patient_visits.branch_unit IN ${units}
    OR ('VZN' IN ${units} AND EXISTS (SELECT 1 FROM visit_charges vc WHERE vc.visit_reference=patient_visits.reference))
    OR EXISTS (SELECT 1 FROM process_chains c JOIN process_chain_hops h ON h.chain_reference=c.reference WHERE c.visit_reference=patient_visits.reference AND (h.to_unit_code IN ${units} OR h.from_unit_code IN ${units})))`;
}
export const fullView = (actor: RequestActor, v: Visit) => actor.canSeeAllUnits || actor.unitCodes.includes("KBL") || v.openedBy === actor.email || actor.unitCodes.includes(v.careUnit) || actor.unitCodes.includes(v.branchUnit);
const touches = (actor: RequestActor, s: { chain: Chain; hops: Hop[] }) => actor.unitCodes.includes(s.chain.currentUnitCode) || s.hops.some((h) => actor.unitCodes.includes(h.toUnitCode ?? ""));

function stepView(actor: RequestActor, visit: Visit, steps: Loaded["steps"], s: { chain: Chain; hops: Hop[] }, now: number) {
  const c = s.chain, kind = c.stepKind as StepKind, mine = c.currentOwner === actor.email, writer = !OVERSIGHT.includes(actor.role) && !isOrderKind(kind) && member(actor, c.currentUnitCode) && visit.status === "acik";
  const due = c.slaDueAt ? ms(c.slaDueAt) : null, end = c.closedAt ? ms(c.closedAt) : now, start = ms(c.createdAt);
  const accepted = s.hops.find((h) => h.action === "kabul_edildi");
  return {
    reference: c.reference, visit: visit.reference, patientCode: visit.patientCode, kind, label: STEP_LABELS[kind] ?? kind, testKind: c.callerRef.split(":")[0], unitCode: c.currentUnitCode, unitName: unitLabelOf(c.currentUnitCode), location: c.location, priority: c.priority, status: c.status,
    owner: c.currentOwner ? maskEmail(c.currentOwner) : null, mine, createdAt: start, closedAt: c.closedAt ? ms(c.closedAt) : null,
    waitMinutes: Math.max(0, Math.floor(((accepted ? ms(accepted.createdAt) : end) - start) / 60_000)), totalMinutes: Math.max(0, Math.floor((end - start) / 60_000)),
    dueAt: due, late: !!due && end > due,
    canAccept: writer && c.status === "acik" && kind !== "cikis", canReject: writer && isOpen(c) && kind !== "cikis" && (!c.currentOwner || mine || ["operations_manager", "unit_manager"].includes(actor.role)),
    canFinish: writer && (kind === "cikis" ? isOpen(c) : c.status === "islemde" && mine && kind !== "poliklinik"), canRetry: !OVERSIGHT.includes(actor.role) && canRetry(actor, visit, steps, s),
  };
}
export type StepView = ReturnType<typeof stepView>;

const HOP_TEXT: Record<string, string> = { ilerledi: "İşlem kaydı", yonlendirildi: "Birime iletildi", kabul_edildi: "Kabul edildi", tamamlandi: "Tamamlandı", reddedildi: "Geri çevrildi / iptal", aktarildi: "Aktarıldı" };
export const PROVISION_TEXT: Record<string, string> = { bekliyor: "Bekliyor", alindi: "Alındı", gerekmiyor: "Gerekmiyor", hata: "Sorunlu · provizyon biriminde", reddedildi: "Reddedildi" };

async function timeline(visit: Visit, steps: Loaded["steps"]) {
  const rows: { at: number; label: string; action: string; unit: string | null; who: string | null; detail: string | null; tone: "normal" | "ok" | "warn" }[] = [
    { at: ms(visit.openedAt), label: "Kayıt", action: visit.entry === "randevu" ? `Randevulu başvuru (${visit.appointmentRef})` : "Randevusuz başvuru", unit: null, who: maskEmail(visit.openedBy), detail: `Sıra ${visit.queueNo} · ${unitLabelOf(visit.branchUnit)}`, tone: "normal" },
  ];
  if (visit.dischargeDecidedAt) rows.push({ at: ms(visit.dischargeDecidedAt), label: "Taburcu kararı", action: "Hekim kararı kaydedildi", unit: unitLabelOf(visit.careUnit), who: visit.dischargeDecidedBy ? maskEmail(visit.dischargeDecidedBy) : null, detail: null, tone: "normal" });
  for (const s of steps) for (const h of s.hops) rows.push({ at: ms(h.createdAt), label: STEP_LABELS[s.chain.stepKind as StepKind] ?? s.chain.title, action: HOP_TEXT[h.action] ?? h.action, unit: h.toUnitCode ? unitLabelOf(h.toUnitCode) : null, who: h.givenBy ? maskEmail(h.givenBy) : null, detail: h.reason, tone: h.action === "tamamlandi" ? "ok" : h.action === "reddedildi" ? "warn" : "normal" });
  // Yatak panosundan yapılan birimler arası nakiller aynı ziyarete aittir.
  if (visit.bedId || visit.closedAt) for (const j of (await raw("SELECT id,bed,target,updated_at FROM simops_jobs WHERE tenant=? AND kind='transport' AND status='done' AND patient=? AND created_at>=? AND created_at<=? ORDER BY created_at", FLOW_TENANT, visit.patientCode, ms(visit.openedAt), visit.closedAt ? ms(visit.closedAt) : Date.now()).all<{ id: string; bed: string; target: string; updated_at: number }>()).results)
    rows.push({ at: j.updated_at, label: "Birimler arası nakil", action: "Teslim edildi", unit: unitLabelOf("ULS"), who: null, detail: `${j.bed} → ${j.target} · ${j.id}`, tone: "ok" });
  // Çıkıştan sonra yatağın temizlik ve kontrol adımları aynı çizelgede görünür.
  let cleaning: { id: string; status: string } | null = null;
  if (visit.bedId && visit.closedAt) {
    // Temizlik işi, bu yatağın çıkıştan önceki son ayrılış olayının açtığı iştir (zamana göre tahmin edilmez).
    cleaning = await raw("SELECT j.id,j.status FROM simops_jobs j WHERE j.tenant=? AND j.id=(SELECT m.task FROM simops_messages m WHERE m.tenant=j.tenant AND m.bed=? AND m.kind='departure.confirmed' AND m.status='processed' AND m.received_at<=? ORDER BY m.received_at DESC LIMIT 1)", FLOW_TENANT, visit.bedId, ms(visit.closedAt)).first<{ id: string; status: string }>();
    if (cleaning) {
      const text: Record<string, string> = { "job.accept": "Kabul edildi", "job.assign": "Personele atandı", "job.start": "Temizlik başladı", "job.complete": "Temizlik bitti, kontrol bekliyor", "job.rework": "Tekrar temizlik istendi", "job.inspect": "Kontrol edildi, yatak hazır" };
      rows.push({ at: ms(visit.closedAt), label: "Yatak temizliği", action: "Temizlik işi açıldı", unit: unitLabelOf("CTM"), who: null, detail: `${visit.bedId} · ${cleaning.id}`, tone: "normal" });
      for (const l of (await raw("SELECT action,actor,at FROM simops_log WHERE tenant=? AND (resource=? OR resource LIKE ?) ORDER BY at,id", FLOW_TENANT, cleaning.id, `${cleaning.id}:%`).all<{ action: string; actor: string; at: number }>()).results)
        if (text[l.action]) rows.push({ at: l.at, label: "Yatak temizliği", action: text[l.action], unit: unitLabelOf("CTM"), who: maskEmail(l.actor), detail: null, tone: l.action === "job.inspect" ? "ok" : "normal" });
    }
  }
  return { rows: rows.sort((a, b) => a.at - b.at), cleaning };
}

function visitSummary(actor: RequestActor, visit: Visit, steps: Loaded["steps"], now: number) {
  const full = fullView(actor, visit), shown = full ? steps : steps.filter((s) => touches(actor, s)), openSteps = shown.filter((s) => isOpen(s.chain));
  return {
    reference: visit.reference, patientCode: visit.patientCode, entry: visit.entry, branch: unitLabelOf(visit.branchUnit), careUnit: unitLabelOf(visit.careUnit), careUnitCode: visit.careUnit, bedId: full ? visit.bedId : null, queueNo: visit.queueNo,
    provision: full || actor.unitCodes.includes("PRV") ? visit.provision : null, status: visit.status, outcome: visit.outcome, openedAt: ms(visit.openedAt), closedAt: visit.closedAt ? ms(visit.closedAt) : null, partial: !full,
    minutes: Math.max(0, Math.floor(((visit.closedAt ? ms(visit.closedAt) : now) - ms(visit.openedAt)) / 60_000)), dischargeDecidedAt: full && visit.dischargeDecidedAt ? ms(visit.dischargeDecidedAt) : null,
    now: openSteps.map((s) => `${STEP_LABELS[s.chain.stepKind as StepKind]}${s.chain.currentOwner ? " · sürüyor" : " · bekliyor"}`), late: openSteps.some((s) => s.chain.slaDueAt && ms(s.chain.slaDueAt) < now),
  };
}

export async function visitBoard(db: Db, actor: RequestActor, options: { reference?: string | null; closed?: boolean } = {}) {
  await visitReadScope(actor);
  const now = Date.now(), units = JSON.stringify(actor.unitCodes);
  const visits = await db.select().from(patientVisits).where(and(visibleVisits(actor), options.closed ? sql`patient_visits.status<>'acik'` : eq(patientVisits.status, "acik"))).orderBy(options.closed ? desc(patientVisits.closedAt) : patientVisits.openedAt).limit(100);
  const byVisit = await stepsOf(db, visits.map((v) => v.reference));
  // Birimin bekleyen adımları ziyaret listesindeki 100 kayıt sınırından bağımsız okunur.
  const queueRefs = admin(actor) || !actor.unitCodes.length ? [] : (await db.select({ v: processChains.visitReference }).from(processChains)
    .where(sql`process_chains.visit_reference IS NOT NULL AND process_chains.status IN ('acik','islemde') AND process_chains.current_unit_code IN (SELECT value FROM json_each(${units}))`).orderBy(processChains.createdAt).limit(200)).map((r) => r.v!);
  const refs = [...new Set(queueRefs)], extra = refs.filter((r) => !byVisit.has(r));
  const more = extra.length ? await db.select().from(patientVisits).where(sql`reference IN (SELECT value FROM json_each(${JSON.stringify(extra)}))`) : [];
  const moreSteps = await stepsOf(db, more.map((v) => v.reference));
  const all = [...visits.map((v) => ({ v, s: byVisit.get(v.reference) ?? [] })), ...more.map((v) => ({ v, s: moreSteps.get(v.reference) ?? [] }))];
  const steps = all.flatMap(({ v, s }) => v.status !== "acik" ? [] : s.filter((x) => isOpen(x.chain) && !isOrderKind(x.chain.stepKind) && member(actor, x.chain.currentUnitCode)).map((x) => ({ ...stepView(actor, v, s, x, now), queueNo: x.chain.stepKind === "poliklinik" ? v.queueNo : null })))
    // Sıra: hekimin girdiği "Acil" işaretli tetkikler önce, sonra kayıt/iletilme zamanı. Sistem öncelik üretmez.
    .sort((a, b) => Number(b.priority === "Acil") - Number(a.priority === "Acil") || a.createdAt - b.createdAt);

  let detail = null;
  if (options.reference) {
    const [visit] = await db.select().from(patientVisits).where(and(eq(patientVisits.reference, options.reference), visibleVisits(actor))).limit(1);
    if (!visit) return fail(404, "Ziyaret bulunamadı veya biriminizle ilgisi yok.", "VISIT_NOT_FOUND");
    const mine = (await stepsOf(db, [visit.reference])).get(visit.reference) ?? [], full = fullView(actor, visit), shown = full ? mine : mine.filter((s) => touches(actor, s));
    const line = await timeline(full ? visit : { ...visit, dischargeDecidedAt: null, bedId: null }, shown);
    const open = visit.status === "acik", decide = open && careClinician(actor, visit) && !visit.dischargeDecidedAt && latest(mine, "poliklinik")?.chain.status !== "acik" && latest(mine, "poliklinik")?.chain.status !== "reddedildi";
    const admissionOpen = mine.some((s) => s.chain.stepKind === "yatis" && isOpen(s.chain)), pendingCounter = open && !visit.bedId ? !!(await openAdmission(visit.patientCode)) : false;
    const placing = mine.find((s) => s.chain.stepKind === "yatis" && s.chain.status === "islemde" && s.chain.currentOwner === actor.email);
    detail = {
      ...visitSummary(actor, visit, mine, now), steps: shown.map((s) => stepView(actor, visit, mine, s, now)), timeline: line.rows, cleaning: line.cleaning,
      actions: { test: decide, admit: decide && !visit.bedId && !admissionOpen, cancelAdmission: open && careClinician(actor, visit) && !visit.bedId && (admissionOpen || pendingCounter), discharge: decide && !admissionOpen && !(pendingCounter && !visit.bedId), undoDischarge: open && careClinician(actor, visit) && !!visit.dischargeDecidedAt, reroute: canIntake(actor) && canReroute(visit, mine), cancel: !OVERSIGHT.includes(actor.role) && canCancel(actor, visit) },
      readyBeds: placing ? (await readyBedsOf(FLOW_TENANT, placing.chain.currentUnitCode)).map((b) => ({ id: b.id, room: b.room, floor: b.floor })) : [],
    };
  }
  const settings = await settingsMap(db);
  return {
    actor: { role: actor.role, unitCodes: actor.unitCodes, canOpen: canIntake(actor) && !OVERSIGHT.includes(actor.role), canSettings: admin(actor) }, serverNow: now,
    visits: visits.map((v) => visitSummary(actor, v, byVisit.get(v.reference) ?? [], now)), steps, detail, branches: clinicalUnits(), testUnits: testUnits(),
    settings: admin(actor) ? [...Object.keys(STEP_LABELS).map((k) => ({ stepKind: k, label: STEP_LABELS[k as StepKind], unitCode: settings.get(k)?.unitCode ?? null, defaultUnit: DEFAULT_UNIT[k as StepKind] ?? null, targetMinutes: settings.get(k)?.targetMinutes ?? null })),
      { stepKind: "stok-miat", label: "Depo · miat uyarısı (kaç gün önce)", unitCode: null, defaultUnit: null, targetMinutes: settings.get("stok-miat")?.targetMinutes ?? null },
      ...COORD_SETTINGS.map((c) => ({ stepKind: c.key, label: c.label, unitCode: null, defaultUnit: null, targetMinutes: settings.get(c.key)?.targetMinutes ?? null, defaultMinutes: c.defaultMinutes }))] : [],
    units: admin(actor) ? HOSPITAL_UNITS.map((u) => ({ code: u.code, name: u.name })) : [],
  };
}
