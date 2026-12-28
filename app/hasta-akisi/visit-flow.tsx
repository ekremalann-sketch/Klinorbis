"use client";
// Hasta akışı: kayıt, sıra, tetkik, yatış, taburcu ve çıkış adımları. Kurallar sunucuda uygulanır (lib/patient-visits.ts);
// ekran yalnız sunucunun izin verdiği işlemi gösterir. Kimlik alanı yoktur; hasta yalnız kurgusal kodla görünür.
import { useState } from "react";
import type { StepView } from "../../lib/patient-visits";
import { DELIVERY_STEPS, PROVISION_ERRORS, STEP_STATUS } from "../../lib/visit-steps";
import CorporateShell from "../corporate-shell";
import { useQueryParam } from "../use-query";
import { api, FormDialog, Opt, Receipt, Req, StaleBanner, StateBox, useLive } from "../work-ui";
import { VisitDialogs, type Board, type VisitDialog } from "./visit-dialogs";
import "../flow.css";

type Detail = NonNullable<Board["detail"]>;
type Dialog = VisitDialog | null;
const PROVISION: Record<string, string> = { alindi: "Alındı", gerekmiyor: "Gerekmiyor", hata: "Sorunlu, provizyon biriminde", reddedildi: "Reddedildi", bekliyor: "Bekliyor" };
const OUTCOME: Record<string, string> = { taburcu: "Taburcu oldu", ayaktan: "Ayaktan çıkış yaptı", ayrildi: "İptal edildi" };
const clock = (t: number) => new Date(t).toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const span = (m: number) => (m < 60 ? `${m} dk` : `${Math.floor(m / 60)} sa ${m % 60} dk`);
const EMPTY = { patientCode: "", entry: "basvuru", appointmentRef: "", branch: "", provision: "", provisionError: "" };

