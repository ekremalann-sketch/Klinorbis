// Depo: birim isteği → depo onayı → çıkış → birimin teslim alması. İsteğin durumu ve adımları süreç zinciri kaydındadır;
// burada yalnız malzeme kartı, parti/miat bazında stok ve hareket defteri tutulur.
//  - Çıkışta miadı en yakın, süresi geçmemiş parti kullanılır; stok eksiye düşemez (veritabanı CHECK koşulu).
//  - İsteyen kendi isteğini onaylayamaz ve çıkışını yapamaz; çıkışı yapan teslim alamaz.
//  - Min/maks ve miat uyarı günü kurumun girdiği değerdir; girilmemişse uyarı üretilmez (süresi geçmiş parti hariç).
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { getDb } from "../db";
import { flowSettings, processChains, stockItems, stockLots, stockMovements, stockRequests } from "../db/schema";
import { commitAllWithAudit, requireRow } from "./audit";
import { changeParts, getChainWithHops, openStepParts, type Change } from "./chain-tracker";
import { coordAdminRecipients, coordUnitRecipients } from "./hospital-coordination";
import { unitLabelOf } from "./guided-intake";
import { notificationStatements } from "./notifications";
import { atomically, FLOW_TENANT, flowWriteScope, visitReadScope } from "./patient-visits";
import { maskEmail, redactForDisplay, redactPII } from "./privacy";
import { cleanText, SecurityError, type RequestActor } from "./security";
import { unitExists } from "./unit-directory";

type Db = ReturnType<typeof getDb>;
type Statement = Parameters<typeof commitAllWithAudit>[1][number];
export const STORE_UNITS = ["SAT", "ECZ", "MSS", "CMS"];
const DAY = 86_400_000;
const fail = (status: number, message: string, code: string): never => { throw new SecurityError(status, message, code); };
const admin = (a: RequestActor) => a.role === "operations_manager";
const member = (a: RequestActor, unit: string) => admin(a) || a.unitCodes.includes(unit);
const storeManager = (a: RequestActor, unit: string) => admin(a) || (a.role === "unit_manager" && a.unitCodes.includes(unit));
const today = (now = Date.now()) => new Date(now + 3 * 3_600_000).toISOString().slice(0, 10);
const whole = (value: unknown, label: string, min: number, max: number) => { const n = Number(value); if (!Number.isInteger(n) || n < min || n > max) fail(422, `${label} ${min} ile ${max} arasında tam sayı olmalı.`, "INVALID_QUANTITY"); return n; };
const optional = (value: unknown, label: string) => (value === null || value === undefined || value === "" ? null : whole(value, label, 0, 1_000_000));

async function itemOf(db: Db, code: unknown) {
  const [item] = await db.select().from(stockItems).where(eq(stockItems.code, String(code ?? "").toUpperCase())).limit(1);
  return item?.active ? item : fail(404, "Malzeme bulunamadı.", "ITEM_NOT_FOUND");
}
async function notice(db: Db, actor: RequestActor, units: string[], extra: string[], title: string, detail: string, key: string, reference: string, now: Date): Promise<Statement[]> {
  const to = [...extra];
  for (const unit of units) { const own = await coordUnitRecipients(FLOW_TENANT, unit); to.push(...(own.length ? own : await coordAdminRecipients(FLOW_TENANT))); }
  return notificationStatements(db, [...new Set(to)].filter((e) => e !== actor.email), { kind: "task", title, detail, path: reference ? `/depo?istek=${reference}` : "/depo", key }, now);
}

