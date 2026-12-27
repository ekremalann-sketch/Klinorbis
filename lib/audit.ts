import { createHmac } from "node:crypto";
import { desc,eq,sql,type SQL } from "drizzle-orm";
import { auditLogs,simopsGuard } from "../db/schema";

function canonical(value:unknown):string{
 if(value===null||typeof value!=="object")return JSON.stringify(value);
 if(Array.isArray(value))return `[${value.map(canonical).join(",")}]`;
 return `{${Object.entries(value as Record<string,unknown>).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}
export function auditHeadConflict(error:unknown){for(let i=0;i<6&&error;i++){if(String(error instanceof Error?error.message:error).includes("AUDIT_HEAD_CHANGED"))return true;error=typeof error==="object"&&error!==null&&"cause" in error?(error as {cause?:unknown}).cause:null;}return false;}
const guarded=new WeakMap<object,Promise<unknown>>();
async function guard(db:ReturnType<typeof import("../db").getDb>){
 const binding=(globalThis as typeof globalThis & {__KLINORBIS_DB?:object}).__KLINORBIS_DB!;
 if(!guarded.has(binding))guarded.set(binding,db.run(sql`CREATE TRIGGER IF NOT EXISTS audit_serial_head BEFORE INSERT ON audit_logs WHEN NEW.previous_hash != COALESCE((SELECT current_hash FROM audit_logs ORDER BY id DESC LIMIT 1),'GENESIS') BEGIN SELECT RAISE(ABORT,'AUDIT_HEAD_CHANGED'); END`).catch(e=>{guarded.delete(binding);throw e;}));
 await guarded.get(binding);
}
function keyedHash(body:unknown){
 const secret=(globalThis as typeof globalThis & {__KLINORBIS_SECURITY_ENV?:{auditHmacKey?:string}}).__KLINORBIS_SECURITY_ENV?.auditHmacKey;
 if(!secret||secret.length<32)throw new Error("Audit integrity key unavailable");
 return "hmac-v2:"+createHmac("sha256",secret).update(canonical(body)).digest("hex");
}
export async function appendAudit(db:ReturnType<typeof import("../db").getDb>,entry:{actor?:string;action:string;resource:string;result?:string;detail?:string}){
 await guard(db);
 for(let attempt=0;attempt<12;attempt++){
  const [last]=await db.select().from(auditLogs).orderBy(desc(auditLogs.id)).limit(1);
  const body={actor:entry.actor||"system",action:entry.action,resource:entry.resource,result:entry.result||"success",detail:entry.detail||null,previousHash:last?.currentHash||"GENESIS"};
  try{await db.insert(auditLogs).values({...body,currentHash:keyedHash(body)});return;}catch(e){if(!auditHeadConflict(e))throw e;}
 }
 throw new Error("Audit head contention; retry transaction");
}

export type AuditEntry={actor?:string;action:string;resource:string;result?:string;detail?:string};
export type AuditRow={actor:string;action:string;resource:string;result:string;detail:string|null;previousHash:string;currentHash:string};
/** Zincirin güncel başına göre denetim satırlarının değerlerini (hash dahil) sırayla hesaplar. */
export async function auditRows(db:ReturnType<typeof import("../db").getDb>,entries:AuditEntry[]):Promise<AuditRow[]>{
 await guard(db);
 const [last]=await db.select({currentHash:auditLogs.currentHash}).from(auditLogs).orderBy(desc(auditLogs.id)).limit(1);
 let previousHash=last?.currentHash||"GENESIS";
 return entries.map((entry)=>{
  const body={actor:entry.actor||"system",action:entry.action,resource:entry.resource,result:entry.result||"success",detail:entry.detail||null,previousHash};
  const currentHash=keyedHash(body);
  previousHash=currentHash;
  return {...body,currentHash};
 });
}
/** Denetim izini ana işlemle aynı batch içinde yazmak için hazır INSERT ifadeleri üretir (hash zinciri sırayla hesaplanır). */
export async function auditStatements(db:ReturnType<typeof import("../db").getDb>,entries:AuditEntry[]){
 return (await auditRows(db,entries)).map((row)=>db.insert(auditLogs).values(row));
}

type AuditDb=ReturnType<typeof import("../db").getDb>;
type BatchStatement=Parameters<AuditDb["batch"]>[0][number];

/** Koşul sağlanmıyorsa aynı batch'teki bütün yazımları geri aldıran ön koşul (tablo: simops_guard, CHECK ok=1). */
export function requireRow(db:AuditDb,condition:SQL):BatchStatement[]{
 const id=crypto.randomUUID();
 return [
  db.insert(simopsGuard).values({id,ok:sql`CASE WHEN EXISTS (${condition}) THEN 1 ELSE 0 END`}),
  db.delete(simopsGuard).where(eq(simopsGuard.id,id)),
 ];
}
function errorText(error:unknown){let out="";for(let i=0;i<6&&error;i++){out+=` ${String(error instanceof Error?error.message:error)}`;error=typeof error==="object"&&error!==null&&"cause" in error?(error as {cause?:unknown}).cause:null;}return out;}
/** Yalnız ön koşul ve benzersizlik ihlalleri "başka işlem araya girdi" sayılır; denetim hatası bu gruba girmez. */
export function isStateConflict(error:unknown){return /(CHECK|UNIQUE) constraint failed/i.test(errorText(error));}
/** Drizzle ifadesini ham D1 ifadesine çevirir (aynı batch'te ham SQL ile birlikte yazılabilsin). */
function toRaw(binding:D1Database,statement:BatchStatement|D1PreparedStatement):D1PreparedStatement{
 const query=(statement as {toSQL?:()=>{sql:string;params:unknown[]}}).toSQL?.();
 return query?binding.prepare(query.sql).bind(...query.params):statement as D1PreparedStatement;
}
/** commitWithAudit'in ham D1 ifadelerini de kabul eden biçimi: iş kaydı, yatak olayı, bildirim ve denetim tek işlemde yazılır. */
export async function commitAllWithAudit(db:AuditDb,statements:(BatchStatement|D1PreparedStatement)[],entries:AuditEntry[]){
 const binding=(globalThis as typeof globalThis & {__KLINORBIS_DB?:D1Database}).__KLINORBIS_DB!;
 const raw=statements.map((s)=>toRaw(binding,s));
 for(let attempt=0;;attempt++){
  const audits=(await auditStatements(db,entries)).map((s)=>toRaw(binding,s));
  try{return await binding.batch([...raw,...audits]);}
  catch(error){if(!auditHeadConflict(error)||attempt>=AUDIT_ATTEMPTS)throw error;await pause(attempt);}
 }
}
const AUDIT_ATTEMPTS=40;
const pause=(attempt:number)=>new Promise<void>((resolve)=>setTimeout(resolve,Math.floor(Math.random()*Math.min(60,4+attempt*4))));

/** Durum değişikliklerini ve HMAC zincirli denetim kaydını tek atomik batch içinde yazar; denetim başarısız olursa tüm işlem geri alınır.
 *  Yoğun anda denetim zincirinin başı değişirse kullanıcıya yansıtmadan yeniden dener. */
export async function commitWithAudit(db:AuditDb,statements:BatchStatement[],entries:AuditEntry[]){
 for(let attempt=0;;attempt++){
  const audits=await auditStatements(db,entries);
  const all=[...statements,...audits] as [BatchStatement,...BatchStatement[]];
  try{
   return await db.batch(all);
  }catch(error){
   if(!auditHeadConflict(error)||attempt>=AUDIT_ATTEMPTS)throw error;
   await pause(attempt);
  }
 }
}
