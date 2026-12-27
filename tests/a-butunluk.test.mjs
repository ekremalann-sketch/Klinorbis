// Bütünlük ve yarış testleri: zincir, SKS, atık, onay aktarımı, renkli kod, eğitim verisi ayrımı. Yalnız sentetik veri.
import assert from "node:assert/strict";
import test from "node:test";
import { browserJson, createD1, loadRoute, ORIGIN, setRuntime } from "./helpers/route-harness.mjs";
const intake = await loadRoute("app/api/intake/route.ts"), sks = await loadRoute("app/api/sks/route.ts"), codes = await loadRoute("app/api/codes/route.ts"), approvals = await loadRoute("app/api/approvals/route.ts");
const sksLib = await loadRoute("lib/sks-operations.ts"), privacy = await loadRoute("lib/privacy.ts"), flow = await loadRoute("lib/flow-analytics.ts"), agent = await loadRoute("lib/agent-runtime.ts"), reminders = await loadRoute("lib/ops-reminders.ts"), dbMod = await loadRoute("db/index.ts");
const M = (n) => `${n}@klinorbis.test`;

async function env(options = {}) {
  const { d1, sqlite } = await createD1();
  setRuntime(d1, { ownerEmail: M("sahip"), demoEnabled: "0", ...options });
  const add = (name, role, ...units) => {
    sqlite.prepare("INSERT INTO staff_accounts(email,display_label,system_role,active,created_at) VALUES(?,?,?,1,?)").run(M(name), name, role, Date.now());
    for (const u of units) sqlite.prepare("INSERT INTO unit_memberships(email,unit_code,unit_role,can_manage_tickets,can_read_calls,active) VALUES(?,?,'Görevli',1,1,1)").run(M(name), u);
  };
  add("cagri", "call_agent", "CAG"); add("cagri2", "unit_manager", "CAG"); add("t1", "call_agent", "TKH"); add("t2", "unit_manager", "TKH"); add("t3", "unit_manager", "TKH"); add("t4", "unit_manager", "TKH"); add("b1", "unit_manager", "BMD"); add("lab", "clinician", "LAB"); add("klt", "unit_manager", "KLT"); add("cev", "call_agent", "CEV"); add("ops", "operations_manager");
  const call = async (route, path, body, who) => { const r = await route.POST(browserJson(path, body, M(who))); return { status: r.status, body: await r.json() }; };
  const get = async (route, path, who) => { const r = await route.GET(new Request(`${ORIGIN}${path}`, { headers: { "oai-authenticated-user-email": M(who) } })); return { status: r.status, body: await r.json() }; };
  const z = (body, who) => call(intake, "/api/intake", body, who), q = (body, who) => call(sks, "/api/sks", body, who);
  const open = async (who = "cagri") => (await z({ action: "create", sourceChannel: "Telefon", title: "Asansör Kapı Motoru Arızası" }, who)).body.chain.reference;
  return { sqlite, call, get, z, q, open };
}
const statuses = (rs) => rs.map((r) => r.status).sort();
/** Tek kazanan. Kaybeden çakışmada 409, iş o sırada birimden çıktıysa 403 alır; 500 hiçbir durumda dönmez. */
const oneWinner = (rs) => { const [win, lose] = statuses(rs); assert.equal(win, 200); assert.ok(lose === 409 || lose === 403, `kaybeden ${lose}`); };

test("yarış: aynı işi aynı anda kabul edenlerden yalnız biri alır, zincirde tek kabul adımı kalır", async () => {
  const e = await env();
  for (let i = 0; i < 25; i++) {
    const reference = await e.open(i % 2 ? "cagri" : "ops");
    const r = await Promise.all(["t1", "t2", "t3"].map((w) => e.z({ action: "accept", reference }, w)));
    assert.deepEqual(statuses(r), [200, 409, 409]);
    assert.equal(e.sqlite.prepare("SELECT count(*) n FROM process_chain_hops WHERE chain_reference=? AND action='kabul_edildi'").get(reference).n, 1);
    if (i % 20 === 0) e.sqlite.exec("DELETE FROM rate_limit_counters");
  }
});

