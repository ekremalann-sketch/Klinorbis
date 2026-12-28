"use client";
// Laboratuvar, görüntüleme ve konsültasyon/işlem iş listeleri. Aynı liste, istem türüne göre açılır.
import { useState } from "react";
import type { OrderView, Worklist } from "../../lib/clinical-file";
import { ORDER_STATUS } from "../../lib/visit-steps";
import { Receipt, StaleBanner, StateBox, useLive } from "../work-ui";
import { Stages } from "./file-view";
import { OrderActions, PreviousVersions, ResultTable } from "./order-actions";
import { dm, Empty, ORDER_TONE, Page, Panel, PatientLink, span, Tag } from "./ui";

const SCREENS = {
  laboratuvar: { title: "Laboratuvar iş listesi", sub: "İstem, numune, kabul, çalışma, sonuç ve uzman onayı. Sonucu giren kişi onaylayamaz.", kinds: "lab", stages: ["istendi", "numune_alindi", "numune_reddedildi", "kabul_edildi", "calisildi", "sonuc_girildi"] },
  goruntuleme: { title: "Görüntüleme iş listesi", sub: "İstem, randevu, çekim, rapor ve onay. Raporu yazan kişi onaylayamaz.", kinds: "goruntuleme", stages: ["istendi", "siraya_alindi", "cekildi", "rapor_yazildi"] },
  konsultasyon: { title: "Konsültasyon ve işlemler", sub: "Biriminizden istenen konsültasyonlar ve yapılacak işlemler.", kinds: "konsultasyon,islem", stages: ["istendi", "kabul_edildi"] },
} as const;

