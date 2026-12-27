import { getDb } from "../../../db";
import {
  acceptChain,
  approveChain,
  completeChain,
  createChain,
  listChains,
  loadRoutingOverrides,
  rejectChain,
  transferChain,
} from "../../../lib/chain-tracker";
import { INTAKE_CHANNELS, isIntakeChannel, suggestNonClinicalRoute } from "../../../lib/guided-intake";
import { HOSPITAL_UNITS } from "../../../lib/hospital-units";
import { EMERGENCY_NOTICE_TEXT } from "../../../lib/privacy";
import {
  assertBrowserMutation,
  assertJsonRequest,
  enforceRateLimit,
  requireActor,
  requireOperationalWriter,
  securityResponse,
} from "../../../lib/security";
import { REQUEST_TYPES } from "../../../lib/unit-directory";

export async function GET(request: Request) {
  try {
    const actor = await requireActor(request);
    const db = getDb();
    const url = new URL(request.url);
    const status = url.searchParams.get("status");
    const channel = url.searchParams.get("channel");
    const unitCode = url.searchParams.get("unitCode");
    const chains = await listChains(db, actor, { status, channel, unitCode });

    return Response.json({
      actor: {
        email: actor.email,
        label: actor.label,
        role: actor.role,
        unitCodes: actor.unitCodes,
        canSeeAllUnits: actor.canSeeAllUnits,
      },
      emergencyNotice: EMERGENCY_NOTICE_TEXT,
      channels: INTAKE_CHANNELS,
      requestTypes: REQUEST_TYPES.map((t) => ({
        code: t.code,
        label: t.label,
        group: t.group,
        defaultUnit: t.defaultUnit,
        minutes: t.minutes,
        hint: t.hint,
      })),
      units: HOSPITAL_UNITS.map((u) => ({ code: u.code, name: u.name, kind: u.kind })),
      chains,
      generatedAt: Date.now(),
    });
  } catch (error) {
    return securityResponse(error, request);
  }
}

export async function POST(request: Request) {
  try {
    assertJsonRequest(request);
    assertBrowserMutation(request);
    const actor = await requireActor(request);
    const body = (await request.json()) as Record<string, unknown>;
    const action = typeof body.action === "string" ? body.action : "";
    const db = getDb();

    if (action === "suggest") {
      await enforceRateLimit(request, actor, "intake.suggest", 120, 60);
      const overrides = await loadRoutingOverrides(db);
      const query = typeof body.query === "string" ? body.query : null;
      const typeCode =
        typeof body.requestTypeCode === "string"
          ? body.requestTypeCode
          : typeof body.type === "string"
            ? body.type
            : null;
      const suggestion = suggestNonClinicalRoute({
        channel: isIntakeChannel(body.channel) ? body.channel : "Telefon",
        requestTypeCode: typeCode,
        description: query,
        routingOverrides: overrides,
      });
      return Response.json({ suggestion });
    }

    requireOperationalWriter(actor);
    await enforceRateLimit(request, actor, "intake.mutate", 60, 60);
    const reference = typeof body.reference === "string" ? body.reference.trim() : "";

    if (action === "create") {
      const result = await createChain(db, actor, {
        sourceChannel: body.sourceChannel,
        callerRef: body.callerRef,
        requestTypeCode: body.requestTypeCode,
        title: body.title,
        location: body.location,
        targetUnitCode: body.targetUnitCode,
      });
      return Response.json(result, { status: 201 });
    }

    if (!reference) {
      return Response.json({ error: "Süreç referansı zorunludur.", code: "INVALID_REFERENCE" }, { status: 400 });
    }

    if (action === "accept") {
      const chain = await acceptChain(db, actor, reference);
      return Response.json({ chain });
    }
    if (action === "approve") {
      const chain = await approveChain(db, actor, reference, {
        reason: body.reason,
        nextUnitCode: body.nextUnitCode,
      });
      return Response.json({ chain });
    }
    if (action === "reject") {
      const chain = await rejectChain(db, actor, reference, {
        reason: body.reason,
        returnToPrevious: body.returnToPrevious,
      });
      return Response.json({ chain });
    }
    if (action === "transfer") {
      const chain = await transferChain(db, actor, reference, {
        nextUnitCode: body.nextUnitCode,
        reason: body.reason,
      });
      return Response.json({ chain });
    }
    if (action === "complete") {
      const chain = await completeChain(db, actor, reference, {
        reason: body.reason,
      });
      return Response.json({ chain });
    }

    return Response.json({ error: "Geçersiz süreç işlemi.", code: "INVALID_ACTION" }, { status: 400 });
  } catch (error) {
    return securityResponse(error, request);
  }
}
