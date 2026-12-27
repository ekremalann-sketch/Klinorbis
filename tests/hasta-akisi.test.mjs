// Hasta akışı: kayıt → poliklinik → tetkik → yatış → taburcu → çıkış → yatak temizliği. Adımlar süreç zinciri motorunda yürür.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createD1, loadRoute, setRuntime, browserJson, ORIGIN } from './helpers/route-harness.mjs';

const { d1, sqlite } = await createD1();
const at = (n) => `${n}@klinorbis.test`, now = Date.now();
setRuntime(d1, { ownerEmail: at('ops'), demoEnabled: '0', demoDatabase: '0' });
const STAFF = [['kabul', 'call_agent', 'KBL'], ['hemsire', 'unit_manager', 'DHL'], ['hekim', 'clinician', 'DHL'], ['servis', 'unit_manager', 'GCR'], ['servishekim', 'clinician', 'GCR'], ['tasiyici', 'call_agent', 'ULS'], ['tasiyici2', 'call_agent', 'ULS'],
  ['lab', 'call_agent', 'LAB'], ['rad', 'call_agent', 'RAD'], ['prov', 'call_agent', 'PRV'], ['eczane', 'call_agent', 'ECZ'], ['vezne', 'call_agent', 'VZN'], ['evrak', 'call_agent', 'TBR'], ['temizlik', 'call_agent', 'CTM'], ['ortopedi', 'clinician', 'ORT'], ['kvkk', 'privacy_officer', 'KVT'], ['kurumb', 'call_agent', 'ULS']];
for (const [n, role, unit] of STAFF) {
  sqlite.prepare('INSERT INTO staff_accounts(email,display_label,system_role,active,created_at) VALUES(?,?,?,1,?)').run(at(n), n, role, now);
  sqlite.prepare("INSERT INTO unit_memberships(email,unit_code,unit_role,active) VALUES(?,?,'Birim',1)").run(at(n), unit);
}
sqlite.prepare("INSERT INTO simops_members(tenant,email) VALUES('SIM-KURUM-B',?)").run(at('kurumb'));
for (const id of ['GCR-SIM-201', 'GCR-SIM-202']) sqlite.prepare("INSERT INTO simops_beds(tenant,id,campus,building,floor,unit,room,hbys,physical,cleaning,technical,staffed,review,observed_at,source_version) VALUES('SIM-KURUM-A',?,'A','1','2','GCR',?,'vacant','departed','ready',1,1,0,?,1)").run(id, id.slice(-3), now - 1000);

const visits = await loadRoute('app/api/visits/route.ts'), intake = await loadRoute('app/api/intake/route.ts'), coord = await loadRoute('app/api/hospital-coordination/route.ts');
const post = async (who, body) => { const r = await visits.POST(browserJson('/api/visits', body, at(who))); return { s: r.status, d: await r.json() }; };
const get = async (who, query = '') => { const r = await visits.GET(new Request(`${ORIGIN}/api/visits${query}`, { headers: { 'oai-authenticated-user-email': at(who) } })); return { s: r.status, d: await r.json() }; };
const row = (sql, ...a) => sqlite.prepare(sql).get(...a);
const step = (visit, kind) => row('SELECT * FROM process_chains WHERE visit_reference=? AND step_kind=? ORDER BY created_at DESC, rowid DESC LIMIT 1', visit, kind);
const notes = (who) => sqlite.prepare('SELECT title FROM staff_notifications WHERE email=? ORDER BY id').all(at(who)).map((x) => x.title);
const delivery = { identifiersVerified: true, receiverConfirmed: true, receiver: 'PRS-SIM-004' };
const open = (code, extra = {}) => post('kabul', { action: 'open', patientCode: code, entry: 'basvuru', branch: 'DHL', provision: 'alindi', ...extra });

