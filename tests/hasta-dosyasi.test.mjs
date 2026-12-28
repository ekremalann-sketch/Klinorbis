// Hasta dosyası: istem → numune → sonuç → uzman onayı → hekim; görüntüleme, konsültasyon, işlem, hekim kaydı, vezne, istatistik.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createD1, loadRoute, setRuntime, browserJson, ORIGIN } from './helpers/route-harness.mjs';

const { d1, sqlite } = await createD1(), now = Date.now(), at = (n) => `${n}@klinorbis.test`;
setRuntime(d1, { ownerEmail: at('ops'), demoEnabled: '0', demoDatabase: '0' });
for (const [n, role, unit] of [['kabul', 'call_agent', 'KBL'], ['hekim', 'clinician', 'DHL'], ['hekim2', 'clinician', 'DHL'], ['hemsire', 'unit_manager', 'DHL'], ['kardiyolog', 'clinician', 'KRD'], ['numune', 'call_agent', 'NMK'], ['lab', 'call_agent', 'LAB'], ['lab2', 'call_agent', 'LAB'], ['uzman', 'clinician', 'LAB'], ['radtek', 'call_agent', 'RAD'], ['rad1', 'clinician', 'RAD'], ['rad2', 'clinician', 'RAD'], ['vezne', 'call_agent', 'VZN'], ['veznesor', 'unit_manager', 'VZN'], ['ortopedi', 'clinician', 'ORT'], ['kvkk', 'privacy_officer', 'KVT']]) {
  sqlite.prepare('INSERT INTO staff_accounts(email,display_label,system_role,active,created_at) VALUES(?,?,?,1,?)').run(at(n), `Etiket ${n}`, role, now);
  sqlite.prepare("INSERT INTO unit_memberships(email,unit_code,unit_role,active) VALUES(?,?,'Birim',1)").run(at(n), unit);
}
const clinical = await loadRoute('app/api/clinical/route.ts'), stats = await loadRoute('app/api/clinical/analytics/route.ts'), visits = await loadRoute('app/api/visits/route.ts');
const call = async (api, path, who, body) => { sqlite.exec('DELETE FROM rate_limit_counters'); const r = body ? await api.POST(browserJson(path, body, at(who))) : await api.GET(new Request(`${ORIGIN}${path}`, { headers: { 'oai-authenticated-user-email': at(who) } })); const t = await r.text(); return { s: r.status, t, d: (() => { try { return JSON.parse(t); } catch { return null; } })() }; };
const post = (who, body) => call(clinical, '/api/clinical', who, body), visit = (who, body) => call(visits, '/api/visits', who, body), file = (who, ref) => call(clinical, `/api/clinical?ekran=dosya&ziyaret=${ref}`, who);
const go = (who, reference, step, extra = {}) => post(who, { action: 'advance', reference, step, ...extra });
const row = (sql, ...a) => sqlite.prepare(sql).get(...a), poli = (v) => row("SELECT * FROM process_chains WHERE visit_reference=? AND step_kind='poliklinik'", v).reference;
const orderOf = (v, code) => row('SELECT * FROM visit_orders WHERE visit_reference=? AND service_code=? ORDER BY rowid DESC', v, code);
const notes = (who) => sqlite.prepare('SELECT title,path FROM staff_notifications WHERE email=?').all(at(who)).map((x) => x.title);
const service = (who, extra) => post(who, { action: 'service', code: 'HMG', kind: 'lab', name: 'Tam kan sayımı', unitCode: 'LAB', specimen: 'Kan', targetMinutes: 60, priceMinor: 18000, parameters: [{ name: 'Hemoglobin', unit: 'g/dL', low: 12, high: 16 }], ...extra });
async function admitted(code) { const r = await visit('kabul', { action: 'open', patientCode: code, entry: 'basvuru', branch: 'DHL', provision: 'alindi' }); assert.equal(r.s, 201, r.t); const v = r.d.result.reference; assert.equal((await visit('hekim', { action: 'accept', reference: poli(v) })).s, 200); return v; }
const order = (v, services, extra = {}) => post('hekim', { action: 'order', reference: v, services, priority: 'Normal', ...extra });

