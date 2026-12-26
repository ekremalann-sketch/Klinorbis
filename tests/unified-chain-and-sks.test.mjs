// Kurumsal adım adım süreç izleme zinciri (/api/intake) ve SKS/Kalite (/api/sks) regresyon testleri.
// Yalnız sentetik test verisi kullanılır; klinik karar veya semptom triyajı yoktur.
import assert from "node:assert/strict";
import test from "node:test";
import { browserJson, createD1, loadRoute, ORIGIN, setRuntime } from "./helpers/route-harness.mjs";

const guided = await loadRoute("lib/guided-intake.ts");
const sksLib = await loadRoute("lib/sks-operations.ts");
const intakeRoute = await loadRoute("app/api/intake/route.ts");
const sksRoute = await loadRoute("app/api/sks/route.ts");

async function setupEnv() {
  const { d1, sqlite } = await createD1();
  setRuntime(d1, { ownerEmail: "owner@klinorbis.test", demoEnabled: "0" });
  const now = Date.now();
  const addStaff = sqlite.prepare(
    "INSERT INTO staff_accounts (email, display_label, system_role, active, created_at) VALUES (?, ?, ?, 1, ?)",
  );
  const addUnit = sqlite.prepare(
    "INSERT INTO unit_memberships (email, unit_code, unit_role, can_manage_tickets, can_read_calls, active) VALUES (?, ?, ?, 1, 1, 1)",
  );

  addStaff.run("cagri@klinorbis.test", "Çağrı Görevlisi", "call_agent", now);
  addUnit.run("cagri@klinorbis.test", "CAG", "Çağrı Operatörü");

  addStaff.run("teknik.gorevli@klinorbis.test", "Teknik Görevli", "unit_manager", now);
  addUnit.run("teknik.gorevli@klinorbis.test", "TKH", "Teknik Görevli");

  addStaff.run("teknik.mudur@klinorbis.test", "Teknik Müdür", "unit_manager", now);
  addUnit.run("teknik.mudur@klinorbis.test", "TKH", "Birim Sorumlusu");

  addStaff.run("bmd.sorumlu@klinorbis.test", "Biyomedikal Sorumlu", "unit_manager", now);
  addUnit.run("bmd.sorumlu@klinorbis.test", "BMD", "Birim Sorumlusu");

  addStaff.run("lab.personel@klinorbis.test", "Lab Personeli", "clinician", now);
  addUnit.run("lab.personel@klinorbis.test", "LAB", "Laboratuvar Uzmanı");

  addStaff.run("kvkk@klinorbis.test", "KVKK Sorumlusu", "privacy_officer", now);
  addStaff.run("ops@klinorbis.test", "Operasyon Yöneticisi", "operations_manager", now);

  const getReq = (path, email) =>
    new Request(`${ORIGIN}${path}`, {
      headers: { "oai-authenticated-user-email": email },
    });

  return { sqlite, getReq };
}

test("guided-intake: deterministik operasyonel rota önerir ve semptom metninden asla klinik aciliyet çıkarmaz", () => {
  const elevator = guided.suggestNonClinicalRoute({
    channel: "Telefon",
    description: "B Blok 2. kat asansör kapısı kapanmıyor",
  });
  assert.equal(elevator.targetUnitCode, "TKH");
  assert.equal(elevator.clinicalInterpreted, false);
  assert.equal(elevator.urgencyInferredFromText, false);
  assert.equal(elevator.priority, "Normal");
  assert.match(elevator.emergencyNotice, /112/);
  assert.equal(elevator.routePreview.length, 4);
  assert.equal(elevator.routePreview[0].unitCode, "CAG");
  assert.equal(elevator.routePreview[1].unitCode, "TKH");

  // Negatif semptom enjeksiyon testi: belirti metni kesinlikle aciliyet veya klinik birim üretmez.
  for (const symptom of [
    "Göğüs ağrım var, nefes alamıyorum",
    "Annem bayıldı, kanaması durmuyor",
    "Kalp krizi geçiriyor hemen doktor",
  ]) {
    const res = guided.suggestNonClinicalRoute({
      channel: "Web",
      description: symptom,
    });
    assert.equal(res.targetUnitCode, "HIL", symptom);
    assert.equal(res.priority, "Normal", symptom);
    assert.equal(res.clinicalInterpreted, false, symptom);
    assert.equal(res.urgencyInferredFromText, false, symptom);
    assert.match(res.emergencyNotice, /112/);
  }
});

