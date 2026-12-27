import { recordRead } from "../../../lib/read-audit";
import { oversightView } from "../../../lib/oversight-view";
import { demoEnabled } from "../../../lib/automation-policy";
import { requireOperationalWriter } from "../../../lib/security";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "../../../db";
import { patientCoordination, approvals, automationEvents, operationalTasks, ticketEvents, tickets, workflowJobs } from "../../../db/schema";
import { appendAudit } from "../../../lib/audit";
import { findUnit, HOSPITAL_UNITS } from "../../../lib/hospital-units";
import { ensureOperationalSeed } from "../../../lib/operations";
import { EMERGENCY_NOTICE_TEXT, redactPII, staffUrgentFlag, validPatientAlias } from "../../../lib/privacy";
import {
  assertBrowserMutation,
  assertJsonRequest,
  cleanText,
  enforceRateLimit,
  requireActor,
  requireUnitAccess,
  SecurityError,
  securityResponse,
  type SystemRole,
} from "../../../lib/security";
import { runWorkflowCycle } from "../../../lib/workflow-engine";
import { buildStructuredSubject } from "../../../lib/structured-forms";
import { requestTypeByCode, renderMessage } from "../../../lib/patient-access";
import { queueNotification } from "../../../lib/patient-access-store";
import { startFromEvent } from "../../../lib/playbook-store";
import { unitIn } from "../../../lib/institution";

export const dynamic = "force-dynamic";

// Gizlilik ve güvenlik görevlileri tüm birimleri izler ama operasyonel talebi değiştirmez.
const TICKET_OPERATOR_ROLES = new Set<SystemRole>(["operations_manager", "unit_manager", "clinician", "call_agent"]);
const CLOSED_STATUS = "Çözüldü";
const SAME_STATE: Record<string, string> = { accept: "Kabul edildi", start: "İşlemde" };

export async function GET(request: Request) {
  try {
    const actor = await requireActor(request);
    await enforceRateLimit(request, actor, "tickets.read", 180, 60);
    const db = getDb();
    await ensureOperationalSeed(db);
    const rows = actor.canSeeAllUnits
      ? await db.select().from(tickets).where(demoEnabled() ? undefined : sql`channel != 'Canlı Pilot' and reference not like 'S2S-%'`).orderBy(desc(tickets.updatedAt)).limit(200)
      : actor.unitCodes.length
        ? await db.select().from(tickets).where(and(unitIn(tickets.unitCode, actor.unitCodes), demoEnabled() ? undefined : sql`channel != 'Canlı Pilot' and reference not like 'S2S-%'`)).orderBy(desc(tickets.updatedAt)).limit(200)
        : [];
    await recordRead(actor,"tickets:list");
    return Response.json(oversightView(actor,{ tickets: rows }), { headers: { "cache-control": "no-store, private" } });
  } catch (error) {
    return securityResponse(error, request);
  }
}