export async function saveItem(db: Db, actor: RequestActor, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const code = String(input.code ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9-]{2,23}$/.test(code)) fail(422, "Malzeme kodu 3-24 karakter; harf, rakam ve tire olabilir.", "INVALID_CODE");
  const storeUnit = String(input.storeUnit ?? "").toUpperCase();
  if (!STORE_UNITS.includes(storeUnit)) fail(422, "Deponun bağlı olduğu birimi seçin.", "INVALID_UNIT");
  if (!storeManager(actor, storeUnit)) fail(403, "Malzeme kartını deponun birim sorumlusu veya operasyon yöneticisi açar.", "STORE_MANAGER_REQUIRED");
  const name = redactPII(cleanText(input.name, "Malzeme adı", 2, 80)).maskedText, unitLabel = cleanText(input.unitLabel, "Ölçü birimi", 1, 20);
  const minQty = optional(input.minQty, "En az stok"), maxQty = optional(input.maxQty, "En çok stok");
  if (minQty !== null && maxQty !== null && maxQty < minQty) fail(422, "En çok stok, en az stoktan küçük olamaz.", "INVALID_LIMITS");
  return atomically(async () => {
    const [before] = await db.select().from(stockItems).where(eq(stockItems.code, code)).limit(1);
    if (before && !storeManager(actor, before.storeUnit)) fail(403, "Bu malzeme başka deponun sorumluluğunda.", "STORE_MANAGER_REQUIRED");
    if (before && Number(input.version) !== before.version) fail(409, "Malzeme kartı değişti veya bu kod kullanılıyor; listeyi yenileyin.", "ITEM_CONFLICT");
    if (before && before.storeUnit !== storeUnit) fail(409, "Stoku olan malzemenin deposu değiştirilemez.", "STORE_FIXED");
    const now = new Date(), value = { name, unitLabel, storeUnit, minQty, maxQty, updatedAt: now };
    await commitAllWithAudit(db, before
      ? [...requireRow(db, sql`SELECT 1 FROM stock_items WHERE code=${code} AND version=${before.version}`), db.update(stockItems).set({ ...value, version: before.version + 1 }).where(eq(stockItems.code, code))]
      : [db.insert(stockItems).values({ code, ...value, createdBy: actor.email })],
    [{ actor: actor.email, action: before ? "stock.item_update" : "stock.item_create", resource: `stock:${code}`, detail: `min:${minQty ?? "-"}; maks:${maxQty ?? "-"}` }]);
    return { code };
  });
}

/** Depoya giriş. key, düğmeye iki kez basılmasının ikinci bir giriş yaratmasını engeller. */
export async function receiveStock(db: Db, actor: RequestActor, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const key = String(input.key ?? "");
  if (!/^[a-f0-9-]{16,40}$/i.test(key)) fail(422, "İşlem anahtarı gerekli; sayfayı yenileyin.", "KEY_REQUIRED");
  const lot = cleanText(input.lot, "Parti numarası", 1, 40).toUpperCase(), qty = whole(input.qty, "Miktar", 1, 1_000_000);
  const expiresOn = input.expiresOn ? String(input.expiresOn) : null;
  if (expiresOn && (!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn) || Number.isNaN(Date.parse(expiresOn)))) fail(422, "Miat tarihini gün, ay ve yıl olarak girin.", "INVALID_DATE");
  if (expiresOn && expiresOn < today()) fail(422, "Miadı geçmiş malzeme depoya alınamaz.", "EXPIRED");
  return atomically(async () => {
    const item = await itemOf(db, input.itemCode);
    if (!member(actor, item.storeUnit)) fail(403, "Depo girişini deponun personeli yapar.", "STORE_UNIT_REQUIRED");
    const reference = `GRS-${key}`;
    const [done] = await db.select({ id: stockMovements.id }).from(stockMovements).where(eq(stockMovements.reference, reference)).limit(1);
    if (done) return { code: item.code, duplicate: true };
    const [same] = await db.select().from(stockLots).where(and(eq(stockLots.itemCode, item.code), eq(stockLots.lot, lot))).limit(1);
    if (same && same.expiresOn !== expiresOn) fail(409, `Bu parti farklı miat ile kayıtlı (${same.expiresOn ?? "miatsız"}).`, "LOT_MISMATCH");
    const now = new Date();
    await commitAllWithAudit(db, [
      ...requireRow(db, sql`SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM stock_movements WHERE reference=${reference})`),
      db.insert(stockLots).values({ itemCode: item.code, lot, expiresOn, qty }).onConflictDoUpdate({ target: [stockLots.itemCode, stockLots.lot], set: { qty: sql`${stockLots.qty}+${qty}` } }),
      db.insert(stockMovements).values({ itemCode: item.code, lot, kind: "giris", qty, reference, actor: actor.email, at: now }),
    ], [{ actor: actor.email, action: "stock.receive", resource: `stock:${item.code}`, detail: `lot:${lot}; qty:${qty}` }]);
    return { code: item.code };
  });
}