await test('katalog: yönetici ve birim sorumlusu düzenler; hekim ve başka birim düzenleyemez; eski sürüm üzerine yazılmaz', async () => {
  for (const x of [{}, { code: 'AKC', kind: 'goruntuleme', name: 'Akciğer grafisi', unitCode: 'RAD', priceMinor: 30000, parameters: [] }, { code: 'PNS', kind: 'islem', name: 'Pansuman', unitCode: null, priceMinor: 12000, parameters: [] }, { code: 'MUA', kind: 'muayene', name: 'Muayene', unitCode: null, priceMinor: 50000, parameters: [] }]) assert.equal((await service('ops', x)).s, 200);
  assert.equal((await service('hekim', { code: 'X01' })).s, 403);
  assert.equal((await service('veznesor', { code: 'X01' })).s, 403);
  assert.equal((await service('ops', { name: 'Başka ad' })).s, 409, 'sürümsüz güncelleme');
  const both = await Promise.all([service('ops', { version: 1, name: 'Hemogram A' }), service('ops', { version: 1, name: 'Hemogram B' })]);
  assert.deepEqual(both.map((r) => r.s).sort(), [200, 409]);
  assert.equal((await service('ops', { version: 2, name: 'Tam kan sayımı', parameters: [{ name: 'a', low: 5, high: 2 }] })).s, 422);
});

let v1;
await test('laboratuvar: istem → numune → barkodla kabul → sonuç → farklı uzman onayı → hekime bildirim', async () => {
  v1 = await admitted('HST-SIM-001');
  assert.equal((await order(v1, ['HMG', 'YOK'])).s, 422);
  assert.equal((await post('ortopedi', { action: 'order', reference: v1, services: ['HMG'], priority: 'Normal' })).s, 403, 'başka birimin hekimi');
  assert.equal((await post('hemsire', { action: 'order', reference: v1, services: ['HMG'], priority: 'Normal' })).s, 403, 'hekim olmayan');
  assert.equal((await post('hekim', { action: 'order', reference: v1, services: ['HMG'] })).s, 422, 'öncelik hekimden istenir');
  assert.equal((await order(v1, ['HMG'])).s, 200);
  assert.equal((await order(v1, ['HMG'])).s, 409, 'aynı istem iki kez açılmaz');
  const o = orderOf(v1, 'HMG').reference;
  assert.ok(notes('lab').includes('Yeni istem: Tam kan sayımı') || notes('lab').some((t) => t.startsWith('Yeni istem')));
  assert.equal((await go('ortopedi', o, 'collect')).s, 403);
  assert.equal((await go('lab', o, 'receive', { barcode: 'X' })).s, 409, 'numune alınmadan kabul yok');
  assert.equal((await go('numune', o, 'collect')).s, 200);
  const barcode = orderOf(v1, 'HMG').barcode; assert.match(barcode, /^N\d{6}[A-Z0-9]{7}$/);
  assert.equal((await go('lab', o, 'refuse', { reason: 'Pıhtılı numune' })).s, 200);
  assert.ok(notes('hekim').includes('Numune reddedildi, yeniden alınmalı'));
  assert.equal((await go('hemsire', o, 'collect')).s, 200, 'servis numuneyi yeniden alır');
  const second = orderOf(v1, 'HMG').barcode; assert.notEqual(second, barcode);
  assert.equal((await go('lab', o, 'receive', { barcode })).s, 422, 'eski barkod kabul edilmez');
  const race = await Promise.all([go('lab', o, 'receive', { barcode: second }), go('lab2', o, 'receive', { barcode: second }), go('uzman', o, 'receive', { barcode: second })]);
  assert.deepEqual(race.map((r) => r.s).sort(), [200, 409, 409]);
  assert.equal(row('SELECT COUNT(*) n FROM visit_charges WHERE order_reference=?', o).n, 1, 'tek hizmet kalemi');
  assert.equal((await go('lab', o, 'run')).s, 200);
  assert.equal((await go('lab', o, 'result', { results: [] })).s, 422);
  assert.equal((await go('uzman', o, 'result', { results: [{ name: 'Hemoglobin', value: '10,5', unit: 'g/dL', low: '12', high: '16' }] })).s, 200);
  const hidden = (await file('hekim', v1)).d.orders.find((x) => x.reference === o);
  assert.deepEqual([hidden.status, hidden.results, hidden.hidden], ['sonuc_girildi', [], false], 'onaysız sonuç hekime görünmez');
  assert.deepEqual([(await go('uzman', o, 'approve')).d.code, (await go('lab', o, 'approve')).s], ['SELF_APPROVAL', 403]);
  assert.equal((await go('uzman', o, 'return', { reason: 'Değer yeniden çalışılsın' })).s, 200);
  assert.equal((await go('lab', o, 'result', { results: [{ name: 'Hemoglobin', value: '10,8', unit: 'g/dL', low: '12', high: '16' }, { name: 'Not', value: 'Hemoliz yok' }] })).s, 200);
  assert.equal((await go('uzman', o, 'approve')).s, 200);
  assert.ok(notes('hekim').includes('Sonuç hazır: Tam kan sayımı') || notes('hekim').some((t) => t.startsWith('Sonuç hazır')));
  const done = (await file('hekim', v1)).d.orders.find((x) => x.reference === o);
  assert.deepEqual(done.results.map((r) => [r.value, r.side]), [['10,8', 'alt'], ['Hemoliz yok', null]]);
  assert.equal(row('SELECT status FROM process_chains WHERE reference=(SELECT chain_reference FROM visit_orders WHERE reference=?)', o).status, 'tamamlandi');
  assert.equal((await post('hekim', { action: 'seen', reference: o })).s, 200);
  assert.equal((await post('hekim', { action: 'seen', reference: o })).s, 409);
});