export default function VisitFlow() {
  const linked = useQueryParam("ziyaret");
  const [picked, setPicked] = useState<string | null>(null), [view, setView] = useState<"adimlar" | "ziyaretler" | "kapali" | "ayarlar">("adimlar");
  const selected = picked ?? linked;
  const live = useLive<Board>(`/api/visits?${selected ? `ziyaret=${encodeURIComponent(selected)}&` : ""}${view === "kapali" ? "durum=kapali" : ""}`, 15_000);
  // Seçim değişirken önceki liste ekranda kalır.
  const [last, setLast] = useState<Board | null>(null);
  if (live.data && live.data !== last) setLast(live.data);
  const data = live.data ?? (live.status === "loading" ? last : null);
  const [busy, setBusy] = useState(false), [receipt, setReceipt] = useState(""), [error, setError] = useState("");
  const [openForm, setOpenForm] = useState(false), [form, setForm] = useState(EMPTY), [dialog, setDialog] = useState<Dialog>(null);

  const send = async (body: Record<string, unknown>, done: string) => { await api("/api/visits", body); setReceipt(done); setError(""); await live.reload(); window.dispatchEvent(new Event("klinorbis:refresh")); };
  async function run(body: Record<string, unknown>, done: string) {
    if (busy) return;
    setBusy(true); setError("");
    try { await send(body, done); } catch (e) { setError(e instanceof Error ? e.message : "İşlem tamamlanamadı."); await live.reload(); } finally { setBusy(false); }
  }
  // Yatış kabulünde hazır yatak yoksa sunucu NO_READY_BED döner; kişi uyarıyı görüp gerekçe yazarsa kabul edilir.
  async function accept(s: StepView) {
    if (busy) return;
    setBusy(true); setError("");
    try { await send({ action: "accept", reference: s.reference }, `${s.label} üstlenildi.`); }
    catch (e) { if ((e as { code?: string }).code === "NO_READY_BED") ask({ kind: "noBed", step: s }); else setError(e instanceof Error ? e.message : "İşlem tamamlanamadı."); await live.reload(); }
    finally { setBusy(false); }
  }
  const show = (reference: string) => { setPicked(reference); window.history.replaceState(null, "", `/hasta-akisi?ziyaret=${reference}`); window.setTimeout(() => document.getElementById("fl-detail")?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 50); };
  const ask = (next: NonNullable<Dialog>) => setDialog(next);
  const detail = selected && data?.detail?.reference === selected ? data.detail : null;
  const needsForm = (s: StepView) => DELIVERY_STEPS.includes(s.kind) || s.kind === "provizyon" || s.kind === "yatis";

  const stepButtons = (s: StepView) => <div className="fl-actions">
    {s.canAccept && <button type="button" className="wk-primary" disabled={busy} onClick={() => void accept(s)}>{s.kind === "poliklinik" ? "Hastayı muayeneye al" : "Kabul et"}</button>}
    {s.canFinish && <button type="button" className="wk-primary" disabled={busy} onClick={() => needsForm(s) ? (show(s.visit), ask({ kind: "finish", step: s })) : void run({ action: "finish", reference: s.reference }, `${s.label} tamamlandı.`)}>{s.kind === "cikis" ? "Çıkışı doğrula" : s.kind === "yatis" ? "Yatağa yerleştir" : DELIVERY_STEPS.includes(s.kind) ? "Teslim et" : "Tamamla"}</button>}
    {s.canReject && <button type="button" className="wk-secondary" disabled={busy} onClick={() => ask({ kind: "reject", step: s })}>Geri çevir</button>}
    {s.canRetry && <button type="button" className="wk-secondary" disabled={busy} onClick={() => void run({ action: "retry", reference: s.reference }, `${s.label} yeniden istendi.`)}>Yeniden iste</button>}
  </div>;

  return <CorporateShell activePath="/hasta-akisi" moduleTitle="Yatış ve çıkış adımları"><main className="fl">
    <div className="fl-head">
      <div><h1>Yatış ve çıkış adımları</h1><p className="fl-muted">Kayıttan çıkışa her adım. Yalnız kurgusal hasta kodu kullanılır; branşı hasta, önceliği ve kararları hekim belirler.</p></div>
      {data?.actor.canOpen && <button type="button" className="wk-primary" onClick={() => { setForm(EMPTY); setOpenForm(true); }}>Yeni ziyaret</button>}
    </div>
    <StaleBanner live={live} />
    <Receipt text={receipt} onClose={() => setReceipt("")} />
    {error && <div className="wk-alert" role="alert"><b>İşlem yapılmadı.</b> {error}</div>}
    <div className="fl-tabs" role="group" aria-label="Görünüm">
      <button type="button" aria-pressed={view === "adimlar"} onClick={() => setView("adimlar")}>Bekleyen adımlar{data ? ` (${data.steps.length})` : ""}</button>
      <button type="button" aria-pressed={view === "ziyaretler"} onClick={() => setView("ziyaretler")}>Açık ziyaretler</button>
      <button type="button" aria-pressed={view === "kapali"} onClick={() => setView("kapali")}>Kapananlar</button>
      {data?.actor.canSettings && <button type="button" aria-pressed={view === "ayarlar"} onClick={() => setView("ayarlar")}>Kurum ayarları</button>}
    </div>
    {!data ? <StateBox live={live}>{null}</StateBox> : view === "ayarlar" ? <Settings data={data} save={send} /> : <div className={`fl-cols${selected ? " fl-cols-open" : ""}`}>
      <section className="fl-panel" aria-label={view === "adimlar" ? "Bekleyen adımlar" : "Ziyaretler"}>
        {view === "adimlar" ? <>
          <h2>Biriminizde bekleyen ve süren adımlar</h2>
          {!data.steps.length && <p className="fl-muted">Şu an biriminizde bekleyen adım yok.</p>}
          <ul className="fl-list">{data.steps.map((s) => <li key={s.reference} className="fl-item" data-selected={s.visit === selected} data-late={s.late}>
            <div className="fl-line"><b>{s.label}{s.queueNo ? ` · Sıra ${s.queueNo}` : ""}</b><span className="fl-tag" data-tone={s.status === "acik" ? "warn" : undefined}>{s.mine ? "Sizde" : STEP_STATUS[s.status]}</span></div>
            <div className="fl-line"><span>{s.patientCode} · {s.unitName}</span>{s.priority === "Acil" && <span className="fl-tag" data-tone="acil">Acil · hekim girdisi</span>}</div>
            <p className="fl-muted">{s.location ? `${s.location} · ` : ""}{s.status === "acik" ? `${span(s.waitMinutes)} bekliyor` : `${s.owner ?? ""} · ${span(s.totalMinutes)}`}{s.late ? " · hedef süre aşıldı" : ""}</p>
            {stepButtons(s)}
            <button type="button" className="wk-link" onClick={() => show(s.visit)}>Ziyaretin çizelgesi</button>
          </li>)}</ul>
        </> : <>
          <h2>{view === "kapali" ? "Kapanan ziyaretler" : "Açık ziyaretler"}</h2>
          {!data.visits.length && <p className="fl-muted">Kayıt yok.</p>}
          <ul className="fl-list">{data.visits.map((v) => <li key={v.reference} className="fl-item" data-selected={v.reference === selected} data-late={v.late}>
            <div className="fl-line"><b>{v.patientCode}</b><span className="fl-tag" data-tone={v.status === "acik" ? undefined : v.status === "iptal" ? "bad" : "ok"}>{v.status === "acik" ? `${v.careUnit}${v.bedId ? ` · ${v.bedId}` : ""}` : OUTCOME[v.outcome ?? ""] ?? "Kapandı"}</span></div>
            <p className="fl-muted">Sıra {v.queueNo} · {v.branch} · {clock(v.openedAt)} · {span(v.minutes)}</p>
            {v.now.length > 0 && <p>{v.now.join(" · ")}</p>}
            <div className="fl-actions"><button type="button" className="wk-secondary" onClick={() => show(v.reference)}>Aç</button></div>
          </li>)}</ul>
        </>}
      </section>
      <section className="fl-panel" id="fl-detail" aria-label="Ziyaret ayrıntısı">
        {!selected ? <><h2>Ziyaret çizelgesi</h2><p className="fl-muted">Listeden bir ziyaret seçin; bütün adımları burada zaman sırasıyla görünür.</p></>
          : !detail ? <p className="fl-muted" role="status">{live.status === "error" ? live.error : "Yükleniyor…"}</p>
          : <VisitDetail detail={detail} busy={busy} ask={ask} buttons={stepButtons} />}
      </section>
    </div>}

    <FormDialog open={openForm} title="Yeni ziyaret" description="Ad, kimlik numarası, telefon veya şikâyet yazmayın." submitLabel="Kaydet ve yönlendir" onClose={() => setOpenForm(false)}
      submitDisabled={!/^HST-SIM-\d{3}$/i.test(form.patientCode.trim()) || !form.provision || (form.provision === "hata" && !form.provisionError) || (form.entry === "randevu" ? !form.appointmentRef.trim() : !form.branch)}
      onSubmit={async () => { const r = await api<{ result: { reference: string; queueNo: number; branch: string } }>("/api/visits", { action: "open", ...form, patientCode: form.patientCode.trim() }); setOpenForm(false); setReceipt(`${r.result.branch} birimine yönlendirildi. Sıra numarası: ${r.result.queueNo}.`); show(r.result.reference); }}>
      <label className="wk-field"><span>Kurgusal hasta kodu <Req /></span><input value={form.patientCode} maxLength={11} onChange={(e) => setForm({ ...form, patientCode: e.target.value.toUpperCase() })} placeholder="HST-SIM-001" /></label>
      <fieldset className="wk-choice"><legend>Başvuru <Req /></legend>
        <label><input type="radio" name="entry" checked={form.entry === "basvuru"} onChange={() => setForm({ ...form, entry: "basvuru" })} /> Randevusuz</label>
        <label><input type="radio" name="entry" checked={form.entry === "randevu"} onChange={() => setForm({ ...form, entry: "randevu" })} /> Randevulu</label></fieldset>
      {form.entry === "randevu" && <label className="wk-field"><span>Randevu numarası <Req /></span><input value={form.appointmentRef} maxLength={40} onChange={(e) => setForm({ ...form, appointmentRef: e.target.value })} /></label>}
      <label className="wk-field"><span>{form.entry === "randevu" ? "Randevunun branşı" : "Hastanın seçtiği branş"} {form.entry === "randevu" ? <Opt /> : <Req />}</span><select value={form.branch} onChange={(e) => setForm({ ...form, branch: e.target.value })}><option value="">{form.entry === "randevu" ? "Randevu kaydından alınsın" : "Branş seçin"}</option>{data?.branches.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}</select></label>
      <label className="wk-field"><span>Provizyon <Req /></span><select value={form.provision} onChange={(e) => setForm({ ...form, provision: e.target.value })}><option value="">Seçin</option><option value="alindi">Alındı</option><option value="gerekmiyor">Gerekmiyor</option><option value="hata">Alınamadı, sorun var</option></select></label>
      {form.provision === "hata" && <label className="wk-field"><span>Sorunun nedeni <Req /></span><select value={form.provisionError} onChange={(e) => setForm({ ...form, provisionError: e.target.value })}><option value="">Seçin</option>{Object.entries(PROVISION_ERRORS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>}
    </FormDialog>

    {dialog && <VisitDialogs key={`${dialog.kind}:${dialog.step?.reference ?? ""}`} dialog={dialog} onClose={() => setDialog(null)} selected={selected} data={data} send={send} />}
  </main></CorporateShell>;
}


function VisitDetail({ detail: d, busy, ask, buttons }: { detail: Detail; busy: boolean; ask: (next: NonNullable<Dialog>) => void; buttons: (s: StepView) => React.ReactNode }) {
  const a = d.actions, open = d.steps.filter((s) => ["acik", "islemde", "onay_bekliyor"].includes(s.status)), retry = d.steps.filter((s) => s.canRetry);
  return <>
    <a className="wk-link" href={`/hasta-dosyasi?ziyaret=${d.reference}`}>Hasta dosyasını aç</a>
    <div className="fl-line"><h2>{d.patientCode} · {d.reference}</h2><span className="fl-tag" data-tone={d.status === "acik" ? undefined : d.status === "iptal" ? "bad" : "ok"}>{d.status === "acik" ? "Açık ziyaret" : OUTCOME[d.outcome ?? ""] ?? "Kapandı"}</span></div>
    {d.partial && <p className="fl-muted">Yalnız biriminizin adımları gösteriliyor.</p>}
    <dl className="fl-facts">
      <div><dt>Bulunduğu birim</dt><dd>{d.careUnit}</dd></div>
      {d.bedId && <div><dt>Yatak</dt><dd>{d.bedId}</dd></div>}
      <div><dt>Geçen süre</dt><dd>{span(d.minutes)}</dd></div>
      {d.provision && <div><dt>Provizyon</dt><dd>{PROVISION[d.provision] ?? d.provision}</dd></div>}
      {d.dischargeDecidedAt && <div><dt>Taburcu kararı</dt><dd>{clock(d.dischargeDecidedAt)}</dd></div>}
      {d.dischargeDecidedAt && d.closedAt && <div><dt>Karardan çıkışa</dt><dd>{span(Math.round((d.closedAt - d.dischargeDecidedAt) / 60_000))}</dd></div>}
    </dl>
    {Object.values(a).some(Boolean) && <div className="fl-actions" role="group" aria-label="Ziyaret işlemleri">
      {a.discharge && <button type="button" className="wk-primary" disabled={busy} onClick={() => ask({ kind: "discharge" })}>{d.bedId ? "Taburcu kararı" : "Çıkış kararı"}</button>}
      {a.admit && <button type="button" className="wk-primary" disabled={busy} onClick={() => ask({ kind: "admit" })}>Yatış kararı</button>}
      {a.test && <button type="button" className="wk-secondary" disabled={busy} onClick={() => ask({ kind: "test" })}>Tetkike götürme</button>}
      {a.reroute && <button type="button" className="wk-primary" disabled={busy} onClick={() => ask({ kind: "reroute" })}>Yeniden yönlendir</button>}
      {a.undoDischarge && <button type="button" className="wk-secondary" disabled={busy} onClick={() => ask({ kind: "undo" })}>Taburcu kararını geri al</button>}
      {a.cancelAdmission && <button type="button" className="wk-secondary" disabled={busy} onClick={() => ask({ kind: "cancelAdmission" })}>Yatış kararını geri al</button>}
      {a.cancel && <button type="button" className="wk-secondary" disabled={busy} onClick={() => ask({ kind: "cancel" })}>Ziyareti iptal et</button>}
    </div>}
    {[...open, ...retry].length > 0 && <><h3>Süren adımlar</h3><ul className="fl-list">{[...open, ...retry].map((s) => <li key={s.reference} className="fl-item" data-late={s.late}>
      <div className="fl-line"><b>{s.label}</b><span className="fl-tag" data-tone={s.status === "reddedildi" ? "bad" : s.status === "acik" ? "warn" : undefined}>{STEP_STATUS[s.status]}</span></div>
      <p className="fl-muted">{s.unitName}{s.priority ? ` · ${s.priority}` : ""} · {s.owner ?? "sahipsiz"} · {span(s.totalMinutes)}</p>{buttons(s)}</li>)}</ul></>}
    <h3>Zaman çizelgesi</h3>
    <ol className="fl-timeline">{d.timeline.map((t, i) => <li key={`${t.at}-${i}`} data-tone={t.tone}><time dateTime={new Date(t.at).toISOString()}>{clock(t.at)}</time><div><b>{t.label}: {t.action}</b><span>{[t.unit, t.who, t.detail].filter(Boolean).join(" · ")}</span></div></li>)}</ol>
  </>;
}

function Settings({ data, save }: { data: Board; save: (body: Record<string, unknown>, done: string) => Promise<void> }) {
  const [error, setError] = useState("");
  return <section className="fl-panel fl-settings"><h2>Kurum ayarları</h2><p className="fl-muted">Hedef süreyi kurum belirler. Hasta akışında boş bırakılan adımda süre takibi yapılmaz; temizlik, taşıma ve inceleme işlerinde boş bırakılan süre için ürün varsayılanı geçerlidir. Sorumlu birim boşsa varsayılan birim kullanılır.</p>
    {error && <p className="wk-form-error" role="alert">{error}</p>}
    {data.settings.map((s) => <form key={`${s.stepKind}:${s.unitCode}:${s.targetMinutes}`} onSubmit={async (e) => { e.preventDefault(); const f = new FormData(e.currentTarget); setError(""); try { await save({ action: "setting", stepKind: s.stepKind, unitCode: f.get("unit") || null, targetMinutes: f.get("minutes") || null }, `${s.label} ayarı kaydedildi.`); } catch (x) { setError(x instanceof Error ? x.message : "Kaydedilemedi."); } }}>
      <b>{s.label}</b>
      {s.defaultUnit ? <label className="wk-field"><span>Sorumlu birim</span><select name="unit" defaultValue={s.unitCode ?? ""}><option value="">Varsayılan ({s.defaultUnit})</option>{data.units.map((u) => <option key={u.code} value={u.code}>{u.name}</option>)}</select></label> : <span className="fl-muted">{s.stepKind === "stok-miat" ? "Bütün depolar" : s.stepKind.startsWith("is-") ? "Yatak ve taşıma işleri" : "Birimi ziyarete göre belirlenir"}</span>}
      <label className="wk-field"><span>{s.stepKind === "stok-miat" ? "Uyarı (gün)" : "Hedef süre (dk)"}</span><input name="minutes" type="number" min={1} max={100000} defaultValue={s.targetMinutes ?? ""} placeholder={"defaultMinutes" in s ? `Varsayılan ${s.defaultMinutes}` : undefined} /></label>
      <button type="submit" className="wk-secondary">Kaydet</button>
    </form>)}
  </section>;
}