export async function POST(request: Request) {
  try {
    assertJsonRequest(request);
    assertBrowserMutation(request);
    const actor = await requireActor(request);
    requireOperationalWriter(actor);
    await enforceRateLimit(request, actor, "tickets.create", 30, 60);
    const payload = await request.json() as { patientAlias?: unknown; subject?: unknown; unitCode?: unknown; channel?: unknown; formKind?: unknown; form?: unknown; notifyChannel?: unknown; priority?: unknown; requestType?: unknown; staffUrgent?: unknown };
    const patientAlias = cleanText(payload.patientAlias, "Hasta/protokol takma adı", 3, 40).toUpperCase();
    if (!validPatientAlias(patientAlias)) throw new Error("Hasta takma adı yalnız harf, sayı, nokta, tire ve alt çizgi içerebilir.");
    // Yapılandırılmış form (hasta nakli / taburculuk): özet ve birim sunucuda formdan üretilir.
    const structured = payload.formKind === undefined ? null : buildStructuredSubject(payload.formKind, payload.form);
    const subject = structured ? structured.subject : cleanText(payload.subject, "Talep özeti", 6, 2_000);
    const channel = structured ? "Portal" : typeof payload.channel === "string" && ["Web", "Telefon", "Çağrı", "Portal", "WhatsApp", "HBYS"].includes(payload.channel) ? payload.channel : "Web";
    const requestedCode = structured ? structured.unitCode : typeof payload.unitCode === "string" && HOSPITAL_UNITS.some((unit) => unit.code === payload.unitCode) ? payload.unitCode : null;
    const redaction = redactPII(subject);
    // K2: serbest metin yorumlanmaz. Talep türü, birim, öncelik ve acil işareti yalnız talebi giren personelin
    // formdaki seçimidir; metin olduğu gibi (maskelenmiş) iletilir. 112 bilgilendirmesi her kayıtta sabit gösterilir.
    const requestType = requestTypeByCode(payload.requestType);
    const signal = staffUrgentFlag(payload.staffUrgent);
    const destination = findUnit(requestedCode ?? (payload.requestType === undefined ? null : requestType.unit));
    const staffPriority = structured?.priority === "Yüksek" || payload.priority === "Yüksek" ? "Yüksek" : "Normal";
    const now = new Date();
    const reference = `KLI-${now.getTime().toString(36).slice(-7).toUpperCase()}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
    const taskReference = `TSK-${reference}`;
    const db = getDb();
    await ensureOperationalSeed(db);
    const [ticket] = await db.insert(tickets).values({
      reference,
      patientAlias,
      subject: redaction.maskedText,
      maskedSubject: redaction.maskedText,
      detectedPii: JSON.stringify(redaction.detected),
      urgencyLevel: 2, // hesaplanmaz; klinik öncelik yalnız yetkili kaynaktan gelir
      humanApprovalRequired: signal.notice,
      unit: destination.name,
      unitCode: destination.code,
      assignedRole: destination.assignedRole,
      priority: staffPriority,
      status: signal.notice ? "Personele aktarıldı" : "Yeni",
      channel,
      createdAt: now,
      updatedAt: now,
      slaDueAt: new Date(now.getTime() + destination.slaMinutes * 60_000),
    }).returning();
    await db.insert(operationalTasks).values({
      reference: taskReference,
      ticketReference: reference,
      unitCode: destination.code,
      assignedRole: destination.assignedRole,
      sourceType: "ticket",
      status: "queued",
      priority: ticket.priority,
      dueAt: ticket.slaDueAt,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(ticketEvents).values({
      ticketReference: reference,
      eventType: signal.notice ? "automation_paused" : "routed",
      actor: actor.email,
      toUnitCode: destination.code,
      detail: signal.notice
        ? `Talebi giren personel acil olarak işaretledi; otomatik bildirim durduruldu, 112 bilgilendirmesi gösterildi ve ${destination.name} kuyruğunda görevli incelemesi açıldı. Metin yorumlanmadı.`
        : `${destination.name} birim kuyruğunda ${taskReference} görevi oluşturuldu; hedef rol: ${destination.assignedRole}.`,
      createdAt: now,
    });
    if (signal.notice) {
      await db.insert(approvals).values({
        reference: `ONAY-${reference}`,
        ticketReference: reference,
        unitCode: destination.code,
        approvalType: "staff_review",
        requestedBy: actor.email,
        status: "pending",
        createdAt: now,
      });
    }
    await db.insert(automationEvents).values({
      ticketReference: reference,
      rule: signal.notice ? "Otomasyon durdu: görevli incelemesi" : "Güvenli birim yönlendirmesi",
      outcome: `${destination.code} · ${destination.name} · ${taskReference}`,
      unitCode: destination.code,
      eventType: "routing",
      actor: actor.email,
    });
    const correlationId = crypto.randomUUID();
    await db.insert(workflowJobs).values({
      jobKey: `${reference}:initial-routing`,
      idempotencyKey: `${reference}:initial-routing:v2`,
      correlationId,
      ticketReference: reference,
      ruleCode: signal.notice ? "STAFF_REVIEW" : "UNIT_ASSIGNMENT",
      payload: JSON.stringify({ unit: destination.name, unitCode: destination.code, taskReference, priority: ticket.priority, masked: true }),
    });
    await appendAudit(db, { actor: actor.email, action: "ticket.created", resource: reference, detail: `unit:${destination.code}; task:${taskReference}; pii:${redaction.detected.join(",") || "none"}; staffReview:${signal.notice}` });
    // Hastaya "başvurunuz alındı" bildirimi: yalnız hasta izin verdiği kanalı seçtiyse ve personel acil işaretlemediyse.
    const notifyChannel = typeof payload.notifyChannel === "string" && ["sms", "whatsapp", "email"].includes(payload.notifyChannel) ? payload.notifyChannel as "sms" | "whatsapp" | "email" : null;
    if (notifyChannel && !signal.notice) {
      await queueNotification(db, { ticketReference: reference, patientAlias, channel: notifyChannel, template: "request_received", body: renderMessage("request_received", { reference }), urgent: false, createdBy: actor.email });
    }
    // Şikâyet kaydı hasta hakları akışını kendiliğinden başlatır (aynı kayıt için bir kez).
    let playbook: { reference: string; playbook: string } | null = null;
    if (requestType.code === "complaint" && !signal.notice) {
      try { const started = await startFromEvent(db, { type: "complaint.received", eventId: reference, source: "talep-kaydi", note: `Kayıt ${reference}` }); playbook = { reference: started.reference, playbook: started.playbook }; }
      catch (error) { console.error("complaint playbook", error); }
    }
    await runWorkflowCycle(db, "event-worker", 10);
    return Response.json({
      playbook,
      requestType: { code: requestType.code, label: requestType.label },
      patientNotified: false, notificationQueued: Boolean(notifyChannel && !signal.notice),
      ticket,
      destination: { unitCode: destination.code, unitName: destination.name, assignedRole: destination.assignedRole, taskReference, queueStatus: "queued" },
      automation: { staffReview: signal.notice, prioritySource: "talep eden personel", textInterpreted: false, emergencyNotice: EMERGENCY_NOTICE_TEXT, redaction: { detected: redaction.detected } },
    }, { status: 201 });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Hasta takma")) return Response.json({ error: error.message, code: "INVALID_INPUT" }, { status: 400 });
    return securityResponse(error, request);
  }
}

export async function PATCH(request: Request) {
  try {
    assertJsonRequest(request);
    assertBrowserMutation(request);
    const actor = await requireActor(request);
    await enforceRateLimit(request, actor, "tickets.change", 60, 60);
    const payload = await request.json() as { id?: unknown; reference?: unknown; action?: unknown; status?: unknown; targetUnitCode?: unknown };
    const db = getDb();
    const [ticket] = typeof payload.id === "number"
      ? await db.select().from(tickets).where(eq(tickets.id, payload.id)).limit(1)
      : typeof payload.reference === "string"
        ? await db.select().from(tickets).where(eq(tickets.reference, payload.reference)).limit(1)
        : [];
    if (!ticket) return Response.json({ error: "Talep bulunamadı.", code: "NOT_FOUND" }, { status: 404 });
    requireUnitAccess(actor, ticket.unitCode);
    if (!TICKET_OPERATOR_ROLES.has(actor.role)) {
      throw new SecurityError(403, "Gözetim rolleri talep durumunu değiştiremez.", "TICKET_ROLE_REQUIRED");
    }
    const action = normalizeAction(payload.action, payload.status);
    const [pending] = await db.select().from(approvals).where(and(eq(approvals.ticketReference, ticket.reference), eq(approvals.status, "pending"))).limit(1);
    if (pending) throw new SecurityError(409, "Bekleyen insan onayı var; önce onay kutusunda karar verilmelidir.", "APPROVAL_PENDING");
    if (ticket.status === CLOSED_STATUS) {
      return Response.json({ error: "Çözülmüş talep yeniden işlenemez.", code: "TICKET_CLOSED" }, { status: 409 });
    }
    if (SAME_STATE[action] && ticket.status === SAME_STATE[action]) {
      return Response.json({ error: "Talep zaten bu durumda.", code: "NO_STATE_CHANGE" }, { status: 409 });
    }
    // Eşzamanlı iki işlemden yalnız ilki uygulanır: güncelleme okunan durum değişmediyse yapılır.
    const claimTicket = async (values: Partial<typeof tickets.$inferInsert>) => {
      const updated = await db.update(tickets).set(values).where(and(eq(tickets.id, ticket.id), eq(tickets.status, ticket.status),
        action === "resolve" ? sql`NOT EXISTS (SELECT 1 FROM patient_coordination WHERE ticket_reference = ${ticket.reference} AND (state != 'completed' OR notification_status != 'recorded'))` : sql`1 = 1`,
        action === "transfer" ? sql`NOT EXISTS (SELECT 1 FROM patient_coordination WHERE ticket_reference = ${ticket.reference} AND state != 'assessment')` : sql`1 = 1`
      )).returning({ id: tickets.id });
      if (!updated.length) throw new SecurityError(409, "Talep başka bir işlemle değişti; yenileyin.", "TICKET_CHANGED");
    };
    const now = new Date();
    let destination = findUnit(ticket.unitCode);
    let nextStatus = ticket.status;
    const eventType = action;
    let detail = "";

    if (action === "accept") {
      nextStatus = "Kabul edildi";
      detail = `${actor.label} görevi kabul etti. Kayıt ${destination.name} biriminde ve ${destination.assignedRole} sorumluluğunda.`;
      await claimTicket({ status: nextStatus, acceptedBy: actor.email, acceptedAt: now, updatedAt: now });
      await db.update(operationalTasks).set({ status: "accepted", acceptedBy: actor.email, acceptedAt: now, updatedAt: now }).where(eq(operationalTasks.ticketReference, ticket.reference));
    } else if (action === "start") {
      nextStatus = "İşlemde";
      detail = `${destination.name} birimi görevi işleme aldı; sorumlu rol ${destination.assignedRole}.`;
      await claimTicket({ status: nextStatus, updatedAt: now });
      await db.update(operationalTasks).set({ status: "in_progress", updatedAt: now }).where(eq(operationalTasks.ticketReference, ticket.reference));
    } else if (action === "resolve") {
      const [coordination] = await db.select().from(patientCoordination).where(eq(patientCoordination.ticketReference,ticket.reference)).limit(1);
      if (coordination && (coordination.state !== "completed" || coordination.notificationStatus !== "recorded")) throw new SecurityError(409,"Koordinasyon ve hasta bilgilendirmesi tamamlanmadan talep kapatılamaz.","COORDINATION_PENDING");
      nextStatus = "Çözüldü";
      detail = `${destination.name} birimi görevi sonuçlandırdı. Kapanış denetim izine işlendi.`;
      await claimTicket({ status: nextStatus, updatedAt: now });
      await db.update(operationalTasks).set({ status: "completed", updatedAt: now }).where(eq(operationalTasks.ticketReference, ticket.reference));
    } else if (action === "transfer") {
      const [coordination] = await db.select().from(patientCoordination).where(eq(patientCoordination.ticketReference,ticket.reference)).limit(1);
      if (coordination && coordination.state !== "assessment") throw new SecurityError(409,"Birim değişikliği öncesinde koordinasyonda yeniden planlama açın.","REPLAN_REQUIRED");
      if (typeof payload.targetUnitCode !== "string" || !HOSPITAL_UNITS.some((unit) => unit.code === payload.targetUnitCode)) {
        return Response.json({ error: "Geçerli hedef birim seçilmelidir.", code: "INVALID_UNIT" }, { status: 400 });
      }
      const from = destination;
      destination = findUnit(payload.targetUnitCode);
      nextStatus = "Bekliyor";
      detail = `${from.name} → ${destination.name}. Görev ${destination.assignedRole} kuyruğuna taşındı; yeni birim kabulü bekleniyor.`;
      if (destination.code === from.code) return Response.json({ error: "Talep zaten bu birimde.", code: "NO_STATE_CHANGE" }, { status: 409 });
      await claimTicket({ previousUnitCode: from.code, unitCode: destination.code, unit: destination.name, assignedRole: destination.assignedRole, status: nextStatus, acceptedBy: null, acceptedAt: null, updatedAt: now, slaDueAt: new Date(now.getTime() + destination.slaMinutes * 60_000) });
      await db.update(operationalTasks).set({ unitCode: destination.code, assignedRole: destination.assignedRole, status: "queued", acceptedBy: null, acceptedAt: null, dueAt: new Date(now.getTime() + destination.slaMinutes * 60_000), updatedAt: now }).where(eq(operationalTasks.ticketReference, ticket.reference));
      await db.insert(ticketEvents).values({ ticketReference: ticket.reference, eventType, actor: actor.email, fromUnitCode: from.code, toUnitCode: destination.code, detail, createdAt: now });
    } else {
      return Response.json({ error: "Geçersiz talep işlemi.", code: "INVALID_ACTION" }, { status: 400 });
    }

    if (action !== "transfer") await db.insert(ticketEvents).values({ ticketReference: ticket.reference, eventType, actor: actor.email, fromUnitCode: destination.code, toUnitCode: destination.code, detail, createdAt: now });
    await db.insert(automationEvents).values({ ticketReference: ticket.reference, rule: `Talep işlemi · ${action}`, outcome: detail, unitCode: destination.code, eventType: "ticket_action", actor: actor.email });
    await appendAudit(db, { actor: actor.email, action: `ticket.${action}`, resource: ticket.reference, detail: `${ticket.unitCode}->${destination.code}; status:${nextStatus}` });
    const nonce = crypto.randomUUID();
    await db.insert(workflowJobs).values({ jobKey: `${ticket.reference}:${action}:${nonce}`, idempotencyKey: `${ticket.reference}:${action}:${nonce}`, correlationId: nonce, ticketReference: ticket.reference, ruleCode: action === "transfer" ? "UNIT_TRANSFER" : "STATUS_CHANGED", payload: JSON.stringify({ status: nextStatus, unit: destination.name, unitCode: destination.code }) });
    await runWorkflowCycle(db, "ticket-action-worker", 10);
    const [updatedTicket] = await db.select().from(tickets).where(eq(tickets.id, ticket.id)).limit(1);
    const [task] = await db.select().from(operationalTasks).where(eq(operationalTasks.ticketReference, ticket.reference)).limit(1);
    return Response.json({
      ticket: updatedTicket,
      task,
      destination: { unitCode: destination.code, unitName: destination.name, assignedRole: destination.assignedRole, taskReference: task?.reference, queueStatus: task?.status },
      event: { eventType, detail, at: now.toISOString() },
    });
  } catch (error) {
    return securityResponse(error, request);
  }
}

function normalizeAction(action: unknown, legacyStatus: unknown) {
  if (typeof action === "string") return action;
  if (legacyStatus === "Kabul edildi") return "accept";
  if (legacyStatus === "İşlemde") return "start";
  if (legacyStatus === "Çözüldü") return "resolve";
  return "";
}
