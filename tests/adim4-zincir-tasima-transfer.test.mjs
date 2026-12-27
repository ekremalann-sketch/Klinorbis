import test from 'node:test';
import assert from 'node:assert/strict';
import { createD1, loadRoute, setRuntime, browserJson, ORIGIN } from './helpers/route-harness.mjs';

const { d1, sqlite } = await createD1();
const OPS = 'ops-adim4@klinorbis.test';
const RECEPT = 'danisma-a4@klinorbis.test';
const ULS = 'tasiyici-a4@klinorbis.test';
const ULS_MGR = 'uls-lider-a4@klinorbis.test';
const CLEANER = 'temizlikci-a4@klinorbis.test';
const CTM_MGR = 'ctm-lider-a4@klinorbis.test';
const DHL_DOC = 'hekim-dhl-a4@klinorbis.test';
const CRH_DOC = 'hekim-crh-a4@klinorbis.test';
const TKH = 'teknik-a4@klinorbis.test';

setRuntime(d1, { ownerEmail: OPS, demoEnabled: '0' });

const now = Date.now();
for (const [email, label, role, unit] of [
  [RECEPT, 'Danışma Görevlisi', 'call_agent', 'DNS'],
  [ULS, 'Taşıma Personeli', 'call_agent', 'ULS'],
  [ULS_MGR, 'Taşıma Sorumlusu', 'unit_manager', 'ULS'],
  [CLEANER, 'Temizlik Personeli', 'call_agent', 'CTM'],
  [CTM_MGR, 'Temizlik Lideri', 'unit_manager', 'CTM'],
  [DHL_DOC, 'Dahiliye Hekimi', 'clinician', 'DHL'],
  [CRH_DOC, 'Cerrahi Hekimi', 'clinician', 'CRH'],
  [TKH, 'Teknik Servis', 'unit_manager', 'TKH'],
]) {
  sqlite.prepare('INSERT INTO staff_accounts(email,display_label,system_role,active,created_at) VALUES(?,?,?,1,?)').run(email, label, role, now);
  sqlite.prepare("INSERT INTO unit_memberships(email,unit_code,unit_role,active) VALUES(?,?,'Birim',1)").run(email, unit);
}

const coordApi = await loadRoute('app/api/hospital-coordination/route.ts');
const myWorkApi = await loadRoute('app/api/my-work/route.ts');
const myUnitApi = await loadRoute('app/api/my-unit/route.ts');
const intakeApi = await loadRoute('app/api/intake/route.ts');

const coordPost = (body, email = OPS) => {
  const r = browserJson('/api/hospital-coordination', body, email);
  r.headers.set('x-klinorbis-sim-tenant', 'SIM-KURUM-A');
  return coordApi.POST(r);
};
const coordGet = (email = OPS) =>
  coordApi.GET(new Request(ORIGIN + '/api/hospital-coordination', { headers: { 'oai-authenticated-user-email': email, 'x-klinorbis-sim-tenant': 'SIM-KURUM-A' } }));
const job = (id) => sqlite.prepare('SELECT * FROM simops_jobs WHERE tenant=? AND id=?').get('SIM-KURUM-A', id);

