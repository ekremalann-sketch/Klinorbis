"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import type { ChainHopDTO, ProcessChainDTO } from "../../lib/chain-tracker";
import {
  computeFlowEfficiencyKpis,
  OPERATIONAL_AUTOMATION_CHAINS,
} from "../../lib/flow-analytics";
import type { GuidedIntakeSuggestion, IntakeChannel } from "../../lib/guided-intake";
import CorporateShell from "../corporate-shell";
import "./izleme.css";

type IntakeSnapshot = {
  actor: { email: string; label: string; role: string; unitCodes: string[]; canSeeAllUnits: boolean };
  emergencyNotice: string;
  channels: IntakeChannel[];
  requestTypes: { code: string; label: string; group: string; defaultUnit: string; minutes: number; hint: string }[];
  units: { code: string; name: string; kind: string }[];
  chains: ProcessChainDTO[];
  generatedAt: number;
};

const STATUS_LABELS: Record<string, string> = {
  acik: "Açık · Kabul bekliyor",
  islemde: "İşlemde",
  onay_bekliyor: "Onay bekliyor",
  tamamlandi: "Tamamlandı",
  reddedildi: "Reddedildi",
};

const HOP_LABELS: Record<ChainHopDTO["action"], string> = {
  alindi: "Kayıt Alındı (Bağlantı Noktası)",
  yonlendirildi: "Birime Yönlendirildi",
  kabul_edildi: "Birim Tarafından Kabul Edildi",
  onaylandi: "Bağımsız Onay Verildi",
  reddedildi: "Gerekçeyle Reddedildi",
  aktarildi: "Sonraki Birime Aktarıldı",
  tamamlandi: "Süreç Tamamlandı",
};

