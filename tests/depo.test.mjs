// Depo: istek → onay → çıkış → teslim; min/maks ve miat uyarısı. Stok eksiye düşmez, aynı işlem iki kez uygulanmaz.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createD1, loadRoute, setRuntime, browserJson, ORIGIN } from './helpers/route-harness.mjs';

const { d1, sqlite } = await createD1();
const at = (n) => `${n}@klinorbis.test`, now = Date.now();
setRuntime(d1, { ownerEmail: at('ops'), demoEnabled: '0', demoDatabase: '0' });
for (const [n, role, unit] of [['depolider', 'unit_manager', 'SAT'], ['depocu', 'call_agent', 'SAT'], ['depocu2', 'call_agent', 'SAT'], ['servis', 'unit_manager', 'DHL'], ['servis2', 'call_agent', 'DHL'], ['cerrahi', 'call_agent', 'GCR'], ['eczaci', 'unit_manager', 'ECZ'], ['kvkk', 'privacy_officer', 'KVT']]) {
  sqlite.prepare('INSERT INTO staff_accounts(email,display_label,system_role,active,created_at) VALUES(?,?,?,1,?)').run(at(n), n, role, now);
  sqlite.prepare("INSERT INTO unit_memberships(email,unit_code,unit_role,active) VALUES(?,?,'Birim',1)").run(at(n), unit);
}
const route = await loadRoute('app/api/stock/route.ts'), intake = await loadRoute('app/api/intake/route.ts'), reminders = await loadRoute('lib/ops-reminders.ts'), dbm = await loadRoute('db/index.ts');
const post = async (who, body) => { const r = await route.POST(browserJson('/api/stock', body, at(who))); return { s: r.status, d: await r.json() }; };
const get = async (who) => (await route.GET(new Request(`${ORIGIN}/api/stock`, { headers: { 'oai-authenticated-user-email': at(who) } }))).json();
const total = () => sqlite.prepare("SELECT COALESCE(SUM(qty),0) n FROM stock_lots WHERE item_code='ELD-001'").get().n;
const ledger = () => sqlite.prepare("SELECT COALESCE(SUM(qty),0) n FROM stock_movements WHERE item_code='ELD-001'").get().n;
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const key = () => crypto.randomUUID();
const ask = (who, qty) => post(who, { action: 'request', itemCode: 'ELD-001', qty });

await test('malzeme kartı ve giriş: yetki, miat, çift giriş ve sürüm koruması', async () => {
  const card = { action: 'item', code: 'ELD-001', name: 'Muayene eldiveni', unitLabel: 'kutu', storeUnit: 'SAT', minQty: 5, maxQty: 40 };
  assert.equal((await post('depocu', card)).s, 403);
  assert.equal((await post('eczaci', card)).s, 403);
  assert.equal((await post('kvkk', card)).s, 403);
  assert.equal((await post('depolider', { ...card, minQty: 50 })).s, 422);
  assert.equal((await post('depolider', card)).s, 200);
  assert.equal((await post('depolider', card)).s, 409, 'aynı kod ikinci kez açılmaz');
  assert.equal((await post('servis', { action: 'receive', itemCode: 'ELD-001', lot: 'A1', qty: 5, key: key() })).s, 403);
  assert.equal((await post('depocu', { action: 'receive', itemCode: 'ELD-001', lot: 'A0', qty: 5, expiresOn: day(-3), key: key() })).s, 422);
  const k = key(), body = { action: 'receive', itemCode: 'ELD-001', lot: 'UZAK', qty: 6, expiresOn: day(200), key: k };
  const same = await Promise.all([post('depocu', body), post('depocu', body)]);
  assert.ok(same.every((x) => x.s === 200));
  assert.equal(total(), 6, 'aynı düğmeye iki basış tek giriş');
  assert.equal((await post('depocu', { action: 'receive', itemCode: 'ELD-001', lot: 'YAKIN', qty: 4, expiresOn: day(20), key: key() })).s, 200);
  assert.equal((await post('depocu', { ...body, key: key(), expiresOn: day(100) })).s, 409, 'aynı parti farklı miat');
});

