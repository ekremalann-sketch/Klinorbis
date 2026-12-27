// SKS Periyodik Kontroller, Tıbbi Atık (48 sa / soğuk depoda 168 sa), Kalite Doküman Onayları (görevler ayrılığı)
// ve Olay / Şikâyet / HAP Tatbikatı / Malzeme Talebi modülü.
//
// Görünürlük: her birim kendi kayıtlarını; Kalite (KLT) hastane genelini; Enfeksiyon Kontrol (EKK) kontrolleri, atığı ve
// olayları; Hasta Güvenliği (HGV) olayları; Atık ve Çevre (CEV) ile atık sorumluları bütün atık kayıtlarını görür.
// Karar yazımları, okunan durumu ön koşul olarak taşır: iki çelişen karar aynı anda geçemez (409).
import { institutionOf, MAIN_INSTITUTION, ownRecord } from "./institution";
import { and, desc, sql, eq, type SQL } from "drizzle-orm";
import type { getDb } from "../db";
import {
  medicalWasteLogs,
  qualityDocuments,
  qualityIncidents,
  sksPeriodicChecks,
} from "../db/schema";
import { commitWithAudit, isStateConflict, requireRow } from "./audit";
import { unitLabelOf } from "./guided-intake";
import { notificationStatements, roleRecipients, unitRecipients } from "./notifications";
import { maskEmail, redactForDisplay, redactPII, redactTitle } from "./privacy";
import {
  canAccessUnit,
  cleanText,
  requireUnitAccess,
  SecurityError,
  type RequestActor,
  type SystemRole,
} from "./security";
import { unitExists } from "./unit-directory";

type Db = ReturnType<typeof getDb>;
type Statement = Parameters<typeof commitWithAudit>[1][number];

export const SKS_CHECK_CATEGORIES = [
  { code: "medikal_gaz", label: "Medikal Gaz Basınç Kontrolü", unitCode: "TKH", period: "Günlük", unit: "bar" },
  { code: "su_klor", label: "Su Klor Ölçümü", unitCode: "TKH", period: "Günlük", unit: "ppm" },
  { code: "bina_turu", label: "3 Aylık Bina Turu", unitCode: "KLT", period: "3 Aylık", unit: "" },
  { code: "jenerator_ups", label: "Jeneratör / UPS Yük Kontrolü", unitCode: "TKH", period: "Aylık", unit: "" },
] as const;
export const SKS_PERIODS = ["Günlük", "Haftalık", "Aylık", "3 Aylık", "6 Aylık", "Yıllık"] as const;

export const INCIDENT_KINDS = [
  { code: "olay", label: "Güvenlik / Olay Bildirimi" },
  { code: "sikayet", label: "Hasta / Çalışan Şikâyeti" },
  { code: "hap_tatbikat", label: "HAP Tatbikat Kaydı" },
  { code: "malzeme_talebi", label: "Malzeme / Sarf Talebi" },
] as const;
/** Sistemin başka bir kayıttan kendiliğinden açtığı türler (formda seçilmez). */
export const LINKED_INCIDENT_KINDS: Record<string, string> = { uygunsuzluk: "Ölçüm Uygunsuzluğu", kod_degerlendirme: "Renkli Kod Değerlendirmesi" };

const APPROVER_ROLES = new Set<SystemRole>(["operations_manager", "unit_manager", "clinician"]);
const MANAGER_ROLES = new Set<SystemRole>(["operations_manager", "unit_manager"]);
const PAGE = 100;

function makeRef(prefix: string) {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  return `${prefix}-${ymd}-${crypto.randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase()}`;
}

export type WasteTimerInfo = {
  elapsedHours: number;
  remainingHours: number;
  maxHours: number;
  alertLevel: "normal" | "uyari" | "asim";
  label: string;
};

/** Tıbbi Atık Kontrolü Yönetmeliği: geçici depolama 48 saat; uygun koşulda 168 saat (determineWasteMaxHours). */
export function calculateWasteTimer(storedAtMs: number, maxHours: number, nowMs = Date.now()): WasteTimerInfo {
  const safeMax = maxHours === 168 ? 168 : 48;
  const elapsedHours = Math.max(0, Number(((nowMs - storedAtMs) / 3_600_000).toFixed(1)));
  const remainingHours = Number((safeMax - elapsedHours).toFixed(1));
  let alertLevel: WasteTimerInfo["alertLevel"] = "normal";
  if (elapsedHours >= safeMax) alertLevel = "asim";
  else if (elapsedHours >= safeMax * 0.8) alertLevel = "uyari";
  const label =
    alertLevel === "asim"
      ? `Süre aşıldı (+${Math.abs(remainingHours).toFixed(1)} sa)`
      : `Kalan: ${remainingHours.toFixed(1)} / ${safeMax} sa`;
  return { elapsedHours, remainingHours, maxHours: safeMax, alertLevel, label };
}

/** Uzatılmış süre (168 sa) yalnız geçici atık deposunda, ≤4 °C sıcaklıkta ve depo kapasitesi uygunken geçerlidir.
 *  Konteynerde, sıcaklık yükseldiğinde ya da kapasite doluyken süre 48 saattir. */
export function determineWasteMaxHours(storageTempC: number, storage?: { place?: string | null; capacityOk?: boolean | null }): 48 | 168 {
  return storage?.place === "depo" && storage.capacityOk === true && storageTempC <= 4 ? 168 : 48;
}