test("yarış: onay ile geri gönderme, aktarım ile ret aynı anda gelirse biri geçer, diğeri 409 alır; 500 dönmez", async () => {
  const e = await env();
  for (let i = 0; i < 8; i++) {
    const a = await e.open(); await e.z({ action: "accept", reference: a }, "t1"); assert.equal((await e.z({ action: "complete", reference: a }, "t1")).body.chain.status, "onay_bekliyor");
    assert.deepEqual(statuses(await Promise.all([e.z({ action: "approve", reference: a }, "t2"), e.z({ action: "rework", reference: a, reason: "Kapı hâlâ takılıyor" }, "t3")])), [200, 409]);
    const b = await e.open(); await e.z({ action: "accept", reference: b }, "t1");
    oneWinner(await Promise.all([e.z({ action: "transfer", reference: b, nextUnitCode: "BMD", reason: "Sensör incelemesi" }, "t1"), e.z({ action: "reject", reference: b, reason: "Kayıt mükerrer açılmış" }, "t2")]));
    const audits = e.sqlite.prepare("SELECT count(*) n FROM audit_logs WHERE resource=?").get(b).n;
    assert.equal(audits, 3, "kaybeden işlem denetim satırı bırakmaz");
    e.sqlite.exec("DELETE FROM rate_limit_counters");
  }
  assert.equal(e.sqlite.prepare("SELECT count(*) n FROM simops_guard").get().n, 0);
});

test("onaysız kapanış yok; aktarıp geri alarak kendi işini onaylama yok; kabulsüz iş onaylanmaz", async () => {
  const e = await env(), reference = await e.open();
  assert.equal((await e.z({ action: "approve", reference }, "t3")).status, 409);
  await e.z({ action: "accept", reference }, "t2");
  assert.equal((await e.z({ action: "complete", reference }, "t3")).status, 403, "işi yalnız üstlenen bitirir");
  await e.z({ action: "transfer", reference, nextUnitCode: "BMD", reason: "Biyomedikal baksın" }, "t2");
  await e.z({ action: "reject", reference, reason: "Bize ait değil", returnToPrevious: true }, "b1");
  await e.z({ action: "accept", reference }, "t1"); await e.z({ action: "complete", reference }, "t1");
  const own = await e.z({ action: "approve", reference }, "t2");
  assert.equal(own.status, 403); assert.equal(own.body.code, "SOD_SELF_APPROVAL_BLOCKED");
  assert.equal((await e.z({ action: "approve", reference }, "t3")).body.chain.status, "tamamlandi");
});

test("ardışık iade geldiği yoldan döner; nihai ret yalnız yöneticinin ve kaydı açan kendi kaydını reddedemez", async () => {
  const e = await env(), reference = await e.open();
  assert.equal((await e.z({ action: "reject", reference, reason: "Gerek kalmadı artık" }, "t1")).status, 403);
  await e.z({ action: "transfer", reference, nextUnitCode: "BMD", reason: "Biyomedikal baksın" }, "t2");
  assert.equal((await e.z({ action: "reject", reference, reason: "Bize ait değil", returnToPrevious: true }, "b1")).body.chain.currentUnitCode, "TKH");
  assert.equal((await e.z({ action: "reject", reference, reason: "Bize de ait değil", returnToPrevious: true }, "t2")).body.chain.currentUnitCode, "CAG");
  assert.equal((await e.z({ action: "reject", reference, reason: "Tekrar iade denemesi", returnToPrevious: true }, "cagri2")).status, 409);
  const own = await e.open("t2");
  assert.equal((await e.z({ action: "reject", reference: own, reason: "Kendi kaydımı kapat" }, "t2")).body.code, "SOD_SELF_REJECT_BLOCKED");
});