test("süreç izleme zinciri tam yaşam döngüsü: create → accept → SoD approve → transfer → reject → complete + HMAC denetim izi", async () => {
  const { sqlite, getReq } = await setupEnv();
  try {
    // 1. Çağrı görevlisi yeni kayıt açar (telefon numarası maskelenir).
    const createRes = await intakeRoute.POST(
      browserJson(
        "/api/intake",
        {
          action: "create",
          sourceChannel: "Telefon",
          callerRef: "ARY-05321234567",
          title: "A Blok 3. kat asansör durdu, iletişim 0532 555 44 33",
          location: "A Blok 3. Kat",
        },
        "cagri@klinorbis.test",
      ),
    );
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    const ref = created.chain.reference;
    assert.match(ref, /^ZNC-/);
    assert.equal(created.chain.currentUnitCode, "TKH");
    assert.equal(created.chain.intakeActor, "cagri@klinorbis.test");
    assert.match(created.chain.title, /\[PHONE_MASKED\]/);
    assert.equal(created.chain.hops.length, 2);
    assert.equal(created.chain.hops[0].action, "alindi");
    assert.equal(created.chain.hops[1].action, "yonlendirildi");

    // 2. Birim izolasyonu: LAB personeli TKH zincirini göremez ve kabul edemez.
    const labList = await (await intakeRoute.GET(getReq("/api/intake", "lab.personel@klinorbis.test"))).json();
    assert.equal(labList.chains.some((c) => c.reference === ref), false);
    const labAccept = await intakeRoute.POST(
      browserJson("/api/intake", { action: "accept", reference: ref }, "lab.personel@klinorbis.test"),
    );
    assert.equal(labAccept.status, 403);

    // Gözetim rolü (privacy_officer) yazma işlemi yapamaz.
    const kvkkMutate = await intakeRoute.POST(
      browserJson("/api/intake", { action: "accept", reference: ref }, "kvkk@klinorbis.test"),
    );
    assert.equal(kvkkMutate.status, 403);

    // 3. Teknik görevli kabul eder; çift kabul 409 döner.
    const acc1 = await intakeRoute.POST(
      browserJson("/api/intake", { action: "accept", reference: ref }, "teknik.gorevli@klinorbis.test"),
    );
    assert.equal(acc1.status, 200);
    const acc2 = await intakeRoute.POST(
      browserJson("/api/intake", { action: "accept", reference: ref }, "teknik.mudur@klinorbis.test"),
    );
    assert.equal(acc2.status, 409);

    // 4. SoD testi: kabul eden teknik görevli kendi adımını onaylayamaz → 403.
    const selfApprove = await intakeRoute.POST(
      browserJson("/api/intake", { action: "approve", reference: ref }, "teknik.gorevli@klinorbis.test"),
    );
    assert.equal(selfApprove.status, 403);
    assert.equal((await selfApprove.json()).code, "SOD_SELF_APPROVAL_BLOCKED");

    // Bağımsız teknik müdür onaylayabilir → 200.
    const indepApprove = await intakeRoute.POST(
      browserJson("/api/intake", { action: "approve", reference: ref, reason: "Yerinde kontrol doğrulandı." }, "teknik.mudur@klinorbis.test"),
    );
    assert.equal(indepApprove.status, 200);

    // 5. Sonraki birime aktarım (TKH → BMD).
    const transferRes = await intakeRoute.POST(
      browserJson(
        "/api/intake",
        { action: "transfer", reference: ref, nextUnitCode: "BMD", reason: "Sensör kartı biyomedikal inceleme gerektiriyor." },
        "teknik.mudur@klinorbis.test",
      ),
    );
    assert.equal(transferRes.status, 200);
    const transferred = await transferRes.json();
    assert.equal(transferred.chain.currentUnitCode, "BMD");
    assert.equal(transferred.chain.currentOwner, null);

    // 6. Gerekçesiz ret 400 döner; gerekçeli ret + önceki birime iade çalışır.
    const badReject = await intakeRoute.POST(
      browserJson("/api/intake", { action: "reject", reference: ref, reason: "yok" }, "bmd.sorumlu@klinorbis.test"),
    );
    assert.equal(badReject.status, 400);

    const goodReject = await intakeRoute.POST(
      browserJson(
        "/api/intake",
        { action: "reject", reference: ref, reason: "Asansör mekanik arızası, BMD kapsamında değil.", returnToPrevious: true },
        "bmd.sorumlu@klinorbis.test",
      ),
    );
    assert.equal(goodReject.status, 200);
    assert.equal((await goodReject.json()).chain.currentUnitCode, "TKH");

    // 7. Süreci tamamla ve kapat.
    const doneRes = await intakeRoute.POST(
      browserJson("/api/intake", { action: "complete", reference: ref, reason: "Kapı motoru yenilendi ve test edildi." }, "teknik.mudur@klinorbis.test"),
    );
    assert.equal(doneRes.status, 200);
    const doneData = await doneRes.json();
    assert.equal(doneData.chain.status, "tamamlandi");
    assert.ok(doneData.chain.closedAt);
    assert.equal(doneData.chain.hops.length, 7);

    // 8. HMAC denetim izi zincir bütünlüğü doğrulaması.
    const audits = sqlite.prepare("SELECT id, previous_hash, current_hash FROM audit_logs ORDER BY id ASC").all();
    assert.ok(audits.length >= 6);
    assert.equal(audits[0].previous_hash, "GENESIS");
    for (let i = 1; i < audits.length; i++) {
      assert.equal(audits[i].previous_hash, audits[i - 1].current_hash);
      assert.match(audits[i].current_hash, /^hmac-v2:/);
    }
  } finally {
    sqlite.close();
  }
});

