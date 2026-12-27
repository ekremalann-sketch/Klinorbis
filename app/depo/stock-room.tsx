"use client";
// Depo: istek → onay → çıkış → teslim. Kurallar sunucudadır (lib/stock.ts); ekran yalnız izin verilen işlemi gösterir.
import { useState } from "react";
import type { stockBoard } from "../../lib/stock";
import CorporateShell from "../corporate-shell";
import { useQueryParam } from "../use-query";
import { api, FormDialog, Opt, Receipt, Req, StaleBanner, StateBox, useLive } from "../work-ui";
import "../flow.css";

type Board = Awaited<ReturnType<typeof stockBoard>>;
type Item = Board["items"][number];
type Dialog = { kind: "request" | "receive" | "card"; item?: Item } | { kind: "reject" | "return"; reference: string } | null;
const date = (d: string | null) => (d ? d.split("-").reverse().join(".") : "miatsız");
const clock = (t: number) => new Date(t).toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

export default function StockRoom() {
  const linked = useQueryParam("istek");
  const [showAll, setShowAll] = useState(false), only = showAll ? "" : linked;
  const live = useLive<Board>(`/api/stock${only ? `?istek=${encodeURIComponent(only)}` : ""}`, 20_000), data = live.data;
  const [view, setView] = useState<"istekler" | "malzemeler">("istekler"), [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false), [receipt, setReceipt] = useState(""), [error, setError] = useState(""), [dialog, setDialog] = useState<Dialog>(null), [f, setF] = useState<Record<string, string>>({});
  const v = (k: string) => f[k] ?? "", put = (k: string, value: string) => setF((p) => ({ ...p, [k]: value }));
  const send = async (body: Record<string, unknown>, done: string) => { await api("/api/stock", body); setReceipt(done); setError(""); await live.reload(); };
  async function run(body: Record<string, unknown>, done: string) { if (busy) return; setBusy(true); setError(""); try { await send(body, done); } catch (e) { setError(e instanceof Error ? e.message : "İşlem tamamlanamadı."); await live.reload(); } finally { setBusy(false); } }
  const ask = (next: NonNullable<Dialog>) => {
    const item = "item" in next ? next.item : undefined;
    setF(next.kind === "receive" ? { itemCode: item?.code ?? "", key: crypto.randomUUID() } : next.kind === "request" ? { itemCode: item?.code ?? "", unit: data?.units[0]?.code ?? "" }
      : next.kind === "card" ? { code: item?.code ?? "", name: item?.name ?? "", unitLabel: item?.unitLabel ?? "", storeUnit: item?.storeUnit ?? data?.actor.managedStores[0] ?? "", minQty: item?.minQty?.toString() ?? "", maxQty: item?.maxQty?.toString() ?? "", version: item ? String(item.version) : "" } : {});
    setDialog(next);
  };
  const items = (data?.items ?? []).filter((i) => `${i.code} ${i.name}`.toLocaleLowerCase("tr").includes(search.toLocaleLowerCase("tr")));
  const alerts = (data?.items ?? []).filter((i) => i.belowMin || i.expired || i.expiring);
  const number = (k: string) => /^\d+$/.test(v(k).trim()) && Number(v(k)) > 0;

  return <CorporateShell activePath="/depo" moduleTitle="Depo ve malzeme"><main className="fl">
    <div className="fl-head">
      <div><h1>Depo ve malzeme</h1><p className="fl-muted">Birim ister, depo sorumlusu onaylar, depo çıkışı yapar, isteyen birim teslim alır.</p></div>
      <div className="fl-actions">
        {data?.actor.canRequest && <button type="button" className="wk-primary" onClick={() => ask({ kind: "request" })}>Malzeme iste</button>}
        {!!data?.actor.stores.length && <button type="button" className="wk-secondary" onClick={() => ask({ kind: "receive" })}>Depoya giriş</button>}
        {!!data?.actor.managedStores.length && <button type="button" className="wk-secondary" onClick={() => ask({ kind: "card" })}>Yeni malzeme kartı</button>}
      </div>
    </div>
    <StaleBanner live={live} />
    <Receipt text={receipt} onClose={() => setReceipt("")} />
    {error && <div className="wk-alert" role="alert"><b>İşlem yapılmadı.</b> {error}</div>}
    <StateBox live={live}>{data && <>
      {data.actor.stores.length > 0 && <div className="fl-stats" aria-label="Depo özeti">
        <div className="fl-stat"><b>{data.requests.filter((r) => r.canDecide).length}</b><span>Onayınızı bekleyen</span></div>
        <div className="fl-stat"><b>{data.requests.filter((r) => r.canIssue).length}</b><span>Çıkış bekleyen</span></div>
        <div className="fl-stat"><b>{data.items.filter((i) => i.belowMin).length}</b><span>En az düzeyin altında</span></div>
        <div className="fl-stat"><b>{data.items.filter((i) => i.expired || i.expiring).length}</b><span>Miat uyarısı</span></div>
      </div>}
      <div className="fl-tabs" role="group" aria-label="Görünüm"><button type="button" aria-pressed={view === "istekler"} onClick={() => setView("istekler")}>İstekler</button><button type="button" aria-pressed={view === "malzemeler"} onClick={() => setView("malzemeler")}>Malzemeler{alerts.length ? ` · ${alerts.length} uyarı` : ""}</button></div>
      {view === "istekler" ? <section className="fl-panel" aria-label="Depo istekleri">
        <h2>İstekler</h2>
        {only && <p className="fl-muted">Yalnız {only} gösteriliyor. <button type="button" className="wk-link" onClick={() => { window.history.replaceState(null, "", "/depo"); setShowAll(true); }}>Tüm istekler</button></p>}
        {!data.requests.length && <p className="fl-muted">Kayıtlı istek yok.</p>}
        <ul className="fl-list">{data.requests.map((r) => <li key={r.reference} className="fl-item" data-selected={r.reference === only}>
          <div className="fl-line"><b>{r.itemName} · {r.qty} {r.unitLabel}</b><span className="fl-tag" data-tone={r.status === "tamamlandi" ? "ok" : r.status === "reddedildi" ? "bad" : "warn"}>{r.statusText}</span></div>
          <p className="fl-muted">{r.requesterUnit} → {r.storeName} · {r.requester} · {clock(r.createdAt)}</p>
          {(r.canDecide || r.canIssue || r.canReceive) && <div className="fl-actions">
            {r.canDecide && <><button type="button" className="wk-primary" disabled={busy} onClick={() => void run({ action: "approve", reference: r.reference }, "İstek onaylandı.")}>Onayla</button><button type="button" className="wk-secondary" disabled={busy} onClick={() => ask({ kind: "reject", reference: r.reference })}>Reddet</button></>}
            {r.canIssue && <button type="button" className="wk-primary" disabled={busy} onClick={() => void run({ action: "issue", reference: r.reference }, "Çıkış yapıldı; birimin teslim alması bekleniyor.")}>Depodan çıkar</button>}
            {r.canReceive && <><button type="button" className="wk-primary" disabled={busy} onClick={() => void run({ action: "confirm", reference: r.reference }, "Teslim alındı.")}>Teslim aldım</button><button type="button" className="wk-secondary" disabled={busy} onClick={() => ask({ kind: "return", reference: r.reference })}>Eksik veya yanlış</button></>}
          </div>}
          <details><summary>Geçmiş ({r.steps.length})</summary><ol className="fl-timeline">{r.steps.map((s, i) => <li key={i}><time>{clock(s.at)}</time><div><b>{s.text}</b><span>{s.who}</span></div></li>)}</ol></details>
        </li>)}</ul>
      </section> : <section className="fl-panel" aria-label="Malzemeler">
        <div className="fl-line"><h2>Malzemeler</h2><label className="wk-field"><span className="sr-only">Malzeme ara</span><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Malzeme ara" /></label></div>
        {data.actor.stores.length > 0 && data.warnDays === null && <p className="fl-muted">Yaklaşan miat uyarısı için gün sayısı girilmemiş; operasyon yöneticisi Hasta akışı › Kurum ayarları bölümünden belirler.</p>}
        {!items.length && <p className="fl-muted">Malzeme kaydı yok.</p>}
        <ul className="fl-list">{items.map((i) => <li key={i.code} className="fl-item">
          <div className="fl-line"><b>{i.name}</b><span><b>{i.total}</b> {i.unitLabel}</span></div>
          <div className="fl-line"><span className="fl-muted">{i.code} · {i.storeName}{i.minQty !== null || i.maxQty !== null ? ` · en az ${i.minQty ?? "–"}, en çok ${i.maxQty ?? "–"}` : ""}</span><span>{i.belowMin && <span className="fl-tag" data-tone="bad">En az düzeyin altında</span>} {i.aboveMax && <span className="fl-tag" data-tone="warn">En çok düzeyin üstünde</span>} {i.expired > 0 && <span className="fl-tag" data-tone="bad">Miadı geçen {i.expired}</span>} {i.expiring > 0 && <span className="fl-tag" data-tone="warn">Miadı yaklaşan {i.expiring}</span>}</span></div>
          {i.lots.length > 0 && <details><summary>Partiler ({i.lots.length})</summary><ul>{i.lots.map((l) => <li key={l.lot}>{l.lot} · {l.qty} {i.unitLabel} · {date(l.expiresOn)}</li>)}</ul></details>}
          <div className="fl-actions">{data.actor.canRequest && data.units.some((u) => u.code !== i.storeUnit) && <button type="button" className="wk-secondary" onClick={() => ask({ kind: "request", item: i })}>İste</button>}{data.actor.managedStores.includes(i.storeUnit) && <button type="button" className="wk-secondary" onClick={() => ask({ kind: "card", item: i })}>Kartı düzenle</button>}</div>
        </li>)}</ul>
      </section>}
    </>}</StateBox>

    <FormDialog open={dialog?.kind === "request"} title="Malzeme iste" submitLabel="İsteği gönder" submitDisabled={!v("itemCode") || !number("qty") || !v("unit")} onClose={() => setDialog(null)}
      onSubmit={async () => { await send({ action: "request", itemCode: v("itemCode"), qty: Number(v("qty")), unit: v("unit") }, "İstek depo sorumlusuna iletildi."); setDialog(null); setView("istekler"); }}>
      <label className="wk-field"><span>Malzeme <Req /></span><select value={v("itemCode")} onChange={(e) => put("itemCode", e.target.value)}><option value="">Seçin</option>{data?.items.map((i) => <option key={i.code} value={i.code}>{i.name} (stok {i.total} {i.unitLabel})</option>)}</select></label>
      <label className="wk-field"><span>Miktar <Req /></span><input inputMode="numeric" value={v("qty")} onChange={(e) => put("qty", e.target.value)} /></label>
      {data?.units.length ? <label className="wk-field"><span>İsteyen birim <Req /></span><select value={v("unit")} onChange={(e) => put("unit", e.target.value)}>{data.units.map((u) => <option key={u.code} value={u.code}>{u.name}</option>)}</select></label> : <label className="wk-field"><span>İsteyen birim kodu <Req /></span><input value={v("unit")} maxLength={6} onChange={(e) => put("unit", e.target.value.toUpperCase())} placeholder="DHL" /></label>}
    </FormDialog>
    <FormDialog open={dialog?.kind === "receive"} title="Depoya giriş" submitLabel="Girişi kaydet" submitDisabled={!v("itemCode") || !v("lot").trim() || !number("qty")} onClose={() => setDialog(null)}
      onSubmit={async () => { await send({ action: "receive", itemCode: v("itemCode"), lot: v("lot"), qty: Number(v("qty")), expiresOn: v("expiresOn") || null, key: v("key") }, "Depo girişi kaydedildi."); setDialog(null); setView("malzemeler"); }}>
      <label className="wk-field"><span>Malzeme <Req /></span><select value={v("itemCode")} onChange={(e) => put("itemCode", e.target.value)}><option value="">Seçin</option>{data?.items.filter((i) => data.actor.stores.includes(i.storeUnit)).map((i) => <option key={i.code} value={i.code}>{i.name}</option>)}</select></label>
      <label className="wk-field"><span>Parti numarası <Req /></span><input value={v("lot")} maxLength={40} onChange={(e) => put("lot", e.target.value)} /></label>
      <label className="wk-field"><span>Miktar <Req /></span><input inputMode="numeric" value={v("qty")} onChange={(e) => put("qty", e.target.value)} /></label>
      <label className="wk-field"><span>Miat <Opt /></span><input type="date" value={v("expiresOn")} onChange={(e) => put("expiresOn", e.target.value)} /></label>
    </FormDialog>
    <FormDialog open={dialog?.kind === "card"} title={v("version") ? "Malzeme kartını düzenle" : "Yeni malzeme kartı"} submitLabel="Kaydet" submitDisabled={!v("code").trim() || !v("name").trim() || !v("unitLabel").trim() || !v("storeUnit")} onClose={() => setDialog(null)}
      onSubmit={async () => { await send({ action: "item", code: v("code"), name: v("name"), unitLabel: v("unitLabel"), storeUnit: v("storeUnit"), minQty: v("minQty"), maxQty: v("maxQty"), ...(v("version") ? { version: Number(v("version")) } : {}) }, "Malzeme kartı kaydedildi."); setDialog(null); setView("malzemeler"); }}>
      <label className="wk-field"><span>Kod <Req /></span><input value={v("code")} maxLength={24} disabled={!!v("version")} onChange={(e) => put("code", e.target.value.toUpperCase())} placeholder="ELD-001" /></label>
      <label className="wk-field"><span>Ad <Req /></span><input value={v("name")} maxLength={80} onChange={(e) => put("name", e.target.value)} /></label>
      <label className="wk-field"><span>Ölçü birimi <Req /></span><input value={v("unitLabel")} maxLength={20} onChange={(e) => put("unitLabel", e.target.value)} placeholder="kutu, adet, şişe" /></label>
      <label className="wk-field"><span>Depo <Req /></span><select value={v("storeUnit")} disabled={!!v("version")} onChange={(e) => put("storeUnit", e.target.value)}>{data?.stores.filter((s) => data.actor.managedStores.includes(s.code)).map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}</select></label>
      <label className="wk-field"><span>En az stok <Opt /></span><input inputMode="numeric" value={v("minQty")} onChange={(e) => put("minQty", e.target.value)} /></label>
      <label className="wk-field"><span>En çok stok <Opt /></span><input inputMode="numeric" value={v("maxQty")} onChange={(e) => put("maxQty", e.target.value)} /></label>
    </FormDialog>
    <FormDialog open={dialog?.kind === "reject" || dialog?.kind === "return"} danger title={dialog?.kind === "return" ? "Eksik veya yanlış geldi" : "İsteği reddet"} description={dialog?.kind === "return" ? "Çıkış geri alınır ve istek depoya döner." : "Gerekçe isteyen kişiye bildirilir."} submitLabel={dialog?.kind === "return" ? "Depoya geri gönder" : "Reddet"} submitDisabled={v("reason").trim().length < 5} onClose={() => setDialog(null)}
      onSubmit={async () => { const d = dialog as { kind: "reject" | "return"; reference: string }; await send({ action: d.kind, reference: d.reference, reason: v("reason") }, "Kaydedildi."); setDialog(null); }}>
      <label className="wk-field"><span>Gerekçe <Req /></span><textarea rows={3} maxLength={300} value={v("reason")} onChange={(e) => put("reason", e.target.value)} /></label>
    </FormDialog>
  </main></CorporateShell>;
}