await test('istek → onay → çıkış → teslim; görev ayrılığı, birim sınırı ve miadı yakın parti önce', async () => {
  const two = await Promise.all([ask('servis', 5), ask('servis2', 5)]);
  assert.deepEqual(two.map((x) => x.s).sort(), [200, 409]);
  const r = two.find((x) => x.s === 200).d.result.reference;
  assert.equal((await intake.POST(browserJson('/api/intake', { action: 'accept', reference: r }, at('depolider')))).status, 409, 'genel ekrandan ilerletilemez');
  assert.equal((await post('depocu', { action: 'issue', reference: r })).s, 409, 'onaysız çıkış yok');
  assert.equal((await post('depocu', { action: 'approve', reference: r })).s, 403);
  assert.equal((await post('servis', { action: 'approve', reference: r })).s, 403);
  assert.equal((await post('depolider', { action: 'approve', reference: r })).s, 200);
  const out = await Promise.all([post('depocu', { action: 'issue', reference: r }), post('depocu2', { action: 'issue', reference: r })]);
  assert.deepEqual(out.map((x) => x.s).sort(), [200, 409]);
  assert.deepEqual(out.find((x) => x.s === 200).d.result.lots, [{ lot: 'YAKIN', qty: 4 }, { lot: 'UZAK', qty: 1 }]);
  assert.equal(total(), 5);
  assert.ok(sqlite.prepare("SELECT 1 FROM staff_notifications WHERE email=? AND title='Stok en az düzeyin altında'").get(at('depolider')));
  assert.equal((await post('cerrahi', { action: 'confirm', reference: r })).s, 403);
  assert.equal((await post('servis', { action: 'return', reference: r, reason: 'Kutular eksik geldi' })).s, 200);
  assert.equal(total(), 10, 'iade partilere geri işlenir');
  assert.equal((await post('depocu', { action: 'issue', reference: r })).s, 200);
  const done = await Promise.all([post('servis', { action: 'confirm', reference: r }), post('servis2', { action: 'confirm', reference: r })]);
  assert.deepEqual(done.map((x) => x.s).sort(), [200, 409]);
  assert.equal(total(), 5);
  assert.equal(ledger(), total(), 'hareket defteri stokla eşit');
  assert.ok(!JSON.stringify(await get('cerrahi')).includes(r), 'başka birimin isteği görünmez');
});

await test('eşzamanlı iki çıkış stoğu eksiye düşürmez; yetersiz stok ve ret gerekçesi', async () => {
  const a = (await ask('servis', 4)).d.result.reference, b = (await ask('cerrahi', 4)).d.result.reference;
  for (const r of [a, b]) assert.equal((await post('depolider', { action: 'approve', reference: r })).s, 200);
  const both = await Promise.all([post('depocu', { action: 'issue', reference: a }), post('depocu2', { action: 'issue', reference: b })]);
  assert.deepEqual(both.map((x) => x.s).sort(), [200, 409]);
  assert.equal(both.find((x) => x.s === 409).d.code, 'INSUFFICIENT_STOCK');
  assert.equal(total(), 1);
  assert.equal(ledger(), 1);
  const lost = both[0].s === 409 ? 'servis' : 'cerrahi';
  assert.equal((await ask(lost, 1)).s, 409, 'aynı malzeme için ikinci açık istek yok');
});

await test('miat uyarısı yalnız kurum ayarı veya geçmiş miat için, parti başına bir kez üretilir', async () => {
  const db = dbm.getDb();
  sqlite.prepare("INSERT INTO stock_lots(item_code,lot,expires_on,qty) VALUES('ELD-001','GECMIS',?,3)").run(day(-5));
  sqlite.prepare("INSERT INTO stock_lots(item_code,lot,expires_on,qty) VALUES('ELD-001','OTUZ',?,3)").run(day(25));
  const count = (t) => sqlite.prepare('SELECT count(*) n FROM staff_notifications WHERE title=? AND email=?').get(t, at('depolider')).n;
  await reminders.runOpsReminders(db); await reminders.runOpsReminders(db);
  assert.equal(count('Miadı geçen malzeme'), 1);
  assert.equal(count('Miadı yaklaşan malzeme'), 0, 'kurum gün girmeden yaklaşan uyarısı yok');
  sqlite.prepare("INSERT INTO flow_settings(step_kind,target_minutes,updated_by,updated_at) VALUES('stok-miat',30,'x',?)").run(now);
  await reminders.runOpsReminders(db); await reminders.runOpsReminders(db);
  assert.equal(count('Miadı yaklaşan malzeme'), 1);
  const item = (await get('depolider')).items[0];
  assert.deepEqual([item.belowMin, item.expired, item.expiring], [true, 3, 3]);
  assert.equal((await get('servis')).items[0].lots.length, 0, 'parti ayrıntısı yalnız depoda');
});
