// Kurumsal adım adım süreç izleme zinciri (/api/intake) ve SKS/Kalite (/api/sks) regresyon testleri.
// Yalnız sentetik test verisi kullanılır; klinik karar veya semptom triyajı yoktur.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { browserJson, createD1, loadRoute, ORIGIN, setRuntime } from "./helpers/route-harness.mjs";

const guided = await loadRoute("lib/guided-intake.ts");
const flowAnalytics = await loadRoute("lib/flow-analytics.ts");
const sksLib = await loadRoute("lib/sks-operations.ts");
const privacyLib = await loadRoute("lib/privacy.ts");
const pilotLib = await loadRoute("lib/pilot-automation.ts");
const dbMod = await loadRoute("db/index.ts");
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
    assert.equal("intakeActor" in created.chain, false, "yanıtta tam e-posta bulunmaz");
    assert.equal(created.chain.openedByMe, true);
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
    assert.equal(transferred.chain.currentOwnerLabel, null);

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

    // 7. İade edilen iş henüz kabul edilmediği için doğrudan kapatılamaz (409 NOT_ACCEPTED).
    const prematureDone = await intakeRoute.POST(
      browserJson("/api/intake", { action: "complete", reference: ref, reason: "Kabul öncesi kapatma denemesi." }, "teknik.mudur@klinorbis.test"),
    );
    assert.equal(prematureDone.status, 409);
    assert.equal((await prematureDone.json()).code, "NOT_ACCEPTED");

    // Çağrı görevlisi başka birimin (TKH) zincirini kapatamaz (403 UNIT_ACCESS_DENIED).
    const crossUnitClose = await intakeRoute.POST(
      browserJson("/api/intake", { action: "complete", reference: ref, reason: "Yetkisiz kapatma denemesi." }, "cagri@klinorbis.test"),
    );
    assert.equal(crossUnitClose.status, 403);
    assert.equal((await crossUnitClose.json()).code, "UNIT_ACCESS_DENIED");

    // Teknik müdür önce kabul eder, ardından süreci tamamlar ve kapatır.
    const reAccept = await intakeRoute.POST(
      browserJson("/api/intake", { action: "accept", reference: ref }, "teknik.mudur@klinorbis.test"),
    );
    assert.equal(reAccept.status, 200);

    const doneRes = await intakeRoute.POST(
      browserJson("/api/intake", { action: "complete", reference: ref, reason: "Kapı motoru yenilendi ve test edildi." }, "teknik.mudur@klinorbis.test"),
    );
    assert.equal(doneRes.status, 200);
    // İş bitti demek kaydı kapatmaz: bağımsız onay beklenir.
    assert.equal((await doneRes.json()).chain.status, "onay_bekliyor");
    const workerApprove = await intakeRoute.POST(browserJson("/api/intake", { action: "approve", reference: ref }, "teknik.gorevli@klinorbis.test"));
    assert.equal(workerApprove.status, 403, "işte daha önce çalışan kişi, aktarımdan sonra da onaylayamaz");
    const closeRes = await intakeRoute.POST(browserJson("/api/intake", { action: "approve", reference: ref }, "ops@klinorbis.test"));
    assert.equal(closeRes.status, 200);
    const doneData = await closeRes.json();
    assert.equal(doneData.chain.status, "tamamlandi");
    assert.ok(doneData.chain.closedAt);
    assert.equal(doneData.chain.hops.length, 9);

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
        { action: "create-waste", unitCode: "TKH", bagTag: "TA-COLD-01", weightKg: 14.5, storageTempC: 3.5, storagePlace: "depo", capacityOk: true },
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