export async function requestStock(db: Db, actor: RequestActor, input: Record<string, unknown>) {
  await flowWriteScope(db, actor);
  const qty = whole(input.qty, "Miktar", 1, 100_000), unit = String(input.unit ?? actor.unitCodes[0] ?? "").toUpperCase();
  if (!unitExists(unit) || !member(actor, unit)) fail(403, "Yalnız kendi biriminiz adına istek açabilirsiniz.", "UNIT_ACCESS_DENIED");
  return atomically(async () => {
    const item = await itemOf(db, input.itemCode);
    if (unit === item.storeUnit) fail(422, "Depo kendi biriminden istek açamaz.", "SAME_UNIT");
    const [open] = await db.select({ reference: stockRequests.chainReference }).from(stockRequests).innerJoin(processChains, eq(processChains.reference, stockRequests.chainReference))
      .where(sql`stock_requests.item_code=${item.code} AND stock_requests.requester_unit=${unit} AND process_chains.status IN ('acik','islemde','onay_bekliyor')`).limit(1);
    if (open) fail(409, `Biriminizin bu malzeme için açık isteği var (${open.reference}).`, "REQUEST_ALREADY_OPEN");
    const now = new Date(), [setting] = await db.select().from(flowSettings).where(eq(flowSettings.stepKind, "depo")).limit(1);
    const step = openStepParts(db, actor, { stepKind: "depo", title: `Depo isteği · ${item.name}`, fromUnit: unit, toUnit: item.storeUnit, caller: `${qty} ${item.unitLabel}`, location: unitLabelOf(unit), targetMinutes: setting?.targetMinutes ?? null, reason: `${qty} ${item.unitLabel} istendi.` }, now);
    await commitAllWithAudit(db, [
      ...requireRow(db, sql`SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM stock_requests r JOIN process_chains c ON c.reference=r.chain_reference WHERE r.item_code=${item.code} AND r.requester_unit=${unit} AND c.status IN ('acik','islemde','onay_bekliyor'))`),
      ...step.statements,
      db.insert(stockRequests).values({ chainReference: step.reference, itemCode: item.code, qty, requesterUnit: unit, createdAt: now }),
      ...await notice(db, actor, [item.storeUnit], [], "Depo isteği onay bekliyor", `${item.name} · ${qty} ${item.unitLabel} · ${unitLabelOf(unit)}`, `stock:${step.reference}:0`, step.reference, now),
    ], [step.audit]);
    return { reference: step.reference };
  });
}

async function load(db: Db, reference: string) {
  const [request] = await db.select().from(stockRequests).where(eq(stockRequests.chainReference, reference)).limit(1);
  if (!request) return fail(404, "Depo isteği bulunamadı.", "REQUEST_NOT_FOUND");
  const [item] = await db.select().from(stockItems).where(eq(stockItems.code, request.itemCode)).limit(1);
  return { request, item, ...await getChainWithHops(db, reference) };
}
type Loaded = Awaited<ReturnType<typeof load>>;
function move(db: Db, actor: RequestActor, l: Loaded, now: Date, set: Change["set"], action: Change["hop"]["action"], toUnitCode: string, reason: string, audit: string, decision: string | null = null) {
  return changeParts(db, actor, { chain: l.chain, hops: l.hops, now, set, hop: { action, toUnitCode, givenBy: actor.email, receivedBy: null, decision, reason }, audit: { action: audit, detail: `item:${l.item.code}; qty:${l.request.qty}` } });
}

