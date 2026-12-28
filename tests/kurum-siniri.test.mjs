// Kurum sınırı: bütün API uçları iki kurumun personeliyle denenir. Uç listesi dosya sisteminden okunur; yeni eklenen uç
// kendiliğinden denenir. Süzgeci unutulan ya da listede bildirilmeden başka kuruma açılan uç bu testi geçemez.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { createD1, loadRoute, setRuntime, browserJson, ORIGIN } from './helpers/route-harness.mjs';

/** Kurum ayrımı tamamlanan uçlar. Buraya uç eklemek, bütün okuma ve yazmalarının süzüldüğünü bildirmektir. */
const OPEN = ['hospital-coordination', 'hospital-coordination/import', 'intake', 'my-unit', 'my-work', 'notifications', 'operations-report', 'push', 'reports/export', 'shifts', 'sks', 'workload', 'workspace'];
/** Kişi oturumu değil makine imzası isteyen uçlar. */
const SIGNED = ['automation/agent', 'integrations/n8n', 'integrations/calls', 'integrations/events', 'integrations/messages', 'integrations/schedule'];
const QUERIES = { 'reports/export': ['CAPACITY', 'NETWORK_SUMMARY', 'TRANSFER', 'DISCHARGE', 'SHIFT', 'AUTOMATION'].map((r) => `?report=${r}`), 'my-unit': ['', '?birim=CTM', '?birim=DHL', '?birim=ULS'], intake: ['', '?kayit=ZNC-20260101-AAAAA1', '?kayit=ZNC-20260101-BBBBB1'], sks: ['', '?page=2'], 'operations-report': ['', '?gun=30'], clinical: ['', '?ekran=liste', '?ekran=liste&durum=biten', '?ekran=vezne', '?ekran=katalog', ...['A', 'B'].map((k) => `?ekran=dosya&ziyaret=ZYR-20260101-${k}00001`)], 'clinical/analytics': ['', '?bicim=csv'] };

const { d1, sqlite } = await createD1(), now = Date.now(), H = 3600_000;
setRuntime(d1, { ownerEmail: 'sahip@a-kurum.test', demoEnabled: '0', demoDatabase: '0' });
const INST = { A: 'SIM-KURUM-A', B: 'SIM-KURUM-B' }, ROLES = ['operations_manager', 'unit_manager', 'clinician', 'call_agent', 'privacy_officer', 'security_officer'], UNITS = ['CTM', 'DHL', 'ULS'];
const HANDOFF = { A: 9001, B: 9002 };
const mail = (k, name) => `${name}@${k.toLowerCase()}-kurum.test`;
const row = (sql, ...a) => sqlite.prepare(sql).get(...a);

