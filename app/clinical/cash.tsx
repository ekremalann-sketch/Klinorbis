"use client";
// Vezne: bakiyesi olan ziyaretler, günün tahsilatı ve seçilen ziyaretin hizmet dökümü.
import { useState } from "react";
import type { CashDesk } from "../../lib/clinical-file";
import { StaleBanner, StateBox, useLive } from "../work-ui";
import { FileView } from "./file-view";
import { dm, Empty, money, Page, Panel, Tag } from "./ui";

export default function Cash() {
  const [typed, setTyped] = useState(""), [query, setQuery] = useState(""), [picked, setPicked] = useState<string | null>(null), [only, setOnly] = useState(true);
  const live = useLive<CashDesk>(`/api/clinical?ekran=vezne${query ? `&ara=${encodeURIComponent(query)}` : ""}`, 20_000), d = live.data, rows = d?.rows.filter((r) => !only || query || r.balance > 0) ?? [], today = d?.today.reduce((n, t) => n + t.sum, 0) ?? 0;
  return <Page path="/vezne" title="Vezne" sub="Yapılan hizmetler katalog fiyatıyla kendiliğinden gelir; tahsilat makbuz numarasıyla kaydedilir." actions={<form className="hx-search" role="search" onSubmit={(e) => { e.preventDefault(); setQuery(typed.trim()); }}><input aria-label="Hasta kodu veya ziyaret no" placeholder="Hasta kodu veya ziyaret no" value={typed} onChange={(e) => setTyped(e.target.value)} /><button type="submit" className="wk-secondary">Ara</button></form>}>
    <StaleBanner live={live} />{!d ? <StateBox live={live}>{null}</StateBox> : <>
      <div className="hx-strip" data-wide><button type="button" aria-pressed={only} onClick={() => setOnly(true)}><b>{d.rows.filter((r) => r.balance > 0).length}</b><span>Bakiyesi olan</span></button><button type="button" aria-pressed={!only} onClick={() => setOnly(false)}><b>{d.rows.length}</b><span>Bütün ziyaretler</span></button><div><b>{money(d.rows.reduce((n, r) => n + Math.max(0, r.balance), 0))}</b><span>Bekleyen tahsilat</span></div><div><b>{money(today)}</b><span>Bugünkü tahsilat</span></div>{d.today.map((t) => <div key={t.method}><b>{money(t.sum)}</b><span>{t.method} · {t.count} makbuz</span></div>)}</div>
      <div className="hx-stack"><Panel title={only ? "Tahsilat bekleyenler" : "Ziyaretler"} note={`${rows.length} ziyaret`}>{rows.length ? <div className="hx-scroll"><table className="hx-table" data-stack><thead><tr><th>Hasta</th><th>Branş</th><th>Giriş</th><th>Durum</th><th className="num">Toplam</th><th className="num">Tahsil edilen</th><th className="num">Kalan</th><th>İşlem</th></tr></thead><tbody>{rows.slice(0, 80).map((r) => <tr key={r.reference} data-selected={picked === r.reference}><td><b>{r.patientCode}</b><small>{r.reference}</small></td><td data-l="Branş">{r.branch}</td><td data-l="Giriş">{dm(r.openedAt)}</td><td data-l="Durum"><Tag tone={r.leaving ? "warn" : r.open ? "info" : "ok"}>{r.leaving ? "Çıkış bekliyor" : r.open ? "İçeride" : "Çıkış yaptı"}</Tag>{r.missing > 0 && <small>{r.missing} kalemin fiyatı yok</small>}</td><td data-l="Toplam" className="num">{money(r.total)}</td><td data-l="Tahsil edilen" className="num">{money(r.paid)}</td><td data-l="Kalan" className="num"><b>{money(r.balance)}</b></td><td><button type="button" className={r.balance > 0 && d.canCash ? "wk-primary" : "wk-secondary"} onClick={() => { setPicked(r.reference); window.setTimeout(() => document.getElementById("vezne-dosya")?.scrollIntoView({ block: "start", behavior: "smooth" }), 80); }}>{r.balance > 0 && d.canCash ? "Tahsil et" : "Dökümü aç"}</button></td></tr>)}</tbody></table></div> : <Empty>Tahsilat bekleyen ziyaret yok.</Empty>}</Panel>
        {picked && <div id="vezne-dosya"><FileView key={picked} reference={picked} initial="vezne" showLink /></div>}</div></>}
  </Page>;
}