test("100'den fazla kayıtta liste açılır; birim süzgeci sorguda: küçük birim kaydını görür, sayfa değiştirerek başkasınınkini göremez", async () => {
  const e = await env(), t0 = Date.now() - 1e6;
  const c = e.sqlite.prepare("INSERT INTO process_chains(reference,source_channel,caller_ref,request_type_code,title,intake_actor,current_unit_code,status,sla_due_at,created_at,updated_at) VALUES(?,'Telefon','A','ariza-su','Kayıt',?,?,'acik',?,?,?)");
  const h = e.sqlite.prepare("INSERT INTO process_chain_hops(chain_reference,hop_index,action,from_unit_code,to_unit_code,created_at) VALUES(?,0,'yonlendirildi','CAG',?,?)");
  for (let i = 0; i < 260; i++) { const u = i === 0 ? "LAB" : "TKH", r = `ZNC-T-${String(i).padStart(4, "0")}`; c.run(r, M("cagri"), u, t0, t0 + i, t0 + i); h.run(r, u, t0 + i); }
  const all = await e.get(intake, "/api/intake?page=3&pageSize=100", "ops");
  assert.equal(all.status, 200); assert.equal(all.body.total, 260); assert.equal(all.body.chains.length, 60);
  const lab = await e.get(intake, "/api/intake", "lab"); assert.deepEqual(lab.body.chains.map((x) => x.currentUnitCode), ["LAB"]);
  assert.equal((await e.get(intake, "/api/intake?page=2", "lab")).body.chains.length, 0);
  assert.ok(!JSON.stringify({ ...all.body, actor: null }).includes("@klinorbis.test"), "tam e-posta sızmaz");
  assert.equal(all.body.kpis.slaCompliancePct, 0); assert.equal(all.body.kpis.overdueOpen, 260);
  const s = e.sqlite.prepare("INSERT INTO sks_periodic_checks(reference,category,title,unit_code,period,target_value,measured_value,status,checked_by,created_at) VALUES(?,'su_klor','Klor',?,'Günlük','x','y','uygun',?,?)");
  for (let i = 0; i < 130; i++) s.run(`SKS-T-${i}`, i === 0 ? "LAB" : "TKH", M("t1"), t0 + i);
  const own = await e.get(sks, "/api/sks", "lab"); assert.equal(own.body.checks.length, 1);
  const klt = await e.get(sks, "/api/sks?page=2", "klt"); assert.equal(klt.body.totals.checks, 130); assert.equal(klt.body.checks.length, 30);
  assert.ok(!JSON.stringify(klt.body.checks).includes("@klinorbis.test"));
});

test("SKS yarışları: ölçüm doğrulama, doküman kararı ve atık tesliminde tek karar ve tek denetim satırı kalır", async () => {
  const e = await env();
  const chk = (await e.q({ action: "create-check", category: "medikal_gaz", title: "Oksijen Ana Manifold Basınç Ölçümü", unitCode: "TKH", period: "Günlük", targetValue: "en az 4 bar", measuredValue: "4,6 bar", status: "uygun" }, "t1")).body;
  assert.equal(e.sqlite.prepare("SELECT title FROM sks_periodic_checks").get().title, "Oksijen Ana Manifold Basınç Ölçümü");
  assert.deepEqual(statuses(await Promise.all([e.q({ action: "verify-check", reference: chk.reference, decision: "approve" }, "t2"), e.q({ action: "verify-check", reference: chk.reference, decision: "reject", reason: "Ölçüm tekrarlanmalı" }, "t3")])), [200, 409]);
  await e.q({ action: "create-document", docCode: "TKH-01", title: "Jeneratör Yük Testi Talimatı", unitCode: "TKH", submitForApproval: true }, "t1");
  assert.deepEqual(statuses(await Promise.all([e.q({ action: "decide-document", docCode: "TKH-01", decision: "approve" }, "t2"), e.q({ action: "decide-document", docCode: "TKH-01", decision: "reject", reason: "Eksik bölüm var" }, "t3")])), [200, 409]);
  const w = (await e.q({ action: "create-waste", unitCode: "TKH", bagTag: "TA-1", weightKg: 2, storageTempC: 20 }, "t1")).body;
  assert.deepEqual(statuses(await Promise.all([e.q({ action: "handover-waste", reference: w.reference, carrierManifest: "UATF-1" }, "t2"), e.q({ action: "handover-waste", reference: w.reference, carrierManifest: "UATF-2" }, "cev")])), [200, 409]);
  for (const [ref, prefix] of [[chk.reference, "sks.check.%"], ["TKH-01", "sks.doc.%"], [w.reference, "sks.waste.%"]]) assert.equal(e.sqlite.prepare("SELECT count(*) n FROM audit_logs WHERE resource=? AND action LIKE ?").get(ref, prefix).n, 2);
});