await test('kayıt: kimlik alanı reddedilir, yetkisiz birim açamaz, eşzamanlı istek tek ziyaret ve benzersiz sıra üretir', async () => {
  assert.equal((await open('Ahmet Yılmaz')).s, 422);
  assert.equal((await post('lab', { action: 'open', patientCode: 'HST-SIM-001', entry: 'basvuru', branch: 'DHL', provision: 'alindi' })).s, 403);
  assert.equal((await post('kvkk', { action: 'open', patientCode: 'HST-SIM-001', entry: 'basvuru', branch: 'DHL', provision: 'alindi' })).s, 403);
  assert.equal((await post('kurumb', { action: 'open', patientCode: 'HST-SIM-001', entry: 'basvuru', branch: 'DHL', provision: 'alindi' })).s, 403);
  assert.equal((await open('HST-SIM-001', { branch: 'LAB' })).s, 422, 'branş klinik birim olmalı; sistem seçmez');
  const same = await Promise.all([open('HST-SIM-001'), open('HST-SIM-001'), open('HST-SIM-001')]);
  assert.deepEqual(same.map((x) => x.s).sort(), [201, 409, 409]);
  const many = await Promise.all(['HST-SIM-011', 'HST-SIM-012', 'HST-SIM-013'].map((c) => open(c)));
  assert.ok(many.every((x) => x.s === 201), JSON.stringify(many.map((x) => x.d)));
  const nos = sqlite.prepare("SELECT queue_no n FROM patient_visits WHERE branch_unit='DHL' ORDER BY n").all().map((x) => x.n);
  assert.deepEqual(nos, [1, 2, 3, 4]);
  assert.equal(row("SELECT count(*) n FROM audit_logs WHERE action='visit.open'").n, 4);
  assert.ok(notes('hemsire').some((t) => t.includes('Poliklinik')));
  for (const code of ['HST-SIM-011', 'HST-SIM-012', 'HST-SIM-013']) assert.equal((await post('kabul', { action: 'cancel', reference: row('SELECT reference r FROM patient_visits WHERE patient_code=?', code).r, reason: 'Hasta beklemeden ayrıldı' })).s, 200);
});

let v;
await test('provizyon hatası ayrı kuyruğa düşer; sonucu ziyarete işlenir', async () => {
  assert.equal((await open('HST-SIM-002', { provision: 'hata' })).s, 422);
  v = (await open('HST-SIM-002', { provision: 'hata', provisionError: 'hak' })).d.result.reference;
  const p = step(v, 'provizyon').reference;
  assert.equal((await post('lab', { action: 'accept', reference: p })).s, 403);
  assert.equal((await post('prov', { action: 'finish', reference: p, result: 'alindi' })).s, 409, 'kabul edilmeden tamamlanamaz');
  assert.equal((await post('prov', { action: 'accept', reference: p })).s, 200);
  assert.equal((await post('prov', { action: 'finish', reference: p })).s, 422);
  assert.equal((await post('prov', { action: 'finish', reference: p, result: 'alindi' })).s, 200);
  assert.equal(row('SELECT provision p FROM patient_visits WHERE reference=?', v).p, 'alindi');
  assert.ok(notes('kabul').some((t) => t.includes('Provizyon')));
});

await test('poliklinik: eşzamanlı kabulde tek kazanan; ret sonrası yalnız kayıt birimi yeniden yönlendirir; adım genel ekrandan değiştirilemez', async () => {
  const p = step(v, 'poliklinik').reference;
  const generic = await intake.POST(browserJson('/api/intake', { action: 'accept', reference: p }, at('hemsire')));
  assert.equal(generic.status, 409);
  assert.equal((await generic.json()).code, 'STEP_MANAGED');
  assert.equal((await post('ortopedi', { action: 'accept', reference: p })).s, 403);
  assert.equal((await post('hemsire', { action: 'reject', reference: p, reason: 'x' })).s, 400);
  assert.equal((await post('hemsire', { action: 'reject', reference: p, reason: 'Hasta başka branş istedi' })).s, 200);
  assert.equal((await post('hemsire', { action: 'reroute', reference: v, branch: 'ORT' })).s, 403);
  assert.equal((await post('kabul', { action: 'reroute', reference: v, branch: 'DHL' })).s, 200);
  const again = step(v, 'poliklinik').reference;
  assert.notEqual(again, p);
  const two = await Promise.all([post('hemsire', { action: 'accept', reference: again }), post('hekim', { action: 'accept', reference: again })]);
  assert.deepEqual(two.map((x) => x.s).sort(), [200, 409]);
  assert.equal(row("SELECT count(*) n FROM process_chain_hops WHERE chain_reference=? AND action='kabul_edildi'", again).n, 1);
});

