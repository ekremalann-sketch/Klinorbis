"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { WasteTimerInfo } from "../../lib/sks-operations";
import "./sks.css";

type SksCheck = {
  reference: string;
  category: string;
  title: string;
  unitCode: string;
  unitName: string;
  period: string;
  targetValue: string;
  measuredValue: string;
  status: string;
  checkedByLabel: string;
  verifiedByLabel: string | null;
  decisionReason: string | null;
  createdAt: number;
};

type WasteLog = {
  reference: string;
  unitCode: string;
  unitName: string;
  bagTag: string;
  weightKg: string;
  storageTempC: string;
  storedAt: number;
  maxHours: number;
  carrierManifest: string | null;
  status: string;
  recordedByLabel: string;
  handedOverByLabel: string | null;
  timer: WasteTimerInfo;
};

type QualityDoc = {
  docCode: string;
  title: string;
  unitCode: string;
  unitName: string;
  version: string;
  status: string;
  authorLabel: string;
  approvedByLabel: string | null;
  decisionReason: string | null;
  updatedAt: number;
};

type QualityIncident = {
  reference: string;
  kind: string;
  unitCode: string;
  unitName: string;
  ownerUnit: string;
  ownerUnitName: string;
  summary: string;
  status: string;
  reporterLabel: string;
  decisionReason: string | null;
  createdAt: number;
};

type SksData = {
  actor: { email: string; label: string; role: string; unitCodes: string[]; canSeeAllUnits: boolean };
  categories: { code: string; label: string }[];
  incidentKinds: { code: string; label: string }[];
  units: { code: string; name: string }[];
  checks: SksCheck[];
  waste: WasteLog[];
  documents: QualityDoc[];
  incidents: QualityIncident[];
};

type TabKey = "checks" | "waste" | "docs" | "incidents";

async function postSks(body: Record<string, unknown>) {
  const res = await fetch("/api/sks", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-klinorbis-request": "browser",
    },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as { error?: string };
  if (!res.ok) throw new Error(data.error || "İşlem tamamlanamadı.");
  return data;
}

