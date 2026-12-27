// Adım adım kurumsal çağrı & süreç izleme motoru.
// Her bağlantı noktası, alan kişi, veren/yönlendiren kişi, kabul eden kişi, onaylayan ve aktaran
// kişi değişmez zincir adımı (process_chain_hops) ve HMAC denetim izi (audit_logs) olarak kaydedilir.
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { getDb } from "../db";
import { processChainHops, processChains, routingRules } from "../db/schema";
import { commitWithAudit } from "./audit";
import {
  CHANNEL_ENTRY_POINTS,
  isIntakeChannel,
  suggestNonClinicalRoute,
  unitLabelOf,
  type IntakeChannel,
} from "./guided-intake";
import { maskEmail, redactForDisplay, redactPII } from "./privacy";
import {
  cleanText,
  requireUnitAccess,
  SecurityError,
  type RequestActor,
  type SystemRole,
} from "./security";
import { unitExists } from "./unit-directory";

type Db = ReturnType<typeof getDb>;

export type ChainStatus = "acik" | "islemde" | "onay_bekliyor" | "tamamlandi" | "reddedildi";
export type HopAction = "alindi" | "yonlendirildi" | "kabul_edildi" | "onaylandi" | "reddedildi" | "aktarildi" | "tamamlandi";

const APPROVER_ROLES = new Set<SystemRole>(["operations_manager", "unit_manager", "clinician"]);
const CLOSED_STATUSES = new Set<string>(["tamamlandi", "reddedildi"]);

export type ChainHopDTO = {
  id: number;
  chainReference: string;
  hopIndex: number;
  action: HopAction;
  fromUnitCode: string | null;
  fromUnitName: string | null;
  toUnitCode: string | null;
  toUnitName: string | null;
  givenBy: string | null;
  givenByLabel: string | null;
  receivedBy: string | null;
  receivedByLabel: string | null;
  decision: string | null;
  reason: string | null;
  durationSec: number;
  createdAt: number;
};

export type ProcessChainDTO = {
  reference: string;
  sourceChannel: IntakeChannel;
  callerRef: string;
  requestTypeCode: string;
  title: string;
  location: string | null;
  intakeActor: string;
  intakeActorLabel: string;
  currentUnitCode: string;
  currentUnitName: string;
  currentOwner: string | null;
  currentOwnerLabel: string | null;
  status: ChainStatus;
  slaDueAt: number | null;
  slaRemainingMin: number | null;
  slaBreached: boolean;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
  hops: ChainHopDTO[];
};

function makeChainReference() {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  const rand = crypto.randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase();
  return `ZNC-${ymd}-${rand}`;
}

export async function loadRoutingOverrides(db: Db): Promise<Record<string, string>> {
  const rows = await db.select().from(routingRules);
  const map: Record<string, string> = {};
  for (const r of rows) map[r.requestCode] = r.unitCode;
  return map;
}

function serializeHop(h: typeof processChainHops.$inferSelect): ChainHopDTO {
  return {
    id: h.id,
    chainReference: h.chainReference,
    hopIndex: h.hopIndex,
    action: h.action as HopAction,
    fromUnitCode: h.fromUnitCode,
    fromUnitName: h.fromUnitCode ? unitLabelOf(h.fromUnitCode) : null,
    toUnitCode: h.toUnitCode,
    toUnitName: h.toUnitCode ? unitLabelOf(h.toUnitCode) : null,
    givenBy: h.givenBy,
    givenByLabel: h.givenBy ? maskEmail(h.givenBy) : null,
    receivedBy: h.receivedBy,
    receivedByLabel: h.receivedBy ? maskEmail(h.receivedBy) : null,
    decision: h.decision,
    reason: h.reason,
    durationSec: h.durationSec,
    createdAt: h.createdAt instanceof Date ? h.createdAt.getTime() : Number(h.createdAt),
  };
}

