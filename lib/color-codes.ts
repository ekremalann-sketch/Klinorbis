// KG2: renkli kodlar. Tek dokunuşla kod çağrısı; ilgili ekip birimlerine ve operasyon yöneticisine anında bildirim
// (web push açıksa telefona da sinyal). Çağrı → onay → varış → kapanış zamanları değişmez şekilde kaydedilir.
// Sınır: Mavi kod yalnız lojistiktir (ekibi çağırır, süreyi kaydeder); tıbbi müdahaleye yön vermez. Hasta bilgisi yok.
// Yetki sunucuda: çağrıyı her operasyon personeli yapar; onay/varış/kapanış yalnız ekip birimi üyesi veya operasyon yöneticisi.
import { getDb } from "../db";
import { eq, sql } from "drizzle-orm";
import { colorCodeTeams, emergencyCodes } from "../db/schema";
import { commitWithAudit, isStateConflict, requireRow } from "./audit";
import { findUnit, HOSPITAL_UNITS } from "./hospital-units";
import { notificationStatements, roleRecipients, unitRecipients } from "./notifications";
import { redactForDisplay, redactPII } from "./privacy";
import { requireOperationalWriter, SecurityError, type RequestActor } from "./security";
import { linkedIncidentStatement } from "./sks-operations";
import { unitExists } from "./unit-directory";
import { dispatchPush } from "./web-push";

type Statement = Parameters<typeof commitWithAudit>[1][number];
type Teams = Record<Color, string[]>;

// Ekip birimleri kurum prosedürüyle belirlenir (operasyon yöneticisi /kodlar ekranından değiştirir); aşağıdaki yalnız varsayılandır.
export const COLOR_CODES = {
  mavi: { label: "Mavi kod", meaning: "Acil tıbbi müdahale ekibi çağrısı (yalnız ekip çağırma ve süre kaydı)", teams: ["ACS", "ANR", "ACY"] },
  beyaz: { label: "Beyaz kod", meaning: "Çalışana şiddet veya tehdit", teams: ["GVN"] },
  pembe: { label: "Pembe kod", meaning: "Bebek veya çocuk kaçırma girişimi", teams: ["GVN"] },
  kirmizi: { label: "Kırmızı kod", meaning: "Yangın", teams: ["GVN", "TKH", "ISG"] },
  turuncu: { label: "Turuncu kod", meaning: "Hastane prosedüründe tanımlı tehlikeli madde / KBRN durumu", teams: ["GVN", "ISG", "ACY"] },
} as const;
type Color = keyof typeof COLOR_CODES;
type Row = { id: number; reference: string; color: Color; location: string; drill: number; called_by: string; called_at: number; acked_by: string | null; acked_at: number | null; arrived_by: string | null; arrived_at: number | null; closed_by: string | null; closed_at: number | null; close_note: string | null };

const d1 = () => {
  const d = (globalThis as typeof globalThis & { __KLINORBIS_DB?: D1Database }).__KLINORBIS_DB;
  if (!d) throw new SecurityError(503, "Veritabanı kullanılamıyor.", "DATABASE_UNAVAILABLE");
  return d;
};
const MANAGERS = ["operations_manager", "unit_manager"];
async function teamMap(): Promise<Teams> {
  const rows = await getDb().select().from(colorCodeTeams);
  return Object.fromEntries((Object.keys(COLOR_CODES) as Color[]).map((c) => {
    const own = rows.filter((r) => r.color === c && unitExists(r.unitCode)).map((r) => r.unitCode);
    return [c, own.length ? own : [...COLOR_CODES[c].teams]];
  })) as Teams;
}
const isTeam = (actor: RequestActor, teams: Teams, color: Color) => actor.role === "operations_manager" || teams[color].some((u) => actor.unitCodes.includes(u));
const secs = (a: number | null, b: number | null) => (a && b ? Math.round((b - a) / 1000) : null);
const view = (r: Row, actor: RequestActor, teams: Teams) => ({
  reference: r.reference, color: r.color, label: COLOR_CODES[r.color].label, location: r.location, drill: !!r.drill,
  calledAt: r.called_at, ackedAt: r.acked_at, arrivedAt: r.arrived_at, closedAt: r.closed_at,
  ackSeconds: secs(r.called_at, r.acked_at), arriveSeconds: secs(r.called_at, r.arrived_at), closeNote: r.close_note,
  next: r.closed_at ? null : !isTeam(actor, teams, r.color) ? null : !r.acked_at ? "ack" : !r.arrived_at ? "arrive" : "close",
});

