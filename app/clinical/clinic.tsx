"use client";
// Poliklinik hekim ekranı: solda sıra ve hekimin hastaları, sağda seçilen hastanın dosyası.
import { useState } from "react";
import type { HospitalToday } from "../../lib/clinical-file";
import { api, FormDialog, Receipt, Req, StaleBanner, StateBox, useLive } from "../work-ui";
import { FileView } from "./file-view";
import { STATE_TEXT } from "./today";
import { Empty, hm, Page, Panel, span, STATE_TONE, Tag } from "./ui";

type Row = HospitalToday["rows"][number];
export default function Clinic() {
  const live = useLive<HospitalToday>("/api/clinical?ekran=bugun", 15_000), d = live.data;
  const [picked, setPicked] = useState<string | null>(null), [unit, setUnit] = useState(""), [call, setCall] = useState<Row | null>(null), [room, setRoom] = useState(""), [receipt, setReceipt] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const clinical = d?.rows.filter((r) => (!unit || r.unitCode === unit) && (d.actor.role === "operations_manager" || d.actor.unitCodes.includes(r.unitCode))) ?? [];
  const waiting = clinical.filter((r) => r.state === "bekleyen").sort((a, b) => a.openedAt - b.openedAt), active = clinical.filter((r) => ["islemde", "sonuc", "yatan", "cikis"].includes(r.state)).sort((a, b) => b.unseen - a.unseen || a.openedAt - b.openedAt);
  const next = waiting[0], units = [...new Map(d?.rows.map((r) => [r.unitCode, r.unit]) ?? [])], doctor = d?.actor.role === "clinician";
  const act = async (body: Record<string, unknown>, message: string) => { await api("/api/visits", body); setReceipt(message); setError(""); await live.reload(); window.dispatchEvent(new Event("klinorbis:refresh")); };
  async function take(r: Row) { if (busy) return; setBusy(true); try { await act({ action: "accept", reference: r.queueStep }, `${r.patientCode} muayeneye alındı.`); setPicked(r.reference); } catch (e) { setError(e instanceof Error ? e.message : "İşlem tamamlanamadı."); await live.reload(); } finally { setBusy(false); } }
  const line = (r: Row, queue: boolean) => <tr key={r.reference} data-selected={picked === r.reference}><td className="num"><b>{r.queueNo}</b></td><td><button type="button" className="hx-code" onClick={() => setPicked(r.reference)}>{r.patientCode}</button><small>{hm(r.openedAt)} · {r.entry === "randevu" ? "Randevulu" : "Randevusuz"}{!doctor ? ` · ${r.unit}` : ""}</small></td><td>{queue ? <>{span(r.waitMinutes)}{r.calledAt ? <small>Oda {r.room}</small> : null}</> : <><Tag tone={r.unseen ? "ok" : STATE_TONE[r.state]}>{r.unseen ? `${r.unseen} yeni sonuç` : STATE_TEXT[r.state]}</Tag>{r.tests > 0 && <small>{r.testsReady}/{r.tests} sonuç</small>}</>}</td></tr>;
  return <Page path="/poliklinik" title="Poliklinik" sub={d ? `${d.actor.units.join(", ") || "Bütün poliklinikler"} · ${waiting.length} bekleyen · ${active.length} süren` : undefined} actions={d && units.length > 1 && !doctor ? <label className="hx-row"><span className="sr-only">Birim</span><select value={unit} onChange={(e) => setUnit(e.target.value)}><option value="">Bütün birimler</option>{units.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></label> : undefined}>
    <StaleBanner live={live} /><Receipt text={receipt} onClose={() => setReceipt("")} />{error && <div className="wk-alert" role="alert"><b>İşlem yapılmadı.</b> {error}</div>}
    {!d ? <StateBox live={live}>{null}</StateBox> : <div className="hx-split" data-side="left">
      <div className="hx-stack">
        <Panel title="Sıradaki hasta">{next ? <div className="hx-body"><div className="hx-row"><b>Sıra {next.queueNo}</b><button type="button" className="hx-code" onClick={() => setPicked(next.reference)}>{next.patientCode}</button><span className="hx-sub">{span(next.waitMinutes)} bekliyor{next.calledAt ? ` · çağrıldı, oda ${next.room}` : ""}</span></div>{next.canTake && <div className="hx-row"><button type="button" className="wk-secondary" onClick={() => { setRoom(next.room ?? ""); setCall(next); }}>{next.calledAt ? "Yeniden çağır" : "Çağır"}</button><button type="button" className="wk-primary" disabled={busy} onClick={() => void take(next)}>Muayeneye al</button></div>}</div> : <Empty>Bekleyen hasta yok.</Empty>}</Panel>
        <Panel title="Sıra" note={`${waiting.length} bekleyen`}>{waiting.length ? <table className="hx-table hx-queue"><thead><tr><th className="num">Sıra</th><th>Hasta</th><th>Bekleme</th></tr></thead><tbody>{waiting.slice(0, 40).map((r) => line(r, true))}</tbody></table> : <Empty>Sıra boş.</Empty>}</Panel>
        <Panel title="Süren hastalar" note={`${active.length} hasta`}>{active.length ? <table className="hx-table hx-queue"><thead><tr><th className="num">Sıra</th><th>Hasta</th><th>Durum</th></tr></thead><tbody>{active.slice(0, 60).map((r) => line(r, false))}</tbody></table> : <Empty>Süren hasta yok.</Empty>}</Panel>
      </div>
      <div className="hx-stack" id="dosya">{picked ? <FileView key={picked} reference={picked} initial={clinical.find((r) => r.reference === picked)?.unseen ? "sonuclar" : "muayene"} showLink /> : <Panel title="Hasta dosyası"><Empty>Sıradan veya süren hastalardan birini seçin. Muayene kaydı, istemler ve sonuçlar burada açılır.</Empty></Panel>}</div>
    </div>}
    <FormDialog open={!!call} title="Hastayı çağır" description={call ? `Sıra ${call.queueNo} · ${call.patientCode}` : ""} submitLabel="Çağır" submitDisabled={!room.trim()} onClose={() => setCall(null)} onSubmit={async () => { await act({ action: "call", reference: call!.queueStep, room }, `Sıra ${call!.queueNo}, oda ${room} için çağrıldı.`); setCall(null); }}><label className="wk-field"><span>Oda <Req /></span><input value={room} maxLength={20} onChange={(e) => setRoom(e.target.value)} /></label></FormDialog>
  </Page>;
}
