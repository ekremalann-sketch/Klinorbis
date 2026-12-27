import { CLOUD_PROFILE } from "./deployment-profile";
import { demoEnabled, demoWritesAllowed } from "./automation-policy";
import { aiConfigured, latestAiSuggestion } from "./ai-monitor";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { getDb } from "../db";
import {
  approvals,
  auditLogs,
  automationEvents,
  capacitySnapshots,
  callMessages,
  callSessions,
  facilities,
  hospitalUnits,
  operationalTasks,
  reportAssignments,
  securityEvents,
  staffAccounts,
  staffShifts,
  ticketEvents,
  tickets,
  transferRequests,
  unitMemberships,
  workflowJobs,
} from "../db/schema";
import { getAutomationAgentStatus } from "./agent-health";
import { bedSummary } from "./bed-truth";
import { availableCapacity, currentControlTowerHeartbeat, ensureControlTowerBaseline } from "./control-tower";
import { HOSPITAL_UNITS, findUnit } from "./hospital-units";
import { currentPilotHeartbeat, ensurePilotBaseline } from "./pilot-automation";
import type { RequestActor } from "./security";
import { automationConnectorStatus } from "./security";

type Db = ReturnType<typeof getDb>;

export async function ensureOperationalSeed(db: Db) {
  const seedState = globalThis as typeof globalThis & { __KLINORBIS_OPERATIONAL_SEEDED?: boolean };
  if (seedState.__KLINORBIS_OPERATIONAL_SEEDED) return;
  // D1 has a bounded SQLite bind-variable budget. Seed the broad unit catalog
  // in small idempotent batches instead of one 445-parameter statement.
  for (let index = 0; index < HOSPITAL_UNITS.length; index += 10) {
    await db.insert(hospitalUnits).values(HOSPITAL_UNITS.slice(index, index + 10).map((unit) => ({
      code: unit.code,
      name: unit.name,
      kind: unit.kind,
      scope: unit.scope,
      slaMinutes: unit.slaMinutes,
    }))).onConflictDoNothing();
  }
  if (!demoWritesAllowed()) return;
  await ensurePilotBaseline(db);
  await ensureControlTowerBaseline(db);

  await db.insert(callSessions).values({
    reference: "TRN-2401",
    patientAlias: "HST-EĞİTİM-01",
    source: "Eğitim senaryosu",
    direction: "Gelen",
    status: "human_handoff",
    unitCode: "ACY",
    assignedRole: "Nöbetçi Sağlık Personeli",
    summary: "Çağrı görevlisi kaydı acil olarak işaretledi; 112 bilgilendirmesi gösterildi ve otomatik randevu akışı durduruldu. Görevli, görüşmeyi kendi kararıyla yetkili sağlık personeline aktardı.",
    training: true,
    requiresHuman: true,
    startedAt: new Date(Date.now() - 5 * 60_000),
    lastMessageAt: new Date(Date.now() - 90_000),
  }).onConflictDoNothing();

  const trainingMessages = [
    [1, "system", "Sistem", "Gelen çağrı güvenli oturuma alındı. Telefon numarası görüşme ekranında maskelendi."],
    [2, "agent", "Çağrı görevlisi", "KLINORBIS Hasta İletişim Merkezine hoş geldiniz. Acil bir durumdaysanız 112'yi arayın. Görüşmeye devam etmeden önce kimliğinizi asgari bilgilerle doğrulayacağım."],
    [3, "caller", "Arayan", "Bugün başlayan göğüs ağrım var. Hangi bölüme başvurmam gerektiğini öğrenmek istiyorum."],
    [4, "assistant", "Kural tabanlı güvenlik kontrolü", "Bu kanal acil sağlık hizmeti değildir. Tıbbi acil durumda hemen 112'yi arayın. Otomatik randevu akışı durduruldu; görüşmeyi görevli sürdürür."],
    [5, "system", "Otomasyon", "Görevli görüşmeyi Acil Yönlendirme birimine aktardı (insan kararı); TSK-TRN-2401 görevi açıldı."],
    [6, "agent", "Çağrı görevlisi", "Geçmiş olsun. Bu görüşmeyi şimdi yetkili sağlık personeline aktarıyorum. Şikâyetiniz artarsa veya nefes darlığı, bayılma gibi bir durum olursa beklemeden 112'yi arayın."],
    [7, "clinician", "Nöbetçi sağlık personeli", "Görüşmeyi devraldım. Önce bulunduğunuz ortamın güvenli olduğunu ve acil yardım çağırabilecek birinin yanınızda olup olmadığını doğrulayalım."],
  ] as const;
  await db.insert(callMessages).values(trainingMessages.map(([sequence, speakerType, speakerLabel, message], index) => ({
    callReference: "TRN-2401",
    sequence,
    speakerType,
    speakerLabel,
    message,
    redacted: true,
    createdAt: new Date(Date.now() - (5 * 60_000) + index * 32_000),
  }))).onConflictDoNothing();

  await db.insert(operationalTasks).values({
    reference: "TSK-TRN-2401",
    callReference: "TRN-2401",
    unitCode: "ACY",
    assignedRole: "Nöbetçi Sağlık Personeli",
    sourceType: "call",
    status: "accepted",
    priority: "Acil",
    dueAt: new Date(Date.now() + 2 * 60_000),
    acceptedBy: "Nöbetçi Sağlık Personeli",
    acceptedAt: new Date(Date.now() - 2 * 60_000),
  }).onConflictDoNothing();
  seedState.__KLINORBIS_OPERATIONAL_SEEDED = true;
}

