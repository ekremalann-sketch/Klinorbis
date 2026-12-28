"use client";
// Hasta dosyası: özet, kabul, muayene, istemler, sonuçlar, işlemler, reçete, yatış, vezne ve belgeler tek sekme düzeninde.
// Akış adımları /api/visits, klinik kayıtlar /api/clinical ucundan gelir; görünür içerik sunucuda kişinin görevine göre süzülür.
import Link from "next/link";
import { useState } from "react";
import type { OrderView, PatientFile } from "../../lib/clinical-file";
import type { StepView } from "../../lib/patient-visits";
import { DELIVERY_STEPS, PAYMENT_METHODS, RECORD_KINDS, STEP_STATUS, type RecordKind } from "../../lib/visit-steps";
import { VisitDialogs, type Board, type VisitDialog } from "../hasta-akisi/visit-dialogs";
import { api, FormDialog, Receipt, Req, StaleBanner, StateBox, useLive } from "../work-ui";
import { OrderActions, PreviousVersions, ResultTable } from "./order-actions";
import { dm, Empty, fileHref, hm, money, ORDER_TONE, Panel, span, Tag, toMinor } from "./ui";

const TABS = { ozet: "Özet", kabul: "Kabul ve provizyon", muayene: "Muayene", istemler: "İstemler", sonuclar: "Sonuçlar", islemler: "Yapılan işlemler", recete: "Reçete ve ilaç", yatis: "Yatış ve çıkış", vezne: "Hizmet ve tahsilat", belgeler: "Belgeler" } as const;
export type TabKey = keyof typeof TABS;
const PROVISION: Record<string, string> = { alindi: "Alındı", gerekmiyor: "Gerekmiyor", hata: "Sorunlu, provizyon biriminde", reddedildi: "Reddedildi", bekliyor: "Bekliyor" };
const TEMPLATES: Record<string, string> = {
  "Genel muayene": "Başvuru nedeni:\n\nÖykü:\n\nÖzgeçmiş ve kullandığı ilaçlar:\n\nFizik muayene bulguları:\n\nHekimin değerlendirmesi:\n\nPlan:\n",
  "Kontrol muayenesi": "Önceki ziyarete göre değişim:\n\nMuayene bulguları:\n\nHekimin değerlendirmesi:\n\nPlan:\n",
  "Ameliyat öncesi değerlendirme": "Planlanan girişim:\n\nÖykü ve alerji bilgisi:\n\nMuayene bulguları:\n\nHekimin değerlendirmesi:\n",
};
const EPIKRIZ = "Yatış veya başvuru nedeni:\n\nYapılan tetkikler ve işlemler:\n\nKlinik seyir:\n\nÇıkıştaki durum:\n\nÖneriler ve kontrol:\n";
type Send = (url: string, body: Record<string, unknown>, done: string) => Promise<void>;

