"use client";
// Hasta ekranlarının ortak parçaları: biçimlendirme, etiketler ve tek renkli erişilebilir grafikler.
// Grafik kuralı: tek seri tek renktir, değer yazıyla da okunur, her grafiğin tablo karşılığı vardır.
import Link from "next/link";
import type { ReactNode } from "react";
import CorporateShell from "../corporate-shell";
import "../flow.css";
import "../clinical.css";

const TZ = "Europe/Istanbul";
export const hm = (t: number) => new Date(t).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", timeZone: TZ });
export const dm = (t: number) => new Date(t).toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: TZ });
export const span = (m: number | null | undefined) => (m === null || m === undefined ? "—" : m < 60 ? `${m} dk` : m < 1440 ? `${Math.floor(m / 60)} sa ${m % 60} dk` : `${Math.floor(m / 1440)} gün`);
export const money = (minor: number) => `${(minor / 100).toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺`;
/** "1.250,50" → 125050 kuruş; geçersizse null. */
export function toMinor(text: string): number | null {
  const clean = text.trim().replace(/\s|₺/g, "");
  const normal = clean.includes(",") ? clean.replace(/\./g, "").replace(",", ".") : /^\d{1,3}(\.\d{3})+$/.test(clean) ? clean.replace(/\./g, "") : clean;
  return /^\d+(\.\d{1,2})?$/.test(normal) ? Math.round(Number(normal) * 100) : null;
}
export const fileHref = (reference: string, tab = "") => `/hasta-dosyasi?ziyaret=${reference}${tab ? `&sekme=${tab}` : ""}`;

export function Tag({ tone, children }: { tone?: "ok" | "warn" | "bad" | "info"; children: ReactNode }) { return <span className="hx-tag" data-tone={tone}>{children}</span>; }
export const STATE_TONE: Record<string, "ok" | "warn" | "bad" | "info" | undefined> = { bekleyen: "warn", islemde: "info", sonuc: "info", yatan: undefined, cikis: undefined, taburcu: "ok", iptal: "bad", gelmedi: "bad" };
export const ORDER_TONE = (status: string): "ok" | "warn" | "bad" | "info" | undefined => status === "iptal" || status === "numune_reddedildi" ? "bad" : ["onaylandi", "cevaplandi", "yapildi"].includes(status) ? "ok" : status === "istendi" ? "warn" : "info";

export function Page({ path, title, sub, actions, children }: { path: string; title: string; sub?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return <CorporateShell activePath={path} moduleTitle={title}><main className="hx">
    <header className="hx-head"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>{actions && <div className="hx-head-actions">{actions}</div>}</header>
    {children}
  </main></CorporateShell>;
}
export function Panel({ title, note, right, children, id }: { title: string; note?: string; right?: ReactNode; children: ReactNode; id?: string }) {
  return <section className="hx-panel" aria-label={title} id={id}><div className="hx-panel-head"><h2>{title}</h2>{note && <span>{note}</span>}{right}</div>{children}</section>;
}
export function Empty({ children }: { children: ReactNode }) { return <p className="hx-empty">{children}</p>; }
export function PatientLink({ reference, code, tab }: { reference: string; code: string; tab?: string }) { return <Link className="hx-code" href={fileHref(reference, tab)}>{code}</Link>; }

/** Dikey sütun grafiği. Etiketler seyrek yazılır; her sütunun üzerinde değeri başlık olarak durur. */
export function Columns({ data, label, height = 132, every = 1, width = 640 }: { data: { key: string; value: number; hint?: string; mark?: boolean }[]; label: string; height?: number; every?: number; width?: number }) {
  const max = Math.max(1, ...data.map((d) => d.value)), W = width, top = 18, base = height - 22, slot = W / Math.max(1, data.length), bar = Math.min(26, slot - 3), peak = data.findIndex((d) => d.value === max && max > 0);
  if (!data.some((d) => d.value)) return <Empty>Veri yok.</Empty>;
  return <svg className="hx-chart" viewBox={`0 0 ${W} ${height}`} role="img" aria-label={`${label}. En yüksek: ${data[peak]?.key} ${max}.`}>
    {[0.5, 1].map((f) => <line key={f} className="hx-grid" x1={0} x2={W} y1={base - (base - top) * f} y2={base - (base - top) * f} />)}
    <line className="hx-axis" x1={0} x2={W} y1={base} y2={base} />
    {data.map((d, i) => { const h = Math.round(((base - top) * d.value) / max), x = i * slot + (slot - bar) / 2; return <g key={d.key} className="hx-col" data-mark={d.mark || undefined}>
      <rect className="hx-hit" x={i * slot} y={0} width={slot} height={base} /><title>{`${d.hint ?? d.key}: ${d.value}`}</title>
      {h > 0 && <path d={`M${x} ${base}V${base - h + Math.min(3, h)}q0 ${-Math.min(3, h)} ${Math.min(3, h)} ${-Math.min(3, h)}h${bar - 2 * Math.min(3, h)}q${Math.min(3, h)} 0 ${Math.min(3, h)} ${Math.min(3, h)}V${base}z`} />}
      {(i === peak || (data.length <= 16 && d.value > 0)) && <text className="hx-val" x={x + bar / 2} y={base - h - 5} textAnchor="middle">{d.value}</text>}
      {i % every === 0 && <text className="hx-tick" x={x + bar / 2} y={height - 6} textAnchor="middle">{d.key}</text>}
    </g>; })}
  </svg>;
}
/** Yatay oran çubuğu (tablo hücresi içinde). */
export function Meter({ value, max, label }: { value: number; max: number; label: string }) {
  return <svg className="hx-meter" viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label={label}><rect className="hx-meter-bg" width={100} height={8} rx={2} /><rect className="hx-meter-fg" width={max ? Math.max(value ? 2 : 0, (value / max) * 100) : 0} height={8} rx={2} /></svg>;
}