export async function ensureTicketTasks(db: Db) {
  const rows = await db.select().from(tickets).orderBy(desc(tickets.createdAt)).limit(100);
  for (const ticket of rows) {
    const unit = findUnit(ticket.unitCode === "HIL" && ticket.unit !== "Hasta İletişim" ? ticket.unit : (ticket.unitCode || ticket.unit));
    const normalizedUpdatedAt = new Date(ticket.updatedAt).getTime() > 0 ? ticket.updatedAt : ticket.createdAt;
    await db.update(tickets).set({ unitCode: unit.code, unit: unit.name, assignedRole: unit.assignedRole, updatedAt: normalizedUpdatedAt })
      .where(and(eq(tickets.id, ticket.id), eq(tickets.unitCode, "HIL"), ne(tickets.unit, "Hasta İletişim")));
    await db.insert(operationalTasks).values({
      reference: `TSK-${ticket.reference}`,
      ticketReference: ticket.reference,
      unitCode: unit.code,
      assignedRole: unit.assignedRole,
      sourceType: "ticket",
      status: taskStatusFromTicket(ticket.status),
      priority: ticket.priority,
      dueAt: ticket.slaDueAt || new Date(new Date(ticket.createdAt).getTime() + unit.slaMinutes * 60_000),
      acceptedBy: ticket.acceptedBy,
      acceptedAt: ticket.acceptedAt,
      createdAt: ticket.createdAt,
      updatedAt: normalizedUpdatedAt,
    }).onConflictDoNothing();
  }
}

