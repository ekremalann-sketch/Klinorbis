// Adım adım kurumsal çağrı & süreç izleme motoru.
// Her bağlantı noktası, alan kişi, veren/yönlendiren kişi, kabul eden kişi, onaylayan ve aktaran
// kişi değişmez zincir adımı (process_chain_hops) ve HMAC denetim izi (audit_logs) olarak kaydedilir.
//
// Yaşam döngüsü: açık → kabul (işlemde) → iş bitti (onay bekliyor) → bağımsız onay → kapanış.
// İşi açan, yönlendiren, üstlenen veya bitiren kişi kendi işini onaylayamaz; bu denetim zincirin bütün
// adımlarına bakar, son adıma değil. Her yazım, okunan durumu ön koşul olarak taşır: araya başka işlem
// girerse hiçbir satır yazılmaz ve 409 döner.
import { desc, eq, sql, type SQL } from "drizzle-orm";
import type { getDb } from "../db";
import { processChainHops, processChains, routingRules } from "../db/schema";
import { commitWithAudit, isStateConflict, requireRow, type AuditEntry } from "./audit";
import {
  CHANNEL_ENTRY_POINTS,
  isIntakeChannel,
  suggestNonClinicalRoute,
  unitLabelOf,
  type IntakeChannel,
} from "./guided-intake";
import { institutionOf, ownRecord } from "./institution";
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
type ChainRow = typeof processChains.$inferSelect;
type HopRow = typeof processChainHops.$inferSelect;
type Statement = Parameters<typeof commitWithAudit>[1][number];

export type ChainStatus = "acik" | "islemde" | "onay_bekliyor" | "tamamlandi" | "reddedildi";
export type HopAction = "ilerledi" | "alindi" | "yonlendirildi" | "kabul_edildi" | "is_bitti" | "onaylandi" | "geri_gonderildi" | "reddedildi" | "aktarildi" | "tamamlandi";
export type ChainAction = "accept" | "complete" | "approve" | "rework" | "transfer" | "return" | "reject";

const APPROVER_ROLES = new Set<SystemRole>(["operations_manager", "unit_manager", "clinician"]);
const MANAGER_ROLES = new Set<SystemRole>(["operations_manager", "unit_manager"]);
const WRITER_ROLES = new Set<SystemRole>(["operations_manager", "unit_manager", "clinician", "call_agent"]);
const CLOSED_STATUSES = new Set<string>(["tamamlandi", "reddedildi"]);
export const CHAIN_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

export type ChainHopDTO = {
  id: number;
  chainReference: string;
  hopIndex: number;
  action: HopAction;
  fromUnitCode: string | null;
  fromUnitName: string | null;
  toUnitCode: string | null;
  toUnitName: string | null;
  givenByLabel: string | null;
  receivedByLabel: string | null;
  decision: string | null;
  reason: string | null;
  durationSec: number;
  createdAt: number;
};