test("hedef sınırları iki yönlü okunur; birim uyuşmazlığı ve sayısız ölçüm reddedilir; uygunsuzluk kalite kaydı açar", async () => {
  for (const [t, m, want] of [["en az 4 bar", "3", "uygunsuz"], ["≥ 4.0", "4", "uygun"], ["max 0.5 ppm", "9", "uygunsuz"], ["4 bar ± 0.5", "3.4", "uygunsuz"], ["4 ile 5 arası", "6", "uygunsuz"], ["0,5 ve altı", "0.4", "uygun"], ["0.2-0.5 ppm", "Musluk 2: 0.4", "uygun"], ["Sorunsuz", "iyi", null]]) assert.equal(sksLib.evaluateMeasuredAgainstTarget(t, m), want, `${t} / ${m}`);
  const e = await env(), base = { action: "create-check", category: "su_klor", title: "Klor", unitCode: "TKH", period: "Günlük", targetValue: "4-5 bar", status: "uygun" };
  assert.equal((await e.q({ ...base, measuredValue: "0.4 ppm" }, "t1")).body.code, "UNIT_MISMATCH");
  assert.equal((await e.q({ ...base, measuredValue: "iyi" }, "t1")).body.code, "MEASURE_NOT_NUMERIC");
  const r = (await e.q({ ...base, measuredValue: "3 bar" }, "t1")).body;
  assert.equal(r.autoNonconforming, true);
  const inc = e.sqlite.prepare("SELECT * FROM quality_incidents WHERE reference=?").get(r.incidentReference); assert.equal(inc.source_ref, r.reference);
  // DÖF, kök neden ve bağımsız etkinlik doğrulaması olmadan kapanmaz; kapanan kayıt yeniden açılmaz.
  const u = (decision, who, extra = {}) => e.q({ action: "update-incident", reference: inc.reference, decision, ...extra }, who);
  assert.equal((await u("dof", "t2", { reason: "Basınç düşük" })).status, 200);
  assert.equal((await u("close", "t3", { reason: "Kapatalım" })).body.code, "DOF_OPEN");
  assert.equal((await u("dof-done", "t2", { rootCause: "Regülatör arızası", correctiveAction: "Regülatör değişti" })).status, 200);
  assert.equal((await u("verify", "t2", { reason: "Basınç normal" })).status, 403);
  assert.equal((await u("verify", "t3", { reason: "Basınç normal" })).body.status, "kapandi");
  assert.equal((await u("dof", "t2", { reason: "Yeniden açalım" })).body.code, "INCIDENT_CLOSED");
});

test("şikâyeti bildiren veya görevli kapatamaz", async () => {
  const e = await env(), make = async (who) => (await e.q({ action: "create-incident", kind: "sikayet", unitCode: "TKH", ownerUnit: "TKH", summary: "Bekleme süresi şikâyeti" }, who)).body.reference;
  assert.equal((await e.q({ action: "update-incident", reference: await make("t2"), decision: "close", reason: "Çözüldü denildi" }, "t2")).body.code, "SOD_SELF_CLOSE_BLOCKED");
  assert.equal((await e.q({ action: "update-incident", reference: await make("t2"), decision: "close", reason: "Çözüldü denildi" }, "t1")).status, 403);
});

test("atık: ileri tarih ve çok eski tarih reddedilir; 168 saat yalnız soğuk, depoda ve kapasite uygunken; ısınınca 48'e iner; etiket ve belge maskelenir", async () => {
  const e = await env(), w = (x) => e.q({ action: "create-waste", unitCode: "TKH", bagTag: "TA-9", weightKg: 1, storageTempC: 3, ...x }, "t1");
  assert.equal((await w({ storedAtMs: Date.now() + 365 * 864e5 })).body.code, "FUTURE_STORED_AT");
  assert.equal((await w({ storedAtMs: Date.now() - 9 * 864e5 })).body.code, "STORED_AT_TOO_OLD");
  assert.equal((await w({})).body.maxHours, 48); assert.equal((await w({ storagePlace: "depo", capacityOk: false })).body.maxHours, 48);
  const cold = (await w({ storagePlace: "depo", capacityOk: true, bagTag: "Ayşe Yılmaz 05321234567" })).body; assert.equal(cold.maxHours, 168);
  assert.equal((await e.q({ action: "update-waste", reference: cold.reference, storageTempC: 9, storagePlace: "depo", capacityOk: true }, "cev")).body.maxHours, 48);
  await e.q({ action: "handover-waste", reference: cold.reference, carrierManifest: "Mehmet Kaya 0532 123 45 67" }, "t2");
  const row = JSON.stringify(e.sqlite.prepare("SELECT bag_tag,carrier_manifest FROM medical_waste_logs WHERE reference=?").get(cold.reference)) + JSON.stringify(e.sqlite.prepare("SELECT detail FROM audit_logs").all());
  assert.doesNotMatch(row, /AYŞE|Ayşe|Mehmet|532/);
});

