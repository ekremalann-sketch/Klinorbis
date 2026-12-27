import {turnaround} from './bed-turnaround';
import {TRANSPORT_MODES,URGENCY,DELAY_REASONS,transportLate} from './coord-rules';
import {BED_ID,parseBedList} from './bed-import';
import { SecurityError, type RequestActor } from './security';
import { sha256 } from './security';
import { automationStopped } from './automation-policy';
import { redactPII } from './privacy';
import { getDb } from '../db';
import { acceptTask, startTask } from './my-work';
import { completeRequestTask } from './routing';
import { roleRecipients, unitRecipients } from './notifications';
import { bedSummary } from './bed-truth';
import { coordRules } from './coord-settings';
export const TRANSPORT_HOLD_MS = 30 * 60_000;
// Yatak ayrılı kalan transport durumları. 'offered': hedef birimin kararı bekleniyor.
// 'declined': hedef birim gerekçeyle reddetti; ayırma kalktı, talep yeni hedefle tekrar teklif edilir veya iptal edilir.
const HOLD_STATUSES = ['offered','queued','accepted'];
// Hedef birim kararı: operasyon yöneticisi veya hedef yatağın birim sorumlusu/hekimi.
const targetAuthority = (actor: RequestActor, targetUnit: string) => admin(actor) || (['unit_manager', 'clinician'].includes(actor.role) && actor.unitCodes.includes(targetUnit));
const autoAcceptAuthority = (actor: RequestActor, targetUnit: string) => admin(actor) || (actor.role === 'unit_manager' && actor.unitCodes.includes(targetUnit));
function decision(tenant: string, job: string, round: number, kind: string, target: string, actor: RequestActor, reason: string | null, at: number) {
 return q('INSERT INTO simops_transfer_decisions(tenant,job,round,decision,target,actor,reason,at) VALUES(?,?,?,?,?,?,?,?)', tenant, job, round, kind, target, actor.email, reason, at);
}
export const COORD_LABEL='SİMÜLASYON · Kurgusal hastane · Rakamlar varsayımlara dayanır, gerçek pilot sonucu değildir.';
export type Bed={tenant:string;id:string;campus:string;building:string;floor:string;unit:string;room:string;physical:string;hbys:string;cleaning:string;technical:number;staffed:number;review:number;source_version:number;observed_at:number|null;version:number;state_since?:number|null};
export type Job={tenant:string;id:string;kind:string;bed:string;target:string|null;unit:string;status:string;owner:string|null;authority:string;patient:string|null;reason:string;version:number;created_at:number;updated_at:number;transport_mode?:string|null;isolation?:number;urgency?:string;picked_at?:number|null;delay_reason?:string|null;handoff_to?:string|null;canAct?:boolean;canDecide?:boolean;canReoffer?:boolean;canAssign?:boolean;place?:string;targetPlace?:string;ownerLabel?:string|null;note?:string|null};
type Message={tenant:string;id:string;bed:string;kind:string;source_version:number;observed_at:number;authority:string;hash:string;status:string;code:string|null;task:string|null;attempts:number;received_at:number};
type Incoming={id:string;bed:string;kind:'discharge.recorded'|'departure.confirmed'|'occupancy.confirmed'|'cancel'|'correction';sourceVersion:number;observedAt:number;authority:string;synthetic:true};
const db=()=>{const d=(globalThis as typeof globalThis&{__KLINORBIS_DB?:D1Database}).__KLINORBIS_DB;if(!d)throw new SecurityError(503,'Veritabanı kullanılamıyor.','DATABASE_UNAVAILABLE');return d;};
const q=(sql:string,...args:unknown[])=>db().prepare(sql).bind(...args);
async function rows<T>(sql:string,...args:unknown[]){return (await q(sql,...args).all<T>()).results;}
function fail(code:string,msg:string,status=409):never{throw new SecurityError(status,msg,code);}
const admin=(actor:RequestActor)=>actor.role==='operations_manager';
const OP_ROLES=['operations_manager','unit_manager','clinician','call_agent'];
export async function coordScope(actor:RequestActor,tenant:string){
 if(!['SIM-KURUM-A','SIM-KURUM-B'].includes(tenant))fail('TENANT_INVALID','Kurum bulunamadı.',404);
 const memberships=await rows<{tenant:string}>('SELECT tenant FROM simops_members WHERE email=?',actor.email);
 if(memberships.length){
  if(!memberships.some(m=>m.tenant===tenant))fail('TENANT_DENIED','Bu sentetik kurum için yetkiniz yok.',403);
  return;
 }
 if(tenant==='SIM-KURUM-A'&&OP_ROLES.includes(actor.role))return;
 fail('TENANT_DENIED','Bu sentetik kurum için yetkiniz yok.',403);
}
// staff_shifts satırları kurum kodunu facility_code alanında taşır; SIM-KURUM-* dışındaki kodlar ana kuruma (A) aittir.
const shiftTenant=(alias:string)=>`(${alias}facility_code=? OR (?='SIM-KURUM-A' AND ${alias}facility_code NOT LIKE 'SIM-KURUM-%'))`;
/** Kişi bu kurumda çalışıyor mu: üyelik satırı varsa o belirler, yoksa ana kurum (A) sayılır. */
async function staffInTenant(email:string,tenant:string){
 const own=await rows<{tenant:string}>('SELECT tenant FROM simops_members WHERE email=?',email);
 return {member:own.length?own.some(m=>m.tenant===tenant):tenant==='SIM-KURUM-A'};
}
async function writable(){if(await automationStopped(getDb()))fail('AUTOMATION_PAUSED','Acil durdurma etkin.');}
/** Personelin yanıtta kullanılan anahtarı; e-posta yerine seçim listelerinde kullanılır. */
const staffKey=async(email:string)=>(await sha256(`personel|${email}`)).slice(0,20);
/** Seçilen kişi e-posta ya da anahtarla gelir; anahtar yalnız bu kurumun ve birimin personelinde aranır. */
async function resolveStaff(value:unknown,tenant:string,unit:string){
 const raw=typeof value==='string'?value.trim().toLowerCase():'';
 if(!raw||raw.includes('@'))return raw;
 for(const email of new Set([...await coordUnitRecipients(tenant,unit),...await coordAdminRecipients(tenant)]))if(await staffKey(email)===raw)return email;
 return '';
}
function log(tenant:string,actor:RequestActor,action:string,resource:string){return q('INSERT INTO simops_log(tenant,actor,action,resource,at) VALUES(?,?,?,?,?)',tenant,actor.email,action,resource,Date.now());}
// A failed version assertion aborts the same D1 transaction, including every later side effect.
function guard(sql:string,args:unknown[]){const id=crypto.randomUUID();return [q('INSERT INTO simops_guard(id,ok) SELECT ?,CASE WHEN EXISTS ('+sql+') THEN 1 ELSE 0 END',id,...args),q('DELETE FROM simops_guard WHERE id=?',id)];}
async function batch(statements:D1PreparedStatement[]){try{return await db().batch(statements);}catch(e){const text=String(e)+' '+String((e as {cause?:unknown}).cause??'');if(/constraint|UNIQUE|CHECK/i.test(text))fail('CONFLICT','Kayıt değişti veya aynı yatak/iş başka işlemde. Yenileyip tekrar deneyin.');throw e;}}
async function staffLabel(email:string|null){return (email?(await q('SELECT display_label AS l FROM staff_accounts WHERE email=?',email).first<{l:string}>())?.l:null)??'başka bir personel';}
const clipNotif=(value:string,max:number)=>redactPII(value).maskedText.slice(0,max);
export async function coordUnitRecipients(tenant:string,unitCode:string,roles?:string[],exclude:string[]=[]){
 const skip=new Set(exclude.map(e=>e.toLowerCase()));
 return (await unitRecipients(getDb(),unitCode,roles??OP_ROLES,tenant)).filter(e=>!skip.has(e.toLowerCase()));
}
export async function coordAdminRecipients(tenant:string,exclude:string[]=[]){
 const skip=new Set(exclude.map(e=>e.toLowerCase()));
 return (await roleRecipients(getDb(),'operations_manager',tenant)).filter(e=>!skip.has(e.toLowerCase()));
}
function notifyStatements(recipients:string[],input:{kind:string;title:string;detail:string;path:string;key:string},now=Date.now()){
 const title=clipNotif(input.title,120),detail=clipNotif(input.detail,240),path=input.path.startsWith('/')?input.path.slice(0,120):'/inbox';
 return [...new Set(recipients)].map(email=>q('INSERT OR IGNORE INTO staff_notifications(email,kind,title,detail,path,dedupe_key,created_at) VALUES(?,?,?,?,?,?,?)',email,input.kind,title,detail,path,`${input.key}:${email}`.slice(0,200),now));
}
// K6: hazır yatak zamanla kendiliğinden düşmez. Hazırlık yalnız yeni bir olayla (dolu, iptal, düzeltme, engel) bozulur.
export function bedReady(b:Bed,now=Date.now()){return b.physical==='departed'&&b.hbys==='vacant'&&b.cleaning==='ready'&&!!b.technical&&!!b.staffed&&!b.review&&!!b.observed_at&&b.observed_at<=now+60000;}
/** K10: Excel'den yatak listesi (yalnız kurgusal kodlar). Var olan yataklar değiştirilmez; yalnız yeniler eklenir. */
export async function importCoordBeds(actor:RequestActor,tenant:string,text:unknown){await coordScope(actor,tenant);if(!admin(actor))fail('MANAGER_REQUIRED','Yatak listesini operasyon yöneticisi yükler.',403);await writable();
 const {rows:parsed,errors}=parseBedList(String(text??''));if(errors.length)fail('IMPORT_INVALID',errors.slice(0,5).join(' '),422);
 const existing=new Set((await rows<{id:string}>('SELECT id FROM simops_beds WHERE tenant=?',tenant)).map(r=>r.id));
 const fresh=parsed.filter(r=>!existing.has(r.id));
 await batch([...fresh.map(r=>q('INSERT OR IGNORE INTO simops_beds(tenant,id,campus,building,floor,unit,room) VALUES(?,?,?,?,?,?,?)',tenant,r.id,r.campus,r.building,r.floor,r.unit,r.room)),log(tenant,actor,'beds.import',`${fresh.length} yeni / ${parsed.length-fresh.length} zaten vardı`)]);
 return {added:fresh.length,skipped:parsed.length-fresh.length};
}
/** K9: yatış kararının VERİLDİĞİ zamanı kaydeder (içeriği değil). Acil personeli veya yönetici girer. */
export async function recordAdmission(actor:RequestActor,tenant:string,raw:Record<string,unknown>){await coordScope(actor,tenant);await writable();
 if(!admin(actor)&&!(['unit_manager','clinician','call_agent'].includes(actor.role)))fail('WRITER_REQUIRED','Yatış zamanını acil personeli kaydeder.',403);
 const patient=String(raw.patient??'').toUpperCase(),unit=String(raw.targetUnit??'').toUpperCase(),arrived=Number(raw.arrivedAt),decided=Number(raw.decidedAt),now=Date.now();
 if(!/^HST-SIM-\d{3}$/.test(patient))fail('SYNTHETIC_REQUIRED','Yalnız kurgusal hasta kodu (HST-SIM-001) kabul edilir.',422);
 if(!/^[A-Z]{2,6}$/.test(unit))fail('INVALID_UNIT','Hedef birim kodu gerekli.',422);
 if(!Number.isSafeInteger(arrived)||!Number.isSafeInteger(decided)||arrived>decided||decided>now+60000||arrived<now-3*86400000)fail('INVALID_TIME','Geliş zamanı karar zamanından önce olmalı; ileri tarih girilemez.',422);
 const open=await q('SELECT id FROM simops_admissions WHERE tenant=? AND patient=? AND placed_at IS NULL',tenant,patient).first<{id:string}>();if(open)fail('ALREADY_OPEN','Bu hasta için açık bir yatış sayacı var.',409);
 const id=`SIM-YTS-${crypto.randomUUID().slice(0,8).toUpperCase()}`;
 await batch([...guard('SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM simops_admissions WHERE tenant=? AND patient=? AND placed_at IS NULL)',[tenant,patient]),q('INSERT INTO simops_admissions(tenant,id,patient,target_unit,arrived_at,decided_at,recorded_by) VALUES(?,?,?,?,?,?,?)',tenant,id,patient,unit,arrived,decided,actor.email),log(tenant,actor,'admission.decided',id)]);return {id};
}
/** K9: hasta serviste yatağına yerleşti → sayaç durur. */
export async function placeAdmission(actor:RequestActor,tenant:string,id:string,version:number){await coordScope(actor,tenant);await writable();
 if(!admin(actor)&&!(['unit_manager','clinician','call_agent'].includes(actor.role)))fail('WRITER_REQUIRED','Yetki yok.',403);
 // Birim ayrımı (sunucuda): sayacı yönetici, hedef birimin üyesi veya yatışı kaydeden kişi kapatır; başkası için kayıt "bulunamadı" görünür.
 const row=await q('SELECT target_unit,recorded_by FROM simops_admissions WHERE tenant=? AND id=?',tenant,id).first<{target_unit:string;recorded_by:string}>();
 if(!row||!(admin(actor)||actor.unitCodes.includes(row.target_unit)||row.recorded_by===actor.email))fail('NOT_FOUND','Yatış kaydı bulunamadı.',404);
 const res=await batch([...guard('SELECT 1 FROM simops_admissions WHERE tenant=? AND id=? AND version=? AND placed_at IS NULL',[tenant,id,version]),q('UPDATE simops_admissions SET placed_at=?,version=version+1 WHERE tenant=? AND id=?',Date.now(),tenant,id),log(tenant,actor,'admission.placed',id)]);void res;return {id};
}
export async function initCoord(actor:RequestActor){
 if(!admin(actor))fail('MANAGER_REQUIRED','Kurulumu operasyon yöneticisi yapar.',403);await writable();
 const tenant='SIM-KURUM-A',statements=[q('INSERT OR IGNORE INTO simops_members(tenant,email) VALUES(?,?)',tenant,actor.email)];
 for(let i=1;i<=8;i++)statements.push(q('INSERT OR IGNORE INTO simops_beds(tenant,id,campus,building,floor,unit,room) VALUES(?,?,?,?,?,?,?)',tenant,`YTK-SIM-${String(i).padStart(3,'0')}`,i<=4?'Örnek Kampüs A':'Örnek Kampüs B','Örnek Bina 1','Kat 1','YTK',`ODA-SIM-${i}`));
 for(const unit of ['CTM','ULS','YTK'])statements.push(q('INSERT OR IGNORE INTO simops_duty(tenant,email,unit,starts_at,ends_at,available) VALUES(?,?,?,?,?,1)',tenant,actor.email,unit,Date.now(),Date.now()+8*3600000));
 statements.push(log(tenant,actor,'simulation.init','hospital'));await batch(statements);return {tenant};
}
export async function coordView(actor:RequestActor,tenant:string){
 await coordScope(actor,tenant);
 const beds=await rows<Bed>('SELECT * FROM simops_beds WHERE tenant=? ORDER BY id',tenant);
 const canPlanDuty=admin(actor)||actor.role==='unit_manager';
 const allUnitRows=admin(actor)?await rows<{code:string}>('SELECT code FROM hospital_units WHERE active=1 ORDER BY code').catch(()=>[]):[];
 const dutyUnits=admin(actor)?[...new Set([...allUnitRows.map(u=>u.code),...beds.map(b=>b.unit),'CTM','ULS','YTK'])].sort():actor.role==='unit_manager'?[...actor.unitCodes]:[];
 if(!beds.length){
  return {initialized:false,label:COORD_LABEL,admissions:[],turnaround:null,realConnection:'Kapalı',canManage:admin(actor),canPlanDuty,dutyUnits,me:actor.email,canInspect:['operations_manager','unit_manager'].includes(actor.role),beds:[],reservations:[],jobs:[],transferDecisions:[],transferTargets:[],canTransfer:false,duty:[],messages:[],audit:[],serverNow:Date.now()};
 }
 const unitCodes=actor.unitCodes;
 const canSeeAllBeds=admin(actor)||unitCodes.includes('YTK');
 const visibleBeds=beds.filter(b=>canSeeAllBeds||unitCodes.includes(b.unit));
 const visibleBedIds=visibleBeds.map(b=>b.id);
 const scope=admin(actor)?'':' AND unit IN ('+(unitCodes.map(()=>'?').join(',')||'NULL')+')';
 const bindings=admin(actor)?[tenant]:[tenant,...unitCodes];
 const open=await rows<Job>("SELECT * FROM simops_jobs WHERE tenant=?"+scope+" AND status NOT IN ('done','cancelled') ORDER BY created_at DESC, id",...bindings);
 const closed=await rows<Job>("SELECT * FROM simops_jobs WHERE tenant=?"+scope+" AND status IN ('done','cancelled') ORDER BY created_at DESC, id LIMIT 200",...bindings);
 // Hedef birim, kendisine teklif edilen transferi görür (taşıma birimi üyesi olmasa da).
 const offers=admin(actor)||!unitCodes.length?[]:await rows<Job>("SELECT j.* FROM simops_jobs j JOIN simops_beds b ON b.tenant=j.tenant AND b.id=j.target WHERE j.tenant=? AND j.kind='transport' AND j.status='offered' AND b.unit IN ("+unitCodes.map(()=>'?').join(',')+")",tenant,...unitCodes);
 for(const offer of offers)if(!open.some(job=>job.id===offer.id))open.push(offer);
 // B-1: servis kendi yatağındaki işleri salt okur izler (canAct: false).
 if(!admin(actor)&&visibleBedIds.length){
  const ids=JSON.stringify(visibleBedIds);
  const bedOpen=await rows<Job>("SELECT * FROM simops_jobs WHERE tenant=? AND (bed IN (SELECT value FROM json_each(?)) OR target IN (SELECT value FROM json_each(?))) AND status NOT IN ('done','cancelled') ORDER BY created_at DESC, id",tenant,ids,ids);
  for(const bj of bedOpen)if(!open.some(job=>job.id===bj.id))open.push(bj);
 }
 const now=Date.now();
 // B-7 (UT 6): İşlerim üzerinden açılan hasta/numune taşıma talepleri /tasima ekranında aynı iş olarak görünür.
 if(admin(actor)||unitCodes.includes('ULS')){
  const reqRows=await rows<{ref:string;type_code:string;location:string|null;target_location:string|null;note:string|null;requester_email:string;created_at:number;task_status:string;assigned_user:string|null;updated_at:number}>(
   "SELECT r.task_reference AS ref,r.type_code,r.location,r.target_location,r.note,r.requester_email,r.created_at,t.status AS task_status,t.assigned_user,t.updated_at FROM service_requests r JOIN operational_tasks t ON t.reference=r.task_reference WHERE r.institution=? AND r.unit_code='ULS' AND r.status='open' AND t.status NOT IN ('completed','cancelled') ORDER BY r.created_at DESC LIMIT 100",tenant
  ).catch(()=>[]);
  for(const rr of reqRows){
   if(open.some(j=>j.id===rr.ref))continue;
   const mappedStatus=rr.task_status==='in_progress'?'active':rr.task_status==='accepted'?'accepted':'queued';
   open.push({
    tenant,id:rr.ref,kind:'transport',bed:rr.location||'Birim',target:rr.target_location||'Hedef birim',unit:'ULS',
    status:mappedStatus,owner:rr.assigned_user,authority:rr.requester_email,patient:null,
    reason:'WAIT_ACCEPT',note:rr.note,version:1,created_at:Number(rr.created_at)||now,updated_at:Number(rr.updated_at)||now,
    transport_mode:rr.type_code==='numune-tasima'?'numune':null,isolation:0,canAct:true,
   });
  }
 }
 const visibleTransfers=open.filter(job=>job.kind==='transport').map(job=>job.id);
 const transferDecisions=visibleTransfers.length?await rows<{job:string;round:number;decision:string;target:string;reason:string|null;at:number}>("SELECT job,round,decision,target,reason,at FROM simops_transfer_decisions WHERE tenant=? AND job IN (SELECT value FROM json_each(?)) ORDER BY job,round,at",tenant,JSON.stringify(visibleTransfers)):[];
 const bedOf=new Map(beds.map(b=>[b.id,b]));
 const offerBy=new Map((visibleTransfers.length?await rows<{job:string;actor:string}>("SELECT job,actor FROM simops_transfer_decisions WHERE tenant=? AND decision='offered' AND job IN (SELECT value FROM json_each(?)) ORDER BY round,at",tenant,JSON.stringify(visibleTransfers)):[]).map(d=>[d.job,d.actor]));
 const labelOf=new Map((await rows<{email:string;label:string}>('SELECT email,display_label AS label FROM staff_accounts WHERE email IN (SELECT value FROM json_each(?))',JSON.stringify([...new Set([...open,...closed].flatMap(j=>j.owner?[j.owner]:[]))]))).map(r=>[r.email,r.label]));
 const hide=(email:string|null)=>!email||email===actor.email||canPlanDuty?email:'personel';
 const jobs=[...open,...closed].map(job=>{
  const canAct=admin(actor)||unitCodes.includes(job.unit);
  const expired=job.kind==='transport'&&!job.id.startsWith('TSK-')&&HOLD_STATUSES.includes(job.status)&&job.created_at<=now-TRANSPORT_HOLD_MS;
  const from=bedOf.get(job.bed),to=job.target?bedOf.get(job.target):undefined,offer=offerBy.get(job.id);
  // Düğmeler yalnız sunucunun kabul edeceği kişiye gösterilir; kural decideTransfer/reofferTransfer/assignCoordJob ile aynıdır.
  const extra={canAct,ownerLabel:job.owner?labelOf.get(job.owner)??'Personel':null,owner:hide(job.owner),handoff_to:hide(job.handoff_to??null),authority:admin(actor)?job.authority:'',...(from?{place:`${from.floor} · Oda ${from.room} · ${from.unit}`}:{}),...(to?{targetPlace:`${to.floor} · Oda ${to.room} · ${to.unit}`}:{}),
   canDecide:job.kind==='transport'&&job.status==='offered'&&!!to&&targetAuthority(actor,to.unit)&&offer!==actor.email,
   canReoffer:job.kind==='transport'&&job.status==='declined'&&!!from&&['operations_manager','unit_manager','clinician'].includes(actor.role)&&(admin(actor)||unitCodes.includes(from.unit)),
   canAssign:job.status==='queued'&&!job.id.startsWith('TSK-')&&(admin(actor)||(actor.role==='unit_manager'&&unitCodes.includes(job.unit)))};
  return expired?{...job,...extra,status:'expired',reason:'RESERVATION_EXPIRED',canDecide:false,canReoffer:false,canAssign:false}:{...job,...extra};
 });
 const messages=admin(actor)?await rows<Message>('SELECT * FROM simops_messages WHERE tenant=? ORDER BY received_at DESC LIMIT 100',tenant):[];
 const reservations=await rows<{bed:string;job:string}>("SELECT r.bed,r.job FROM simops_reservations r JOIN simops_jobs j ON j.tenant=r.tenant AND j.id=r.job WHERE r.tenant=? AND (j.status='active' OR (j.status IN ('offered','queued','accepted') AND j.created_at>?))",tenant,Date.now()-TRANSPORT_HOLD_MS);
 const last=messages.filter(m=>m.status==='processed').reduce((a,m)=>Math.max(a,m.observed_at),0);
 // Birim ayrımı: yönetici tümünü; diğerleri yalnız kendi birimine gelen veya kendi kaydettiği yatışları görür.
 const admScope=admin(actor)?'':' AND (recorded_by=?'+(actor.unitCodes.length?' OR target_unit IN ('+actor.unitCodes.map(()=>'?').join(',')+')':'')+')';
 const admissions=await rows('SELECT id,patient,target_unit,arrived_at,decided_at,placed_at,version FROM simops_admissions WHERE tenant=? AND (placed_at IS NULL OR placed_at>?)'+admScope+' ORDER BY decided_at',tenant,Date.now()-12*3600000,...(admin(actor)?[]:[actor.email,...actor.unitCodes])).catch(()=>[]);
 // K1: yatak dönüş süresi segmentleri (son 7 gün, tamamlanan temizlikler; yönetici ve birim sorumlusu görür).
 let turn=null as ReturnType<typeof turnaround>|null;
 if(['operations_manager','unit_manager'].includes(actor.role)||admin(actor)){
  const since=Date.now()-7*86400000;
  const cj=await rows<{id:string;created_at:number}>("SELECT id,created_at FROM simops_jobs WHERE tenant=? AND kind='cleaning' AND created_at>? ORDER BY created_at DESC LIMIT 300",tenant,since).catch(()=>[]);
  const ev=cj.length?await rows<{resource:string;action:string;at:number}>("SELECT resource,action,min(at) at FROM simops_log WHERE tenant=? AND action IN ('job.accept','job.start','job.complete','job.inspect') AND at>? GROUP BY resource,action",tenant,since).catch(()=>[]):[];
  const by=new Map(cj.map(j=>[j.id,{created:j.created_at} as Record<string,number>]));for(const e of ev){const t=by.get(e.resource);if(t)t[e.action]=e.at;}
  turn=turnaround([...by.values()]);
 }
 // B-2: vardiya görünümü (simops_duty + staff_shifts tek kuralda birleşir; birim kapsamıyla süzülür).
 const dutyMap=new Map<string,{email:string;unit:string;starts_at:number;ends_at:number;available:number}>();
 const dutyWhere=admin(actor)?'':' AND unit IN ('+(unitCodes.map(()=>'?').join(',')||'NULL')+')';
 const dutyRows=await rows<{email:string;unit:string;starts_at:number;ends_at:number;available:number}>('SELECT email,unit,starts_at,ends_at,available FROM simops_duty WHERE tenant=?'+dutyWhere,tenant,...(admin(actor)?[]:unitCodes));
 for(const d of dutyRows)dutyMap.set(`${d.email}:${d.unit}`,d);
 const shiftWhere=admin(actor)?'':' AND unit_code IN ('+(unitCodes.map(()=>'?').join(',')||'NULL')+')';
 const staffShiftRows=await rows<{staff_email:string;unit_code:string;started_at:number;ends_at:number;status:string}>('SELECT staff_email,unit_code,started_at,ends_at,status FROM staff_shifts WHERE staff_email IS NOT NULL AND '+shiftTenant('')+shiftWhere,tenant,tenant,...(admin(actor)?[]:unitCodes)).catch(()=>[]);
 for(const s of staffShiftRows){
  const key=`${s.staff_email}:${s.unit_code}`;
  if(!dutyMap.has(key))dutyMap.set(key,{email:s.staff_email,unit:s.unit_code,starts_at:s.started_at,ends_at:s.ends_at,available:s.status==='active'?1:0});
 }
 const dutyLabel=new Map((await rows<{email:string;label:string}>('SELECT email,display_label AS label FROM staff_accounts WHERE email IN (SELECT value FROM json_each(?))',JSON.stringify([...new Set([...dutyMap.values()].map(d=>d.email))]))).map(r=>[r.email,r.label]));
 // Transfer isteyebilen personel, başka birimlerin yalnız HAZIR yataklarını görür (kod, birim, oda); doluluk ayrıntısı verilmez.
 const canTransfer=['operations_manager','unit_manager','clinician'].includes(actor.role);
 const transferTargets=canTransfer?beds.filter(b=>bedReady(b)&&!reservations.some(r=>r.bed===b.id)).map(b=>({id:b.id,unit:b.unit,room:b.room,floor:b.floor})):[];
 // Başkasının e-postası yalnız o birimin vardiyasını planlayan kişiye gider; diğerleri ad ve anahtar görür.
 const planner=(unit:string)=>admin(actor)||(actor.role==='unit_manager'&&unitCodes.includes(unit));
 const duty=(await Promise.all([...dutyMap.values()].map(async d=>({...d,key:await staffKey(d.email),label:dutyLabel.get(d.email)??'Personel',email:d.email===actor.email||planner(d.unit)?d.email:''})))) .sort((a,b)=>a.unit.localeCompare(b.unit)||a.label.localeCompare(b.label,'tr'));
 return {initialized:true,label:COORD_LABEL,admissions,turnaround:turn,realConnection:'Kapalı',source:'Sentetik HBYS simülatörü; gerçek üretici bağlantısı yok',canManage:admin(actor),canPlanDuty,dutyUnits,me:actor.email,canInspect:['operations_manager','unit_manager'].includes(actor.role),beds:visibleBeds.map(b=>({...b,ready:bedReady(b)&&!reservations.some(r=>r.bed===b.id),stale:!b.observed_at,reserved:reservations.some(r=>r.bed===b.id)})),reservations,jobs,transferDecisions,rules:await coordRules(getDb(),tenant),summary:(await bedSummary(getDb(),tenant,canSeeAllBeds?null:unitCodes)).total,transferTargets,canTransfer,duty,messages,lastSuccessfulData:last||null,receivedCount:messages.length,quarantine:messages.filter(m=>m.status==='quarantine').length,review:messages.filter(m=>m.status==='review').length,audit:admin(actor)?await rows('SELECT action,resource,at FROM simops_log WHERE tenant=? ORDER BY id DESC LIMIT 100',tenant):[],serverNow:Date.now()};
}
export function validateIncoming(raw:unknown):Incoming{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))fail('INVALID_EVENT','Olay nesne olmalıdır.',422);
 const b=raw as Record<string,unknown>,allowed=['id','bed','kind','sourceVersion','observedAt','authority','synthetic'];
 if(Object.keys(b).some(k=>!allowed.includes(k)))fail('FIELD_NOT_ALLOWED','İzin verilmeyen alan: ham HBYS veya kişisel veri kabul edilmez.',422);
 if(b.synthetic!==true)fail('REAL_DATA_DISABLED','Gerçek verili HBYS bağlantısı kapalı.',403);
 if(typeof b.id!=='string'||!/^SIM-EVT-[A-Z0-9-]{1,60}$/.test(b.id)||typeof b.bed!=='string'||!BED_ID.test(b.bed)||typeof b.authority!=='string'||!/^YTKL-SIM-[A-Z0-9-]{1,40}$/.test(b.authority))fail('SYNTHETIC_REQUIRED','Yalnız kurgusal olay, yatak ve yetki kodu kabul edilir.',422);
 if(!['discharge.recorded','departure.confirmed','occupancy.confirmed','cancel','correction'].includes(String(b.kind)))fail('UNKNOWN_EVENT','Olay eşlemesi bulunamadı.',422);
 if(!Number.isSafeInteger(b.sourceVersion)||Number(b.sourceVersion)<1||!Number.isSafeInteger(b.observedAt)||Number(b.observedAt)>Date.now()+60000||Number(b.observedAt)<Date.now()-30*86400000)fail('INVALID_SOURCE_TIME','Kaynak sürümü veya zamanı geçersiz.',422);
 return b as Incoming;
}
/** Yatak bu işlemle hazır olduysa ve hedef birimde bekleyen yatış varsa birimi haberdar eder (öneri; sıralama yok). */
async function readyNotice(tenant:string,bed:Bed,now:number){
 if(!bedReady(bed,now)||await q('SELECT 1 FROM simops_reservations WHERE tenant=? AND bed=?',tenant,bed.id).first())return [];
 if(!await q('SELECT id FROM simops_admissions WHERE tenant=? AND placed_at IS NULL AND target_unit=? LIMIT 1',tenant,bed.unit).first())return [];
 const to=[...await coordUnitRecipients(tenant,bed.unit),...await coordUnitRecipients(tenant,'YTK')];
 return notifyStatements(to,{kind:'bed_ready',title:'Hazır yatak önerisi',detail:`${bed.id} (${bed.unit}) hazır; bekleyen yatış için uygun yatak mevcut (sıralama yapılmaz).`,path:'/yatak',key:`simops:ready:${tenant}:${bed.id}:v${bed.version}`},now);
}
async function processMessage(actor:RequestActor,tenant:string,m:Message,retry=false,extra:D1PreparedStatement[]=[]){
 const {statements,...result}=await messageParts(actor,tenant,m,retry,extra);
 if(statements.length)await batch(statements);
 return result;
}
async function messageParts(actor:RequestActor,tenant:string,m:Message,retry=false,extra:D1PreparedStatement[]=[]){
 const b=await q('SELECT * FROM simops_beds WHERE tenant=? AND id=?',tenant,m.bed).first<Bed>();
 if(!b){await q("UPDATE simops_messages SET status='quarantine',code='BED_MAPPING_MISSING',attempts=attempts+? WHERE tenant=? AND id=?",retry?1:0,tenant,m.id).run();return {status:'quarantine',code:'BED_MAPPING_MISSING',task:null as string|null,id:m.id,statements:[] as D1PreparedStatement[]};}
 const g=guard('SELECT 1 FROM simops_messages WHERE tenant=? AND id=? AND status=? AND attempts=?',[tenant,m.id,m.status,m.attempts]);
 let status='processed',code='OK',task:string|null=null;const statements:D1PreparedStatement[]=[...g,...extra,...guard('SELECT 1 FROM simops_beds WHERE tenant=? AND id=? AND version=?',[tenant,b.id,b.version])];
 if(m.source_version<=b.source_version){status='stale';code='OUT_OF_ORDER';}
 else if(m.observed_at<(b.observed_at??0)){status='review';code='SOURCE_TIME_REGRESSION';statements.push(q('UPDATE simops_beds SET review=1,version=version+1 WHERE tenant=? AND id=?',tenant,b.id));}
 else{
  const cancelled=m.kind==='cancel'||m.kind==='correction';
  if(cancelled){status='review';code='SOURCE_REVIEW_REQUIRED';task=`SIM-REV-${crypto.randomUUID().slice(0,8)}`;
   statements.push(q("UPDATE simops_beds SET review=1,source_version=?,observed_at=?,version=version+1 WHERE tenant=? AND id=?",m.source_version,m.observed_at,tenant,b.id));
   statements.push(q("INSERT INTO simops_jobs(tenant,id,kind,bed,unit,authority,reason,created_at,updated_at) VALUES(?,?,'review',?,'YTK',?,'SOURCE_CORRECTION',?,?)",tenant,task,b.id,m.authority,Date.now(),Date.now()));
  }else{
   const departure=m.kind==='departure.confirmed',occupied=m.kind==='occupancy.confirmed';
   const matchesPhysical=(occupied&&b.physical==='occupied')||(departure&&b.physical==='departed');
   // Yalnız transfer tesliminin açtığı inceleme (hbys='unknown', açık inceleme işi yok) eşleşen olayla kendiliğinden kapanır.
   // Kaynak iptali/düzeltmesinin açtığı incelemeyi insan mutabakatı kapatır.
   const humanReview=await q("SELECT 1 FROM simops_jobs WHERE tenant=? AND bed=? AND kind='review' AND status NOT IN('done','cancelled')",tenant,b.id).first();
   const confirmsTransfer=!!b.review&&matchesPhysical&&b.hbys==='unknown'&&!humanReview;
   const nextReview=confirmsTransfer?0:b.review;
   // Teslimde temizlik işi zaten açıldı; gecikmeli HBYS onayı ikinci bir temizlik işi üretmez, biten temizliği geri almaz.
   const keepCleaning=departure&&b.physical==='departed'&&b.hbys==='unknown'&&b.cleaning!=='dirty';
   statements.push(q('UPDATE simops_beds SET hbys=?,physical=?,cleaning=?,review=?,source_version=?,observed_at=?,version=version+1 WHERE tenant=? AND id=?',occupied?'occupied':departure?'vacant':b.hbys,departure?'departed':occupied?'occupied':b.physical,keepCleaning?b.cleaning:departure?'queued':occupied?'dirty':b.cleaning,nextReview,m.source_version,m.observed_at,tenant,b.id));
   if(b.review&&nextReview===0){
    statements.push(log(tenant,actor,'bed.review.auto-closed',b.id));
    if(departure)statements.push(...await readyNotice(tenant,{...b,hbys:'vacant',review:0,observed_at:m.observed_at},Date.now()));
   }
   if(departure&&!keepCleaning){const open=await q("SELECT id FROM simops_jobs WHERE tenant=? AND bed=? AND kind='cleaning' AND status NOT IN('done','cancelled')",tenant,b.id).first<{id:string}>();task=open?.id??`SIM-CLN-${crypto.randomUUID().slice(0,8)}`;
    if(!open){
     const now=Date.now();
     statements.push(q("INSERT INTO simops_jobs(tenant,id,kind,bed,unit,authority,created_at,updated_at) VALUES(?,?,'cleaning',?,'CTM',?,?,?)",tenant,task,b.id,m.authority,now,now));
     statements.push(...notifyStatements(await coordUnitRecipients(tenant,'CTM'),{kind:'cleaning',title:'Yeni yatak temizlik görevi',detail:`${b.id} (${b.unit}) temizlik bekliyor · ${task}`,path:`/temizlik?yatak=${b.id}`,key:`simops:clean:${tenant}:${task}`},now));
    }
   }
  }
 }
 statements.push(q('UPDATE simops_messages SET status=?,code=?,task=?,attempts=attempts+? WHERE tenant=? AND id=?',status,code,task,retry?1:0,tenant,m.id),log(tenant,actor,retry?'event.retry':'event.processed',m.id));return {status,code,task,id:m.id,statements};
}
export async function ingestCoord(actor:RequestActor,tenant:string,raw:unknown){await coordScope(actor,tenant);if(!admin(actor))fail('MANAGER_REQUIRED','Sentetik olayları operasyon yöneticisi başlatır.',403);await writable();const b=validateIncoming(raw),hash=await sha256(JSON.stringify([b.id,b.bed,b.kind,b.sourceVersion,b.observedAt,b.authority,b.synthetic]));
 const old=await q('SELECT * FROM simops_messages WHERE tenant=? AND id=?',tenant,b.id).first<Message>();
 if(old){if(old.hash!==hash)fail('EVENT_ID_REUSED','Aynı olay kimliği farklı içerikle kullanılamaz.');return {id:old.id,status:old.status,task:old.task,duplicate:true};}
 try{await q("INSERT INTO simops_messages(tenant,id,bed,kind,source_version,observed_at,authority,hash,status,received_at,code) VALUES(?,?,?,?,?,?,?,?,'quarantine',?,'PENDING')",tenant,b.id,b.bed,b.kind,b.sourceVersion,b.observedAt,b.authority,hash,Date.now()).run();}catch{fail('CONFLICT','Aynı olay işleniyor; yeniden deneyin.');}
 const m=await q('SELECT * FROM simops_messages WHERE tenant=? AND id=?',tenant,b.id).first<Message>();return processMessage(actor,tenant,m!);
}
/** K6: yatak panosundaki "Hasta ayrıldı" düğmesi. Birim personeli kendi biriminin dolu yatağında kullanır.
 * Aynı olay hattından (kurgusal "fiziksel ayrılış doğrulandı") geçer: yatak boşalır ve temizlik işi kendiliğinden açılır. */