export default function WorklistScreen({ screen }: { screen: keyof typeof SCREENS }) {
  const s = SCREENS[screen], [done, setDone] = useState(false), [stage, setStage] = useState(""), [find, setFind] = useState(""), [openRow, setOpenRow] = useState<string | null>(null), [receipt, setReceipt] = useState(""), [error, setError] = useState("");
  const live = useLive<Worklist>(`/api/clinical?ekran=liste&tur=${s.kinds}${done ? "&durum=biten" : ""}`, 15_000), d = live.data, q = find.trim().toUpperCase();
  const ok = (m: string) => { setReceipt(m); setError(""); void live.reload(); window.dispatchEvent(new Event("klinorbis:refresh")); }, bad = (m: string) => { setError(m); void live.reload(); };
  const items = d?.items.filter((o) => (stage === "geciken" ? o.late : !stage || o.status === stage) && (!q || [o.patientCode, o.barcode ?? "", o.name.toLocaleUpperCase("tr"), o.reference].some((x) => x.includes(q)))) ?? [];
  const chip = (key: string, label: string, n: number, alert?: boolean) => <button key={key} type="button" aria-pressed={!done && stage === key} data-alert={alert} onClick={() => { setDone(false); setStage(key); }}><b>{n}</b><span>{label}</span></button>;
  const all = done ? [] : d?.items ?? [];
  const times = (o: OrderView) => ([["Numune", o.collectedAt], ["Kabul", o.kind === "goruntuleme" ? null : o.receivedAt], ["Randevu", o.scheduledAt], [o.kind === "goruntuleme" ? "Çekim" : "Çalışma", o.performedAt], ["Sonuç", o.resultedAt], ["Onay", o.approvedAt]] as [string, number | null][]).filter(([, t]) => t);
  return <Page path={`/${screen}`} title={s.title} sub={s.sub} actions={<div className="hx-search"><input aria-label="Barkod, hasta kodu veya hizmet ara" placeholder="Barkod, hasta kodu veya hizmet" value={find} onChange={(e) => setFind(e.target.value)} /></div>}>
    <StaleBanner live={live} /><Receipt text={receipt} onClose={() => setReceipt("")} />{error && <div className="wk-alert" role="alert"><b>İşlem yapılmadı.</b> {error}</div>}
    <div className="hx-strip" role="group" aria-label="Duruma göre süz">{chip("", "Açık istem", done ? 0 : all.length)}{s.stages.map((k) => chip(k, ORDER_STATUS[k], all.filter((o) => o.status === k).length))}{chip("geciken", "Hedefi aşan", all.filter((o) => o.late).length, all.some((o) => o.late))}<button type="button" aria-pressed={done} onClick={() => { setDone(true); setStage(""); }}><b>{done && d ? d.items.length : "›"}</b><span>Sonuçlanan (7 gün)</span></button></div>
    {!d ? <StateBox live={live}>{null}</StateBox> : <Panel title={done ? "Sonuçlananlar" : stage ? (stage === "geciken" ? "Hedef süresini aşanlar" : ORDER_STATUS[stage]) : "Açık istemler"} note={`${items.length} istem`}>
      {!items.length ? <Empty>Bu durumda istem yok.</Empty> : <div className="hx-scroll"><table className="hx-table" data-stack><thead><tr><th>Hasta</th><th>Hizmet</th><th>{screen === "laboratuvar" ? "Numune / barkod" : "Not"}</th><th>İsteyen</th><th>Durum</th><th>Süre</th><th>İşlem</th></tr></thead><tbody>
        {items.slice(0, 120).map((o) => [<tr key={o.reference} data-selected={openRow === o.reference}><td><PatientLink reference={o.visit} code={o.patientCode} tab="istemler" />{o.priority === "Acil" && <> <Tag tone="bad">Acil</Tag></>}</td><td data-l="Hizmet"><b>{o.name}</b>{screen === "konsultasyon" && <small>{o.unit}</small>}</td>
          <td data-l={screen === "laboratuvar" ? "Numune" : "Not"}>{screen === "laboratuvar" ? <>{o.specimen ?? "—"}{o.barcode && <small>{o.barcode}</small>}</> : o.scheduledAt && screen === "goruntuleme" ? `Randevu ${dm(o.scheduledAt)}` : o.note ?? "—"}</td><td data-l="İsteyen">{o.requestedUnit}<small>{dm(o.createdAt)}</small></td><td data-l="Durum"><Tag tone={ORDER_TONE(o.status)}>{o.statusText}</Tag>{o.correcting && <small>Onaylı sonuç düzeltiliyor</small>}{o.corrected && <small>Düzeltilmiş sonuç</small>}<Stages order={o} /></td><td data-l="Süre" className={o.late ? "late" : undefined}>{span(o.minutes)}{o.late && <small className="hx-late">hedefi aştı</small>}</td>
          <td className="wide"><div className="hx-row"><OrderActions order={o} onDone={ok} onError={bad} /><button type="button" className="hx-code" aria-expanded={openRow === o.reference} onClick={() => setOpenRow(openRow === o.reference ? null : o.reference)}>{openRow === o.reference ? "Kapat" : "Ayrıntı"}</button></div></td></tr>,
          openRow === o.reference && <tr key={`${o.reference}-d`}><td colSpan={7} className="wide"><div className="hx-body"><span className="hx-sub">{times(o).map(([n, t]) => `${n} ${dm(t!)}`).join(" · ") || "Henüz adım yok."}{o.resultedBy ? ` · Giren: ${o.resultedBy}` : ""}{o.approvedBy ? ` · Onaylayan: ${o.approvedBy}` : ""}</span>{o.reason && <span>Gerekçe: {o.reason}</span>}{o.note && <span>İstem notu: {o.note}</span>}<ResultTable results={o.results} />{o.report && <p className="hx-text">{o.report}</p>}<PreviousVersions order={o} />{o.hidden && <span className="hx-sub">Sonuç içeriği yalnız istemi yürüten birime ve hastayı izleyen ekibe açıktır.</span>}</div></td></tr>])}
      </tbody></table></div>}</Panel>}
  </Page>;
}
