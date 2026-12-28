"use client";
// Ana ekran: bugünün hastaları. Sayılar süzgeçtir; liste, bekleme süresi, saatlik geliş, birim yoğunluğu ve geciken istemler tek ekrandadır.
import Link from "next/link";
import { useState } from "react";
import type { HospitalToday, VisitState } from "../../lib/clinical-file";
import { StaleBanner, StateBox, useLive } from "../work-ui";
import { Columns, dm, Empty, fileHref, hm, Meter, Page, Panel, PatientLink, span, STATE_TONE, Tag } from "./ui";

export const STATE_TEXT: Record<VisitState, string> = { bekleyen: "Muayene bekliyor", islemde: "İşlemde", sonuc: "Sonuç bekliyor", yatan: "Yatıyor", cikis: "Çıkış işlemleri", taburcu: "Çıkış yaptı", iptal: "İptal", gelmedi: "Gelmedi" };
type Filter = "acik" | "hepsi" | VisitState | "yatanlar";
const PAGE = 25;

export default function Today() {
  const [typed, setTyped] = useState(""), [query, setQuery] = useState(""), [filter, setFilter] = useState<Filter>("acik"), [branch, setBranch] = useState(""), [limit, setLimit] = useState(PAGE);
  const live = useLive<HospitalToday>(`/api/clinical?ekran=bugun${query ? `&ara=${encodeURIComponent(query)}` : ""}`, 20_000), d = live.data;
  const open = (s: VisitState) => !["taburcu", "iptal", "gelmedi"].includes(s);
  const shown = d?.rows.filter((r) => (query || (filter === "hepsi" ? true : filter === "acik" ? open(r.state) : filter === "yatanlar" ? !!r.bedId && open(r.state) : r.state === filter)) && (!branch || r.unitCode === branch)) ?? [];
  // Bekleyenler en uzun bekleyenden, diğerleri son gelenden başlar.
  const rows = filter === "bekleyen" ? [...shown].sort((a, b) => (b.waitMinutes ?? 0) - (a.waitMinutes ?? 0)) : shown;
  const chip = (key: Filter, label: string, value: number | string, alert?: boolean) => <button type="button" aria-pressed={!query && filter === key} data-alert={alert} onClick={() => { setFilter(key); setQuery(""); setTyped(""); setLimit(PAGE); }}><b>{value}</b><span>{label}</span></button>;
  const now = d ? new Date(d.now + 3 * 3_600_000).getUTCHours() : 0, first = d ? Math.min(8, ...d.hours.filter((h) => h.count).map((h) => h.hour)) : 8, last = d ? Math.max(17, now, ...d.hours.filter((h) => h.count).map((h) => h.hour)) : 17, maxUnit = Math.max(1, ...(d?.units.map((u) => u.waiting + u.active) ?? [1]));
  const lateCount = d?.rows.reduce((n, r) => n + r.lateTests, 0) ?? 0;

  return <Page path="/hastalar" title="Bugünün hastaları" sub={d ? `${new Date(d.now).toLocaleDateString("tr-TR", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Istanbul" })} · ${d.actor.units.length ? d.actor.units.join(", ") : "Tüm hastane"} · ${hm(d.now)} itibarıyla` : "Yükleniyor"} actions={<>
    <form className="hx-search" role="search" onSubmit={(e) => { e.preventDefault(); setQuery(typed.trim()); setLimit(PAGE); }}><input aria-label="Hasta kodu, ziyaret numarası veya barkod" placeholder="Hasta kodu, ziyaret no veya barkod" value={typed} maxLength={40} onChange={(e) => setTyped(e.target.value)} /><button type="submit" className="wk-secondary">Ara</button></form>
    {d?.actor.canOpen && <Link className="wk-primary" href="/kabul">Hasta kabul</Link>}</>}>
    <StaleBanner live={live} />
    {!d ? <StateBox live={live}>{null}</StateBox> : <>
      <div className="hx-strip" role="group" aria-label="Hasta durumuna göre süz">
        {chip("hepsi", "Bugün gelen", d.query ? "—" : d.totals.arrived)}{chip("bekleyen", "Muayene bekliyor", d.totals.bekleyen)}{chip("islemde", "İşlemde", d.totals.islemde)}{chip("sonuc", "Sonuç bekliyor", d.totals.sonuc)}{chip("cikis", "Çıkış işlemleri", d.totals.cikis)}{chip("yatanlar", "Yatan", d.totals.yatan)}{chip("taburcu", "Çıkış yaptı", d.totals.taburcu)}
        <div><b>{span(d.totals.medianWait)}</b><span>Ortanca bekleme</span></div><div data-alert={lateCount > 0}><b>{lateCount}</b><span>Geciken tetkik</span></div>
      </div>
      <div className="hx-split" data-side="right">
        <Panel title={query ? `"${query}" araması` : filter === "acik" ? "Açık ziyaretler" : filter === "hepsi" ? "Bütün ziyaretler" : filter === "yatanlar" ? "Yatan hastalar" : STATE_TEXT[filter]} note={`${rows.length} kayıt`} right={<label className="hx-row"><span className="sr-only">Birime göre süz</span><select value={branch} onChange={(e) => setBranch(e.target.value)}><option value="">Bütün birimler</option>{d.units.map((u) => <option key={u.code} value={u.code}>{u.name}</option>)}</select></label>}>
          {!rows.length ? <Empty>{query ? "Bu koda uyan ziyaret yok." : "Bu durumda hasta yok."}</Empty> : <div className="hx-scroll"><table className="hx-table" data-stack><thead><tr><th>Hasta</th><th>Birim</th><th>Durum</th><th>Giriş</th><th>Bekleme</th><th>Tetkik</th><th>Hekim</th><th>Şu an</th></tr></thead><tbody>
            {rows.slice(0, limit).map((r) => <tr key={r.reference}><td><PatientLink reference={r.reference} code={r.patientCode} /><small>{r.entry === "randevu" ? "Randevulu" : "Randevusuz"}</small></td><td data-l="Birim">{r.unit}<small>Sıra {r.queueNo}{r.bedId ? ` · ${r.bedId}` : ""}</small></td><td data-l="Durum"><Tag tone={STATE_TONE[r.state]}>{STATE_TEXT[r.state]}</Tag></td><td data-l="Giriş">{r.openedAt >= Date.parse(`${d.day}T00:00:00+03:00`) ? hm(r.openedAt) : dm(r.openedAt)}</td><td data-l="Bekleme">{span(r.waitMinutes)}</td>
              <td data-l="Tetkik" className={r.lateTests ? "late" : undefined}>{r.tests ? <Link className="hx-code" href={fileHref(r.reference, r.unseen ? "sonuclar" : "istemler")}>{r.testsReady}/{r.tests} hazır</Link> : "—"}{r.unseen > 0 && <small>{r.unseen} yeni sonuç</small>}{r.lateTests > 0 && <small>{r.lateTests} geciken</small>}</td><td data-l="Hekim">{r.clinician ?? "—"}</td><td data-l="Şu an">{r.now.join(", ") || (r.state === "sonuc" ? "Tetkik sürüyor" : "—")}{r.calledAt && r.state === "bekleyen" ? <small>Çağrıldı · Oda {r.room}</small> : null}</td></tr>)}
          </tbody></table></div>}
          {rows.length > limit && <div className="hx-body"><button type="button" className="wk-secondary" onClick={() => setLimit((n) => n + 50)}>{rows.length - limit} kayıt daha göster</button></div>}
        </Panel>
        <div className="hx-stack">
          <Panel title="Saatlik geliş" note="Bugün"><div className="hx-body"><Columns label="Bugün saatlik hasta gelişi" height={210} data={d.hours.filter((h) => h.hour >= first && h.hour <= last).map((h) => ({ key: String(h.hour).padStart(2, "0"), value: h.count, hint: `${h.hour}:00–${h.hour + 1}:00`, mark: h.hour === now }))} /></div></Panel>
          <Panel title="Birim yoğunluğu" note="Açık ziyaret">{d.units.length ? <table className="hx-table"><thead><tr><th>Birim</th><th className="num">Bekleyen</th><th className="num">Toplam</th><th>En uzun</th></tr></thead><tbody>{d.units.slice(0, 10).map((u) => <tr key={u.code}><td>{u.name}<Meter value={u.waiting + u.active} max={maxUnit} label={`${u.name}: ${u.waiting + u.active} açık ziyaret`} /></td><td className="num">{u.waiting}</td><td className="num">{u.waiting + u.active}</td><td>{span(u.longest)}</td></tr>)}</tbody></table> : <Empty>Açık ziyaret yok.</Empty>}</Panel>
          <Panel title="Hedef süresi aşan istemler" note={lateCount ? `${lateCount} istem` : undefined}>{d.lateOrders.length ? <table className="hx-table"><tbody>{d.lateOrders.map((o) => <tr key={o.reference}><td><PatientLink reference={o.visit} code={o.patientCode} tab="istemler" /><small>{o.name}</small></td><td>{o.status}<small>{o.unit}</small></td><td className="late">+{span(o.lateMinutes)}</td></tr>)}</tbody></table> : <Empty>{d.noTarget ? `Geciken istem yok. ${d.noTarget} istemin hedef süresi tanımlı değil.` : "Geciken istem yok."}</Empty>}</Panel>
        </div>
      </div></>}
  </Page>;
}