export function FileView({ reference, initial = "ozet", onTab, showLink }: { reference: string; initial?: string; onTab?: (tab: TabKey) => void; showLink?: boolean }) {
  const file = useLive<PatientFile>(`/api/clinical?ekran=dosya&ziyaret=${encodeURIComponent(reference)}`, 20_000), flow = useLive<Board>(`/api/visits?ziyaret=${encodeURIComponent(reference)}`, 20_000);
  const [tab, setTab] = useState<TabKey>(Object.hasOwn(TABS, initial) ? (initial as TabKey) : "ozet"), [receipt, setReceipt] = useState(""), [error, setError] = useState(""), [dialog, setDialog] = useState<VisitDialog | null>(null), [busy, setBusy] = useState(false);
  const f = file.data, d = flow.data?.detail?.reference === reference ? flow.data.detail : null;
  const refresh = async () => { await Promise.all([file.reload(), flow.reload()]); window.dispatchEvent(new Event("klinorbis:refresh")); };
  const done = (message: string) => { setReceipt(message); setError(""); void refresh(); };
  const send: Send = async (url, body, message) => { await api(url, body); setReceipt(message); setError(""); await refresh(); };
  const run = async (url: string, body: Record<string, unknown>, message: string) => { if (busy) return; setBusy(true); try { await send(url, body, message); } catch (e) {
    // Hazır yatak yoksa kişi uyarıyı görür ve gerekçe yazarak kabul edebilir.
    const step = (e as { code?: string }).code === "NO_READY_BED" ? d?.steps.find((s) => s.reference === body.reference) : undefined;
    if (step) setDialog({ kind: "noBed", step }); else setError(e instanceof Error ? e.message : "İşlem tamamlanamadı.");
    await refresh();
  } finally { setBusy(false); } };
  if (!f || !d) return <StateBox live={!f ? file : flow}><Empty>Ziyaret açılamadı.</Empty></StateBox>;

  const pick = (next: TabKey) => { setTab(next); onTab?.(next); };
  const tests = f.orders.filter((o) => o.kind !== "islem"), procedures = f.orders.filter((o) => o.kind === "islem"), ready = f.orders.filter((o) => (o.ready || o.correcting) && o.kind !== "islem"), unseen = ready.filter((o) => o.canSee).length;
  const count: Partial<Record<TabKey, number>> = { istemler: f.orders.filter((o) => !o.final).length, sonuclar: ready.length, islemler: procedures.length, muayene: f.records.filter((r) => ["muayene", "izlem"].includes(r.kind) && !r.replaced).length, recete: f.records.filter((r) => r.kind === "recete" && !r.replaced).length };
  const a = d.actions, records = (kinds: RecordKind[]) => <Records list={f.records.filter((r) => kinds.includes(r.kind))} reference={reference} send={send} />;
  const closedNote = !f.content && <p className="hx-empty">Bu bölümün içeriği yalnız hastayı izleyen ekibe açıktır.</p>;

  const hiddenText = f.hiddenOrders.total ? `${f.hiddenOrders.total} istem var, ${f.hiddenOrders.open} tanesi sürüyor. İstem adı ve ayrıntısı yalnız hastayı izleyen ekibe ve istemi yürüten birime açıktır.` : "Bu ziyarette istem yok.";

  return <div className="hx-stack">
    <div className="hx-ident">
      <strong>{f.patientCode}</strong><Tag tone={d.status === "acik" ? "info" : d.status === "iptal" ? "bad" : "ok"}>{d.status === "acik" ? "Açık ziyaret" : d.status === "iptal" ? (d.outcome === "gelmedi" ? "Gelmedi" : "İptal") : "Çıkış yaptı"}</Tag>
      <dl><div><dt>Ziyaret no</dt><dd>{f.reference}</dd></div><div><dt>Branş</dt><dd>{d.branch} · Sıra {d.queueNo}</dd></div><div><dt>Bulunduğu yer</dt><dd>{d.careUnit}{d.bedId ? ` · ${d.bedId}` : ""}</dd></div><div><dt>Giriş</dt><dd>{dm(d.openedAt)}</dd></div><div><dt>Geçen süre</dt><dd>{span(d.minutes)}</dd></div>{f.billing && <div><dt>Bakiye</dt><dd>{money(f.billing.balance)}</dd></div>}</dl>
      <div className="hx-row">
        {a.discharge && <button type="button" className="wk-primary" onClick={() => setDialog({ kind: "discharge" })}>{d.bedId ? "Taburcu kararı" : "Çıkış kararı"}</button>}
        {a.admit && <button type="button" className="wk-secondary" onClick={() => setDialog({ kind: "admit" })}>Yatış kararı</button>}
        {showLink && <Link className="wk-secondary" href={fileHref(reference)}>Tam dosya</Link>}
      </div>
    </div>
    <StaleBanner live={file} /><Receipt text={receipt} onClose={() => setReceipt("")} />
    {error && <div className="wk-alert" role="alert"><b>İşlem yapılmadı.</b> {error}</div>}
    <div>
      <div className="hx-tabs" role="tablist" aria-label="Hasta dosyası bölümleri">{(Object.keys(TABS) as TabKey[]).map((k) => <button key={k} type="button" role="tab" id={`tab-${k}`} aria-controls="hx-tabpanel" aria-selected={tab === k} onClick={() => pick(k)}>{TABS[k]}{count[k] ? <i>{count[k]}</i> : null}{k === "sonuclar" && unseen > 0 ? <i>{unseen} yeni</i> : null}</button>)}</div>
      <div role="tabpanel" id="hx-tabpanel" aria-labelledby={`tab-${tab}`} className="hx-stack" key={tab}>
        {tab === "ozet" && <div className="hx-split" data-side="right">
          <div className="hx-stack">
            <Panel title="İstem ve sonuç durumu">{f.orders.length ? <OrderTable orders={f.orders} done={done} error={setError} /> : <Empty>{hiddenText}</Empty>}</Panel>
            {f.content && <Panel title="Son hekim kaydı"><div className="hx-body">{f.records.filter((r) => r.kind === "muayene" && !r.replaced).slice(-1).map((r) => <article key={r.id} className="hx-record"><header><span>{r.author} · {r.unit}</span><time>{dm(r.at)}</time></header><pre>{r.body}</pre></article>)}{!f.records.some((r) => r.kind === "muayene") && <span className="hx-sub">Henüz muayene kaydı yok.</span>}</div></Panel>}
            {f.history.length > 0 && <Panel title="Önceki ziyaretler"><div className="hx-scroll"><table className="hx-table"><tbody>{f.history.map((h) => <tr key={h.reference}><td><Link className="hx-code" href={fileHref(h.reference)}>{h.reference}</Link></td><td>{h.branch}</td><td>{dm(h.at)}</td></tr>)}</tbody></table></div></Panel>}
          </div>
          <Panel title="Zaman çizelgesi"><div className="hx-body fl-embed"><ol className="fl-timeline">{d.timeline.slice().reverse().map((t, i) => <li key={`${t.at}-${i}`} data-tone={t.tone}><time dateTime={new Date(t.at).toISOString()}>{dm(t.at)}</time><div><b>{t.label}</b><span>{[t.action, t.unit, t.detail].filter(Boolean).join(" · ")}</span></div></li>)}</ol></div></Panel>
        </div>}

        {tab === "kabul" && <Panel title="Kabul ve provizyon"><div className="hx-body"><dl className="fl-facts">
          <div><dt>Başvuru</dt><dd>{d.entry === "randevu" ? "Randevulu" : "Randevusuz"}</dd></div><div><dt>Sıra numarası</dt><dd>{d.queueNo}</dd></div><div><dt>Kayıt saati</dt><dd>{dm(d.openedAt)}</dd></div>{f.called && <div><dt>Çağrıldı</dt><dd>{hm(f.called.at)} · Oda {f.called.room}</dd></div>}{d.provision && <div><dt>Provizyon</dt><dd>{PROVISION[d.provision] ?? d.provision}</dd></div>}</dl>
          <div className="hx-row">{a.reroute && <button type="button" className="wk-primary" onClick={() => setDialog({ kind: "reroute" })}>Yeniden yönlendir</button>}{a.cancel && <button type="button" className="wk-secondary" onClick={() => setDialog({ kind: "cancel" })}>Ziyareti iptal et</button>}</div>
          <Steps steps={d.steps.filter((s) => ["poliklinik", "provizyon"].includes(s.kind))} busy={busy} run={run} ask={setDialog} /></div></Panel>}

        {tab === "muayene" && <Panel title="Muayene ve izlem kayıtları" note="Hekimin kendi girdisidir; sistem öneri üretmez.">{closedNote || <div className="hx-body">{f.can.record && <Writer reference={reference} kinds={f.records.some((r) => r.kind === "muayene") ? ["izlem", "muayene"] : ["muayene", "izlem"]} templates={TEMPLATES} send={send} />}{!f.can.record && f.can.follow && <Writer reference={reference} kinds={["izlem"]} send={send} />}{records(["muayene", "izlem"])}</div>}</Panel>}
        {tab === "recete" && <Panel title="Reçete ve ilaç notu" note="Hekim kaydıdır; e-Reçete sistemine gönderilmez.">{closedNote || <div className="hx-body">{f.can.record && <Writer reference={reference} kinds={["recete"]} templates={{ "İlaç satırları": "İlaç / etken madde — doz — kullanım şekli — süre:\n1. \n2. \n\nHastaya anlatılanlar:\n" }} send={send} />}{records(["recete"])}</div>}</Panel>}

        {tab === "istemler" && <>{f.can.order && <Panel title="Yeni istem"><OrderForm file={f} send={send} /></Panel>}<Panel title="Laboratuvar, görüntüleme, konsültasyon ve işlem istemleri">{f.orders.length ? <OrderTable orders={f.orders} done={done} error={setError} full /> : <Empty>{hiddenText}</Empty>}</Panel></>}

        {tab === "sonuclar" && <>{!ready.length && <Panel title="Sonuçlar"><Empty>{tests.length ? "İstemler sürüyor; uzman onayından sonra sonuç burada görünür." : hiddenText}</Empty></Panel>}
          {ready.slice().reverse().map((o) => <Panel key={o.reference} title={o.name} note={`${o.unit} · ${dm(o.approvedAt ?? o.closedAt ?? o.createdAt)} · ${o.approvedBy ? `Onaylayan: ${o.approvedBy}` : `Yazan: ${o.performedBy ?? "—"}`}`} right={o.correcting ? <Tag tone="warn">Düzeltiliyor, yeni sonuç bekleniyor</Tag> : o.canSee ? <button type="button" className="wk-secondary" disabled={busy} onClick={() => void run("/api/clinical", { action: "seen", reference: o.reference }, `${o.name} görüldü olarak işaretlendi.`)}>Gördüm</button> : o.seen ? <Tag tone="ok">Hekim gördü</Tag> : o.corrected ? <Tag tone="warn">Düzeltilmiş sonuç</Tag> : <span />}>
            {o.hidden ? <Empty>Sonuç içeriği yalnız hastayı izleyen ekibe açıktır.</Empty> : <>{o.corrected && <p className="hx-empty">Bu sonuç düzeltildi. Geçerli olan {o.revision}. sürümdür; önceki sürüm aşağıdadır.</p>}{o.correcting && <p className="hx-empty">Onaylı sonuç laboratuvar veya görüntüleme birimince düzeltmeye alındı. Aşağıdaki eski sürüm artık geçerli değildir.</p>}<ResultTable results={o.results} />{o.report && <div className="hx-body"><p className="hx-text">{o.report}</p></div>}<PreviousVersions order={o} /></>}</Panel>)}
          {ready.some((o) => o.results.length) && <p className="hx-sub">Karşılaştırma yalnız laboratuvarın girdiği aralıkla yapılan sayı karşılaştırmasıdır; sonucu hekim değerlendirir.</p>}</>}

        {tab === "islemler" && <>{f.can.record && <Panel title="Yapılan işlemi kaydet"><ProcedureForm file={f} send={send} /></Panel>}<Panel title="İşlem ve müdahaleler">{!procedures.length && <Empty>{f.hiddenOrders.total ? hiddenText : "Kayıtlı işlem yok."}</Empty>}<div className="hx-body">{procedures.map((o) => <article key={o.reference} className="hx-record"><header><span><b>{o.name}</b> · {o.unit} · {o.performedBy ?? o.createdBy}</span><span><Tag tone={ORDER_TONE(o.status)}>{o.statusText}</Tag> {dm(o.performedAt ?? o.createdAt)}</span></header>{o.report && <pre>{o.report}</pre>}{o.hidden && <span className="hx-sub">İçerik yalnız izleyen ekibe açıktır.</span>}<OrderActions order={o} onDone={done} onError={setError} /></article>)}</div></Panel></>}

        {tab === "yatis" && <Panel title="Yatış ve çıkış adımları"><div className="hx-body"><dl className="fl-facts"><div><dt>Yatak</dt><dd>{d.bedId ?? "Yatış yok"}</dd></div>{d.dischargeDecidedAt && <div><dt>Çıkış kararı</dt><dd>{dm(d.dischargeDecidedAt)}</dd></div>}{d.closedAt && <div><dt>Çıkış</dt><dd>{dm(d.closedAt)}</dd></div>}</dl>
          <div className="hx-row">{a.admit && <button type="button" className="wk-primary" onClick={() => setDialog({ kind: "admit" })}>Yatış kararı</button>}{a.cancelAdmission && <button type="button" className="wk-secondary" onClick={() => setDialog({ kind: "cancelAdmission" })}>Yatış kararını geri al</button>}{a.discharge && <button type="button" className="wk-primary" onClick={() => setDialog({ kind: "discharge" })}>{d.bedId ? "Taburcu kararı" : "Çıkış kararı"}</button>}{a.undoDischarge && <button type="button" className="wk-secondary" onClick={() => setDialog({ kind: "undo" })}>Çıkış kararını geri al</button>}{a.test && <button type="button" className="wk-secondary" onClick={() => setDialog({ kind: "test" })}>Tetkike götürme iste</button>}</div>
          <Steps steps={d.steps.filter((s) => !["poliklinik", "provizyon", "lab", "goruntuleme", "konsultasyon", "islem"].includes(s.kind))} busy={busy} run={run} ask={setDialog} /></div></Panel>}

        {tab === "vezne" && <><Billing file={f} send={send} />{d.steps.some((s) => s.kind === "taburcu-vezne") && <Panel title="Çıkıştaki vezne adımı"><Steps steps={d.steps.filter((s) => s.kind === "taburcu-vezne")} busy={busy} run={run} ask={setDialog} /></Panel>}</>}
        {tab === "belgeler" && <Documents file={f} detail={d} write={f.can.epikriz && !f.records.some((r) => r.kind === "epikriz") ? <Writer reference={reference} kinds={["epikriz"]} templates={{ Epikriz: EPIKRIZ }} send={send} /> : null} records={records(["epikriz"])} />}
      </div>
    </div>
    {dialog && <div className="fl-embed"><VisitDialogs key={`${dialog.kind}:${dialog.step?.reference ?? ""}`} dialog={dialog} onClose={() => setDialog(null)} selected={reference} data={flow.data} send={(body, message) => send("/api/visits", body, message)} /></div>}
  </div>;
}

