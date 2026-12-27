import test from 'node:test';
import assert from 'node:assert/strict';
import { createD1, loadRoute, setRuntime, browserJson, ORIGIN } from './helpers/route-harness.mjs';

const { d1, sqlite } = await createD1();
const OPS = 'ops-adim2@klinorbis.test';
const CLEANER = 'temizlikci@klinorbis.test';
const LEADER = 'temizlik-lider@klinorbis.test';
const ULS = 'tasiyici@klinorbis.test';
const DHL_NURSE = 'hemsire-dhl@klinorbis.test';
const CRH_MGR = 'sorumlu-crh@klinorbis.test';
const YTK_MGR = 'ytk-koord@klinorbis.test';
const KURUM_B_CTM = 'kurumb-ctm@klinorbis.test';

setRuntime(d1, { ownerEmail: OPS, demoEnabled: '0' });

const now = Date.now();
const accounts = [
  [CLEANER, 'Temizlik Personeli', 'call_agent', 'CTM'],
  [LEADER, 'Temizlik Lideri', 'unit_manager', 'CTM'],
  [ULS, 'Hasta Taşıma Personeli', 'call_agent', 'ULS'],
  [DHL_NURSE, 'Dahiliye Hemşiresi', 'unit_manager', 'DHL'],
  [CRH_MGR, 'Cerrahi Sorumlusu', 'unit_manager', 'CRH'],
  [YTK_MGR, 'Yatak Koordinatörü', 'unit_manager', 'YTK'],
  [KURUM_B_CTM, 'Kurum B Temizlik', 'call_agent', 'CTM'],
];
for (const [email, label, role, unit] of accounts) {
  sqlite.prepare('INSERT INTO staff_accounts(email,display_label,system_role,active,created_at) VALUES(?,?,?,1,?)').run(email, label, role, now);
  sqlite.prepare("INSERT INTO unit_memberships(email,unit_code,unit_role,active) VALUES(?,?,'Birim',1)").run(email, unit);
}

const api = await loadRoute('app/api/hospital-coordination/route.ts');
const phoneJobsMod = await loadRoute('lib/phone-jobs.ts');

const post = (body, email = OPS, tenant = 'SIM-KURUM-A') => {
  const r = browserJson('/api/hospital-coordination', body, email);
  r.headers.set('x-klinorbis-sim-tenant', tenant);
  return api.POST(r);
};
const job = (id) => sqlite.prepare('SELECT * FROM simops_jobs WHERE tenant=? AND id=?').get('SIM-KURUM-A', id);
const bed = (id) => sqlite.prepare('SELECT * FROM simops_beds WHERE tenant=? AND id=?').get('SIM-KURUM-A', id);
const notifsFor = (email, kind) =>
  sqlite.prepare('SELECT * FROM staff_notifications WHERE email=? AND kind=? ORDER BY id DESC').all(email, kind);

let seq = 0;
const evt = (b, kind, sourceVersion) => ({
  id: 'SIM-EVT-A2-' + (++seq),
  bed: b,
  kind,
  sourceVersion,
  observedAt: Date.now(),
  authority: 'YTKL-SIM-001',
  synthetic: true,
});

await test('ADIM 2 kurulum: hastane, birimler, vardiyalar ve Kurum B izolasyonu', async () => {
  assert.equal((await post({ action: 'init' }, OPS)).status, 200);
  // Kurum B izole CTM üyesi
  sqlite.prepare('INSERT INTO simops_members(tenant,email) VALUES(?,?)').run('SIM-KURUM-B', KURUM_B_CTM);
  // DHL ve CRH yatakları ekle
  sqlite.prepare("INSERT INTO simops_beds(tenant,id,campus,building,floor,unit,room,hbys,physical,cleaning,technical,staffed,review,observed_at,source_version) VALUES('SIM-KURUM-A','YTK-SIM-201','Kampüs A','Bina 1','Kat 2','DHL','D-201','occupied','occupied','ready',1,1,0,?,1)").run(now);
  sqlite.prepare("INSERT INTO simops_beds(tenant,id,campus,building,floor,unit,room,hbys,physical,cleaning,technical,staffed,review,observed_at,source_version) VALUES('SIM-KURUM-A','YTK-SIM-202','Kampüs A','Bina 1','Kat 2','DHL','D-202','occupied','occupied','ready',1,1,0,?,1)").run(now);
  sqlite.prepare("INSERT INTO simops_beds(tenant,id,campus,building,floor,unit,room,hbys,physical,cleaning,technical,staffed,review,observed_at,source_version) VALUES('SIM-KURUM-A','YTK-SIM-203','Kampüs A','Bina 1','Kat 3','CRH','C-301','vacant','departed','ready',1,1,0,?,1)").run(now);
  // CTM ve ULS aktif vardiyaları
  for (const [email, unit] of [[CLEANER, 'CTM'], [LEADER, 'CTM'], [ULS, 'ULS']]) {
    assert.equal((await post({ action: 'duty', email, unit, startsAt: now - 60000, endsAt: now + 8 * 3600000, available: true }, OPS)).status, 200);
  }
});

