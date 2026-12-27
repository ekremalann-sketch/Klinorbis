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
  SKS_PERIODS,
  updateQualityIncident,
  updateWasteStorage,
  verifySksCheck,
} from "../../../lib/sks-operations";

export async function GET(request: Request) {
  try {
    const actor = await requireActor(request, "kurum");
    const db = getDb();
    const page = Number(new URL(request.url).searchParams.get("page") ?? 1);
    const data = await getSksSnapshot(db, actor, Date.now(), Number.isSafeInteger(page) && page > 0 && page < 10_000 ? page : 1);
    return Response.json({
      actor: {
        email: actor.email,
        label: actor.label,
        role: actor.role,
        unitCodes: actor.unitCodes,
        canSeeAllUnits: actor.canSeeAllUnits,
      },
      categories: SKS_CHECK_CATEGORIES,
      periods: SKS_PERIODS,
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
    const actor = await requireActor(request, "kurum");
    requireOperationalWriter(actor);
    await enforceRateLimit(request, actor, "sks.mutate", 60, 60);

    const body = (await request.json()) as Record<string, unknown>;
    const action = typeof body.action === "string" ? body.action : "";
    const db = getDb();

    const handlers: Record<string, { status: number; run: () => Promise<unknown> }> = {
      "create-check": { status: 201, run: () => createSksCheck(db, actor, body) },
      "verify-check": { status: 200, run: () => verifySksCheck(db, actor, body) },
      "create-waste": { status: 201, run: () => createWasteLog(db, actor, body) },
      "update-waste": { status: 200, run: () => updateWasteStorage(db, actor, body) },
      "handover-waste": { status: 200, run: () => handoverWasteLog(db, actor, body) },
      "create-document": { status: 201, run: () => createQualityDocument(db, actor, body) },
      "decide-document": { status: 200, run: () => decideQualityDocument(db, actor, body) },
      "create-incident": { status: 201, run: () => createQualityIncident(db, actor, body) },
      "update-incident": { status: 200, run: () => updateQualityIncident(db, actor, body) },
    };

    if (!Object.hasOwn(handlers, action)) {
      return Response.json({ error: "Geçersiz SKS işlemi.", code: "INVALID_ACTION" }, { status: 400 });
    }
    const entry = handlers[action];
    return Response.json(await entry.run(), { status: entry.status });
  } catch (error) {
    return securityResponse(error, request);
  }
}