/** Zorunlu sütunları kendisi dolduran ekleme; metinler kurum işaretini taşır. */
function insert(table, k, values = {}) {
  const data = { ...values };
  for (const c of sqlite.prepare(`PRAGMA table_info(${table})`).all()) {
    if (c.name in data || c.dflt_value !== null || (c.pk && /INT/i.test(c.type)) || !(c.notnull || c.pk)) continue;
    data[c.name] = /INT|REAL|NUM/i.test(c.type) ? (/_at$|_ms$/.test(c.name) ? now - H : 1) : `ISARET${k}-${table}-${c.name}`;
  }
  for (const c of sqlite.prepare(`PRAGMA table_info(${table})`).all()) if (['institution', 'tenant'].includes(c.name)) data[c.name] = INST[k];
  const keys = Object.keys(data);
  sqlite.prepare(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`).run(...keys.map((x) => data[x]));
}
sqlite.exec('PRAGMA foreign_keys=OFF'); // yalnız tohum sırasında
for (const k of ['A', 'B']) {
  for (const role of ROLES) {
    const email = mail(k, role), units = ['operations_manager', 'privacy_officer', 'security_officer'].includes(role) ? [] : UNITS;
    insert('staff_accounts', k, { email, display_label: `ISARET${k} ${role}`, system_role: role, active: 1 });
    for (const u of units) insert('unit_memberships', k, { email, unit_code: u, unit_role: 'Birim', active: 1 });
    if (k === 'B' || role === 'unit_manager') insert('simops_members', k, { email }); // A'da satırı olmayan personel de ana kurumdadır
  }
  const agent = mail(k, 'call_agent'), lead = mail(k, 'unit_manager'), T = `ISARET${k}`;
  for (const u of UNITS) {
    insert('simops_duty', k, { email: agent, unit: u, starts_at: now - H, ends_at: now + 8 * H, available: 1 });
    insert('process_chains', k, { reference: `ZNC-20260101-${k.repeat(5)}${UNITS.indexOf(u) + 1}`, title: `${T} zincir ${u}`, current_unit_code: u, current_owner: agent, source_channel: 'Telefon', caller_ref: `${T} bildiren`, request_type_code: 'oda-temizligi', status: 'acik', sla_due_at: now - 2 * H, created_at: now - 3 * H, updated_at: now - 3 * H });
    insert('operational_tasks', k, { reference: `TSK-20260101-${k}${u}`, unit_code: u, assigned_role: 'unit_staff', assigned_user: u === 'DHL' ? agent : null, status: u === 'DHL' ? 'accepted' : 'queued', priority: 'Normal', title: `${T} görev ${u}`, source_type: 'playbook', due_at: now - H, accepted_by: u === 'DHL' ? `${T} call_agent` : null });
    insert('service_requests', k, { reference: `TLP-20260101-${k}${u}`, requester_email: agent, requester_unit: 'DHL', task_reference: `TSK-20260101-${k}${u}`, note: `${T} istek`, location: `${T} oda` });
    insert('staff_shifts', k, { reference: `VRD-${k}${u}`, staff_label: `${T} call_agent`, staff_email: agent, facility_code: INST[k], unit_code: u, role: 'call_agent', shift_code: 'G1', status: 'active', training: 0, started_at: now - H, ends_at: now + 6 * H });
  }
  const chain = `ZNC-20260101-${k.repeat(5)}1`;
  insert('process_chain_hops', k, { chain_reference: chain, action: 'alindi', hop_index: 0, to_unit_code: 'CTM', given_by: agent, reason: `${T} gerekçe`, created_at: now - 3 * H });
  insert('shift_handoffs', k, { id: HANDOFF[k], from_email: agent, to_email: lead, unit_code: 'CTM', status: 'pending', note: `${T} devir notu` });
  insert('sks_periodic_checks', k, { reference: `SKS-${k}`, unit_code: 'DHL', title: `${T} kontrol`, status: 'dogrulama_bekliyor', checked_by: agent });
  insert('medical_waste_logs', k, { reference: `ATK-${k}`, unit_code: 'CTM', bag_tag: `${T} poşet`, recorded_by: agent, stored_at: now - 40 * H, max_hours: 48 });
  insert('quality_documents', k, { doc_code: `DOK-${k}`, status: 'onay_bekliyor', title: `${T} doküman`, author_email: agent, unit_code: 'DHL' });
  insert('quality_incidents', k, { reference: `OLY-${k}`, summary: `${T} olay`, owner_unit: 'DHL', reporter_email: agent, status: 'acik' });
  // A 3 yatak (dolu, hazır, engelli + hazır), B 2 yatak (hazır, kirli)
  const bed = (id, v) => insert('simops_beds', k, { id: `${k}-${id}`, campus: `${T} kampüs`, building: '1', floor: '1', unit: 'DHL', room: id, hbys: 'vacant', physical: 'departed', cleaning: 'ready', technical: 1, staffed: 1, review: 0, observed_at: now - 1000, source_version: 1, ...v });
  bed('1'); bed('2', k === 'A' ? { hbys: 'occupied', physical: 'occupied', cleaning: 'dirty' } : { cleaning: 'dirty' }); if (k === 'A') bed('3', { technical: 0 });
  insert('simops_jobs', k, { id: `IS-${k}`, kind: 'cleaning', bed: `${k}-2`, unit: 'CTM', status: 'accepted', owner: agent, version: 1, created_at: now - 3 * H, updated_at: now - 3 * H });
  // Hasta dosyası tabloları: iki kurumun kaydı da var; uç yalnız ana kuruma açıktır ve her sorgu kurum sütununu süzer.
  insert('patient_visits', k, { reference: `ZYR-20260101-${k}00001`, patient_code: `HST-SIM-00${k === 'A' ? 1 : 2}`, entry: 'basvuru', branch_unit: 'DHL', care_unit: k === 'A' ? 'DHL' : 'CTM', queue_day: '2026-01-01', queue_no: k === 'A' ? 1 : 2, status: 'acik', opened_by: agent, opened_at: now - H });
  insert('service_catalog', k, { code: `HZM-${k}`, kind: 'lab', name: `${T} hizmet`, parameters: '[]', price_minor: 100 });
  insert('visit_orders', k, { reference: `IST-20260101-${k}00001`, visit_reference: `ZYR-20260101-${k}00001`, chain_reference: chain, kind: 'lab', service_code: `HZM-${k}`, service_name: `${T} hizmet`, unit_code: 'DHL', requested_unit: 'DHL', priority: 'Normal', status: 'istendi', created_by: agent, created_at: now - H });
  insert('order_results', k, { order_reference: `IST-20260101-${k}00001`, revision: 1, position: 0, parameter: `${T} parametre`, value: '1' });
  insert('order_revisions', k, { order_reference: `IST-20260101-${k}00001`, revision: 1, report: `${T} rapor`, entered_by: agent });
  insert('order_events', k, { order_reference: `IST-20260101-${k}00001`, step: 'refuse', reason: `${T} gerekçe`, actor: agent });
  insert('visit_records', k, { visit_reference: `ZYR-20260101-${k}00001`, kind: 'muayene', body: `${T} kayıt metni`, author: agent, unit_code: 'DHL' });
  insert('visit_charges', k, { visit_reference: `ZYR-20260101-${k}00001`, service_code: `HZM-${k}`, service_name: `${T} hizmet`, qty: 1, price_minor: 100 });
  insert('visit_payments', k, { visit_reference: `ZYR-20260101-${k}00001`, receipt_no: `MKB-${k}`, amount_minor: 50, method: 'nakit' });
  insert('staff_notifications', k, { email: agent, kind: 'task', title: `${T} bildirim`, detail: 'x', path: '/islerim' });
}
insert('audit_logs', 'A', { actor: mail('A', 'call_agent'), action: 'x', resource: 'ISARETA denetim' });
insert('emergency_codes', 'A', { color: 'mavi', location: 'ISARETA oda', called_by: mail('A', 'call_agent') });
// Kurum sütunu olmayan (ana kuruma ait) bütün tablolara da işaretli birer satır konur; eklenemeyenler sayılır.
// Başvuru/JSON tabloları kişi kaydı taşımaz; rastgele metinle ekran kendi doğrulamasında durur.
const REFERENCE = ['hospital_units', 'simulation_runs', 'emergency_codes', 'color_code_teams'], skipped = [];
for (const { name } of sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
  if (REFERENCE.includes(name) || row(`SELECT 1 FROM ${name} LIMIT 1`)) continue;
  try { insert(name, 'A'); } catch (e) { skipped.push(`${name}: ${e.message}`); }
}
sqlite.exec('PRAGMA foreign_keys=ON');
const routes = readdirSync('app/api', { recursive: true }).filter((f) => f.endsWith('route.ts')).map((f) => f.replace(/\/route\.ts$/, '')).sort();
const api = Object.fromEntries(await Promise.all(routes.map(async (r) => [r, await loadRoute(`app/api/${r}/route.ts`)])));
const get = async (route, email, query = '', tenant) => { const q = new Request(`${ORIGIN}/api/${route}${query}`, { headers: { 'oai-authenticated-user-email': email, ...(tenant ? { 'x-klinorbis-sim-tenant': tenant } : {}) } }); const r = await api[route].GET(q); return { s: r.status, t: await r.text() }; };
const post = async (route, email, body, method = 'POST', tenant) => { let q = browserJson(`/api/${route}`, body, email); if (method !== 'POST') q = new Request(q, { method }); if (tenant) q.headers.set('x-klinorbis-sim-tenant', tenant); const r = await api[route][method](q); return { s: r.status, t: await r.text() }; };
const leak = (text, other) => text.match(new RegExp(`.{0,60}(ISARET${other}|@${other.toLowerCase()}-kurum\\.test).{0,30}`, 'i'))?.[0];
const clearLimits = () => sqlite.exec('DELETE FROM rate_limit_counters');

await test('tohum: kurum sütunu olan her tabloda iki kurumun kaydı var', () => {
  const missing = [];
  for (const { name } of sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
    const c = sqlite.prepare(`PRAGMA table_info(${name})`).all().find((x) => x.name === 'institution');
    if (c) for (const k of ['A', 'B']) if (!row(`SELECT 1 FROM ${name} WHERE institution=?`, INST[k])) missing.push(`${name} ${k}`);
  }
  assert.deepEqual(missing, []);
  assert.ok(skipped.length <= 12, skipped.join('\n'));
});

await test('okuma: hiçbir uç, hiçbir rolde diğer kurumun kaydını, personel adını veya e-postasını vermez', async () => {
  const problems = []; let opened = 0;
  for (const route of routes) if (api[route].GET) for (const [k, other] of [['B', 'A'], ['A', 'B']]) for (const role of ROLES) for (const query of QUERIES[route] ?? ['']) for (const tenant of route.startsWith('hospital-coordination') ? [undefined, INST[other]] : [undefined]) {
    clearLimits();
    const r = await get(route, mail(k, role), query, tenant);
    if (r.s === 200) opened++;
    if (r.s >= 500) problems.push(`${route}${query} ${k}/${role}: ${r.s} ${r.t.slice(0, 120)}`);
    if (k === 'B' && !OPEN.includes(route) && ![401, 403, 404].includes(r.s)) problems.push(`${route} B/${role}: ${r.s} (kapalı olmalı)`);
    const hit = leak(r.t, other); if (hit) problems.push(`${route}${query} ${k}/${role} sızıntı: ${hit}`);
  }
  assert.deepEqual([...new Set(problems)], []);
  assert.ok(opened > 60, `yalnız ${opened} yanıt açıldı`);
});

await test('görünürlük: her kurum kendi kaydını görür (süzgeç her şeyi gizlemez)', async () => {
  for (const k of ['A', 'B']) for (const [route, role] of [...['intake', 'my-unit', 'workload', 'sks', 'shifts', 'workspace', 'hospital-coordination'].flatMap((r) => [[r, 'unit_manager'], ...(r === 'shifts' ? [] : [[r, 'operations_manager']])]), ['notifications', 'call_agent']]) {
    clearLimits();
    const r = await get(route, mail(k, role), route === 'my-unit' ? '?birim=CTM' : '');
    if (route === 'workspace') assert.ok(JSON.parse(r.t).tasks.length >= 3, `${k} ${role} iş listesi`);
    assert.equal(r.s, 200, `${route} ${k} ${r.t.slice(0, 200)}`); assert.ok(leak(r.t, k), `${route} ${k} kendi kaydını göstermiyor`);
  }
});

await test('yazma: bildirilmemiş her uç diğer kuruma kapalıdır; imzalı uçlar oturumla çalışmaz', async () => {
  const problems = [];
  for (const route of routes) for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) if (api[route][method] && !OPEN.includes(route)) for (const role of ROLES) {
    clearLimits();
    const r = await post(route, mail('B', role), { action: 'x' }, method);
    if (SIGNED.includes(route) ? r.s < 400 : r.s !== 403) problems.push(`${method} ${route} ${role}: ${r.s} ${r.t.slice(0, 90)}`);
  }
  assert.deepEqual(problems, []);
  assert.deepEqual(OPEN.filter((r) => !routes.includes(r)), []);
});

await test('yazma: diğer kurumun kaydı numarası bilinse de değiştirilemez', async () => {
  const dump = () => JSON.stringify(['process_chains', 'process_chain_hops', 'operational_tasks', 'service_requests', 'shift_handoffs', 'staff_shifts', 'sks_periodic_checks', 'medical_waste_logs', 'quality_documents', 'quality_incidents', 'simops_beds', 'simops_jobs', 'simops_duty', 'simops_members', 'staff_accounts', 'unit_memberships', 'staff_notifications'].map((t) => sqlite.prepare(`SELECT * FROM ${t}`).all()));
  const before = dump(), chain = (k) => `ZNC-20260101-${k.repeat(5)}1`;
  for (const [k, o] of [['B', 'A'], ['A', 'B']]) for (const role of ['unit_manager', 'operations_manager', 'call_agent']) {
    const me = mail(k, role), them = mail(o, 'call_agent'), tries = [
      ...['accept', 'complete', 'approve', 'reject', 'transfer', 'rework'].map((action) => ['intake', { action, reference: chain(o), reason: 'Deneme gerekçesi', nextUnitCode: 'DHL' }]),
      ['shifts', { action: 'start', unitCode: 'CTM', toEmail: them, note: 'Deneme notu' }],
      ...['accept', 'decline', 'cancel'].map((action) => ['shifts', { action, id: HANDOFF[o] }]),
      ['workload', { action: 'assign', reference: `TSK-20260101-${o}CTM`, email: me, confirmOffShift: true }], ['workload', { action: 'assign', reference: `TSK-20260101-${k}CTM`, email: them, confirmOffShift: true }],
      ...['accept', 'start', 'complete', 'block', 'handoff', 'inspect', 'help'].map((action) => ['my-work', { action, reference: `TSK-20260101-${o}DHL`, toEmail: me, email: me, reason: 'Deneme gerekçesi', note: 'Deneme' }]),
      ['my-work', { action: 'request.confirm', reference: `TLP-20260101-${o}DHL` }],
      ['sks', { action: 'verify-check', reference: `SKS-${o}`, decision: 'approve' }], ['sks', { action: 'update-waste', reference: `ATK-${o}`, storageTempC: 3, storagePlace: 'depo', capacityOk: true }], ['sks', { action: 'handover-waste', reference: `ATK-${o}`, carrierManifest: 'BELGE-1' }],
      ['sks', { action: 'decide-document', docCode: `DOK-${o}`, decision: 'approve' }], ...['approve', 'reject', 'transfer', 'close'].map((decision) => ['sks', { action: 'update-incident', reference: `OLY-${o}`, decision, nextUnitCode: 'CTM', reason: 'Deneme gerekçesi' }]),
      ['hospital-coordination', { action: 'transition', id: `IS-${o}`, version: 1, transition: 'start' }], ['hospital-coordination', { action: 'assign', id: `IS-${o}`, version: 1, to: me }], ['hospital-coordination', { action: 'assign', id: `IS-${k}`, version: 1, to: them }],
      ['hospital-coordination', { action: 'duty', email: them, unit: 'CTM', startsAt: now, endsAt: now + H, available: true }], ['hospital-coordination', { action: 'bed-control', bed: `${o}-1`, version: 0, technical: false, staffed: true, reason: 'Deneme gerekçesi' }],
      ['staff', { action: 'deactivate', email: them }], ['staff', { action: 'save', email: them, displayLabel: 'Değişti', systemRole: 'call_agent', memberships: [{ unitCode: 'CTM', unitRole: 'Birim' }] }],
    ];
    for (const [route, body] of tries) for (const tenant of route === 'hospital-coordination' ? [undefined, INST[o]] : [undefined]) {
      clearLimits();
      const r = await post(route, me, body, 'POST', tenant);
      assert.ok(r.s >= 400 && r.s < 500, `${k}/${role} ${route} ${body.action}: ${r.s} ${r.t.slice(0, 160)}`);
      assert.equal(leak(r.t, o), undefined, `${route} ${body.action} hata metni`);
    }
  }
  assert.equal(dump(), before, 'hiçbir satır değişmedi');
});

await test('bildirim: geciken işler yalnız kendi kurumunun sorumlularına gider', async () => {
  sqlite.exec('DELETE FROM staff_notifications');
  const { getDb } = await loadRoute('db/index.ts'), reminders = await loadRoute('lib/ops-reminders.ts'), esc = await loadRoute('lib/escalation.ts'), coord = await loadRoute('lib/coord-escalation.ts');
  await reminders.runOpsReminders(getDb()); await esc.escalateOverdueTasks(getDb()); await coord.escalateCoordJobs(getDb());
  const list = sqlite.prepare('SELECT email,title,detail FROM staff_notifications').all();
  for (const k of ['A', 'B']) assert.ok(list.some((n) => n.email.endsWith(`@${k.toLowerCase()}-kurum.test`)), `${k} bildirimi var`);
  for (const n of list) { const k = n.email.includes('@a-') ? 'A' : 'B'; assert.equal(leak(`${n.title} ${n.detail}`, k === 'A' ? 'B' : 'A'), undefined, `${n.email}: ${n.title}`); }
});

await test('yatak sayısı: komuta, kapasite, yatak panosu ve rapor aynı sayıyı verir; gruplar toplamı tutar', async () => {
  for (const [k, want] of [['A', { toplam: 3, hazir: 1, dolu: 1, engelli: 1 }], ['B', { toplam: 2, hazir: 1, dolu: 0, engelli: 0 }]]) {
    clearLimits();
    const who = mail(k, 'operations_manager'), ws = JSON.parse((await get('workspace', who)).t), pano = JSON.parse((await get('hospital-coordination', mail(k, 'unit_manager'))).t).summary, sum = (key) => ws.capacity.reduce((n, r) => n + r[key], 0);
    assert.deepEqual([pano.toplam, pano.hazir, pano.dolu, pano.engelli], Object.values(want), `${k} pano`);
    assert.equal(pano.dolu + pano.kirli + pano.temizleniyor + pano.kontrol + pano.hazir + pano.ayrilmis + pano.engelli, pano.toplam);
    assert.deepEqual([ws.capacitySummary.total, ws.capacitySummary.available, ws.capacitySummary.occupied], [want.toplam, want.hazir, want.dolu], `${k} özet`);
    assert.deepEqual([sum('total'), sum('available'), sum('occupied'), sum('blocked')], Object.values(want), `${k} kapasite satırları`);
    const csv = (await get('reports/export', who, '?report=CAPACITY')).t.split('\n').map((l) => l.replace(/^\uFEFF/, '').split(/[;,]/).map((x) => x.replace(/^"|"$/g, '')));
    const head = csv.findIndex((l) => l.includes('Uygun')), col = (n) => csv[head].indexOf(n), body = csv.slice(head + 1).filter((l) => l.some((x) => x === 'YATAK' || /Yatak$/.test(x)));
    assert.equal(body.reduce((n, l) => n + Number(l[col('Uygun')]), 0), want.hazir, `${k} rapor uygun`);
    assert.equal(body.reduce((n, l) => n + Number(l[col('Toplam')]), 0), want.toplam, `${k} rapor toplam`);
  }
  const focus = JSON.parse((await get('operations-focus', mail('A', 'operations_manager'))).t);
  assert.match(JSON.stringify(focus), /"hazir":1|"ready":1|"value":1/);
});

await test('sayaçlar: diğer kuruma kayıt eklenmesi hiçbir yanıtı, sayıyı ya da süreyi değiştirmez', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 5 * 60_000 }); // süreler sabit; fark yalnız eklenen kayıttan gelebilir
  const strip = (text) => { let d; try { d = JSON.parse(text); } catch { return text; } if (d && typeof d === 'object') for (const key of ['audit', 'requestId']) delete d[key]; return JSON.stringify(d); };
  const snapshot = async (k) => { const out = {}; for (const route of OPEN.concat('operations-focus', 'staff')) if (api[route].GET) for (const role of ROLES) for (const query of QUERIES[route] ?? ['']) { clearLimits(); out[`${route}${query} ${k}/${role}`] = strip((await get(route, mail(k, role), query)).t); } return out; };
  const problems = [];
  for (const [k, o] of [['A', 'B'], ['B', 'A']]) {
    await snapshot(k); // ilk okumanın kendi yan etkileri (denetim, yükseltme taraması) karşılaştırmaya girmez
    const before = await snapshot(k), agent = mail(o, 'call_agent');
    sqlite.exec('PRAGMA foreign_keys=OFF');
    insert('staff_accounts', o, { email: mail(o, 'ek'), display_label: `ISARET${o} ek`, system_role: 'call_agent', active: 1 }); insert('simops_members', o, { email: mail(o, 'ek') });
    for (const u of UNITS) {
      insert('unit_memberships', o, { email: mail(o, 'ek'), unit_code: u, unit_role: 'Birim', active: 1 });
      insert('simops_duty', o, { email: mail(o, 'ek'), unit: u, starts_at: now - H, ends_at: now + 8 * H, available: 1 });
      insert('process_chains', o, { reference: `ZNC-EK-${o}${u}`, title: 'ek', current_unit_code: u, source_channel: 'Telefon', request_type_code: 'oda-temizligi', status: 'acik', sla_due_at: now - 2 * H, created_at: now - 3 * H, updated_at: now });
      for (const status of ['queued', 'accepted', 'completed']) insert('operational_tasks', o, { reference: `TSK-EK-${o}${u}${status}`, unit_code: u, assigned_role: 'unit_staff', assigned_user: status === 'queued' ? null : agent, status, priority: 'Normal', title: 'ek', source_type: 'playbook', due_at: now - H, updated_at: now });
      insert('service_requests', o, { reference: `TLP-EK-${o}${u}`, task_reference: `TSK-EK-${o}${u}queued`, requester_email: agent, unit_code: u, status: 'open' });
      insert('staff_shifts', o, { reference: `VRD-EK-${o}${u}`, staff_email: mail(o, 'ek'), facility_code: INST[o], unit_code: u, role: 'call_agent', shift_code: 'G1', status: 'active', training: 0, started_at: now - H, ends_at: now + 6 * H });
      insert('simops_beds', o, { id: `${o}-ek-${u}`, unit: u, hbys: 'vacant', physical: 'departed', cleaning: 'ready', technical: 1, staffed: 1, review: 0, observed_at: now - 1000, source_version: 1 });
      insert('simops_jobs', o, { id: `IS-EK-${o}${u}`, kind: 'cleaning', bed: `${o}-ek-${u}`, unit: 'CTM', status: 'queued', version: 1, created_at: now - 3 * H, updated_at: now });
      insert('sks_periodic_checks', o, { reference: `SKS-EK-${o}${u}`, unit_code: u, status: 'uygunsuz' });
      insert('medical_waste_logs', o, { reference: `ATK-EK-${o}${u}`, unit_code: u, stored_at: now - 60 * H, max_hours: 48 });
      insert('quality_documents', o, { doc_code: `DOK-EK-${o}${u}`, unit_code: u }); insert('quality_incidents', o, { reference: `OLY-EK-${o}${u}`, unit_code: u, owner_unit: u, status: 'acik' });
      insert('shift_handoffs', o, { from_email: mail(o, 'ek'), to_email: agent, unit_code: u, status: 'pending' });
    }
    sqlite.exec('PRAGMA foreign_keys=ON');
    const after = await snapshot(k);
    for (const key of Object.keys(before)) if (before[key] !== after[key]) { let i = 0; while (before[key][i] === after[key][i]) i++; problems.push(`${key}: …${before[key].slice(Math.max(0, i - 50), i + 25)} → ${after[key].slice(Math.max(0, i - 10), i + 40)}`); }
  }
  assert.deepEqual(problems, []);
});