const NUM = "([-+]?\\d+(?:\\.\\d+)?)";
const foldTr = (v: string) => v.toLocaleLowerCase("tr-TR").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ı/g, "i");
/** Hedef metnindeki sınırlar: "4.0-5.0", "4 ile 5 arası", "4 ± 0.5", "en az 4", "≥ 4", "max 0.5", "0,5 ve altı". Sınır yoksa null. */
export function targetLimits(targetValue: string): { min: number | null; max: number | null; minOpen?: boolean; maxOpen?: boolean } | null {
  const t = foldTr(targetValue).replace(/(\d),(\d)/g, "$1.$2").replace(/[–—]/g, "-");
  let m = t.match(new RegExp(`${NUM}\\s*\\p{L}*\\s*(?:±|\\+\\s*/\\s*-)\\s*${NUM}`, "u"));
  if (m) { const d = Math.abs(Number(m[2])); return { min: Number((Number(m[1]) - d).toFixed(6)), max: Number((Number(m[1]) + d).toFixed(6)) }; }
  m = t.match(new RegExp(`${NUM}\\s*[\\p{L}%°/]*\\s*(?:\\.\\.+|-|ile|ila|to)\\s*(\\d+(?:\\.\\d+)?)`, "u"));
  if (m) { const a = Number(m[1]), b = Number(m[2]); return { min: Math.min(a, b), max: Math.max(a, b) }; }
  const pick = (patterns: string[]) => { for (const p of patterns) { const hit = t.match(new RegExp(p, "u")); if (hit) return Number(hit[1]); } return null; };
  const minOpen = pick([`(?:>|uzerinde|fazla)(?!=)\\s*${NUM}`]) !== null && !/>=|≥/.test(t);
  const maxOpen = /<(?!=)/.test(t);
  const min = pick([`(?:en az|min(?:imum)?|asgari|>=|≥|>)\\.?\\s*:?\\s*${NUM}`, `${NUM}\\s*[\\p{L}%°/]*\\s*(?:ve\\s+)?(?:uzeri|ustu|uzerinde)`]);
  const max = pick([`(?:en fazla|en cok|max(?:imum)?|maks(?:imum)?|azami|<=|≤|<)\\.?\\s*:?\\s*${NUM}`, `${NUM}\\s*[\\p{L}%°/]*\\s*(?:ve\\s+)?(?:alti|altinda)`]);
  return min === null && max === null ? null : { min, max, minOpen, maxOpen };
}
const KNOWN_UNITS = ["mbar", "bar", "kpa", "psi", "mmhg", "ppm", "mg/l", "°c", "kva", "kw", "%"];
const measureUnit = (v: string) => { const t = v.toLocaleLowerCase("tr-TR"); return KNOWN_UNITS.find((u) => new RegExp(`(?<![\\p{L}])${u.replace("/", "\\/")}(?![\\p{L}])`, "u").test(t)) ?? null; };
/** Ölçülen sayı: tek sayı varsa o; birden çok varsa birimin yanındaki ya da son iki noktadan sonraki sayı. Belirsizse null. */
export function measuredNumber(measuredValue: string): number | null {
  const t = measuredValue.replace(/(\d),(\d)/g, "$1.$2");
  const all = [...t.matchAll(/(?<![\d.])[-+]?\d+(?:\.\d+)?/g)].map((x) => Number(x[0]));
  if (all.length === 1) return all[0];
  if (!all.length) return null;
  const unit = measureUnit(t);
  if (unit) { const near = [...t.toLocaleLowerCase("tr-TR").matchAll(new RegExp(`([-+]?\\d+(?:\\.\\d+)?)\\s*${unit.replace("/", "\\/")}`, "gu"))]; if (near.length === 1) return Number(near[0][1]); }
  const tail = t.slice(Math.max(t.lastIndexOf(":"), t.lastIndexOf("=")) + 1);
  const last = [...tail.matchAll(/[-+]?\d+(?:\.\d+)?/g)].map((x) => Number(x[0]));
  return tail !== t && last.length === 1 ? last[0] : null;
}
/** Hedefte sayısal sınır varsa ölçümü karşılaştırır; sınır yoksa ya da ölçüm sayısı belirsizse null. */
export function evaluateMeasuredAgainstTarget(targetValue: string, measuredValue: string): "uygun" | "uygunsuz" | null {
  const limits = targetLimits(targetValue), value = measuredNumber(measuredValue);
  if (!limits || value === null) return null;
  const low = limits.min === null || (limits.minOpen ? value > limits.min : value >= limits.min);
  const high = limits.max === null || (limits.maxOpen ? value < limits.max : value <= limits.max);
  return low && high ? "uygun" : "uygunsuz";
}

/** Periyoda göre sonraki kontrol tarihi. */
export function computeCheckDueAt(period: string, nowMs = Date.now()): Date {
  const days: Record<string, number> = { gunluk: 1, haftalik: 7, aylik: 30, "3 aylik": 90, "6 aylik": 182, yillik: 365 };
  return new Date(nowMs + (days[foldTr(period).trim()] ?? 7) * 24 * 3_600_000);
}

const inUnits = (actor: RequestActor, units: string[]) => units.some((u) => actor.unitCodes.includes(u));
const isWasteOfficer = (actor: RequestActor) => actor.unitCodes.includes("CEV") || (actor.unitRoles ?? []).some((r) => foldTr(r).includes("atik"));
type Kind = "checks" | "waste" | "documents" | "incidents";
/** Hastane genelini görme hakkı (okuma). */
export function seesWholeHospital(actor: RequestActor, kind: Kind) {
  if (actor.canSeeAllUnits || inUnits(actor, ["KLT"])) return true;
  if (kind === "waste") return isWasteOfficer(actor) || inUnits(actor, ["EKK"]);
  if (kind === "checks") return inUnits(actor, ["EKK"]);
  if (kind === "incidents") return inUnits(actor, ["EKK", "HGV"]);
  return false;
}
/** Karar hakkı: birimin kendisi; doğrulama ve doküman onayında Kalite, atık tesliminde atık sorumlusu da. */
const canDecide = (actor: RequestActor, kind: Kind, unitCode: string) =>
  canAccessUnit(actor, unitCode) || (kind === "waste" ? isWasteOfficer(actor) : inUnits(actor, ["KLT"]));
