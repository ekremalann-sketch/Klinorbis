// Üçüncü kabulün davranış testleri: randevu–hasta eşleşmesi, yataksız yatış kabulü, kurum süre ayarı, rapor tanımı, kayıt no maskesi.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createD1, loadRoute, setRuntime, browserJson, ORIGIN } from './helpers/route-harness.mjs';

const { d1, sqlite } = await createD1(), at = (n) => `${n}@klinorbis.test`, now = Date.now(), H = 3600_000;
setRuntime(d1, { ownerEmail: at('ops'), demoEnabled: '0', demoDatabase: '0' });
for (const [n, role, unit] of [['kabul', 'call_agent', 'KBL'], ['hekim', 'clinician', 'DHL'], ['servis', 'unit_manager', 'GCR'], ['temizlik', 'call_agent', 'CTM'], ['yonetici', 'operations_manager', null]]) {
  sqlite.prepare('INSERT INTO staff_accounts(email,display_label,system_role,active,created_at) VALUES(?,?,?,1,?)').run(at(n), n, role, now);
  if (unit) sqlite.prepare("INSERT INTO unit_memberships(email,unit_code,unit_role,active) VALUES(?,?,'Birim',1)").run(at(n), unit);
}
const visits = await loadRoute('app/api/visits/route.ts'), coord = await loadRoute('app/api/hospital-coordination/route.ts'), exporter = await loadRoute('app/api/reports/export/route.ts'), privacy = await loadRoute('lib/privacy.ts'), settings = await loadRoute('lib/coord-settings.ts'), dbm = await loadRoute('db/index.ts');
const call = async (api, path, who, body) => { const r = body ? await api.POST(browserJson(path, body, at(who))) : await api.GET(new Request(ORIGIN + path, { headers: { 'oai-authenticated-user-email': at(who) } })); const t = await r.text(); let d = t; try { d = JSON.parse(t); } catch { /* csv */ } return { s: r.status, d }; };
const post = (who, body) => call(visits, '/api/visits', who, body), row = (sql, ...a) => sqlite.prepare(sql).get(...a);
const appt = (reference, patient, unit = 'DHL') => {
  const data = { reference, patient_alias: patient, unit_code: unit, status: 'confirmed', starts_at: now + H };
  for (const c of sqlite.prepare('PRAGMA table_info(appointments)').all()) if (!(c.name in data) && c.notnull && c.dflt_value === null && !(c.pk && /INT/i.test(c.type))) data[c.name] = /INT/i.test(c.type) ? now : 'x';
  sqlite.prepare(`INSERT INTO appointments(${Object.keys(data).join(',')}) VALUES(${Object.keys(data).map(() => '?').join(',')})`).run(...Object.values(data));
};
const open = (code, ref) => post('kabul', { action: 'open', patientCode: code, entry: 'randevu', appointmentRef: ref, provision: 'alindi' });

await test('randevu yalnız kendi hastasıyla ve tek ziyarette kullanılır; iptal edilen ziyaretin randevusu yeniden kullanılabilir', async () => {
  appt('RND-1', 'HST-SIM-101'); appt('RND-2', 'HST-SIM-102');
  const wrong = await open('HST-SIM-102', 'RND-1'); assert.deepEqual([wrong.s, wrong.d.code], [409, 'APPOINTMENT_PATIENT_MISMATCH']);
  assert.ok(!JSON.stringify(wrong.d).includes('HST-SIM-101'), 'randevunun gerçek hasta kodu yazılmaz');
  const three = await Promise.all([1, 2, 3].map(() => open('HST-SIM-101', 'RND-1')));
  assert.deepEqual(three.map((x) => x.s).sort(), [201, 409, 409], JSON.stringify(three.map((x) => x.d)));
  sqlite.exec("UPDATE patient_visits SET status='kapali' WHERE appointment_ref='RND-1'");
  assert.equal((await open('HST-SIM-101', 'RND-1')).d.code, 'APPOINTMENT_USED');
  sqlite.exec("UPDATE patient_visits SET status='iptal' WHERE appointment_ref='RND-1'");
  assert.equal((await open('HST-SIM-101', 'RND-1')).s, 201);
});

