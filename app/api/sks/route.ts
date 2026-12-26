import { getDb } from "../../../db";
import { HOSPITAL_UNITS } from "../../../lib/hospital-units";
import {
  assertBrowserMutation,
  assertJsonRequest,
  enforceRateLimit,
  requireActor,
  requireOperationalWriter,
  securityResponse,
} from "../../../lib/security";
import {
  createQualityDocument,
  createQualityIncident,
  createSksCheck,
  createWasteLog,
  decideQualityDocument,
  getSksSnapshot,
  handoverWasteLog,
  INCIDENT_KINDS,
  SKS_CHECK_CATEGORIES,
  updateQualityIncident,
  verifySksCheck,
} from "../../../lib/sks-operations";

export async function GET(request: Request) {
  try {
    const actor = await requireActor(request);
    const db = getDb();
    const data = await getSksSnapshot(db, actor);
    return Response.json({
      actor: {
        email: actor.email,
        label: actor.label,
        role: actor.role,
        unitCodes: actor.unitCodes,
        canSeeAllUnits: actor.canSeeAllUnits,
      },
      categories: SKS_CHECK_CATEGORIES,
      incidentKinds: INCIDENT_KINDS,
      units: HOSPITAL_UNITS.map((u) => ({ code: u.code, name: u.name })),
      ...data,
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
    requireOperationalWriter(actor);
    await enforceRateLimit(request, actor, "sks.mutate", 60, 60);

    const body = (await request.json()) as Record<string, unknown>;
    const action = typeof body.action === "string" ? body.action : "";
    const db = getDb();

    if (action === "create-check") {
      return Response.json(await createSksCheck(db, actor, body), { status: 201 });
    }
    if (action === "verify-check") {
      return Response.json(await verifySksCheck(db, actor, body));
    }
    if (action === "create-waste") {
      return Response.json(await createWasteLog(db, actor, body), { status: 201 });
    }
    if (action === "handover-waste") {
      return Response.json(await handoverWasteLog(db, actor, body));
    }
    if (action === "create-document") {
      return Response.json(await createQualityDocument(db, actor, body), { status: 201 });
    }
    if (action === "decide-document") {
      return Response.json(await decideQualityDocument(db, actor, body));
    }
    if (action === "create-incident") {
      return Response.json(await createQualityIncident(db, actor, body), { status: 201 });
    }
    if (action === "update-incident") {
      return Response.json(await updateQualityIncident(db, actor, body));
    }

    return Response.json({ error: "Geçersiz SKS işlemi.", code: "INVALID_ACTION" }, { status: 400 });
  } catch (error) {
    return securityResponse(error, request);
  }
}