function serializeChain(
  row: typeof processChains.$inferSelect,
  hops: (typeof processChainHops.$inferSelect)[],
  nowMs: number,
): ProcessChainDTO {
  const createdAt = row.createdAt instanceof Date ? row.createdAt.getTime() : Number(row.createdAt);
  const updatedAt = row.updatedAt instanceof Date ? row.updatedAt.getTime() : Number(row.updatedAt);
  const closedAt = row.closedAt ? (row.closedAt instanceof Date ? row.closedAt.getTime() : Number(row.closedAt)) : null;
  const slaDueAt = row.slaDueAt ? (row.slaDueAt instanceof Date ? row.slaDueAt.getTime() : Number(row.slaDueAt)) : null;
  const slaRemainingMin = slaDueAt ? Math.round((slaDueAt - (closedAt ?? nowMs)) / 60_000) : null;
  const slaBreached = Boolean(slaDueAt && !closedAt && nowMs > slaDueAt);

  return {
    reference: row.reference,
    sourceChannel: row.sourceChannel as IntakeChannel,
    callerRef: row.callerRef,
    requestTypeCode: row.requestTypeCode,
    title: row.title,
    location: row.location,
    intakeActor: row.intakeActor,
    intakeActorLabel: maskEmail(row.intakeActor),
    currentUnitCode: row.currentUnitCode,
    currentUnitName: unitLabelOf(row.currentUnitCode),
    currentOwner: row.currentOwner,
    currentOwnerLabel: row.currentOwner ? maskEmail(row.currentOwner) : null,
    status: row.status as ChainStatus,
    slaDueAt,
    slaRemainingMin,
    slaBreached,
    createdAt,
    updatedAt,
    closedAt,
    hops: hops.sort((a, b) => a.hopIndex - b.hopIndex).map(serializeHop),
  };
}

function canViewChain(
  actor: RequestActor,
  chain: typeof processChains.$inferSelect,
  hops: (typeof processChainHops.$inferSelect)[],
): boolean {
  if (actor.canSeeAllUnits) return true;
  if (chain.intakeActor === actor.email || chain.currentOwner === actor.email) return true;
  if (actor.unitCodes.includes(chain.currentUnitCode)) return true;
  return hops.some(
    (h) =>
      (h.fromUnitCode && actor.unitCodes.includes(h.fromUnitCode)) ||
      (h.toUnitCode && actor.unitCodes.includes(h.toUnitCode)) ||
      h.givenBy === actor.email ||
      h.receivedBy === actor.email,
  );
}

export async function listChains(
  db: Db,
  actor: RequestActor,
  filters?: { status?: string | null; channel?: string | null; unitCode?: string | null },
): Promise<ProcessChainDTO[]> {
  const rows = await db.select().from(processChains).orderBy(desc(processChains.createdAt)).limit(120);
  if (!rows.length) return [];
  const refs = rows.map((r) => r.reference);
  const allHops = await db.select().from(processChainHops).where(inArray(processChainHops.chainReference, refs));
  const hopsByRef = new Map<string, (typeof processChainHops.$inferSelect)[]>();
  for (const h of allHops) {
    const list = hopsByRef.get(h.chainReference) ?? [];
    list.push(h);
    hopsByRef.set(h.chainReference, list);
  }
  const nowMs = Date.now();
  return rows
    .filter((r) => canViewChain(actor, r, hopsByRef.get(r.reference) ?? []))
    .filter((r) => !filters?.status || filters.status === "all" || r.status === filters.status)
    .filter((r) => !filters?.channel || filters.channel === "all" || r.sourceChannel === filters.channel)
    .filter((r) => !filters?.unitCode || filters.unitCode === "all" || r.currentUnitCode === filters.unitCode)
    .map((r) => serializeChain(r, hopsByRef.get(r.reference) ?? [], nowMs));
}

export async function getChainWithHops(db: Db, reference: string) {
  const [chain] = await db.select().from(processChains).where(eq(processChains.reference, reference)).limit(1);
  if (!chain) throw new SecurityError(404, "İzleme zinciri bulunamadı.", "CHAIN_NOT_FOUND");
  const hops = await db.select().from(processChainHops).where(eq(processChainHops.chainReference, reference));
  hops.sort((a, b) => a.hopIndex - b.hopIndex);
  return { chain, hops };
}

