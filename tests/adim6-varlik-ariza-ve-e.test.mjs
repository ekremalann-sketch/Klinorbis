import test from 'node:test';
import assert from 'node:assert/strict';
import { createD1, loadRoute, setRuntime, browserJson } from './helpers/route-harness.mjs';

const { d1, sqlite } = await createD1();
const OPS = 'ops-a6@klinorbis.test';
const NURSE = 'hemsire-a6@klinorbis.test';
setRuntime(d1, { ownerEmail: OPS, demoEnabled: '0' });

const now = Date.now();
sqlite.prepare('INSERT INTO staff_accounts(email,display_label,system_role,active,created_at) VALUES(?,?,?,1,?)').run(NURSE, 'Hemşire', 'unit_manager', now);
sqlite.prepare("INSERT INTO unit_memberships(email,unit_code,unit_role,active) VALUES(?,?,'Birim',1)").run(NURSE, 'DHL');

const assetsApi = await loadRoute('app/api/assets/route.ts');
const myWorkApi = await loadRoute('app/api/my-work/route.ts');

await test('ADIM 6 (D): cihaz arıza bildirilince varlık durumu arizali olur; arıza giderildi onayıyla aktif olur', async () => {
  const createRes = await assetsApi.POST(browserJson('/api/assets', {
    action: 'create',
    name: 'Hasta Başı Monitör',
    kind: 'biyomedikal',
    unitCode: 'DHL',
    location: 'Oda 201',
    ownerType: 'hastane',
  }, OPS));
  assert.equal(createRes.status, 200);
  const code = (await createRes.json()).result.code;
  assert.equal(sqlite.prepare('SELECT status FROM assets WHERE code=?').get(code).status, 'aktif');

  // Hemşire cihaz arızası bildirir -> varlık arizali olur
  const faultRes = await myWorkApi.POST(browserJson('/api/my-work', {
    action: 'fault.report',
    category: 'cihaz',
    deviceCode: code,
    location: 'Oda 201',
    note: 'Ekran açılmıyor',
  }, NURSE));
  assert.equal(faultRes.status, 200);
  const faultRef = (await faultRes.json()).result.reference;
  assert.equal(sqlite.prepare('SELECT status FROM assets WHERE code=?').get(code).status, 'arizali', 'Arıza bildirilince cihaz durumu arizali olmalı');

  // Teknik ekip işi tamamlar -> fault_reports awaiting_confirmation olur, hemşire onaylar -> cihaz tekrar aktif olur
  sqlite.prepare("UPDATE fault_reports SET status='awaiting_confirmation' WHERE reference=?").run(faultRef);
  const confirmRes = await myWorkApi.POST(browserJson('/api/my-work', {
    action: 'fault.confirm',
    reference: faultRef,
    resolved: true,
  }, NURSE));
  assert.equal(confirmRes.status, 200);
  assert.equal(sqlite.prepare('SELECT status FROM assets WHERE code=?').get(code).status, 'aktif', 'Arıza giderildi onayında cihaz tekrar aktif olmalı');
});
