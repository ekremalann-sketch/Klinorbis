'use client';
// KG2: renkli kodlar ekranı. Renk seç → yeri yaz → tek ana düğme "Kodu çağır".
// Açık kodlarda ekip üyesi yalnız sıradaki adımı görür: Gördüm → Vardım → Kapat. Süreler kayda geçer.
// Mavi kod yalnız ekip çağırma ve süre kaydıdır; ekran tıbbi yönlendirme yapmaz.
import {useState} from 'react';
import CorporateShell from '../corporate-shell';
import {useQueryParam} from '../use-query';
import {api, ApiError, useLive, StaleBanner} from '../work-ui';

type Code={reference:string;color:string;label:string;location:string;drill:boolean;calledAt:number;ackSeconds:number|null;arriveSeconds:number|null;closedAt:number|null;closeNote:string|null;next:'ack'|'arrive'|'close'|null};
type Data={open:Code[];history:Code[];colors:{code:string;label:string;meaning:string;teams:string[];teamCodes:string[]}[];canDrill:boolean;canSetTeams?:boolean;units?:{code:string;name:string}[]};
const RGB:Record<string,string>={mavi:'rgb(29 78 216)',beyaz:'rgb(90 102 114)',pembe:'rgb(190 24 93)',kirmizi:'rgb(200 30 30)',turuncu:'rgb(178 64 6)'};
const NEXT={ack:'Gördüm, geliyorum',arrive:'Vardım',close:'Kapat'} as const;
const sn=(s:number|null)=>s===null?'—':s<120?`${s} sn`:`${Math.round(s/60)} dk`;
const time=(t:number)=>new Date(t).toLocaleTimeString('tr-TR',{hour:'2-digit',minute:'2-digit'});

// Kod ekipleri kurum prosedürüyle belirlenir; yalnız operasyon yöneticisi değiştirir. Boş bırakılırsa ürün varsayılanı geçerlidir.
function TeamSettings({data,busy,save}:{data:Data;busy:boolean;save:(color:string,units:string[])=>void}){
 const [draft,setDraft]=useState<Record<string,string[]>>({}),[pick,setPick]=useState<Record<string,string>>({});
 return <details className="teams"><summary>Kod ekipleri (kurum prosedürü)</summary><p>Her kod çağrıldığında bildirim alacak birimleri seçin (en çok 8). Değişiklik denetim kaydına yazılır.</p>{data.colors.map(c=>{const list=draft[c.code]??c.teamCodes;const set=(next:string[])=>setDraft(d=>({...d,[c.code]:next}));const changed=list.join()!==c.teamCodes.join();return <fieldset key={c.code}><legend>{c.label}</legend>
  <ul>{list.map(u=><li key={u}>{data.units?.find(x=>x.code===u)?.name??u} <button type="button" aria-label={`${c.label}: ${u} birimini çıkar`} onClick={()=>set(list.filter(x=>x!==u))}>Çıkar</button></li>)}</ul>
  <div className="row"><select aria-label={`${c.label} için birim ekle`} value={pick[c.code]??''} onChange={e=>{const u=e.target.value;setPick(p=>({...p,[c.code]:''}));if(u&&!list.includes(u)&&list.length<8)set([...list,u]);}}><option value="">Birim ekle…</option>{(data.units??[]).filter(u=>!list.includes(u.code)).map(u=><option key={u.code} value={u.code}>{u.name} ({u.code})</option>)}</select>
  <button type="button" disabled={busy||!changed||!list.length} onClick={()=>save(c.code,list)}>Ekibi kaydet</button>{changed&&<button type="button" onClick={()=>set(c.teamCodes)}>Vazgeç</button>}</div></fieldset>;})}</details>;
}