function requireDecider(actor: RequestActor, kind: Kind, unitCode: string) {
  if (!canDecide(actor, kind, unitCode)) throw new SecurityError(403, "Bu birimin kayıtlarına erişim yetkiniz yok.", "UNIT_ACCESS_DENIED");
}
const at = (v: Date | number | null) => (v === null || v === undefined ? null : v instanceof Date ? v.getTime() : Number(v));

function scope(actor: RequestActor, kind: Kind, columns: string[], ownerColumn?: string): SQL {
  const own = ownRecord(sql`institution`, actor);
  if (seesWholeHospital(actor, kind)) return own;
  const units = sql`(SELECT value FROM json_each(${JSON.stringify(actor.unitCodes)}))`;
  const parts = columns.map((c) => sql`${sql.identifier(c)} IN ${units}`);
  if (ownerColumn) parts.push(sql`${sql.identifier(ownerColumn)}=${actor.email}`);
  return sql`(${own} AND (${sql.join(parts, sql` OR `)}))`;
}

/** Liste, yetki süzgeci veritabanında uygulanarak sayfa sayfa okunur; yanıtta tam e-posta bulunmaz. */
export async function getSksSnapshot(db: Db, actor: RequestActor, nowMs = Date.now(), page = 1) {
  const offset = (Math.max(1, page) - 1) * PAGE;
  const w = {
    checks: scope(actor, "checks", ["unit_code"], "checked_by"),
    waste: scope(actor, "waste", ["unit_code"], "recorded_by"),
    documents: scope(actor, "documents", ["unit_code"], "author_email"),
    incidents: scope(actor, "incidents", ["unit_code", "owner_unit"], "reporter_email"),
  };
  const count = async (table: string, where: SQL) => Number((await db.get<{ n: number }>(sql`SELECT count(*) AS n FROM ${sql.identifier(table)} WHERE ${where}`))?.n ?? 0);
  const [checksRaw, wasteRaw, docsRaw, incidentsRaw, nChecks, nWaste, nDocs, nInc] = await Promise.all([
    db.select().from(sksPeriodicChecks).where(w.checks).orderBy(desc(sksPeriodicChecks.createdAt), desc(sksPeriodicChecks.id)).limit(PAGE).offset(offset),
    // Depodaki atık önce gelir: süresi işleyen kayıt, teslim edilmişlerin arasında kaybolmaz.
    db.select().from(medicalWasteLogs).where(w.waste).orderBy(sql`status='teslim_edildi'`, desc(medicalWasteLogs.createdAt), desc(medicalWasteLogs.id)).limit(PAGE).offset(offset),
    db.select().from(qualityDocuments).where(w.documents).orderBy(desc(qualityDocuments.updatedAt), desc(qualityDocuments.id)).limit(PAGE).offset(offset),
    db.select().from(qualityIncidents).where(w.incidents).orderBy(sql`status='kapandi'`, desc(qualityIncidents.createdAt), desc(qualityIncidents.id)).limit(PAGE).offset(offset),
    count("sks_periodic_checks", w.checks), count("medical_waste_logs", w.waste), count("quality_documents", w.documents), count("quality_incidents", w.incidents),
  ]);
  const manager = MANAGER_ROLES.has(actor.role), writer = manager || actor.role === "clinician" || actor.role === "call_agent";

  const checks = checksRaw.map((c) => ({
    reference: c.reference, category: c.category, title: c.title, unitCode: c.unitCode, unitName: unitLabelOf(c.unitCode), period: c.period,
    targetValue: c.targetValue, measuredValue: c.measuredValue, status: c.status, decisionReason: c.decisionReason,
    checkedByLabel: maskEmail(c.checkedBy), verifiedByLabel: c.verifiedBy ? maskEmail(c.verifiedBy) : null,
    dueAt: at(c.dueAt), verifiedAt: at(c.verifiedAt), createdAt: at(c.createdAt)!,
    canVerify: !c.verifiedBy && c.checkedBy !== actor.email && APPROVER_ROLES.has(actor.role) && canDecide(actor, "checks", c.unitCode),
    mine: c.checkedBy === actor.email,
  }));
  const waste = wasteRaw.map((r) => {
    const storedAt = at(r.storedAt)!, handedOverAt = at(r.handedOverAt);
    return {
      reference: r.reference, unitCode: r.unitCode, unitName: unitLabelOf(r.unitCode), bagTag: r.bagTag, weightKg: r.weightKg, storageTempC: r.storageTempC,
      storagePlace: r.storagePlace, capacityOk: r.capacityOk, tempCheckedAt: at(r.tempCheckedAt), maxHours: r.maxHours, carrierManifest: r.carrierManifest, status: r.status,
      recordedByLabel: maskEmail(r.recordedBy), handedOverByLabel: r.handedOverBy ? maskEmail(r.handedOverBy) : null, storedAt, handedOverAt, createdAt: at(r.createdAt)!,
      timer: calculateWasteTimer(storedAt, r.maxHours, handedOverAt ?? nowMs),
      canUpdate: r.status !== "teslim_edildi" && writer && canDecide(actor, "waste", r.unitCode),
    };
  });
  const documents = docsRaw.map((d) => ({
    docCode: d.docCode, title: d.title, unitCode: d.unitCode, unitName: unitLabelOf(d.unitCode), version: d.version, status: d.status, decisionReason: d.decisionReason,
    authorLabel: maskEmail(d.authorEmail), approvedByLabel: d.approvedBy ? maskEmail(d.approvedBy) : null, createdAt: at(d.createdAt)!, updatedAt: at(d.updatedAt)!,
    canSubmit: (d.status === "taslak" || d.status === "reddedildi") && writer && canAccessUnit(actor, d.unitCode),
    canApprove: d.status === "onay_bekliyor" && manager && d.authorEmail !== actor.email && canDecide(actor, "documents", d.unitCode),
  }));
  const incidents = incidentsRaw.map((i) => {
    const open = i.status !== "kapandi", owns = manager && canAccessUnit(actor, i.ownerUnit), self = i.reporterEmail === actor.email;
    const actions: string[] = [];
    if (open && owns) {
      if (i.status === "dof_acildi") actions.push("dof-done");
      else if (i.status === "dogrulama_bekliyor") { if (i.actionBy !== actor.email) actions.push("verify", "dof"); }
      else { actions.push("dof"); if (!self) actions.push("close", "reject"); }
      if (i.status !== "dogrulama_bekliyor") actions.push("transfer");
    }
    return {
      reference: i.reference, kind: i.kind, kindLabel: INCIDENT_KINDS.find((k) => k.code === i.kind)?.label ?? LINKED_INCIDENT_KINDS[i.kind] ?? "Kayıt",
      unitCode: i.unitCode, unitName: unitLabelOf(i.unitCode), ownerUnit: i.ownerUnit, ownerUnitName: unitLabelOf(i.ownerUnit), summary: i.summary, status: i.status,
      decisionReason: i.decisionReason, sourceRef: i.sourceRef, rootCause: i.rootCause, correctiveAction: i.correctiveAction, actionDueAt: at(i.actionDueAt),
      reporterLabel: i.reporterEmail === "klinorbis-otomasyon" ? "Kendiliğinden açıldı" : maskEmail(i.reporterEmail), createdAt: at(i.createdAt)!, updatedAt: at(i.updatedAt)!, allowedActions: actions,
    };
  });
  return { checks, waste, documents, incidents, totals: { checks: nChecks, waste: nWaste, documents: nDocs, incidents: nInc }, page: Math.max(1, page), pageSize: PAGE };
}

