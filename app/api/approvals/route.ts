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
import { appendAudit } from "../../../lib/audit";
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
      const approvalClaim = db
        .update(approvals)
        .set({ unitCode: targetUnitCode, decisionNote: note })
        .where(and(eq(approvals.reference, approval.reference), eq(approvals.status, "pending")))
        .returning({ reference: approvals.reference });
      const [claimed] = (
        approval.ticketReference
          ? await db.batch([
              approvalClaim,
              db.update(tickets).set({ previousUnitCode: approval.unitCode, unitCode: targetUnitCode, updatedAt: now }).where(eq(tickets.reference, approval.ticketReference)),
              db.update(operationalTasks).set({ unitCode: targetUnitCode, updatedAt: now }).where(eq(operationalTasks.ticketReference, approval.ticketReference)),
              db.insert(ticketEvents).values({
                ticketReference: approval.ticketReference,
                eventType: "approval_transferred",
                actor: actor.email,
                fromUnitCode: approval.unitCode,
                toUnitCode: targetUnitCode,
                detail: `Onay ${targetUnitCode} birimine aktarıldı. ${note}`,
                createdAt: now,
              }),
            ])
          : [await approvalClaim]
      ) as [unknown[]];
      if (!claimed.length) throw new SecurityError(409, "Onay başka bir işlemle değişti.", "ALREADY_DECIDED");
      await db.insert(automationEvents).values({
        ticketReference: relatedReference,
        rule: "İnsan onayı · transfer",
        outcome: `${approval.unitCode} → ${targetUnitCode}: ${note}`,
        unitCode: targetUnitCode,
        eventType: "approval_transfer",
        actor: actor.email,
      });
      await appendAudit(db, {
        actor: actor.email,
        action: "approval.transfer",
        resource: approval.reference,
        detail: `${relatedReference}; from:${approval.unitCode}; to:${targetUnitCode}`,
      });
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
    // D1 batch is atomic. The approval claim and all related state changes commit together.
    const relatedReference = approval.ticketReference || approval.callReference || approval.reference;
    const claim = db.update(approvals).set({ status, decidedBy: actor.email, decisionNote: note, decidedAt: now })
      .where(and(eq(approvals.reference, approval.reference), eq(approvals.status, "pending"))).returning({ reference: approvals.reference });
    if (approval.ticketReference) {
      const ticketReference = approval.ticketReference;
      const claimedDecision = sql`exists (select 1 from approvals where reference = ${approval.reference} and decided_by = ${actor.email} and decided_at = ${now.getTime()} and status = ${status})`;
      const ticketUpdate = db.update(tickets).set({ status: body.decision === "approve" ? "Kabul edildi" : "İnsan incelemesi gerekli", acceptedBy: body.decision === "approve" ? actor.email : null, acceptedAt: body.decision === "approve" ? now : null, updatedAt: now })
        .where(and(eq(tickets.reference, ticketReference), eq(tickets.status, "Personele aktarıldı"), claimedDecision)).returning({ reference: tickets.reference });
      const taskUpdate = db.update(operationalTasks).set({ status: body.decision === "approve" ? "accepted" : "queued", acceptedBy: body.decision === "approve" ? actor.email : null, acceptedAt: body.decision === "approve" ? now : null, updatedAt: now })
        .where(and(eq(operationalTasks.ticketReference, ticketReference), claimedDecision, sql`exists (select 1 from tickets where reference = ${ticketReference} and updated_at = ${now.getTime()} and status = ${body.decision === "approve" ? "Kabul edildi" : "İnsan incelemesi gerekli"})`));
      const [claimed, changed] = await db.batch([claim, ticketUpdate, taskUpdate]);
      if (!claimed.length || !changed.length) throw new SecurityError(409, "Talep veya onay başka bir işlemle değişti.", "APPROVAL_STATE_CHANGED");
      await db.insert(ticketEvents).values({ ticketReference, eventType: `approval_${status}`, actor: actor.email, fromUnitCode: approval.unitCode, toUnitCode: approval.unitCode, detail: `${approval.approvalType} kararı: ${status}. ${note}`, createdAt: now });
    } else if (approval.callReference) {
      const callReference = approval.callReference;
      const claimedDecision = sql`exists (select 1 from approvals where reference = ${approval.reference} and decided_by = ${actor.email} and decided_at = ${now.getTime()} and status = ${status})`;
      const [claimed] = await db.batch([
        claim,
        db.update(operationalTasks).set({ status: body.decision === "approve" ? "accepted" : "queued", acceptedBy: body.decision === "approve" ? actor.email : null, acceptedAt: body.decision === "approve" ? now : null, updatedAt: now }).where(and(eq(operationalTasks.callReference, callReference), claimedDecision, sql`exists (select 1 from call_sessions where reference = ${callReference} and status != 'completed')`)),
        db.update(callSessions).set({ lastMessageAt: now }).where(and(eq(callSessions.reference, callReference), ne(callSessions.status, "completed"), claimedDecision)),
      ]);
      if (!claimed.length) throw new SecurityError(409, "Onay başka bir işlemle değişti.", "ALREADY_DECIDED");
    } else if (absenceReference) {
      // Onay kaydı ile yokluk planının uygulanması (öneriler, bildirimler, arama görevleri, denetim izi) tek işlemdir.
      const { statements } = await absenceDecisionStatements(db, actor, absenceReference, body.decision === "approve" ? "approve" : "reject");
      let claimed: unknown[] = [];
      try { [claimed] = await db.batch([claim, ...statements] as Parameters<typeof db.batch>[0]) as [unknown[]]; }
      catch (error) { if (/UNIQUE|constraint/i.test(`${String(error)} ${String((error as { cause?: unknown })?.cause ?? "")}`)) throw new SecurityError(409, "Onay başka bir işlemle değişti.", "ALREADY_DECIDED"); throw error; }
      if (!claimed.length) throw new SecurityError(409, "Onay başka bir işlemle değişti.", "ALREADY_DECIDED");
    } else {
      const claimed = await claim;
      if (!claimed.length) throw new SecurityError(409, "Onay başka bir işlemle değişti.", "ALREADY_DECIDED");
    }
    await db
      .insert(automationEvents)
      .values({
        ticketReference: relatedReference,
        rule: `İnsan onayı · ${status}`,
        outcome: note,
        unitCode: approval.unitCode,
        eventType: "approval_decision",
        actor: actor.email,
      });
    await appendAudit(db, {
      actor: actor.email,
      action: `approval.${status}`,
      resource: approval.reference,
      detail: `${relatedReference}; unit:${approval.unitCode}`,
    });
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