export async function decideRequest(db: Db, actor: RequestActor, reference: string, approve: boolean, rawReason: unknown) {
  await flowWriteScope(db, actor);
  const reason = approve ? "Depo isteği onayladı." : redactForDisplay(cleanText(rawReason, "Ret gerekçesi", 5, 300));
  return atomically(async () => {
    const l = await load(db, reference);
    if (!storeManager(actor, l.item.storeUnit)) fail(403, "İsteği deponun birim sorumlusu onaylar veya reddeder.", "STORE_MANAGER_REQUIRED");
    if (l.chain.intakeActor === actor.email) fail(403, "Kendi isteğinizi onaylayamazsınız.", "SOD_SELF_APPROVAL_BLOCKED");
    if (l.chain.status !== "acik") fail(409, "İstek zaten yanıtlanmış.", "REQUEST_STATE");
    const now = new Date(), part = move(db, actor, l, now, approve ? { status: "islemde" } : { status: "reddedildi", closedAt: now }, approve ? "onaylandi" : "reddedildi", l.item.storeUnit, reason, approve ? "stock.approve" : "stock.reject", approve ? "approved" : "rejected");
    await commitAllWithAudit(db, [...part.statements, ...(approve ? [db.update(stockRequests).set({ approvedBy: actor.email }).where(eq(stockRequests.chainReference, reference))] : []),
      ...await notice(db, actor, approve ? [l.item.storeUnit] : [], [l.chain.intakeActor], approve ? "Depo isteği onaylandı" : "Depo isteği reddedildi", `${l.item.name} · ${reason}`, `stock:${reference}:${l.hops.length}`, reference, now)], [part.audit]);
    return { reference };
  });
}

export async function issueRequest(db: Db, actor: RequestActor, reference: string) {
  await flowWriteScope(db, actor);
  return atomically(async () => {
    const l = await load(db, reference);
    if (!member(actor, l.item.storeUnit)) fail(403, "Çıkışı deponun personeli yapar.", "STORE_UNIT_REQUIRED");
    if (l.chain.status !== "islemde") fail(409, l.chain.status === "acik" ? "İstek henüz onaylanmadı." : "Bu isteğin çıkışı yapılmış veya istek kapanmış.", "REQUEST_STATE");
    if (l.chain.intakeActor === actor.email) fail(403, "İsteği açan kişi çıkışı yapamaz.", "SOD_SELF_ISSUE_BLOCKED");
    const now = new Date(), day = today(now.getTime());
    const lots = await db.select().from(stockLots).where(sql`item_code=${l.item.code} AND qty>0 AND (expires_on IS NULL OR expires_on>=${day})`).orderBy(sql`expires_on IS NULL`, asc(stockLots.expiresOn), asc(stockLots.id));
    let left = l.request.qty; const used: { id: number; lot: string; qty: number }[] = [];
    for (const lot of lots) { if (!left) break; const take = Math.min(left, lot.qty); used.push({ id: lot.id, lot: lot.lot, qty: take }); left -= take; }
    if (left) fail(409, `Stok yetersiz: istenen ${l.request.qty}, kullanılabilir ${l.request.qty - left} ${l.item.unitLabel}.`, "INSUFFICIENT_STOCK");
    const part = move(db, actor, l, now, { status: "onay_bekliyor", currentUnitCode: l.request.requesterUnit, currentOwner: actor.email }, "is_bitti", l.request.requesterUnit, `Depodan çıktı: ${used.map((u) => `${u.lot} × ${u.qty}`).join(", ")}. Birimin teslim alması bekleniyor.`, "stock.issue");
    const remaining = lots.reduce((n, x) => n + x.qty, 0) - l.request.qty;
    await commitAllWithAudit(db, [
      ...part.statements,
      // Miktar CHECK (qty >= 0) ile korunur: aynı partiyi iki istek aynı anda tüketirse ikincisi geri alınır ve yeniden hesaplanır.
      ...used.flatMap((u) => [db.update(stockLots).set({ qty: sql`${stockLots.qty}-${u.qty}` }).where(eq(stockLots.id, u.id)), db.insert(stockMovements).values({ itemCode: l.item.code, lot: u.lot, kind: "cikis", qty: -u.qty, reference, actor: actor.email, at: now })]),
      db.update(stockRequests).set({ issuedBy: actor.email }).where(eq(stockRequests.chainReference, reference)),
      ...await notice(db, actor, [l.request.requesterUnit], [l.chain.intakeActor], "Malzeme yolda: teslim alın", `${l.item.name} · ${l.request.qty} ${l.item.unitLabel}`, `stock:${reference}:${l.hops.length}`, reference, now),
      ...(l.item.minQty !== null && remaining <= l.item.minQty ? await notice(db, actor, [l.item.storeUnit], [], "Stok en az düzeyin altında", `${l.item.name} · kalan ${remaining} ${l.item.unitLabel} (en az ${l.item.minQty})`, `stock-min:${l.item.code}:${day}`, "", now) : []),
    ], [part.audit]);
    return { reference, lots: used.map(({ lot, qty }) => ({ lot, qty })) };
  });
}