/** Okunan durum hâlâ geçerliyse kayıt, bildirim ve denetim birlikte yazılır; araya başka karar girdiyse 409. */
async function commitDecision(db: Db, condition: SQL, statements: Statement[], audit: Parameters<typeof commitWithAudit>[2], message: string, code: string) {
  try { await commitWithAudit(db, [...requireRow(db, condition), ...statements], audit); }
  catch (error) { if (isStateConflict(error)) throw new SecurityError(409, message, code); throw error; }
}
async function notify(db: Db, actor: RequestActor, unitCode: string, title: string, detail: string, key: string, now: Date) {
  let to = await unitRecipients(db, unitCode, ["unit_manager"], institutionOf(actor));
  if (!to.length) to = await roleRecipients(db, "operations_manager", institutionOf(actor));
  return notificationStatements(db, to.filter((e) => e !== actor.email), { kind: "task", title, detail, path: "/sks-kalite", key }, now);
}
const unitInput = (value: unknown, label = "Birim kodu") => {
  const code = cleanText(value, label, 2, 10).toUpperCase();
  if (!unitExists(code)) throw new SecurityError(400, "Geçersiz birim kodu.", "INVALID_UNIT");
  return code;
};

/** Başka bir kaydın uygunsuzluğundan kendiliğinden açılan kalite kaydı (aynı atomik yazıma eklenir). */
export function linkedIncidentStatement(db: Db, input: { kind: keyof typeof LINKED_INCIDENT_KINDS & string; unitCode: string; ownerUnit: string; summary: string; sourceRef: string; reporter: string; institution?: string }, now: Date) {
  const reference = makeRef("KLT");
  return { reference, statement: db.insert(qualityIncidents).values({ institution: input.institution ?? MAIN_INSTITUTION, reference, kind: input.kind, unitCode: input.unitCode, summary: input.summary.slice(0, 400), status: "acik", reporterEmail: input.reporter, ownerUnit: input.ownerUnit, sourceRef: input.sourceRef, createdAt: now, updatedAt: now }) };
}

export async function createSksCheck(db: Db, actor: RequestActor, input: Record<string, unknown>) {
  const category = cleanText(input.category, "Kontrol kategorisi", 3, 40);
  const cat = SKS_CHECK_CATEGORIES.find((c) => c.code === category);
  if (!cat) throw new SecurityError(400, "Geçersiz SKS kontrol kategorisi.", "INVALID_CATEGORY");
  const unitCode = unitInput(input.unitCode);
  requireUnitAccess(actor, unitCode);
  const title = redactTitle(cleanText(input.title, "Kontrol başlığı", 3, 180));
  const period = SKS_PERIODS.find((p) => foldTr(p) === foldTr(cleanText(input.period, "Periyot", 2, 40)));
  if (!period) throw new SecurityError(400, `Periyot listeden seçilmelidir: ${SKS_PERIODS.join(", ")}.`, "INVALID_PERIOD");
  const targetValue = redactTitle(cleanText(input.targetValue, "Hedef değer", 1, 80));
  const measuredValue = redactTitle(cleanText(input.measuredValue, "Ölçülen değer", 1, 80));
  const requested = input.status === "uygun" || input.status === "uygunsuz" ? input.status : null;
  if (!requested) throw new SecurityError(400, "Durum uygun veya uygunsuz olmalıdır.", "INVALID_STATUS");
  const limits = targetLimits(targetValue);
  if (limits) {
    const tu = measureUnit(targetValue), mu = measureUnit(measuredValue);
    if (tu && mu && tu !== mu) throw new SecurityError(422, `Hedef ${tu}, ölçüm ${mu} birimiyle yazılmış. Aynı birimi kullanın.`, "UNIT_MISMATCH");
    if (measuredNumber(measuredValue) === null) throw new SecurityError(422, "Hedefte sayısal sınır var; ölçülen değeri tek bir sayı olarak yazın (ör. 4,6 bar).", "MEASURE_NOT_NUMERIC");
  }
  const evaluated = evaluateMeasuredAgainstTarget(targetValue, measuredValue);
  const status = evaluated === "uygunsuz" ? "uygunsuz" : requested;
  const reference = makeRef("SKS"), now = new Date(), dueAt = computeCheckDueAt(period, now.getTime());
  const linked = status === "uygunsuz"
    ? linkedIncidentStatement(db, { institution: institutionOf(actor), kind: "uygunsuzluk", unitCode, ownerUnit: unitCode, sourceRef: reference, reporter: "klinorbis-otomasyon", summary: `${cat.label}: ${title}. Hedef ${targetValue}, ölçülen ${measuredValue}.` }, now) : null;
  await commitWithAudit(db, [
    db.insert(sksPeriodicChecks).values({ institution: institutionOf(actor), reference, category, title, unitCode, period, targetValue, measuredValue, status, checkedBy: actor.email, dueAt, createdAt: now }),
    ...(linked ? [linked.statement, ...await notify(db, actor, unitCode, "Hedef dışı ölçüm: kalite kaydı açıldı", `${title} · ${measuredValue}`, `sks:${reference}`, now)] : []),
  ], [
    { actor: actor.email, action: "sks.check.create", resource: reference, detail: `cat:${category}; unit:${unitCode}; status:${status}` },
    ...(linked ? [{ actor: "klinorbis-otomasyon", action: "sks.incident.create", resource: linked.reference, detail: `kind:uygunsuzluk; source:${reference}` }] : []),
  ]);
  return { reference, status, dueAt: dueAt.getTime(), autoNonconforming: evaluated === "uygunsuz" && requested === "uygun", incidentReference: linked?.reference ?? null };
}