export async function markDeparted(actor:RequestActor,tenant:string,bedId:string,version:number){await coordScope(actor,tenant);await writable();
 const b=await q('SELECT * FROM simops_beds WHERE tenant=? AND id=?',tenant,bedId).first<Bed>();if(!b)fail('NOT_FOUND','Yatak bulunamadı.',404);
 if(!admin(actor)&&!(['unit_manager','clinician','call_agent'].includes(actor.role)&&actor.unitCodes.includes(b!.unit)))fail('UNIT_REQUIRED','Bu yatağın birimindeki personel kullanabilir.',403);
 if(b!.version!==version)fail('CONFLICT','Yatak değişti; ekranı yenileyin.');
 if(b!.physical!=='occupied'&&b!.hbys!=='occupied')fail('NOT_OCCUPIED','Yatak dolu görünmüyor.',409);
 const id=`SIM-EVT-AYR-${crypto.randomUUID().slice(0,12).toUpperCase()}`,now=Date.now();
 const hash=await sha256(JSON.stringify([id,b!.id,'departure.confirmed',b!.source_version+1,now,'YTKL-SIM-PERSONEL',true]));
 await q("INSERT INTO simops_messages(tenant,id,bed,kind,source_version,observed_at,authority,hash,status,received_at,code) VALUES(?,?,?,'departure.confirmed',?,?,'YTKL-SIM-PERSONEL',?,'quarantine',?,'PENDING')",tenant,id,b!.id,b!.source_version+1,now,hash,now).run();
 const m=await q('SELECT * FROM simops_messages WHERE tenant=? AND id=?',tenant,id).first<Message>();
 return processMessage(actor,tenant,m!,false,[log(tenant,actor,'bed.departed',b!.id)]);
}
/** Personelin doğruladığı yatak olayı (ayrılış veya yerleşme) için ifadeler: hasta akışı adımıyla aynı işlemde yazılır.
 *  Yatak panosundaki "Hasta ayrıldı" ile aynı olay hattını kullanır; temizlik işi ve bildirimi buradan açılır. */
