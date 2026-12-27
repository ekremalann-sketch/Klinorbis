"use client";
import { useState } from "react";
import type { ReportRow } from "../lib/ops-report";
import { StaleBanner, StateBox, useLive } from "./work-ui";
import "./flow.css";

type Report = { days: number; scope: string; rows: ReportRow[] };
const show = (r: ReportRow) => (r.value === null ? "Veri yok" : r.unit === "adet" ? String(r.value) : r.unit === "dk" && r.value >= 120 ? `${Math.floor(r.value / 60)} sa ${r.value % 60} dk` : `${r.value} ${r.unit}`);

/** Gerçek işlem kayıtlarından operasyon raporu: hasta akışı, yatak dönüşü, SKS, renkli kod ve geciken işler. */
export function OperationsReport() {
  const [days, setDays] = useState(7), live = useLive<Report>(`/api/operations-report?gun=${days}`, 60_000), data = live.data;
  return <section className="fl" style={{ padding: 0, margin: "20px auto" }} aria-labelledby="ops-report">
    <div className="fl-head"><div><h2 id="ops-report">Operasyon raporu</h2><p className="fl-muted">{data ? `${data.scope} · son ${data.days} gün` : "İşlem kayıtlarından hesaplanır."}</p></div>
      <div className="fl-tabs" role="group" aria-label="Dönem">{[[1, "Bugün"], [7, "7 gün"], [30, "30 gün"]].map(([n, label]) => <button key={n} type="button" aria-pressed={days === n} onClick={() => setDays(Number(n))}>{label}</button>)}</div></div>
    <StaleBanner live={live} />
    <StateBox live={live}>{data && <div className="fl-report">{[...new Set(data.rows.map((r) => r.group))].map((g) => <div key={g} className="fl-panel"><h3>{g}</h3><dl>{data.rows.filter((r) => r.group === g).map((r) => <div key={r.label}><dt>{r.label}<small>{r.note}</small></dt><dd>{show(r)}</dd></div>)}</dl></div>)}</div>}</StateBox>
  </section>;
}
