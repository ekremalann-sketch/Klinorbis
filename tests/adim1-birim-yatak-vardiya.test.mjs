// ADIM 1 (B-1, B-2): Hemşire, hekim, acil ve ameliyathane birim erişimi, salt okur yatak işi izleme ve birleşik vardiya davranış testleri.
import test from "node:test";
import assert from "node:assert/strict";
import { createD1, loadRoute, setRuntime, browserJson, ORIGIN } from "./helpers/route-harness.mjs";

const { d1, sqlite } = await createD1();
const OPS1 = "ops1@klinorbis.test";
const OPS2 = "ops2@klinorbis.test";
const NURSE_DHL = "hemsire-dhl@klinorbis.test";
const DOC_DHL = "hekim-dhl@klinorbis.test";
const NURSE_CRH = "hemsire-crh@klinorbis.test";
const ACIL_SEK = "acil-sek@klinorbis.test";
const AML_SORUMLU = "aml-sorumlu@klinorbis.test";
const YTK_KOORD = "ytk-koord@klinorbis.test";
const KVKK = "kvkk@klinorbis.test";
const KURUM_B = "kurum-b@klinorbis.test";
const CTM_STAFF = "ctm@klinorbis.test";

setRuntime(d1, { ownerEmail: OPS1, demoEnabled: "0" });
const now = Date.now();

const staffSeed = [
  [OPS2, "İkinci Yönetici", "operations_manager", "YTK"],
  [NURSE_DHL, "Dahiliye Sorumlu Hemşire", "unit_manager", "DHL"],
  [DOC_DHL, "Dahiliye Hekimi", "clinician", "DHL"],
  [NURSE_CRH, "Cerrahi Sorumlu Hemşire", "unit_manager", "CRH"],
  [ACIL_SEK, "Acil Sekreteri", "call_agent", "ACS"],
  [AML_SORUMLU, "Ameliyathane Sorumlusu", "unit_manager", "AML"],
  [YTK_KOORD, "Yatak Koordinatörü", "unit_manager", "YTK"],
  [KVKK, "KVKK Görevlisi", "privacy_officer", "KVK"],
  [KURUM_B, "Kurum B Sorumlusu", "unit_manager", "DHL"],
  [CTM_STAFF, "Temizlik Görevlisi", "call_agent", "CTM"],
];

for (const [email, label, role, unit] of staffSeed) {
  sqlite.prepare("INSERT INTO staff_accounts(email,display_label,system_role,active,created_at) VALUES(?,?,?,1,?)").run(email, label, role, now);
  sqlite.prepare("INSERT INTO unit_memberships(email,unit_code,unit_role,active) VALUES(?,?,'Birim Üyesi',1)").run(email, unit);
}
// Kurum B kullanıcısı açıkça SIM-KURUM-B üyesidir; diğer klinik/servis rollerinin simops_members kaydı yoktur.
sqlite.prepare("INSERT INTO simops_members(tenant,email) VALUES('SIM-KURUM-B',?)").run(KURUM_B);

const api = await loadRoute("app/api/hospital-coordination/route.ts");
const myWork = await loadRoute("lib/my-work.ts");
const { getDb } = await loadRoute("db/index.ts");

const get = (email, tenant = "SIM-KURUM-A") =>
  api.GET(new Request(`${ORIGIN}/api/hospital-coordination`, {
    headers: { "oai-authenticated-user-email": email, "x-klinorbis-sim-tenant": tenant },
  }));
const post = (body, email = OPS1, tenant = "SIM-KURUM-A") => {
  const req = browserJson("/api/hospital-coordination", body, email);
  req.headers.set("x-klinorbis-sim-tenant", tenant);
  return api.POST(req);
};