await test('içerik sınırı: kayıt, vezne, gözetim ve yönetici klinik içeriği görmez; ilgisiz birim dosyayı açamaz', async () => {
  assert.equal((await post('hekim', { action: 'record', reference: v1, kind: 'muayene', body: 'Bulgular: GIZLIBULGU metni' })).s, 200);
  for (const who of ['kabul', 'kvkk', 'ops', 'lab', 'vezne']) { const r = await file(who, v1); assert.equal(r.s, 200, who); assert.doesNotMatch(r.t, /GIZLIBULGU/, who); if (who !== 'lab') assert.doesNotMatch(r.t, /10,8|Hemoliz/, who); assert.equal(r.d.content, false); }
  assert.match((await file('hemsire', v1)).t, /GIZLIBULGU/);
  for (const who of ['ortopedi', 'radtek']) assert.equal((await file(who, v1)).s, 404, who);
  assert.ok(row("SELECT 1 FROM read_audits WHERE resource=? AND actor=?", `visit-file:${v1}`, at('hekim')), 'okuma kaydı');
  assert.equal((await visit('lab', { action: 'finish', reference: orderOf(v1, 'HMG').chain_reference })).s, 409);
});

await test('hekim kaydı: kimlik içeren metin reddedilir; düzeltme öncekini saklar; yalnız yazan düzeltir', async () => {
  for (const body of ['Hasta adı soyadı: Deneme Kişi', 'Telefon 0532 123 45 67 arandı', 'Ayşe hanımın kontrolü yapıldı']) assert.equal((await post('hekim', { action: 'record', reference: v1, kind: 'izlem', body })).s, 422, body);
  const id = row("SELECT id FROM visit_records WHERE visit_reference=? AND kind='muayene'", v1).id;
  assert.equal((await post('hekim2', { action: 'record', reference: v1, kind: 'muayene', body: 'Başka hekim düzeltmesi', replaces: id })).s, 403);
  const twice = await Promise.all([1, 2].map((n) => post('hekim', { action: 'record', reference: v1, kind: 'muayene', body: `Düzeltilmiş kayıt ${n}`, replaces: id })));
  assert.deepEqual(twice.map((r) => r.s).sort(), [200, 409]);
  assert.equal(row("SELECT COUNT(*) n FROM visit_records WHERE visit_reference=? AND kind='muayene'", v1).n, 2);
  assert.equal((await post('vezne', { action: 'record', reference: v1, kind: 'recete', body: 'Yetkisiz reçete kaydı' })).s, 403);
});