export type ProcessChainDTO = {
  reference: string;
  /** "zincir": /izleme kaydı · "talep": İşlerim ekranından açılan birim talebi (aynı iş, tek liste). */
  source: "zincir" | "talep";
  sourceChannel: IntakeChannel | "Uygulama";
  callerRef: string;
  requestTypeCode: string;
  title: string;
  location: string | null;
  note: string | null;
  intakeActorLabel: string;
  currentUnitCode: string;
  currentUnitName: string;
  currentOwnerLabel: string | null;
  isMine: boolean;
  openedByMe: boolean;
  status: ChainStatus;
  slaDueAt: number | null;
  slaRemainingMin: number | null;
  /** Hedef süre aşıldı: açık işte şu ana, kapanan işte kapanış anına göre. */
  slaBreached: boolean;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
  allowedActions: ChainAction[];
  /** İşlem düğmesi yoksa nedeni (ör. "Bağımsız onay bekleniyor"). */
  waitingFor: string | null;
  /** Hasta akışı veya depo adımı: işlem kendi ekranından yapılır. */
  visitReference?: string | null;
  stepKind?: string | null;
  priority?: string | null;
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

const ms = (value: Date | number) => (value instanceof Date ? value.getTime() : Number(value));

/** Bekleyen iş bu birime hangi birimden geldi? İade, gelinen yoldan bir adım geri gider (aynı işi iki kez iade etmek döngü yaratmaz). */
export function previousUnitOf(hops: Pick<HopRow, "action" | "fromUnitCode" | "toUnitCode">[]): string | null {
  const path: string[] = [];
  for (const h of hops) {
    if (!h.toUnitCode) continue;
    if (!path.length) { path.push(h.toUnitCode); continue; }
    if (h.toUnitCode === path[path.length - 1]) continue;
    if (h.action === "reddedildi") path.pop();
    else path.push(h.toUnitCode);
  }
  return path.length > 1 ? path[path.length - 2] : null;
}

/** Kişi zincirin herhangi bir adımında işi açtı, yönlendirdi, üstlendi veya bitirdi mi? Onay verme ve
 *  "eksik var" kararı işi yürütmek sayılmaz; aynı bağımsız kişi düzeltilen işi yeniden onaylayabilir. */
function workedOn(chain: ChainRow, hops: HopRow[], email: string) {
  if (chain.intakeActor === email || chain.currentOwner === email) return true;
  return hops.some((h) => h.action !== "onaylandi" && h.action !== "geri_gonderildi" && (h.givenBy === email || h.receivedBy === email));
}
/** Son kabulden sonra bu kişi zaten onay verdi mi? */
function approvedThisStage(hops: HopRow[], email: string) {
  const last = hops.findLastIndex((h) => h.action === "kabul_edildi" || h.action === "is_bitti");
  return hops.slice(last + 1).some((h) => h.action === "onaylandi" && h.givenBy === email);
}

export function chainActions(actor: RequestActor, chain: ChainRow, hops: HopRow[]): { actions: ChainAction[]; waitingFor: string | null } {
  if (CLOSED_STATUSES.has(chain.status)) return { actions: [], waitingFor: null };
  const waiting = chain.status === "acik" ? "Birimin kabulü bekleniyor" : chain.status === "onay_bekliyor" ? "Bağımsız onay bekleniyor" : "İşi üstlenen görevli çalışıyor";
  // Hasta akışı ve depo adımlarının ek kuralları (teslim doğrulaması, stok, yatak) vardır; genel düğmeler bu kayıtlarda sunulmaz.
  if (chain.stepKind) return { actions: [], waitingFor: waiting };
  if (!WRITER_ROLES.has(actor.role) || !canAccessUnit(actor, chain.currentUnitCode)) return { actions: [], waitingFor: waiting };
  const manager = MANAGER_ROLES.has(actor.role), owner = chain.currentOwner === actor.email;
  const independent = APPROVER_ROLES.has(actor.role) && !workedOn(chain, hops, actor.email) && !approvedThisStage(hops, actor.email);
  const actions: ChainAction[] = [];
  if (chain.status === "acik" && !chain.currentOwner) actions.push("accept");
  if (chain.status === "islemde" && owner) actions.push("complete");
  if (chain.status !== "acik" && chain.currentOwner && independent) actions.push("approve");
  if (chain.status === "onay_bekliyor" && independent) actions.push("rework");
  if (chain.status !== "onay_bekliyor" && (!chain.currentOwner || owner || manager)) {
    actions.push("transfer");
    if (previousUnitOf(hops)) actions.push("return");
  }
  if (chain.status !== "onay_bekliyor" && manager && chain.intakeActor !== actor.email) actions.push("reject");
  return { actions, waitingFor: actions.some((a) => a === "accept" || a === "complete" || (a === "approve" && chain.status === "onay_bekliyor")) ? null : waiting };
}

function serializeHop(h: HopRow): ChainHopDTO {
  return {
    id: h.id,
    chainReference: h.chainReference,
    hopIndex: h.hopIndex,
    action: h.action as HopAction,
    fromUnitCode: h.fromUnitCode,
    fromUnitName: h.fromUnitCode ? unitLabelOf(h.fromUnitCode) : null,
    toUnitCode: h.toUnitCode,
    toUnitName: h.toUnitCode ? unitLabelOf(h.toUnitCode) : null,
    givenByLabel: h.givenBy ? maskEmail(h.givenBy) : null,
    receivedByLabel: h.receivedBy ? maskEmail(h.receivedBy) : null,
    decision: h.decision,
    reason: h.reason,
    durationSec: h.durationSec,
    createdAt: ms(h.createdAt),
  };
}

/** Yanıtta tam e-posta bulunmaz; kişi yalnız maskeli etiketle ve "bana ait mi" bilgisiyle gösterilir. */
function serializeChain(actor: RequestActor, row: ChainRow, hops: HopRow[], nowMs: number): ProcessChainDTO {
  const closedAt = row.closedAt ? ms(row.closedAt) : null;
  const slaDueAt = row.slaDueAt ? ms(row.slaDueAt) : null;
  const end = closedAt ?? nowMs;
  const { actions, waitingFor } = chainActions(actor, row, hops);
  return {
    reference: row.reference,
    source: "zincir",
    sourceChannel: row.sourceChannel as IntakeChannel,
    callerRef: row.callerRef,
    requestTypeCode: row.requestTypeCode,
    title: row.title,
    location: row.location,
    note: null,
    intakeActorLabel: maskEmail(row.intakeActor),
    currentUnitCode: row.currentUnitCode,
    currentUnitName: unitLabelOf(row.currentUnitCode),
    currentOwnerLabel: row.currentOwner ? maskEmail(row.currentOwner) : null,
    isMine: row.currentOwner === actor.email,
    openedByMe: row.intakeActor === actor.email,
    status: row.status as ChainStatus,
    slaDueAt,
    slaRemainingMin: slaDueAt ? Math.round((slaDueAt - end) / 60_000) : null,
    slaBreached: Boolean(slaDueAt && end > slaDueAt),
    createdAt: ms(row.createdAt),
    updatedAt: ms(row.updatedAt),
    closedAt,
    allowedActions: actions,
    waitingFor,
    visitReference: row.visitReference,
    stepKind: row.stepKind,
    priority: row.priority,
    hops: hops.map(serializeHop),
  };
}

/** Görünürlük veritabanında uygulanır: sayfa numarası değiştirmek başka birimin kaydını açmaz, yoğun kurumda
 *  küçük birimin kaydı başka birimlerin kayıtları arasında kaybolmaz. */
function visibleChains(actor: RequestActor): SQL {
  return sql`(${ownRecord(sql`process_chains.institution`, actor)} AND ${visibleByUnit(actor)})`;
}
function visibleByUnit(actor: RequestActor): SQL {
  if (actor.canSeeAllUnits) return sql`1=1`;
  const units = sql`(SELECT value FROM json_each(${JSON.stringify(actor.unitCodes)}))`;
  return sql`(process_chains.intake_actor=${actor.email} OR process_chains.current_owner=${actor.email} OR process_chains.current_unit_code IN ${units}
    OR EXISTS (SELECT 1 FROM process_chain_hops h WHERE h.chain_reference=process_chains.reference
      AND (h.given_by=${actor.email} OR h.received_by=${actor.email} OR h.from_unit_code IN ${units} OR h.to_unit_code IN ${units})))`;
}
export type ChainFilters = { status?: string | null; channel?: string | null; unitCode?: string | null; reference?: string | null; sinceMs?: number };
function chainWhere(actor: RequestActor, f: ChainFilters): SQL {
  const parts: SQL[] = [visibleChains(actor)];
  const on = (v?: string | null): v is string => !!v && v !== "all";
  if (on(f.status)) parts.push(f.status === "open" ? sql`process_chains.status IN ('acik','islemde','onay_bekliyor')` : sql`process_chains.status=${f.status}`);
  if (on(f.channel)) parts.push(sql`process_chains.source_channel=${f.channel}`);
  if (on(f.unitCode)) parts.push(sql`process_chains.current_unit_code=${f.unitCode}`);
  if (on(f.reference)) parts.push(sql`process_chains.reference=${f.reference}`);
  if (f.sinceMs) parts.push(sql`process_chains.created_at>=${f.sinceMs}`);
  return sql.join(parts, sql` AND `);
}
/** Adımlar tek parametreyle (json_each) okunur; kayıt sayısı D1'in 100 bağlı değişken sınırına takılmaz. */
async function hopsOf(db: Db, references: string[]) {
  const byRef = new Map<string, HopRow[]>();
  if (!references.length) return byRef;
  const rows = await db.select().from(processChainHops)
    .where(sql`${processChainHops.chainReference} IN (SELECT value FROM json_each(${JSON.stringify(references)}))`)
    .orderBy(processChainHops.chainReference, processChainHops.hopIndex);
  for (const h of rows) byRef.set(h.chainReference, [...(byRef.get(h.chainReference) ?? []), h]);
  return byRef;
}
export function pageOf(page: unknown, size: unknown) {
  const p = Number(page), n = Number(size);
  return { page: Number.isSafeInteger(p) && p > 0 && p <= 10_000 ? p : 1, pageSize: Number.isSafeInteger(n) && n > 0 ? Math.min(n, MAX_PAGE_SIZE) : CHAIN_PAGE_SIZE };
}

export async function listChains(db: Db, actor: RequestActor, filters: ChainFilters = {}, range: { limit: number; offset: number } = { limit: CHAIN_PAGE_SIZE, offset: 0 }): Promise<ProcessChainDTO[]> {
  const rows = await db.select().from(processChains).where(chainWhere(actor, filters))
    .orderBy(desc(processChains.createdAt), desc(processChains.reference)).limit(range.limit).offset(range.offset);
  const hops = await hopsOf(db, rows.map((r) => r.reference));
  const nowMs = Date.now();
  return rows.map((r) => serializeChain(actor, r, hops.get(r.reference) ?? [], nowMs));
}
export async function countChains(db: Db, actor: RequestActor, filters: ChainFilters = {}) {
  const [row] = await db.select({ n: sql<number>`count(*)` }).from(processChains).where(chainWhere(actor, filters));
  return Number(row?.n ?? 0);
}

export async function getChainWithHops(db: Db, reference: string) {
  const [chain] = await db.select().from(processChains).where(eq(processChains.reference, reference)).limit(1);
  if (!chain) throw new SecurityError(404, "İzleme zinciri bulunamadı.", "CHAIN_NOT_FOUND");
  const hops = await db.select().from(processChainHops).where(eq(processChainHops.chainReference, reference)).orderBy(processChainHops.hopIndex);
  return { chain, hops };
}

export type Change = {
  chain: ChainRow; hops: HopRow[]; now: Date;
  set: Partial<Pick<ChainRow, "currentUnitCode" | "currentOwner" | "status" | "closedAt">>;
  hop: { action: HopAction; toUnitCode: string; givenBy: string | null; receivedBy: string | null; decision: string | null; reason: string };
  audit: { action: string; detail: string };
  notify?: Statement[];
};
/** Tek yazım yolu: okunan durum hâlâ geçerliyse zincir, adım, bildirim ve denetim kaydı birlikte yazılır. */
export function changeParts(db: Db, actor: RequestActor, c: Change): { statements: Statement[]; audit: AuditEntry } {
  const last = c.hops[c.hops.length - 1];
  const nextIndex = (last?.hopIndex ?? -1) + 1;
  const reference = c.chain.reference;
  const unchanged = sql`SELECT 1 FROM process_chains WHERE reference=${reference} AND status=${c.chain.status} AND current_unit_code=${c.chain.currentUnitCode}
    AND current_owner IS ${c.chain.currentOwner} AND (SELECT COALESCE(MAX(hop_index),-1) FROM process_chain_hops WHERE chain_reference=${reference})=${last?.hopIndex ?? -1}`;
  return {
    statements: [
      ...requireRow(db, unchanged),
      db.update(processChains).set({ ...c.set, updatedAt: c.now }).where(eq(processChains.reference, reference)),
      db.insert(processChainHops).values({
        chainReference: reference, hopIndex: nextIndex, action: c.hop.action,
        fromUnitCode: c.chain.currentUnitCode, toUnitCode: c.hop.toUnitCode,
        givenBy: c.hop.givenBy, receivedBy: c.hop.receivedBy, decision: c.hop.decision, reason: c.hop.reason,
        durationSec: last ? Math.max(0, Math.round((c.now.getTime() - ms(last.createdAt)) / 1000)) : 0,
        createdAt: c.now,
      }),
      ...(c.notify ?? []),
    ],
    audit: { actor: actor.email, action: c.audit.action, resource: reference, detail: `${c.audit.detail}; hop:${nextIndex}` },
  };
}
async function commitChange(db: Db, actor: RequestActor, c: Change) {
  const reference = c.chain.reference;
  try {
    const { statements, audit } = changeParts(db, actor, c);
    await commitWithAudit(db, statements, [audit]);
  } catch (error) {
    if (!isStateConflict(error)) throw error;
    const fresh = await getChainWithHops(db, reference);
    if (c.hop.action === "kabul_edildi" && fresh.chain.currentOwner) throw new SecurityError(409, `Bu işi az önce ${maskEmail(fresh.chain.currentOwner)} kabul etti.`, "ALREADY_ACCEPTED");
    throw new SecurityError(409, "Kayıt bu sırada başka bir işlemle değişti; liste yenilendi, tekrar deneyin.", CLOSED_STATUSES.has(fresh.chain.status) ? "CHAIN_CLOSED" : "CHAIN_CONFLICT");
  }
  const refreshed = await getChainWithHops(db, reference);
  return serializeChain(actor, refreshed.chain, refreshed.hops, Date.now());
}

const chainPath = (reference: string) => `/izleme?kayit=${reference}`;
/** Birime iş düştüğünde bütün etkin üyelere; üye yoksa operasyon yöneticisine haber verilir. */
async function unitNotice(db: Db, actor: RequestActor, unitCode: string, reference: string, title: string, detail: string, key: string, now: Date, roles?: string[]) {
  let to = await unitRecipients(db, unitCode, roles, institutionOf(actor));
  if (!to.length) to = await roleRecipients(db, "operations_manager", institutionOf(actor));
  return notificationStatements(db, to.filter((e) => e !== actor.email), { kind: "task", title, detail, path: chainPath(reference), key }, now);
}
const personNotice = (db: Db, actor: RequestActor, emails: (string | null)[], reference: string, title: string, detail: string, key: string, now: Date) =>
  notificationStatements(db, emails.filter((e): e is string => !!e && e !== actor.email), { kind: "task", title, detail, path: chainPath(reference), key }, now);

export type StepInput = { stepKind: string; title: string; fromUnit: string; toUnit: string; caller: string; location?: string | null; visitReference?: string | null; priority?: string | null; targetMinutes?: number | null; reason: string };
/** Hasta akışı/depo adımını aynı zincir motorunda açan ifadeler; başka yazımlarla aynı işlemde kullanılmak üzere döner. */
export function openStepParts(db: Db, actor: RequestActor, s: StepInput, now: Date): { reference: string; statements: Statement[]; audit: AuditEntry } {
  const reference = makeChainReference();
  return {
    reference,
    statements: [
      db.insert(processChains).values({
        institution: institutionOf(actor), reference, sourceChannel: "Uygulama", callerRef: s.caller, requestTypeCode: s.stepKind, title: s.title, location: s.location ?? null, intakeActor: actor.email,
        currentUnitCode: s.toUnit, currentOwner: null, status: "acik", slaDueAt: s.targetMinutes ? new Date(now.getTime() + s.targetMinutes * 60_000) : null,
        createdAt: now, updatedAt: now, closedAt: null, visitReference: s.visitReference ?? null, stepKind: s.stepKind, priority: s.priority ?? null,
      }),
      db.insert(processChainHops).values({ chainReference: reference, hopIndex: 0, action: "yonlendirildi", fromUnitCode: s.fromUnit, toUnitCode: s.toUnit, givenBy: actor.email, receivedBy: null, decision: null, reason: s.reason, durationSec: 0, createdAt: now }),
    ],
    audit: { actor: actor.email, action: "chain.create", resource: reference, detail: `step:${s.stepKind}; to:${s.toUnit}${s.visitReference ? `; visit:${s.visitReference}` : ""}` },
  };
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

  const maskedTitle = redactTitle(rawTitle);
  const maskedCaller = redactPII(rawCaller).maskedText;
  const maskedLocation = rawLocation ? redactTitle(rawLocation) : null;
  const entryUnit = CHANNEL_ENTRY_POINTS[input.sourceChannel].unitCode;
  const now = new Date();
  const slaDueAt = new Date(now.getTime() + suggestion.slaMinutes * 60_000);
  const reference = makeChainReference();

  await commitWithAudit(
    db,
    [
      db.insert(processChains).values({
        institution: institutionOf(actor),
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
      ...await unitNotice(db, actor, targetUnitCode, reference, `Yeni iş: ${suggestion.requestTypeLabel}`, `${maskedTitle}${maskedLocation ? ` · ${maskedLocation}` : ""}`, `chain:${reference}:1`, now),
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
  return { chain: serializeChain(actor, chain, hops, Date.now()), suggestion };
}

async function openChain(db: Db, actor: RequestActor, reference: string, closedMessage: string) {
  const found = await getChainWithHops(db, reference);
  if (found.chain.institution !== institutionOf(actor)) throw new SecurityError(404, "İzleme zinciri bulunamadı.", "CHAIN_NOT_FOUND");
  requireUnitAccess(actor, found.chain.currentUnitCode);
  if (CLOSED_STATUSES.has(found.chain.status)) throw new SecurityError(409, closedMessage, "CHAIN_CLOSED");
  if (found.chain.stepKind) throw new SecurityError(409, found.chain.stepKind === "depo" ? "Bu istek Depo ekranından yürütülür." : "Bu adım Hasta akışı ekranından yürütülür.", "STEP_MANAGED");
  return found;
}

export async function acceptChain(db: Db, actor: RequestActor, reference: string) {
  const { chain, hops } = await openChain(db, actor, reference, "Kapanmış süreç kabul edilemez.");
  if (chain.currentOwner) throw new SecurityError(409, `Bu işi ${maskEmail(chain.currentOwner)} zaten kabul etmiş.`, "ALREADY_ACCEPTED");
  const now = new Date(), last = hops[hops.length - 1];
  return commitChange(db, actor, {
    chain, hops, now,
    set: { currentOwner: actor.email, status: "islemde" },
    hop: { action: "kabul_edildi", toUnitCode: chain.currentUnitCode, givenBy: last?.givenBy ?? chain.intakeActor, receivedBy: actor.email, decision: null, reason: "Birim görevlisi işi teslim aldı." },
    audit: { action: "chain.accept", detail: `unit:${chain.currentUnitCode}` },
    notify: personNotice(db, actor, [chain.intakeActor], reference, "Kaydınız kabul edildi", `${unitLabelOf(chain.currentUnitCode)} · ${chain.title}`, `chain:${reference}:${hops.length}`, now),
  });
}

/** İşi üstlenen kişi "iş bitti" der; kayıt kapanmaz, bağımsız onaya düşer. */
export async function completeChain(db: Db, actor: RequestActor, reference: string, input: { reason?: unknown }) {
  const { chain, hops } = await openChain(db, actor, reference, "Bu süreç zaten kapanmış.");
  if (!chain.currentOwner || chain.status === "acik") throw new SecurityError(409, "Kabul edilmemiş iş kapatılamaz.", "NOT_ACCEPTED");
  if (chain.currentOwner !== actor.email) throw new SecurityError(403, "İşi yalnız üstlenen kişi bitirebilir.", "NOT_OWNER");
  if (chain.status === "onay_bekliyor") throw new SecurityError(409, "İş zaten bağımsız onay bekliyor.", "AWAITING_APPROVAL");
  const reason = input.reason ? redactForDisplay(cleanText(input.reason, "Kapanış notu", 2, 300)) : "İş bitti; bağımsız onaya gönderildi.";
  const now = new Date();
  // Birimde işe karışmamış yetkili yoksa onay operasyon yöneticisine düşer.
  const involved = new Set([chain.intakeActor, actor.email, ...hops.filter((h) => h.action !== "onaylandi" && h.action !== "geri_gonderildi").flatMap((h) => [h.givenBy, h.receivedBy])]);
  const unitApprovers = (await unitRecipients(db, chain.currentUnitCode, ["unit_manager", "clinician"], institutionOf(actor))).filter((e) => !involved.has(e));
  const approvers = unitApprovers.length ? unitApprovers : await roleRecipients(db, "operations_manager", institutionOf(actor));
  return commitChange(db, actor, {
    chain, hops, now,
    set: { status: "onay_bekliyor" },
    hop: { action: "is_bitti", toUnitCode: chain.currentUnitCode, givenBy: actor.email, receivedBy: null, decision: null, reason },
    audit: { action: "chain.work_done", detail: `unit:${chain.currentUnitCode}` },
    notify: personNotice(db, actor, approvers, reference, "Onayınız bekleniyor", `${unitLabelOf(chain.currentUnitCode)} · ${chain.title}`, `chain:${reference}:${hops.length}`, now),
  });
}

function requireIndependentApprover(actor: RequestActor, chain: ChainRow, hops: HopRow[]) {
  if (!APPROVER_ROLES.has(actor.role)) throw new SecurityError(403, "Onay yetkisi yalnız yönetici veya yetkili klinik roldedir.", "APPROVAL_ROLE_REQUIRED");
  if (workedOn(chain, hops, actor.email)) {
    throw new SecurityError(403, "Görevler ayrılığı: kaydı açan, yönlendiren, üstlenen veya daha önce üzerinde çalışan kişi bu işi onaylayamaz.", "SOD_SELF_APPROVAL_BLOCKED");
  }
}

/** Bağımsız onay. Onay bekleyen işte kaydı kapatır; süren işte ara onaydır, kapanış onayının yerine geçmez. */
export async function approveChain(db: Db, actor: RequestActor, reference: string, input: { reason?: unknown; nextUnitCode?: unknown }) {
  if (!APPROVER_ROLES.has(actor.role)) throw new SecurityError(403, "Onay yetkisi yalnız yönetici veya yetkili klinik roldedir.", "APPROVAL_ROLE_REQUIRED");
  const { chain, hops } = await openChain(db, actor, reference, "Kapanmış süreç onaylanamaz.");
  requireIndependentApprover(actor, chain, hops);
  if (!chain.currentOwner || chain.status === "acik") throw new SecurityError(409, "Kabul edilmemiş iş onaylanamaz.", "NOT_ACCEPTED");
  // Onay düğmesine basılırken iş başka onaylayan tarafından geri gönderilmiş olabilir; geri dönen iş ara onay almaz.
  if (hops.at(-1)?.action === "geri_gonderildi") throw new SecurityError(409, "İş eksik gerekçesiyle geri gönderildi; görevli yeniden tamamlayınca onaylanır.", "SENT_BACK");
  if (approvedThisStage(hops, actor.email)) throw new SecurityError(409, "Bu aşama için onayınız zaten kayıtlı.", "ALREADY_APPROVED");
  let nextUnit: string | null = null;
  if (typeof input.nextUnitCode === "string" && input.nextUnitCode.trim()) {
    nextUnit = input.nextUnitCode.trim().toUpperCase();
    if (!unitExists(nextUnit)) throw new SecurityError(400, "Geçersiz hedef birim kodu.", "INVALID_UNIT");
    if (nextUnit === chain.currentUnitCode) nextUnit = null;
  }
  const closes = !nextUnit && chain.status === "onay_bekliyor";
  const reason = input.reason ? redactForDisplay(cleanText(input.reason, "Onay notu", 2, 300)) : "Bağımsız yetkili onayı verildi.";
  const now = new Date(), target = nextUnit ?? chain.currentUnitCode;
  return commitChange(db, actor, {
    chain, hops, now,
    set: nextUnit ? { currentUnitCode: nextUnit, currentOwner: null, status: "acik" } : closes ? { status: "tamamlandi", closedAt: now } : {},
    hop: { action: closes ? "tamamlandi" : "onaylandi", toUnitCode: target, givenBy: actor.email, receivedBy: nextUnit ? null : chain.currentOwner, decision: "approved", reason },
    audit: { action: closes ? "chain.complete" : "chain.approve", detail: `from:${chain.currentUnitCode}; to:${target}` },
    notify: nextUnit
      ? await unitNotice(db, actor, nextUnit, reference, "Biriminize iş iletildi", chain.title, `chain:${reference}:${hops.length}`, now)
      : personNotice(db, actor, [chain.currentOwner, ...(closes ? [chain.intakeActor] : [])], reference, closes ? "İş onaylandı ve kapandı" : "Ara onay verildi", chain.title, `chain:${reference}:${hops.length}`, now),
  });
}

/** Onaylayan "eksik var" der: iş aynı görevliye gerekçeyle döner. */
export async function reworkChain(db: Db, actor: RequestActor, reference: string, input: { reason?: unknown }) {
  const { chain, hops } = await openChain(db, actor, reference, "Kapanmış süreç geri gönderilemez.");
  requireIndependentApprover(actor, chain, hops);
  if (chain.status !== "onay_bekliyor") throw new SecurityError(409, "Yalnız onay bekleyen iş geri gönderilebilir.", "NOT_AWAITING_APPROVAL");
  const reason = redactForDisplay(cleanText(input.reason, "Eksik açıklaması", 5, 400));
  const now = new Date();
  return commitChange(db, actor, {
    chain, hops, now,
    set: { status: "islemde" },
    hop: { action: "geri_gonderildi", toUnitCode: chain.currentUnitCode, givenBy: actor.email, receivedBy: chain.currentOwner, decision: "rework", reason },
    audit: { action: "chain.rework", detail: `unit:${chain.currentUnitCode}` },
    notify: personNotice(db, actor, [chain.currentOwner], reference, "Eksik var: iş size geri geldi", `${chain.title} · ${reason}`, `chain:${reference}:${hops.length}`, now),
  });
}

function requireMover(actor: RequestActor, chain: ChainRow) {
  if (chain.status === "onay_bekliyor") throw new SecurityError(409, "İş onay bekliyor; önce onaylanmalı ya da eksik gerekçesiyle geri gönderilmeli.", "AWAITING_APPROVAL");
  if (chain.currentOwner && chain.currentOwner !== actor.email && !MANAGER_ROLES.has(actor.role)) {
    throw new SecurityError(403, "Üstlenilmiş işi yalnız üstlenen kişi veya birim sorumlusu gönderebilir.", "NOT_OWNER");
  }
}

/** Gerekçeli iade (önceki birime) veya nihai ret. Nihai ret yalnız yöneticinindir ve kaydı açan kişi veremez. */
export async function rejectChain(db: Db, actor: RequestActor, reference: string, input: { reason?: unknown; returnToPrevious?: unknown }) {
  const { chain, hops } = await openChain(db, actor, reference, "Kapanmış süreç reddedilemez.");
  const reason = redactForDisplay(cleanText(input.reason, "Ret gerekçesi", 5, 400));
  requireMover(actor, chain);
  const now = new Date();
  if (input.returnToPrevious === true) {
    const previous = previousUnitOf(hops);
    if (!previous) throw new SecurityError(409, "İade edilecek önceki birim yok; başka birime aktarın veya birim sorumlusu reddetsin.", "NO_PREVIOUS_UNIT");
    return commitChange(db, actor, {
      chain, hops, now,
      set: { currentUnitCode: previous, currentOwner: null, status: "acik" },
      hop: { action: "reddedildi", toUnitCode: previous, givenBy: actor.email, receivedBy: null, decision: "returned", reason },
      audit: { action: "chain.return", detail: `from:${chain.currentUnitCode}; to:${previous}` },
      notify: await unitNotice(db, actor, previous, reference, `İade edildi: ${unitLabelOf(chain.currentUnitCode)}`, `${chain.title} · ${reason}`, `chain:${reference}:${hops.length}`, now),
    });
  }
  if (!MANAGER_ROLES.has(actor.role)) throw new SecurityError(403, "Kaydı reddederek kapatma yetkisi birim sorumlusu veya operasyon yöneticisindedir.", "MANAGER_REQUIRED");
  if (chain.intakeActor === actor.email) throw new SecurityError(403, "Kaydı açan kişi kendi kaydını reddederek kapatamaz.", "SOD_SELF_REJECT_BLOCKED");
  return commitChange(db, actor, {
    chain, hops, now,
    set: { currentOwner: null, status: "reddedildi", closedAt: now },
    hop: { action: "reddedildi", toUnitCode: chain.currentUnitCode, givenBy: actor.email, receivedBy: null, decision: "rejected", reason },
    audit: { action: "chain.reject", detail: `unit:${chain.currentUnitCode}` },
    notify: personNotice(db, actor, [chain.intakeActor, chain.currentOwner], reference, "Kaydınız reddedildi", `${chain.title} · ${reason}`, `chain:${reference}:${hops.length}`, now),
  });
}

export async function transferChain(db: Db, actor: RequestActor, reference: string, input: { nextUnitCode?: unknown; reason?: unknown }) {
  const { chain, hops } = await openChain(db, actor, reference, "Kapanmış süreç aktarılamaz.");
  const nextUnitCode = typeof input.nextUnitCode === "string" ? input.nextUnitCode.trim().toUpperCase() : "";
  if (!nextUnitCode || !unitExists(nextUnitCode)) throw new SecurityError(400, "Geçerli bir hedef birim seçin.", "INVALID_UNIT");
  if (nextUnitCode === chain.currentUnitCode) throw new SecurityError(400, "Süreç zaten seçili birimde.", "SAME_UNIT");
  const reason = redactForDisplay(cleanText(input.reason, "Aktarım gerekçesi", 5, 400));
  requireMover(actor, chain);
  const now = new Date();
  return commitChange(db, actor, {
    chain, hops, now,
    set: { currentUnitCode: nextUnitCode, currentOwner: null, status: "acik" },
    hop: { action: "aktarildi", toUnitCode: nextUnitCode, givenBy: actor.email, receivedBy: null, decision: "transferred", reason },
    audit: { action: "chain.transfer", detail: `from:${chain.currentUnitCode}; to:${nextUnitCode}` },
    notify: await unitNotice(db, actor, nextUnitCode, reference, `Biriminize iş aktarıldı: ${unitLabelOf(chain.currentUnitCode)}`, `${chain.title} · ${reason}`, `chain:${reference}:${hops.length}`, now),
  });
}