export default function Codes(){
 const live=useLive<Data>('/api/codes',10_000);
 const [notes,setNotes]=useState<Record<string,string>>({});const [picked,setColor]=useState<string|null>(null),[loc,setLoc]=useState(''),[drill,setDrill]=useState(false),[msg,setMsg]=useState(''),[busy,setBusy]=useState(false);
 const data=live.data,linked=useQueryParam('renk'),color=picked??(data?.colors.some(c=>c.code===linked)?linked:'');
 const send=async(body:unknown,ok:(r:{result:{duplicate?:boolean;notified?:number}})=>string)=>{setBusy(true);setMsg('');try{const r=await api<{result:{duplicate?:boolean;notified?:number}}>('/api/codes',body);setMsg(ok(r));await live.reload();}catch(e){setMsg((e as ApiError).message);}finally{setBusy(false);}};
 return <CorporateShell activePath="/kodlar" moduleTitle="Renkli Kodlar" badgeText="SKS KAD"><main className="kd"><style>{`.kd{padding:16px;max-width:900px;margin:0 auto;font-family:system-ui;color:rgb(18 48 71)}.kd h1{font-size:1.4rem;margin:8px 0}.kd .colors{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin:8px 0}.kd .colors button{min-height:64px;border-radius:12px;border:3px solid transparent;color:rgb(255 255 255);font-weight:700;text-align:left;padding:8px}.kd .colors button[aria-pressed=true]{border-color:rgb(18 48 71);outline:3px solid rgb(255 255 255);outline-offset:-6px}.kd .colors small{display:block;font-weight:400}.kd .main{min-height:52px;padding:0 24px;border:0;border-radius:12px;background:rgb(18 48 71);color:rgb(255 255 255);font-weight:700;font-size:1.05rem}.kd .teams fieldset{min-width:0;border:1px solid rgb(213 225 233);border-radius:10px;margin:10px 0;padding:10px 14px}.kd .teams ul{list-style:none;padding:0;margin:0;display:flex;flex-wrap:wrap;gap:8px}.kd .teams li{display:flex;gap:8px;align-items:center;border:1px solid rgb(213 225 233);border-radius:999px;padding:2px 4px 2px 12px;font-size:.9rem}.kd .teams select{width:100%}.kd .teams li{min-width:0}.kd .teams button,.kd .teams select{min-height:44px;border:1px solid rgb(190 205 216);border-radius:10px;background:rgb(255 255 255);padding:0 12px;max-width:100%}.kd .teams .row{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}.kd summary{min-height:44px;display:flex;align-items:center;cursor:pointer}.kd .open button{min-height:48px;padding:0 20px;border:0;border-radius:10px;background:rgb(17 99 160);color:rgb(255 255 255);font-weight:700}.kd input{min-height:44px;width:100%;max-width:420px}.kd .open{border-left:8px solid;padding:8px 12px;margin:8px 0;background:rgb(247 249 251);border-radius:8px}.kd table{width:100%;border-collapse:collapse}.kd td,.kd th{padding:6px;border-bottom:1px solid rgb(220 228 235);text-align:left}`}</style>
  <h1>Renkli kodlar</h1>
  <p>Kodu çağırın; ilgili ekip ve operasyon yöneticisi anında bildirim alır. Çağrı, onay, varış ve kapanış saatleri kayda geçer. Mavi kod yalnız ekibi çağırır; tıbbi müdahaleye yön vermez.</p>
  {msg&&<p role="status">{msg}</p>}<StaleBanner live={live}/>
  {live.status==='loading'&&<p role="status">Yükleniyor…</p>}{(live.status==='error'||live.status==='denied')&&<p role="alert">{live.error}</p>}
  {data&&<>
   {data.open.length>0&&<section aria-label="Açık kodlar"><h2>Açık kodlar</h2>{data.open.map(c=><div key={c.reference} className="open" style={{borderColor:RGB[c.color]}}>
    <b>{c.drill?'TATBİKAT · ':''}{c.label}</b> · {c.location} · {time(c.calledAt)} · onay {sn(c.ackSeconds)} · varış {sn(c.arriveSeconds)}
    {c.next&&<p>{c.next==='close'&&<label>Olay notu (zorunlu, hasta bilgisi yazmayın)<input value={notes[c.reference]??''} maxLength={300} onChange={e=>setNotes(n=>({...n,[c.reference]:e.target.value}))}/></label>}<button disabled={busy||(c.next==='close'&&(notes[c.reference]??'').trim().length<5)} onClick={()=>void send({action:'advance',reference:c.reference,step:c.next,...(c.next==='close'?{note:notes[c.reference]}:{})},()=>'Kaydedildi.')}>{NEXT[c.next]}</button></p>}
   </div>)}</section>}
   <form onSubmit={e=>{e.preventDefault();void send({action:'call',color,location:loc,drill},r=>r.result.duplicate?'Bu kod az önce aynı yerden çağrıldı; ekip yolda.':`Kod çağrıldı; ${r.result.notified??0} kişiye bildirim gitti.`).then(()=>{setColor('');});}}>
    <h2>Kod çağır</h2>
    <div className="colors" role="group" aria-label="Kod rengi">{data.colors.map(c=><button type="button" key={c.code} aria-pressed={color===c.code} style={{background:RGB[c.code]}} onClick={()=>setColor(c.code)}>{c.label}<small>{c.meaning}</small></button>)}</div>
    <label>Yer<br/><input required minLength={2} maxLength={80} placeholder="ör. 3. kat B blok koridor" value={loc} onChange={e=>setLoc(e.target.value)}/></label>
    <p><button className="main" type="submit" disabled={busy||!color}>Kodu çağır</button></p>
    {data.canDrill&&<details><summary>Diğer işlemler</summary><label><input type="checkbox" style={{width:'auto',minHeight:0}} checked={drill} onChange={e=>setDrill(e.target.checked)}/> Bu bir tatbikat</label></details>}
   </form>
   {data.canSetTeams&&<TeamSettings data={data} busy={busy} save={(c,units)=>void send({action:'teams',color:c,units},()=>'Kod ekibi kaydedildi.')}/>}
   {data.history.length>0&&<details><summary>Geçmiş ve süreler</summary><table><thead><tr><th>Kod</th><th>Yer</th><th>Saat</th><th>Onay</th><th>Varış</th></tr></thead><tbody>
    {data.history.map(c=><tr key={c.reference}><td>{c.drill?'Tatbikat · ':''}{c.label}</td><td>{c.location}</td><td>{time(c.calledAt)}</td><td>{sn(c.ackSeconds)}</td><td>{sn(c.arriveSeconds)}</td></tr>)}
   </tbody></table></details>}
  </>}
 </main></CorporateShell>;
}