export async function listCodes(actor: RequestActor) {
  const teams = await teamMap();
  const open = (await d1().prepare("SELECT * FROM emergency_codes WHERE closed_at IS NULL ORDER BY called_at DESC LIMIT 50").all<Row>()).results;
  const history = MANAGERS.includes(actor.role)
    ? (await d1().prepare("SELECT * FROM emergency_codes WHERE closed_at IS NOT NULL ORDER BY called_at DESC LIMIT 50").all<Row>()).results
      .filter((r) => actor.role === "operations_manager" || isTeam(actor, teams, r.color))
    : [];
  return {
    open: open.map((r) => view(r, actor, teams)), history: history.map((r) => view(r, actor, teams)),
    colors: Object.entries(COLOR_CODES).map(([code, c]) => ({ code, label: c.label, meaning: c.meaning, teams: teams[code as Color].map((u) => findUnit(u).name), teamCodes: teams[code as Color] })),
    canDrill: MANAGERS.includes(actor.role), canSetTeams: actor.role === "operations_manager",
    ...(actor.role === "operations_manager" ? { units: HOSPITAL_UNITS.map((u) => ({ code: u.code, name: u.name })) } : {}),
  };
}

/** Kod ekiplerini kurum prosedürüne göre belirler (yalnız operasyon yöneticisi). Boş liste varsayılana döndürür. */
export async function setCodeTeams(actor: RequestActor, input: Record<string, unknown>, now = new Date()) {
  if (actor.role !== "operations_manager") throw new SecurityError(403, "Kod ekiplerini operasyon yöneticisi belirler.", "MANAGER_REQUIRED");
  const color = typeof input.color === "string" && Object.hasOwn(COLOR_CODES, input.color) ? input.color as Color : null;
  if (!color || !Array.isArray(input.units)) throw new SecurityError(400, "Kod rengini ve ekip birimlerini seçin.", "INVALID_INPUT");
  const units = [...new Set(input.units.map((u) => String(u).trim().toUpperCase()))].filter(Boolean);
  if (units.length > 8 || units.some((u) => !unitExists(u))) throw new SecurityError(400, "En çok 8 geçerli birim seçin.", "INVALID_UNIT");
  const db = getDb();
  await commitWithAudit(db, [
    db.delete(colorCodeTeams).where(eq(colorCodeTeams.color, color)),
    ...(units.length ? [db.insert(colorCodeTeams).values(units.map((unitCode) => ({ color, unitCode, updatedBy: actor.email, updatedAt: now })))] : []),
  ], [{ actor: actor.email, action: "code.teams", resource: `code:${color}`, detail: units.join(",") || "varsayılan" }]);
  return { color, units: (await teamMap())[color] };
}

export async function callCode(actor: RequestActor, input: Record<string, unknown>, now = Date.now()) {
  requireOperationalWriter(actor);
  const color = typeof input.color === "string" && Object.hasOwn(COLOR_CODES, input.color) ? input.color as Color : null;
  if (!color) throw new SecurityError(400, "Kod rengini seçin.", "INVALID_INPUT");
  const location = typeof input.location === "string" ? redactPII(input.location.trim().slice(0, 80)).maskedText : "";
  if (location.length < 2) throw new SecurityError(400, "Yeri yazın (ör. 3. kat B blok koridor).", "INVALID_INPUT");
  const drill = input.drill === true;
  if (drill && !MANAGERS.includes(actor.role)) throw new SecurityError(403, "Tatbikatı yalnız yönetici başlatır; gerçek çağrı her zaman açıktır.", "DRILL_MANAGER_ONLY");
  // Aynı yerden aynı renk 2 dakika içinde tekrar çağrılırsa yeni kayıt açılmaz (çift dokunuş).
  const dup = await d1().prepare("SELECT reference FROM emergency_codes WHERE color=? AND location=? AND closed_at IS NULL AND called_at>?").bind(color, location, now - 120_000).first<string>("reference");
  if (dup) return { reference: dup, duplicate: true };
  const c = COLOR_CODES[color];
  const reference = `KOD-${now.toString(36).toUpperCase()}${crypto.randomUUID().slice(0, 3).toUpperCase()}`;
  const db = getDb();
  const recipients = [...new Set([...(await Promise.all((await teamMap())[color].map((u) => unitRecipients(db, u)))).flat(), ...await roleRecipients(db, "operations_manager")])];
  const title = `${drill ? "TATBİKAT · " : ""}${c.label}: ${location}`;
  // Kayıt, ekip bildirimi ve denetim izi birlikte yazılır: bildirimi gitmemiş bir çağrı kaydı kalmaz; hata olursa
  // görevli hatayı görür ve yeniden bastığında çağrı baştan yapılır.
  try { await commitWithAudit(db, [
    ...requireRow(db, sql`SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM emergency_codes WHERE color=${color} AND location=${location} AND closed_at IS NULL AND called_at>${now - 120_000})`),
    db.insert(emergencyCodes).values({ reference, color, location, drill: drill ? 1 : 0, calledBy: actor.email, calledAt: now }),
    ...notificationStatements(db, recipients, { kind: "code", title, detail: c.meaning, path: "/kodlar", key: `code:${reference}` }, new Date(now)),
  ], [{ actor: actor.email, action: "code.called", resource: reference, detail: `${c.label}${drill ? " (tatbikat)" : ""} · ${location}` }]); }
  catch (error) {
    // Aynı anda ikinci dokunuş: ilk çağrı (bildirimleriyle birlikte) yazıldı, ona bağlanılır.
    const first = isStateConflict(error) ? await d1().prepare("SELECT reference FROM emergency_codes WHERE color=? AND location=? AND closed_at IS NULL AND called_at>?").bind(color, location, now - 120_000).first<string>("reference") : null;
    if (first) return { reference: first, duplicate: true };
    throw error;
  }
  // Telefon sinyali en iyi çabadır; anahtar yoksa no-op. Uygulama içi bildirim zaten yazıldı.
  await dispatchPush().catch(() => undefined);
  return { reference, duplicate: false, notified: recipients.length };
}

