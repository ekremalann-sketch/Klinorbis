import test from 'node:test';
import assert from 'node:assert/strict';
import { createD1, loadRoute, setRuntime, browserJson, ORIGIN } from './helpers/route-harness.mjs';

const { d1, sqlite } = await createD1();
const OPS = 'ops-adim3@klinorbis.test';
const ULS = 'tasiyici-a3@klinorbis.test';
const DHL_NURSE = 'hemsire-a3@klinorbis.test';

setRuntime(d1, { ownerEmail: OPS, demoEnabled: '0' });

const now = Date.now();
for (const [email, label, role, unit] of [
  [ULS, 'Taşıyıcı', 'call_agent', 'ULS'],
  [DHL_NURSE, 'Dahiliye Hemşiresi', 'unit_manager', 'DHL'],
]) {
  sqlite.prepare('INSERT INTO staff_accounts(email,display_label,system_role,active,created_at) VALUES(?,?,?,1,?)').run(email, label, role, now);
  sqlite.prepare("INSERT INTO unit_memberships(email,unit_code,unit_role,active) VALUES(?,?,'Birim',1)").run(email, unit);
}

const coordApi = await loadRoute('app/api/hospital-coordination/route.ts');
const opsFocusApi = await loadRoute('app/api/operations-focus/route.ts');
const workspaceApi = await loadRoute('app/api/workspace/route.ts');

const post = (body, email = OPS) => {
  const r = browserJson('/api/hospital-coordination', body, email);
  r.headers.set('x-klinorbis-sim-tenant', 'SIM-KURUM-A');
  return coordApi.POST(r);
};
const getCoord = (email = OPS) =>
  coordApi.GET(new Request(ORIGIN + '/api/hospital-coordination', { headers: { 'oai-authenticated-user-email': email, 'x-klinorbis-sim-tenant': 'SIM-KURUM-A' } }));
const bed = (id) => sqlite.prepare('SELECT * FROM simops_beds WHERE tenant=? AND id=?').get('SIM-KURUM-A', id);
const job = (id) => sqlite.prepare('SELECT * FROM simops_jobs WHERE tenant=? AND id=?').get('SIM-KURUM-A', id);

await test('B-5: taşıma tesliminde hastanın açık yatış sayacı otomatik kapanır; eşleşen HBYS olayı incelemeyi kapatır', async () => {
  assert.equal((await post({ action: 'init' }, OPS)).status, 200);
  // Kaynak dolu yatak ve hedef hazır yatak
  sqlite.prepare("UPDATE simops_beds SET physical='occupied',hbys='occupied',cleaning='ready',review=0,observed_at=?,source_version=1 WHERE tenant='SIM-KURUM-A' AND id='YTK-SIM-001'").run(now);
  sqlite.prepare("UPDATE simops_beds SET unit='DHL',physical='departed',hbys='vacant',cleaning='ready',technical=1,staffed=1,review=0,observed_at=?,source_version=1 WHERE tenant='SIM-KURUM-A' AND id='YTK-SIM-002'").run(now);
  assert.equal((await post({ action: 'duty', email: ULS, unit: 'ULS', startsAt: now - 60000, endsAt: now + 8 * 3600000, available: true }, OPS)).status, 200);

  // Hasta için açık yatış sayacı aç
  const admRes = await post({ action: 'admission', patient: 'HST-SIM-701', targetUnit: 'DHL', arrivedAt: now - 3600000, decidedAt: now - 600000 }, DHL_NURSE);
  assert.equal(admRes.status, 200);
  const admId = (await admRes.json()).id;
  assert.equal(sqlite.prepare('SELECT placed_at FROM simops_admissions WHERE id=?').get(admId).placed_at, null);

  // Transfer oluştur ve teslim et
  const trRes = await post({ action: 'transport', bed: 'YTK-SIM-001', target: 'YTK-SIM-002', patient: 'HST-SIM-701', authority: 'YTKL-SIM-001', decidedAt: now - 1000, mode: 'sedye', urgency: 'planli' }, OPS);
  assert.equal(trRes.status, 200);
  const trId = (await trRes.json()).id;
  assert.equal((await post({ action: 'transition', id: trId, version: job(trId).version, transition: 'accept' }, ULS)).status, 200);
  assert.equal((await post({ action: 'transition', id: trId, version: job(trId).version, transition: 'start' }, ULS)).status, 200);
  const delRes = await post({
    action: 'transition',
    id: trId,
    version: job(trId).version,
    transition: 'deliver',
    confirmation: { target: 'YTK-SIM-002', twoIdentifiersVerified: true, receiverConfirmed: true, receiver: 'PRS-SIM-011' },
  }, ULS);
  assert.equal(delRes.status, 200);

  // Yatış sayacı kendiliğinden kapandı
  const placedAt = sqlite.prepare('SELECT placed_at FROM simops_admissions WHERE id=?').get(admId).placed_at;
  assert.ok(placedAt && placedAt > 0, 'Teslim sonrası yatış sayacı otomatik kapanmalı');

  // Teslim sonrası her iki yatak review=1; eşleşen HBYS olayı (occupancy.confirmed ve departure.confirmed) review=0 yapar
  assert.equal(bed('YTK-SIM-002').review, 1);
  assert.equal(bed('YTK-SIM-001').review, 1);

  const occRes = await post({
    action: 'event',
    event: { id: 'SIM-EVT-A3-OCC1', bed: 'YTK-SIM-002', kind: 'occupancy.confirmed', sourceVersion: 2, observedAt: Date.now(), authority: 'YTKL-SIM-001', synthetic: true },
  }, OPS);
  assert.equal(occRes.status, 200);
  assert.equal(bed('YTK-SIM-002').review, 0, 'Eşleşen occupancy.confirmed hedef yataktaki incelemeyi kapatmalı');

  const depRes = await post({
    action: 'event',
    event: { id: 'SIM-EVT-A3-DEP1', bed: 'YTK-SIM-001', kind: 'departure.confirmed', sourceVersion: 2, observedAt: Date.now(), authority: 'YTKL-SIM-001', synthetic: true },
  }, OPS);
  assert.equal(depRes.status, 200);
  assert.equal(bed('YTK-SIM-001').review, 0, 'Eşleşen departure.confirmed kaynak yataktaki incelemeyi kapatmalı');
});

