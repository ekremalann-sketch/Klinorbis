// Tek iş görünümü: /izleme zincirleri ile İşlerim ekranından açılan birim talepleri aynı listede gösterilir.
// Her kaydın tek kaynağı vardır (zincir ya da talep); burada kopya kayıt oluşturulmaz, yalnız ortak biçimde okunur.
import { sql, type SQL } from "drizzle-orm";
import type { getDb } from "../db";
import { countChains, listChains, type ChainFilters, type ChainHopDTO, type ChainStatus, type HopAction, type ProcessChainDTO } from "./chain-tracker";
import { computeFlowEfficiencyKpis } from "./flow-analytics";
import { unitLabelOf } from "./guided-intake";
import { ownRecord } from "./institution";
import { maskEmail } from "./privacy";
import type { RequestActor } from "./security";
import { requestType } from "./unit-directory";

type Db = ReturnType<typeof getDb>;
type RequestRow = {
  reference: string; type_code: string; unit_code: string; requester_email: string; requester_unit: string | null; location: string | null; target_location: string | null;
  note: string | null; status: string; created_at: number; done_at: number | null; confirmed_at: number | null;
  task_status: string | null; assigned_user: string | null; accepted_at: number | null; due_at: number | null; task_updated: number | null;
};

function requestWhere(actor: RequestActor, f: ChainFilters): SQL {
  const units = sql`(SELECT value FROM json_each(${JSON.stringify(actor.unitCodes)}))`;
  const parts: SQL[] = [ownRecord(sql`r.institution`, actor), actor.canSeeAllUnits ? sql`1=1` : sql`(r.requester_email=${actor.email} OR t.assigned_user=${actor.email} OR r.unit_code IN ${units} OR r.requester_unit IN ${units})`];
  const on = (v?: string | null): v is string => !!v && v !== "all";
  if (on(f.unitCode)) parts.push(sql`r.unit_code=${f.unitCode}`);
  if (on(f.reference)) parts.push(sql`r.reference=${f.reference}`);
  if (on(f.channel)) parts.push(f.channel === "Uygulama" ? sql`1=1` : sql`1=0`);
  if (f.sinceMs) parts.push(sql`r.created_at>=${f.sinceMs}`);
  if (on(f.status)) parts.push(({
    open: sql`r.status IN ('open','done')`,
    acik: sql`r.status='open' AND t.assigned_user IS NULL`,
    islemde: sql`r.status='open' AND t.assigned_user IS NOT NULL`,
    onay_bekliyor: sql`r.status='done'`,
    tamamlandi: sql`r.status IN ('confirmed','reopened')`,
    reddedildi: sql`r.status='cancelled'`,
  } as Record<string, SQL>)[f.status] ?? sql`1=0`);
  return sql.join(parts, sql` AND `);
}
const FROM = sql`FROM service_requests r LEFT JOIN operational_tasks t ON t.reference=r.task_reference`;

function toFeed(actor: RequestActor, r: RequestRow, nowMs: number): ProcessChainDTO {
  const type = requestType(r.type_code);
  const status: ChainStatus = r.status === "done" ? "onay_bekliyor" : r.status === "confirmed" || r.status === "reopened" ? "tamamlandi" : r.status === "cancelled" ? "reddedildi" : r.assigned_user ? "islemde" : "acik";
  const hops: ChainHopDTO[] = [];
  const hop = (action: HopAction, from: string | null, to: string | null, givenBy: string | null, receivedBy: string | null, at: number, reason: string, decision: string | null = null) => {
    const last = hops[hops.length - 1];
    hops.push({ id: hops.length + 1, chainReference: r.reference, hopIndex: hops.length, action, fromUnitCode: from, fromUnitName: from ? unitLabelOf(from) : null, toUnitCode: to, toUnitName: to ? unitLabelOf(to) : null,
      givenByLabel: givenBy ? maskEmail(givenBy) : null, receivedByLabel: receivedBy ? maskEmail(receivedBy) : null, decision, reason, durationSec: last ? Math.max(0, Math.round((at - last.createdAt) / 1000)) : 0, createdAt: at });
  };
  hop("alindi", r.requester_unit, r.requester_unit, null, r.requester_email, r.created_at, "Talep İşlerim ekranından açıldı.");
  hop("yonlendirildi", r.requester_unit, r.unit_code, r.requester_email, null, r.created_at, `${type?.label ?? "Talep"} · ${unitLabelOf(r.unit_code)} birimine yönlendirildi.`);
  if (r.assigned_user && r.accepted_at) hop("kabul_edildi", r.unit_code, r.unit_code, r.requester_email, r.assigned_user, r.accepted_at, "Birim görevlisi işi üstlendi.");
  if (r.done_at) hop("is_bitti", r.unit_code, r.unit_code, r.assigned_user, null, r.done_at, "İş bitti; talep edenin onayı bekleniyor.");
  if (r.confirmed_at) hop(r.status === "reopened" ? "geri_gonderildi" : "tamamlandi", r.unit_code, r.unit_code, r.requester_email, null, r.confirmed_at, r.status === "reopened" ? "Talep eden “sorun sürüyor” dedi; yeni talep açıldı." : "Talep eden işin tamamlandığını onayladı.", "approved");
  // Hedef süre işin bitişine göre ölçülür; talep edenin geç onaylaması birimin gecikmesi sayılmaz.
  const end = r.done_at ?? r.confirmed_at ?? nowMs, mine = r.assigned_user === actor.email;
  return {
    reference: r.reference, source: "talep", sourceChannel: "Uygulama", callerRef: r.requester_unit ? unitLabelOf(r.requester_unit) : "Kurum personeli", requestTypeCode: r.type_code,
    title: type?.label ?? "Birim talebi", location: r.location && r.target_location ? `${r.location} → ${r.target_location}` : r.location ?? r.target_location, note: r.note,
    intakeActorLabel: maskEmail(r.requester_email), currentUnitCode: r.unit_code, currentUnitName: unitLabelOf(r.unit_code), currentOwnerLabel: r.assigned_user ? maskEmail(r.assigned_user) : null,
    isMine: mine, openedByMe: r.requester_email === actor.email, status, slaDueAt: r.due_at, slaRemainingMin: r.due_at ? Math.round((r.due_at - end) / 60_000) : null, slaBreached: !!r.due_at && end > r.due_at,
    createdAt: r.created_at, updatedAt: r.confirmed_at ?? r.done_at ?? r.task_updated ?? r.created_at, closedAt: r.confirmed_at,
    allowedActions: [],
    waitingFor: status === "acik" ? "Birimin kabulü bekleniyor" : status === "onay_bekliyor" ? "Talep edenin onayı bekleniyor" : status === "islemde" ? "İşi üstlenen görevli çalışıyor" : null,
    hops,
  };
}

