"use client";
// İstem adımlarının düğmeleri ve pencereleri. Hangi adımın kime açık olduğunu sunucu söyler (orderView.actions).
import { useState } from "react";
import type { OrderView } from "../../lib/clinical-file";
import { api, FormDialog, Req } from "../work-ui";

type Row = { name: string; value: string; unit: string; low: string; high: string };
const TEXT: Record<string, { title: string; label: string; hint: string; submit: string }> = {
  report: { title: "Rapor yaz", label: "Rapor metni", hint: "Rapor başka bir uzman onaylayınca hekime iletilir.", submit: "Raporu onaya gönder" },
  answer: { title: "Konsültasyonu cevapla", label: "Cevap", hint: "Cevap istemi yapan hekime iletilir.", submit: "Cevabı gönder" },
  perform: { title: "Yapılan işlemi kaydet", label: "İşlem kaydı", hint: "Ne yapıldığını ve kullanılanları yazın.", submit: "İşlemi kaydet" },
};
const REASON: Record<string, string> = { refuse: "Numuneyi reddet", return: "Düzeltmeye gönder", decline: "İstemi geri çevir", cancel: "İstemi iptal et" };
const DONE: Record<string, string> = { collect: "Numune alındı", receive: "Numune kabul edildi", refuse: "Numune reddedildi, istemi yapan bilgilendirildi", run: "Çalışıldı olarak kaydedildi", result: "Sonuç uzman onayına gönderildi", schedule: "Randevu verildi", shoot: "Çekim kaydedildi", report: "Rapor onaya gönderildi", approve: "Onaylandı, hekime bildirildi", return: "Düzeltmeye gönderildi", take: "Konsültasyon üstlenildi", answer: "Cevap hekime iletildi", perform: "İşlem kaydedildi", decline: "İstem geri çevrildi", cancel: "İstem iptal edildi" };
const PRIMARY = ["collect", "receive", "run", "result", "shoot", "report", "approve", "answer", "perform"];

