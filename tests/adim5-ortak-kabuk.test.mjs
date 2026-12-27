import test from 'node:test';
import assert from 'node:assert/strict';
import { createD1, loadRoute, setRuntime, ORIGIN } from './helpers/route-harness.mjs';

const { d1, sqlite } = await createD1();
const OPS = 'ops-a5@klinorbis.test';
const NURSE = 'hemsire-a5@klinorbis.test';
const KVKK = 'kvkk-a5@klinorbis.test';
setRuntime(d1, { ownerEmail: OPS, demoEnabled: '0' });

const now = Date.now();
for (const [email, label, role, unit] of [
  [NURSE, 'Servis Hemşiresi', 'unit_manager', 'DHL'],
  [KVKK, 'KVKK Sorumlusu', 'privacy_officer', 'KVK'],
]) {
  sqlite.prepare('INSERT INTO staff_accounts(email,display_label,system_role,active,created_at) VALUES(?,?,?,1,?)').run(email, label, role, now);
  sqlite.prepare("INSERT INTO unit_memberships(email,unit_code,unit_role,active) VALUES(?,?,'Birim',1)").run(email, unit);
}

const notifApi = await loadRoute('app/api/notifications/route.ts');

await test('ADIM 5: /api/notifications oturum bilgisini (ad, rol, birim) e-posta sızdırmadan döner; kimliksiz 401 alır', async () => {
  assert.equal((await notifApi.GET(new Request(ORIGIN + '/api/notifications'))).status, 401);
  const res = await notifApi.GET(new Request(ORIGIN + '/api/notifications', { headers: { 'oai-authenticated-user-email': NURSE } }));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.actor.label, 'Servis Hemşiresi');
  assert.equal(data.actor.role, 'unit_manager');
  assert.deepEqual(data.actor.unitCodes, ['DHL']);
  assert.equal(data.actor.email, undefined, 'Yanıtta ham e-posta bulunmamalı');

  const kvkkRes = await notifApi.GET(new Request(ORIGIN + '/api/notifications', { headers: { 'oai-authenticated-user-email': KVKK } }));
  assert.equal(kvkkRes.status, 200);
  const kvkkData = await kvkkRes.json();
  assert.equal(kvkkData.actor.role, 'privacy_officer');
});