export default function SksPanel() {
  const [tab, setTab] = useState<TabKey>("checks");
  const [data, setData] = useState<SksData | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  // Periyodik kontrol formu
  const [cCat, setCCat] = useState("medikal_gaz");
  const [cTitle, setCTitle] = useState("");
  const [cUnit, setCUnit] = useState("TKH");
  const [cPeriod, setCPeriod] = useState("Günlük");
  const [cTarget, setCTarget] = useState("4.0 - 5.0 bar");
  const [cMeasured, setCMeasured] = useState("");
  const [cStatus, setCStatus] = useState("uygun");

  // Tıbbi atık formu
  const [wUnit, setWUnit] = useState("CTM");
  const [wBag, setWBag] = useState("");
  const [wWeight, setWWeight] = useState("");
  const [wTemp, setWTemp] = useState("18");

  // Kalite dokümanı formu
  const [dCode, setDCode] = useState("");
  const [dTitle, setDTitle] = useState("");
  const [dUnit, setDUnit] = useState("KLT");
  const [dVersion, setDVersion] = useState("1.0");
  const [dSubmitNow, setDSubmitNow] = useState(true);

  // Olay / Şikâyet / HAP / Malzeme formu
  const [iKind, setIKind] = useState("olay");
  const [iUnit, setIUnit] = useState("KLT");
  const [iOwner, setIOwner] = useState("KLT");
  const [iSummary, setISummary] = useState("");

  // Satır içi karar alanları
  const [rowNote, setRowNote] = useState<Record<string, string>>({});
  const [rowUnit, setRowUnit] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/sks", { cache: "no-store" });
      const d = (await res.json()) as SksData & { error?: string };
      if (!res.ok) throw new Error(d.error || "SKS verisi alınamadı.");
      setData(d);
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "Bağlantı hatası." });
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/sks", { cache: "no-store" })
      .then((res) => res.json().then((d) => ({ ok: res.ok, d: d as SksData & { error?: string } })))
      .then(({ ok, d }) => {
        if (!active) return;
        if (!ok) {
          setFeedback({ kind: "error", text: d.error || "SKS verisi alınamadı." });
          return;
        }
        setData(d);
      })
      .catch(() => {
        if (active) setFeedback({ kind: "error", text: "Bağlantı hatası." });
      });
    return () => {
      active = false;
    };
  }, []);

  async function mutate(body: Record<string, unknown>, okText: string, onSuccess?: () => void) {
    setBusy(true);
    setFeedback(null);
    try {
      await postSks(body);
      onSuccess?.();
      await load();
      setFeedback({ kind: "ok", text: okText });
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "İşlem reddedildi." });
    } finally {
      setBusy(false);
    }
  }

  const units = data?.units ?? [];

  return (
    <div className="sks-shell">
      <header className="sks-topbar">
        <div className="sks-brand">
          <span className="sks-mark">K</span>
          <div>
            <h1>SKS Periyodik Kontroller, Tıbbi Atık &amp; Kalite</h1>
            <small>Sağlıkta Kalite Standartları (SKS) · Görevler Ayrılığı (SoD) ve Değişmez Denetim İzi</small>
          </div>
        </div>
        <nav className="sks-nav" aria-label="Kurumsal modüller">
          <Link href="/merkez">Operasyon Merkezi</Link>
          <Link href="/izleme">Süreç İzleme</Link>
          <Link href="/sks-kalite" className="active">SKS &amp; Kalite</Link>
          <Link href="/varliklar">Varlık &amp; Zimmet</Link>
          <Link href="/kodlar">Renkli Kodlar</Link>
        </nav>
      </header>

      <main className="sks-main">
        {feedback && (
          <div className={`sks-alert ${feedback.kind}`} role="status">
            {feedback.text}
          </div>
        )}

        <div className="sks-tabs" role="tablist" aria-label="SKS modülleri">
          <button type="button" role="tab" aria-selected={tab === "checks"} onClick={() => setTab("checks")}>
            SKS Periyodik Kontroller ({data?.checks.length ?? 0})
          </button>
          <button type="button" role="tab" aria-selected={tab === "waste"} onClick={() => setTab("waste")}>
            Tıbbi Atık &amp; 48s/7g Takip ({data?.waste.length ?? 0})
          </button>
          <button type="button" role="tab" aria-selected={tab === "docs"} onClick={() => setTab("docs")}>
            Kalite Dokümanları ({data?.documents.length ?? 0})
          </button>
          <button type="button" role="tab" aria-selected={tab === "incidents"} onClick={() => setTab("incidents")}>
            Olay, Şikâyet, HAP &amp; Malzeme ({data?.incidents.length ?? 0})
          </button>
        </div>

        {tab === "checks" && (
          <div className="sks-grid">
            <section className="sks-card">
              <h2>Yeni Periyodik Kontrol Kaydı</h2>
              <p className="sks-sub">Medikal gaz basıncı, su klor ölçümü, 3 aylık bina turu ve jeneratör/UPS kontrollerini kaydedin.</p>
              <form
                className="sks-form"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  void mutate(
                    {
                      action: "create-check",
                      category: cCat,
                      title: cTitle,
                      unitCode: cUnit,
                      period: cPeriod,
                      targetValue: cTarget,
                      measuredValue: cMeasured,
                      status: cStatus,
                    },
                    "Periyodik kontrol kaydedildi.",
                    () => {
                      setCTitle("");
                      setCMeasured("");
                    },
                  );
                }}
              >
                <label className="sks-field">
                  Kategori
                  <select value={cCat} onChange={(e) => setCCat(e.target.value)}>
                    {(data?.categories ?? []).map((c) => (
                      <option key={c.code} value={c.code}>{c.label}</option>
                    ))}
                  </select>
                </label>
                <label className="sks-field">
                  Kontrol Başlığı
                  <input required minLength={3} value={cTitle} onChange={(e) => setCTitle(e.target.value)} placeholder="Örn: Oksijen manifold hat basıncı" />
                </label>
                <label className="sks-field">
                  Birim
                  <select value={cUnit} onChange={(e) => setCUnit(e.target.value)}>
                    {units.map((u) => <option key={u.code} value={u.code}>{u.name} ({u.code})</option>)}
                  </select>
                </label>
                <label className="sks-field">
                  Periyot
                  <select value={cPeriod} onChange={(e) => setCPeriod(e.target.value)}>
                    <option>Günlük</option>
                    <option>Haftalık</option>
                    <option>Aylık</option>
                    <option>3 Aylık</option>
                  </select>
                </label>
                <label className="sks-field">
                  Hedef Değer
                  <input required value={cTarget} onChange={(e) => setCTarget(e.target.value)} />
                </label>
                <label className="sks-field">
                  Ölçülen Değer
                  <input required value={cMeasured} onChange={(e) => setCMeasured(e.target.value)} placeholder="Örn: 4.5 bar" />
                </label>
                <label className="sks-field">
                  Sonuç
                  <select value={cStatus} onChange={(e) => setCStatus(e.target.value)}>
                    <option value="uygun">Uygun</option>
                    <option value="uygunsuz">Uygunsuz</option>
                  </select>
                </label>
                <button type="submit" className="sks-btn primary" disabled={busy}>Kaydet</button>
              </form>
            </section>

            <section className="sks-card">
              <h2>Kontrol Listesi &amp; Bağımsız Doğrulama (SoD)</h2>
              <p className="sks-sub">Ölçümü yapan personel kendi kaydını doğrulayamaz; ikinci bir yetkili onayı gereklidir.</p>
              <div className="sks-list">
                {!data?.checks.length && <p className="sks-sub">Henüz periyodik kontrol kaydı bulunmuyor.</p>}
                {data?.checks.map((c) => (
                  <article key={c.reference} className="sks-row-card">
                    <div className="sks-row-head">
                      <strong>{c.reference} · {c.title}</strong>
                      <span className={`sks-pill ${c.status === "uygun" ? "ok" : "bad"}`}>
                        {c.status === "uygun" ? "Uygun" : "Uygunsuz"}
                      </span>
                    </div>
                    <div className="sks-meta">
                      <span>Birim: <b>{c.unitName}</b></span>
                      <span>Periyot: <b>{c.period}</b></span>
                      <span>Hedef: <b>{c.targetValue}</b></span>
                      <span>Ölçülen: <b>{c.measuredValue}</b></span>
                      <span>Ölçen: <b>{c.checkedByLabel}</b></span>
                      <span>Doğrulayan: <b>{c.verifiedByLabel ?? "Bekliyor"}</b></span>
                    </div>
                    {c.decisionReason && <small>Not: {c.decisionReason}</small>}
                    {!c.verifiedByLabel && (
                      <div className="sks-actions">
                        <input
                          placeholder="Doğrulama / ret gerekçesi"
                          value={rowNote[c.reference] ?? ""}
                          onChange={(e) => setRowNote((p) => ({ ...p, [c.reference]: e.target.value }))}
                        />
                        <button
                          type="button"
                          className="sks-btn info"
                          disabled={busy}
                          onClick={() =>
                            void mutate(
                              { action: "verify-check", reference: c.reference, decision: "approve", reason: rowNote[c.reference] || undefined },
                              `${c.reference} doğrulandı.`,
                            )
                          }
                        >
                          Onayla (SoD)
                        </button>
                        <button
                          type="button"
                          className="sks-btn danger"
                          disabled={busy || (rowNote[c.reference] ?? "").trim().length < 5}
                          onClick={() =>
                            void mutate(
                              { action: "verify-check", reference: c.reference, decision: "reject", reason: rowNote[c.reference] },
                              `${c.reference} gerekçeyle reddedildi.`,
                            )
                          }
                        >
                          Gerekçeyle Reddet
                        </button>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </section>
          </div>
        )}

        {tab === "waste" && (
          <div className="sks-grid">
            <section className="sks-card">
              <h2>Tıbbi Atık Depolama Kaydı</h2>
              <p className="sks-sub">Depo sıcaklığı ≤4°C ise 168 saat (7 gün), üzerindeyse 48 saat azami bekleme süresi otomatik hesaplanır.</p>
              <form
                className="sks-form"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  void mutate(
                    { action: "create-waste", unitCode: wUnit, bagTag: wBag, weightKg: Number(wWeight), storageTempC: Number(wTemp) },
                    "Tıbbi atık kaydı oluşturuldu.",
                    () => {
                      setWBag("");
                      setWWeight("");
                    },
                  );
                }}
              >
                <label className="sks-field">
                  Birim
                  <select value={wUnit} onChange={(e) => setWUnit(e.target.value)}>
                    {units.map((u) => <option key={u.code} value={u.code}>{u.name} ({u.code})</option>)}
                  </select>
                </label>
                <label className="sks-field">
                  Kırmızı Torba / Kutu Etiketi
                  <input required value={wBag} onChange={(e) => setWBag(e.target.value)} placeholder="Örn: TA-2026-081" />
                </label>
                <label className="sks-field">
                  Ağırlık (kg)
                  <input required type="number" step="0.1" min="0.1" max="1000" value={wWeight} onChange={(e) => setWWeight(e.target.value)} />
                </label>
                <label className="sks-field">
                  Geçici Depo Sıcaklığı (°C)
                  <input required type="number" step="0.5" min="-20" max="50" value={wTemp} onChange={(e) => setWTemp(e.target.value)} />
                </label>
                <button type="submit" className="sks-btn primary" disabled={busy}>Depoya Al</button>
              </form>
            </section>

            <section className="sks-card">
              <h2>Geçici Depo &amp; 48s / 7g Süre İzleme</h2>
              <div className="sks-list">
                {!data?.waste.length && <p className="sks-sub">Henüz tıbbi atık kaydı yok.</p>}
                {data?.waste.map((w) => (
                  <article key={w.reference} className="sks-row-card">
                    <div className="sks-row-head">
                      <strong>{w.reference} · Torba {w.bagTag} ({w.weightKg} kg)</strong>
                      <span className={`sks-pill ${w.status === "teslim_edildi" ? "ok" : w.timer.alertLevel === "asim" ? "bad" : w.timer.alertLevel === "uyari" ? "warn" : "info"}`}>
                        {w.status === "teslim_edildi" ? "Taşıyıcıya Teslim Edildi" : w.timer.label}
                      </span>
                    </div>
                    <div className="sks-meta">
                      <span>Birim: <b>{w.unitName}</b></span>
                      <span>Sıcaklık: <b>{w.storageTempC} °C</b></span>
                      <span>Azami Süre: <b>{w.maxHours} saat</b></span>
                      <span>Kaydeden: <b>{w.recordedByLabel}</b></span>
                      {w.carrierManifest && <span>Alındı Belgesi: <b>{w.carrierManifest}</b></span>}
                    </div>
                    {w.status !== "teslim_edildi" && (
                      <div className="sks-actions">
                        <input
                          placeholder="Lisanslı taşıyıcı alındı belgesi no"
                          value={rowNote[w.reference] ?? ""}
                          onChange={(e) => setRowNote((p) => ({ ...p, [w.reference]: e.target.value }))}
                        />
                        <button
                          type="button"
                          className="sks-btn primary"
                          disabled={busy || (rowNote[w.reference] ?? "").trim().length < 3}
                          onClick={() =>
                            void mutate(
                              { action: "handover-waste", reference: w.reference, carrierManifest: rowNote[w.reference] },
                              `${w.reference} taşıyıcıya teslim edildi.`,
                            )
                          }
                        >
                          Teslim Et
                        </button>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </section>
          </div>
        )}

        {tab === "docs" && (
          <div className="sks-grid">
            <section className="sks-card">
              <h2>Yeni Kalite Dokümanı</h2>
              <p className="sks-sub">Yazar kendi dokümanını onaylayamaz (SoD); birim veya operasyon yöneticisi onayı gerekir.</p>
              <form
                className="sks-form"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  void mutate(
                    { action: "create-document", docCode: dCode, title: dTitle, unitCode: dUnit, version: dVersion, submitForApproval: dSubmitNow },
                    "Kalite dokümanı kaydedildi.",
                    () => {
                      setDCode("");
                      setDTitle("");
                    },
                  );
                }}
              >
                <label className="sks-field">
                  Doküman Kodu
                  <input required value={dCode} onChange={(e) => setDCode(e.target.value)} placeholder="Örn: KLT-TL-014" />
                </label>
                <label className="sks-field">
                  Başlık
                  <input required minLength={3} value={dTitle} onChange={(e) => setDTitle(e.target.value)} placeholder="Örn: Tıbbi Atık Toplama Talimatı" />
                </label>
                <label className="sks-field">
                  Birim
                  <select value={dUnit} onChange={(e) => setDUnit(e.target.value)}>
                    {units.map((u) => <option key={u.code} value={u.code}>{u.name} ({u.code})</option>)}
                  </select>
                </label>
                <label className="sks-field">
                  Sürüm
                  <input required value={dVersion} onChange={(e) => setDVersion(e.target.value)} />
                </label>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "0.84rem" }}>
                  <input type="checkbox" checked={dSubmitNow} onChange={(e) => setDSubmitNow(e.target.checked)} />
                  Doğrudan onaya gönder
                </label>
                <button type="submit" className="sks-btn primary" disabled={busy}>Kaydet</button>
              </form>
            </section>

            <section className="sks-card">
              <h2>Doküman Onay &amp; Yayın Listesi</h2>
              <div className="sks-list">
                {!data?.documents.length && <p className="sks-sub">Henüz kalite dokümanı yok.</p>}
                {data?.documents.map((doc) => (
                  <article key={doc.docCode} className="sks-row-card">
                    <div className="sks-row-head">
                      <strong>{doc.docCode} (v{doc.version}) · {doc.title}</strong>
                      <span className={`sks-pill ${doc.status === "yayinda" ? "ok" : doc.status === "reddedildi" ? "bad" : "info"}`}>
                        {doc.status}
                      </span>
                    </div>
                    <div className="sks-meta">
                      <span>Birim: <b>{doc.unitName}</b></span>
                      <span>Hazırlayan: <b>{doc.authorLabel}</b></span>
                      <span>Onaylayan: <b>{doc.approvedByLabel ?? "—"}</b></span>
                    </div>
                    {doc.decisionReason && <small>Karar notu: {doc.decisionReason}</small>}
                    {(doc.status === "taslak" || doc.status === "reddedildi") && (
                      <div className="sks-actions">
                        <button
                          type="button"
                          className="sks-btn secondary"
                          disabled={busy}
                          onClick={() => void mutate({ action: "decide-document", docCode: doc.docCode, decision: "submit" }, `${doc.docCode} onaya gönderildi.`)}
                        >
                          Onaya Gönder
                        </button>
                      </div>
                    )}
                    {doc.status === "onay_bekliyor" && (
                      <div className="sks-actions">
                        <input
                          placeholder="Onay notu / ret gerekçesi"
                          value={rowNote[doc.docCode] ?? ""}
                          onChange={(e) => setRowNote((p) => ({ ...p, [doc.docCode]: e.target.value }))}
                        />
                        <button
                          type="button"
                          className="sks-btn info"
                          disabled={busy}
                          onClick={() =>
                            void mutate(
                              { action: "decide-document", docCode: doc.docCode, decision: "approve", reason: rowNote[doc.docCode] || undefined },
                              `${doc.docCode} yayına alındı.`,
                            )
                          }
                        >
                          Onayla (SoD)
                        </button>
                        <button
                          type="button"
                          className="sks-btn danger"
                          disabled={busy || (rowNote[doc.docCode] ?? "").trim().length < 5}
                          onClick={() =>
                            void mutate(
                              { action: "decide-document", docCode: doc.docCode, decision: "reject", reason: rowNote[doc.docCode] },
                              `${doc.docCode} reddedildi.`,
                            )
                          }
                        >
                          Gerekçeyle Reddet
                        </button>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </section>
          </div>
        )}

        {tab === "incidents" && (
          <div className="sks-grid">
            <section className="sks-card">
              <h2>Olay, Şikâyet, HAP &amp; Malzeme Bildirimi</h2>
              <p className="sks-sub">Metinlerdeki kişisel kimlik/iletişim bilgileri kaydedilmeden önce otomatik maskelenir.</p>
              <form
                className="sks-form"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  void mutate(
                    { action: "create-incident", kind: iKind, unitCode: iUnit, ownerUnit: iOwner, summary: iSummary },
                    "Kalite / malzeme bildirimi kaydedildi.",
                    () => setISummary(""),
                  );
                }}
              >
                <label className="sks-field">
                  Kayıt Türü
                  <select value={iKind} onChange={(e) => setIKind(e.target.value)}>
                    {(data?.incidentKinds ?? []).map((k) => <option key={k.code} value={k.code}>{k.label}</option>)}
                  </select>
                </label>
                <label className="sks-field">
                  Bildiren Birim
                  <select value={iUnit} onChange={(e) => setIUnit(e.target.value)}>
                    {units.map((u) => <option key={u.code} value={u.code}>{u.name} ({u.code})</option>)}
                  </select>
                </label>
                <label className="sks-field">
                  Sorumlu Birim
                  <select value={iOwner} onChange={(e) => setIOwner(e.target.value)}>
                    {units.map((u) => <option key={u.code} value={u.code}>{u.name} ({u.code})</option>)}
                  </select>
                </label>
                <label className="sks-field">
                  Özet (Hasta adı / TCKN yazmayın)
                  <textarea required minLength={5} rows={3} value={iSummary} onChange={(e) => setISummary(e.target.value)} />
                </label>
                <button type="submit" className="sks-btn primary" disabled={busy}>Kaydet</button>
              </form>
            </section>

            <section className="sks-card">
              <h2>Açık &amp; İncelenen Kayıtlar</h2>
              <div className="sks-list">
                {!data?.incidents.length && <p className="sks-sub">Henüz bildirim kaydı bulunmuyor.</p>}
                {data?.incidents.map((inc) => (
                  <article key={inc.reference} className="sks-row-card">
                    <div className="sks-row-head">
                      <strong>{inc.reference} · {inc.kind}</strong>
                      <span className={`sks-pill ${inc.status === "kapandi" ? "ok" : inc.status === "dof_acildi" ? "warn" : "info"}`}>
                        {inc.status}
                      </span>
                    </div>
                    <div>{inc.summary}</div>
                    <div className="sks-meta">
                      <span>Bildiren Birim: <b>{inc.unitName}</b></span>
                      <span>Sorumlu Birim: <b>{inc.ownerUnitName} ({inc.ownerUnit})</b></span>
                      <span>Bildiren: <b>{inc.reporterLabel}</b></span>
                    </div>
                    {inc.decisionReason && <small>Karar / Aktarım Notu: {inc.decisionReason}</small>}
                    {inc.status !== "kapandi" && (
                      <div className="sks-actions">
                        <input
                          placeholder="Gerekçe / DÖF veya aktarım notu"
                          value={rowNote[inc.reference] ?? ""}
                          onChange={(e) => setRowNote((p) => ({ ...p, [inc.reference]: e.target.value }))}
                        />
                        <button
                          type="button"
                          className="sks-btn info"
                          disabled={busy}
                          onClick={() =>
                            void mutate(
                              { action: "update-incident", reference: inc.reference, decision: "dof", reason: rowNote[inc.reference] || undefined },
                              `${inc.reference} için DÖF açıldı.`,
                            )
                          }
                        >
                          Onayla / DÖF Aç
                        </button>
                        <button
                          type="button"
                          className="sks-btn danger"
                          disabled={busy || (rowNote[inc.reference] ?? "").trim().length < 5}
                          onClick={() =>
                            void mutate(
                              { action: "update-incident", reference: inc.reference, decision: "reject", reason: rowNote[inc.reference] },
                              `${inc.reference} gerekçeyle reddedildi.`,
                            )
                          }
                        >
                          Gerekçeyle Reddet
                        </button>
                        <select
                          aria-label="Aktarılacak birim"
                          value={rowUnit[inc.reference] ?? ""}
                          onChange={(e) => setRowUnit((p) => ({ ...p, [inc.reference]: e.target.value }))}
                        >
                          <option value="">Birime aktar…</option>
                          {units.filter((u) => u.code !== inc.ownerUnit).map((u) => (
                            <option key={u.code} value={u.code}>{u.name} ({u.code})</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="sks-btn secondary"
                          disabled={busy || !rowUnit[inc.reference] || (rowNote[inc.reference] ?? "").trim().length < 5}
                          onClick={() =>
                            void mutate(
                              {
                                action: "update-incident",
                                reference: inc.reference,
                                decision: "transfer",
                                nextUnitCode: rowUnit[inc.reference],
                                reason: rowNote[inc.reference],
                              },
                              `${inc.reference} ${rowUnit[inc.reference]} birimine aktarıldı.`,
                            )
                          }
                        >
                          Birime Aktar
                        </button>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