await test('görüntüleme, konsültasyon ve işlem: rol sınırı, tek onay, cevap ve doğrudan kayıt', async () => {
  assert.equal((await order(v1, ['AKC', 'PNS'], { priority: 'Acil' })).s, 200);
  const img = orderOf(v1, 'AKC').reference, prc = orderOf(v1, 'PNS').reference;
  assert.equal((await go('radtek', img, 'schedule', { scheduledAt: now - 86400000 })).s, 422);
  assert.equal((await go('radtek', img, 'schedule', { scheduledAt: Date.now() + 3600000 })).s, 200);
  assert.equal((await go('radtek', img, 'shoot')).s, 200);
  assert.equal((await go('radtek', img, 'report', { text: 'Teknisyen rapor yazamaz' })).s, 403);
  assert.equal((await go('rad1', img, 'report', { text: 'Sentetik rapor metni' })).s, 200);
  assert.equal((await go('rad1', img, 'approve')).s, 403);
  assert.equal((await go('hekim', img, 'cancel', { reason: 'Vazgeçildi, gerek yok' })).s, 409, 'çekilen istem iptal edilmez');
  assert.equal((await go('rad2', img, 'approve')).s, 200);
  assert.equal((await go('hemsire', prc, 'perform', { text: 'Pansuman uygulandı' })).s, 200);
  assert.equal((await post('hekim', { action: 'procedure', reference: v1, service: 'PNS', text: 'Muayenede pansuman yapıldı' })).s, 200);
  assert.equal((await post('hekim', { action: 'order', reference: v1, consultUnit: 'KRD', priority: 'Normal' })).s, 422, 'soru zorunlu');
  assert.equal((await post('hekim', { action: 'order', reference: v1, consultUnit: 'KRD', note: 'Görüşünüz rica olunur', priority: 'Normal' })).s, 200);
  const con = orderOf(v1, 'KONS-KRD').reference;
  assert.match((await file('kardiyolog', v1)).t, /Düzeltilmiş kayıt/, 'konsültan dosyayı görür');
  assert.equal((await go('kardiyolog', con, 'answer', { text: 'Değerlendirildi, görüş yazıldı' })).s, 200);
  assert.equal((await go('kardiyolog', con, 'answer', { text: 'İkinci kez yazılamaz' })).s, 409);
});

await test('vezne: bakiye aşılamaz, eşzamanlı tahsilat tek yazılır, alan kişi iptal edemez', async () => {
  const before = (await file('vezne', v1)).d.billing; assert.ok(before.total > 0); assert.equal(before.total, before.charges.reduce((n, c) => n + c.total, 0));
  assert.equal((await post('kabul', { action: 'pay', reference: v1, amountMinor: 100, method: 'nakit' })).s, 403);
  assert.equal((await post('vezne', { action: 'pay', reference: v1, amountMinor: before.total + 1, method: 'nakit' })).s, 409);
  const race = await Promise.all([1, 2, 3].map(() => post('vezne', { action: 'pay', reference: v1, amountMinor: before.total, method: 'kart' })));
  assert.deepEqual(race.map((r) => r.s).sort(), [200, 409, 409]);
  const pay = row("SELECT * FROM visit_payments WHERE visit_reference=?", v1);
  assert.equal((await post('vezne', { action: 'pay.cancel', reference: v1, id: pay.id, reason: 'Yanlış işlem' })).s, 403);
  assert.equal((await post('vezne', { action: 'charge.void', reference: v1, id: before.charges[0].id, reason: 'Yanlış kalem' })).s, 409, 'tahsil edilen kalem iptal edilmez');
  assert.equal((await post('veznesor', { action: 'pay.cancel', reference: v1, id: pay.id, reason: 'Yanlış işlem' })).s, 200);
  assert.equal((await call(clinical, '/api/clinical?ekran=vezne', 'vezne')).d.rows.find((r) => r.reference === v1).balance, before.total);
  assert.equal((await call(clinical, '/api/clinical?ekran=vezne', 'hekim')).s, 403);
});

await test('çıkış: numunesi alınmamış istem hastayı bekletir; laboratuvara ulaşan bekletmez, sonucu sonradan onaylanır', async () => {
  const v = await admitted('HST-SIM-002');
  assert.equal((await order(v, ['HMG'])).s, 200);
  const o = orderOf(v, 'HMG').reference;
  assert.equal((await visit('hekim', { action: 'discharge', reference: v, steps: [] })).s, 200);
  const exit = () => row("SELECT * FROM process_chains WHERE visit_reference=? AND step_kind='cikis'", v);
  assert.equal(exit(), undefined);
  await go('numune', o, 'collect'); assert.equal(exit(), undefined);
  assert.equal((await go('lab', o, 'receive', { barcode: orderOf(v, 'HMG').barcode })).s, 200);
  assert.equal((await visit('hemsire', { action: 'finish', reference: exit().reference })).s, 200);
  assert.equal(row('SELECT status FROM patient_visits WHERE reference=?', v).status, 'kapali');
  for (const [who, step, extra] of [['lab', 'run'], ['lab', 'result', { results: [{ name: 'Hemoglobin', value: '13' }] }], ['uzman', 'approve']]) assert.equal((await go(who, o, step, extra)).s, 200, step);
  assert.equal((await post('hekim', { action: 'record', reference: v, kind: 'muayene', body: 'Kapanan ziyarete yazılamaz' })).s, 409);
  assert.equal((await post('hekim', { action: 'record', reference: v, kind: 'epikriz', body: 'Sonradan tamamlanan özet' })).s, 200);
});