await test('tetkik: önceliği yalnız hastanın hekimi girer; götürme → sıra → geri getirme teslim doğrulamasıyla ilerler', async () => {
  const ask = { action: 'test', reference: v, kind: 'hasta', unit: 'RAD', priority: 'Acil' };
  assert.equal((await post('hemsire', ask)).s, 403);
  assert.equal((await post('ortopedi', ask)).s, 403);
  assert.equal((await post('hekim', { ...ask, priority: undefined })).s, 422, 'sistem öncelik üretmez');
  const dup = await Promise.all([post('hekim', ask), post('hekim', ask)]);
  assert.deepEqual(dup.map((x) => x.s).sort(), [200, 409]);
  assert.equal((await post('hekim', { action: 'test', reference: v, kind: 'numune', unit: 'LAB', priority: 'Normal' })).s, 200);
  const go = sqlite.prepare("SELECT * FROM process_chains WHERE visit_reference=? AND step_kind='tetkik-gotur'").all(v);
  const rad = go.find((x) => x.caller_ref === 'hasta:RAD'), lab = go.find((x) => x.caller_ref === 'numune:LAB');
  assert.equal(rad.priority, 'Acil');
  for (const c of [rad, lab]) assert.equal((await post('tasiyici', { action: 'accept', reference: c.reference })).s, 200);
  assert.equal((await post('tasiyici2', { action: 'finish', reference: rad.reference, ...delivery })).s, 403, 'yalnız üstlenen teslim eder');
  assert.equal((await post('tasiyici', { action: 'finish', reference: rad.reference, receiver: 'PRS-SIM-004' })).s, 422);
  const both = await Promise.all([post('tasiyici', { action: 'finish', reference: rad.reference, ...delivery }), post('tasiyici', { action: 'finish', reference: lab.reference, ...delivery })]);
  assert.deepEqual(both.map((x) => x.s), [200, 200], JSON.stringify(both.map((x) => x.d)));
  assert.equal(row("SELECT count(*) n FROM process_chains WHERE visit_reference=? AND step_kind='tetkik'", v).n, 2);
  for (const [who, unit] of [['rad', 'RAD'], ['lab', 'LAB']]) {
    const c = row("SELECT reference r FROM process_chains WHERE visit_reference=? AND step_kind='tetkik' AND current_unit_code=?", v, unit).r;
    assert.equal((await post(who, { action: 'accept', reference: c })).s, 200);
    assert.equal((await post(who, { action: 'finish', reference: c })).s, 200);
  }
  const back = sqlite.prepare("SELECT * FROM process_chains WHERE visit_reference=? AND step_kind='tetkik-getir'").all(v);
  assert.equal(back.length, 1, 'yalnız hasta geri getirilir, numune için dönüş yok');
  await post('tasiyici2', { action: 'accept', reference: back[0].reference });
  assert.equal((await post('tasiyici2', { action: 'finish', reference: back[0].reference, ...delivery })).s, 200);
  assert.ok(notes('hekim').some((t) => t.includes('Tetkik')));
});