export async function staffBedEventParts(actor:RequestActor,tenant:string,bed:Bed,kind:'departure.confirmed'|'occupancy.confirmed',now:number){
 const id=`SIM-EVT-${kind==='departure.confirmed'?'AYR':'YRL'}-${crypto.randomUUID().slice(0,12).toUpperCase()}`,version=bed.source_version+1;
 const hash=await sha256(JSON.stringify([id,bed.id,kind,version,now,'YTKL-SIM-PERSONEL',true]));
 const m:Message={tenant,id,bed:bed.id,kind,source_version:version,observed_at:now,authority:'YTKL-SIM-PERSONEL',hash,status:'quarantine',code:'PENDING',task:null,attempts:1,received_at:now};
 const {statements}=await messageParts(actor,tenant,m);
 return [q("INSERT INTO simops_messages(tenant,id,bed,kind,source_version,observed_at,authority,hash,status,received_at,code) VALUES(?,?,?,?,?,?,?,?,'quarantine',?,'PENDING')",tenant,id,bed.id,kind,version,now,m.authority,hash,now),...statements];
}
export async function bedOf(tenant:string,id:string){return q('SELECT * FROM simops_beds WHERE tenant=? AND id=?',tenant,id).first<Bed>();}
/** Yetkili birimin şu an yeni hasta alabilecek yatakları (hazır ve ayrılmamış). */
export async function readyBedsOf(tenant:string,unit:string){
 const now=Date.now(),held=new Set((await rows<{bed:string}>("SELECT r.bed FROM simops_reservations r JOIN simops_jobs j ON j.tenant=r.tenant AND j.id=r.job WHERE r.tenant=? AND (j.status='active' OR (j.status IN ('offered','queued','accepted') AND j.created_at>?))",tenant,now-TRANSPORT_HOLD_MS)).map(r=>r.bed));
 return (await rows<Bed>('SELECT * FROM simops_beds WHERE tenant=? AND unit=? ORDER BY id',tenant,unit)).filter(b=>bedReady(b,now)&&!held.has(b.id));
}
export async function retryCoord(actor:RequestActor,tenant:string,id:string){await coordScope(actor,tenant);if(!admin(actor))fail('MANAGER_REQUIRED','Yeniden deneme yetkisi yok.',403);await writable();const m=await q('SELECT * FROM simops_messages WHERE tenant=? AND id=?',tenant,id).first<Message>();if(!m||m.status!=='quarantine')fail('RETRY_UNAVAILABLE','Yalnız karantinadaki olay yeniden denenebilir.');if(m.attempts>=5)fail('RETRY_LIMIT','En fazla beş deneme; eşleme teknik yönetici tarafından incelenmeli.');return processMessage(actor,tenant,m,true);}
export async function transitionCoord(actor:RequestActor,tenant:string,id:string,version:number,action:string,confirmation?:unknown){await coordScope(actor,tenant);await writable();
 if(id.startsWith('TSK-')){
  if(!admin(actor)&&!actor.unitCodes.includes('ULS'))fail('UNIT_DENIED','Bu birimin görevi değil.',403);
  if(['privacy_officer','security_officer'].includes(actor.role))fail('WRITER_REQUIRED','Operasyon yazma yetkisi yok.',403);
  const reqTask=await q("SELECT r.reference AS req_ref,r.target_location,t.reference,t.status,t.assigned_user FROM service_requests r JOIN operational_tasks t ON t.reference=r.task_reference WHERE r.task_reference=? AND r.institution=? AND r.unit_code='ULS' AND r.status='open'",id,tenant).first<{req_ref:string;target_location:string|null;reference:string;status:string;assigned_user:string|null}>();
  if(!reqTask)fail('NOT_FOUND','Görev bulunamadı.',404);
  if(reqTask.assigned_user&&reqTask.assigned_user!==actor.email)fail('OWNER_REQUIRED',`Bu görevi ${await staffLabel(reqTask.assigned_user)} aldı.`);
  const db0=getDb();
  if(action==='accept'){
   if(reqTask.status!=='queued')fail('INVALID_TRANSITION','Bu adım sırası geçersiz.');
   await acceptTask(db0,actor,id);return {id,status:'accepted'};
  }
  if(action==='start'){
   if(reqTask.status!=='accepted')fail('INVALID_TRANSITION','Bu adım sırası geçersiz.');
   await startTask(db0,actor,id);return {id,status:'active'};
  }
  if(action==='deliver'){
   if(reqTask.status!=='in_progress')fail('INVALID_TRANSITION','Bu adım sırası geçersiz.');
   const c=confirmation as Record<string,unknown>|undefined;
   const expectedTarget=reqTask.target_location||'Hedef birim';
   if(!c||c.target!==expectedTarget||c.twoIdentifiersVerified!==true||c.receiverConfirmed!==true||typeof c.receiver!=='string'||!/^PRS-SIM-[A-Z0-9-]{1,30}$/.test(c.receiver))fail('DELIVERY_CONFIRMATION','Doğru hedef, iki kimlik unsurunun kurum prosedürüyle doğrulanması ve alıcı teslim onayı gerekli.',422);
   // Tek teslim yolu: görev, talep, talep edenin bildirimi ve denetim kaydı birlikte yazılır.
   await completeRequestTask(db0,actor,id,new Date(),`teslim alan ${c.receiver}; iki kimlik unsuru doğrulandı`);
   return {id,status:'done'};
  }
  fail('INVALID_TRANSITION','Bu adım sırası geçersiz.',400);
 }
 const j=await q('SELECT * FROM simops_jobs WHERE tenant=? AND id=?',tenant,id).first<Job>();if(!j)fail('NOT_FOUND','Görev bulunamadı.',404);if(!admin(actor)&&!actor.unitCodes.includes(j.unit))fail('UNIT_DENIED','Bu birimin görevi değil.',403);if(['privacy_officer','security_officer'].includes(actor.role))fail('WRITER_REQUIRED','Operasyon yazma yetkisi yok.',403);
 if(j.version!==version)fail('CONFLICT',j.owner&&j.owner!==actor.email?`Bu görevi ${await staffLabel(j.owner)} aldı; liste yenilendi.`:'Görev başka işlemle değişti.');if(j.owner&&j.owner!==actor.email&&!['inspect','rework','cancel','handoff.accept'].includes(action))fail('OWNER_REQUIRED',`Bu görevi ${await staffLabel(j.owner)} aldı.`);
 const steps:Record<string,Record<string,string>>={cleaning:{accept:'accepted',start:'active',complete:'check',inspect:'done',rework:'active'},transport:{accept:'accepted',start:'active',deliver:'done'}};
 const prior:Record<string,string[]>={accept:['queued'],start:['accepted'],complete:['active'],inspect:['check'],rework:['check'],deliver:['active']};const kindSteps=Object.hasOwn(steps,j.kind)?steps[j.kind]:undefined;if(!kindSteps||!Object.hasOwn(kindSteps,action)||!Object.hasOwn(prior,action))fail('INVALID_TRANSITION','Bu adım sırası geçersiz.',400);const next=kindSteps![action];if(!prior[action].includes(j.status))fail('INVALID_TRANSITION','Bu adım sırası geçersiz.');
 const beforeTransport = j.kind==='transport' && (action==='accept'||action==='start');
 if(beforeTransport && j.created_at<=Date.now()-TRANSPORT_HOLD_MS)fail('RESERVATION_EXPIRED','Yatak ayırma süresi doldu. Yeni transfer talebi açın.');
 if((action==='inspect'||action==='rework')&&(!['operations_manager','unit_manager'].includes(actor.role)||j.owner===actor.email))fail('INDEPENDENT_INSPECTION','Temizliği yapan kişiden farklı yetkili kontrol etmelidir.',403);
 let reworkReason='';
 if(action==='rework'){
  const rawReason=typeof confirmation==='string'?confirmation:(confirmation&&typeof confirmation==='object'&&!Array.isArray(confirmation)?(confirmation as Record<string,unknown>).reason:'');
  reworkReason=typeof rawReason==='string'?rawReason.trim():'';
  if(reworkReason.length<3||reworkReason.length>250)fail('REASON_REQUIRED','Tekrar temizlik için en az 3, en fazla 250 karakterlik gerekçe girin.',422);
 }
 if(action==='deliver'){
  const c=confirmation as Record<string,unknown>|undefined;
  if(!c||Object.keys(c).some(k=>!['target','twoIdentifiersVerified','receiverConfirmed','receiver','delayReason'].includes(k))||c.target!==j.target||c.twoIdentifiersVerified!==true||c.receiverConfirmed!==true||typeof c.receiver!=='string'||!/^PRS-SIM-[A-Z0-9-]{1,30}$/.test(c.receiver)||c.receiver===j.owner)fail('DELIVERY_CONFIRMATION','Doğru hedef, iki kimlik unsurunun kurum prosedürüyle doğrulanması ve alıcı teslim onayı gerekli.',422);
 }
 const duty=await dutyGuard(tenant,actor.email,j.unit);
 const nextReason=action==='rework'?reworkReason:next==='done'?'DONE':next==='check'?'WAIT_INSPECTION':'IN_PROGRESS';
 const now=Date.now(),st=[...duty,...guard(
  'SELECT 1 FROM simops_jobs WHERE tenant=? AND id=? AND version=?' + (beforeTransport ? ' AND created_at>?' : ''),
  beforeTransport ? [tenant,id,version,now-TRANSPORT_HOLD_MS] : [tenant,id,version]),q('UPDATE simops_jobs SET status=?,owner=coalesce(owner,?),reason=?,version=version+1,updated_at=?,picked_at=CASE WHEN kind=\'transport\' AND ?=\'start\' THEN ? ELSE picked_at END WHERE tenant=? AND id=?',next,actor.email,nextReason,now,action,now,tenant,id)];
 if(j.kind==='cleaning'){
  st.push(q('UPDATE simops_beds SET cleaning=?,version=version+1 WHERE tenant=? AND id=?',next==='done'?'ready':next==='check'?'check':next==='active'?'active':'queued',tenant,j.bed));
  if(action==='complete'){
   const inspectors=[...new Set([...await coordUnitRecipients(tenant,'CTM',['unit_manager'],j.owner?[j.owner]:[]),...await coordAdminRecipients(tenant,j.owner?[j.owner]:[])])];
   st.push(...notifyStatements(inspectors,{kind:'inspection',title:'Temizlik kontrol bekliyor',detail:`${j.bed} temizliği tamamlandı, bağımsız kontrol gerekiyor · ${j.id}`,path:`/temizlik?yatak=${j.bed}`,key:`simops:check:${tenant}:${j.id}:v${j.version}`},now));
  }else if(action==='rework'&&j.owner){
   st.push(...notifyStatements([j.owner],{kind:'rework',title:'Tekrar temizlik gerekiyor',detail:`${j.bed}: ${reworkReason} · ${j.id}`,path:`/temizlik?yatak=${j.bed}`,key:`simops:rework:${tenant}:${j.id}:v${j.version}`},now));
  }else if(action==='inspect'){
   const bedRow=await q('SELECT * FROM simops_beds WHERE tenant=? AND id=?',tenant,j.bed).first<Bed>();
   if(bedRow)st.push(...await readyNotice(tenant,{...bedRow,cleaning:'ready'},now));
  }
 }
 if(j.kind==='transport'&&action==='deliver'){
  // K6: hedef süre aşıldıysa gecikme nedeni zorunlu (listeden).
  const delay=(confirmation as Record<string,unknown>).delayReason;
  if(transportLate(j.created_at,now,await coordRules(getDb(),tenant))&&!(typeof delay==='string'&&Object.hasOwn(DELAY_REASONS, delay)))fail('DELAY_REASON_REQUIRED','Hedef süre aşıldı; gecikme nedenini seçin.',422);
  st.push(q('UPDATE simops_jobs SET delivery_evidence=?,delay_reason=? WHERE tenant=? AND id=?',JSON.stringify(confirmation),typeof delay==='string'&&Object.hasOwn(DELAY_REASONS, delay)?delay:null,tenant,id));
  // K6: transferden sonra boşalan yatak için temizlik işi de açılır (yoksa zincir kopar).
  const openClean=await q("SELECT id FROM simops_jobs WHERE tenant=? AND bed=? AND kind='cleaning' AND status NOT IN('done','cancelled')",tenant,j.bed).first<{id:string}>();
  if(!openClean){
   const cleanId=`SIM-CLN-${crypto.randomUUID().slice(0,8)}`;
   st.push(q("INSERT INTO simops_jobs(tenant,id,kind,bed,unit,authority,created_at,updated_at) VALUES(?,?,'cleaning',?,'CTM',?,?,?)",tenant,cleanId,j.bed,j.authority,now,now));
   st.push(...notifyStatements(await coordUnitRecipients(tenant,'CTM'),{kind:'cleaning',title:'Yeni yatak temizlik görevi',detail:`${j.bed} transfer sonrası temizlik bekliyor · ${cleanId}`,path:`/temizlik?yatak=${j.bed}`,key:`simops:clean:${tenant}:${cleanId}`},now));
  }
  if(j.patient){
   const openAdm=await q('SELECT id FROM simops_admissions WHERE tenant=? AND patient=? AND placed_at IS NULL LIMIT 1',tenant,j.patient).first<{id:string}>().catch(()=>null);
   if(openAdm){
    st.push(q('UPDATE simops_admissions SET placed_at=?,version=version+1 WHERE tenant=? AND id=? AND placed_at IS NULL',now,tenant,openAdm.id));
    st.push(log(tenant,actor,'admission.auto-placed',openAdm.id));
   }
  }
  // Açık ziyareti olan hastanın bulunduğu birim ve yatak nakille birlikte güncellenir.
  if(tenant==='SIM-KURUM-A'&&j.patient)st.push(q("UPDATE patient_visits SET bed_id=?,care_unit=(SELECT unit FROM simops_beds WHERE tenant=? AND id=?),version=version+1,updated_at=? WHERE patient_code=? AND status='acik' AND bed_id=?",j.target,tenant,j.target,now,j.patient,j.bed));
  st.push(q("UPDATE simops_beds SET physical='occupied',hbys='unknown',review=1,cleaning='dirty',version=version+1 WHERE tenant=? AND id=?",tenant,j.target),q("UPDATE simops_beds SET physical='departed',hbys='unknown',cleaning='queued',review=1,version=version+1 WHERE tenant=? AND id=?",tenant,j.bed),q('DELETE FROM simops_reservations WHERE tenant=? AND job=?',tenant,id));
 }
 st.push(log(tenant,actor,`job.${action}`,id));await batch(st);return {id,status:next};
}
export async function reserveTransport(actor:RequestActor,tenant:string,raw:Record<string,unknown>){await coordScope(actor,tenant);if(!['operations_manager','unit_manager','clinician'].includes(actor.role))fail('AUTHORITY_REQUIRED','Transfer isteğini yetkili personel kaydeder.',403);await writable();
 if(typeof raw.patient!=='string'||!/^HST-SIM-\d{3}$/.test(raw.patient)||typeof raw.authority!=='string'||!/^YTKL-SIM-[A-Z0-9-]{1,40}$/.test(raw.authority)||!Number.isSafeInteger(raw.decidedAt)||Number(raw.decidedAt)>Date.now()||Date.now()-Number(raw.decidedAt)>86400000)fail('AUTHORITY_REQUIRED','Kurgusal hasta, yetkili karar kodu ve son 24 saatteki karar zamanı gerekli.',422);
 const beds=await rows<Bed>('SELECT * FROM simops_beds WHERE tenant=? AND id IN(?,?)',tenant,raw.bed,raw.target),source=beds.find(b=>b.id===raw.bed),target=beds.find(b=>b.id===raw.target);
 if(!source||!target||source.id===target.id||source.physical!=='occupied'||source.review||!bedReady(target))fail('BED_UNAVAILABLE','Kaynak dolu ve hedefsiz inceleme yok; hedef doğrulanmış hazır yatak olmalı.');if(!admin(actor)&&!actor.unitCodes.includes(source.unit))fail('UNIT_DENIED','Kaynak birim yetkiniz yok.',403);
 const mode=String(raw.mode??''),urgency=String(raw.urgency??'planli');if(!(Object.hasOwn(TRANSPORT_MODES, mode)))fail('MODE_REQUIRED','Taşıma şeklini seçin.',422);if(!(Object.hasOwn(URGENCY, urgency)))fail('URGENCY_INVALID','Planlı veya acil seçin.',422);const isolation=raw.isolation===true?1:0;
 const auto=autoAcceptAuthority(actor,target.unit);
 const id=`SIM-TRN-${crypto.randomUUID().slice(0,8)}`,now=Date.now();
 const notifSt=auto
  ?notifyStatements(await coordUnitRecipients(tenant,'ULS'),{kind:'transport',title:'Yeni hasta taşıma görevi',detail:`${source.id} → ${target.id} taşıma bekliyor · ${id}`,path:`/tasima?yatak=${source.id}`,key:`simops:transport:${tenant}:${id}:r1`},now)
  :notifyStatements(await coordUnitRecipients(tenant,target.unit,['unit_manager','clinician'],[actor.email]),{kind:'transfer_offer',title:'Yatak transfer teklifi',detail:`${source.id} → ${target.id} (${target.unit}) transfer teklifi karar bekliyor · ${id}`,path:'/hbys#isler',key:`simops:offer:${tenant}:${id}:r1`},now);
 await batch([...expireTransportReservations(actor,tenant,now),...guard('SELECT 1 FROM simops_beds WHERE tenant=? AND id=? AND version=?',[tenant,target.id,target.version]),...guard('SELECT 1 FROM simops_beds WHERE tenant=? AND id=? AND version=?',[tenant,source.id,source.version]),q('INSERT INTO simops_reservations(tenant,bed,patient,job) VALUES(?,?,?,?)',tenant,target.id,raw.patient,id),q("INSERT INTO simops_jobs(tenant,id,kind,bed,target,unit,authority,patient,decision_at,status,reason,created_at,updated_at,transport_mode,isolation,urgency) VALUES(?,?,'transport',?,?,'ULS',?,?,?,?,?,?,?,?,?,?)",tenant,id,source.id,target.id,raw.authority,raw.patient,raw.decidedAt,auto?'queued':'offered',auto?'WAIT_ACCEPT':'WAIT_TARGET',now,now,mode,isolation,urgency),decision(tenant,id,1,'offered',target.id,actor,null,now),...(auto?[decision(tenant,id,1,'accepted',target.id,actor,null,now)]:[]),...notifSt,log(tenant,actor,'transport.request',id)]);return {id,status:auto?'queued':'offered'};
}
function expireTransportReservations(actor: RequestActor, tenant: string, now: number) {
 const expired = "tenant=? AND kind='transport' AND status IN ('offered','queued','accepted') AND created_at<=?";
 const cutoff = now - TRANSPORT_HOLD_MS;
 return [
  q("INSERT INTO simops_log(tenant,actor,action,resource,at) SELECT tenant,?,'transport.expire',id,? FROM simops_jobs WHERE " + expired, actor.email, now, tenant, cutoff),
  q("DELETE FROM simops_reservations WHERE tenant=? AND job IN (SELECT id FROM simops_jobs WHERE " + expired + ")", tenant, tenant, cutoff),
  q("UPDATE simops_jobs SET status='cancelled',reason='RESERVATION_EXPIRED',version=version+1,updated_at=? WHERE " + expired, now, tenant, cutoff),
 ];
}
export async function decideTransfer(actor: RequestActor, tenant: string, id: string, version: number, choice: unknown, reason: unknown) {
 await coordScope(actor, tenant);await writable();
 const j = await q("SELECT * FROM simops_jobs WHERE tenant=? AND id=? AND kind='transport'", tenant, id).first<Job>();
 if (!j || !j.target) fail('NOT_FOUND', 'Transfer bulunamadı.', 404);
 const target = await q('SELECT unit FROM simops_beds WHERE tenant=? AND id=?', tenant, j.target).first<{unit:string}>();
 if (!target || !targetAuthority(actor, target.unit)) fail('TARGET_AUTHORITY_REQUIRED', 'Transferi hedef birimin sorumlusu, hekimi veya operasyon yöneticisi yanıtlar.', 403);
 const latestOffer = await q("SELECT actor FROM simops_transfer_decisions WHERE tenant=? AND job=? AND decision='offered' ORDER BY round DESC, at DESC LIMIT 1", tenant, id).first<{actor:string}>();
 if (latestOffer && latestOffer.actor === actor.email) fail('REQUESTER_CANNOT_DECIDE', 'Transfer teklifini oluşturan kişi kendi teklifini yanıtlayamaz.', 403);
 if (j.version !== version) fail('CONFLICT', 'Transfer başka işlemle değişti.');
 if (j.status !== 'offered') fail('INVALID_TRANSITION', 'Bu transfer hedef birim kararı beklemiyor.');
 const now = Date.now();
 if (j.created_at <= now - TRANSPORT_HOLD_MS) fail('RESERVATION_EXPIRED', 'Yatak ayırma süresi doldu. Yeni transfer talebi açın.');
 if (choice !== 'accept' && choice !== 'reject') fail('INVALID_DECISION', 'Karar kabul veya ret olmalı.', 422);
 const note = typeof reason === 'string' ? reason.trim() : '';
 if (choice === 'reject' && (!note || note.length > 250)) fail('REASON_REQUIRED', 'Ret için en fazla 250 karakterlik gerekçe girin.', 422);
 const round = (await q('SELECT MAX(round) AS r FROM simops_transfer_decisions WHERE tenant=? AND job=?', tenant, id).first<{r:number|null}>())?.r ?? 1;
 const stillOffered = guard("SELECT 1 FROM simops_jobs WHERE tenant=? AND id=? AND version=? AND status='offered' AND created_at>?", [tenant, id, version, now - TRANSPORT_HOLD_MS]);
 // Kararı teklifi yapan kişi öğrenir; ret durumunda yeni hedef seçer ya da iptal ettirir.
 const answered = (title: string, detail: string) => notifyStatements(latestOffer ? [latestOffer.actor] : [], { kind: 'transfer_decision', title, detail, path: '/hbys#isler', key: `simops:decided:${tenant}:${id}:r${round}` }, now);
 if (choice === 'accept') {
  const ulsNotifs = notifyStatements(await coordUnitRecipients(tenant, 'ULS'), { kind: 'transport', title: 'Yeni hasta taşıma görevi', detail: `${j.bed} → ${j.target} taşıma bekliyor · ${id}`, path: `/tasima?yatak=${j.bed}`, key: `simops:transport:${tenant}:${id}:r${round}` }, now);
  await batch([...stillOffered,
   q("UPDATE simops_jobs SET status='queued',reason='WAIT_ACCEPT',version=version+1,updated_at=? WHERE tenant=? AND id=?", now, tenant, id),
   decision(tenant, id, round, 'accepted', j.target, actor, null, now), ...ulsNotifs, ...answered('Transfer kabul edildi', `${j.bed} → ${j.target}; taşıma ekibine iletildi · ${id}`), log(tenant, actor, 'transport.target.accept', id)]);
  return {id, status:'queued'};
 }
 await batch([...stillOffered,
  q("UPDATE simops_jobs SET status='declined',reason='TARGET_REJECTED',version=version+1,updated_at=? WHERE tenant=? AND id=?", now, tenant, id),
  q('DELETE FROM simops_reservations WHERE tenant=? AND job=?', tenant, id),
  decision(tenant, id, round, 'rejected', j.target, actor, note, now), ...answered('Transfer reddedildi', `${j.bed} → ${j.target}: ${note} · ${id}`), log(tenant, actor, 'transport.target.reject', id)]);
 return {id, status:'declined'};
}
export async function reofferTransfer(actor: RequestActor, tenant: string, id: string, version: number, newTarget: unknown) {
 await coordScope(actor, tenant);
 if (!['operations_manager','unit_manager','clinician'].includes(actor.role)) fail('AUTHORITY_REQUIRED', 'Transferi yetkili personel yeniden teklif eder.', 403);
 await writable();
 const j = await q("SELECT * FROM simops_jobs WHERE tenant=? AND id=? AND kind='transport'", tenant, id).first<Job>();
 if (!j) fail('NOT_FOUND', 'Transfer bulunamadı.', 404);
 const beds = await rows<Bed>('SELECT * FROM simops_beds WHERE tenant=? AND id IN(?,?)', tenant, j.bed, newTarget);
 const source = beds.find(b => b.id === j.bed), target = beds.find(b => b.id === newTarget);
 if (!source || (!admin(actor) && !actor.unitCodes.includes(source.unit))) fail('UNIT_DENIED', 'Kaynak birim yetkiniz yok.', 403);
 if (j.version !== version) fail('CONFLICT', 'Transfer başka işlemle değişti.');
 if (j.status !== 'declined') fail('INVALID_TRANSITION', 'Yalnız hedef birimin reddettiği transfer yeniden teklif edilir.');
 if (!target || target.id === source.id || target.id === j.target || !bedReady(target)) fail('BED_UNAVAILABLE', 'Yeni hedef, reddedilen yataktan farklı ve doğrulanmış hazır olmalı.');
 const now = Date.now(), auto = autoAcceptAuthority(actor, target.unit);
 const round = ((await q('SELECT MAX(round) AS r FROM simops_transfer_decisions WHERE tenant=? AND job=?', tenant, id).first<{r:number|null}>())?.r ?? 1) + 1;
 const notifSt = auto
  ? notifyStatements(await coordUnitRecipients(tenant, 'ULS'), { kind: 'transport', title: 'Yeni hasta taşıma görevi', detail: `${source.id} → ${target.id} taşıma bekliyor · ${id}`, path: `/tasima?yatak=${source.id}`, key: `simops:transport:${tenant}:${id}:r${round}` }, now)
  : notifyStatements(await coordUnitRecipients(tenant, target.unit, ['unit_manager', 'clinician'], [actor.email]), { kind: 'transfer_offer', title: 'Yatak transfer teklifi', detail: `${source.id} → ${target.id} (${target.unit}) transfer teklifi karar bekliyor · ${id}`, path: '/hbys#isler', key: `simops:offer:${tenant}:${id}:r${round}` }, now);
 await batch([...expireTransportReservations(actor, tenant, now),
  ...guard("SELECT 1 FROM simops_jobs WHERE tenant=? AND id=? AND version=? AND status='declined'", [tenant, id, version]),
  ...guard('SELECT 1 FROM simops_beds WHERE tenant=? AND id=? AND version=?', [tenant, target.id, target.version]),
  q('INSERT INTO simops_reservations(tenant,bed,patient,job) VALUES(?,?,?,?)', tenant, target.id, j.patient, id),
  q('UPDATE simops_jobs SET target=?,status=?,reason=?,created_at=?,version=version+1,updated_at=? WHERE tenant=? AND id=?', target.id, auto ? 'queued' : 'offered', auto ? 'WAIT_ACCEPT' : 'WAIT_TARGET', now, now, tenant, id),
  decision(tenant, id, round, 'offered', target.id, actor, null, now), ...(auto ? [decision(tenant, id, round, 'accepted', target.id, actor, null, now)] : []),
  ...notifSt, log(tenant, actor, 'transport.reoffer', id)]);
 return {id, status: auto ? 'queued' : 'offered'};
}
export async function assignCoordJob(actor: RequestActor, tenant: string, id: string, version: number, toEmail: unknown) {
 await coordScope(actor, tenant); await writable();
 const j = await q('SELECT * FROM simops_jobs WHERE tenant=? AND id=?', tenant, id).first<Job>();
 if (!j) fail('NOT_FOUND', 'Görev bulunamadı.', 404);
 if (!admin(actor) && !(actor.role === 'unit_manager' && actor.unitCodes.includes(j.unit))) fail('MANAGER_REQUIRED', 'Görevi ilgili birim sorumlusu veya operasyon yöneticisi atar.', 403);
 if (j.version !== version) fail('CONFLICT', 'Görev başka işlemle değişti.');
 if (j.status !== 'queued') fail('INVALID_TRANSITION', 'Yalnız bekleyen (kuyruktaki) görev atanabilir.');
 const targetEmail = await resolveStaff(toEmail, tenant, j.unit);
 if (!targetEmail) fail('ASSIGNEE_REQUIRED', 'Atanacak personel e-postası gerekli.', 422);
 if (!(await staffInTenant(targetEmail, tenant)).member) fail('TENANT_DENIED', 'Bu personel başka kurumda görevli.', 403);
 const duty = await dutyGuard(tenant, targetEmail, j.unit);
 const now = Date.now();
 const notif = notifyStatements([targetEmail], { kind: 'assigned', title: 'Size yeni görev atandı', detail: `${j.bed}${j.target ? ' → ' + j.target : ''} (${j.unit}) · ${j.id}`, path: j.kind === 'transport' ? `/tasima?yatak=${j.bed}` : `/temizlik?yatak=${j.bed}`, key: `simops:assign:${tenant}:${j.id}:v${j.version}` }, now);
 await batch([
  ...duty,
  ...guard("SELECT 1 FROM simops_jobs WHERE tenant=? AND id=? AND version=? AND status='queued'", [tenant, id, version]),
  q("UPDATE simops_jobs SET status='accepted',owner=?,reason='ASSIGNED_BY_LEADER',version=version+1,updated_at=? WHERE tenant=? AND id=?", targetEmail, now, tenant, id),
  ...notif,
  log(tenant, actor, 'job.assign', `${id}:${targetEmail}`),
 ]);
 return { id, status: 'accepted', owner: targetEmail };
}
export async function cancelTransport(actor: RequestActor, tenant: string, id: string, version: number, reason: unknown) {
 await coordScope(actor, tenant);
 if (!admin(actor)) fail('MANAGER_REQUIRED', 'Rezervasyonu operasyon yöneticisi iptal eder.', 403);
 await writable();
 if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 250) {
  fail('REASON_REQUIRED', 'En fazla 250 karakterlik iptal nedeni girin.', 422);
 }
 await batch([
  ...guard("SELECT 1 FROM simops_jobs WHERE tenant=? AND id=? AND version=? AND kind='transport' AND status IN ('offered','queued','accepted','declined')", [tenant, id, version]),
  q("UPDATE simops_jobs SET status='cancelled',reason=?,version=version+1,updated_at=? WHERE tenant=? AND id=?", reason.trim(), Date.now(), tenant, id),
  q('DELETE FROM simops_reservations WHERE tenant=? AND job=?', tenant, id),
  log(tenant, actor, 'transport.cancel', id),
 ]);
 return {id, status:'cancelled'};
}
// Synthetic duty uses the existing active staff/unit directory; it never grants real staff permissions.
export async function setCoordDuty(actor:RequestActor,tenant:string,body:Record<string,unknown>){await coordScope(actor,tenant);await writable();
 const email=typeof body.email==='string'?body.email.toLowerCase().trim():'',unit=String(body.unit??'').trim().toUpperCase(),start=Number(body.startsAt),end=Number(body.endsAt),now=Date.now();
 if(!admin(actor)&&!(actor.role==='unit_manager'&&actor.unitCodes.includes(unit)))fail('MANAGER_REQUIRED','Vardiyayı operasyon yöneticisi veya ilgili birim sorumlusu planlar.',403);
 if(!/^[A-Z0-9]{2,8}$/.test(unit))fail('INVALID_DUTY','Geçerli birim kodu gerekli.',422);
 const target=await q("SELECT s.email,s.display_label,s.system_role FROM staff_accounts s WHERE s.email=? AND s.active=1 AND s.system_role IN ('operations_manager','unit_manager','clinician','call_agent') AND (s.system_role='operations_manager' OR EXISTS(SELECT 1 FROM unit_memberships u WHERE u.email=s.email AND u.unit_code=? AND u.active=1))",email,unit).first<{email:string;display_label:string;system_role:string}>();
 if(!target||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<=start||end-start>16*3600000||end<now||end>now+7*86400000)fail('INVALID_DUTY','Etkin birim üyesi ve en fazla 16 saatlik geçerli vardiya gerekli.',422);
 const place=await staffInTenant(email,tenant);
 // Vardiya planı başka kurumun personeline bu kurumun kapısını açmaz.
 if(!place.member)fail('TENANT_DENIED','Bu personel başka kurumda görevli; önce kurum üyeliği tanımlanmalı.',403);
 const available=body.available===true?1:0;
 const shiftRef=`SHF-DUTY-${tenant}-${unit}-${email}`;
 const shiftStatus=available?'active':'off_duty';
 const shiftCode=new Date(start).getUTCHours()>=16||new Date(start).getUTCHours()<6?'N2':'G1';
 await batch([
  q('INSERT OR IGNORE INTO simops_members(tenant,email) VALUES(?,?)',tenant,email),
  q('INSERT INTO simops_duty(tenant,email,unit,starts_at,ends_at,available) VALUES(?,?,?,?,?,?) ON CONFLICT(tenant,email,unit) DO UPDATE SET starts_at=excluded.starts_at,ends_at=excluded.ends_at,available=excluded.available',tenant,email,unit,start,end,available),
  q('INSERT INTO staff_shifts(reference,staff_label,facility_code,unit_code,role,shift_code,status,staff_email,training,started_at,ends_at,updated_at) VALUES(?,?,?,?,?,?,?,?,0,?,?,?) ON CONFLICT(reference) DO UPDATE SET status=excluded.status,shift_code=excluded.shift_code,started_at=excluded.started_at,ends_at=excluded.ends_at,updated_at=excluded.updated_at',shiftRef,target.display_label||email,tenant,unit,target.system_role,shiftCode,shiftStatus,email,start,end,now),
  log(tenant,actor,'duty.planned',`${unit}:${email}`),
 ]);
 return {unit};
}
async function dutyGuard(tenant:string,email:string,unit:string){
 const now=Date.now();
 const sql="SELECT 1 FROM staff_accounts s WHERE s.email=? AND s.active=1 AND s.system_role IN ('operations_manager','unit_manager','clinician','call_agent') AND (s.system_role='operations_manager' OR EXISTS (SELECT 1 FROM unit_memberships m WHERE m.email=s.email AND m.unit_code=? AND m.active=1)) AND (EXISTS (SELECT 1 FROM simops_duty d WHERE d.tenant=? AND d.email=s.email AND d.unit=? AND d.available=1 AND d.starts_at<=? AND d.ends_at>?) OR (NOT EXISTS (SELECT 1 FROM simops_duty d0 WHERE d0.tenant=? AND d0.email=s.email AND d0.unit=?) AND EXISTS (SELECT 1 FROM staff_shifts sh WHERE sh.staff_email=s.email AND sh.unit_code=? AND sh.status='active' AND sh.started_at<=? AND sh.ends_at>? AND "+shiftTenant('sh.')+")))";
 const args=[email,unit,tenant,unit,now,now,tenant,unit,unit,now,now,tenant,tenant];
 if(!await q(sql,...args).first())fail('OFF_DUTY','Etkin birim üyeliği, uygunluk ve bu saatte geçerli vardiya gerekli.',403);
 return guard(sql,args);
}
export async function coordHandoff(actor:RequestActor,tenant:string,id:string,version:number,to:string,accept=false){await coordScope(actor,tenant);await writable();const j=await q('SELECT * FROM simops_jobs WHERE tenant=? AND id=?',tenant,id).first<Job&{handoff_to:string|null}>();if(!j||['done','cancelled'].includes(j.status)||j.version!==version)fail('CONFLICT','Açık görev veya sürüm değişti.');
 if(j.kind==='transport'&&HOLD_STATUSES.includes(j.status)&&j.created_at<=Date.now()-TRANSPORT_HOLD_MS)fail('RESERVATION_EXPIRED','Süresi dolmuş taşıma devredilemez.');
 if(accept){if(j.handoff_to!==actor.email)fail('HANDOFF_RECIPIENT','Yalnız belirtilen devralan onaylayabilir.',403);const d=await dutyGuard(tenant,actor.email,j.unit);await batch([...d,...guard('SELECT 1 FROM simops_jobs WHERE tenant=? AND id=? AND version=?',[tenant,id,version]),q('UPDATE simops_jobs SET owner=?,handoff_to=NULL,version=version+1,updated_at=? WHERE tenant=? AND id=?',actor.email,Date.now(),tenant,id),log(tenant,actor,'handoff.accept',id)]);
 }else{to=await resolveStaff(to,tenant,j.unit);if(!to)fail('HANDOFF_RECIPIENT','Devralacak kişiyi seçin.',422);if(j.owner!==actor.email||to===actor.email||j.handoff_to)fail('HANDOFF_OWNER','Devri görev sahibi başlatır; bekleyen devri tekrar başlatamaz.',403);if(!(await staffInTenant(to,tenant)).member)fail('TENANT_DENIED','Bu personel başka kurumda görevli.',403);await dutyGuard(tenant,to,j.unit);await batch([...guard('SELECT 1 FROM simops_jobs WHERE tenant=? AND id=? AND version=?',[tenant,id,version]),q('UPDATE simops_jobs SET handoff_to=?,version=version+1,updated_at=? WHERE tenant=? AND id=?',to,Date.now(),tenant,id),...notifyStatements([to],{kind:'task',title:'Size görev devri önerildi',detail:`${j.bed}${j.target?' → '+j.target:''} · ${j.id}`,path:'/hbys#devir',key:`simops:handoff:${tenant}:${id}:v${version}`}),log(tenant,actor,'handoff.request',id)]);}
 return {id};}