await test("B-1: kurulum sonrası ikinci yönetici, hemşire, hekim, acil ve ameliyathane SIM-KURUM-A erişimi alır; Kurum B ve gözetim reddedilir", async () => {
  assert.equal((await post({ action: "init" }, OPS1)).status, 200);
  // Farklı birimlere ait sentetik yataklar ekle
  for (const [id, unit, room] of [
    ["YTK-SIM-101", "DHL", "ODA-DHL-1"],
    ["YTK-SIM-102", "CRH", "ODA-CRH-1"],
    ["YTK-SIM-103", "ACS", "ODA-ACS-1"],
    ["YTK-SIM-104", "AML", "ODA-AML-1"],
  ]) {
    sqlite.prepare("INSERT INTO simops_beds(tenant,id,campus,building,floor,unit,room,physical,hbys,cleaning,observed_at) VALUES('SIM-KURUM-A',?,'Kampüs A','Bina 1','Kat 2',?,?,'occupied','occupied','dirty',?)").run(id, unit, room, now);
  }

  // İkinci operasyon yöneticisi initialized:true görür (UT 14)
  const ops2Res = await get(OPS2);
  assert.equal(ops2Res.status, 200);
  const ops2Data = await ops2Res.json();
  assert.equal(ops2Data.initialized, true);
  assert.equal(ops2Data.beds.length, 12);

  // Hemşire (DHL), hekim (DHL), cerrahi (CRH), acil sekreteri (ACS), ameliyathane (AML) kendi birim yataklarını görür (UT 2)
  for (const [email, expectedUnit] of [
    [NURSE_DHL, "DHL"],
    [DOC_DHL, "DHL"],
    [NURSE_CRH, "CRH"],
    [ACIL_SEK, "ACS"],
    [AML_SORUMLU, "AML"],
  ]) {
    const res = await get(email);
    assert.equal(res.status, 200, `${email} 200 almalı`);
    const data = await res.json();
    assert.equal(data.initialized, true);
    assert.equal(data.beds.length, 1);
    assert.equal(data.beds[0].unit, expectedUnit);
  }

  // YTK koordinatörü tüm hastanenin yataklarını görür
  const ytkData = await (await get(YTK_KOORD)).json();
  assert.equal(ytkData.beds.length, 12);

  // Acil sekreteri yatış kararı kaydedebilir (UT 2)
  const admRes = await post({ action: "admission", patient: "HST-SIM-201", targetUnit: "DHL", arrivedAt: now - 30 * 60_000, decidedAt: now - 10 * 60_000 }, ACIL_SEK);
  assert.equal(admRes.status, 200);

  // Kurum B kullanıcısı SIM-KURUM-A'ya giremez; gözetim rolü (KVKK) açık üyelik olmadan giremez
  assert.equal((await get(KURUM_B, "SIM-KURUM-A")).status, 403);
  assert.equal((await get(KVKK, "SIM-KURUM-A")).status, 403);
  assert.equal((await get(NURSE_DHL, "SIM-KURUM-B")).status, 403);
});

await test("B-1: servis kendi yatağındaki temizlik işini salt okur (canAct:false) izler, ancak değiştiremez (403)", async () => {
  // DHL yatağında hasta ayrılışı → CTM temizlik işi açılır
  const dep = await post({ action: "departed", id: "YTK-SIM-101", version: 0 }, NURSE_DHL);
  assert.equal(dep.status, 200);
  const { task: cleanJobId } = await dep.json();
  assert.ok(cleanJobId);

  // Dahiliye hemşiresi ve hekimi bu işi salt okur görür (canAct: false)
  const dhlView = await (await get(NURSE_DHL)).json();
  const seenByNurse = dhlView.jobs.find((j) => j.id === cleanJobId);
  assert.ok(seenByNurse, "Dahiliye hemşiresi kendi yatağındaki temizlik işini görmeli");
  assert.equal(seenByNurse.canAct, false);

  // Cerrahi hemşiresi Dahiliye yatağındaki işi görmez
  const crhView = await (await get(NURSE_CRH)).json();
  assert.equal(crhView.jobs.some((j) => j.id === cleanJobId), false);

  // Dahiliye hemşiresi CTM işini kabul etmeye kalkarsa 403 alır
  const jobRow = sqlite.prepare("SELECT version FROM simops_jobs WHERE id=?").get(cleanJobId);
  const mutateRes = await post({ action: "transition", id: cleanJobId, version: jobRow.version, transition: "accept" }, NURSE_DHL);
  assert.equal(mutateRes.status, 403);

  // CTM personeli işi canAct:true görür
  const ctmView = await (await get(CTM_STAFF)).json();
  const seenByCtm = ctmView.jobs.find((j) => j.id === cleanJobId);
  assert.ok(seenByCtm);
  assert.equal(seenByCtm.canAct, true);
});