let cleanId;
await test('B-4: fiziksel ayrılışta CTM birimine yeni temizlik bildirimi gider, Kurum B almaz', async () => {
  const res = await post({ action: 'event', event: evt('YTK-SIM-201', 'departure.confirmed', 2) }, OPS);
  assert.equal(res.status, 200);
  cleanId = (await res.json()).task;
  assert.ok(cleanId);
  assert.ok(notifsFor(CLEANER, 'cleaning').some((n) => n.detail.includes('YTK-SIM-201')));
  assert.ok(notifsFor(LEADER, 'cleaning').some((n) => n.detail.includes('YTK-SIM-201')));
  assert.equal(notifsFor(KURUM_B_CTM, 'cleaning').length, 0);
});

await test('B-3 & B-4: temizlik bitince kontrol bildirimi gider; tekrar temizle lider tarafından gerekçeyle çalışır', async () => {
  assert.equal((await post({ action: 'transition', id: cleanId, version: job(cleanId).version, transition: 'accept' }, CLEANER)).status, 200);
  assert.equal((await post({ action: 'transition', id: cleanId, version: job(cleanId).version, transition: 'start' }, CLEANER)).status, 200);
  assert.equal((await post({ action: 'transition', id: cleanId, version: job(cleanId).version, transition: 'complete' }, CLEANER)).status, 200);

  // Kontrol bekliyor bildirimi lidere ve yöneticiye gider, işi yapan temizlikçiye gitmez
  assert.ok(notifsFor(LEADER, 'inspection').some((n) => n.detail.includes('YTK-SIM-201')));
  assert.ok(notifsFor(OPS, 'inspection').some((n) => n.detail.includes('YTK-SIM-201')));
  assert.equal(notifsFor(CLEANER, 'inspection').length, 0);

  // İşi yapan kendi işini rework yapamaz (403)
  assert.equal((await post({ action: 'transition', id: cleanId, version: job(cleanId).version, transition: 'rework', confirmation: { reason: 'Eksik alan' } }, CLEANER)).status, 403);
  // Başka birim (DHL) rework yapamaz (403)
  assert.equal((await post({ action: 'transition', id: cleanId, version: job(cleanId).version, transition: 'rework', confirmation: { reason: 'Eksik alan' } }, DHL_NURSE)).status, 403);
  // Gerekçesiz veya kısa gerekçeli rework reddedilir (422)
  assert.equal((await post({ action: 'transition', id: cleanId, version: job(cleanId).version, transition: 'rework' }, LEADER)).status, 422);
  assert.equal((await post({ action: 'transition', id: cleanId, version: job(cleanId).version, transition: 'rework', confirmation: { reason: 'ab' } }, LEADER)).status, 422);

  // Lider geçerli gerekçeyle tekrar temizle gönderir -> 200, iş active'e döner, sahip korunur, temizlikçiye bildirim gider
  const rwRes = await post({ action: 'transition', id: cleanId, version: job(cleanId).version, transition: 'rework', confirmation: { reason: 'Yatak kenarı dezenfeksiyonu eksik' } }, LEADER);
  assert.equal(rwRes.status, 200);
  assert.equal(job(cleanId).status, 'active');
  assert.equal(job(cleanId).owner, CLEANER);
  assert.equal(job(cleanId).reason, 'Yatak kenarı dezenfeksiyonu eksik');
  assert.equal(bed('YTK-SIM-201').cleaning, 'active');
  assert.ok(notifsFor(CLEANER, 'rework').some((n) => n.detail.includes('Yatak kenarı dezenfeksiyonu eksik')));
});

