import { getDb } from "../../../db";
import { confirmReceipt, decideRequest, issueRequest, receiveStock, requestStock, saveItem, stockBoard } from "../../../lib/stock";
import { assertBrowserMutation, assertJsonRequest, enforceRateLimit, requireActor, requireOperationalWriter, SecurityError, securityResponse } from "../../../lib/security";

export const dynamic = "force-dynamic";
const noStore = { "cache-control": "no-store, private" };

// Depo. GET → malzemeler, uyarılar ve istekler. POST { action: item | receive | request | approve | reject | issue | confirm | return, … }
export async function GET(request: Request) {
  try {
    const actor = await requireActor(request);
    await enforceRateLimit(request, actor, "stock.read", 240, 60);
    const reference = new URL(request.url).searchParams.get("istek");
    return Response.json(await stockBoard(getDb(), actor, reference && /^[A-Z0-9-]{6,40}$/.test(reference) ? reference : null), { headers: noStore });
  } catch (error) { return securityResponse(error, request); }
}

export async function POST(request: Request) {
  try {
    assertJsonRequest(request, 4096);
    assertBrowserMutation(request);
    const actor = await requireActor(request);
    requireOperationalWriter(actor);
    await enforceRateLimit(request, actor, "stock.write", 60, 60);
    const b = await request.json() as Record<string, unknown>, db = getDb();
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new SecurityError(400, "Geçersiz istek.", "INVALID_JSON");
    const reference = String(b.reference ?? "");
    let result: unknown;
    switch (b.action) {
      case "item": result = await saveItem(db, actor, b); break;
      case "receive": result = await receiveStock(db, actor, b); break;
      case "request": result = await requestStock(db, actor, b); break;
      case "approve": result = await decideRequest(db, actor, reference, true, null); break;
      case "reject": result = await decideRequest(db, actor, reference, false, b.reason); break;
      case "issue": result = await issueRequest(db, actor, reference); break;
      case "confirm": result = await confirmReceipt(db, actor, reference, true, null); break;
      case "return": result = await confirmReceipt(db, actor, reference, false, b.reason); break;
      default: throw new SecurityError(400, "Bilinmeyen işlem.", "UNKNOWN_ACTION");
    }
    return Response.json({ ok: true, result }, { headers: noStore });
  } catch (error) { return securityResponse(error, request); }
}