test("SKS modülü: 48s/168s tıbbi atık sayacı, periyodik kontrol & doküman SoD ve birim izolasyonu", async () => {
  const { sqlite, getReq } = await setupEnv();
  try {
    // 48 saat vs 168 saat (≤4°C) sayaç hesaplaması.
    const nowMs = Date.now();
    const warmExpired = sksLib.calculateWasteTimer(nowMs - 50 * 3_600_000, 48, nowMs);
    assert.equal(warmExpired.alertLevel, "asim");
    const coldSafe = sksLib.calculateWasteTimer(nowMs - 50 * 3_600_000, 168, nowMs);
    assert.equal(coldSafe.alertLevel, "normal");
    const coldWarning = sksLib.calculateWasteTimer(nowMs - 140 * 3_600_000, 168, nowMs);
    assert.equal(coldWarning.alertLevel, "uyari");

    // 1. Periyodik kontrol kaydı ve SoD doğrulaması.
    const checkCreate = await sksRoute.POST(
      browserJson(
        "/api/sks",
        {
          action: "create-check",
          category: "medikal_gaz",
          title: "Oksijen ana manifold basınç ölçümü",
          unitCode: "TKH",
          period: "Günlük",
          targetValue: "4.0 - 5.0 bar",
          measuredValue: "4.6 bar",
          status: "uygun",
        },
        "teknik.gorevli@klinorbis.test",
      ),
    );
    assert.equal(checkCreate.status, 201);
    const { reference: checkRef } = await checkCreate.json();

    // Ölçen kişi kendi kontrolünü doğrulayamaz (SoD).
    const selfVerify = await sksRoute.POST(
      browserJson("/api/sks", { action: "verify-check", reference: checkRef, decision: "approve" }, "teknik.gorevli@klinorbis.test"),
    );
    assert.equal(selfVerify.status, 403);

    // Başka bir yetkili doğrular.
    const okVerify = await sksRoute.POST(
      browserJson("/api/sks", { action: "verify-check", reference: checkRef, decision: "approve" }, "teknik.mudur@klinorbis.test"),
    );
    assert.equal(okVerify.status, 200);

    // 2. Tıbbi atık kaydı (≤4°C → 168s, >4°C → 48s) ve taşıyıcıya teslim.
    const coldWaste = await sksRoute.POST(
      browserJson(
        "/api/sks",
        { action: "create-waste", unitCode: "TKH", bagTag: "TA-COLD-01", weightKg: 14.5, storageTempC: 3.5 },
        "teknik.gorevli@klinorbis.test",
      ),
    );
    assert.equal(coldWaste.status, 201);
    const coldData = await coldWaste.json();
    assert.equal(coldData.maxHours, 168);

    const warmWaste = await sksRoute.POST(
      browserJson(
        "/api/sks",
        { action: "create-waste", unitCode: "TKH", bagTag: "TA-WARM-02", weightKg: 9.2, storageTempC: 19.0 },
        "teknik.gorevli@klinorbis.test",
      ),
    );
    assert.equal(warmWaste.status, 201);
    const warmData = await warmWaste.json();
    assert.equal(warmData.maxHours, 48);

    const handover = await sksRoute.POST(
      browserJson("/api/sks", { action: "handover-waste", reference: warmData.reference, carrierManifest: "UATF-2026-991" }, "teknik.mudur@klinorbis.test"),
    );
    assert.equal(handover.status, 200);

    // 3. Kalite dokümanı SoD onayı.
    const docRes = await sksRoute.POST(
      browserJson(
        "/api/sks",
        { action: "create-document", docCode: "KLT-TL-2026", title: "Jeneratör Yük Testi Talimatı", unitCode: "TKH", version: "2.0", submitForApproval: true },
        "teknik.gorevli@klinorbis.test",
      ),
    );
    assert.equal(docRes.status, 201);

    // Yazar kendi dokümanını onaylayamaz.
    const selfDoc = await sksRoute.POST(
      browserJson("/api/sks", { action: "decide-document", docCode: "KLT-TL-2026", decision: "approve" }, "teknik.gorevli@klinorbis.test"),
    );
    assert.equal(selfDoc.status, 403);

    // Yetkili müdür onaylar.
    const okDoc = await sksRoute.POST(
      browserJson("/api/sks", { action: "decide-document", docCode: "KLT-TL-2026", decision: "approve" }, "teknik.mudur@klinorbis.test"),
    );
    assert.equal(okDoc.status, 200);
    assert.equal((await okDoc.json()).status, "yayinda");

    // 4. Birim izolasyonu: LAB personeli TKH SKS kayıtlarını göremez.
    const labSnap = await (await sksRoute.GET(getReq("/api/sks", "lab.personel@klinorbis.test"))).json();
    assert.equal(labSnap.checks.length, 0);
    assert.equal(labSnap.waste.length, 0);
    assert.equal(labSnap.documents.length, 0);

    // 5. Olay/Malzeme bildirimi PII maskeleme ve aktarım.
    const incRes = await sksRoute.POST(
      browserJson(
        "/api/sks",
        { action: "create-incident", kind: "malzeme_talebi", unitCode: "TKH", ownerUnit: "TKH", summary: "Bina turu için test@kurum.org adresine sensör talebi" },
        "teknik.gorevli@klinorbis.test",
      ),
    );
    assert.equal(incRes.status, 201);
    const { reference: incRef } = await incRes.json();
    const opsSnap = await (await sksRoute.GET(getReq("/api/sks", "ops@klinorbis.test"))).json();
    const savedInc = opsSnap.incidents.find((i) => i.reference === incRef);
    assert.match(savedInc.summary, /\[EMAIL_MASKED\]/);

    const transferInc = await sksRoute.POST(
      browserJson(
        "/api/sks",
        { action: "update-incident", reference: incRef, decision: "transfer", nextUnitCode: "BMD", reason: "Biyomedikal sensör stoğundan karşılanmalı." },
        "teknik.mudur@klinorbis.test",
      ),
    );
    assert.equal(transferInc.status, 200);
    assert.equal((await transferInc.json()).ownerUnit, "BMD");
  } finally {
    sqlite.close();
  }
});