await test('birim sızıntısı: tetkik birimi yalnız kendi adımını, ilgisiz birim ve başka kurum hiçbir şeyi görmez', async () => {
  const lab = (await get('lab', `?ziyaret=${v}`)).d.detail;
  assert.equal(lab.partial, true);
  assert.ok(lab.steps.every((s) => ['tetkik', 'tetkik-gotur'].includes(s.kind) && (s.unitCode === 'LAB' || s.testKind === 'numune')), JSON.stringify(lab.steps.map((s) => s.kind + s.unitCode)));
  assert.equal(lab.bedId, null);
  assert.equal((await get('ortopedi', `?ziyaret=${v}`)).s, 404);
  assert.equal((await get('kurumb')).s, 403);
  const r = await intake.GET(new Request(`${ORIGIN}/api/intake`, { headers: { 'oai-authenticated-user-email': at('kurumb') } }));
  assert.equal((await r.json()).chains.filter((c) => c.stepKind).length, 0);
  const all = (await get('hekim', `?ziyaret=${v}`)).d.detail;
  assert.ok(!JSON.stringify(all).includes('@klinorbis.test'), 'yanıtta tam e-posta yok');
  assert.equal((await get('kvkk', `?ziyaret=${v}`)).d.detail.steps.some((s) => s.canAccept || s.canFinish || s.canReject), false);
});

await test('yatış: hekim kararı sayacı başlatır; servis reddeder/kabul eder; hazır yatağa yerleşince yatak ve sayaç birlikte güncellenir', async () => {
  assert.equal((await post('hemsire', { action: 'admit', reference: v, unit: 'GCR' })).s, 403);
  const two = await Promise.all([post('hekim', { action: 'admit', reference: v, unit: 'GCR' }), post('hekim', { action: 'admit', reference: v, unit: 'GCR' })]);
  assert.deepEqual(two.map((x) => x.s).sort(), [200, 409]);
  assert.equal(row("SELECT count(*) n FROM simops_admissions WHERE patient='HST-SIM-002'").n, 1);
  assert.equal((await post('servis', { action: 'reject', reference: step(v, 'yatis').reference, reason: 'Uygun yatak bulunmuyor' })).s, 200);
  assert.equal((await post('hekim', { action: 'admit', reference: v, unit: 'GCR' })).s, 200);
  assert.equal(row("SELECT count(*) n FROM simops_admissions WHERE patient='HST-SIM-002'").n, 1, 'ikinci sayaç açılmaz');
  const y = step(v, 'yatis').reference;
  // Yatak, hasta beklerken başka bir ayrılıştan sonra temizlenmiş olabilir; o eski iş bu ziyaretin çizelgesine karışmamalı.
  sqlite.prepare("INSERT INTO simops_jobs(tenant,id,kind,bed,unit,status,authority,created_at,updated_at) VALUES('SIM-KURUM-A','SIM-CLN-ESKI','cleaning','GCR-SIM-201','CTM','done','x',?,?)").run(Date.now(), Date.now());
  assert.equal((await post('servis', { action: 'accept', reference: y })).s, 200);
  assert.equal((await post('servis', { action: 'finish', reference: y, bedId: 'GCR-SIM-201' })).s, 409, 'taşıma sürerken yerleştirilemez');
  const t = step(v, 'yatis-tasima').reference;
  await post('tasiyici', { action: 'accept', reference: t });
  await post('tasiyici', { action: 'finish', reference: t, ...delivery });
  assert.equal((await post('servis', { action: 'finish', reference: y, bedId: 'YOK-SIM-999' })).s, 409);
  const place = await post('servis', { action: 'finish', reference: y, bedId: 'GCR-SIM-201' });
  assert.equal(place.s, 200, JSON.stringify(place.d));
  const b = row("SELECT * FROM simops_beds WHERE id='GCR-SIM-201'");
  assert.deepEqual([b.physical, b.hbys], ['occupied', 'occupied']);
  assert.ok(row("SELECT placed_at p FROM simops_admissions WHERE patient='HST-SIM-002'").p);
  assert.deepEqual({ ...row('SELECT care_unit c, bed_id b FROM patient_visits WHERE reference=?', v) }, { c: 'GCR', b: 'GCR-SIM-201' });
});