test("flow-analytics: 4 klinik dışı otomasyon zinciri ve canlı verimlilik KPI hesaplaması", () => {
  assert.equal(flowAnalytics.OPERATIONAL_AUTOMATION_CHAINS.length, 4);
  const paths = new Set(flowAnalytics.OPERATIONAL_AUTOMATION_CHAINS.map((c) => c.nextAutoLinkPath));
  assert.deepEqual(paths, new Set(["/yatak", "/varliklar", "/sks-kalite", "/kodlar"]));
  for (const chain of flowAnalytics.OPERATIONAL_AUTOMATION_CHAINS) {
    assert.equal(chain.clinicalDecision, false);
    assert.ok(chain.steps.length >= 2);
    assert.ok(chain.escalationTarget.length >= 3);
  }

  // Boş veri seti güvenli varsayılanları döner.
  const emptyKpis = flowAnalytics.computeFlowEfficiencyKpis([]);
  assert.equal(emptyKpis.totalChains, 0);
  assert.equal(emptyKpis.slaCompliancePct, null, "veri yokken uyum yüzdesi üretilmez");
  assert.equal(emptyKpis.avgAcceptMinutes, null);
  assert.equal(emptyKpis.avgHopWaitMinutes, null);
  assert.equal(emptyKpis.overdueOpen, 0);
  assert.equal(emptyKpis.completedCount, 0);
  assert.equal(emptyKpis.bottleneckUnit, null);

  // Sentetik zincir verisiyle ortalama kabul, adım bekleme, SLA uyumu ve darboğaz birim hesabı.
  const now = Date.now();
  const sampleChains = [
    {
      status: "tamamlandi",
      slaBreached: false,
      currentUnitCode: "TKH",
      currentUnitName: "Teknik Hizmetler",
      createdAt: now - 3_600_000,
      updatedAt: now - 1_800_000,
      hops: [
        { action: "alindi", fromUnitCode: "CAG", fromUnitName: "Çağrı", toUnitCode: "CAG", toUnitName: "Çağrı", durationSec: 0, createdAt: now - 3_600_000 },
        { action: "yonlendirildi", fromUnitCode: "CAG", fromUnitName: "Çağrı", toUnitCode: "TKH", toUnitName: "Teknik Hizmetler", durationSec: 120, createdAt: now - 3_480_000 },
        { action: "kabul_edildi", fromUnitCode: "TKH", fromUnitName: "Teknik Hizmetler", toUnitCode: "TKH", toUnitName: "Teknik Hizmetler", durationSec: 360, createdAt: now - 3_120_000 },
        { action: "tamamlandi", fromUnitCode: "TKH", fromUnitName: "Teknik Hizmetler", toUnitCode: "TKH", toUnitName: "Teknik Hizmetler", durationSec: 600, createdAt: now - 2_520_000 },
      ],
    },
    {
      status: "islemde",
      slaBreached: true,
      currentUnitCode: "BMD",
      currentUnitName: "Biyomedikal",
      createdAt: now - 5_400_000,
      updatedAt: now - 600_000,
      hops: [
        { action: "alindi", fromUnitCode: "CAG", fromUnitName: "Çağrı", toUnitCode: "CAG", toUnitName: "Çağrı", durationSec: 0, createdAt: now - 5_400_000 },
        { action: "yonlendirildi", fromUnitCode: "CAG", fromUnitName: "Çağrı", toUnitCode: "BMD", toUnitName: "Biyomedikal", durationSec: 180, createdAt: now - 5_220_000 },
        { action: "kabul_edildi", fromUnitCode: "BMD", fromUnitName: "Biyomedikal", toUnitCode: "BMD", toUnitName: "Biyomedikal", durationSec: 1_200, createdAt: now - 4_020_000 },
      ],
    },
  ];

  const kpis = flowAnalytics.computeFlowEfficiencyKpis(sampleChains, now);
  assert.equal(kpis.totalChains, 2);
  assert.equal(kpis.completedCount, 1);
  assert.equal(kpis.overdueOpen, 1);
  assert.equal(kpis.slaCompliancePct, 50);
  // Kabul süreleri: 360sn (6 dk) ve 1200sn (20 dk) => ortalama 13 dk
  assert.equal(kpis.avgAcceptMinutes, 13);
  // Adım süreleri: 120, 360, 600, 180, 1200 => toplam 2460sn / 5 = 492sn = 8.2 dk
  assert.equal(kpis.avgHopWaitMinutes, 8.2);
  // BMD: kabul 1200 sn + son adımdan beri süren 4020 sn = 5220 / 2 = 43,5 dk. Yönlendirme süreleri CAG'ındır.
  assert.equal(kpis.bottleneckUnit?.unitCode, "BMD");
  assert.equal(kpis.bottleneckUnit?.avgWaitMinutes, 43.5);
  assert.equal(kpis.bottleneckUnit?.openCount, 1);
});