function fmtTime(ms: number) {
  return new Date(ms).toLocaleString("tr-TR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function fmtDuration(sec: number) {
  if (sec < 60) return `${sec} sn`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} dk`;
  return `${Math.floor(min / 60)} sa ${min % 60} dk`;
}

async function postIntake(body: Record<string, unknown>) {
  const res = await fetch("/api/intake", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-klinorbis-request": "browser",
    },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as { chain?: ProcessChainDTO; error?: string };
  if (!res.ok) throw new Error(data.error || "İşlem tamamlanamadı.");
  return data;
}

export default function ChainTracker() {
  const [snap, setSnap] = useState<IntakeSnapshot | null>(null);
  const [selectedRef, setSelectedRef] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [channelFilter, setChannelFilter] = useState<string>("all");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  // Sol panel: yeni yönlendirmeli kayıt formu
  const [channel, setChannel] = useState<IntakeChannel>("Telefon");
  const [requestTypeCode, setRequestTypeCode] = useState("");
  const [title, setTitle] = useState("");
  const [location, setLocation] = useState("");
  const [callerRef, setCallerRef] = useState("");
  const [suggestion, setSuggestion] = useState<GuidedIntakeSuggestion | null>(null);

  // Seçili zincir işlem alanları
  const [rejectReason, setRejectReason] = useState("");
  const [returnPrev, setReturnPrev] = useState(true);
  const [transferUnit, setTransferUnit] = useState("");
  const [transferReason, setTransferReason] = useState("");
  const [approveNote, setApproveNote] = useState("");

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== "all") qs.set("status", statusFilter);
      if (channelFilter !== "all") qs.set("channel", channelFilter);
      const res = await fetch(`/api/intake?${qs.toString()}`, { cache: "no-store" });
      const data = (await res.json()) as IntakeSnapshot & { error?: string };
      if (!res.ok) throw new Error(data.error || "Veri alınamadı.");
      setSnap(data);
      setSelectedRef((prev) =>
        prev && data.chains.some((c) => c.reference === prev)
          ? prev
          : data.chains[0]?.reference ?? "",
      );
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "Bağlantı hatası." });
    }
  }, [statusFilter, channelFilter]);

  useEffect(() => {
    let active = true;
    const qs = new URLSearchParams();
    if (statusFilter !== "all") qs.set("status", statusFilter);
    if (channelFilter !== "all") qs.set("channel", channelFilter);
    fetch(`/api/intake?${qs.toString()}`, { cache: "no-store" })
      .then((res) => res.json().then((data) => ({ ok: res.ok, data: data as IntakeSnapshot & { error?: string } })))
      .then(({ ok, data }) => {
        if (!active) return;
        if (!ok) {
          setFeedback({ kind: "error", text: data.error || "Veri alınamadı." });
          return;
        }
        setSnap(data);
        setSelectedRef((prev) =>
          prev && data.chains.some((c) => c.reference === prev)
            ? prev
            : data.chains[0]?.reference ?? "",
        );
      })
      .catch(() => {
        if (active) setFeedback({ kind: "error", text: "Bağlantı hatası." });
      });
    return () => {
      active = false;
    };
  }, [statusFilter, channelFilter]);

  // Canlı deterministik klinik dışı rota önizlemesi (serbest metin URL yerine POST gövdesinde gönderilir)
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch("/api/intake", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-klinorbis-request": "browser",
        },
        body: JSON.stringify({
          action: "suggest",
          channel,
          requestTypeCode: requestTypeCode || undefined,
          query: title.trim() || undefined,
        }),
        signal: controller.signal,
      })
        .then((r) => (r.ok ? (r.json() as Promise<{ suggestion?: GuidedIntakeSuggestion }>) : Promise.resolve(null)))
        .then((d) => {
          if (d?.suggestion) setSuggestion(d.suggestion);
        })
        .catch(() => {});
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [channel, requestTypeCode, title]);

  const selectedChain = useMemo(
    () => snap?.chains.find((c) => c.reference === selectedRef) ?? null,
    [snap, selectedRef],
  );

  const kpis = useMemo(() => {
    const list = snap?.chains ?? [];
    return {
      acik: list.filter((c) => c.status === "acik").length,
      islemde: list.filter((c) => c.status === "islemde" || c.status === "onay_bekliyor").length,
      breached: list.filter((c) => c.slaBreached).length,
      tamamlandi: list.filter((c) => c.status === "tamamlandi").length,
    };
  }, [snap]);

  const efficiencyKpis = useMemo(
    () => computeFlowEfficiencyKpis(snap?.chains ?? []),
    [snap],
  );

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await postIntake({
        action: "create",
        sourceChannel: channel,
        requestTypeCode: requestTypeCode || undefined,
        title: title.trim(),
        location: location.trim() || undefined,
        callerRef: callerRef.trim() || undefined,
      });
      setTitle("");
      setLocation("");
      setCallerRef("");
      setRequestTypeCode("");
      await load();
      if (res.chain) setSelectedRef(res.chain.reference);
      setFeedback({ kind: "ok", text: `Yeni izleme zinciri oluşturuldu: ${res.chain?.reference ?? ""}` });
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "Kayıt oluşturulamadı." });
    } finally {
      setBusy(false);
    }
  }

  async function runAction(body: Record<string, unknown>, okMessage: string) {
    setBusy(true);
    setFeedback(null);
    try {
      await postIntake(body);
      setRejectReason("");
      setTransferReason("");
      setApproveNote("");
      await load();
      setFeedback({ kind: "ok", text: okMessage });
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "İşlem uygulanamadı." });
    } finally {
      setBusy(false);
    }
  }

  const isClosed = selectedChain?.status === "tamamlandi" || selectedChain?.status === "reddedildi";
  const canCloseSelected = Boolean(
    selectedChain &&
      !isClosed &&
      selectedChain.currentOwner &&
      selectedChain.status !== "acik" &&
      snap?.actor &&
      (snap.actor.role === "operations_manager" || snap.actor.unitCodes.includes(selectedChain.currentUnitCode)),
  );

  return (
    <CorporateShell
      activePath="/izleme"
      moduleTitle="Süreç İzleme"
      badgeText="Çağrı & Zincir"
      subtitle="Bağlantı noktası → Alan kişi → Veren kişi → Kabul eden → Onay / Aktarım zinciri"
    >
      <div className="iz-shell">
        <div className="iz-emergency" role="note">
          <span>{snap?.emergencyNotice ?? "Bu kanal acil sağlık hizmeti değildir. Tıbbi acil durumda hemen 112'yi arayın."}</span>
          <span>Sistem klinik karar vermez; yalnızca operasyonel süreç izleme yürütülür.</span>
        </div>

        <main className="iz-main">
          {feedback && (
            <div className={`iz-alert ${feedback.kind}`} role="status">
              {feedback.text}
            </div>
          )}

          <section className="iz-kpis" aria-label="Süreç özeti">
            <div className="iz-kpi"><b>{kpis.acik}</b><span>Kabul Bekleyen</span></div>
            <div className="iz-kpi"><b>{kpis.islemde}</b><span>İşlemde</span></div>
            <div className={`iz-kpi ${kpis.breached > 0 ? "warn" : ""}`}><b>{kpis.breached}</b><span>Hedef Süre (SLA) Aşımı</span></div>
            <div className="iz-kpi"><b>{kpis.tamamlandi}</b><span>Tamamlanan</span></div>
          </section>

          <section className="iz-matrix-card" aria-labelledby="automation-matrix-heading">
            <div className="iz-matrix-head">
              <div>
                <h2 id="automation-matrix-heading">Otomasyon Bağlantı Matrisi &amp; Verimlilik KPI&apos;ları</h2>
                <p className="iz-sub">
                  Klinik dışı 4 temel hastane operasyon zincirinin hedef süreleri (SLA), otomatik modül geçişleri ve eskalasyon noktaları.
                </p>
              </div>
              <span className="iz-matrix-badge">Klinik Karar Yok · Yalnız Süreç Otomasyonu</span>
            </div>

            <div className="iz-eff-kpis" aria-label="Canlı verimlilik göstergeleri">
              <div className="iz-eff-kpi">
                <small>SLA Uyumu</small>
                <b>%{efficiencyKpis.slaCompliancePct}</b>
                <span>{efficiencyKpis.totalChains} izlenen zincir</span>
              </div>
              <div className="iz-eff-kpi">
                <small>Ort. Kabul Süresi</small>
                <b>{efficiencyKpis.avgAcceptMinutes !== null ? `${efficiencyKpis.avgAcceptMinutes} dk` : "—"}</b>
                <span>Yönlendirme → Kabul</span>
              </div>
              <div className="iz-eff-kpi">
                <small>Ort. Adım Bekleme</small>
                <b>{efficiencyKpis.avgHopWaitMinutes !== null ? `${efficiencyKpis.avgHopWaitMinutes} dk` : "—"}</b>
                <span>Birimler arası aktarım</span>
              </div>
              <div className={`iz-eff-kpi ${efficiencyKpis.activeEscalations > 0 ? "warn" : ""}`}>
                <small>Aktif Eskalasyon</small>
                <b>{efficiencyKpis.activeEscalations}</b>
                <span>Tamamlanan: {efficiencyKpis.completedCount}</span>
              </div>
              <div className="iz-eff-kpi">
                <small>Darboğaz Birim</small>
                <b>{efficiencyKpis.bottleneckUnit ? efficiencyKpis.bottleneckUnit.unitCode : "—"}</b>
                <span>
                  {efficiencyKpis.bottleneckUnit
                    ? `${efficiencyKpis.bottleneckUnit.unitName} · ${efficiencyKpis.bottleneckUnit.avgWaitMinutes} dk`
                    : "Bekleyen darboğaz yok"}
                </span>
              </div>
            </div>

            <div className="iz-chains-matrix" role="list" aria-label="Operasyonel otomasyon zincirleri">
              {OPERATIONAL_AUTOMATION_CHAINS.map((flow) => (
                <article key={flow.id} className="iz-flow-card" role="listitem">
                  <div className="iz-flow-top">
                    <span className="iz-flow-code">{flow.code}</span>
                    <h3>{flow.title}</h3>
                    <span className="iz-flow-sla">{flow.totalSlaLabel}</span>
                  </div>

                  <div className="iz-flow-formula" aria-label="Süreç formülü">
                    <Link href={flow.triggerPath} className="iz-flow-node trigger">
                      <strong>Tetikleyici</strong>
                      <span>{flow.trigger}</span>
                    </Link>
                    {flow.steps.map((step, index) => (
                      <div key={`${flow.id}-${index}`} className="iz-flow-step-wrap">
                        <span className="iz-flow-arrow" aria-hidden="true">→</span>
                        <Link href={step.targetPath ?? flow.nextAutoLinkPath} className="iz-flow-node">
                          <strong>{step.unitCode} · {step.slaLabel}</strong>
                          <span>{step.label}</span>
                        </Link>
                      </div>
                    ))}
                  </div>

                  <div className="iz-flow-foot">
                    <span>Eskalasyon: <b>{flow.escalationTarget}</b></span>
                    <Link href={flow.nextAutoLinkPath} className="iz-flow-jump">
                      {flow.nextAutoLinkLabel} →
                    </Link>
                  </div>
                </article>
              ))}
            </div>
          </section>

        <div className="iz-grid">
          <section className="iz-card" aria-labelledby="intake-heading">
            <h2 id="intake-heading">Yeni Yönlendirmeli Kayıt</h2>
            <p className="iz-sub">Kişisel kimlik bilgisi girmeden operasyonel talep kaydı açın; bağlantı ve aktarım zinciri otomatik başlar.</p>

            <div className="iz-channels" role="group" aria-label="Bağlantı kanalı">
              {(snap?.channels ?? (["Telefon", "Web", "QR", "Periyodik"] as IntakeChannel[])).map((ch) => (
                <button
                  key={ch}
                  type="button"
                  aria-pressed={channel === ch}
                  onClick={() => setChannel(ch)}
                >
                  {ch}
                </button>
              ))}
            </div>

            <form className="iz-form" onSubmit={handleCreate}>
              <label className="iz-field">
                Operasyonel Talep Türü
                <select value={requestTypeCode} onChange={(e) => setRequestTypeCode(e.target.value)}>
                  <option value="">Otomatik operasyonel eşleme (veya genel)</option>
                  {snap?.requestTypes.map((rt) => (
                    <option key={rt.code} value={rt.code}>
                      {rt.group} · {rt.label} ({rt.defaultUnit})
                    </option>
                  ))}
                </select>
              </label>

              <label className="iz-field">
                Operasyonel Açıklama
                <textarea
                  rows={3}
                  required
                  minLength={3}
                  maxLength={240}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Örn: B Blok 3. kat asansör kapısı kapanmıyor"
                />
              </label>

              <label className="iz-field">
                Konum / Birim Noktası
                <input
                  value={location}
                  maxLength={120}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="Örn: B Blok 3. Kat Koridor"
                />
              </label>

              <label className="iz-field">
                Maskeli Arayan / Referans Kodu (TCKN / Ad yazmayın)
                <input
                  value={callerRef}
                  maxLength={60}
                  onChange={(e) => setCallerRef(e.target.value)}
                  placeholder="Örn: ARY-2041 (boş bırakılırsa otomatik üretilir)"
                />
              </label>

              {suggestion && (
                <div className="iz-route-box" aria-live="polite">
                  <h3>Önizlenen Birim Akış Rotası</h3>
                  <ol className="iz-route-steps">
                    {suggestion.routePreview.map((s) => (
                      <li key={s.step}>
                        <span className="iz-step-num">{s.step}</span>
                        <span>
                          <strong>{s.label}</strong> — {s.role}
                        </span>
                      </li>
                    ))}
                  </ol>
                  <small>
                    Hedef SLA: <b>{suggestion.slaMinutes} dk</b> · Klinik yorumlama: <b>Kapalı</b>
                  </small>
                </div>
              )}

              <button type="submit" className="iz-btn primary" disabled={busy || !title.trim()}>
                {busy ? "Kaydediliyor…" : "İzleme Zincirini Başlat"}
              </button>
            </form>
          </section>

          <section className="iz-workspace" aria-label="Süreç zinciri listesi ve detay">
            <div className="iz-card">
              <div className="iz-toolbar">
                <div>
                  <h2>Aktif &amp; Geçmiş Süreç Zincirleri</h2>
                  <p className="iz-sub">
                    {snap?.actor.canSeeAllUnits
                      ? "Tüm hastane birimleri kapsamı"
                      : `Yetkili birimleriniz: ${(snap?.actor.unitCodes ?? []).join(", ") || "—"}`}
                  </p>
                </div>
                <div className="iz-filters">
                  <select aria-label="Durum filtresi" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                    <option value="all">Tüm durumlar</option>
                    <option value="acik">Açık</option>
                    <option value="islemde">İşlemde</option>
                    <option value="tamamlandi">Tamamlandı</option>
                    <option value="reddedildi">Reddedildi</option>
                  </select>
                  <select aria-label="Kanal filtresi" value={channelFilter} onChange={(e) => setChannelFilter(e.target.value)}>
                    <option value="all">Tüm kanallar</option>
                    <option value="Telefon">Telefon</option>
                    <option value="Web">Web</option>
                    <option value="QR">QR</option>
                    <option value="Periyodik">Periyodik</option>
                  </select>
                  <button type="button" className="iz-btn secondary" onClick={() => void load()}>
                    Yenile
                  </button>
                </div>
              </div>

              <div className="iz-split">
                <div className="iz-list" role="listbox" aria-label="Süreç zincirleri">
                  {!snap?.chains.length && (
                    <p className="iz-sub">Bu filtrede süreç zinciri bulunmuyor. Soldaki formdan yeni kayıt açabilirsiniz.</p>
                  )}
                  {snap?.chains.map((chain) => (
                    <button
                      key={chain.reference}
                      type="button"
                      className={`iz-item status-${chain.status} ${chain.reference === selectedRef ? "selected" : ""}`}
                      onClick={() => setSelectedRef(chain.reference)}
                    >
                      <div className="iz-item-head">
                        <span>{chain.reference} · {chain.sourceChannel}</span>
                        <span className={`iz-badge ${chain.status}`}>{STATUS_LABELS[chain.status] ?? chain.status}</span>
                      </div>
                      <b>{chain.title}</b>
                      <div className="iz-item-head">
                        <span>Birim: {chain.currentUnitName} ({chain.currentUnitCode})</span>
                        <span>{chain.hops.length} adım</span>
                      </div>
                    </button>
                  ))}
                </div>

                <div>
                  {!selectedChain ? (
                    <div className="iz-card">
                      <p className="iz-sub">Adım adım teslimat ve onay geçmişini görmek için soldan bir süreç seçin.</p>
                    </div>
                  ) : (
                    <div className="iz-card">
                      <div className="iz-toolbar">
                        <div>
                          <h2>{selectedChain.reference} · {selectedChain.title}</h2>
                          <p className="iz-sub">
                            Kanal: <b>{selectedChain.sourceChannel}</b> · Arayan Kodu: <b>{selectedChain.callerRef}</b>
                            {selectedChain.location ? ` · Konum: ${selectedChain.location}` : ""}
                          </p>
                        </div>
                        <span className={`iz-badge ${selectedChain.slaBreached ? "sla-breach" : "sla-ok"}`}>
                          {selectedChain.slaBreached
                            ? `SLA Aşıldı (${Math.abs(selectedChain.slaRemainingMin ?? 0)} dk)`
                            : selectedChain.slaRemainingMin !== null
                              ? `SLA Kalan: ${selectedChain.slaRemainingMin} dk`
                              : "SLA İzleniyor"}
                        </span>
                      </div>

                      <dl className="iz-meta-grid">
                        <div><dt>Alan Kişi (İlk Kayıt)</dt><dd>{selectedChain.intakeActorLabel}</dd></div>
                        <div><dt>Şu Anki Birim</dt><dd>{selectedChain.currentUnitName} ({selectedChain.currentUnitCode})</dd></div>
                        <div><dt>Kabul Eden / Sorumlu</dt><dd>{selectedChain.currentOwnerLabel ?? "Kabul bekliyor"}</dd></div>
                      </dl>

                      <h3>Adım Adım Teslim &amp; Yönlendirme Zinciri</h3>
                      <ol className="iz-timeline">
                        {selectedChain.hops.map((hop) => (
                          <li key={hop.id} className={`iz-hop action-${hop.action}`}>
                            <div className="iz-hop-head">
                              <strong>#{hop.hopIndex + 1} · {HOP_LABELS[hop.action] ?? hop.action}</strong>
                              <small>{fmtTime(hop.createdAt)} · +{fmtDuration(hop.durationSec)}</small>
                            </div>
                            {hop.reason && <div>{hop.reason}</div>}
                            <div className="iz-hop-actors">
                              {hop.fromUnitCode && (
                                <span><b>Kaynak Birim:</b> {hop.fromUnitName} ({hop.fromUnitCode})</span>
                              )}
                              {hop.toUnitCode && (
                                <span><b>Hedef Birim:</b> {hop.toUnitName} ({hop.toUnitCode})</span>
                              )}
                              {hop.givenByLabel && (
                                <span><b>Veren / Yönlendiren:</b> {hop.givenByLabel}</span>
                              )}
                              {hop.receivedByLabel && (
                                <span><b>Alan / Kabul Eden:</b> {hop.receivedByLabel}</span>
                              )}
                            </div>
                          </li>
                        ))}
                      </ol>

                      {!isClosed && (
                        <div className="iz-actions-panel">
                          <div className="iz-action-row">
                            {!selectedChain.currentOwner && (
                              <button
                                type="button"
                                className="iz-btn primary"
                                disabled={busy}
                                onClick={() =>
                                  void runAction(
                                    { action: "accept", reference: selectedChain.reference },
                                    "Süreç adımı üzerinize kabul edildi.",
                                  )
                                }
                              >
                                Kabul Et
                              </button>
                            )}
                            <button
                              type="button"
                              className="iz-btn info"
                              disabled={busy}
                              onClick={() =>
                                void runAction(
                                  {
                                    action: "approve",
                                    reference: selectedChain.reference,
                                    reason: approveNote.trim() || undefined,
                                  },
                                  "Bağımsız onay kaydedildi.",
                                )
                              }
                            >
                              Onayla (SoD)
                            </button>
                            {canCloseSelected && (
                              <button
                                type="button"
                                className="iz-btn secondary"
                                disabled={busy}
                                onClick={() =>
                                  void runAction(
                                    { action: "complete", reference: selectedChain.reference },
                                    "Süreç tamamlandı ve kapatıldı.",
                                  )
                                }
                              >
                                Tamamla ve Kapat
                              </button>
                            )}
                          </div>

                          <div className="iz-action-box">
                            <label className="iz-field">
                              Onay Notu (isteğe bağlı)
                              <input
                                value={approveNote}
                                maxLength={250}
                                onChange={(e) => setApproveNote(e.target.value)}
                                placeholder="Onay açıklaması"
                              />
                            </label>
                          </div>

                          <div className="iz-action-box">
                            <strong>Sonraki Birime Aktar</strong>
                            <div className="iz-action-row">
                              <select
                                aria-label="Aktarılacak hedef birim"
                                value={transferUnit}
                                onChange={(e) => setTransferUnit(e.target.value)}
                              >
                                <option value="">Hedef birim seçin</option>
                                {snap?.units
                                  .filter((u) => u.code !== selectedChain.currentUnitCode)
                                  .map((u) => (
                                    <option key={u.code} value={u.code}>
                                      {u.name} ({u.code})
                                    </option>
                                  ))}
                              </select>
                              <input
                                value={transferReason}
                                maxLength={300}
                                onChange={(e) => setTransferReason(e.target.value)}
                                placeholder="Aktarım gerekçesi (en az 5 karakter)"
                              />
                              <button
                                type="button"
                                className="iz-btn secondary"
                                disabled={busy || !transferUnit || transferReason.trim().length < 5}
                                onClick={() =>
                                  void runAction(
                                    {
                                      action: "transfer",
                                      reference: selectedChain.reference,
                                      nextUnitCode: transferUnit,
                                      reason: transferReason.trim(),
                                    },
                                    `Süreç ${transferUnit} birimine aktarıldı.`,
                                  )
                                }
                              >
                                Sonraki Birime Aktar
                              </button>
                            </div>
                          </div>

                          <div className="iz-action-box">
                            <strong>Gerekçeyle Reddet</strong>
                            <div className="iz-action-row">
                              <input
                                value={rejectReason}
                                maxLength={300}
                                onChange={(e) => setRejectReason(e.target.value)}
                                placeholder="Ret gerekçesi (en az 5 karakter)"
                              />
                              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "0.82rem" }}>
                                <input
                                  type="checkbox"
                                  checked={returnPrev}
                                  onChange={(e) => setReturnPrev(e.target.checked)}
                                />
                                Önceki birime iade et
                              </label>
                              <button
                                type="button"
                                className="iz-btn danger"
                                disabled={busy || rejectReason.trim().length < 5}
                                onClick={() =>
                                  void runAction(
                                    {
                                      action: "reject",
                                      reference: selectedChain.reference,
                                      reason: rejectReason.trim(),
                                      returnToPrevious: returnPrev,
                                    },
                                    "Ret kararı kaydedildi.",
                                  )
                                }
                              >
                                Gerekçeyle Reddet
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </section>
        </div>
        </main>
      </div>
    </CorporateShell>
  );
}