await test('taburcu: karar servis hekiminindir; dört adım aynı anda bitse de çıkış bir kez açılır; çıkış yatak temizliğini başlatır', async () => {
  const steps = ['taburcu-evrak', 'taburcu-ilac', 'taburcu-ulasim', 'taburcu-vezne'];
  assert.equal((await post('hekim', { action: 'discharge', reference: v, steps })).s, 403, 'eski birimin hekimi karar veremez');
  assert.equal((await post('servis', { action: 'discharge', reference: v, steps })).s, 403);
  assert.equal((await post('servishekim', { action: 'discharge', reference: v, steps, decidedAt: Date.now() + 3600_000 })).s, 422);
  const two = await Promise.all([post('servishekim', { action: 'discharge', reference: v, steps }), post('servishekim', { action: 'discharge', reference: v, steps })]);
  assert.deepEqual(two.map((x) => x.s).sort(), [200, 409]);
  assert.equal(row("SELECT count(*) n FROM process_chains WHERE visit_reference=? AND step_kind LIKE 'taburcu-%'", v).n, 4);
  assert.equal((await post('vezne', { action: 'reject', reference: step(v, 'taburcu-vezne').reference, reason: 'Fatura kaydı eksik' })).s, 200);
  const owners = { 'taburcu-evrak': 'evrak', 'taburcu-ilac': 'eczane', 'taburcu-ulasim': 'tasiyici', 'taburcu-vezne': 'vezne' };
  for (const k of steps.slice(0, 3)) assert.equal((await post(owners[k], { action: 'accept', reference: step(v, k).reference })).s, 200);
  assert.equal((await post(owners['taburcu-evrak'], { action: 'finish', reference: step(v, 'taburcu-evrak').reference })).s, 200);
  assert.equal(step(v, 'cikis'), undefined);
  const refused = step(v, 'taburcu-vezne').reference;
  assert.equal((await post('lab', { action: 'retry', reference: refused })).s, 403);
  assert.equal((await post('servis', { action: 'retry', reference: refused })).s, 200);
  assert.equal((await post('vezne', { action: 'accept', reference: step(v, 'taburcu-vezne').reference })).s, 200);
  const last = await Promise.all(['taburcu-ilac', 'taburcu-ulasim', 'taburcu-vezne'].map((k) => post(owners[k], { action: 'finish', reference: step(v, k).reference })));
  assert.deepEqual(last.map((x) => x.s), [200, 200, 200], JSON.stringify(last.map((x) => x.d)));
  assert.equal(row("SELECT count(*) n FROM process_chains WHERE visit_reference=? AND step_kind='cikis'", v).n, 1);
  const c = step(v, 'cikis').reference;
  assert.equal((await post('hemsire', { action: 'finish', reference: c })).s, 403);
  const exit = await Promise.all([post('servis', { action: 'finish', reference: c }), post('servis', { action: 'finish', reference: c })]);
  assert.deepEqual(exit.map((x) => x.s).sort(), [200, 409], JSON.stringify(exit.map((x) => x.d)));
  assert.equal(row("SELECT count(*) n FROM simops_jobs WHERE kind='cleaning' AND bed='GCR-SIM-201' AND id<>'SIM-CLN-ESKI'").n, 1);
  assert.equal(row('SELECT outcome o FROM patient_visits WHERE reference=?', v).o, 'taburcu');
  assert.ok(notes('temizlik').includes('Yeni yatak temizlik görevi'));
  const d = (await get('servis', `?ziyaret=${v}`)).d.detail;
  assert.ok(d.cleaning && d.cleaning.id !== 'SIM-CLN-ESKI');
  const labels = d.timeline.map((x) => x.label);
  for (const l of ['Kayıt', 'Provizyon sorunu', 'Poliklinik muayenesi', 'Tetkik', 'Servise yatış', 'Taburcu kararı', 'Vezne işlemleri', 'Fiziksel çıkış', 'Yatak temizliği']) assert.ok(labels.includes(l), l);
  assert.deepEqual(d.timeline.map((x) => x.at), d.timeline.map((x) => x.at).sort((a, b) => a - b));
});

