// Bağımsız kabulde bulunan hataların davranış testleri: transfer sonrası çift temizlik, inceleme, teslim kuralı, kurum sınırı, denetim bütünlüğü, menü.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createD1, loadRoute, setRuntime, browserJson, ORIGIN } from './helpers/route-harness.mjs';

const { d1, sqlite } = await createD1();
const at = (n) => `${n}@klinorbis.test`, now = Date.now(), H = 3600_000;
setRuntime(d1, { ownerEmail: at('ops'), demoEnabled: '0', demoDatabase: '0' });
for (const [n, role, unit] of [['yatakci', 'unit_manager', 'YTK'], ['dahiliye', 'unit_manager', 'DHL'], ['cerrahi', 'unit_manager', 'GCR'], ['temizlik', 'call_agent', 'CTM'], ['temizlider', 'unit_manager', 'CTM'], ['tasiyici', 'call_agent', 'ULS'], ['danisma', 'call_agent', 'DNS'], ['kurumb', 'call_agent', 'CTM'], ['kurumblider', 'unit_manager', 'CTM']]) {
  sqlite.prepare('INSERT INTO staff_accounts(email,display_label,system_role,active,created_at) VALUES(?,?,?,1,?)').run(at(n), n, role, now);
  sqlite.prepare("INSERT INTO unit_memberships(email,unit_code,unit_role,active) VALUES(?,?,'Birim',1)").run(at(n), unit);
}
for (const n of ['kurumb', 'kurumblider']) sqlite.prepare("INSERT INTO simops_members(tenant,email) VALUES('SIM-KURUM-B',?)").run(at(n));
const bedSql = "INSERT INTO simops_beds(tenant,id,campus,building,floor,unit,room,hbys,physical,cleaning,technical,staffed,review,observed_at,source_version) VALUES('SIM-KURUM-A',?,'A','1','1',?,?,?,?,?,1,1,0,?,1)";
sqlite.prepare(bedSql).run('GCR-SIM-201', 'GCR', '201', 'occupied', 'occupied', 'dirty', now - 5000);
sqlite.prepare(bedSql).run('DHL-SIM-101', 'DHL', '101', 'vacant', 'departed', 'ready', now - 5000);
sqlite.prepare(bedSql).run('DHL-SIM-102', 'DHL', '102', 'occupied', 'occupied', 'dirty', now - 5000);
const coord = await loadRoute('app/api/hospital-coordination/route.ts'), work = await loadRoute('app/api/my-work/route.ts'), staff = await loadRoute('app/api/staff/route.ts'), report = await loadRoute('app/api/operations-report/route.ts'), menu = await loadRoute('lib/b-menu.ts'), notifications = await loadRoute('app/api/notifications/route.ts');
const call = (api, path) => async (who, body, tenant = 'SIM-KURUM-A') => {
  const r = body ? browserJson(path, body, at(who)) : new Request(ORIGIN + path, { headers: { 'oai-authenticated-user-email': at(who) } });
  r.headers.set('x-klinorbis-sim-tenant', tenant);
  const x = await (body ? api.POST(r) : api.GET(r)); return { s: x.status, d: await x.json() };
};
const c = call(coord, '/api/hospital-coordination'), w = call(work, '/api/my-work'), st = call(staff, '/api/staff');
const row = (sql, ...a) => sqlite.prepare(sql).get(...a);
const event = (bed, kind) => c('ops', { action: 'event', event: { synthetic: true, id: `SIM-EVT-${crypto.randomUUID().slice(0, 12).toUpperCase()}`, bed, kind, authority: 'YTKL-SIM-001', sourceVersion: row('SELECT source_version v FROM simops_beds WHERE id=?', bed).v + 1, observedAt: Date.now() } });
const move = (who, id, transition, confirmation) => c(who, { action: 'transition', id, version: row('SELECT version v FROM simops_jobs WHERE id=?', id)?.v ?? 1, transition, confirmation });
const titles = (who) => sqlite.prepare('SELECT title FROM staff_notifications WHERE email=?').all(at(who)).map((x) => x.title);
const delivered = (target) => ({ target, twoIdentifiersVerified: true, receiverConfirmed: true, receiver: 'PRS-SIM-004' });

