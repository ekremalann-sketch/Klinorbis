// SKS Periyodik Kontroller, Tıbbi Atık (48s / ≤4°C 168s), Kalite Doküman Onayları (SoD)
// ve Olay / Şikâyet / HAP Tatbikatı / Malzeme Talebi modülü.
import { desc, eq } from "drizzle-orm";
import type { getDb } from "../db";
import {
  medicalWasteLogs,
  qualityDocuments,
  qualityIncidents,
  sksPeriodicChecks,
} from "../db/schema";
import { commitWithAudit } from "./audit";
import { unitLabelOf } from "./guided-intake";
import { maskEmail, redactForDisplay } from "./privacy";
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

export const SKS_CHECK_CATEGORIES = [
  { code: "medikal_gaz", label: "Medikal Gaz Basınç Kontrolü" },
  { code: "su_klor", label: "Su Klor Ölçümü" },
  { code: "bina_turu", label: "3 Aylık Bina Turu" },
  { code: "jenerator_ups", label: "Jeneratör / UPS Yük Kontrolü" },
] as const;

export const INCIDENT_KINDS = [
  { code: "olay", label: "Güvenlik / Olay Bildirimi" },
  { code: "sikayet", label: "Hasta / Çalışan Şikâyeti" },
  { code: "hap_tatbikat", label: "HAP Tatbikat Kaydı" },
  { code: "malzeme_talebi", label: "Malzeme / Sarf Talebi" },
] as const;

const APPROVER_ROLES = new Set<SystemRole>(["operations_manager", "unit_manager", "clinician"]);
const DOC_APPROVER_ROLES = new Set<SystemRole>(["operations_manager", "unit_manager"]);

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

/** Tıbbi Atık Kontrolü Yönetmeliği: geçici depolama normalde 48 saat, ≤4°C soğutmalı depoda 168 saat (7 gün). */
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

export function determineWasteMaxHours(storageTempC: number): 48 | 168 {
  return storageTempC <= 4 ? 168 : 48;
}

/** Hedef değer sayısal aralık içeriyorsa (örn. "4.0-5.0 bar" veya "4,0-5,0") ölçülen sayısal değeri aralıkla karşılaştırır. */
export function evaluateMeasuredAgainstTarget(targetValue: string, measuredValue: string): "uygun" | "uygunsuz" | null {
  const norm = (s: string) => s.replace(/,/g, ".");
  const rangeMatch = norm(targetValue).match(/(-?\d+(?:\.\d+)?)\s*(?:-|–|—|\.\.)\s*(-?\d+(?:\.\d+)?)/);
  if (!rangeMatch) return null;
  const minVal = Number(rangeMatch[1]);
  const maxVal = Number(rangeMatch[2]);
  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return null;
  const low = Math.min(minVal, maxVal);
  const high = Math.max(minVal, maxVal);

  const measuredMatch = norm(measuredValue).match(/-?\d+(?:\.\d+)?/);
  if (!measuredMatch) return null;
  const measured = Number(measuredMatch[0]);
  if (!Number.isFinite(measured)) return null;

  return measured >= low && measured <= high ? "uygun" : "uygunsuz";
}