function Steps({ steps, busy, run, ask }: { steps: StepView[]; busy: boolean; run: (url: string, body: Record<string, unknown>, done: string) => Promise<void>; ask: (d: VisitDialog) => void }) {
  if (!steps.length) return <span className="hx-sub">Bu bölümde adım yok.</span>;
  const form = (s: StepView) => DELIVERY_STEPS.includes(s.kind) || s.kind === "provizyon" || s.kind === "yatis";
  return <div className="hx-scroll"><table className="hx-table" data-stack><thead><tr><th>Adım</th><th>Birim</th><th>Durum</th><th>Süre</th><th>İşlem</th></tr></thead><tbody>{steps.map((s) => <tr key={s.reference}>
    <td><b>{s.label}</b></td><td data-l="Birim">{s.unitName}<small>{s.owner}</small></td><td data-l="Durum"><Tag tone={s.status === "acik" ? "warn" : s.status === "tamamlandi" ? "ok" : s.status === "reddedildi" ? "bad" : "info"}>{STEP_STATUS[s.status]}</Tag></td><td data-l="Süre" className={s.late ? "late" : undefined}>{span(s.totalMinutes)}</td>
    <td className="wide"><div className="hx-row">{s.canAccept && <button type="button" className="wk-primary" disabled={busy} onClick={() => void run("/api/visits", { action: "accept", reference: s.reference }, `${s.label} üstlenildi.`)}>{s.kind === "poliklinik" ? "Muayeneye al" : "Kabul et"}</button>}{s.canFinish && <button type="button" className="wk-primary" disabled={busy} onClick={() => form(s) ? ask({ kind: "finish", step: s }) : void run("/api/visits", { action: "finish", reference: s.reference }, `${s.label} tamamlandı.`)}>{s.kind === "cikis" ? "Çıkışı doğrula" : "Tamamla"}</button>}{s.canReject && <button type="button" className="wk-secondary" disabled={busy} onClick={() => ask({ kind: "reject", step: s })}>Geri çevir</button>}{s.canRetry && <button type="button" className="wk-secondary" disabled={busy} onClick={() => void run("/api/visits", { action: "retry", reference: s.reference }, `${s.label} yeniden istendi.`)}>Yeniden iste</button>}</div></td></tr>)}</tbody></table></div>;
}