await test('transfer sonrası HBYS onayı ikinci temizlik işi açmaz, biten temizliği geri almaz; ret isteyene bildirilir', async () => {
  for (const [lead, who, unit] of [['temizlider', 'temizlik', 'CTM'], ['temizlider', 'temizlider', 'CTM'], ['ops', 'tasiyici', 'ULS']]) assert.equal((await c(lead, { action: 'duty', email: at(who), unit, startsAt: now - 1000, endsAt: now + 8 * H, available: true })).s, 200);
  const view = (await c('cerrahi')).d;
  assert.deepEqual(view.transferTargets.map((t) => t.id), ['DHL-SIM-101'], 'kaynak birim başka birimin hazır yatağını hedef seçebilir');
  assert.deepEqual(view.beds.map((b) => b.id), ['GCR-SIM-201'], 'diğer yatakların durumu görünmez');
  const t = (await c('cerrahi', { action: 'transport', patient: 'HST-SIM-001', bed: 'GCR-SIM-201', target: 'DHL-SIM-101', authority: 'YTKL-SIM-001', decidedAt: Date.now() - 1000, mode: 'sedye' })).d.id;
  const job = async (who) => (await c(who)).d.jobs.find((j) => j.id === t);
  assert.equal((await job('cerrahi')).canDecide, false);
  assert.equal((await job('dahiliye')).canDecide, true);
  assert.equal((await c('dahiliye', { action: 'transfer-decide', id: t, version: (await job('dahiliye')).version, decision: 'reject', reason: 'Oda hazırlanıyor' })).s, 200);
  assert.ok(titles('cerrahi').includes('Transfer reddedildi'));
  assert.equal((await c('cerrahi', { action: 'transport-cancel', id: t, version: 2, reason: 'x' })).s, 403);
  assert.equal((await c('ops', { action: 'transport-cancel', id: t, version: (await job('ops')).version, reason: 'Yeni istek açılacak' })).s, 200);
  const t2 = (await c('ops', { action: 'transport', patient: 'HST-SIM-001', bed: 'GCR-SIM-201', target: 'DHL-SIM-101', authority: 'YTKL-SIM-001', decidedAt: Date.now() - 1000, mode: 'sedye' })).d.id;
  for (const s of ['accept', 'start']) assert.equal((await move('tasiyici', t2, s)).s, 200);
  assert.equal((await move('tasiyici', t2, 'deliver', delivered('DHL-SIM-101'))).s, 200);
  const clean = row("SELECT id FROM simops_jobs WHERE kind='cleaning' AND bed='GCR-SIM-201'").id;
  for (const s of ['accept', 'start', 'complete']) assert.equal((await move('temizlik', clean, s)).s, 200);
  assert.equal((await move('temizlider', clean, 'inspect')).s, 200);
  assert.equal((await event('GCR-SIM-201', 'departure.confirmed')).s, 200);
  assert.equal(row("SELECT count(*) n FROM simops_jobs WHERE kind='cleaning' AND bed='GCR-SIM-201'").n, 1);
  assert.deepEqual({ ...row("SELECT cleaning,review,hbys FROM simops_beds WHERE id='GCR-SIM-201'") }, { cleaning: 'ready', review: 0, hbys: 'vacant' });
});

await test('kaynak düzeltmesinin açtığı incelemeyi eşleşen olay değil, insan mutabakatı kapatır', async () => {
  assert.equal((await event('DHL-SIM-102', 'correction')).s, 200);
  assert.equal((await event('DHL-SIM-102', 'occupancy.confirmed')).s, 200);
  assert.equal(row("SELECT review r FROM simops_beds WHERE id='DHL-SIM-102'").r, 1);
  assert.equal(row("SELECT status s FROM simops_jobs WHERE kind='review' AND bed='DHL-SIM-102'").s, 'queued');
});