/** Periyot metnine göre sonraki kontrol tarihini hesaplar (Günlük = 24 saat, Haftalık = 7 gün, Aylık = 30 gün, 3 Aylık = 90 gün). */
export function computeCheckDueAt(period: string, nowMs = Date.now()): Date {
  const folded = period
    .toLocaleLowerCase("tr-TR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ı/g, "i")
    .trim();
  const DAY_MS = 24 * 3_600_000;
  if (folded.includes("gunluk") || folded === "daily") return new Date(nowMs + 1 * DAY_MS);
  if (folded.includes("3 aylik") || folded.includes("uc aylik") || folded.includes("quarterly")) return new Date(nowMs + 90 * DAY_MS);
  if (folded.includes("aylik") || folded === "monthly") return new Date(nowMs + 30 * DAY_MS);
  return new Date(nowMs + 7 * DAY_MS);
}

export async function getSksSnapshot(db: Db, actor: RequestActor, nowMs = Date.now()) {
  const [checksRaw, wasteRaw, docsRaw, incidentsRaw] = await Promise.all([
    db.select().from(sksPeriodicChecks).orderBy(desc(sksPeriodicChecks.createdAt)).limit(100),
    db.select().from(medicalWasteLogs).orderBy(desc(medicalWasteLogs.createdAt)).limit(100),
    db.select().from(qualityDocuments).orderBy(desc(qualityDocuments.updatedAt)).limit(100),
    db.select().from(qualityIncidents).orderBy(desc(qualityIncidents.createdAt)).limit(100),
  ]);

  const checks = checksRaw
    .filter((c) => canAccessUnit(actor, c.unitCode))
    .map((c) => ({
      ...c,
      unitName: unitLabelOf(c.unitCode),
      checkedByLabel: maskEmail(c.checkedBy),
      verifiedByLabel: c.verifiedBy ? maskEmail(c.verifiedBy) : null,
      dueAt: c.dueAt instanceof Date ? c.dueAt.getTime() : c.dueAt ? Number(c.dueAt) : null,
      verifiedAt: c.verifiedAt instanceof Date ? c.verifiedAt.getTime() : c.verifiedAt ? Number(c.verifiedAt) : null,
      createdAt: c.createdAt instanceof Date ? c.createdAt.getTime() : Number(c.createdAt),
    }));

  const waste = wasteRaw
    .filter((w) => canAccessUnit(actor, w.unitCode))
    .map((w) => {
      const storedAtMs = w.storedAt instanceof Date ? w.storedAt.getTime() : Number(w.storedAt);
      const handedOverAtMs = w.handedOverAt instanceof Date ? w.handedOverAt.getTime() : w.handedOverAt ? Number(w.handedOverAt) : null;
      const timer = calculateWasteTimer(storedAtMs, w.maxHours, handedOverAtMs ?? nowMs);
      return {
        ...w,
        unitName: unitLabelOf(w.unitCode),
        recordedByLabel: maskEmail(w.recordedBy),
        handedOverByLabel: w.handedOverBy ? maskEmail(w.handedOverBy) : null,
        storedAt: storedAtMs,
        handedOverAt: handedOverAtMs,
        createdAt: w.createdAt instanceof Date ? w.createdAt.getTime() : Number(w.createdAt),
        timer,
      };
    });

  const documents = docsRaw
    .filter((d) => canAccessUnit(actor, d.unitCode))
    .map((d) => ({
      ...d,
      unitName: unitLabelOf(d.unitCode),
      authorLabel: maskEmail(d.authorEmail),
      approvedByLabel: d.approvedBy ? maskEmail(d.approvedBy) : null,
      createdAt: d.createdAt instanceof Date ? d.createdAt.getTime() : Number(d.createdAt),
      updatedAt: d.updatedAt instanceof Date ? d.updatedAt.getTime() : Number(d.updatedAt),
    }));

  const incidents = incidentsRaw
    .filter((i) => canAccessUnit(actor, i.ownerUnit) || canAccessUnit(actor, i.unitCode) || i.reporterEmail === actor.email)
    .map((i) => ({
      ...i,
      unitName: unitLabelOf(i.unitCode),
      ownerUnitName: unitLabelOf(i.ownerUnit),
      reporterLabel: maskEmail(i.reporterEmail),
      createdAt: i.createdAt instanceof Date ? i.createdAt.getTime() : Number(i.createdAt),
      updatedAt: i.updatedAt instanceof Date ? i.updatedAt.getTime() : Number(i.updatedAt),
    }));

  return { checks, waste, documents, incidents };
}

export async function createSksCheck(
  db: Db,
  actor: RequestActor,
  input: {
    category?: unknown;
    title?: unknown;
    unitCode?: unknown;
    period?: unknown;
    targetValue?: unknown;
    measuredValue?: unknown;
    status?: unknown;
  },
) {
  const category = cleanText(input.category, "Kontrol kategorisi", 3, 40);
  if (!SKS_CHECK_CATEGORIES.some((c) => c.code === category)) {
    throw new SecurityError(400, "Geçersiz SKS kontrol kategorisi.", "INVALID_CATEGORY");
  }
  const unitCode = cleanText(input.unitCode, "Birim kodu", 2, 10).toUpperCase();
  if (!unitExists(unitCode)) throw new SecurityError(400, "Geçersiz birim kodu.", "INVALID_UNIT");
  requireUnitAccess(actor, unitCode);

  const title = redactForDisplay(cleanText(input.title, "Kontrol başlığı", 3, 180));
  const period = cleanText(input.period, "Periyot", 2, 40);
  const targetValue = cleanText(input.targetValue, "Hedef değer", 1, 80);
  const measuredValue = cleanText(input.measuredValue, "Ölçülen değer", 1, 80);
  const requestedStatus = input.status === "uygun" || input.status === "uygunsuz" ? input.status : null;
  if (!requestedStatus) throw new SecurityError(400, "Durum uygun veya uygunsuz olmalıdır.", "INVALID_STATUS");
  const rangeEval = evaluateMeasuredAgainstTarget(targetValue, measuredValue);
  const status = rangeEval === "uygunsuz" ? "uygunsuz" : requestedStatus;

  const reference = makeRef("SKS");
  const now = new Date();
  const dueAt = computeCheckDueAt(period, now.getTime());

  await commitWithAudit(
    db,
    [
      db.insert(sksPeriodicChecks).values({
        reference,
        category,
        title,
        unitCode,
        period,
        targetValue,
        measuredValue,
        status,
        checkedBy: actor.email,
        dueAt,
        createdAt: now,
      }),
    ],
    [
      {
        actor: actor.email,
        action: "sks.check.create",
        resource: reference,
        detail: `cat:${category}; unit:${unitCode}; status:${status}`,
      },
    ],
  );

  return { reference, status, dueAt: dueAt.getTime() };
}

export async function verifySksCheck(
  db: Db,
  actor: RequestActor,
  input: { reference?: unknown; decision?: unknown; reason?: unknown },
) {
  if (!APPROVER_ROLES.has(actor.role)) {
    throw new SecurityError(403, "Doğrulama yetkisi yalnız yönetici veya yetkili klinik roldedir.", "APPROVAL_ROLE_REQUIRED");
  }
  const reference = cleanText(input.reference, "Kontrol referansı", 4, 40);
  const [check] = await db.select().from(sksPeriodicChecks).where(eq(sksPeriodicChecks.reference, reference)).limit(1);
  if (!check) throw new SecurityError(404, "SKS kontrol kaydı bulunamadı.", "NOT_FOUND");
  requireUnitAccess(actor, check.unitCode);
  if (check.verifiedBy) throw new SecurityError(409, "Bu kontrol daha önce doğrulanmış.", "ALREADY_VERIFIED");
  if (check.checkedBy === actor.email) {
    throw new SecurityError(403, "Görevler ayrılığı (SoD) gereği ölçümü yapan kişi kendi kontrolünü doğrulayamaz.", "SOD_SELF_APPROVAL_BLOCKED");
  }

  const decision = input.decision === "approve" || input.decision === "reject" ? input.decision : null;
  if (!decision) throw new SecurityError(400, "Karar approve veya reject olmalıdır.", "INVALID_DECISION");
  const reason =
    decision === "reject"
      ? redactForDisplay(cleanText(input.reason, "Ret gerekçesi", 5, 300))
      : input.reason
        ? redactForDisplay(cleanText(input.reason, "Doğrulama notu", 2, 300))
        : "Bağımsız SKS doğrulaması onaylandı.";

  const now = new Date();
  await commitWithAudit(
    db,
    [
      db
        .update(sksPeriodicChecks)
        .set({
          verifiedBy: actor.email,
          verifiedAt: now,
          status: decision === "reject" ? "uygunsuz" : check.status,
          decisionReason: reason,
        })
        .where(eq(sksPeriodicChecks.reference, reference)),
    ],
    [
      {
        actor: actor.email,
        action: `sks.check.${decision}`,
        resource: reference,
        detail: `unit:${check.unitCode}; decision:${decision}`,
      },
    ],
  );

  return { reference, decision };
}

export async function createWasteLog(
  db: Db,
  actor: RequestActor,
  input: { unitCode?: unknown; bagTag?: unknown; weightKg?: unknown; storageTempC?: unknown; storedAtMs?: unknown },
) {
  const unitCode = cleanText(input.unitCode, "Birim kodu", 2, 10).toUpperCase();
  if (!unitExists(unitCode)) throw new SecurityError(400, "Geçersiz birim kodu.", "INVALID_UNIT");
  requireUnitAccess(actor, unitCode);

  const bagTag = cleanText(input.bagTag, "Torba etiketi", 2, 40).toUpperCase();
  const weightNum = Number(input.weightKg);
  const tempNum = Number(input.storageTempC);
  if (!Number.isFinite(weightNum) || weightNum <= 0 || weightNum > 1000) {
    throw new SecurityError(400, "Ağırlık 0-1000 kg arasında sayısal değer olmalıdır.", "INVALID_WEIGHT");
  }
  if (!Number.isFinite(tempNum) || tempNum < -30 || tempNum > 60) {
    throw new SecurityError(400, "Depolama sıcaklığı geçerli aralıkta (-30..60 °C) olmalıdır.", "INVALID_TEMP");
  }

  const maxHours = determineWasteMaxHours(tempNum);
  const now = new Date();
  const storedAt =
    typeof input.storedAtMs === "number" && Number.isFinite(input.storedAtMs) && input.storedAtMs > 0
      ? new Date(input.storedAtMs)
      : now;
  const reference = makeRef("ATK");

  await commitWithAudit(
    db,
    [
      db.insert(medicalWasteLogs).values({
        reference,
        unitCode,
        bagTag,
        weightKg: weightNum.toFixed(2),
        storageTempC: tempNum.toFixed(1),
        storedAt,
        maxHours,
        status: "depoda",
        recordedBy: actor.email,
        createdAt: now,
      }),
    ],
    [
      {
        actor: actor.email,
        action: "sks.waste.create",
        resource: reference,
        detail: `unit:${unitCode}; maxHours:${maxHours}; temp:${tempNum.toFixed(1)}`,
      },
    ],
  );

  return { reference, maxHours, timer: calculateWasteTimer(storedAt.getTime(), maxHours, now.getTime()) };
}

export async function handoverWasteLog(
  db: Db,
  actor: RequestActor,
  input: { reference?: unknown; carrierManifest?: unknown },
) {
  const reference = cleanText(input.reference, "Atık referansı", 4, 40);
  const manifest = cleanText(input.carrierManifest, "Taşıyıcı alındı belgesi no", 3, 80);
  const [row] = await db.select().from(medicalWasteLogs).where(eq(medicalWasteLogs.reference, reference)).limit(1);
  if (!row) throw new SecurityError(404, "Tıbbi atık kaydı bulunamadı.", "NOT_FOUND");
  requireUnitAccess(actor, row.unitCode);
  if (row.status === "teslim_edildi") throw new SecurityError(409, "Bu atık kaydı zaten teslim edilmiş.", "ALREADY_HANDED_OVER");

  const now = new Date();
  await commitWithAudit(
    db,
    [
      db
        .update(medicalWasteLogs)
        .set({
          carrierManifest: manifest,
          status: "teslim_edildi",
          handedOverBy: actor.email,
          handedOverAt: now,
        })
        .where(eq(medicalWasteLogs.reference, reference)),
    ],
    [
      {
        actor: actor.email,
        action: "sks.waste.handover",
        resource: reference,
        detail: `unit:${row.unitCode}; manifest:${manifest}`,
      },
    ],
  );

  return { reference, status: "teslim_edildi" };
}

export async function createQualityDocument(
  db: Db,
  actor: RequestActor,
  input: { docCode?: unknown; title?: unknown; unitCode?: unknown; version?: unknown; submitForApproval?: unknown },
) {
  const docCode = cleanText(input.docCode, "Doküman kodu", 3, 40).toUpperCase();
  const title = redactForDisplay(cleanText(input.title, "Doküman başlığı", 3, 180));
  const unitCode = cleanText(input.unitCode, "Birim kodu", 2, 10).toUpperCase();
  if (!unitExists(unitCode)) throw new SecurityError(400, "Geçersiz birim kodu.", "INVALID_UNIT");
  requireUnitAccess(actor, unitCode);
  const version = input.version ? cleanText(input.version, "Sürüm", 1, 20) : "1.0";
  const status = input.submitForApproval === true ? "onay_bekliyor" : "taslak";
  const now = new Date();

  try {
    await commitWithAudit(
      db,
      [
        db.insert(qualityDocuments).values({
          docCode,
          title,
          unitCode,
          version,
          status,
          authorEmail: actor.email,
          createdAt: now,
          updatedAt: now,
        }),
      ],
      [
        {
          actor: actor.email,
          action: "sks.doc.create",
          resource: docCode,
          detail: `unit:${unitCode}; ver:${version}; status:${status}`,
        },
      ],
    );
  } catch (err) {
    if (/UNIQUE|constraint/i.test(`${String(err)} ${String((err as { cause?: unknown })?.cause ?? "")}`)) {
      throw new SecurityError(409, "Bu doküman kodu zaten kayıtlı.", "DUPLICATE_DOC_CODE");
    }
    throw err;
  }

  return { docCode, status };
}

export async function decideQualityDocument(
  db: Db,
  actor: RequestActor,
  input: { docCode?: unknown; decision?: unknown; reason?: unknown },
) {
  const docCode = cleanText(input.docCode, "Doküman kodu", 3, 40).toUpperCase();
  const [doc] = await db.select().from(qualityDocuments).where(eq(qualityDocuments.docCode, docCode)).limit(1);
  if (!doc) throw new SecurityError(404, "Kalite dokümanı bulunamadı.", "NOT_FOUND");
  requireUnitAccess(actor, doc.unitCode);

  if (input.decision === "submit") {
    if (doc.status !== "taslak" && doc.status !== "reddedildi") {
      throw new SecurityError(409, "Yalnız taslak veya reddedilen doküman onaya gönderilebilir.", "INVALID_STATE");
    }
    await commitWithAudit(
      db,
      [
        db
          .update(qualityDocuments)
          .set({ status: "onay_bekliyor", updatedAt: new Date() })
          .where(eq(qualityDocuments.docCode, docCode)),
      ],
      [
        {
          actor: actor.email,
          action: "sks.doc.submit",
          resource: docCode,
          detail: `unit:${doc.unitCode}`,
        },
      ],
    );
    return { docCode, status: "onay_bekliyor" };
  }

  if (!DOC_APPROVER_ROLES.has(actor.role)) {
    throw new SecurityError(403, "Kalite dokümanı onayı yalnız operasyon veya birim yöneticisindedir.", "APPROVAL_ROLE_REQUIRED");
  }
  if (doc.status !== "onay_bekliyor") {
    throw new SecurityError(409, "Doküman onay bekleyen durumda değil.", "INVALID_STATE");
  }
  if (doc.authorEmail === actor.email) {
    throw new SecurityError(403, "Görevler ayrılığı (SoD) gereği doküman yazarı kendi dokümanını onaylayamaz.", "SOD_SELF_APPROVAL_BLOCKED");
  }

  const decision = input.decision === "approve" || input.decision === "reject" ? input.decision : null;
  if (!decision) throw new SecurityError(400, "Geçersiz doküman kararı.", "INVALID_DECISION");
  const reason =
    decision === "reject"
      ? redactForDisplay(cleanText(input.reason, "Ret gerekçesi", 5, 300))
      : input.reason
        ? redactForDisplay(cleanText(input.reason, "Onay notu", 2, 300))
        : "Bağımsız kalite onayı ile yayına alındı.";

  const nextStatus = decision === "approve" ? "yayinda" : "reddedildi";
  await commitWithAudit(
    db,
    [
      db
        .update(qualityDocuments)
        .set({
          status: nextStatus,
          approvedBy: actor.email,
          decisionReason: reason,
          updatedAt: new Date(),
        })
        .where(eq(qualityDocuments.docCode, docCode)),
    ],
    [
      {
        actor: actor.email,
        action: `sks.doc.${decision}`,
        resource: docCode,
        detail: `unit:${doc.unitCode}; status:${nextStatus}`,
      },
    ],
  );

  return { docCode, status: nextStatus };
}

export async function createQualityIncident(
  db: Db,
  actor: RequestActor,
  input: { kind?: unknown; unitCode?: unknown; ownerUnit?: unknown; summary?: unknown },
) {
  const kind = cleanText(input.kind, "Kayıt türü", 3, 30);
  if (!INCIDENT_KINDS.some((k) => k.code === kind)) {
    throw new SecurityError(400, "Geçersiz kalite kayıt türü.", "INVALID_KIND");
  }
  const unitCode = cleanText(input.unitCode, "Bildiren birim", 2, 10).toUpperCase();
  if (!unitExists(unitCode)) throw new SecurityError(400, "Geçersiz birim kodu.", "INVALID_UNIT");
  requireUnitAccess(actor, unitCode);

  const ownerUnit = input.ownerUnit ? cleanText(input.ownerUnit, "Sorumlu birim", 2, 10).toUpperCase() : "KLT";
  if (!unitExists(ownerUnit)) throw new SecurityError(400, "Geçersiz sorumlu birim kodu.", "INVALID_UNIT");

  const summary = redactForDisplay(cleanText(input.summary, "Özet", 5, 400));
  const reference = makeRef("KLT");
  const now = new Date();

  await commitWithAudit(
    db,
    [
      db.insert(qualityIncidents).values({
        reference,
        kind,
        unitCode,
        summary,
        status: "acik",
        reporterEmail: actor.email,
        ownerUnit,
        createdAt: now,
        updatedAt: now,
      }),
    ],
    [
      {
        actor: actor.email,
        action: "sks.incident.create",
        resource: reference,
        detail: `kind:${kind}; from:${unitCode}; owner:${ownerUnit}`,
      },
    ],
  );

  return { reference, status: "acik" };
}

export async function updateQualityIncident(
  db: Db,
  actor: RequestActor,
  input: { reference?: unknown; decision?: unknown; reason?: unknown; nextUnitCode?: unknown },
) {
  const reference = cleanText(input.reference, "Kayıt referansı", 4, 40);
  const [inc] = await db.select().from(qualityIncidents).where(eq(qualityIncidents.reference, reference)).limit(1);
  if (!inc) throw new SecurityError(404, "Kalite kaydı bulunamadı.", "NOT_FOUND");
  requireUnitAccess(actor, inc.ownerUnit);

  const decision = typeof input.decision === "string" ? input.decision : "";
  const now = new Date();

  if (decision === "transfer") {
    const nextUnit = cleanText(input.nextUnitCode, "Hedef birim", 2, 10).toUpperCase();
    if (!unitExists(nextUnit)) throw new SecurityError(400, "Geçersiz hedef birim.", "INVALID_UNIT");
    const reason = redactForDisplay(cleanText(input.reason, "Aktarım gerekçesi", 5, 300));
    await commitWithAudit(
      db,
      [
        db
          .update(qualityIncidents)
          .set({ ownerUnit: nextUnit, status: "incelemede", decisionReason: reason, updatedAt: now })
          .where(eq(qualityIncidents.reference, reference)),
      ],
      [
        {
          actor: actor.email,
          action: "sks.incident.transfer",
          resource: reference,
          detail: `from:${inc.ownerUnit}; to:${nextUnit}`,
        },
      ],
    );
    return { reference, ownerUnit: nextUnit, status: "incelemede" };
  }

  if (decision === "dof" || decision === "approve") {
    const nextStatus = decision === "dof" ? "dof_acildi" : "incelemede";
    const reason = input.reason
      ? redactForDisplay(cleanText(input.reason, "Karar notu", 2, 300))
      : decision === "dof"
        ? "Düzeltici/Önleyici Faaliyet (DÖF) açıldı."
        : "Kayıt incelemeye alındı ve onaylandı.";
    await commitWithAudit(
      db,
      [
        db
          .update(qualityIncidents)
          .set({ status: nextStatus, assignedTo: actor.email, decisionReason: reason, updatedAt: now })
          .where(eq(qualityIncidents.reference, reference)),
      ],
      [
        {
          actor: actor.email,
          action: `sks.incident.${decision}`,
          resource: reference,
          detail: `unit:${inc.ownerUnit}; status:${nextStatus}`,
        },
      ],
    );
    return { reference, status: nextStatus };
  }

  if (decision === "reject" || decision === "close") {
    const reason =
      decision === "reject"
        ? redactForDisplay(cleanText(input.reason, "Ret gerekçesi", 5, 300))
        : input.reason
          ? redactForDisplay(cleanText(input.reason, "Kapanış notu", 2, 300))
          : "İşlem tamamlandı ve kapatıldı.";
    await commitWithAudit(
      db,
      [
        db
          .update(qualityIncidents)
          .set({ status: "kapandi", assignedTo: actor.email, decisionReason: reason, updatedAt: now })
          .where(eq(qualityIncidents.reference, reference)),
      ],
      [
        {
          actor: actor.email,
          action: `sks.incident.${decision}`,
          resource: reference,
          detail: `unit:${inc.ownerUnit}; decision:${decision}`,
        },
      ],
    );
    return { reference, status: "kapandi" };
  }

  throw new SecurityError(400, "Geçersiz kalite kayıt işlemi.", "INVALID_DECISION");
}