const STAGES: Record<string, string[]> = { lab: ["istendi", "numune_alindi", "kabul_edildi", "calisildi", "sonuc_girildi", "onaylandi"], goruntuleme: ["istendi", "siraya_alindi", "cekildi", "rapor_yazildi", "onaylandi"], konsultasyon: ["istendi", "kabul_edildi", "cevaplandi"], islem: ["istendi", "yapildi"] };
export function Stages({ order }: { order: OrderView }) {
  const all = STAGES[order.kind], at = all.indexOf(order.status);
  if (at < 0) return null;
  return <ol className="hx-steps" aria-label={`${all.length} adımın ${at + 1}. adımı`}>{all.map((s, i) => <li key={s} data-done={i <= at} />)}</ol>;
}
function OrderTable({ orders, done, error, full }: { orders: OrderView[]; done: (m: string) => void; error: (m: string) => void; full?: boolean }) {
  return <div className="hx-scroll"><table className="hx-table" data-stack><thead><tr><th>İstem</th><th>Birim</th><th>Durum</th><th>Geçen süre</th>{full && <th>İşlem</th>}</tr></thead><tbody>{orders.map((o) => <tr key={o.reference}>
    <td className={full ? "wide" : undefined}><b>{o.name}</b> {o.priority === "Acil" && <Tag tone="bad">Acil</Tag>}<small>{dm(o.createdAt)} · {o.createdBy}{o.barcode ? ` · ${o.barcode}` : ""}</small></td><td data-l="Birim">{o.unit}</td><td data-l="Durum"><Tag tone={ORDER_TONE(o.status)}>{o.statusText}</Tag><Stages order={o} />{o.reason && ["iptal", "numune_reddedildi", "calisildi", "cekildi"].includes(o.status) && <small>{o.reason}</small>}</td><td data-l="Geçen süre" className={o.late ? "late" : undefined}>{span(o.minutes)}{o.late ? " · hedefi aştı" : ""}</td>
    {full && <td className="wide"><OrderActions order={o} onDone={done} onError={error} /></td>}</tr>)}</tbody></table></div>;
}