await test('taşıma talebi İşlerim ekranından teslim onayı atlanarak kapatılamaz; teslimde isteyene bildirim gider', async () => {
  const r = await w('danisma', { action: 'request', type: 'hasta-tasima', location: 'Kapı 1', targetLocation: 'Poliklinik 2', note: 'Sandalye gerekli' });
  const id = `TSK-${r.d.result.reference}`;
  assert.equal((await c('kurumb', undefined, 'SIM-KURUM-B')).d.jobs.length, 0);
  for (const s of ['accept', 'start']) assert.equal((await move('tasiyici', id, s)).s, 200);
  const bypass = await w('tasiyici', { action: 'complete', reference: id });
  assert.deepEqual([bypass.s, bypass.d.code], [409, 'DELIVERY_REQUIRED']);
  const card = (await w('tasiyici')).d.mine.find((t) => t.reference === id);
  assert.deepEqual([card.action, card.link, card.note], ['open', '/tasima', 'Sandalye gerekli']);
  assert.equal((await move('tasiyici', id, 'deliver', { ...delivered('Poliklinik 2'), receiver: '' })).s, 422);
  assert.equal((await move('tasiyici', id, 'deliver', delivered('Poliklinik 2'))).s, 200);
  assert.ok(titles('danisma').some((t) => t.startsWith('Talebiniz tamamlandı')));
  assert.ok(row("SELECT 1 FROM audit_logs WHERE action='request.done' AND detail LIKE '%PRS-SIM-004%'"));
});

await test('kurum sınırı: A kurumunun sorumlusu B personelini vardiyaya alarak ya da iş atayarak kurumlar arası erişim açamaz', async () => {
  const body = { action: 'duty', email: at('kurumb'), unit: 'CTM', startsAt: now, endsAt: now + H, available: true };
  assert.equal((await c('temizlider', body)).d.code, 'TENANT_DENIED');
  assert.equal(row("SELECT count(*) n FROM simops_members WHERE email=? AND tenant='SIM-KURUM-A'", at('kurumb')).n, 0);
  sqlite.prepare("INSERT INTO staff_shifts(reference,staff_label,facility_code,unit_code,role,shift_code,status,staff_email,training,started_at,ends_at,updated_at) VALUES('SHF-A','x','SIM-KURUM-A','CTM','call_agent','G1','active',?,0,?,?,?)").run(at('temizlik'), now - 1000, now + H, now);
  assert.equal((await c('kurumblider', undefined, 'SIM-KURUM-B')).d.duty.length, 0, 'A kurumunun vardiyası B görünümünde yok');
  sqlite.prepare(bedSql).run('DHL-SIM-103', 'DHL', '103', 'occupied', 'occupied', 'dirty', now - 5000);
  await event('DHL-SIM-103', 'departure.confirmed');
  const j = row("SELECT id,version FROM simops_jobs WHERE bed='DHL-SIM-103'");
  assert.equal((await c('temizlider', { action: 'assign', id: j.id, version: j.version, to: at('kurumb') })).s, 403);
});

await test('çok yataklı birimde pano açılır; aynı hasta için eşzamanlı iki yatış kaydı tek sayaç açar', async () => {
  for (let i = 300; i < 430; i++) sqlite.prepare(bedSql).run(`YTK-SIM-${i}`, 'YTK', String(i), 'occupied', 'occupied', 'dirty', now);
  const v = await c('yatakci');
  assert.equal(v.s, 200);
  assert.ok(v.d.beds.length > 130);
  const a = { action: 'admission', patient: 'HST-SIM-077', targetUnit: 'DHL', arrivedAt: now - H, decidedAt: now - 1000 };
  assert.deepEqual((await Promise.all([c('dahiliye', a), c('dahiliye', a), c('dahiliye', a)])).map((x) => x.s).sort(), [200, 409, 409]);
});