test("onay aktarımı yarışı: kazanan tek işlemdir; kaybeden talebi başka birime taşımaz; denetim yazılamazsa onay verilmemiş sayılır", async () => {
  const e = await env(), now = Date.now();
  const seed = (n) => {
    e.sqlite.prepare("INSERT INTO tickets(reference,patient_alias,subject,masked_subject,detected_pii,urgency_level,human_approval_required,unit,unit_code,assigned_role,priority,status,channel,created_at,updated_at) VALUES(?,'HST-01','k','k','[]',2,1,'Teknik','TKH','Teknik','Normal','Personele aktarıldı','Telefon',?,?)").run(`T${n}`, now, now);
    e.sqlite.prepare("INSERT INTO approvals(reference,ticket_reference,unit_code,approval_type,status,requested_by,created_at) VALUES(?,?,'TKH','birim','pending','sistem',?)").run(`O${n}`, `T${n}`, now);
  };
  const p = (body, who) => e.call(approvals, "/api/approvals", body, who);
  for (let n = 0; n < 8; n++) {
    seed(n);
    const [a, t] = await Promise.all([p({ reference: `O${n}`, decision: "approve" }, "t2"), p({ reference: `O${n}`, decision: "transfer", targetUnitCode: "BMD" }, "t3")]);
    oneWinner([a, t]);
    const units = [e.sqlite.prepare("SELECT unit_code u FROM tickets WHERE reference=?").get(`T${n}`).u, e.sqlite.prepare("SELECT unit_code u FROM approvals WHERE reference=?").get(`O${n}`).u];
    assert.equal(units[0], units[1]); assert.equal(units[0], a.status === 200 ? "TKH" : "BMD");
    assert.equal(e.sqlite.prepare("SELECT count(*) n FROM ticket_events WHERE ticket_reference=?").get(`T${n}`).n, 1);
  }
  seed(99); e.sqlite.exec("CREATE TRIGGER fa BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT,'FORCED_AUDIT_FAILURE'); END;");
  assert.equal((await p({ reference: "O99", decision: "approve" }, "t2")).status, 500);
  assert.equal(e.sqlite.prepare("SELECT status FROM approvals WHERE reference='O99'").get().status, "pending");
});

test("renkli kod: denetim yazılamazsa kayıt kalmaz ve yeniden basılabilir; çift dokunuş tek kayıt; kapanış notu zorunlu ve kalite kaydı açılır", async () => {
  const e = await env(), k = (b, who = "ops") => e.call(codes, "/api/codes", b, who);
  e.sqlite.exec("CREATE TRIGGER fa BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT,'FORCED_AUDIT_FAILURE'); END;");
  assert.equal((await k({ action: "call", color: "beyaz", location: "Acil giriş" })).status, 500);
  assert.equal(e.sqlite.prepare("SELECT count(*) n FROM emergency_codes").get().n, 0);
  e.sqlite.exec("DROP TRIGGER fa");
  const r = await Promise.all([k({ action: "call", color: "beyaz", location: "Acil giriş" }), k({ action: "call", color: "beyaz", location: "Acil giriş" }, "t1")]);
  assert.deepEqual(statuses(r), [200, 200]); assert.equal(e.sqlite.prepare("SELECT count(*) n FROM emergency_codes").get().n, 1);
  const reference = r[0].body.result.reference;
  await k({ action: "advance", reference, step: "ack" }); await k({ action: "advance", reference, step: "arrive" });
  assert.equal((await k({ action: "advance", reference, step: "close" })).status, 422);
  assert.equal((await k({ action: "advance", reference, step: "close", note: "Ekip olayı yatıştırdı" })).status, 200);
  assert.equal(e.sqlite.prepare("SELECT owner_unit u FROM quality_incidents WHERE source_ref=?").get(reference).u, "KLT");
});