test("POST /api/intake action:'suggest' çalışır ve GET ?suggest= URL sorgusu kaldırılmıştır", async () => {
  const { sqlite, getReq } = await setupEnv();
  try {
    const postRes = await intakeRoute.POST(
      browserJson(
        "/api/intake",
        { action: "suggest", channel: "Telefon", query: "B Blok asansör kapısı kapanmıyor" },
        "cagri@klinorbis.test",
      ),
    );
    assert.equal(postRes.status, 200);
    const postData = await postRes.json();
    assert.equal(postData.suggestion.targetUnitCode, "TKH");
    assert.equal(postData.suggestion.clinicalInterpreted, false);

    // GET ?suggest=... artık öneri döndürmez; normal liste yanıtı döner.
    const getRes = await intakeRoute.GET(getReq("/api/intake?suggest=asansor&channel=Telefon", "cagri@klinorbis.test"));
    assert.equal(getRes.status, 200);
    const getData = await getRes.json();
    assert.equal("suggestion" in getData, false);
    assert.ok(Array.isArray(getData.chains));
  } finally {
    sqlite.close();
  }
});

test("privacy: TC/TCKN/kimlik etiketli 11 haneli diziler sağlama toplamı geçersiz olsa da [TCKN_MASKED] olur", () => {
  const r1 = privacyLib.redactPII("TC 12345678901 kaydı kontrol edilecek");
  assert.equal(r1.maskedText, "TC [TCKN_MASKED] kaydı kontrol edilecek");
  assert.ok(r1.detected.includes("TCKN"));

  const r2 = privacyLib.redactPII("TCKN: 12345678901, Kimlik no: 98765432109");
  assert.equal(r2.maskedText, "TCKN: [TCKN_MASKED], Kimlik no: [TCKN_MASKED]");
  assert.ok(r2.detected.includes("TCKN"));

  // Etiketsiz ve sağlama toplamı geçersiz 11 haneli sayıya dokunulmaz.
  const r3 = privacyLib.redactPII("Sipariş numarası 12345678901");
  assert.equal(r3.maskedText, "Sipariş numarası 12345678901");
});

test("SKS: hedef aralık dışı ölçüm (3.2 bar / 4.0-5.0 bar) otomatik uygunsuz olur ve Günlük dueAt +24 saattir", async () => {
  const { sqlite } = await setupEnv();
  try {
    const beforeMs = Date.now();
    const outOfRange = await sksRoute.POST(
      browserJson(
        "/api/sks",
        {
          action: "create-check",
          category: "medikal_gaz",
          title: "Oksijen basıncı düşüş testi",
          unitCode: "TKH",
          period: "Günlük",
          targetValue: "4.0-5.0 bar",
          measuredValue: "3.2 bar",
          status: "uygun", // İstemci uygun gönderse bile sunucu uygunsuz olarak zorlamalıdır
        },
        "teknik.gorevli@klinorbis.test",
      ),
    );
    assert.equal(outOfRange.status, 201);
    const data = await outOfRange.json();
    assert.equal(data.status, "uygunsuz");

    const row = sqlite.prepare("SELECT status, due_at, created_at FROM sks_periodic_checks WHERE reference = ?").get(data.reference);
    assert.equal(row.status, "uygunsuz");
    // Günlük periyot için due_at = created_at + 24 saat (7 gün değil)
    const diffHours = Math.round((Number(row.due_at) - Number(row.created_at)) / 3_600_000);
    assert.equal(diffHours, 24);
    assert.ok(Number(row.due_at) >= beforeMs + 23 * 3_600_000 && Number(row.due_at) <= Date.now() + 25 * 3_600_000);

    // Virgüllü ondalık aralık ("4,0-5,0") da kontrol edilir.
    assert.equal(sksLib.evaluateMeasuredAgainstTarget("4,0-5,0", "5,4 bar"), "uygunsuz");
    assert.equal(sksLib.evaluateMeasuredAgainstTarget("4,0-5,0", "4,5 bar"), "uygun");
  } finally {
    sqlite.close();
  }
});