async function listRequests(db: Db, actor: RequestActor, f: ChainFilters, limit: number): Promise<ProcessChainDTO[]> {
  const rows = await db.all<RequestRow>(sql`SELECT r.reference,r.type_code,r.unit_code,r.requester_email,r.requester_unit,r.location,r.target_location,r.note,r.status,r.created_at,r.done_at,r.confirmed_at,
    t.status AS task_status,t.assigned_user,t.accepted_at,t.due_at,t.updated_at AS task_updated ${FROM} WHERE ${requestWhere(actor, f)} ORDER BY r.created_at DESC, r.reference DESC LIMIT ${limit}`);
  const now = Date.now();
  return rows.map((r) => toFeed(actor, r, now));
}
async function countRequests(db: Db, actor: RequestActor, f: ChainFilters) {
  return Number((await db.get<{ n: number }>(sql`SELECT count(*) AS n ${FROM} WHERE ${requestWhere(actor, f)}`))?.n ?? 0);
}

const newest = (a: ProcessChainDTO, b: ProcessChainDTO) => b.createdAt - a.createdAt || (a.reference < b.reference ? 1 : -1);
/** Süzülmüş ortak liste, sayfa sayfa. Yetki süzgeci sorguda olduğu için sayfa numarası başka birimin kaydını açmaz. */
export async function workFeed(db: Db, actor: RequestActor, filters: ChainFilters, page: number, pageSize: number) {
  const upto = page * pageSize;
  const [chains, requests, nChains, nRequests] = await Promise.all([
    listChains(db, actor, filters, { limit: upto, offset: 0 }), listRequests(db, actor, filters, upto), countChains(db, actor, filters), countRequests(db, actor, filters),
  ]);
  return { items: [...chains, ...requests].sort(newest).slice(upto - pageSize, upto), total: nChains + nRequests };
}

export const KPI_DAYS = 30;
const KPI_LIMIT = 500;
/** Göstergeler ekrandaki süzgeçten bağımsızdır: kişinin görebildiği son 30 günün kayıtlarından hesaplanır. */
export async function workFeedKpis(db: Db, actor: RequestActor, now = Date.now()) {
  const window = { sinceMs: now - KPI_DAYS * 86_400_000 };
  const [chains, requests, total, byStatus] = await Promise.all([
    listChains(db, actor, window, { limit: KPI_LIMIT, offset: 0 }), listRequests(db, actor, window, KPI_LIMIT),
    Promise.all([countChains(db, actor, window), countRequests(db, actor, window)]),
    Promise.all((["acik", "islemde", "onay_bekliyor", "tamamlandi"] as const).map(async (status) => [status, await countChains(db, actor, { ...window, status }) + await countRequests(db, actor, { ...window, status })] as const)),
  ]);
  const items = [...chains, ...requests].sort(newest);
  return { ...computeFlowEfficiencyKpis(items, now), counts: Object.fromEntries(byStatus) as Record<"acik" | "islemde" | "onay_bekliyor" | "tamamlandi", number>, days: KPI_DAYS, sampled: items.length, inWindow: total[0] + total[1] };
}
