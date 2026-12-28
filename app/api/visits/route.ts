import { getDb } from "../../../db";
import { acceptStep, callPatient, cancelAdmission, cancelVisit, decideAdmission, decideDischarge, finishStep, openVisit, rejectStep, requestTest, rerouteVisit, retryStep, saveFlowSetting, undoDischarge, visitBoard } from "../../../lib/patient-visits";
import { assertBrowserMutation, assertJsonRequest, enforceRateLimit, requireActor, requireOperationalWriter, SecurityError, securityResponse } from "../../../lib/security";

export const dynamic = "force-dynamic";
const noStore = { "cache-control": "no-store, private" };
const REF = /^[A-Z0-9-]{6,40}$/;

// Hasta akışı. GET → liste, birimin bekleyen adımları ve (ziyaret=…) zaman çizelgesi. POST { action, … } → adım işlemleri.
export async function GET(request: Request) {
  try {
    const actor = await requireActor(request);
    await enforceRateLimit(request, actor, "visits.read", 240, 60);
    const url = new URL(request.url), reference = url.searchParams.get("ziyaret");
    return Response.json(await visitBoard(getDb(), actor, { reference: reference && REF.test(reference) ? reference : null, closed: url.searchParams.get("durum") === "kapali" }), { headers: noStore });
  } catch (error) { return securityResponse(error, request); }
}

export async function POST(request: Request) {
  try {
    assertJsonRequest(request, 4096);
    assertBrowserMutation(request);
    const actor = await requireActor(request);
    requireOperationalWriter(actor);
    await enforceRateLimit(request, actor, "visits.write", 60, 60);
    const b = await request.json() as Record<string, unknown>, db = getDb();
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new SecurityError(400, "Geçersiz istek.", "INVALID_JSON");
    const reference = String(b.reference ?? "");
    const handlers: Record<string, () => Promise<unknown>> = {
      open: () => openVisit(db, actor, b), reroute: () => rerouteVisit(db, actor, reference, b), cancel: () => cancelVisit(db, actor, reference, b),
      call: () => callPatient(db, actor, reference, b), accept: () => acceptStep(db, actor, reference, b), reject: () => rejectStep(db, actor, reference, b), finish: () => finishStep(db, actor, reference, b), retry: () => retryStep(db, actor, reference),
      test: () => requestTest(db, actor, reference, b), admit: () => decideAdmission(db, actor, reference, b), "admit.cancel": () => cancelAdmission(db, actor, reference, b),
      discharge: () => decideDischarge(db, actor, reference, b), "discharge.undo": () => undoDischarge(db, actor, reference, b), setting: () => saveFlowSetting(db, actor, b),
    };
    const action = String(b.action ?? "");
    if (!Object.hasOwn(handlers, action)) throw new SecurityError(400, "Bilinmeyen işlem.", "UNKNOWN_ACTION");
    if (!["open", "setting"].includes(action) && !REF.test(reference)) throw new SecurityError(400, "Kayıt numarası gerekli.", "INVALID_REFERENCE");
    return Response.json({ ok: true, result: await handlers[action]() }, { status: action === "open" ? 201 : 200, headers: noStore });
  } catch (error) { return securityResponse(error, request); }
}