/** Birim teslim alır; eksik/yanlış geldiyse çıkış partilere geri işlenir ve istek depoya döner. */
export async function confirmReceipt(db: Db, actor: RequestActor, reference: string, ok: boolean, rawReason: unknown) {
  await flowWriteScope(db, actor);
  const reason = ok ? "Birim malzemeyi teslim aldı." : redactForDisplay(cleanText(rawReason, "Eksik veya yanlışın açıklaması", 5, 300));
  return atomically(async () => {
    const l = await load(db, reference);
    if (!member(actor, l.request.requesterUnit)) fail(403, "Teslimi isteyen birimin personeli onaylar.", "UNIT_ACCESS_DENIED");
    if (l.chain.status !== "onay_bekliyor") fail(409, "Teslim bekleyen bir çıkış yok.", "REQUEST_STATE");
    if (l.request.issuedBy === actor.email) fail(403, "Çıkışı yapan kişi teslim alamaz.", "SOD_SELF_RECEIPT_BLOCKED");
    const now = new Date(), part = ok ? move(db, actor, l, now, { status: "tamamlandi", closedAt: now }, "tamamlandi", l.request.requesterUnit, reason, "stock.received", "approved")
      : move(db, actor, l, now, { status: "islemde", currentUnitCode: l.item.storeUnit, currentOwner: null }, "geri_gonderildi", l.item.storeUnit, reason, "stock.returned", "rework");
    const balance = ok ? [] : (await db.select({ lot: stockMovements.lot, qty: sql<number>`SUM(qty)` }).from(stockMovements).where(eq(stockMovements.reference, reference)).groupBy(stockMovements.lot)).filter((r) => Number(r.qty) < 0);
    await commitAllWithAudit(db, [
      ...part.statements,
      ...balance.flatMap((r) => [db.update(stockLots).set({ qty: sql`${stockLots.qty}+${-Number(r.qty)}` }).where(and(eq(stockLots.itemCode, l.item.code), eq(stockLots.lot, r.lot))), db.insert(stockMovements).values({ itemCode: l.item.code, lot: r.lot, kind: "iade", qty: -Number(r.qty), reference, actor: actor.email, at: now })]),
      ...(ok ? [] : [db.update(stockRequests).set({ issuedBy: null }).where(eq(stockRequests.chainReference, reference))]),
      ...await notice(db, actor, ok ? [] : [l.item.storeUnit], [l.request.issuedBy ?? "", l.chain.intakeActor].filter(Boolean), ok ? "Malzeme teslim alındı" : "Malzeme eksik/yanlış: depoya döndü", `${l.item.name} · ${reason}`, `stock:${reference}:${l.hops.length}`, reference, now),
    ], [part.audit]);
    return { reference };
  });
}