await test('gelmeyen: açık istem iptal olur, istatistikte ayrı sayılır; çağırma kaydı düşer', async () => {
  const r = await visit('kabul', { action: 'open', patientCode: 'HST-SIM-003', entry: 'basvuru', branch: 'DHL', provision: 'alindi' }), v = r.d.result.reference;
  assert.equal((await visit('ortopedi', { action: 'call', reference: poli(v), room: '1' })).s, 403);
  assert.equal((await visit('hekim', { action: 'call', reference: poli(v), room: 'DHL-1' })).s, 200);
  assert.equal(row('SELECT called_room r FROM patient_visits WHERE reference=?', v).r, 'DHL-1');
  assert.equal((await visit('kabul', { action: 'cancel', reference: v, reason: 'Çağrıldı, gelmedi', noShow: true })).s, 200);
  const s = (await call(stats, '/api/clinical/analytics', 'ops')).d;
  assert.deepEqual([s.totals.visits, s.totals.noShow, s.totals.cancelled, s.totals.closed], [3, 1, 0, 1]);
  assert.equal(s.tests.find((t) => t.kind === 'lab').done, 2);
  assert.equal((await call(stats, '/api/clinical/analytics', 'kabul')).s, 403);
  assert.equal((await call(stats, '/api/clinical/analytics', 'ortopedi')).d.totals.visits, 0, 'yalnız kendi birimi');
  assert.equal((await call(stats, '/api/clinical/analytics?bas=2020-01-01&bit=2020-01-05', 'ops')).d.totals.wait.p50, null);
  assert.equal((await call(stats, '/api/clinical/analytics?bas=2020-01-01&bit=2026-01-05', 'ops')).s, 422);
  const csv = await call(stats, '/api/clinical/analytics?bicim=csv', 'ops'); assert.match(csv.t, /Muayene bekleme/); assert.doesNotMatch(csv.t, /HST-SIM/);
  const today = (await call(clinical, '/api/clinical?ekran=bugun', 'hekim')).d;
  assert.equal(today.totals.arrived, 3); assert.equal(today.rows.find((x) => x.reference === v).state, 'gelmedi');
  assert.equal((await call(clinical, '/api/clinical?ekran=bugun&ara=SIM-002', 'hekim')).d.rows.length, 1);
});

await test('eğitim verisi yalnız demo kilidi altında yazılır ve tekrar çağrı kopya üretmez', async () => {
  const count = () => row('SELECT COUNT(*) n FROM patient_visits').n, before = count();
  await call(clinical, '/api/clinical?ekran=bugun', 'ops'); assert.equal(count(), before);
  const other = await createD1(); setRuntime(other.d1, { ownerEmail: at('ops') });
  const read = () => call(clinical, '/api/clinical?ekran=bugun', 'ops');
  const [a] = await Promise.all([read(), read()]); assert.equal(a.s, 200, a.t); 
  const n = other.sqlite.prepare('SELECT COUNT(*) n FROM patient_visits').get().n; assert.ok(n > 300, String(n));
  const again = await read(); assert.equal(other.sqlite.prepare('SELECT COUNT(*) n FROM patient_visits').get().n, n);
  assert.ok(again.d.totals.bekleyen + again.d.totals.islemde + again.d.totals.sonuc > 3, JSON.stringify(again.d.totals));
  assert.equal(other.sqlite.prepare("SELECT COUNT(*) n FROM visit_orders WHERE status='onaylandi' AND resulted_by=approved_by").get().n, 0);
  assert.equal(other.sqlite.prepare("SELECT COUNT(*) n FROM patient_visits WHERE patient_code NOT GLOB 'HST-SIM-[0-9][0-9][0-9]'").get().n, 0);
  const s = await call(stats, '/api/clinical/analytics', 'ops'); assert.ok(s.d.totals.test.p90 >= s.d.totals.test.p50);
});
