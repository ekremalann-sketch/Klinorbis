// "Birimim": birim sorumlusunun ekranı. Sahipsiz, geciken, devam eden, onay/kontrol bekleyen ve engelli işler;
// ekip iş yükü ve vardiya uygunluğu. Yalnız sorumlu olunan birimler (operasyon yöneticisi seçili birimi görür).
import { institutionOf, ownRecord, staffIn } from "./institution";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import type { getDb } from "../db";
import { operationalTasks, staffAccounts, unitMemberships } from "../db/schema";
import { visibleTask } from "./training-filter";
import { findUnit, HOSPITAL_UNITS } from "./hospital-units";
import { myWorkDecorate, shiftAvailability } from "./my-work";
import { chainPathOf } from "./chain-path";
import { SecurityError, type RequestActor } from "./security";

type Db = ReturnType<typeof getDb>;

const withPath = <T extends { reference: string; visitReference?: string | null; stepKind?: string | null }>(c: T) => ({ ...c, openPath: chainPathOf(c) });

export async function myUnit(db: Db, actor: RequestActor, unitCode?: string, now = new Date()) {
  if (!["unit_manager", "operations_manager"].includes(actor.role)) throw new SecurityError(403, "Birimim ekranını birim sorumlusu ve operasyon yöneticisi kullanır.", "MANAGER_REQUIRED");
  const units = actor.role === "operations_manager" ? HOSPITAL_UNITS.map((u) => u.code) : actor.unitCodes;
  if (actor.role === "operations_manager" && unitCode && !units.includes(unitCode)) throw new SecurityError(400, "Birim kodu geçersiz.", "INVALID_UNIT");
  const selected = unitCode && units.includes(unitCode) ? unitCode : (actor.role === "operations_manager" ? actor.unitCodes.find((u) => units.includes(u)) || "YTK" : units[0]);
  if (!selected) return { units: [], selected: null, groups: null, people: [] };
  if (actor.role !== "operations_manager" && !actor.unitCodes.includes(selected)) throw new SecurityError(403, "Bu birimin sorumlusu değilsiniz.", "UNIT_ACCESS_DENIED");
  const rows = await db.select().from(operationalTasks).where(and(ownRecord(operationalTasks.institution, actor), eq(operationalTasks.unitCode, selected), notInArray(operationalTasks.status, ["completed", "cancelled", "scheduled"]),
    visibleTask())).limit(400);
  const tasks = await myWorkDecorate(db, actor, rows, now);
  const work = tasks.filter((t) => t.status !== "completed");
  const d1 = (globalThis as typeof globalThis & { __KLINORBIS_DB?: D1Database }).__KLINORBIS_DB;
  const bedChecks = d1
    ? (await d1.prepare("SELECT id, bed, owner, created_at FROM simops_jobs WHERE tenant = ? AND unit = ? AND kind = 'cleaning' AND status = 'check' ORDER BY created_at ASC LIMIT 50").bind(institutionOf(actor), selected).all<{ id: string; bed: string; owner: string | null; created_at: number }>()).results
    : [];
  const bedInspectionItems = bedChecks.map((j) => ({
    reference: j.id,
    title: `Yatak temizlik kontrolü · ${j.bed}`,
    unitCode: selected,
    unitName: findUnit(selected).name,
    location: j.bed,
    status: "queued",
    priority: "Yüksek",
    overdue: false,
    minutesLeft: null,
    owner: null,
    blockedReason: null,
    helpRequested: false,
    action: j.owner === actor.email ? "none" : "inspect",
    actionLabel: "Kontrol ekranını aç",
    why: j.owner === actor.email ? "Temizliği siz yaptınız; kontrolü başka bir yetkili yapar." : "",
    escalationLevel: 0,
    nextStep: null,
    link: `/temizlik?yatak=${j.bed}`,
    source: "simops",
    flow: null,
    inspection: { cleanedBy: j.owner === actor.email ? "Siz" : "Temizlik personeli", flow: j.bed },
  }));
  const chains = await (await import("./chain-tracker")).listChains(db, actor, { status: "open", unitCode: selected }, { limit: 50, offset: 0 }).catch(() => []);
  const groups = {
    inspection: [...work.filter((t) => t.inspection), ...bedInspectionItems],
    unassigned: work.filter((t) => !t.owner && !t.inspection && !t.overdue && !t.blockedReason && !t.helpRequested && !t.flow?.approval),
    overdue: work.filter((t) => t.overdue && !t.inspection && !t.blockedReason && !t.helpRequested && !t.flow?.approval),
    blocked: work.filter((t) => !t.inspection && (t.blockedReason || t.helpRequested)),
    awaitingApproval: work.filter((t) => !t.inspection && !t.blockedReason && !t.helpRequested && t.flow?.approval),
    inProgress: work.filter((t) => t.owner && !t.flow?.approval && !t.inspection && !t.overdue && !t.blockedReason && !t.helpRequested),
  };
  const members = await db.select({ email: unitMemberships.email, label: staffAccounts.displayLabel, role: staffAccounts.systemRole }).from(unitMemberships)
    .innerJoin(staffAccounts, eq(staffAccounts.email, unitMemberships.email))
    .where(and(eq(unitMemberships.unitCode, selected), eq(unitMemberships.active, true), eq(staffAccounts.active, true), staffIn(staffAccounts.email, institutionOf(actor)), notInArray(staffAccounts.systemRole, ["privacy_officer", "security_officer"])));
  const shifts = await shiftAvailability(db, members.map((m) => m.email), selected, now);
  const load = rows.length ? await db.select({ email: operationalTasks.assignedUser, n: sql<number>`count(*)` }).from(operationalTasks)
    .where(and(inArray(operationalTasks.assignedUser, members.map((m) => m.email).concat("—")), notInArray(operationalTasks.status, ["completed", "cancelled", "scheduled"]))).groupBy(operationalTasks.assignedUser) : [];
  const people = members.map((m) => ({ email: m.email, label: m.label, open: Number(load.find((l) => l.email === m.email)?.n ?? 0), shift: shifts.get(m.email) ?? "bilinmiyor" }))
    .sort((a, b) => (a.shift === "vardiya_disi" ? 1 : 0) - (b.shift === "vardiya_disi" ? 1 : 0) || a.open - b.open);
  return { units: units.map((u) => ({ code: u, name: findUnit(u).name })), selected: { code: selected, name: findUnit(selected).name }, groups, people, chains: chains.map(withPath) };
}