test("atomik denetim kaydı: audit_logs yazımı başarısız olursa süreç ve SKS durumu geri alınır", async () => {
  const { sqlite } = await setupEnv();
  try {
    // audit_logs eklemesini engelleyen sentetik tetikleyici ile işlem geri alma kanıtı.
    sqlite.exec(`
      CREATE TRIGGER fail_audit_for_test BEFORE INSERT ON audit_logs
      BEGIN SELECT RAISE(ABORT, 'FORCED_AUDIT_FAILURE'); END;
    `);

    const chainRes = await intakeRoute.POST(
      browserJson(
        "/api/intake",
        { action: "create", sourceChannel: "Telefon", title: "Atomik test asansör arızası" },
        "cagri@klinorbis.test",
      ),
    );
    assert.equal(chainRes.status, 500);
    const chainCount = sqlite.prepare("SELECT COUNT(*) AS c FROM process_chains").get().c;
    const hopCount = sqlite.prepare("SELECT COUNT(*) AS c FROM process_chain_hops").get().c;
    assert.equal(chainCount, 0, "denetim hatasında process_chains satırı geri alınmalıdır");
    assert.equal(hopCount, 0, "denetim hatasında process_chain_hops satırları geri alınmalıdır");

    const sksRes = await sksRoute.POST(
      browserJson(
        "/api/sks",
        {
          action: "create-check",
          category: "su_klor",
          title: "Klor ölçüm atomik testi",
          unitCode: "TKH",
          period: "Günlük",
          targetValue: "0.2-0.5 ppm",
          measuredValue: "0.3 ppm",
          status: "uygun",
        },
        "teknik.gorevli@klinorbis.test",
      ),
    );
    assert.equal(sksRes.status, 500);
    const checkCount = sqlite.prepare("SELECT COUNT(*) AS c FROM sks_periodic_checks").get().c;
    assert.equal(checkCount, 0, "denetim hatasında sks_periodic_checks satırı geri alınmalıdır");
  } finally {
    sqlite.close();
  }
});

test("pilot-automation: demoEnabled kapalıyken canlı tablolara sentetik kayıt yazılmaz", async () => {
  const { sqlite } = await setupEnv();
  try {
    const db = dbMod.getDb();
    await pilotLib.ensurePilotBaseline(db);
    const hb = await pilotLib.advancePilotAutomation(db, new Date());
    assert.equal(hb.enabled, false);
    for (const table of ["tickets", "operational_tasks", "call_sessions", "approvals", "workflow_jobs", "automation_events"]) {
      const count = sqlite.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
      assert.equal(count, 0, `demo kapalıyken ${table} tablosuna yazılmamalı`);
    }
  } finally {
    sqlite.close();
  }
});

test("drizzle/meta/_journal.json tüm SQL migrasyonlarını içerir ve temiz SQLite veritabanına sırayla uygulanır", async () => {
  const drizzleDir = new URL("../drizzle/", import.meta.url);
  const journalRaw = await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8");
  const journal = JSON.parse(journalRaw);
  const diskFiles = (await readdir(drizzleDir)).filter((f) => f.endsWith(".sql")).sort();
  const journalTags = journal.entries.map((e) => `${e.tag}.sql`);

  assert.ok(journalTags.includes("0024_kurumsal_akis_izleme.sql"));
  assert.ok(journalTags.includes("0025_sks_ve_kalite.sql"));
  assert.deepEqual([...journalTags].sort(), diskFiles, "tüm migrasyon dosyaları _journal.json içinde kayıtlı olmalıdır");

  const fresh = new DatabaseSync(":memory:");
  try {
    for (const entry of journal.entries) {
      const sqlText = await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8");
      for (const stmt of sqlText.split("--> statement-breakpoint")) {
        if (stmt.trim()) fresh.exec(stmt);
      }
    }
    const tables = new Set(
      fresh.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name),
    );
    for (const expected of [
      "process_chains",
      "process_chain_hops",
      "sks_periodic_checks",
      "medical_waste_logs",
      "quality_documents",
      "quality_incidents",
    ]) {
      assert.ok(tables.has(expected), `${expected} tablosu migrasyonlarla oluşmalıdır`);
    }
  } finally {
    fresh.close();
  }
});