await test('B-7 (UT 6): Danışmanın açtığı taşıma talebi İşlerim, Birimim ve /tasima ekranlarında aynı iş olarak görünür ve tek teslim kuralıyla kapanır', async () => {
  assert.equal((await coordPost({ action: 'init' }, OPS)).status, 200);
  // Danışma "numune-tasima" talebi açar (ULS birimine gider)
  const reqRes = await myWorkApi.POST(browserJson('/api/my-work', {
    action: 'request',
    type: 'numune-tasima',
    location: 'Dahiliye Poliklinik',
    targetLocation: 'Merkez Laboratuvar',
    note: 'Acil kan numunesi kutusu',
  }, RECEPT));
  assert.equal(reqRes.status, 200);
  const created = await reqRes.json();
  const taskRef = `TSK-${created.result.reference}`;
  assert.ok(taskRef.startsWith('TSK-'));

  // İşlerim (ULS) görür
  const mw = await (await myWorkApi.GET(new Request(ORIGIN + '/api/my-work', { headers: { 'oai-authenticated-user-email': ULS } }))).json();
  assert.ok(mw.available.some((t) => t.reference === taskRef), 'ULS İşlerim listesinde görünmeli');

  // Birimim (ULS) görür
  const mu = await (await myUnitApi.GET(new Request(ORIGIN + '/api/my-unit?unit=ULS', { headers: { 'oai-authenticated-user-email': ULS_MGR } }))).json();
  assert.ok(mu.groups.unassigned.some((t) => t.reference === taskRef), 'ULS Birimim listesinde görünmeli');

  // /tasima (/api/hospital-coordination) aynı işi (taskRef) görür
  const cv = await (await coordGet(ULS)).json();
  const trJob = cv.jobs.find((j) => j.id === taskRef);
  assert.ok(trJob, 'Taşıma ekranında aynı TSK işi görünmeli');
  assert.equal(trJob.bed, 'Dahiliye Poliklinik');
  assert.equal(trJob.target, 'Merkez Laboratuvar');

  // /tasima üzerinden kabul -> başlat -> doğrulamasız teslim 422 -> doğrulamalı teslim 200
  assert.equal((await coordPost({ action: 'transition', id: taskRef, version: 1, transition: 'accept' }, ULS)).status, 200);
  assert.equal((await coordPost({ action: 'transition', id: taskRef, version: 1, transition: 'start' }, ULS)).status, 200);
  assert.equal((await coordPost({ action: 'transition', id: taskRef, version: 1, transition: 'deliver', confirmation: { target: 'Merkez Laboratuvar', twoIdentifiersVerified: false, receiverConfirmed: true, receiver: 'PRS-SIM-020' } }, ULS)).status, 422);
  assert.equal((await coordPost({ action: 'transition', id: taskRef, version: 1, transition: 'deliver', confirmation: { target: 'Merkez Laboratuvar', twoIdentifiersVerified: true, receiverConfirmed: true, receiver: 'PRS-SIM-020' } }, ULS)).status, 200);
  assert.equal(sqlite.prepare('SELECT status FROM operational_tasks WHERE reference=?').get(taskRef).status, 'completed');
});

await test('B-7 (UT 5, 7): /izleme zinciri İşlerim ve Birimim yanıtlarında görünür; yatak temizlik kontrolü Birimim kontrol listesinde görünür', async () => {
  // /izleme üzerinden TKH zinciri aç
  const cRes = await intakeApi.POST(browserJson('/api/intake', {
    action: 'create',
    title: 'Klima arızası kontrolü',
    unitCode: 'TKH',
    location: 'Kat 2 Koridor',
    sourceChannel: 'Telefon',
  }, RECEPT));
  assert.equal(cRes.status, 201);
  const chainRef = (await cRes.json()).chain.reference;

  const mwTkh = await (await myWorkApi.GET(new Request(ORIGIN + '/api/my-work', { headers: { 'oai-authenticated-user-email': TKH } }))).json();
  assert.ok(mwTkh.chains.some((c) => c.reference === chainRef), 'Açık zincir İşlerim yanıtında görünmeli');
  const muTkh = await (await myUnitApi.GET(new Request(ORIGIN + '/api/my-unit?unit=TKH', { headers: { 'oai-authenticated-user-email': TKH } }))).json();
  assert.ok(muTkh.chains.some((c) => c.reference === chainRef), 'Açık zincir Birimim yanıtında görünmeli');

  // Yatak temizlik kontrolü (check) CTM Birimim ekranında görünür
  assert.equal((await coordPost({ action: 'duty', email: CLEANER, unit: 'CTM', startsAt: now - 60000, endsAt: now + 8 * 3600000, available: true }, OPS)).status, 200);
  const dep = await coordPost({ action: 'event', event: { id: 'SIM-EVT-A4-CLN', bed: 'YTK-SIM-001', kind: 'departure.confirmed', sourceVersion: 2, observedAt: Date.now(), authority: 'YTKL-SIM-001', synthetic: true } }, OPS);
  const cleanId = (await dep.json()).task;
  assert.equal((await coordPost({ action: 'transition', id: cleanId, version: job(cleanId).version, transition: 'accept' }, CLEANER)).status, 200);
  assert.equal((await coordPost({ action: 'transition', id: cleanId, version: job(cleanId).version, transition: 'start' }, CLEANER)).status, 200);
  assert.equal((await coordPost({ action: 'transition', id: cleanId, version: job(cleanId).version, transition: 'complete' }, CLEANER)).status, 200);

  const muCtm = await (await myUnitApi.GET(new Request(ORIGIN + '/api/my-unit?unit=CTM', { headers: { 'oai-authenticated-user-email': CTM_MGR } }))).json();
  assert.ok(muCtm.groups.inspection.some((i) => i.reference === cleanId && i.location === 'YTK-SIM-001'), 'Kontrol bekleyen yatak temizliği CTM Birimim listesinde görünmeli');
});