await test("B-2: her birimde vardiya planlama, birim sorumlusu yetki sınırı, çift istek koruması ve staff_shifts/simops_duty birleşimi", async () => {
  const start = now - 60_000;
  const end = now + 8 * 3600_000;

  // Dahiliye birim sorumlusu kendi birimindeki (DHL) hekime vardiya planlar → 200 (eskiden DHL 422 ve unit_manager 403 idi)
  const r1 = await post({ action: "duty", email: DOC_DHL, unit: "DHL", startsAt: start, endsAt: end, available: true }, NURSE_DHL);
  assert.equal(r1.status, 200);

  // Ameliyathane sorumlusu kendi birimine (AML) vardiya planlar → 200
  const rAml = await post({ action: "duty", email: AML_SORUMLU, unit: "AML", startsAt: start, endsAt: end, available: true }, AML_SORUMLU);
  assert.equal(rAml.status, 200);

  // Yetkisiz denemeler reddedilir: Dahiliye sorumlusu CRH birimini planlayamaz (403); hekim veya acil sekreteri planlayamaz (403)
  assert.equal((await post({ action: "duty", email: NURSE_CRH, unit: "CRH", startsAt: start, endsAt: end, available: true }, NURSE_DHL)).status, 403);
  assert.equal((await post({ action: "duty", email: DOC_DHL, unit: "DHL", startsAt: start, endsAt: end, available: true }, DOC_DHL)).status, 403);
  assert.equal((await post({ action: "duty", email: ACIL_SEK, unit: "ACS", startsAt: start, endsAt: end, available: true }, ACIL_SEK)).status, 403);

  // Aynı anda iki özdeş vardiya planlama isteği çift kayıt açmaz
  const concurrent = await Promise.all([
    post({ action: "duty", email: DOC_DHL, unit: "DHL", startsAt: start, endsAt: end, available: true }, NURSE_DHL),
    post({ action: "duty", email: DOC_DHL, unit: "DHL", startsAt: start, endsAt: end, available: true }, NURSE_DHL),
  ]);
  assert.ok(concurrent.every((r) => r.status === 200 || r.status === 409));
  assert.equal(sqlite.prepare("SELECT count(*) n FROM simops_duty WHERE tenant='SIM-KURUM-A' AND email=? AND unit='DHL'").get(DOC_DHL).n, 1);
  assert.equal(sqlite.prepare("SELECT count(*) n FROM staff_shifts WHERE staff_email=? AND unit_code='DHL'").get(DOC_DHL).n, 1);

  // Hemşire ve hekim kendi biriminin vardiyasını görür; başka birimin vardiyasını (AML) görmez
  const docView = await (await get(DOC_DHL)).json();
  assert.ok(docView.duty.some((d) => d.email === DOC_DHL && d.unit === "DHL" && d.available === 1));
  assert.equal(docView.duty.some((d) => d.unit === "AML"), false);

  // staff_shifts + simops_duty tek kural: my-work shiftAvailability aynı sonucu verir
  const avail = await myWork.shiftAvailability(getDb(), [DOC_DHL, NURSE_CRH], "DHL", new Date(now));
  assert.equal(avail.get(DOC_DHL), "vardiyada");
  assert.equal(avail.get(NURSE_CRH), "bilinmiyor");

  // Yalnız staff_shifts üzerinden eklenen vardiya da coordView ve dutyGuard tarafından tanınır
  sqlite.prepare("INSERT INTO staff_shifts(reference,staff_label,facility_code,unit_code,role,shift_code,status,staff_email,training,started_at,ends_at,updated_at) VALUES('SHF-ONLY-CTM','Temizlik','SIM-KURUM-A','CTM','call_agent','G1','active',?,0,?,?,?)")
    .run(CTM_STAFF, start, end, now);
  const ctmView = await (await get(CTM_STAFF)).json();
  assert.ok(ctmView.duty.some((d) => d.email === CTM_STAFF && d.unit === "CTM" && d.available === 1));
  const ctmJob = ctmView.jobs.find((j) => j.kind === "cleaning" && j.status === "queued");
  assert.ok(ctmJob);
  const acceptRes = await post({ action: "transition", id: ctmJob.id, version: ctmJob.version, transition: "accept" }, CTM_STAFF);
  assert.equal(acceptRes.status, 200, "staff_shifts kaydı dutyGuard tarafından tanınmalı");
});
