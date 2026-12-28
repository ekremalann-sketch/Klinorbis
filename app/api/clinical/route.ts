import { getDb } from "../../../db";
import { demoWritesAllowed } from "../../../lib/automation-policy";
import { seedClinicalTraining } from "../../../lib/clinical-training";
import { addCharge, addRecord, advanceOrder, cancelPayment, cashDesk, catalogView, createOrders, hospitalToday, markSeen, patientFile, recordProcedure, saveService, takePayment, voidCharge, worklist } from "../../../lib/clinical-file";
import { assertBrowserMutation, assertJsonRequest, enforceRateLimit, requireActor, requireOperationalWriter, SecurityError, securityResponse } from "../../../lib/security";
import { ORDER_KINDS, type OrderKind } from "../../../lib/visit-steps";

export const dynamic = "force-dynamic";
const noStore = { "cache-control": "no-store, private" };
const REF = /^[A-Z0-9-]{6,40}$/;

// Hasta dosyası. GET ?ekran=bugun|liste|dosya|vezne|katalog. POST { action, reference, … } → istem, sonuç, kayıt ve vezne işlemleri.
export async function GET(request: Request) {
  try {
    const actor = await requireActor(request), db = getDb(), url = new URL(request.url), screen = url.searchParams.get("ekran") ?? "bugun", q = (url.searchParams.get("ara") ?? "").slice(0, 40);
    await enforceRateLimit(request, actor, "clinical.read", 300, 60);
    const reply = (data: unknown) => Response.json(data, { headers: noStore });
    if (screen === "bugun") { if (demoWritesAllowed()) await seedClinicalTraining(db); return reply(await hospitalToday(db, actor, q)); }
    if (screen === "liste") {
      const kinds = (url.searchParams.get("tur") ?? "").split(",").filter((k): k is OrderKind => (ORDER_KINDS as readonly string[]).includes(k));
      return reply(await worklist(db, actor, kinds.length ? kinds : [...ORDER_KINDS], url.searchParams.get("durum") === "biten"));
    }
    if (screen === "dosya") {
      const reference = url.searchParams.get("ziyaret") ?? "";
      if (!REF.test(reference)) throw new SecurityError(400, "Ziyaret numarası gerekli.", "INVALID_REFERENCE");
      return reply(await patientFile(db, actor, reference));
    }
    if (screen === "vezne") return reply(await cashDesk(db, actor, q));
    if (screen === "katalog") return reply(await catalogView(db, actor));
    throw new SecurityError(404, "Ekran bulunamadı.", "UNKNOWN_SCREEN");
  } catch (error) { return securityResponse(error, request); }
}

export async function POST(request: Request) {
  try {
    assertJsonRequest(request, 32_768);
    assertBrowserMutation(request);
    const actor = await requireActor(request);
    requireOperationalWriter(actor);
    await enforceRateLimit(request, actor, "clinical.write", 90, 60);
    const b = await request.json() as Record<string, unknown>, db = getDb();
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new SecurityError(400, "Geçersiz istek.", "INVALID_JSON");
    const reference = String(b.reference ?? ""), action = String(b.action ?? "");
    const handlers: Record<string, () => Promise<unknown>> = {
      order: () => createOrders(db, actor, reference, b), advance: () => advanceOrder(db, actor, reference, b), procedure: () => recordProcedure(db, actor, reference, b), seen: () => markSeen(db, actor, reference), record: () => addRecord(db, actor, reference, b),
      "charge.add": () => addCharge(db, actor, reference, b), "charge.void": () => voidCharge(db, actor, reference, b), pay: () => takePayment(db, actor, reference, b), "pay.cancel": () => cancelPayment(db, actor, reference, b), service: () => saveService(db, actor, b),
    };
    if (!Object.hasOwn(handlers, action)) throw new SecurityError(400, "Bilinmeyen işlem.", "UNKNOWN_ACTION");
    if (action !== "service" && !REF.test(reference)) throw new SecurityError(400, "Kayıt numarası gerekli.", "INVALID_REFERENCE");
    return Response.json({ ok: true, result: await handlers[action]() }, { headers: noStore });
  } catch (error) { return securityResponse(error, request); }
}