test("demo açık olsa da kurum veritabanına eğitim otomasyonu yazmaz, yöneticiye bildirim gitmez", async () => {
  const e = await env({ demoEnabled: "1", demoDatabase: "0" });
  await agent.runAutomationAgent(dbMod.getDb(), "test");
  for (const t of ["tickets", "operational_tasks", "call_sessions", "capacity_snapshots", "transfer_requests", "approvals"]) assert.equal(e.sqlite.prepare(`SELECT count(*) n FROM ${t}`).get().n, 0, t);
  assert.equal(e.sqlite.prepare("SELECT count(*) n FROM staff_notifications WHERE kind='escalation'").get().n, 0);
});

test("ayrı eğitim veritabanında bile eğitim transferleri yönetime yükselmez", async () => {
  const e = await env({ demoEnabled: "1", demoDatabase: "1" });
  await agent.runAutomationAgent(dbMod.getDb(), "test");
  assert.ok(e.sqlite.prepare("SELECT count(*) n FROM transfer_requests").get().n > 0);
  assert.equal(e.sqlite.prepare("SELECT count(*) n FROM staff_notifications WHERE kind='escalation'").get().n, 0);
});

test("hatırlatma: geciken zincir, 2 saat sayacı ve dolan atık süresi birer kez bildirilir", async () => {
  const e = await env(), reference = await e.open(), now = Date.now(), H = 36e5;
  e.sqlite.prepare("UPDATE process_chains SET sla_due_at=? WHERE reference=?").run(now - H, reference);
  e.sqlite.prepare("INSERT INTO simops_admissions(tenant,id,patient,target_unit,arrived_at,decided_at,recorded_by) VALUES('SIM-KURUM-A','Y1','HST-SIM-001','LAB',?,?,?)").run(now - 3 * H, now - 2.5 * H, M("cagri"));
  await e.q({ action: "create-waste", unitCode: "TKH", bagTag: "TA-1", weightKg: 1, storageTempC: 20, storedAtMs: now - 40 * H }, "t1");
  const db = dbMod.getDb(); // Tam sayı: geciken iş (sorumlu + yönetim), 2 saat aşımı, dolan atık. Süre aşılmışsa ayrıca "yaklaşıyor" bildirimi gitmez.
  assert.equal((await reminders.runOpsReminders(db)).sent, 4); assert.equal(e.sqlite.prepare("SELECT count(*) n FROM staff_notifications WHERE title LIKE '%yaklaşıyor%'").get().n, 0); assert.equal((await reminders.runOpsReminders(db)).sent, 0, "ikinci turda tekrar yok");
  const titles = e.sqlite.prepare("SELECT title FROM staff_notifications WHERE email=?").all(M("ops")).map((x) => x.title).join("|");
  assert.match(titles, /Yönetime yükseldi: Teknik/); assert.match(titles, /2 saattir yatak bekliyor/);
});

test("maskeleme ve KPI: kimlik kalıpları yakalanır, evrak sayısı ve teknik başlık korunur; geç kapanan iş uyumsuzdur", () => {
  for (const t of ["TC no 12345678901", "TC kimlik numarası 12345678901", "hasta 12345678901", "T.C. kimlik numaram 12345678901"]) assert.match(privacy.redactPII(t).maskedText, /\[TCKN_MASKED\]$/);
  assert.equal(privacy.redactPII("T.C. 2026.12.27.103 sayılı yazı").detected.length, 0);
  assert.equal(privacy.redactTitle("Ali Kaya Jeneratör Testi"), "[AD MASKELİ] Jeneratör Testi");
  const k = flow.computeFlowEfficiencyKpis([{ status: "tamamlandi", slaBreached: true, currentUnitCode: "BMD", currentUnitName: "B", createdAt: 0, updatedAt: 0, hops: [{ action: "aktarildi", fromUnitCode: "TKH", fromUnitName: "T", toUnitCode: "BMD", toUnitName: "B", durationSec: 14400, createdAt: 0 }] }]);
  assert.equal(k.slaCompliancePct, 0); assert.equal(k.bottleneckUnit.unitCode, "TKH");
});
