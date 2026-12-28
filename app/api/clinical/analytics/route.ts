import { getDb } from "../../../../db";
import { clinicalStats, statsCsv } from "../../../../lib/clinical-file";
import { recordRead } from "../../../../lib/read-audit";
import { enforceRateLimit, requireActor, securityResponse } from "../../../../lib/security";

export const dynamic = "force-dynamic";

// Hasta ve tetkik istatistikleri (?bas=&bit=&brans=&birim=); bicim=csv → Excel'de açılan dosya. Yalnız toplu sayı döner.
export async function GET(request: Request) {
  try {
    const actor = await requireActor(request), p = new URL(request.url).searchParams, db = getDb();
    await enforceRateLimit(request, actor, "clinical.stats", 60, 60);
    const stats = await clinicalStats(db, actor, { from: p.get("bas"), to: p.get("bit"), branch: p.get("brans"), unit: p.get("birim") });
    if (p.get("bicim") !== "csv") return Response.json(stats, { headers: { "cache-control": "no-store, private" } });
    await recordRead(actor, `clinical-stats:${stats.from}:${stats.to}`);
    return new Response(statsCsv(stats), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="klinorbis-istatistik-${stats.from}-${stats.to}.csv"`, "cache-control": "no-store, private", "x-content-type-options": "nosniff" } });
  } catch (error) { return securityResponse(error, request); }
}