await test('B-3: eşzamanlı inspect + rework yarışında yalnızca biri kazanır; phoneStep canRework üretir', async () => {
  // Temizlikçi tekrar bitirir
  assert.equal((await post({ action: 'transition', id: cleanId, version: job(cleanId).version, transition: 'complete' }, CLEANER)).status, 200);
  const current = job(cleanId);

  // phoneStep kontrolü
  const inspectorStep = phoneJobsMod.phoneStep(current, LEADER, true);
  assert.equal(inspectorStep?.action, 'inspect');
  assert.equal(inspectorStep?.canRework, true);
  assert.equal(phoneJobsMod.phoneStep(current, CLEANER, true), null);
  assert.equal(phoneJobsMod.phoneJobs([{ ...current, canAct: false }], DHL_NURSE, 'cleaning', null, true).length, 0);

  // Bekleyen DHL yatışı ekle (hazır yatak öneri bildirimi için)
  assert.equal((await post({ action: 'admission', patient: 'HST-SIM-501', targetUnit: 'DHL', arrivedAt: now - 3600000, decidedAt: now - 600000 }, DHL_NURSE)).status, 200);

  // Eşzamanlı inspect (OPS) ve rework (LEADER) -> biri 200, diğeri 409
  const [r1, r2] = await Promise.all([
    post({ action: 'transition', id: cleanId, version: current.version, transition: 'inspect' }, OPS),
    post({ action: 'transition', id: cleanId, version: current.version, transition: 'rework', confirmation: { reason: 'Eşzamanlı kontrol notu' } }, LEADER),
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);

  // Eğer rework kazandıysa tekrar tamamlayıp inspect yapalım ki hazır yatak bildirimini doğrulayalım
  if (job(cleanId).status === 'active') {
    assert.equal((await post({ action: 'transition', id: cleanId, version: job(cleanId).version, transition: 'complete' }, CLEANER)).status, 200);
    assert.equal((await post({ action: 'transition', id: cleanId, version: job(cleanId).version, transition: 'inspect' }, OPS)).status, 200);
  }
  assert.equal(job(cleanId).status, 'done');
  assert.equal(bed('YTK-SIM-201').cleaning, 'ready');

  // B-4: Hazır yatak -> bekleyen yatışın birimi (DHL) ve YTK bildirim alır; hasta kodu içermez ve sıralama yapmaz
  const dhlReady = notifsFor(DHL_NURSE, 'bed_ready');
  const ytkReady = notifsFor(YTK_MGR, 'bed_ready');
  assert.ok(dhlReady.some((n) => n.detail.includes('YTK-SIM-201') && n.detail.includes('sıralama yapılmaz') && !n.detail.includes('HST-SIM-501')));
  assert.ok(ytkReady.some((n) => n.detail.includes('YTK-SIM-201')));
});

await test('B-4: transfer teklifi hedef birime, kabulde ULS birimine ve teslimde CTM birimine bildirim gönderir', async () => {
  // DHL hemşiresi CRH hazır yatağına transfer teklif eder -> status: offered, CRH sorumlusuna teklif bildirimi gider
  const trRes = await post({
    action: 'transport',
    bed: 'YTK-SIM-202',
    target: 'YTK-SIM-203',
    patient: 'HST-SIM-502',
    authority: 'YTKL-SIM-002',
    decidedAt: Date.now() - 1000,
    mode: 'sedye',
    urgency: 'planli',
  }, DHL_NURSE);
  assert.equal(trRes.status, 200);
  const trData = await trRes.json();
  assert.equal(trData.status, 'offered');
  assert.ok(notifsFor(CRH_MGR, 'transfer_offer').some((n) => n.detail.includes('YTK-SIM-203')));
  assert.equal(notifsFor(ULS, 'transport').length, 0);

  // CRH sorumlusu teklifi kabul eder -> status: queued, ULS birimine yeni taşıma bildirimi gider
  const decRes = await post({ action: 'transfer-decide', id: trData.id, version: job(trData.id).version, decision: 'accept' }, CRH_MGR);
  assert.equal(decRes.status, 200);
  assert.ok(notifsFor(ULS, 'transport').some((n) => n.detail.includes(trData.id)));

  // ULS taşır ve teslim eder -> boşalan kaynak yatak (YTK-SIM-202) için CTM yeni temizlik bildirimi alır
  assert.equal((await post({ action: 'transition', id: trData.id, version: job(trData.id).version, transition: 'accept' }, ULS)).status, 200);
  assert.equal((await post({ action: 'transition', id: trData.id, version: job(trData.id).version, transition: 'start' }, ULS)).status, 200);
  const delRes = await post({
    action: 'transition',
    id: trData.id,
    version: job(trData.id).version,
    transition: 'deliver',
    confirmation: { target: 'YTK-SIM-203', twoIdentifiersVerified: true, receiverConfirmed: true, receiver: 'PRS-SIM-009' },
  }, ULS);
  assert.equal(delRes.status, 200);
  assert.ok(notifsFor(CLEANER, 'cleaning').some((n) => n.detail.includes('YTK-SIM-202')));
});