export async function verifySksCheck(db: Db, actor: RequestActor, input: Record<string, unknown>) {
  if (!APPROVER_ROLES.has(actor.role)) throw new SecurityError(403, "Doğrulama yetkisi yalnız yönetici veya yetkili klinik roldedir.", "APPROVAL_ROLE_REQUIRED");
  const reference = cleanText(input.reference, "Kontrol referansı", 4, 40);
  const [check] = await db.select().from(sksPeriodicChecks).where(and(eq(sksPeriodicChecks.reference, reference), ownRecord(sksPeriodicChecks.institution, actor))).limit(1);
  if (!check) throw new SecurityError(404, "SKS kontrol kaydı bulunamadı.", "NOT_FOUND");
  requireDecider(actor, "checks", check.unitCode);
  if (check.verifiedBy) throw new SecurityError(409, "Bu kontrol daha önce doğrulanmış.", "ALREADY_VERIFIED");
  if (check.checkedBy === actor.email) throw new SecurityError(403, "Görevler ayrılığı gereği ölçümü yapan kişi kendi kontrolünü doğrulayamaz.", "SOD_SELF_APPROVAL_BLOCKED");
  const decision = input.decision === "approve" || input.decision === "reject" ? input.decision : null;
  if (!decision) throw new SecurityError(400, "Karar approve veya reject olmalıdır.", "INVALID_DECISION");
  const reason = decision === "reject" ? redactForDisplay(cleanText(input.reason, "Ret gerekçesi", 5, 300))
    : input.reason ? redactForDisplay(cleanText(input.reason, "Doğrulama notu", 2, 300)) : "Bağımsız SKS doğrulaması onaylandı.";
  const now = new Date();
  await commitDecision(db, sql`SELECT 1 FROM sks_periodic_checks WHERE reference=${reference} AND verified_by IS NULL`, [
    db.update(sksPeriodicChecks).set({ verifiedBy: actor.email, verifiedAt: now, status: decision === "reject" ? "uygunsuz" : check.status, decisionReason: reason }).where(eq(sksPeriodicChecks.reference, reference)),
  ], [{ actor: actor.email, action: `sks.check.${decision}`, resource: reference, detail: `unit:${check.unitCode}; decision:${decision}` }], "Bu kontrol az önce başka bir yetkilice karara bağlandı.", "ALREADY_VERIFIED");
  return { reference, decision };
}

const temperature = (value: unknown) => {
  const n = value === null || value === "" || value === undefined ? NaN : Number(value);
  if (!Number.isFinite(n) || n < -30 || n > 60) throw new SecurityError(400, "Depolama sıcaklığı geçerli aralıkta (-30..60 °C) olmalıdır.", "INVALID_TEMP");
  return n;
};
const HOUR = 3_600_000;
export async function createWasteLog(db: Db, actor: RequestActor, input: Record<string, unknown>) {
  const unitCode = unitInput(input.unitCode);
  requireUnitAccess(actor, unitCode);
  const bagTag = redactTitle(cleanText(input.bagTag, "Torba etiketi", 2, 40).toUpperCase());
  const weight = Number(input.weightKg);
  if (!Number.isFinite(weight) || weight <= 0 || weight > 1000) throw new SecurityError(400, "Ağırlık 0-1000 kg arasında sayısal değer olmalıdır.", "INVALID_WEIGHT");
  const temp = temperature(input.storageTempC);
  const place = input.storagePlace === "depo" ? "depo" : "konteyner", capacityOk = input.capacityOk === true;
  const maxHours = determineWasteMaxHours(temp, { place, capacityOk });
  const now = new Date();
  let storedAt = now;
  if (input.storedAtMs !== undefined && input.storedAtMs !== null) {
    if (typeof input.storedAtMs !== "number" || !Number.isFinite(input.storedAtMs)) throw new SecurityError(422, "Depoya alma zamanı geçersiz.", "INVALID_STORED_AT");
    if (input.storedAtMs > now.getTime() + 60_000) throw new SecurityError(422, "Depoya alma zamanı ileri tarihli olamaz.", "FUTURE_STORED_AT");
    if (input.storedAtMs < now.getTime() - 168 * HOUR) throw new SecurityError(422, "Depoya alma zamanı en çok 7 gün geriye girilebilir.", "STORED_AT_TOO_OLD");
    storedAt = new Date(input.storedAtMs);
  }
  const reference = makeRef("ATK");
  await commitWithAudit(db, [
    db.insert(medicalWasteLogs).values({ institution: institutionOf(actor), reference, unitCode, bagTag, weightKg: weight.toFixed(2), storageTempC: temp.toFixed(1), storedAt, maxHours, status: "depoda", recordedBy: actor.email, storagePlace: place, capacityOk, tempCheckedAt: now, createdAt: now }),
  ], [{ actor: actor.email, action: "sks.waste.create", resource: reference, detail: `unit:${unitCode}; place:${place}; maxHours:${maxHours}; temp:${temp.toFixed(1)}` }]);
  return { reference, maxHours, timer: calculateWasteTimer(storedAt.getTime(), maxHours, now.getTime()) };
}