await test('personel kaydı ile denetim kaydı birlikte yazılır; denetim yazılamazsa yetki değişmez', async () => {
  sqlite.exec("CREATE TRIGGER bozuk BEFORE INSERT ON audit_logs WHEN NEW.action LIKE 'staff.%' BEGIN SELECT RAISE(ABORT,'denetim bozuk'); END");
  assert.equal((await st('ops', { action: 'save', email: at('yeni'), displayLabel: 'Yeni kişi', systemRole: 'call_agent', memberships: [{ unitCode: 'CTM', unitRole: 'Temizlik personeli' }] })).s, 500);
  assert.equal((await st('ops', { action: 'deactivate', email: at('danisma') })).s, 500);
  sqlite.exec('DROP TRIGGER bozuk');
  assert.equal(row('SELECT count(*) n FROM staff_accounts WHERE email=?', at('yeni')).n, 0);
  assert.equal(row('SELECT active a FROM staff_accounts WHERE email=?', at('danisma')).a, 1);
  const two = await Promise.all([st('ops', { action: 'deactivate', email: at('danisma') }), st('ops', { action: 'deactivate', email: at('danisma') })]);
  assert.deepEqual(two.map((x) => x.s).sort(), [200, 404]);
  assert.equal(row("SELECT count(*) n FROM audit_logs WHERE action='staff.deactivate'").n, 1);
});

await test('ortak menü: açılış ekranı role göredir, işi olmayan ekran sunulmaz, ana sayfa tanıtım sitesine gitmez', async () => {
  const home = (role, unitCodes, unitRoles = []) => menu.appHome({ role, unitCodes, unitRoles }), hrefs = (role, unitCodes, unitRoles = []) => menu.appMenu({ role, unitCodes, unitRoles }).map((m) => m.href);
  assert.deepEqual([home('operations_manager', []), home('unit_manager', ['DHL']), home('clinician', ['DHL']), home('call_agent', ['CTM'], ['Temizlik personeli']), home('call_agent', ['ULS'], ['Taşıma personeli']), home('call_agent', ['KBL']), home('privacy_officer', []), home('security_officer', [])],
    ['/hastalar', '/hastalar', '/poliklinik', '/temizlik', '/tasima', '/hastalar', '/privacy', '/security']);
  for (const unit of ['TKH', 'MTF', 'BMD', 'KLT']) for (const role of ['call_agent', 'unit_manager']) assert.ok(!hrefs(role, [unit]).some((h) => ['/yatak', '/capacity', '/temizlik', '/tasima', '/hasta-akisi'].includes(h)), `${role} ${unit}`);
  for (const role of ['operations_manager', 'unit_manager', 'clinician', 'call_agent', 'privacy_officer', 'security_officer']) { const list = hrefs(role, ['DHL']); assert.ok(!list.includes('/')); assert.equal(new Set(list).size, list.length); assert.ok(role === 'operations_manager' || !list.includes('/staff')); }
  const me = (await call(notifications, '/api/notifications')('temizlik')).d.actor;
  assert.deepEqual([me.unitRoles, me.email], [['Birim'], undefined]);
  assert.equal(menu.jobTitleOf({ role: 'call_agent', unitCodes: ['ACS'], unitRoles: ['Acil sekreteri'] }), 'Acil sekreteri');
});

await test('operasyon raporu: personel göremez, birim sorumlusu yalnız kendi birimini görür, kayıt yoksa değer üretilmez', async () => {
  const r = call(report, '/api/operations-report');
  assert.equal((await r('temizlik')).s, 403);
  const all = (await r('ops')).d.rows, own = (await r('cerrahi')).d;
  const of = (rows, label) => rows.find((x) => x.label.startsWith(label));
  assert.equal(of(all, 'Yatak dönüşü').value, 0);
  assert.equal(of(all, 'Çıkış kararından').value, null);
  assert.equal(own.scope, 'Genel Cerrahi');
  assert.ok(!own.rows.some((x) => x.group === 'Renkli kodlar'));
});
