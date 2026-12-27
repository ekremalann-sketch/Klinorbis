'use client';
// K4: telefonda tek düğmeli iş ekranı (temizlik ve taşıma). Büyük kart, tek ana düğme, QR ile yatak seçimi.
import Link from 'next/link';
import {useCallback,useEffect,useState} from 'react';
import {DELAY_REASONS,TRANSPORT_MODES,REASON_TEXT,transportLate,type CoordRules} from '../../lib/coord-rules';
import {phoneJobs,phoneStep,PHONE_STATUS,type PhoneJob} from '../../lib/phone-jobs';
import CorporateShell from '../corporate-shell';

type Job=PhoneJob&{unit:string;transport_mode?:string|null;isolation?:number;urgency?:string|null;place?:string;targetPlace?:string;note?:string|null;handoff_to?:string|null};
type Duty={key:string;email?:string;label:string;unit:string;starts_at:number;ends_at:number;available:number};
type Snap={rules?:CoordRules;initialized:boolean;me?:string;canInspect?:boolean;jobs:Job[];duty?:Duty[];serverNow?:number};
type Delivery={ids:boolean;received:boolean;receiver:string;delay:string};
const EMPTY:Delivery={ids:false,received:false,receiver:'',delay:''};
async function api(body?:unknown){const r=await fetch('/api/hospital-coordination',body?{method:'POST',headers:{'content-type':'application/json','x-klinorbis-request':'browser'},body:JSON.stringify(body)}:{cache:'no-store'});const d=await r.json() as Snap&{error?:string};if(!r.ok)throw Error(d.error??'İşlem tamamlanamadı.');return d;}
const modeText=(m:string|null|undefined)=>m==='numune'?'Numune':m?TRANSPORT_MODES[m as keyof typeof TRANSPORT_MODES]??m:null;

const CSS=`.pw{max-width:560px;margin:auto;padding:16px;font-family:system-ui;color:rgb(18 48 71)}.pw h1{font-size:1.4rem;margin:8px 0}.pw .note{font-size:.85rem;color:rgb(90 107 125)}.pw ul{list-style:none;padding:0;margin:12px 0;display:grid;gap:12px}.pwc{border:1px solid rgb(213 225 233);border-radius:16px;padding:16px;background:rgb(255 255 255);display:grid;gap:8px}.pwc.qr{border:2px solid rgb(17 132 91)}.pwc>b{font-size:1.3rem;overflow-wrap:anywhere}.pwc small{color:rgb(90 107 125)}.pwc .go{min-height:56px;font-size:1.15rem;font-weight:700;border:0;border-radius:12px;background:rgb(17 99 160);color:rgb(255 255 255)}.pwc .go.warn{background:rgb(166 75 0)}.pwc .go:disabled{opacity:.5}.pwc label{display:flex;gap:12px;align-items:center;font-size:.95rem;min-height:44px}.pwc label.col{display:grid;gap:6px}.pwc input[type=checkbox]{width:28px;height:28px;flex:none;accent-color:rgb(17 99 160)}.pwc input[type=text],.pwc select{min-height:44px;width:100%;padding:0 10px;border:1px solid rgb(190 205 216);border-radius:10px;background:rgb(255 255 255);font:inherit}.pwc summary,.pw .plain{min-height:44px;display:inline-flex;align-items:center;cursor:pointer;color:rgb(17 99 160);background:none;border:0;font:inherit;font-weight:600}.pwc .tags{display:flex;gap:6px;flex-wrap:wrap}.pwc .tags span{padding:3px 10px;border-radius:999px;background:rgb(233 240 246);font-size:.85rem;font-weight:600;color:rgb(18 48 71)}.pwc .tags .acil{background:rgb(253 228 228);color:rgb(140 20 20)}.pwc .tags .izo{background:rgb(255 243 205);color:rgb(108 72 0)}.pw .bad{color:rgb(176 32 32)}`;