function Records({ list, reference, send }: { list: PatientFile["records"]; reference: string; send: Send }) {
  const [edit, setEdit] = useState<PatientFile["records"][number] | null>(null), [text, setText] = useState("");
  if (!list.length) return <span className="hx-sub">Kayıt yok.</span>;
  return <>{list.slice().reverse().map((r) => <article key={r.id} className="hx-record" data-old={r.replaced}><header><span><b>{RECORD_KINDS[r.kind]}</b> · {r.author} · {r.unit}{r.replaced ? " · düzeltilmiş eski sürüm" : r.replaces ? " · düzeltme" : ""}</span><span className="hx-row"><time>{dm(r.at)}</time>{r.canEdit && <button type="button" className="hx-code hx-noprint" onClick={() => { setEdit(r); setText(r.body); }}>Düzelt</button>}</span></header><pre>{r.body}</pre></article>)}
    <FormDialog open={!!edit} title="Kaydı düzelt" description="Eski sürüm silinmez, dosyada kalır." submitLabel="Düzeltmeyi kaydet" submitDisabled={text.trim().length < 10} onClose={() => setEdit(null)} onSubmit={async () => { await send("/api/clinical", { action: "record", reference, kind: edit!.kind, body: text, replaces: edit!.id }, "Düzeltme kaydedildi."); setEdit(null); }}>
      <label className="wk-field"><span>Metin <Req /></span><textarea rows={12} maxLength={6000} value={text} onChange={(e) => setText(e.target.value)} /></label></FormDialog></>;
}
function Writer({ reference, kinds, templates, send }: { reference: string; kinds: RecordKind[]; templates?: Record<string, string>; send: Send }) {
  const [kind, setKind] = useState(kinds[0]), [text, setText] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  return <form className="hx-write hx-noprint" onSubmit={async (e) => { e.preventDefault(); if (busy) return; setBusy(true); setError(""); try { await send("/api/clinical", { action: "record", reference, kind, body: text }, `${RECORD_KINDS[kind]} dosyaya eklendi.`); setText(""); } catch (x) { setError(x instanceof Error ? x.message : "Kaydedilemedi."); } finally { setBusy(false); } }}>
    <div className="hx-row">{kinds.length > 1 && <fieldset className="hx-choice"><legend className="sr-only">Kayıt türü</legend>{kinds.map((k) => <label key={k}><input type="radio" name="kayit-turu" checked={kind === k} onChange={() => setKind(k)} />{RECORD_KINDS[k]}</label>)}</fieldset>}{templates && Object.keys(templates).map((t) => <button key={t} type="button" className="wk-secondary" disabled={!!text.trim()} onClick={() => setText(templates[t])}>Şablon: {t}</button>)}</div>
    <textarea aria-label={RECORD_KINDS[kind]} placeholder="Kaydı yazın. Ad, kimlik numarası veya telefon yazmayın." maxLength={6000} value={text} onChange={(e) => setText(e.target.value)} />
    {error && <p className="wk-form-error" role="alert">{error}</p>}<div className="hx-row"><button type="submit" className="wk-primary" disabled={busy || text.trim().length < 10}>{busy ? "Kaydediliyor…" : "Dosyaya kaydet"}</button></div></form>;
}