await test('ayaktan çıkış, kararın geri alınması ve açık yatışta karar engeli', async () => {
  const w = (await open('HST-SIM-003')).d.result.reference;
  assert.equal((await post('hekim', { action: 'discharge', reference: w, steps: [] })).s, 409, 'muayeneye alınmadan karar yok');
  await post('hekim', { action: 'accept', reference: step(w, 'poliklinik').reference });
  assert.equal((await post('hekim', { action: 'admit', reference: w, unit: 'GCR' })).s, 200);
  assert.equal((await post('hekim', { action: 'discharge', reference: w, steps: [] })).s, 409);
  assert.equal((await post('hekim', { action: 'admit.cancel', reference: w, reason: 'Yatış kararı geri alındı' })).s, 200);
  assert.equal(row("SELECT count(*) n FROM simops_admissions WHERE patient='HST-SIM-003'").n, 0);
  assert.equal((await post('hekim', { action: 'discharge', reference: w, steps: ['taburcu-vezne'] })).s, 200);
  assert.equal((await post('kabul', { action: 'cancel', reference: w, reason: 'Hasta ayrıldı' })).s, 409);
  assert.equal((await post('hekim', { action: 'discharge.undo', reference: w, reason: 'Ek tetkik gerekiyor' })).s, 200);
  assert.equal(step(w, 'taburcu-vezne').status, 'reddedildi');
  assert.equal((await post('hekim', { action: 'discharge', reference: w, steps: [] })).s, 200);
  assert.equal((await post('hemsire', { action: 'finish', reference: step(w, 'cikis').reference })).s, 200);
  assert.equal(row('SELECT outcome o FROM patient_visits WHERE reference=?', w).o, 'ayaktan');
});

await test('hedef süre yalnız kurum ayarından gelir; ayar yöneticinindir; denetim yazılamazsa hiçbir kayıt kalmaz', async () => {
  assert.equal(row('SELECT count(*) n FROM process_chains WHERE step_kind IS NOT NULL AND sla_due_at IS NOT NULL').n, 0, 'ayar yokken süre üretilmez');
  const kpi = (await (await intake.GET(new Request(`${ORIGIN}/api/intake`, { headers: { 'oai-authenticated-user-email': at('ops') } }))).json()).kpis;
  assert.deepEqual([kpi.slaCompliancePct, kpi.measuredCount], [null, 0], 'hedefi olmayan adım uyum yüzdesine katılmaz');
  assert.equal((await post('hemsire', { action: 'setting', stepKind: 'poliklinik', targetMinutes: 30 })).s, 403);
  assert.equal((await post('ops', { action: 'setting', stepKind: 'poliklinik', targetMinutes: 30 })).s, 200);
  const x = (await open('HST-SIM-004')).d.result.reference, c = step(x, 'poliklinik');
  assert.equal(c.sla_due_at - c.created_at, 30 * 60_000);
  sqlite.exec("CREATE TRIGGER bozuk BEFORE INSERT ON audit_logs WHEN NEW.action='chain.accept' BEGIN SELECT RAISE(ABORT,'denetim bozuk'); END");
  assert.equal((await post('hemsire', { action: 'accept', reference: c.reference })).s, 500);
  sqlite.exec('DROP TRIGGER bozuk');
  assert.equal(step(x, 'poliklinik').current_owner, null);
  assert.equal(row('SELECT version v FROM patient_visits WHERE reference=?', x).v, 1);
  assert.equal(row("SELECT count(*) n FROM process_chain_hops WHERE chain_reference=? AND action='kabul_edildi'", c.reference).n, 0);
});

