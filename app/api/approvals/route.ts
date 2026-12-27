import { and, eq, ne, sql } from "drizzle-orm";
import { getDb } from "../../../db";
import {
  approvals,
  automationEvents,
  callSessions,
  operationalTasks,
  ticketEvents,
  physicianAbsences,
  tickets,
} from "../../../db/schema";
import { redactPII } from "../../../lib/privacy";
import { absenceDecisionStatements } from "../../../lib/patient-access-store";
import { commitWithAudit, isStateConflict, requireRow, type AuditEntry } from "../../../lib/audit";
import { unitExists } from "../../../lib/unit-directory";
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

// Çağrı görevlisi, gizlilik ve güvenlik rolleri kayıtları izleyebilir ama
// klinik devir / birim onayı kararı veremez.
const APPROVAL_DECIDER_ROLES = new Set<SystemRole>(["operations_manager", "unit_manager", "clinician"]);

export async function POST(request: Request) {
  try {
    assertJsonRequest(request);
    assertBrowserMutation(request);
    const actor = await requireActor(request);
    await enforceRateLimit(request, actor, "approvals.decide", 40, 60);
    const body = (await request.json()) as {
      reference?: unknown;
      decision?: unknown;
      note?: unknown;
      targetUnitCode?: unknown;
    };
    if (
      typeof body.reference !== "string" ||
      (body.decision !== "approve" && body.decision !== "reject" && body.decision !== "transfer")
    ) {
      return Response.json(
        { error: "Geçersiz onay kararı.", code: "INVALID_DECISION" },
        { status: 400 },
      );
    }
    const note = body.note
      ? redactPII(cleanText(body.note, "Karar notu", 2, 500)).maskedText
      : body.decision === "approve"
        ? "Yetkili insan onayı verildi."
        : body.decision === "transfer"
          ? "Onay bir sonraki birime aktarıldı."
          : "Yetkili insan onayı reddedildi.";
    const db = getDb();
    const [approval] = await db
      .select()
      .from(approvals)
      .where(eq(approvals.reference, body.reference))
      .limit(1);
    if (!approval)
      return Response.json(
        { error: "Onay kaydı bulunamadı.", code: "NOT_FOUND" },
        { status: 404 },
      );
    requireUnitAccess(actor, approval.unitCode);
    if (!APPROVAL_DECIDER_ROLES.has(actor.role)) {
      throw new SecurityError(403, "Onay kararı yalnız operasyon yöneticisi, birim yöneticisi veya klinik rol tarafından verilebilir.", "APPROVAL_ROLE_REQUIRED");
    }
    if (approval.status !== "pending")
      return Response.json(
        {
          error: "Bu onay daha önce karara bağlanmış.",
          code: "ALREADY_DECIDED",
        },
        { status: 409 },
      );

    if (body.decision === "transfer") {
      const targetUnitCode = typeof body.targetUnitCode === "string" ? body.targetUnitCode.trim().toUpperCase() : "";
      if (!targetUnitCode || !unitExists(targetUnitCode) || targetUnitCode === approval.unitCode) {
        return Response.json({ error: "Aktarım için farklı ve geçerli bir hedef birim seçin.", code: "INVALID_UNIT" }, { status: 400 });
      }
      const now = new Date();
      const relatedReference = approval.ticketReference || approval.callReference || approval.reference;
      // Onay hâlâ bekliyor ve hâlâ bu birimdeyse aktarılır; aksi hâlde talep, görev, olay ve denetim satırlarının hiçbiri yazılmaz.
      const ticketReference = approval.ticketReference;
      try {
        await commitWithAudit(db, [
          ...requireRow(db, sql`SELECT 1 FROM approvals WHERE reference=${approval.reference} AND status='pending' AND unit_code=${approval.unitCode}`),
          db.update(approvals).set({ unitCode: targetUnitCode, decisionNote: note }).where(eq(approvals.reference, approval.reference)),
          ...(ticketReference ? [
            db.update(tickets).set({ previousUnitCode: approval.unitCode, unitCode: targetUnitCode, updatedAt: now }).where(eq(tickets.reference, ticketReference)),
            db.update(operationalTasks).set({ unitCode: targetUnitCode, updatedAt: now }).where(eq(operationalTasks.ticketReference, ticketReference)),
            db.insert(ticketEvents).values({ ticketReference, eventType: "approval_transferred", actor: actor.email, fromUnitCode: approval.unitCode, toUnitCode: targetUnitCode, detail: `Onay ${targetUnitCode} birimine aktarıldı. ${note}`, createdAt: now }),
          ] : []),
          db.insert(automationEvents).values({ ticketReference: relatedReference, rule: "İnsan onayı · transfer", outcome: `${approval.unitCode} → ${targetUnitCode}: ${note}`, unitCode: targetUnitCode, eventType: "approval_transfer", actor: actor.email }),
        ], [{ actor: actor.email, action: "approval.transfer", resource: approval.reference, detail: `${relatedReference}; from:${approval.unitCode}; to:${targetUnitCode}` }]);
      } catch (error) {
        if (isStateConflict(error)) throw new SecurityError(409, "Onay bu sırada başka bir işlemle değişti.", "ALREADY_DECIDED");
        throw error;
      }
      const [updated] = await db.select().from(approvals).where(eq(approvals.reference, approval.reference)).limit(1);
      return Response.json({ approval: updated, relatedReference });
    }

    // Hekim yokluğu planı: bildiren kişi, rolü ne olursa olsun, kendi planını onaylayamaz.
    const absenceReference = approval.approvalType === "absence_reschedule" ? approval.reference.replace(/^ONAY-/, "") : null;
    if (absenceReference) {
      const [absence] = await db.select().from(physicianAbsences).where(eq(physicianAbsences.reference, absenceReference)).limit(1);
      if (!absence || absence.status !== "planned") throw new SecurityError(409, "Yokluk planı onay bekleyen durumda değil.", "APPROVAL_STATE_CHANGED");
      if (absence.reportedBy === actor.email) {
        throw new SecurityError(403, "Yokluğu bildiren kişi yeniden planlamayı onaylayamaz; birimde başka bir yetkili onaylamalı.", "SELF_APPROVAL_BLOCKED");
      }
    }
    if (approval.ticketReference) {
      const [related] = await db.select().from(tickets).where(eq(tickets.reference, approval.ticketReference)).limit(1);
      if (!related || related.status !== "Personele aktarıldı") throw new SecurityError(409, "İlgili talep onay bekleyen durumda değil.", "APPROVAL_STATE_CHANGED");
    }
    if (approval.callReference) {
      const [related] = await db.select().from(callSessions).where(eq(callSessions.reference, approval.callReference)).limit(1);
      if (!related || related.status === "completed") throw new SecurityError(409, "İlgili görüşme kapalı veya bulunamadı.", "CALL_CLOSED");
    }
    const now = new Date();
    const status = body.decision === "approve" ? "approved" : "rejected";
    // Onay, ilgili kayıtlar, olay ve denetim izi tek atomik yazımdır: denetim yazılamazsa onay da verilmemiş sayılır.
    const approved = body.decision === "approve";
    const relatedReference = approval.ticketReference || approval.callReference || approval.reference;
    const taskState = { status: approved ? "accepted" : "queued", acceptedBy: approved ? actor.email : null, acceptedAt: approved ? now : null, updatedAt: now };
    const statements: Parameters<typeof commitWithAudit>[1] = [
      ...requireRow(db, sql`SELECT 1 FROM approvals WHERE reference=${approval.reference} AND status='pending' AND unit_code=${approval.unitCode}`),
      db.update(approvals).set({ status, decidedBy: actor.email, decisionNote: note, decidedAt: now }).where(eq(approvals.reference, approval.reference)),
    ];
    const audits: AuditEntry[] = [];
    if (approval.ticketReference) {
      const ticketReference = approval.ticketReference;
      statements.push(
        ...requireRow(db, sql`SELECT 1 FROM tickets WHERE reference=${ticketReference} AND status='Personele aktarıldı'`),
        db.update(tickets).set({ status: approved ? "Kabul edildi" : "İnsan incelemesi gerekli", acceptedBy: approved ? actor.email : null, acceptedAt: approved ? now : null, updatedAt: now }).where(eq(tickets.reference, ticketReference)),
        db.update(operationalTasks).set(taskState).where(eq(operationalTasks.ticketReference, ticketReference)),
        db.insert(ticketEvents).values({ ticketReference, eventType: `approval_${status}`, actor: actor.email, fromUnitCode: approval.unitCode, toUnitCode: approval.unitCode, detail: `${approval.approvalType} kararı: ${status}. ${note}`, createdAt: now }),
      );
    } else if (approval.callReference) {
      const callReference = approval.callReference;
      statements.push(
        db.update(operationalTasks).set(taskState).where(and(eq(operationalTasks.callReference, callReference), sql`exists (select 1 from call_sessions where reference = ${callReference} and status != 'completed')`)),
        db.update(callSessions).set({ lastMessageAt: now }).where(and(eq(callSessions.reference, callReference), ne(callSessions.status, "completed"))),
      );
    } else if (absenceReference) {
      const absence = await absenceDecisionStatements(db, actor, absenceReference, approved ? "approve" : "reject");
      statements.push(...(absence.statements as typeof statements));
      audits.push(...absence.audits);
    }
    statements.push(db.insert(automationEvents).values({ ticketReference: relatedReference, rule: `İnsan onayı · ${status}`, outcome: note, unitCode: approval.unitCode, eventType: "approval_decision", actor: actor.email }));
    audits.push({ actor: actor.email, action: `approval.${status}`, resource: approval.reference, detail: `${relatedReference}; unit:${approval.unitCode}` });
    try { await commitWithAudit(db, statements, audits); }
    catch (error) {
      if (isStateConflict(error)) throw new SecurityError(409, "Talep veya onay bu sırada başka bir işlemle değişti.", approval.ticketReference ? "APPROVAL_STATE_CHANGED" : "ALREADY_DECIDED");
      throw error;
    }
    const [updated] = await db
      .select()
      .from(approvals)
      .where(eq(approvals.reference, approval.reference))
      .limit(1);
    return Response.json({ approval: updated, relatedReference });
  } catch (error) {
    return securityResponse(error, request);
  }
}