function OrderForm({ file, send }: { file: PatientFile; send: Send }) {
  const [kind, setKind] = useState<"lab" | "goruntuleme" | "konsultasyon" | "islem">("lab"), [chosen, setChosen] = useState<string[]>([]), [consult, setConsult] = useState(""), [priority, setPriority] = useState(""), [note, setNote] = useState(""), [find, setFind] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const services = file.services.filter((s) => s.kind === kind && s.name.toLocaleLowerCase("tr").includes(find.toLocaleLowerCase("tr"))), names = { lab: "Laboratuvar", goruntuleme: "Görüntüleme", konsultasyon: "Konsültasyon", islem: "İşlem" };
  const ok = priority && (chosen.length || (consult && note.trim().length > 2));
  return <form className="hx-body" onSubmit={async (e) => { e.preventDefault(); if (busy || !ok) return; setBusy(true); setError(""); try { await send("/api/clinical", { action: "order", reference: file.reference, services: chosen, ...(consult ? { consultUnit: consult } : {}), priority, note }, `${chosen.length + (consult ? 1 : 0)} istem ilgili birimlere iletildi.`); setChosen([]); setConsult(""); setNote(""); setPriority(""); } catch (x) { setError(x instanceof Error ? x.message : "İstem gönderilemedi."); } finally { setBusy(false); } }}>
    <div className="hx-row" role="group" aria-label="İstem türü">{(Object.keys(names) as (keyof typeof names)[]).map((k) => <button key={k} type="button" className={kind === k ? "wk-primary" : "wk-secondary"} aria-pressed={kind === k} onClick={() => setKind(k)}>{names[k]}</button>)}{kind !== "konsultasyon" && <div className="hx-search"><input aria-label="Hizmet ara" placeholder="Hizmet ara" value={find} onChange={(e) => setFind(e.target.value)} /></div>}</div>
    {kind === "konsultasyon" ? <label className="wk-field"><span>Konsültasyon istenen branş</span><select value={consult} onChange={(e) => setConsult(e.target.value)}><option value="">Seçin</option>{file.consultUnits.map((u) => <option key={u.code} value={u.code}>{u.name}</option>)}</select></label>
      : services.length ? <div className="hx-pick">{services.map((s) => <label key={s.code}><input type="checkbox" checked={chosen.includes(s.code)} onChange={(e) => setChosen((l) => (e.target.checked ? [...l, s.code] : l.filter((x) => x !== s.code)))} /><span>{s.name}<small className="hx-sub">{s.specimen ?? s.unit ?? "Kendi birimi"}</small></span></label>)}</div> : <span className="hx-sub">Katalogda bu türde hizmet yok. Hizmetleri yönetici &quot;Hizmet kataloğu&quot; ekranından ekler.</span>}
    <div className="hx-split" data-side="half"><label className="wk-field"><span>Klinik not {consult ? <Req /> : "(isteğe bağlı)"}</span><input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
      <fieldset className="hx-choice"><legend>Öncelik (hekim kararı)</legend>{["Normal", "Acil"].map((p) => <label key={p}><input type="radio" name="istem-oncelik" checked={priority === p} onChange={() => setPriority(p)} />{p}</label>)}</fieldset></div>
    {error && <p className="wk-form-error" role="alert">{error}</p>}
    <div className="hx-row"><button type="submit" className="wk-primary" disabled={busy || !ok}>{busy ? "Gönderiliyor…" : "İstemi gönder"}</button><span className="hx-sub">{chosen.length || consult ? `Seçilen: ${[...chosen.map((c) => file.services.find((s) => s.code === c)?.name), ...(consult ? [`${file.consultUnits.find((u) => u.code === consult)?.name} konsültasyonu`] : [])].join(", ")}` : "Hizmet ve öncelik seçin."}</span></div>
  </form>;
}
function ProcedureForm({ file, send }: { file: PatientFile; send: Send }) {
  const [service, setService] = useState(""), [text, setText] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  return <form className="hx-body" onSubmit={async (e) => { e.preventDefault(); if (busy) return; setBusy(true); setError(""); try { await send("/api/clinical", { action: "procedure", reference: file.reference, service, text }, "İşlem kaydedildi."); setService(""); setText(""); } catch (x) { setError(x instanceof Error ? x.message : "Kaydedilemedi."); } finally { setBusy(false); } }}>
    <label className="wk-field"><span>İşlem <Req /></span><select value={service} onChange={(e) => setService(e.target.value)}><option value="">Seçin</option>{file.services.filter((s) => s.kind === "islem").map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}</select></label><label className="wk-field"><span>Ne yapıldı <Req /></span><textarea rows={3} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} /></label>
    {error && <p className="wk-form-error" role="alert">{error}</p>}<div className="hx-row"><button type="submit" className="wk-primary" disabled={busy || !service || text.trim().length < 10}>İşlemi kaydet</button></div></form>;
}