async function openWaste(db: Db, actor: RequestActor, value: unknown) {
  const reference = cleanText(value, "Atık referansı", 4, 40);
  const [row] = await db.select().from(medicalWasteLogs).where(and(eq(medicalWasteLogs.reference, reference), ownRecord(medicalWasteLogs.institution, actor))).limit(1);
  if (!row) throw new SecurityError(404, "Tıbbi atık kaydı bulunamadı.", "NOT_FOUND");
  requireDecider(actor, "waste", row.unitCode);
  if (row.status === "teslim_edildi") throw new SecurityError(409, "Bu atık kaydı zaten teslim edilmiş.", "ALREADY_HANDED_OVER");
  return row;
}
/** Depo koşulu yeniden ölçüldü: ısınan ya da dolan depoda azami süre kendiliğinden 48 saate iner. */
export async function updateWasteStorage(db: Db, actor: RequestActor, input: Record<string, unknown>) {
  const row = await openWaste(db, actor, input.reference);
  const temp = temperature(input.storageTempC), place = input.storagePlace === "depo" ? "depo" : "konteyner", capacityOk = input.capacityOk === true;
  const maxHours = determineWasteMaxHours(temp, { place, capacityOk }), now = new Date();
  await commitDecision(db, sql`SELECT 1 FROM medical_waste_logs WHERE reference=${row.reference} AND status='depoda'`, [
    db.update(medicalWasteLogs).set({ storageTempC: temp.toFixed(1), storagePlace: place, capacityOk, maxHours, tempCheckedAt: now }).where(eq(medicalWasteLogs.reference, row.reference)),
  ], [{ actor: actor.email, action: "sks.waste.storage", resource: row.reference, detail: `place:${place}; maxHours:${row.maxHours}->${maxHours}; temp:${temp.toFixed(1)}` }], "Bu atık kaydı az önce teslim edildi.", "ALREADY_HANDED_OVER");
  return { reference: row.reference, maxHours };
}
export async function handoverWasteLog(db: Db, actor: RequestActor, input: Record<string, unknown>) {
  const manifest = redactTitle(cleanText(input.carrierManifest, "Taşıyıcı alındı belgesi no", 3, 80));
  const row = await openWaste(db, actor, input.reference);
  const now = new Date();
  await commitDecision(db, sql`SELECT 1 FROM medical_waste_logs WHERE reference=${row.reference} AND status='depoda'`, [
    db.update(medicalWasteLogs).set({ carrierManifest: manifest, status: "teslim_edildi", handedOverBy: actor.email, handedOverAt: now }).where(eq(medicalWasteLogs.reference, row.reference)),
  ], [{ actor: actor.email, action: "sks.waste.handover", resource: row.reference, detail: `unit:${row.unitCode}; manifest:${manifest}` }], "Bu atık kaydı az önce başka bir belgeyle teslim edildi.", "ALREADY_HANDED_OVER");
  return { reference: row.reference, status: "teslim_edildi" };
}

export async function createQualityDocument(db: Db, actor: RequestActor, input: Record<string, unknown>) {
  const docCode = cleanText(input.docCode, "Doküman kodu", 3, 40).toUpperCase();
  if (!/\d/.test(docCode) || /\s/.test(docCode) || redactPII(docCode).detected.length) throw new SecurityError(400, "Doküman kodu boşluksuz ve sayı içeren kurum kodu olmalıdır (ör. KLT-TL-014).", "INVALID_DOC_CODE");
  const title = redactTitle(cleanText(input.title, "Doküman başlığı", 3, 180));
  const unitCode = unitInput(input.unitCode);
  requireUnitAccess(actor, unitCode);
  const version = input.version ? cleanText(input.version, "Sürüm", 1, 20) : "1.0";
  if (!/^[vV]?\d{1,3}(?:\.\d{1,3}){0,2}[A-Za-z]?$/.test(version)) throw new SecurityError(400, "Sürüm 1.0 biçiminde olmalıdır.", "INVALID_VERSION");
  const status = input.submitForApproval === true ? "onay_bekliyor" : "taslak", now = new Date();
  try {
    await commitWithAudit(db, [
      db.insert(qualityDocuments).values({ institution: institutionOf(actor), docCode, title, unitCode, version, status, authorEmail: actor.email, createdAt: now, updatedAt: now }),
      ...(status === "onay_bekliyor" ? await notify(db, actor, unitCode, "Kalite dokümanı onay bekliyor", `${docCode} · ${title}`, `doc:${docCode}:${now.getTime()}`, now) : []),
    ], [{ actor: actor.email, action: "sks.doc.create", resource: docCode, detail: `unit:${unitCode}; ver:${version}; status:${status}` }]);
  } catch (error) {
    if (isStateConflict(error)) throw new SecurityError(409, "Bu doküman kodu zaten kayıtlı.", "DUPLICATE_DOC_CODE");
    throw error;
  }
  return { docCode, status };
}