export async function reconcileCoord(actor:RequestActor,tenant:string,id:string,version:number,body:Record<string,unknown>){await coordScope(actor,tenant);if(!admin(actor))fail('MANAGER_REQUIRED','Mutabakatı operasyon yöneticisi doğrular.',403);await writable();const b=await q('SELECT * FROM simops_beds WHERE tenant=? AND id=?',tenant,id).first<Bed>();if(!b||b.version!==version)fail('CONFLICT','Yatak sürümü değişti.');
 if(body.sourceChecked!==true||body.physicalChecked!==true||body.sourceVersion!==b.source_version||b.hbys==='unknown'||!b.observed_at||Date.now()-b.observed_at>900000||(b.hbys==='vacant'&&b.physical!=='departed')||(b.hbys==='occupied'&&b.physical!=='occupied'))fail('RECONCILIATION_REQUIRED','Güncel kaynak sürümü ve fiziksel durum birlikte doğrulanmalı; bilinmeyen veya çelişkili kayıt kapatılamaz.',422);
 await batch([...guard('SELECT 1 FROM simops_beds WHERE tenant=? AND id=? AND version=?',[tenant,id,version]),q('UPDATE simops_beds SET review=0,version=version+1 WHERE tenant=? AND id=?',tenant,id),q("UPDATE simops_jobs SET status='done',reason='SOURCE_RECONCILED',version=version+1,updated_at=? WHERE tenant=? AND bed=? AND kind='review' AND status='queued'",Date.now(),tenant,id),log(tenant,actor,'bed.reconciled',id)]);return {id};}
export async function controlCoordBed(actor:RequestActor,tenant:string,id:string,version:number,technical:boolean,staffed:boolean){await coordScope(actor,tenant);if(!admin(actor))fail('MANAGER_REQUIRED','Kapasite engelini yetkili yönetici değiştirir.',403);await writable();await batch([...guard('SELECT 1 FROM simops_beds WHERE tenant=? AND id=? AND version=?',[tenant,id,version]),q('UPDATE simops_beds SET technical=?,staffed=?,version=version+1 WHERE tenant=? AND id=?',technical?1:0,staffed?1:0,tenant,id),log(tenant,actor,'bed.operational-block',id)]);return {id};}