function Billing({ file, send }: { file: PatientFile; send: Send }) {
  const b = file.billing, cash = file.can.cash, [amount, setAmount] = useState(""), [method, setMethod] = useState(""), [service, setService] = useState(""), [qty, setQty] = useState("1"), [reason, setReason] = useState(""), [target, setTarget] = useState<{ action: string; id: number; name: string } | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  if (!b) return <Panel title="Hizmet ve tahsilat"><Empty>Bu bölüm vezne ve hastayı izleyen ekibe açıktır.</Empty></Panel>;
  const submit = async (body: Record<string, unknown>, message: string) => { if (busy) return; setBusy(true); setError(""); try { await send("/api/clinical", { reference: file.reference, ...body }, message); setAmount(""); setMethod(""); setService(""); setQty("1"); } catch (x) { setError(x instanceof Error ? x.message : "Kaydedilemedi."); } finally { setBusy(false); } };
  const minor = toMinor(amount);
  return <><Panel title="Hizmet kalemleri" note="Hizmet yapıldığında katalog fiyatıyla kendiliğinden eklenir.">{b.charges.length ? <div className="hx-scroll"><table className="hx-table" data-stack><thead><tr><th>Hizmet</th><th>Saat</th><th className="num">Adet</th><th className="num">Birim fiyat</th><th className="num">Tutar</th>{cash && <th>İşlem</th>}</tr></thead><tbody>{b.charges.map((c) => <tr key={c.id}><td><b>{c.name}</b><small>{c.code}{c.status === "iptal" ? ` · İptal: ${c.reason}` : ""}</small></td><td data-l="Saat">{dm(c.at)}</td><td data-l="Adet" className="num">{c.qty}</td><td data-l="Birim fiyat" className="num">{c.priced ? money(c.price) : "Fiyat tanımlı değil"}</td><td data-l="Tutar" className="num">{!c.priced ? "—" : c.status === "iptal" ? <s>{money(c.total)}</s> : money(c.total)}</td>{cash && <td>{c.status === "gecerli" && <button type="button" className="wk-secondary" onClick={() => { setReason(""); setTarget({ action: "charge.void", id: c.id, name: c.name }); }}>Kalemi iptal et</button>}</td>}</tr>)}</tbody></table></div> : <Empty>{b.items ? `${b.items} hizmet kalemi var. Hizmet adları vezne ve hastayı izleyen ekibe açıktır.` : "Henüz hizmet kalemi yok."}</Empty>}
    <div className="hx-total"><span>Toplam <b>{money(b.total)}</b></span><span>Tahsil edilen <b>{money(b.paid)}</b></span><span>Kalan <b>{money(b.balance)}</b></span></div></Panel>
    {error && <div className="wk-alert" role="alert">{error}</div>}
    <div className="hx-split" data-side="half">{cash && <Panel title="Tahsilat al"><form className="hx-body" onSubmit={(e) => { e.preventDefault(); if (minor) void submit({ action: "pay", amountMinor: minor, method }, `${money(minor)} tahsil edildi.`); }}><label className="wk-field"><span>Tutar (₺) <Req /></span><input inputMode="decimal" value={amount} placeholder={(b.balance / 100).toLocaleString("tr-TR", { minimumFractionDigits: 2 })} onChange={(e) => setAmount(e.target.value)} /></label><button type="button" className="hx-code" onClick={() => setAmount((b.balance / 100).toLocaleString("tr-TR", { minimumFractionDigits: 2 }))}>Kalanın tamamı</button><label className="wk-field"><span>Ödeme şekli <Req /></span><select value={method} onChange={(e) => setMethod(e.target.value)}><option value="">Seçin</option>{Object.entries(PAYMENT_METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label><button type="submit" className="wk-primary" disabled={busy || !minor || !method || minor > b.balance}>Tahsilatı kaydet</button></form></Panel>}
      {cash && <Panel title="Hizmet kalemi ekle"><form className="hx-body" onSubmit={(e) => { e.preventDefault(); void submit({ action: "charge.add", service, qty: Number(qty) }, "Hizmet kalemi eklendi."); }}><label className="wk-field"><span>Hizmet <Req /></span><select value={service} onChange={(e) => setService(e.target.value)}><option value="">Seçin</option>{file.services.filter((s) => s.price !== null).map((s) => <option key={s.code} value={s.code}>{s.name} · {money(s.price!)}</option>)}</select></label><label className="wk-field"><span>Adet</span><input type="number" min={1} max={999} value={qty} onChange={(e) => setQty(e.target.value)} /></label><button type="submit" className="wk-primary" disabled={busy || !service}>Kalemi ekle</button></form></Panel>}</div>
    <Panel title="Tahsilatlar">{b.payments.length ? <div className="hx-scroll"><table className="hx-table"><thead><tr><th>Makbuz</th><th>Saat</th><th>Şekil</th><th>Alan</th><th className="num">Tutar</th><th>Durum</th></tr></thead><tbody>{b.payments.map((p) => <tr key={p.id}><td>{p.receiptNo}</td><td>{dm(p.at)}</td><td>{p.method}</td><td>{p.by}</td><td className="num">{money(p.amount)}</td><td>{p.status === "iptal" ? <Tag tone="bad">İptal: {p.reason}</Tag> : p.canCancel ? <button type="button" className="wk-secondary" onClick={() => { setReason(""); setTarget({ action: "pay.cancel", id: p.id, name: p.receiptNo }); }}>İptal et</button> : <Tag tone="ok">Geçerli</Tag>}</td></tr>)}</tbody></table></div> : <Empty>Tahsilat yok.</Empty>}</Panel>
    <FormDialog open={!!target} danger title="İptal et" description={target?.name} submitLabel="İptal et" submitDisabled={reason.trim().length < 5} onClose={() => setTarget(null)} onSubmit={async () => { await send("/api/clinical", { action: target!.action, reference: file.reference, id: target!.id, reason }, "İptal edildi."); setTarget(null); }}><label className="wk-field"><span>Gerekçe <Req /></span><textarea rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></label></FormDialog></>;
}

type DocKind = "epikriz" | "sonuc" | "recete" | "hizmet";
function Documents({ file, detail, write, records }: { file: PatientFile; detail: NonNullable<Board["detail"]>; write: React.ReactNode; records: React.ReactNode }) {
  const [doc, setDoc] = useState<DocKind>("epikriz"), names: Record<DocKind, string> = { epikriz: "Epikriz", sonuc: "Tetkik sonuç raporu", recete: "Reçete ve ilaç notu", hizmet: "Hizmet dökümü" };
  const text = (kind: RecordKind) => file.records.filter((r) => r.kind === kind && !r.replaced), done = file.orders.filter((o) => o.ready && !o.hidden);
  return <>{file.content && <div className="hx-noprint"><Panel title="Epikriz kaydı"><div className="hx-body">{write}{records}</div></Panel></div>}
    <Panel title="Yazdırılabilir belgeler" right={<button type="button" className="wk-primary hx-noprint" onClick={() => window.print()}>Yazdır / PDF</button>}>
      <div className="hx-body hx-noprint"><div className="hx-row" role="group" aria-label="Belge seç">{(Object.keys(names) as DocKind[]).map((k) => <button key={k} type="button" className={doc === k ? "wk-primary" : "wk-secondary"} aria-pressed={doc === k} onClick={() => setDoc(k)}>{names[k]}</button>)}</div></div>
      <article className="hx-doc"><header><div><h2>{names[doc]}</h2><span className="hx-sub">{detail.branch}</span></div><div><b>{file.patientCode}</b><span className="hx-sub">{file.reference}</span><span className="hx-sub">Giriş {dm(detail.openedAt)}{detail.closedAt ? ` · Çıkış ${dm(detail.closedAt)}` : ""}</span></div></header>
        {!file.content && doc !== "hizmet" ? <p>Bu belgenin içeriği yalnız hastayı izleyen ekibe açıktır.</p> : doc === "hizmet" ? file.billing ? <><table className="hx-table"><tbody>{file.billing.charges.filter((c) => c.status === "gecerli").map((c) => <tr key={c.id}><td>{c.name}</td><td className="num">{c.qty}</td><td className="num">{c.priced ? money(c.total) : "Fiyat tanımlı değil"}</td></tr>)}</tbody></table>{!file.billing.named && <p>{file.billing.items} hizmet kalemi var. Hizmet adları vezne ve hastayı izleyen ekibe açıktır.</p>}<p><b>Toplam {money(file.billing.total)}</b> · Tahsil edilen {money(file.billing.paid)} · Kalan {money(file.billing.balance)}</p><p className="hx-sub">Bilgi amaçlı dökümdür; fatura yerine geçmez.</p></> : <p>Bu bölüme erişiminiz yok.</p>
          : doc === "sonuc" ? done.length ? done.map((o) => <section key={o.reference}><h3>{o.name}{o.corrected ? ` (düzeltilmiş sonuç, ${o.revision}. sürüm)` : ""}</h3><ResultTable results={o.results} />{o.report && <p className="hx-text">{o.report}</p>}<span className="hx-sub">{o.approvedBy ? `Onaylayan: ${o.approvedBy} · ${dm(o.approvedAt!)}` : `Yazan: ${o.performedBy ?? "—"}`}</span></section>) : <p>Onaylanmış sonuç yok.</p>
          : text(doc).length ? text(doc).map((r) => <section key={r.id}><p className="hx-text">{r.body}</p><span className="hx-sub">{r.author} · {dm(r.at)}</span></section>) : <p>{names[doc]} henüz yazılmadı.</p>}
        <footer>Klinorbis · Belge takma adlı hasta koduyla üretilir. İçerik yetkili personelin kayıtlarıdır; sistem tanı veya tedavi önermez.</footer></article></Panel></>;
}