/** Onay, varış ve kapanış: her adım bir kez kaydedilir (ilk yapanın adı ve zamanı); sıra atlanamaz. */
export async function advanceCode(actor: RequestActor, input: Record<string, unknown>, now = Date.now()) {
  const reference = typeof input.reference === "string" ? input.reference.slice(0, 40) : "";
  const r = await d1().prepare("SELECT * FROM emergency_codes WHERE reference=?").bind(reference).first<Row>();
  if (!r) throw new SecurityError(404, "Kod kaydı bulunamadı.", "NOT_FOUND");
  if (!isTeam(actor, await teamMap(), r.color)) throw new SecurityError(403, "Bu kodu yalnız ilgili ekip veya operasyon yöneticisi ilerletir.", "TEAM_ONLY");
  const db = getDb(), label = `${COLOR_CODES[r.color].label}${r.drill ? " (tatbikat)" : ""}`;
  let set: Partial<typeof emergencyCodes.$inferInsert>, expected: ReturnType<typeof sql>, action: string;
  const extra: Statement[] = [];
  switch (input.step) {
    case "ack": set = { ackedBy: actor.email, ackedAt: now }; expected = sql`acked_at IS NULL`; action = "code.acked"; break;
    case "arrive": set = { arrivedBy: actor.email, arrivedAt: now }; expected = sql`acked_at IS NOT NULL AND arrived_at IS NULL`; action = "code.arrived"; break;
    case "close": {
      if (!r.arrived_at) throw new SecurityError(409, "Ekip varışı kaydedilmeden kod kapatılamaz.", "CODE_STATE");
      const note = typeof input.note === "string" ? redactForDisplay(input.note.trim().slice(0, 300)) : "";
      if (note.length < 5) throw new SecurityError(422, "Kapatmak için kısa olay notu yazın (en az 5 karakter, hasta bilgisi olmadan).", "CLOSE_NOTE_REQUIRED");
      set = { closedBy: actor.email, closedAt: now, closeNote: note }; expected = sql`arrived_at IS NOT NULL`; action = "code.closed";
      // Gerçek çağrı kapandığında Kalite biriminde değerlendirme kaydı kendiliğinden açılır (tatbikatta açılmaz).
      if (!r.drill) {
        const linked = linkedIncidentStatement(db, { kind: "kod_degerlendirme", unitCode: actor.unitCodes[0] ?? (await teamMap())[r.color][0], ownerUnit: "KLT", sourceRef: r.reference, reporter: "klinorbis-otomasyon", summary: `${label}, ${r.location}. Kapanış notu: ${note}` }, new Date(now));
        extra.push(linked.statement, ...notificationStatements(db, await unitRecipients(db, "KLT"), { kind: "task", title: `Değerlendirme kaydı açıldı: ${label}`, detail: r.location, path: "/sks-kalite", key: `code-review:${r.reference}` }, new Date(now)));
      }
      break;
    }
    default: throw new SecurityError(400, "Bilinmeyen adım.", "INVALID_INPUT");
  }
  try {
    await commitWithAudit(db, [
      ...requireRow(db, sql`SELECT 1 FROM emergency_codes WHERE id=${r.id} AND closed_at IS NULL AND ${expected}`),
      db.update(emergencyCodes).set(set).where(eq(emergencyCodes.id, r.id)), ...extra,
    ], [{ actor: actor.email, action, resource: r.reference, detail: `${label} · +${Math.round((now - r.called_at) / 1000)} sn` }]);
  } catch (error) {
    if (isStateConflict(error)) throw new SecurityError(409, "Bu adım zaten kaydedildi veya sırası gelmedi; listeyi yenileyin.", "CODE_STATE");
    throw error;
  }
  return { reference: r.reference, step: input.step };
}