export async function workspaceSnapshot(db: Db, actor: RequestActor) {
  // This endpoint is deliberately read-only. Seed, orchestration and queue
  // writes run in the automation agent so workspace startup cannot be blocked.
  const pilot = actor.canSeeAllUnits && demoEnabled() ? currentPilotHeartbeat() : null;
  const controlTower = actor.canSeeAllUnits && demoEnabled() ? currentControlTowerHeartbeat() : null;
  const unitCodes = actor.canSeeAllUnits ? HOSPITAL_UNITS.map((unit) => unit.code) : actor.unitCodes;
  if (!unitCodes.length) return emptySnapshot(actor);

  const staticUnits = HOSPITAL_UNITS.filter((unit) => unitCodes.includes(unit.code)).map((unit) => ({ ...unit, active: true }));
  const [persistedUnitRows, ticketRows, taskRows, callRows, eventRows, approvalRows, jobRows, recentSecurity, staffRows, membershipRows, auditRows, facilityRows, capacityRows, transferRows, shiftRows, reportRows, agentStatus] = await Promise.all([
    safeQuery(db.select().from(hospitalUnits).where(and(eq(hospitalUnits.active, true), inArray(hospitalUnits.code, unitCodes))).orderBy(asc(hospitalUnits.name)), staticUnits),
    safeQuery(db.select().from(tickets).where(and(inArray(tickets.unitCode, unitCodes), demoEnabled() ? undefined : sql`channel != 'Canlı Pilot' and reference not like 'S2S-%'`)).orderBy(desc(tickets.updatedAt)).limit(200), []),
    safeQuery(db.select().from(operationalTasks).where(and(inArray(operationalTasks.unitCode, unitCodes), demoEnabled() ? undefined : sql`source_type not like 'pilot_%' and coalesce(ticket_reference, '') not in (select reference from tickets where channel = 'Canlı Pilot' or reference like 'S2S-%') and coalesce(call_reference, '') not in (select reference from call_sessions where training = 1)`)).orderBy(desc(operationalTasks.updatedAt)).limit(200), []),
    safeQuery(db.select().from(callSessions).where(and(inArray(callSessions.unitCode, unitCodes), demoEnabled() ? undefined : sql`training = 0`)).orderBy(desc(callSessions.lastMessageAt)).limit(50), []),
    safeQuery(db.select().from(automationEvents).where(and(inArray(automationEvents.unitCode, unitCodes), demoEnabled() ? undefined : sql`ticket_reference not in (select reference from tickets where channel = 'Canlı Pilot' or reference like 'S2S-%')`)).orderBy(desc(automationEvents.createdAt)).limit(80), []),
    safeQuery(db.select().from(approvals).where(and(inArray(approvals.unitCode, unitCodes), demoEnabled() ? undefined : sql`requested_by != 'pilot-orchestrator' and coalesce(ticket_reference, '') not in (select reference from tickets where channel = 'Canlı Pilot' or reference like 'S2S-%') and coalesce(call_reference, '') not in (select reference from call_sessions where training = 1)`)).orderBy(desc(approvals.createdAt)).limit(50), []),
    safeQuery(db.select().from(workflowJobs).where(demoEnabled() ? undefined : sql`coalesce(ticket_reference, '') not in (select reference from tickets where channel = 'Canlı Pilot' or reference like 'S2S-%')`).orderBy(desc(workflowJobs.createdAt)).limit(100), []),
    actor.role === "security_officer" || actor.role === "operations_manager"
      ? safeQuery(db.select().from(securityEvents).orderBy(desc(securityEvents.createdAt)).limit(25), [])
      : Promise.resolve([]),
    actor.role === "operations_manager"
      ? safeQuery(db.select().from(staffAccounts).where(eq(staffAccounts.active, true)).orderBy(asc(staffAccounts.displayLabel)), [])
      : safeQuery(db.select().from(staffAccounts).where(eq(staffAccounts.email, actor.email)).limit(1), []),
    actor.role === "operations_manager"
      ? safeQuery(db.select().from(unitMemberships).where(eq(unitMemberships.active, true)), [])
      : safeQuery(db.select().from(unitMemberships).where(and(eq(unitMemberships.email, actor.email), eq(unitMemberships.active, true))), []),
    actor.role === "operations_manager" || actor.role === "privacy_officer" || actor.role === "security_officer"
      ? safeQuery(db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(100), [])
      : Promise.resolve([]),
    safeQuery(db.select().from(facilities).where(and(eq(facilities.status, "operational"), demoEnabled() ? undefined : sql`name not like '%Pilot%'`)).orderBy(asc(facilities.name)), []),
    safeQuery(db.select().from(capacitySnapshots).where(and(inArray(capacitySnapshots.unitCode, unitCodes), demoEnabled() ? undefined : sql`facility_code not in (select code from facilities where name like '%Pilot%')`)).orderBy(asc(capacitySnapshots.facilityCode), asc(capacitySnapshots.unitCode)), []),
    safeQuery(db.select().from(transferRequests).where(and(inArray(transferRequests.requestedUnitCode, unitCodes), demoEnabled() ? undefined : sql`training = 0`)).orderBy(desc(transferRequests.updatedAt)).limit(120), []),
    safeQuery(db.select().from(staffShifts).where(and(inArray(staffShifts.unitCode, unitCodes), demoEnabled() ? undefined : sql`facility_code not in (select code from facilities where name like '%Pilot%')`)).orderBy(asc(staffShifts.facilityCode), asc(staffShifts.unitCode)), []),
    safeQuery(db.select().from(reportAssignments).orderBy(asc(reportAssignments.title)), []),
    safeQuery<Awaited<ReturnType<typeof getAutomationAgentStatus>>>(getAutomationAgentStatus(db), {
      state: "waiting" as const,
      lastRunAt: null,
      lastSuccessfulRunAt: null,
      lastRunSucceeded: false,
      lastCycleStatus: null,
      ageSeconds: null,
      heartbeatWindowSeconds: 180,
      latestSource: null,
      latestEventType: null,
      jobs: { queued: 0, completed: 0, local: 0, deadLetter: 0 },
    }),
  ]);
  const callReferences = callRows.map((call) => call.reference);
  const messageRows = callReferences.length
    ? await safeQuery(db.select().from(callMessages).where(and(inArray(callMessages.callReference, callReferences), sql`id IN (SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY call_reference ORDER BY sequence DESC, id DESC) AS rn FROM call_messages) WHERE rn <= 100)`)).orderBy(asc(callMessages.sequence)), [])
    : [];
  const ticketReferences = ticketRows.map((ticket) => ticket.reference);
  const visibleTicketReferences = new Set(ticketReferences);
  const visibleJobRows = actor.canSeeAllUnits
    ? jobRows
    : jobRows.filter((job) => Boolean(job.ticketReference && visibleTicketReferences.has(job.ticketReference)));
  const historyRows = ticketReferences.length
    ? await safeQuery(db.select().from(ticketEvents).where(inArray(ticketEvents.ticketReference, ticketReferences)).orderBy(desc(ticketEvents.createdAt)).limit(300), [])
    : [];

  const queueByUnit = new Map<string, number>();
  taskRows.filter((task) => !["completed", "cancelled", "scheduled"].includes(task.status)).forEach((task) => queueByUnit.set(task.unitCode, (queueByUnit.get(task.unitCode) || 0) + 1));
  const persistedUnits = new Map(persistedUnitRows.map((unit) => [unit.code, unit]));
  const unitRows = staticUnits.map((unit) => ({ ...unit, ...(persistedUnits.get(unit.code) || {}) }));
  const bedTruth = await safeQuery(bedSummary(db, actor.canSeeAllUnits ? null : unitCodes), {
    total: { toplam: 0, ayrilmis: 0, dolu: 0, kirli: 0, temizleniyor: 0, kontrol: 0, hazir: 0, engelli: 0 },
    units: [],
    installed: false,
  });
  const effectiveCapacityRows = bedTruth.installed
    ? bedTruth.units.map((u, idx) => ({
        id: idx + 1,
        facilityCode: "SIM-KURUM-A",
        unitCode: u.unitCode,
        resourceCode: "YATAK",
        resourceLabel: `${u.unitName} · Yatak`,
        total: u.counts.toplam,
        occupied: u.counts.dolu,
        reserved: u.counts.ayrilmis,
        blocked: u.counts.engelli,
        cleaning: u.counts.kirli + u.counts.temizleniyor + u.counts.kontrol,
        staffed: Math.max(0, u.counts.toplam - u.counts.engelli),
        dischargeForecast: 0,
        incoming: 0,
        outgoing: 0,
        status: u.counts.hazir > 0 ? "available" : "full",
        training: false,
        updatedAt: new Date(),
      }))
    : capacityRows;
  const visibleFacilityCodes = new Set(effectiveCapacityRows.map((row) => row.facilityCode));
  const visibleFacilities = facilityRows.filter((facility) => actor.canSeeAllUnits || visibleFacilityCodes.has(facility.code));
  const capacitySummary = bedTruth.installed
    ? {
        total: bedTruth.total.toplam,
        occupied: bedTruth.total.dolu,
        reserved: bedTruth.total.ayrilmis,
        available: bedTruth.total.hazir,
        blocked: bedTruth.total.engelli + bedTruth.total.kirli + bedTruth.total.temizleniyor + bedTruth.total.kontrol,
        dischargeForecast: 0,
        incoming: 0,
        outgoing: 0,
        transfersOpen: transferRows.filter((row) => !["completed", "rejected"].includes(row.status)).length,
        autoAccepted: transferRows.filter((row) => ["accepted", "scheduled", "transport_assigned", "in_transit", "completed"].includes(row.status)).length,
        autoRejected: transferRows.filter((row) => row.status === "rejected").length,
        checking: transferRows.filter((row) => ["received", "checking"].includes(row.status)).length,
      }
    : {
        total: capacityRows.reduce((sum, row) => sum + row.total, 0),
        occupied: capacityRows.reduce((sum, row) => sum + row.occupied, 0),
        reserved: capacityRows.reduce((sum, row) => sum + row.reserved, 0),
        available: capacityRows.reduce((sum, row) => sum + availableCapacity(row), 0),
        blocked: capacityRows.reduce((sum, row) => sum + row.blocked + row.cleaning, 0),
        dischargeForecast: capacityRows.reduce((sum, row) => sum + row.dischargeForecast, 0),
        incoming: capacityRows.reduce((sum, row) => sum + row.incoming, 0),
        outgoing: capacityRows.reduce((sum, row) => sum + row.outgoing, 0),
        transfersOpen: transferRows.filter((row) => !["completed", "rejected"].includes(row.status)).length,
        autoAccepted: transferRows.filter((row) => ["accepted", "scheduled", "transport_assigned", "in_transit", "completed"].includes(row.status)).length,
        autoRejected: transferRows.filter((row) => row.status === "rejected").length,
        checking: transferRows.filter((row) => ["received", "checking"].includes(row.status)).length,
      };
  const reportResult = {
    generatedAt: new Date().toISOString(),
    facilities: visibleFacilities.length,
    resources: effectiveCapacityRows.length,
    available: capacitySummary.available,
    dischargeForecast: capacitySummary.dischargeForecast,
    transfersOpen: capacitySummary.transfersOpen,
    autoAccepted: capacitySummary.autoAccepted,
    autoRejected: capacitySummary.autoRejected,
    activeTasks: taskRows.filter((item) => !["completed", "cancelled", "scheduled"].includes(item.status)).length,
    activeShifts: shiftRows.filter((item) => item.status === "active").length,
    handoffs: shiftRows.filter((item) => item.status === "handoff").length,
  };
  const aiSuggestion = actor.canSeeAllUnits ? await safeQuery(latestAiSuggestion(db), null) : null;
  return {
    generatedAt: new Date().toISOString(),
    // İstemci "canlı / yapay zekâ" ifadelerini yalnız gerçekten açık olan özellikler için gösterir.
    features: { demo: demoEnabled(), ai: aiConfigured(), profile: CLOUD_PROFILE.key, profileNotice: CLOUD_PROFILE.notice },
    aiSuggestion,
    identity: { email: actor.email, label: actor.label, role: actor.role, unitCodes: actor.unitCodes, unitRoles: actor.unitRoles ?? [], canSeeAllUnits: actor.canSeeAllUnits },
    units: unitRows.map((unit) => ({ ...unit, queue: queueByUnit.get(unit.code) || 0, assignedRole: findUnit(unit.code).assignedRole })),
    tickets: ticketRows.map((ticket) => ({ ...ticket, task: taskRows.find((task) => task.ticketReference === ticket.reference) || null, history: historyRows.filter((event) => event.ticketReference === ticket.reference).reverse() })),
    tasks: taskRows,
    calls: callRows.map((call) => ({ ...call, messages: messageRows.filter((message) => message.callReference === call.reference), task: taskRows.find((task) => task.callReference === call.reference) || null })),
    events: eventRows,
    approvals: approvalRows,
    jobs: summarizeJobs(visibleJobRows),
    automation: {
      pilot,
      controlTower,
      agent: {
        state: agentStatus.state,
        lastRunAt: agentStatus.lastRunAt,
        lastSuccessfulRunAt: agentStatus.lastSuccessfulRunAt,
        lastRunSucceeded: agentStatus.lastRunSucceeded,
        lastCycleStatus: agentStatus.lastCycleStatus,
        lastActor: agentStatus.latestSource,
        ageSeconds: agentStatus.ageSeconds,
        heartbeatWindowSeconds: agentStatus.heartbeatWindowSeconds,
        trigger: "scheduled-worker-or-signed-n8n-webhook",
      },
      connectors: automationConnectorStatus(),
    },
    facilities: visibleFacilities,
    capacity: effectiveCapacityRows.map((row) => ({ ...row, available: availableCapacity(row) })),
    capacitySummary,
    transfers: transferRows.map((row) => ({ ...row, alternatives: safeJsonArray(row.alternatives) })),
    shifts: shiftRows,
    reports: reportRows
      .filter((row) => actor.canSeeAllUnits || row.scopeType === "network" || Boolean(row.unitCode && unitCodes.includes(row.unitCode)))
      .map((row) => ({
        ...row,
        scopeType: actor.canSeeAllUnits ? row.scopeType : "unit",
        // A prior training snapshot must never appear as current live data.
        result: actor.canSeeAllUnits && demoEnabled() ? safeJsonObject(row.resultJson) : reportResult,
        ...(!demoEnabled() ? { schedule: "Ekran yenilemesinde anlık", lastRunAt: new Date(reportResult.generatedAt), nextRunAt: null } : {}),
      })),
    security: recentSecurity,
    staff: staffRows.map((account) => ({
      accountKey: account.email,
      displayLabel: account.displayLabel,
      systemRole: account.systemRole,
      active: account.active,
      lastSeenAt: account.lastSeenAt,
      memberships: membershipRows.filter((membership) => membership.email === account.email).map((membership) => ({ unitCode: membership.unitCode, unitRole: membership.unitRole, canManageTickets: membership.canManageTickets, canReadCalls: membership.canReadCalls })),
    })),
    audit: auditRows,
  };
}