export function OrderActions({ order, onDone, onError, only }: { order: OrderView; onDone: (message: string) => void; onError: (message: string) => void; only?: string[] }) {
  const [step, setStep] = useState<string | null>(null), [busy, setBusy] = useState(false), [text, setText] = useState(""), [rows, setRows] = useState<Row[]>([]);
  const send = async (name: string, extra: Record<string, unknown> = {}) => {
    const r = await api<{ result: { barcode: string | null } }>("/api/clinical", { action: "advance", reference: order.reference, step: name, ...extra });
    setStep(null); onDone(`${order.patientCode} · ${order.name}: ${DONE[name]}.${name === "collect" && r.result.barcode ? ` Barkod: ${r.result.barcode}` : ""}`);
  };
  const start = async (name: string) => {
    if (["collect", "run", "shoot", "approve", "take"].includes(name)) {
      if (busy) return;
      setBusy(true);
      try { await send(name); } catch (e) { onError(e instanceof Error ? e.message : "İşlem tamamlanamadı."); } finally { setBusy(false); }
      return;
    }
    setText("");
    if (name === "result") setRows((order.template.length ? order.template : [{ name: order.name, unit: null, low: null, high: null }]).map((p) => ({ name: p.name, value: "", unit: p.unit ?? "", low: p.low?.toString().replace(".", ",") ?? "", high: p.high?.toString().replace(".", ",") ?? "" })));
    setStep(name);
  };
  const actions = order.actions.filter((a) => !only || only.includes(a.step)), put = (i: number, k: keyof Row, v: string) => setRows((list) => list.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  if (!actions.length) return null;
  const reason = step && REASON[step], form = step && TEXT[step], who = `${order.patientCode} · ${order.name}`, close = () => setStep(null);
  return <div className="hx-row">
    {actions.map((a) => <button key={a.step} type="button" className={PRIMARY.includes(a.step) ? "wk-primary" : "wk-secondary"} disabled={busy} onClick={() => void start(a.step)}>{a.label}</button>)}
    <FormDialog open={step === "receive"} title="Numuneyi kabul et" description={who} submitLabel="Kabul et" submitDisabled={text.trim().length < 6} onClose={close} onSubmit={() => send("receive", { barcode: text })}>
      <label className="wk-field"><span>Numune barkodu <Req /></span><input value={text} autoComplete="off" maxLength={20} onChange={(e) => setText(e.target.value.toUpperCase())} /></label><small className="wk-hint">Barkodu okutun. Etiketteki barkod istemle eşleşmezse kabul edilmez.</small>
    </FormDialog>
    <FormDialog open={step === "schedule"} title="Randevu ver" description={who} submitLabel="Kaydet" submitDisabled={!text} onClose={close} onSubmit={() => send("schedule", { scheduledAt: new Date(text).getTime() })}>
      <label className="wk-field"><span>Çekim saati <Req /></span><input type="datetime-local" value={text} onChange={(e) => setText(e.target.value)} /></label>
    </FormDialog>
    <FormDialog open={step === "result"} title="Sonuç gir" description={who} submitLabel="Uzman onayına gönder" submitDisabled={!rows.length || rows.some((r) => !r.name.trim() || !r.value.trim())} onClose={close} onSubmit={() => send("result", { results: rows })}>
      <div className="hx-results"><div aria-hidden="true"><span>Parametre</span><span>Sonuç</span><span>Birim</span><span>Alt sınır</span><span>Üst sınır</span></div>
        {rows.map((r, i) => <div key={i} role="group" aria-label={r.name || `Satır ${i + 1}`}><input aria-label="Parametre" value={r.name} onChange={(e) => put(i, "name", e.target.value)} /><input aria-label={`${r.name} sonucu`} data-autofocus={i === 0 || undefined} placeholder="Sonuç" value={r.value} onChange={(e) => put(i, "value", e.target.value)} /><input aria-label="Birim" placeholder="Birim" value={r.unit} onChange={(e) => put(i, "unit", e.target.value)} /><input aria-label="Alt sınır" placeholder="Alt" inputMode="decimal" value={r.low} onChange={(e) => put(i, "low", e.target.value)} /><input aria-label="Üst sınır" placeholder="Üst" inputMode="decimal" value={r.high} onChange={(e) => put(i, "high", e.target.value)} /></div>)}
      </div>
      <button type="button" className="wk-link" onClick={() => setRows((l) => [...l, { name: "", value: "", unit: "", low: "", high: "" }])}>Satır ekle</button>
      <small className="wk-hint">Referans aralığını laboratuvar girer. Sistem yalnız sayıyı aralıkla karşılaştırır, sonucu yorumlamaz.</small>
    </FormDialog>
    <FormDialog open={!!form} title={form ? form.title : ""} description={<>{who}{order.note && <><br />İstem notu: {order.note}</>}</>} submitLabel={form ? form.submit : ""} submitDisabled={text.trim().length < 10} onClose={close} onSubmit={() => send(step!, { text })}>
      <label className="wk-field"><span>{form ? form.label : ""} <Req /></span><textarea rows={8} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} /></label><small className="wk-hint">{form ? form.hint : ""} Ad, kimlik veya telefon yazmayın.</small>
    </FormDialog>
    <FormDialog open={!!reason} danger title={reason || ""} description={who} submitLabel={reason || ""} submitDisabled={text.trim().length < 5} onClose={close} onSubmit={() => send(step!, { reason: text })}>
      <label className="wk-field"><span>Gerekçe <Req /></span><textarea rows={3} maxLength={300} value={text} onChange={(e) => setText(e.target.value)} /></label><small className="wk-hint">En az 5 karakter. İlgili kişi gerekçeyi görür.</small>
    </FormDialog>
  </div>;
}

/** Sonuç tablosu. "Aralık dışı" yalnız girilen iki sayıyla karşılaştırmadır; klinik anlam taşımaz. */
export function ResultTable({ order }: { order: OrderView }) {
  if (!order.results.length) return null;
  const range = (low: number | null, high: number | null) => (low === null && high === null ? "—" : `${low?.toLocaleString("tr-TR", { maximumFractionDigits: 4 }) ?? "…"} – ${high?.toLocaleString("tr-TR", { maximumFractionDigits: 4 }) ?? "…"}`);
  return <div className="hx-scroll"><table className="hx-table"><thead><tr><th>Parametre</th><th className="num">Sonuç</th><th>Birim</th><th>Laboratuvarın aralığı</th><th>Aralıkla karşılaştırma</th></tr></thead><tbody>
    {order.results.map((r, i) => <tr key={i}><td>{r.name}</td><td className="num"><b>{r.value}</b></td><td>{r.unit ?? "—"}</td><td>{range(r.low, r.high)}</td><td>{r.side ? <Tagged side={r.side} /> : r.low === null && r.high === null ? "—" : "Aralıkta"}</td></tr>)}
  </tbody></table></div>;
}
const Tagged = ({ side }: { side: "alt" | "ust" }) => <span className="hx-tag" data-tone="warn">{side === "alt" ? "↓ Aralığın altında" : "↑ Aralığın üstünde"}</span>;
