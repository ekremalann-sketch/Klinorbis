"use client";
// İstem adımlarının düğmeleri ve pencereleri. Hangi adımın kime açık olduğunu sunucu söyler (orderView.actions).
import { useState } from "react";
import type { OrderView } from "../../lib/clinical-file";
import { askNumber, readNumber, readResult, showNumber } from "../../lib/tr-number";
import { api, FormDialog, Req } from "../work-ui";
import { dm } from "./ui";

type Row = { name: string; value: string; unit: string; low: string; high: string };
const TEXT: Record<string, { title: string; label: string; hint: string; submit: string }> = {
  report: { title: "Rapor yaz", label: "Rapor metni", hint: "Rapor başka bir uzman onaylayınca hekime iletilir.", submit: "Raporu onaya gönder" },
  answer: { title: "Konsültasyonu cevapla", label: "Cevap", hint: "Cevap istemi yapan hekime iletilir.", submit: "Cevabı gönder" },
  perform: { title: "Yapılan işlemi kaydet", label: "İşlem kaydı", hint: "Ne yapıldığını ve kullanılanları yazın.", submit: "İşlemi kaydet" },
};
const REASON: Record<string, string> = { refuse: "Numuneyi reddet", return: "Düzeltmeye gönder", correct: "Onaylı sonucu düzelt", decline: "İstemi geri çevir", cancel: "İstemi iptal et" };
const DONE: Record<string, string> = { collect: "Numune alındı", receive: "Numune kabul edildi", refuse: "Numune reddedildi, istemi yapan bilgilendirildi", run: "Çalışıldı olarak kaydedildi", result: "Sonuç uzman onayına gönderildi", schedule: "Randevu verildi", shoot: "Çekim kaydedildi", report: "Rapor onaya gönderildi", approve: "Onaylandı, hekime bildirildi", return: "Düzeltmeye gönderildi", correct: "Düzeltmeye alındı; yeni sürüm başka uzmanın onayını bekler", take: "Konsültasyon üstlenildi", answer: "Cevap hekime iletildi", perform: "İşlem kaydedildi", decline: "İstem geri çevrildi", cancel: "İstem iptal edildi" };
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
    if (name === "result") setRows((order.previous.at(-1)?.results.length ? order.previous.at(-1)!.results : order.template.length ? order.template : [{ name: order.name, unit: null, low: null, high: null }]).map((p) => ({ name: p.name, value: "value" in p ? String(p.value) : "", unit: p.unit ?? "", low: p.low?.toString().replace(".", ",") ?? "", high: p.high?.toString().replace(".", ",") ?? "" })));
    setStep(name);
  };
  const actions = order.actions.filter((a) => !only || only.includes(a.step)), put = (i: number, k: keyof Row, v: string) => setRows((list) => list.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  if (!actions.length) return null;
  const doubts = rows.flatMap((r, i) => (["value", "low", "high"] as const).flatMap((k) => { const n = k === "value" ? readResult(r[k]) : readNumber(r[k]); return n.kind === "ambiguous" ? [{ i, k, name: `${r.name} ${{ value: "sonucu", low: "alt sınırı", high: "üst sınırı" }[k]}`, typed: r[k], options: n.options }] : []; }));
  const reason = step && REASON[step], form = step && TEXT[step], who = `${order.patientCode} · ${order.name}`, close = () => setStep(null);
  return <div className="hx-row">
    {actions.map((a) => <button key={a.step} type="button" className={PRIMARY.includes(a.step) ? "wk-primary" : "wk-secondary"} disabled={busy} onClick={() => void start(a.step)}>{a.label}</button>)}
    <FormDialog open={step === "receive"} title="Numuneyi kabul et" description={who} submitLabel="Kabul et" submitDisabled={text.trim().length < 6} onClose={close} onSubmit={() => send("receive", { barcode: text })}>
      <label className="wk-field"><span>Numune barkodu <Req /></span><input value={text} autoComplete="off" maxLength={20} onChange={(e) => setText(e.target.value.toUpperCase())} /></label><small className="wk-hint">Barkodu okutun. Etiketteki barkod istemle eşleşmezse kabul edilmez.</small>
    </FormDialog>
    <FormDialog open={step === "schedule"} title="Randevu ver" description={who} submitLabel="Kaydet" submitDisabled={!text} onClose={close} onSubmit={() => send("schedule", { scheduledAt: new Date(text).getTime() })}>
      <label className="wk-field"><span>Çekim saati <Req /></span><input type="datetime-local" value={text} onChange={(e) => setText(e.target.value)} /></label>
    </FormDialog>
    <FormDialog open={step === "result"} title="Sonuç gir" description={who} submitLabel="Uzman onayına gönder" submitDisabled={!rows.length || rows.some((r) => !r.name.trim() || !r.value.trim()) || doubts.length > 0} onClose={close} onSubmit={() => send("result", { results: rows })}>
      <div className="hx-results"><div aria-hidden="true"><span>Parametre</span><span>Sonuç</span><span>Birim</span><span>Alt sınır</span><span>Üst sınır</span></div>
        {rows.map((r, i) => <div key={i} role="group" aria-label={r.name || `Satır ${i + 1}`}><input aria-label="Parametre" value={r.name} onChange={(e) => put(i, "name", e.target.value)} /><input aria-label={`${r.name} sonucu`} data-autofocus={i === 0 || undefined} placeholder="Sonuç" value={r.value} onChange={(e) => put(i, "value", e.target.value)} /><input aria-label="Birim" placeholder="Birim" value={r.unit} onChange={(e) => put(i, "unit", e.target.value)} /><input aria-label="Alt sınır" placeholder="Alt" inputMode="decimal" value={r.low} onChange={(e) => put(i, "low", e.target.value)} /><input aria-label="Üst sınır" placeholder="Üst" inputMode="decimal" value={r.high} onChange={(e) => put(i, "high", e.target.value)} /></div>)}
      </div>
      {doubts.map((q) => <div key={`${q.i}${q.k}`} className="hx-ask" role="alert"><span><b>{q.name}</b> &quot;{q.typed}&quot; iki türlü okunabilir. {askNumber(q.options)}</span><div className="hx-row">{q.options.map((o) => <button key={o} type="button" className="wk-secondary" onClick={() => put(q.i, q.k, o)}>{o}</button>)}</div></div>)}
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

/** Sonuç tablosu. Karşılaştırma yalnız girilen iki sayıyladır; değer sayı olarak okunamıyorsa hiç gösterilmez. */
export function ResultTable({ results }: { results: OrderView["results"] }) {
  if (!results.length) return null;
  const range = (low: number | null, high: number | null) => (low === null && high === null ? "—" : `${low === null ? "…" : showNumber(low)} – ${high === null ? "…" : showNumber(high)}`), side = { alt: "↓ Aralığın altında", ust: "↑ Aralığın üstünde", ic: "Aralıkta" };
  return <div className="hx-scroll"><table className="hx-table"><thead><tr><th>Parametre</th><th className="num">Sonuç</th><th>Birim</th><th>Laboratuvarın aralığı</th><th>Aralıkla karşılaştırma</th></tr></thead><tbody>
    {results.map((r, i) => <tr key={i}><td>{r.name}</td><td className="num"><b>{showNumber(r.value)}</b></td><td>{r.unit ?? "—"}</td><td>{range(r.low, r.high)}</td><td>{r.side === "alt" || r.side === "ust" ? <span className="hx-tag" data-tone="warn">{side[r.side]}</span> : r.side ? side.ic : "—"}</td></tr>)}
  </tbody></table></div>;
}
/** Eski sürümler: kim girdi, kim onayladı, neden düzeltildi. */
export function PreviousVersions({ order }: { order: OrderView }) {
  if (!order.previous.length) return null;
  return <div className="hx-body">{order.previous.slice().reverse().map((v) => <article key={v.revision} className="hx-record" data-old="true"><header><span><b>{v.revision}. sürüm{v.approvedAt ? " · onaylıydı" : " · onaylanmadı"}</b> · Giren: {v.by}{v.approvedBy ? ` · Onaylayan: ${v.approvedBy}` : ""}</span><time>{dm(v.at)}</time></header>{v.reason && <p>Düzeltme gerekçesi: {v.reason}{v.reasonBy ? ` (${v.reasonBy})` : ""}</p>}<ResultTable results={v.results} />{v.report && <p className="hx-text">{v.report}</p>}</article>)}</div>;
}