async function safeQuery<T>(query: Promise<T>, fallback: T): Promise<T> {
  try { return await query; } catch { return fallback; }
}

export function taskStatusFromTicket(status: string) {
  if (status === "Çözüldü") return "completed";
  if (status === "Kabul edildi" || status === "İşlemde" || status === "Personele aktarıldı") return "accepted";
  return "queued";
}

function summarizeJobs(rows: Array<{ status: string }>) {
  return {
    queued: rows.filter((row) => row.status === "queued" || row.status === "running").length,
    completed: rows.filter((row) => row.status === "completed").length,
    localCompleted: rows.filter((row) => ["local_completed", "completed_local"].includes(row.status)).length,
    deadLetter: rows.filter((row) => row.status === "dead_letter").length,
  };
}

function safeJsonArray(value: string) {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function safeJsonObject(value: string) {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

function emptySnapshot(actor: RequestActor) {
  const aiSuggestion = null;
  return {
    generatedAt: new Date().toISOString(),
    // İstemci "canlı / yapay zekâ" ifadelerini yalnız gerçekten açık olan özellikler için gösterir.
    features: { demo: demoEnabled(), ai: aiConfigured(), profile: CLOUD_PROFILE.key, profileNotice: CLOUD_PROFILE.notice },
    aiSuggestion,
    identity: { email: actor.email, label: actor.label, role: actor.role, unitCodes: [], canSeeAllUnits: false },
    units: [], tickets: [], tasks: [], calls: [], events: [], approvals: [], jobs: { queued: 0, completed: 0, localCompleted: 0, deadLetter: 0 },
    automation: { pilot: null, controlTower: null, agent: { state: "waiting", lastRunAt: null, lastSuccessfulRunAt: null, lastRunSucceeded: false, lastCycleStatus: null, lastActor: null, ageSeconds: null, heartbeatWindowSeconds: 180, trigger: "scheduled-worker-or-signed-n8n-webhook" }, connectors: automationConnectorStatus() }, facilities: [], capacity: [],
    capacitySummary: { total: 0, occupied: 0, reserved: 0, available: 0, blocked: 0, dischargeForecast: 0, incoming: 0, outgoing: 0, transfersOpen: 0, autoAccepted: 0, autoRejected: 0, checking: 0 },
    transfers: [], shifts: [], reports: [], security: [], staff: [], audit: [],
  };
}