export async function createChain(
  db: Db,
  actor: RequestActor,
  input: {
    sourceChannel?: unknown;
    callerRef?: unknown;
    requestTypeCode?: unknown;
    title?: unknown;
    location?: unknown;
    targetUnitCode?: unknown;
  },
) {
  if (!isIntakeChannel(input.sourceChannel)) {
    throw new SecurityError(400, "Geçerli bir bağlantı kanalı seçin (Telefon, Web, QR, Periyodik).", "INVALID_CHANNEL");
  }
  const rawTitle = cleanText(input.title, "Talep başlığı", 3, 240);
  const rawCaller = input.callerRef ? cleanText(input.callerRef, "Arayan kodu", 2, 60) : `ARY-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  const rawLocation = input.location ? cleanText(input.location, "Konum", 2, 120) : null;
  const requestedTypeCode = typeof input.requestTypeCode === "string" && input.requestTypeCode.trim() ? input.requestTypeCode.trim() : null;

  const overrides = await loadRoutingOverrides(db);
  const suggestion = suggestNonClinicalRoute({
    channel: input.sourceChannel,
    requestTypeCode: requestedTypeCode,
    description: rawTitle,
    location: rawLocation,
    routingOverrides: overrides,
  });

  let targetUnitCode = suggestion.targetUnitCode;
  if (typeof input.targetUnitCode === "string" && input.targetUnitCode.trim()) {
    const candidate = input.targetUnitCode.trim().toUpperCase();
    if (!unitExists(candidate)) throw new SecurityError(400, "Geçersiz hedef birim kodu.", "INVALID_UNIT");
    targetUnitCode = candidate;
  }

  const maskedTitle = redactForDisplay(rawTitle);
  const maskedCaller = redactPII(rawCaller).maskedText;
  const maskedLocation = rawLocation ? redactForDisplay(rawLocation) : null;
  const entryUnit = CHANNEL_ENTRY_POINTS[input.sourceChannel].unitCode;
  const now = new Date();
  const slaDueAt = new Date(now.getTime() + suggestion.slaMinutes * 60_000);
  const reference = makeChainReference();

  await commitWithAudit(
    db,
    [
      db.insert(processChains).values({
        reference,
        sourceChannel: input.sourceChannel,
        callerRef: maskedCaller,
        requestTypeCode: suggestion.requestTypeCode,
        title: maskedTitle,
        location: maskedLocation,
        intakeActor: actor.email,
        currentUnitCode: targetUnitCode,
        currentOwner: null,
        status: "acik",
        slaDueAt,
        createdAt: now,
        updatedAt: now,
        closedAt: null,
      }),
      db.insert(processChainHops).values({
        chainReference: reference,
        hopIndex: 0,
        action: "alindi",
        fromUnitCode: entryUnit,
        toUnitCode: entryUnit,
        givenBy: null,
        receivedBy: actor.email,
        decision: null,
        reason: `${input.sourceChannel} kanalından kayıt alındı.`,
        durationSec: 0,
        createdAt: now,
      }),
      db.insert(processChainHops).values({
        chainReference: reference,
        hopIndex: 1,
        action: "yonlendirildi",
        fromUnitCode: entryUnit,
        toUnitCode: targetUnitCode,
        givenBy: actor.email,
        receivedBy: null,
        decision: null,
        reason: `${suggestion.requestTypeLabel} · ${unitLabelOf(targetUnitCode)} birimine yönlendirildi.`,
        durationSec: 0,
        createdAt: now,
      }),
    ],
    [
      {
        actor: actor.email,
        action: "chain.create",
        resource: reference,
        detail: `channel:${input.sourceChannel}; type:${suggestion.requestTypeCode}; to:${targetUnitCode}`,
      },
    ],
  );

  const { chain, hops } = await getChainWithHops(db, reference);
  return { chain: serializeChain(chain, hops, Date.now()), suggestion };
}

export async function acceptChain(db: Db, actor: RequestActor, reference: string) {
  const { chain, hops } = await getChainWithHops(db, reference);
  requireUnitAccess(actor, chain.currentUnitCode);
  if (CLOSED_STATUSES.has(chain.status)) {
    throw new SecurityError(409, "Kapanmış süreç kabul edilemez.", "CHAIN_CLOSED");
  }
  if (chain.currentOwner) {
    throw new SecurityError(409, "Bu adım başka bir personel tarafından zaten kabul edilmiş.", "ALREADY_ACCEPTED");
  }

  const now = new Date();
  const lastHop = hops[hops.length - 1];
  const lastAt = lastHop ? (lastHop.createdAt instanceof Date ? lastHop.createdAt.getTime() : Number(lastHop.createdAt)) : now.getTime();
  const durationSec = Math.max(0, Math.round((now.getTime() - lastAt) / 1000));
  const nextIndex = (lastHop?.hopIndex ?? -1) + 1;

  try {
    await commitWithAudit(
      db,
      [
        db
          .update(processChains)
          .set({ currentOwner: actor.email, status: "islemde", updatedAt: now })
          .where(and(eq(processChains.reference, reference), isNull(processChains.currentOwner), sql`${processChains.status} IN ('acik', 'islemde', 'onay_bekliyor')`))
          .returning({ reference: processChains.reference }),
        db.insert(processChainHops).values({
          chainReference: reference,
          hopIndex: nextIndex,
          action: "kabul_edildi",
          fromUnitCode: chain.currentUnitCode,
          toUnitCode: chain.currentUnitCode,
          givenBy: lastHop?.givenBy ?? chain.intakeActor,
          receivedBy: actor.email,
          decision: null,
          reason: "Birim sorumlusu / görevlisi tarafından teslim alındı.",
          durationSec,
          createdAt: now,
        }),
      ],
      [
        {
          actor: actor.email,
          action: "chain.accept",
          resource: reference,
          detail: `unit:${chain.currentUnitCode}; hop:${nextIndex}`,
        },
      ],
    );
  } catch (error) {
    if (/UNIQUE|constraint/i.test(`${String(error)} ${String((error as { cause?: unknown })?.cause ?? "")}`)) {
      throw new SecurityError(409, "Bu adım eşzamanlı başka bir işlemle kabul edildi.", "ALREADY_ACCEPTED");
    }
    throw error;
  }

  const refreshed = await getChainWithHops(db, reference);
  return serializeChain(refreshed.chain, refreshed.hops, Date.now());
}

export async function approveChain(
  db: Db,
  actor: RequestActor,
  reference: string,
  input: { reason?: unknown; nextUnitCode?: unknown },
) {
  if (!APPROVER_ROLES.has(actor.role)) {
    throw new SecurityError(403, "Onay yetkisi yalnız yönetici veya yetkili klinik roldedir.", "APPROVAL_ROLE_REQUIRED");
  }
  const { chain, hops } = await getChainWithHops(db, reference);
  requireUnitAccess(actor, chain.currentUnitCode);
  if (CLOSED_STATUSES.has(chain.status)) {
    throw new SecurityError(409, "Kapanmış süreç onaylanamaz.", "CHAIN_CLOSED");
  }

  const lastHop = hops[hops.length - 1];
  // Görevler ayrılığı (SoD): kaydı açan, son yönlendiren veya adımı yürüten kişi kendi adımını onaylayamaz.
  if (
    chain.intakeActor === actor.email ||
    chain.currentOwner === actor.email ||
    lastHop?.givenBy === actor.email ||
    lastHop?.receivedBy === actor.email
  ) {
    throw new SecurityError(
      403,
      "Görevler ayrılığı (SoD) gereği kaydı açan, yönlendiren veya üstlenen kişi kendi adımını onaylayamaz.",
      "SOD_SELF_APPROVAL_BLOCKED",
    );
  }

  let nextUnit: string | null = null;
  if (typeof input.nextUnitCode === "string" && input.nextUnitCode.trim()) {
    const candidate = input.nextUnitCode.trim().toUpperCase();
    if (!unitExists(candidate)) throw new SecurityError(400, "Geçersiz hedef birim kodu.", "INVALID_UNIT");
    nextUnit = candidate;
  }

  const reason = input.reason
    ? redactForDisplay(cleanText(input.reason, "Onay notu", 2, 300))
    : "Bağımsız yetkili onayı verildi.";

  const now = new Date();
  const lastAt = lastHop ? (lastHop.createdAt instanceof Date ? lastHop.createdAt.getTime() : Number(lastHop.createdAt)) : now.getTime();
  const durationSec = Math.max(0, Math.round((now.getTime() - lastAt) / 1000));
  const nextIndex = (lastHop?.hopIndex ?? -1) + 1;
  const targetUnit = nextUnit ?? chain.currentUnitCode;

  await commitWithAudit(
    db,
    [
      db
        .update(processChains)
        .set({
          currentUnitCode: targetUnit,
          currentOwner: nextUnit ? null : chain.currentOwner,
          status: nextUnit ? "acik" : "islemde",
          updatedAt: now,
        })
        .where(eq(processChains.reference, reference)),
      db.insert(processChainHops).values({
        chainReference: reference,
        hopIndex: nextIndex,
        action: "onaylandi",
        fromUnitCode: chain.currentUnitCode,
        toUnitCode: targetUnit,
        givenBy: actor.email,
        receivedBy: nextUnit ? null : chain.currentOwner,
        decision: "approved",
        reason,
        durationSec,
        createdAt: now,
      }),
    ],
    [
      {
        actor: actor.email,
        action: "chain.approve",
        resource: reference,
        detail: `from:${chain.currentUnitCode}; to:${targetUnit}; hop:${nextIndex}`,
      },
    ],
  );

  const refreshed = await getChainWithHops(db, reference);
  return serializeChain(refreshed.chain, refreshed.hops, Date.now());
}

export async function rejectChain(
  db: Db,
  actor: RequestActor,
  reference: string,
  input: { reason?: unknown; returnToPrevious?: unknown },
) {
  const { chain, hops } = await getChainWithHops(db, reference);
  requireUnitAccess(actor, chain.currentUnitCode);
  if (CLOSED_STATUSES.has(chain.status)) {
    throw new SecurityError(409, "Kapanmış süreç reddedilemez.", "CHAIN_CLOSED");
  }
  const reason = redactForDisplay(cleanText(input.reason, "Ret gerekçesi", 5, 400));
  const now = new Date();
  const lastHop = hops[hops.length - 1];
  const lastAt = lastHop ? (lastHop.createdAt instanceof Date ? lastHop.createdAt.getTime() : Number(lastHop.createdAt)) : now.getTime();
  const durationSec = Math.max(0, Math.round((now.getTime() - lastAt) / 1000));
  const nextIndex = (lastHop?.hopIndex ?? -1) + 1;

  const previousHop = [...hops].reverse().find((h) => h.fromUnitCode && h.fromUnitCode !== chain.currentUnitCode);
  const shouldReturn = input.returnToPrevious === true && Boolean(previousHop?.fromUnitCode);
  const nextUnit = shouldReturn ? previousHop!.fromUnitCode! : chain.currentUnitCode;

  await commitWithAudit(
    db,
    [
      db
        .update(processChains)
        .set({
          currentUnitCode: nextUnit,
          currentOwner: null,
          status: shouldReturn ? "acik" : "reddedildi",
          closedAt: shouldReturn ? null : now,
          updatedAt: now,
        })
        .where(eq(processChains.reference, reference)),
      db.insert(processChainHops).values({
        chainReference: reference,
        hopIndex: nextIndex,
        action: "reddedildi",
        fromUnitCode: chain.currentUnitCode,
        toUnitCode: nextUnit,
        givenBy: actor.email,
        receivedBy: null,
        decision: "rejected",
        reason,
        durationSec,
        createdAt: now,
      }),
    ],
    [
      {
        actor: actor.email,
        action: "chain.reject",
        resource: reference,
        detail: `unit:${chain.currentUnitCode}; returned:${shouldReturn}; to:${nextUnit}`,
      },
    ],
  );

  const refreshed = await getChainWithHops(db, reference);
  return serializeChain(refreshed.chain, refreshed.hops, Date.now());
}

export async function transferChain(
  db: Db,
  actor: RequestActor,
  reference: string,
  input: { nextUnitCode?: unknown; reason?: unknown },
) {
  const { chain, hops } = await getChainWithHops(db, reference);
  requireUnitAccess(actor, chain.currentUnitCode);
  if (CLOSED_STATUSES.has(chain.status)) {
    throw new SecurityError(409, "Kapanmış süreç aktarılamaz.", "CHAIN_CLOSED");
  }
  const nextUnitCode = typeof input.nextUnitCode === "string" ? input.nextUnitCode.trim().toUpperCase() : "";
  if (!nextUnitCode || !unitExists(nextUnitCode)) {
    throw new SecurityError(400, "Geçerli bir hedef birim seçin.", "INVALID_UNIT");
  }
  if (nextUnitCode === chain.currentUnitCode) {
    throw new SecurityError(400, "Süreç zaten seçili birimde.", "SAME_UNIT");
  }
  const reason = redactForDisplay(cleanText(input.reason, "Aktarım gerekçesi", 5, 400));

  const now = new Date();
  const lastHop = hops[hops.length - 1];
  const lastAt = lastHop ? (lastHop.createdAt instanceof Date ? lastHop.createdAt.getTime() : Number(lastHop.createdAt)) : now.getTime();
  const durationSec = Math.max(0, Math.round((now.getTime() - lastAt) / 1000));
  const nextIndex = (lastHop?.hopIndex ?? -1) + 1;

  await commitWithAudit(
    db,
    [
      db
        .update(processChains)
        .set({
          currentUnitCode: nextUnitCode,
          currentOwner: null,
          status: "acik",
          updatedAt: now,
        })
        .where(eq(processChains.reference, reference)),
      db.insert(processChainHops).values({
        chainReference: reference,
        hopIndex: nextIndex,
        action: "aktarildi",
        fromUnitCode: chain.currentUnitCode,
        toUnitCode: nextUnitCode,
        givenBy: actor.email,
        receivedBy: null,
        decision: "transferred",
        reason,
        durationSec,
        createdAt: now,
      }),
    ],
    [
      {
        actor: actor.email,
        action: "chain.transfer",
        resource: reference,
        detail: `from:${chain.currentUnitCode}; to:${nextUnitCode}; hop:${nextIndex}`,
      },
    ],
  );

  const refreshed = await getChainWithHops(db, reference);
  return serializeChain(refreshed.chain, refreshed.hops, Date.now());
}

export async function completeChain(
  db: Db,
  actor: RequestActor,
  reference: string,
  input: { reason?: unknown },
) {
  const { chain, hops } = await getChainWithHops(db, reference);
  requireUnitAccess(actor, chain.currentUnitCode);
  if (CLOSED_STATUSES.has(chain.status)) {
    throw new SecurityError(409, "Bu süreç zaten kapanmış.", "CHAIN_CLOSED");
  }
  if (!chain.currentOwner || chain.status === "acik") {
    throw new SecurityError(409, "Kabul edilmemiş iş kapatılamaz.", "NOT_ACCEPTED");
  }
  const reason = input.reason
    ? redactForDisplay(cleanText(input.reason, "Kapanış notu", 2, 300))
    : "Süreç tamamlandı ve kapatıldı.";
  const now = new Date();
  const lastHop = hops[hops.length - 1];
  const lastAt = lastHop ? (lastHop.createdAt instanceof Date ? lastHop.createdAt.getTime() : Number(lastHop.createdAt)) : now.getTime();
  const durationSec = Math.max(0, Math.round((now.getTime() - lastAt) / 1000));
  const nextIndex = (lastHop?.hopIndex ?? -1) + 1;

  await commitWithAudit(
    db,
    [
      db
        .update(processChains)
        .set({
          status: "tamamlandi",
          closedAt: now,
          updatedAt: now,
        })
        .where(eq(processChains.reference, reference)),
      db.insert(processChainHops).values({
        chainReference: reference,
        hopIndex: nextIndex,
        action: "tamamlandi",
        fromUnitCode: chain.currentUnitCode,
        toUnitCode: chain.currentUnitCode,
        givenBy: actor.email,
        receivedBy: actor.email,
        decision: "completed",
        reason,
        durationSec,
        createdAt: now,
      }),
    ],
    [
      {
        actor: actor.email,
        action: "chain.complete",
        resource: reference,
        detail: `unit:${chain.currentUnitCode}; hop:${nextIndex}`,
      },
    ],
  );

  const refreshed = await getChainWithHops(db, reference);
  return serializeChain(refreshed.chain, refreshed.hops, Date.now());
}