export async function decideQualityDocument(db: Db, actor: RequestActor, input: Record<string, unknown>) {
  const docCode = cleanText(input.docCode, "Doküman kodu", 3, 40).toUpperCase();
  const [doc] = await db.select().from(qualityDocuments).where(and(eq(qualityDocuments.docCode, docCode), ownRecord(qualityDocuments.institution, actor))).limit(1);
  if (!doc) throw new SecurityError(404, "Kalite dokümanı bulunamadı.", "NOT_FOUND");
  const now = new Date();
  const unchanged = sql`SELECT 1 FROM quality_documents WHERE doc_code=${docCode} AND status=${doc.status}`;
  const stale = "Doküman bu sırada başka bir işlemle karara bağlandı.";
  if (input.decision === "submit") {
    requireUnitAccess(actor, doc.unitCode);
    if (doc.status !== "taslak" && doc.status !== "reddedildi") throw new SecurityError(409, "Yalnız taslak veya reddedilen doküman onaya gönderilebilir.", "INVALID_STATE");
    await commitDecision(db, unchanged, [
      db.update(qualityDocuments).set({ status: "onay_bekliyor", updatedAt: now }).where(eq(qualityDocuments.docCode, docCode)),
      ...await notify(db, actor, doc.unitCode, "Kalite dokümanı onay bekliyor", `${docCode} · ${doc.title}`, `doc:${docCode}:${now.getTime()}`, now),
    ], [{ actor: actor.email, action: "sks.doc.submit", resource: docCode, detail: `unit:${doc.unitCode}` }], stale, "INVALID_STATE");
    return { docCode, status: "onay_bekliyor" };
  }
  requireDecider(actor, "documents", doc.unitCode);
  if (!MANAGER_ROLES.has(actor.role)) throw new SecurityError(403, "Kalite dokümanı onayı yalnız operasyon veya birim yöneticisindedir.", "APPROVAL_ROLE_REQUIRED");
  if (doc.status !== "onay_bekliyor") throw new SecurityError(409, "Doküman onay bekleyen durumda değil.", "INVALID_STATE");
  if (doc.authorEmail === actor.email) throw new SecurityError(403, "Görevler ayrılığı gereği doküman yazarı kendi dokümanını onaylayamaz.", "SOD_SELF_APPROVAL_BLOCKED");
  const decision = input.decision === "approve" || input.decision === "reject" ? input.decision : null;
  if (!decision) throw new SecurityError(400, "Geçersiz doküman kararı.", "INVALID_DECISION");
  const reason = decision === "reject" ? redactForDisplay(cleanText(input.reason, "Ret gerekçesi", 5, 300))
    : input.reason ? redactForDisplay(cleanText(input.reason, "Onay notu", 2, 300)) : "Bağımsız kalite onayı ile yayına alındı.";
  const status = decision === "approve" ? "yayinda" : "reddedildi";
  await commitDecision(db, unchanged, [
    db.update(qualityDocuments).set({ status, approvedBy: actor.email, decisionReason: reason, updatedAt: now }).where(eq(qualityDocuments.docCode, docCode)),
    ...notificationStatements(db, [doc.authorEmail], { kind: "task", title: decision === "approve" ? "Dokümanınız yayında" : "Dokümanınız reddedildi", detail: `${docCode} · ${reason}`, path: "/sks-kalite", key: `doc:${docCode}:${now.getTime()}` }, now),
  ], [{ actor: actor.email, action: `sks.doc.${decision}`, resource: docCode, detail: `unit:${doc.unitCode}; status:${status}` }], stale, "INVALID_STATE");
  return { docCode, status };
}

export async function createQualityIncident(db: Db, actor: RequestActor, input: Record<string, unknown>) {
  const kind = cleanText(input.kind, "Kayıt türü", 3, 30);
  const known = INCIDENT_KINDS.find((k) => k.code === kind);
  if (!known) throw new SecurityError(400, "Geçersiz kalite kayıt türü.", "INVALID_KIND");
  const unitCode = unitInput(input.unitCode, "Bildiren birim");
  requireUnitAccess(actor, unitCode);
  const ownerUnit = input.ownerUnit ? unitInput(input.ownerUnit, "Sorumlu birim") : "KLT";
  const summary = redactForDisplay(cleanText(input.summary, "Özet", 5, 400));
  const reference = makeRef("KLT"), now = new Date();
  await commitWithAudit(db, [
    db.insert(qualityIncidents).values({ institution: institutionOf(actor), reference, kind, unitCode, summary, status: "acik", reporterEmail: actor.email, ownerUnit, createdAt: now, updatedAt: now }),
    ...await notify(db, actor, ownerUnit, `Yeni kayıt: ${known.label}`, `${unitLabelOf(unitCode)} · ${summary}`, `inc:${reference}`, now),
  ], [{ actor: actor.email, action: "sks.incident.create", resource: reference, detail: `kind:${kind}; from:${unitCode}; owner:${ownerUnit}` }]);
  return { reference, status: "acik" };
}

/** Kalite kaydı kararları. DÖF: aç (gerekçe, termin) → yapıldı (kök neden, faaliyet) → etkinliği başka yetkili doğrular → kapanır.
 *  Kapatma ve ret birim yöneticisindedir; kaydı bildiren kişi kendi kaydını kapatamaz; kapanan kayıt yeniden açılmaz. */