await test('B-8 (UT 19, 21, 40): BED_ID olay kabulü, hedef birim hekimi transfer onayı, isteyenin yanıtlayamaması ve lider ataması', async () => {
  // UT 21: DHL-SIM-101 ve CRH-SIM-201 gibi birim önekli yataklar olay alabilir
  sqlite.prepare("INSERT INTO simops_beds(tenant,id,campus,building,floor,unit,room,hbys,physical,cleaning,technical,staffed,review,observed_at,source_version) VALUES('SIM-KURUM-A','DHL-SIM-101','Kampüs A','Bina 1','Kat 2','DHL','D-101','occupied','occupied','ready',1,1,0,?,1)").run(now);
  sqlite.prepare("INSERT INTO simops_beds(tenant,id,campus,building,floor,unit,room,hbys,physical,cleaning,technical,staffed,review,observed_at,source_version) VALUES('SIM-KURUM-A','CRH-SIM-201','Kampüs A','Bina 1','Kat 3','CRH','C-201','vacant','departed','ready',1,1,0,?,1)").run(now);
  const evUnit = await coordPost({ action: 'event', event: { id: 'SIM-EVT-A4-DHL', bed: 'DHL-SIM-101', kind: 'occupancy.confirmed', sourceVersion: 2, observedAt: Date.now(), authority: 'YTKL-SIM-001', synthetic: true } }, OPS);
  assert.equal(evUnit.status, 200, 'DHL-SIM-101 gibi BED_ID uyumlu yatak kodu olay alabilmeli');

  // UT 19: DHL hekimi CRH yatağına transfer ister -> offered; kendisi yanıtlayamaz (403); CRH hekimi yanıtlar (200)
  const trRes = await coordPost({ action: 'transport', bed: 'DHL-SIM-101', target: 'CRH-SIM-201', patient: 'HST-SIM-801', authority: 'YTKL-SIM-001', decidedAt: Date.now() - 1000, mode: 'sedye', urgency: 'planli' }, DHL_DOC);
  assert.equal(trRes.status, 200);
  const tr = await trRes.json();
  assert.equal(tr.status, 'offered');
  assert.equal((await coordPost({ action: 'transfer-decide', id: tr.id, version: job(tr.id).version, decision: 'accept' }, DHL_DOC)).status, 403, 'İsteyen kendi teklifini yanıtlayamamalı');
  assert.equal((await coordPost({ action: 'transfer-decide', id: tr.id, version: job(tr.id).version, decision: 'accept' }, CRH_DOC)).status, 200, 'Hedef birim hekimi teklifi kabul edebilmeli');

  // UT 40: ULS lideri kuyruktaki taşıma işini aktif vardiyadaki ULS personeline atar
  assert.equal((await coordPost({ action: 'duty', email: ULS, unit: 'ULS', startsAt: now - 60000, endsAt: now + 8 * 3600000, available: true }, OPS)).status, 200);
  assert.equal((await coordPost({ action: 'assign', id: tr.id, version: job(tr.id).version, to: ULS }, ULS)).status, 403, 'Normal personel atama yapamamalı');
  const assignRes = await coordPost({ action: 'assign', id: tr.id, version: job(tr.id).version, to: ULS }, ULS_MGR);
  assert.equal(assignRes.status, 200, 'Birim lideri aktif vardiyadaki personeline iş atayabilmeli');
  assert.equal(job(tr.id).owner, ULS);
  assert.equal(job(tr.id).status, 'accepted');
});