const STATUS: Record<string, string> = { acik: "Depo onayı bekliyor", islemde: "Onaylandı, çıkış bekliyor", onay_bekliyor: "Yolda, teslim alınacak", tamamlandi: "Teslim alındı", reddedildi: "Reddedildi" };
export async function stockBoard(db: Db, actor: RequestActor, reference?: string | null) {
  await visitReadScope(actor);
  const day = today(), readOnly = ["privacy_officer", "security_officer"].includes(actor.role);
  const [setting] = await db.select().from(flowSettings).where(eq(flowSettings.stepKind, "stok-miat")).limit(1);
  const warnDays = setting?.targetMinutes ?? null, limit = warnDays === null ? null : today(Date.now() + warnDays * DAY);
  const items = await db.select().from(stockItems).where(eq(stockItems.active, true)).orderBy(stockItems.name).limit(500);
  const lots = await db.select().from(stockLots).where(sql`qty>0`).orderBy(sql`expires_on IS NULL`, asc(stockLots.expiresOn));
  const units = sql`(SELECT value FROM json_each(${JSON.stringify(actor.unitCodes)}))`;
  const scope = actor.canSeeAllUnits ? sql`1=1` : sql`(stock_requests.requester_unit IN ${units} OR stock_items.store_unit IN ${units})`;
  const rows = await db.select({ request: stockRequests, item: stockItems, chain: processChains }).from(stockRequests)
    .innerJoin(processChains, eq(processChains.reference, stockRequests.chainReference)).innerJoin(stockItems, eq(stockItems.code, stockRequests.itemCode))
    .where(reference ? sql`${scope} AND stock_requests.chain_reference=${reference}` : scope).orderBy(sql`process_chains.status IN ('tamamlandi','reddedildi')`, desc(stockRequests.createdAt)).limit(100);
  const refs = JSON.stringify(rows.map((r) => r.request.chainReference));
  const { processChainHops } = await import("../db/schema");
  const hops = rows.length ? await db.select().from(processChainHops).where(sql`chain_reference IN (SELECT value FROM json_each(${refs}))`).orderBy(processChainHops.chainReference, processChainHops.hopIndex) : [];
  return {
    actor: { unitCodes: actor.unitCodes, canRequest: !readOnly, stores: readOnly ? [] : STORE_UNITS.filter((u) => member(actor, u)), managedStores: readOnly ? [] : STORE_UNITS.filter((u) => storeManager(actor, u)) }, warnDays,
    stores: STORE_UNITS.map((u) => ({ code: u, name: unitLabelOf(u) })), units: actor.unitCodes.map((u) => ({ code: u, name: unitLabelOf(u) })),
    items: items.map((i) => {
      const own = lots.filter((x) => x.itemCode === i.code), usable = own.filter((x) => !x.expiresOn || x.expiresOn >= day), total = usable.reduce((n, x) => n + x.qty, 0);
      return { code: i.code, name: i.name, unitLabel: i.unitLabel, storeUnit: i.storeUnit, storeName: unitLabelOf(i.storeUnit), minQty: i.minQty, maxQty: i.maxQty, version: i.version, total,
        expired: own.filter((x) => x.expiresOn && x.expiresOn < day).reduce((n, x) => n + x.qty, 0), expiring: limit ? usable.filter((x) => x.expiresOn && x.expiresOn <= limit).reduce((n, x) => n + x.qty, 0) : 0,
        belowMin: i.minQty !== null && total <= i.minQty, aboveMax: i.maxQty !== null && total > i.maxQty,
        lots: actor.canSeeAllUnits || member(actor, i.storeUnit) ? own.map((x) => ({ lot: x.lot, expiresOn: x.expiresOn, qty: x.qty })) : [] };
    }),
    requests: rows.map(({ request: r, item, chain: c }) => ({
      reference: r.chainReference, itemName: item.name, qty: r.qty, unitLabel: item.unitLabel, requesterUnit: unitLabelOf(r.requesterUnit), storeName: unitLabelOf(item.storeUnit), requester: maskEmail(c.intakeActor), status: c.status, statusText: STATUS[c.status] ?? c.status, createdAt: r.createdAt.getTime(),
      canDecide: !readOnly && c.status === "acik" && storeManager(actor, item.storeUnit) && c.intakeActor !== actor.email, canIssue: !readOnly && c.status === "islemde" && member(actor, item.storeUnit) && c.intakeActor !== actor.email,
      canReceive: !readOnly && c.status === "onay_bekliyor" && member(actor, r.requesterUnit) && r.issuedBy !== actor.email,
      steps: hops.filter((h) => h.chainReference === r.chainReference).map((h) => ({ at: h.createdAt.getTime(), who: h.givenBy ? maskEmail(h.givenBy) : null, text: h.reason ?? "" })),
    })),
  };
}