await test('hazır yatak yokken yatış kabulü uyarı, bilinçli onay ve gerekçe ister; gerekçe kayda geçer', async () => {
  const v = (await post('kabul', { action: 'open', patientCode: 'HST-SIM-110', entry: 'basvuru', branch: 'DHL', provision: 'alindi' })).d.result.reference;
  const step = (kind) => row('SELECT reference,status FROM process_chains WHERE visit_reference=? AND step_kind=? ORDER BY rowid DESC LIMIT 1', v, kind);
  assert.equal((await post('hekim', { action: 'accept', reference: step('poliklinik').reference })).s, 200);
  assert.equal((await post('hekim', { action: 'admit', reference: v, unit: 'GCR' })).s, 200);
  const y = step('yatis').reference, accept = (extra) => post('servis', { action: 'accept', reference: y, ...extra });
  assert.equal((await accept()).d.code, 'NO_READY_BED');
  assert.equal((await accept({ reason: 'Yatak boşalıyor' })).d.code, 'NO_READY_BED');
  assert.ok((await accept({ noBedConfirmed: true })).s >= 400); assert.ok((await accept({ noBedConfirmed: true, reason: 'x' })).s >= 400);
  assert.equal(step('yatis').status, 'acik', 'reddedilen denemeler adımı değiştirmez');
  assert.equal((await accept({ noBedConfirmed: true, reason: 'Yatak bir saat içinde boşalıyor' })).s, 200);
  assert.ok(row("SELECT 1 FROM process_chain_hops WHERE chain_reference=? AND reason LIKE 'Hazır yatak yokken kabul edildi: Yatak bir saat%'", y));
});

await test('temizlik ve taşıma hedef süreleri kurum ayarından okunur; ayar yoksa ürün varsayılanı geçerlidir', async () => {
  const rules = () => settings.coordRules(dbm.getDb()), before = await rules(), other = before.cleaning.acceptMin;
  const set = (who, minutes) => post(who, { action: 'setting', stepKind: 'is-cleaning-acceptMin', unitCode: null, targetMinutes: minutes });
  assert.equal((await set('servis', 7)).s, 403); assert.equal((await set('yonetici', '7')).s, 200);
  assert.equal((await rules()).cleaning.acceptMin, 7); assert.equal((await rules()).transport.acceptMin, before.transport.acceptMin);
  assert.equal((await settings.coordRules(dbm.getDb(), 'SIM-KURUM-B')).cleaning.acceptMin, other, 'ana kurumun ayarı diğer kuruma geçmez');
  await call(coord, '/api/hospital-coordination', 'yonetici', { action: 'init' });
  assert.equal((await call(coord, '/api/hospital-coordination', 'yonetici')).d.rules.cleaning.acceptMin, 7);
  assert.equal((await set('yonetici', null)).s, 200); assert.equal((await rules()).cleaning.acceptMin, other);
});

await test('rapor tanım tablosu boşken bütün raporlar iner; tanımsız rapor 404 verir', async () => {
  assert.equal(row('SELECT count(*) n FROM report_assignments').n, 0);
  for (const r of ['NETWORK_SUMMARY', 'CAPACITY', 'TRANSFER', 'DISCHARGE', 'SHIFT', 'AUTOMATION']) assert.equal((await call(exporter, `/api/reports/export?report=${r}`, 'yonetici')).s, 200, r);
  assert.equal((await call(exporter, '/api/reports/export?report=YOK', 'yonetici')).s, 404);
});

await test('kayıt numarası telefon sanılmaz; gerçek telefon ve kimlik kalıbı yine maskelenir', () => {
  for (const ref of ['ZYR-20261227-05A2CD', 'ZNC-20261227-123456', 'KLT-20261227-0532AB']) assert.equal(privacy.redactPII(`${ref} açıldı`).maskedText, `${ref} açıldı`);
  assert.match(privacy.redactPII('ZYR-20261227-05A2CD için 0532 123 45 67').maskedText, /^ZYR-20261227-05A2CD için .*MASKED/);
  assert.match(privacy.redactPII('hasta 12345678901').maskedText, /MASKED/);
  assert.match(privacy.redactPII('ABC-05321234567').maskedText, /MASKED/);
});

await test('geri gönderilen iş, görevli yeniden tamamlamadan ara onay almaz', async () => {
  const intake = await loadRoute('app/api/intake/route.ts'), z = (who, body) => call(intake, '/api/intake', who, body);
  for (const [n, role] of [['usta', 'call_agent'], ['sef', 'unit_manager'], ['sef2', 'unit_manager']]) {
    sqlite.prepare('INSERT INTO staff_accounts(email,display_label,system_role,active,created_at) VALUES(?,?,?,1,?)').run(at(n), n, role, now);
    sqlite.prepare("INSERT INTO unit_memberships(email,unit_code,unit_role,active) VALUES(?,'TKH','Birim',1)").run(at(n));
  }
  const made = await z('kabul', { action: 'create', sourceChannel: 'Telefon', title: 'Asansör kapısı kapanmıyor', location: 'B Blok 3. kat', targetUnitCode: 'TKH' });
  const reference = made.d.chain.reference;
  for (const action of ['accept', 'complete']) assert.equal((await z('usta', { action, reference })).s, 200, action);
  assert.equal((await z('sef', { action: 'rework', reference, reason: 'Kapı hâlâ takılıyor' })).s, 200);
  const late = await z('sef2', { action: 'approve', reference }); assert.deepEqual([late.s, late.d.code], [409, 'SENT_BACK']);
  assert.equal((await z('usta', { action: 'complete', reference })).s, 200);
  assert.equal((await z('sef2', { action: 'approve', reference })).s, 200);
});