export async function updateQualityIncident(db: Db, actor: RequestActor, input: Record<string, unknown>) {
  const reference = cleanText(input.reference, "Kayıt referansı", 4, 40);
  const [inc] = await db.select().from(qualityIncidents).where(and(eq(qualityIncidents.reference, reference), ownRecord(qualityIncidents.institution, actor))).limit(1);
  if (!inc) throw new SecurityError(404, "Kalite kaydı bulunamadı.", "NOT_FOUND");
  requireUnitAccess(actor, inc.ownerUnit);
  if (!MANAGER_ROLES.has(actor.role)) throw new SecurityError(403, "Kalite kaydı kararı birim sorumlusu veya operasyon yöneticisindedir.", "MANAGER_REQUIRED");
  if (inc.status === "kapandi") throw new SecurityError(409, "Kapanmış kayıt değiştirilemez; gerekiyorsa yeni kayıt açın.", "INCIDENT_CLOSED");
  const decision = typeof input.decision === "string" ? input.decision : "", now = new Date();
  const text = (value: unknown, label: string, min = 5) => redactForDisplay(cleanText(value, label, min, 300));
  const commit = async (set: Partial<typeof qualityIncidents.$inferInsert>, detail: string, extra: Statement[] = []) => {
    await commitDecision(db, sql`SELECT 1 FROM quality_incidents WHERE reference=${reference} AND status=${inc.status} AND owner_unit=${inc.ownerUnit} AND updated_at=${at(inc.updatedAt)}`,
      [db.update(qualityIncidents).set({ ...set, updatedAt: new Date(Math.max(now.getTime(), at(inc.updatedAt)! + 1)) }).where(eq(qualityIncidents.reference, reference)), ...extra],
      [{ actor: actor.email, action: `sks.incident.${decision}`, resource: reference, detail }], "Kayıt bu sırada başka bir işlemle değişti; yenileyip tekrar deneyin.", "INCIDENT_CONFLICT");
    return { reference, status: set.status ?? inc.status, ownerUnit: set.ownerUnit ?? inc.ownerUnit };
  };
  const notSelf = () => { if (inc.reporterEmail === actor.email) throw new SecurityError(403, "Kaydı bildiren kişi kendi kaydını kapatamaz.", "SOD_SELF_CLOSE_BLOCKED"); };
  const inDof = inc.status === "dof_acildi" || inc.status === "dogrulama_bekliyor";
  switch (decision) {
    case "transfer": {
      if (inc.status === "dogrulama_bekliyor") throw new SecurityError(409, "Etkinlik doğrulaması bekleyen kayıt aktarılamaz.", "INVALID_STATE");
      const next = unitInput(input.nextUnitCode, "Hedef birim");
      if (next === inc.ownerUnit) throw new SecurityError(400, "Kayıt zaten bu birimde.", "SAME_UNIT");
      const reason = text(input.reason, "Aktarım gerekçesi");
      return commit({ ownerUnit: next, status: inc.status === "dof_acildi" ? "dof_acildi" : "incelemede", decisionReason: reason }, `from:${inc.ownerUnit}; to:${next}`,
        await notify(db, actor, next, "Kalite kaydı biriminize aktarıldı", `${inc.summary}`, `inc:${reference}:${now.getTime()}`, now));
    }
    case "approve": {
      if (inDof) throw new SecurityError(409, "Kayıt DÖF aşamasında.", "INVALID_STATE");
      return commit({ status: "incelemede", assignedTo: actor.email, decisionReason: input.reason ? text(input.reason, "Karar notu", 2) : "Kayıt incelemeye alındı." }, `unit:${inc.ownerUnit}; status:incelemede`);
    }
    case "dof": {
      if (inc.status === "dof_acildi") throw new SecurityError(409, "Bu kayıt için DÖF zaten açık.", "INVALID_STATE");
      if (inc.status === "dogrulama_bekliyor" && inc.actionBy === actor.email) throw new SecurityError(403, "Faaliyeti yapan kişi etkinliğini değerlendiremez.", "SOD_SELF_APPROVAL_BLOCKED");
      const reason = text(input.reason, "DÖF gerekçesi");
      const due = input.actionDueAt === undefined || input.actionDueAt === null ? null : Number(input.actionDueAt);
      if (due !== null && (!Number.isSafeInteger(due) || due < now.getTime() || due > now.getTime() + 366 * 24 * HOUR)) throw new SecurityError(422, "Termin bugünden sonra ve bir yıl içinde olmalıdır.", "INVALID_DUE");
      return commit({ status: "dof_acildi", assignedTo: actor.email, decisionReason: reason, ...(due ? { actionDueAt: new Date(due) } : {}) }, `unit:${inc.ownerUnit}; status:dof_acildi`);
    }
    case "dof-done": {
      if (inc.status !== "dof_acildi") throw new SecurityError(409, "Önce DÖF açılmalı.", "INVALID_STATE");
      return commit({ status: "dogrulama_bekliyor", rootCause: text(input.rootCause, "Kök neden"), correctiveAction: text(input.correctiveAction, "Yapılan faaliyet"), actionBy: actor.email }, `unit:${inc.ownerUnit}; status:dogrulama_bekliyor`,
        await notify(db, actor, inc.ownerUnit, "DÖF etkinlik doğrulaması bekliyor", inc.summary, `inc:${reference}:${now.getTime()}`, now));
    }
    case "verify": {
      if (inc.status !== "dogrulama_bekliyor") throw new SecurityError(409, "Etkinlik doğrulaması bekleyen faaliyet yok.", "INVALID_STATE");
      if (inc.actionBy === actor.email) throw new SecurityError(403, "Faaliyeti yapan kişi etkinliğini doğrulayamaz.", "SOD_SELF_APPROVAL_BLOCKED");
      return commit({ status: "kapandi", decisionReason: text(input.reason, "Etkinlik doğrulama notu") }, `unit:${inc.ownerUnit}; decision:verify`);
    }
    case "reject":
    case "close": {
      notSelf();
      if (inDof) throw new SecurityError(409, "DÖF açıkken kayıt kapatılamaz: kök neden ve faaliyet yazılmalı, etkinliği başka bir yetkili doğrulamalıdır.", "DOF_OPEN");
      const reason = text(input.reason, decision === "reject" ? "Ret gerekçesi" : "Kapanış notu");
      return commit({ status: "kapandi", assignedTo: actor.email, decisionReason: reason }, `unit:${inc.ownerUnit}; decision:${decision}`,
        notificationStatements(db, inc.reporterEmail.includes("@") ? [inc.reporterEmail] : [], { kind: "task", title: decision === "reject" ? "Bildiriminiz reddedildi" : "Bildiriminiz sonuçlandı", detail: `${reference} · ${reason}`, path: "/sks-kalite", key: `inc:${reference}:${now.getTime()}` }, now));
    }
    default: throw new SecurityError(400, "Geçersiz kalite kayıt işlemi.", "INVALID_DECISION");
  }
}