export default function PhoneWork({kind,title}:{kind:'cleaning'|'transport';title:string}){
 const [data,setData]=useState<Snap|null>(null),[err,setErr]=useState(''),[busy,setBusy]=useState(false),[bed,setBed]=useState<string|null>(null),[deliver,setDeliver]=useState<Record<string,Delivery>>({}),[reworkReasons,setReworkReasons]=useState<Record<string,string>>({}),[to,setTo]=useState<Record<string,string>>({});
 const load=useCallback(()=>api().then(d=>{setBed(new URLSearchParams(window.location.search).get('yatak'));setData(d);setErr('');}).catch(e=>setErr(String(e.message))),[]);
 useEffect(()=>{void load();const t=setInterval(()=>void load(),20000);return()=>clearInterval(t);},[load]);
 async function send(body:unknown,done?:()=>void){setBusy(true);setErr('');try{await api(body);done?.();await load();}catch(e){const text=e instanceof Error?e.message:'İşlem hatası';await load();setErr(text);}finally{setBusy(false);}}
 const step=(job:Job,action:string,confirmation?:unknown)=>send({action:'transition',id:job.id,version:job.version,transition:action,...(confirmation?{confirmation}:{})},()=>{setDeliver(p=>({...p,[job.id]:EMPTY}));setReworkReasons(p=>({...p,[job.id]:''}));});
 const me=data?.me??'',now=data?.serverNow??0,list=data?phoneJobs(data.jobs,me,kind,bed,!!data.canInspect):[];
 const offered=(data?.jobs??[]).filter(j=>j.kind===kind&&j.handoff_to===me&&!['done','cancelled','expired'].includes(j.status));
 return <CorporateShell activePath={kind==='transport'?'/tasima':'/temizlik'} moduleTitle={title}><main className="pw"><style>{CSS}</style>
  <h1>{title}</h1>
  <p className="note">Kurgusal hastane. Hasta adı gösterilmez.</p>
  {bed&&<p className="note">QR ile okutulan yatak: <b>{bed}</b> · <button type="button" className="plain" onClick={()=>{setBed(null);history.replaceState(null,'',location.pathname);}}>Tümünü göster</button></p>}
  {err&&<p role="alert" className="bad">{err}</p>}
  {!data&&!err&&<p role="status">Yükleniyor…</p>}
  {data&&!data.initialized&&<p>Kurgusal hastane henüz kurulmadı. <Link href="/yatak">Yatak panosu</Link></p>}
  {offered.length>0&&<><h2 className="note">Size önerilen devirler</h2><ul>{offered.map(j=><li key={j.id} className="pwc"><b>{kind==='transport'?`${j.bed} → ${j.target??'—'}`:j.bed}</b><button type="button" className="go" disabled={busy} onClick={()=>void send({action:'handoff',id:j.id,version:j.version,accept:true})}>Devri kabul et</button></li>)}</ul></>}
  {data?.initialized&&(list.length?<ul>{list.map(j=>{
   const next=phoneStep(j,me,!!data.canInspect),rwReason=reworkReasons[j.id]??'',d=deliver[j.id]??EMPTY,setD=(patch:Partial<Delivery>)=>setDeliver(p=>({...p,[j.id]:{...d,...patch}}));
   const request=j.id.startsWith('TSK-'),late=!request&&j.kind==='transport'&&transportLate(j.created_at,now,data.rules),sample=j.transport_mode==='numune';
   const mates=(data.duty??[]).filter(p=>p.unit===j.unit&&p.email!==me&&p.available&&p.starts_at<=now&&p.ends_at>now);
   return <li key={j.id} className={'pwc'+(bed&&j.bed===bed?' qr':'')}>
   <small>{j.status==='accepted'&&j.owner!==me?'Kabul edildi':PHONE_STATUS[j.status]??j.status}{j.owner===me?' · sizin işiniz':''}</small>
   <b>{kind==='transport'?`${j.bed} → ${j.target??'—'}`:j.bed}</b>
   {(j.place||j.targetPlace)&&<small>{j.place??j.bed}{j.targetPlace?` → ${j.targetPlace}`:''}</small>}
   {kind==='transport'&&<div className="tags">{j.urgency==='acil'&&<span className="acil">Acil</span>}{modeText(j.transport_mode)&&<span>{modeText(j.transport_mode)}</span>}{!!j.isolation&&<span className="izo">İzolasyon önlemi</span>}</div>}
   {j.note&&<small>Not: {j.note}</small>}
   {j.status==='active'&&j.kind==='cleaning'&&j.reason&&!REASON_TEXT[j.reason]&&<small className="bad">Tekrar temizlik gerekçesi: {j.reason}</small>}
   {next?.needsDelivery&&<><label><input type="checkbox" checked={d.ids} onChange={e=>setD({ids:e.target.checked})}/> {sample?'Numune etiketini iki bilgiyle doğruladım':'Hastayı iki kimlik bilgisiyle doğruladım'}</label><label><input type="checkbox" checked={d.received} onChange={e=>setD({received:e.target.checked})}/> Teslim alan kişi teslimi onayladı</label><label className="col">Teslim alan personel kodu<input type="text" value={d.receiver} onChange={e=>setD({receiver:e.target.value})} placeholder="PRS-SIM-004"/></label>
    {late&&<label className="col">Hedef süre aşıldı · gecikme nedeni<select value={d.delay} onChange={e=>setD({delay:e.target.value})}><option value="">Seçin</option>{Object.entries(DELAY_REASONS).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>}</>}
   {next?<button type="button" className="go" disabled={busy||(!!next.needsDelivery&&(!d.ids||!d.received||!d.receiver.trim()||(late&&!d.delay)))} onClick={()=>void step(j,next.action,next.action==='deliver'?{target:j.target,twoIdentifiersVerified:d.ids,receiverConfirmed:d.received,receiver:d.receiver.trim().toUpperCase(),...(d.delay?{delayReason:d.delay}:{})}:undefined)}>{next.label}</button>
    :<small>{j.status==='check'?'Temizlik bitti; başka bir yetkilinin kontrolü bekleniyor.':'Bu iş başka personelde.'}</small>}
   {next?.canRework&&<><label className="col">Tekrar temizlik gerekçesi (zorunlu)<input type="text" value={rwReason} onChange={e=>setReworkReasons(prev=>({...prev,[j.id]:e.target.value}))} placeholder="Eksik alan (en az 3 karakter)"/></label><button type="button" className="go warn" disabled={busy||rwReason.trim().length<3} onClick={()=>void step(j,'rework',{reason:rwReason.trim()})}>Tekrar temizle</button></>}
   {j.owner===me&&!request&&['accepted','active'].includes(j.status)&&(j.handoff_to?<small>Devir önerildi; kabul edilene kadar iş sizde.</small>:<details><summary>İşi devret</summary>{mates.length?<><label className="col">Vardiyadaki ekip arkadaşı<select value={to[j.id]??''} onChange={e=>setTo(p=>({...p,[j.id]:e.target.value}))}><option value="">Seçin</option>{mates.map(m=><option key={m.key} value={m.key}>{m.label}</option>)}</select></label><button type="button" className="plain" disabled={busy||!to[j.id]} onClick={()=>void send({action:'handoff',id:j.id,version:j.version,to:to[j.id]})}>Devir öner</button></>:<small>Vardiyada başka ekip üyesi yok.</small>}</details>)}
  </li>;})}</ul>:<p>{kind==='transport'?'Bekleyen taşıma yok.':'Bekleyen temizlik işi yok.'}</p>)}
 </main></CorporateShell>;
}