await test('B-6: yatak panosu, komuta merkezi (/api/ops-focus) ve kapasite/rapor (/api/workspace) aynı yatak sayısını gösterir', async () => {
  // Bir yatağı tam hazır yapalım
  sqlite.prepare("UPDATE simops_beds SET physical='departed',hbys='vacant',cleaning='ready',technical=1,staffed=1,review=0,observed_at=? WHERE tenant='SIM-KURUM-A' AND id='YTK-SIM-003'").run(Date.now());

  const coord = await (await getCoord(OPS)).json();
  const focusRes = await opsFocusApi.GET(new Request(ORIGIN + '/api/operations-focus', { headers: { 'oai-authenticated-user-email': OPS } }));
  assert.equal(focusRes.status, 200);
  const focus = await focusRes.json();

  const wsRes = await workspaceApi.GET(new Request(ORIGIN + '/api/workspace', { headers: { 'oai-authenticated-user-email': OPS } }));
  assert.equal(wsRes.status, 200);
  const ws = await wsRes.json();

  const coordTotal = coord.beds.length;
  const coordReady = coord.beds.filter((b) => b.ready).length;
  const coordOccupied = coord.beds.filter((b) => b.hbys === 'occupied' && !b.review && !b.stale && b.technical && b.staffed).length;

  assert.equal(focus.beds.total, coordTotal, 'Komuta toplam yatak sayısı panoyla eşleşmeli');
  assert.equal(focus.beds.available, coordReady, 'Komuta hazır yatak sayısı panoyla eşleşmeli');
  assert.equal(focus.beds.occupied, coordOccupied, 'Komuta dolu yatak sayısı panoyla eşleşmeli');
  assert.equal(ws.capacitySummary.total, coordTotal, 'Kapasite/rapor toplam yatak sayısı panoyla eşleşmeli');
  assert.equal(ws.capacitySummary.available, coordReady, 'Kapasite/rapor hazır yatak sayısı panoyla eşleşmeli');
  assert.equal(ws.capacitySummary.occupied, focus.beds.occupied, 'Kapasite/rapor dolu yatak sayısı komutayla eşleşmeli');
  assert.ok(ws.capacity.reduce((s, r) => s + r.total, 0) === coordTotal, 'Birim kapasite satırları toplamı panoyla eşleşmeli');
});
