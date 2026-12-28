"use client";
// Hasta kabul: randevulu/randevusuz kayıt, provizyon ve sıra numarası. Kimlik alanı yoktur; yalnız takma hasta kodu girilir.
import { useState } from "react";
import type { HospitalToday } from "../../lib/clinical-file";
import { PROVISION_ERRORS } from "../../lib/visit-steps";
import { api, Req, StaleBanner, StateBox, useLive } from "../work-ui";
import { STATE_TEXT } from "./today";
import { Empty, hm, Page, Panel, PatientLink, span, STATE_TONE, Tag } from "./ui";

const EMPTY = { patientCode: "", entry: "basvuru", appointmentRef: "", branch: "", provision: "", provisionError: "" };
export default function Intake() {
  const live = useLive<HospitalToday>("/api/clinical?ekran=bugun", 20_000), d = live.data;
  const [form, setForm] = useState(EMPTY), [busy, setBusy] = useState(false), [error, setError] = useState(""), [ticket, setTicket] = useState<{ reference: string; queueNo: number; branch: string; code: string } | null>(null);
  const put = (k: keyof typeof EMPTY, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const ready = /^HST-SIM-\d{3}$/i.test(form.patientCode.trim()) && form.provision && (form.provision !== "hata" || form.provisionError) && (form.entry === "randevu" ? form.appointmentRef.trim() : form.branch);
  async function save(e: React.FormEvent) {
    e.preventDefault(); if (busy || !ready) return;
    setBusy(true); setError("");
    try { const code = form.patientCode.trim().toUpperCase(), r = await api<{ result: { reference: string; queueNo: number; branch: string } }>("/api/visits", { action: "open", ...form, patientCode: code }); setTicket({ ...r.result, code }); setForm(EMPTY); await live.reload(); window.dispatchEvent(new Event("klinorbis:refresh")); }
    catch (x) { setError(x instanceof Error ? x.message : "Kayıt yapılamadı."); } finally { setBusy(false); }
  }
  const today = d ? d.rows.filter((r) => r.openedAt >= Date.parse(`${d.day}T00:00:00+03:00`)).sort((a, b) => b.openedAt - a.openedAt) : [];
  return <Page path="/kabul" title="Hasta kabul" sub="Kayıt tamamlanınca hasta seçtiği branşın sırasına girer.">
    <StaleBanner live={live} />
    {ticket && <div className="hx-ticket" role="status"><b>{ticket.queueNo}</b><div><strong>{ticket.branch}</strong><span className="hx-sub">{ticket.code} · Sıra numarası</span></div><PatientLink reference={ticket.reference} code="Dosyayı aç" /></div>}
    {!d ? <StateBox live={live}>{null}</StateBox> : <div className="hx-split" data-side="left">
      {d.actor.canOpen ? <Panel title="Yeni kayıt"><form className="hx-body" onSubmit={(e) => void save(e)}>
        <label className="wk-field"><span>Takma hasta kodu <Req /></span><input value={form.patientCode} maxLength={11} autoComplete="off" placeholder="HST-SIM-001" onChange={(e) => put("patientCode", e.target.value.toUpperCase())} /></label>
        <fieldset className="hx-choice"><legend>Başvuru şekli</legend><label><input type="radio" name="entry" checked={form.entry === "basvuru"} onChange={() => put("entry", "basvuru")} />Randevusuz</label><label><input type="radio" name="entry" checked={form.entry === "randevu"} onChange={() => put("entry", "randevu")} />Randevulu</label></fieldset>
        {form.entry === "randevu" && <label className="wk-field"><span>Randevu numarası <Req /></span><input value={form.appointmentRef} maxLength={40} onChange={(e) => put("appointmentRef", e.target.value)} /></label>}
        <label className="wk-field"><span>{form.entry === "randevu" ? "Randevunun branşı" : "Hastanın seçtiği branş"} {form.entry === "basvuru" && <Req />}</span><select value={form.branch} onChange={(e) => put("branch", e.target.value)}><option value="">{form.entry === "randevu" ? "Randevu kaydından alınsın" : "Seçin"}</option>{d.branches.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}</select></label>
        <label className="wk-field"><span>Provizyon <Req /></span><select value={form.provision} onChange={(e) => put("provision", e.target.value)}><option value="">Seçin</option><option value="alindi">Alındı</option><option value="gerekmiyor">Gerekmiyor</option><option value="hata">Alınamadı</option></select></label>
        {form.provision === "hata" && <label className="wk-field"><span>Neden <Req /></span><select value={form.provisionError} onChange={(e) => put("provisionError", e.target.value)}><option value="">Seçin</option>{Object.entries(PROVISION_ERRORS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>}
        {error && <p className="wk-form-error" role="alert">{error}</p>}
        <button type="submit" className="wk-primary" disabled={busy || !ready}>{busy ? "Kaydediliyor…" : "Kaydet ve sıra ver"}</button><small className="hx-sub">Ad, kimlik numarası, telefon veya şikâyet yazılmaz.</small>
      </form></Panel> : <Panel title="Yeni kayıt"><Empty>Kayıt açma yetkisi hasta kabul, randevu, danışma ve acil birimlerindedir.</Empty></Panel>}
      <div className="hx-stack">
        <Panel title="Branş sıraları" note="Şu an bekleyen">{d.units.some((u) => u.waiting) ? <div className="hx-scroll"><table className="hx-table"><thead><tr><th>Branş</th><th className="num">Bekleyen</th><th className="num">İçeride</th><th>En uzun bekleme</th></tr></thead><tbody>{d.units.filter((u) => u.waiting).map((u) => <tr key={u.code}><td>{u.name}</td><td className="num">{u.waiting}</td><td className="num">{u.active}</td><td>{span(u.longest)}</td></tr>)}</tbody></table></div> : <Empty>Bekleyen hasta yok.</Empty>}</Panel>
        <Panel title="Bugünkü kayıtlar" note={`${today.length} kayıt`}>{today.length ? <div className="hx-scroll"><table className="hx-table" data-stack><thead><tr><th>Saat</th><th>Hasta</th><th>Branş</th><th className="num">Sıra</th><th>Başvuru</th><th>Provizyon</th><th>Durum</th></tr></thead><tbody>{today.slice(0, 60).map((r) => <tr key={r.reference}><td data-l="Saat">{hm(r.openedAt)}</td><td><PatientLink reference={r.reference} code={r.patientCode} tab="kabul" /></td><td data-l="Branş">{r.branch}</td><td data-l="Sıra" className="num">{r.queueNo}</td><td data-l="Başvuru">{r.entry === "randevu" ? "Randevulu" : "Randevusuz"}</td><td data-l="Provizyon">{{ alindi: "Alındı", gerekmiyor: "Gerekmiyor", hata: "Sorunlu", reddedildi: "Reddedildi" }[r.provision] ?? "Bekliyor"}</td><td data-l="Durum"><Tag tone={STATE_TONE[r.state]}>{STATE_TEXT[r.state]}</Tag></td></tr>)}</tbody></table></div> : <Empty>Bugün kayıt yok.</Empty>}</Panel>
      </div></div>}
  </Page>;
}