await test('yatak panosundan yapılan nakil ziyaretin birimini ve yatağını günceller', async () => {
  sqlite.prepare("INSERT INTO patient_visits(reference,patient_code,entry,branch_unit,care_unit,bed_id,queue_day,queue_no,provision,status,opened_by,opened_at,updated_at) VALUES('ZYR-TEST-000001','HST-SIM-050','basvuru','DHL','GCR','GCR-SIM-202','2026-01-01',1,'alindi','acik','x',?,?)").run(now, now);
  sqlite.prepare("UPDATE simops_beds SET physical='occupied',hbys='occupied' WHERE id='GCR-SIM-202'").run();
  sqlite.prepare("INSERT INTO simops_beds(tenant,id,campus,building,floor,unit,room,hbys,physical,cleaning,technical,staffed,review,observed_at,source_version) VALUES('SIM-KURUM-A','DHL-SIM-101','A','1','1','DHL','101','vacant','departed','ready',1,1,0,?,1)").run(now - 1000);
  sqlite.prepare("INSERT INTO simops_members(tenant,email) VALUES('SIM-KURUM-A',?)").run(at('tasiyici'));
  sqlite.prepare("INSERT INTO simops_duty(tenant,email,unit,starts_at,ends_at,available) VALUES('SIM-KURUM-A',?,'ULS',?,?,1)").run(at('tasiyici'), now - 1000, now + 3600_000);
  const c = async (who, body) => { const r = await coord.POST(browserJson('/api/hospital-coordination', body, at(who))); return { s: r.status, d: await r.json() }; };
  const t = await c('ops', { action: 'transport', patient: 'HST-SIM-050', bed: 'GCR-SIM-202', target: 'DHL-SIM-101', authority: 'YTKL-SIM-001', decidedAt: Date.now() - 1000, mode: 'sedye' });
  assert.equal(t.s, 200, JSON.stringify(t.d));
  for (const [transition, confirmation] of [['accept'], ['start'], ['deliver', { target: 'DHL-SIM-101', twoIdentifiersVerified: true, receiverConfirmed: true, receiver: 'PRS-SIM-004' }]]) {
    const j = row('SELECT version v FROM simops_jobs WHERE id=?', t.d.id);
    assert.equal((await c('tasiyici', { action: 'transition', id: t.d.id, version: j.v, transition, confirmation })).s, 200, transition);
  }
  assert.deepEqual({ ...row("SELECT care_unit c, bed_id b FROM patient_visits WHERE reference='ZYR-TEST-000001'") }, { c: 'DHL', b: 'DHL-SIM-101' });
});

await test('eğitim randevusu (training=1) canlı hasta ziyaretinde eşleşmez ve branşı değiştirmez', async () => {
  sqlite.prepare("INSERT OR IGNORE INTO physicians(code,display_label,unit_code,facility_code,daily_capacity,training) VALUES('KRD-EGT-01','Eğitim Hekimi','KRD','F01',6,1)").run();
  sqlite.prepare("INSERT INTO appointments(reference,patient_alias,physician_code,unit_code,facility_code,starts_at,status,clinical_priority,allow_other_physician,consent_channels,source,training,created_at,updated_at) VALUES('RDV-EGT-999','HST-SIM-099','KRD-EGT-01','KRD','F01',?,'scheduled',0,0,'[]','Eğitim',1,?,?)").run(now + 3600_000, now, now);
  const res = await post('kabul', { action: 'open', patientCode: 'HST-SIM-098', entry: 'randevu', appointmentRef: 'RDV-EGT-999', branch: 'ORT', provision: 'alindi' });
  assert.equal(res.s, 201, 'eğitim randevusu farklı hasta kodu engeline takılmamalı');
  assert.equal(row('SELECT branch_unit b FROM patient_visits WHERE reference=?', res.d.result.reference).b, 'ORT', 'eğitim randevusunun KRD branşı canlı ziyarete sızmamalı');
});

