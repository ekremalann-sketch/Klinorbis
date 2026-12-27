import { getDb } from "../../../db";
import { operationsReport } from "../../../lib/ops-report";
import { enforceRateLimit, requireActor, securityResponse } from "../../../lib/security";

export const dynamic = "force-dynamic";
// Operasyon raporu (salt okur). ?gun=1|7|30
export async function GET(request: Request) {
  try {
    const actor = await requireActor(request, "kurum");
    await enforceRateLimit(request, actor, "operations-report.read", 60, 60);
    const days = Number(new URL(request.url).searchParams.get("gun") ?? 7);
    return Response.json(await operationsReport(getDb(), actor, [1, 7, 30].includes(days) ? days : 7), { headers: { "cache-control": "no-store, private" } });
  } catch (error) { return securityResponse(error, request); }
}
