"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import type { ChainHopDTO, ProcessChainDTO } from "../../lib/chain-tracker";
import {
  OPERATIONAL_AUTOMATION_CHAINS,
  type FlowEfficiencyKpis,
} from "../../lib/flow-analytics";
import { chainPathOf } from "../../lib/chain-path";
import type { GuidedIntakeSuggestion, IntakeChannel } from "../../lib/guided-intake";
import CorporateShell from "../corporate-shell";
import { useQueryParam } from "../use-query";
import "./izleme.css";

type IntakeSnapshot = {
  actor: { email: string; label: string; role: string; unitCodes: string[]; canSeeAllUnits: boolean };
  emergencyNotice: string;
  channels: IntakeChannel[];
  requestTypes: { code: string; label: string; group: string; defaultUnit: string; minutes: number; hint: string }[];
  units: { code: string; name: string; kind: string }[];
  chains: ProcessChainDTO[];
  total: number;
  page: number;
  pageSize: number;
  kpis: FlowEfficiencyKpis & { counts: Record<"acik" | "islemde" | "onay_bekliyor" | "tamamlandi", number>; days: number };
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
  is_bitti: "İş Bitti, Onaya Gönderildi",
  onaylandi: "Ara Onay Verildi",
  geri_gonderildi: "Eksik Var, Geri Gönderildi",
  reddedildi: "Reddedildi / İade Edildi",
  aktarildi: "Sonraki Birime Aktarıldı",
  tamamlandi: "Onaylandı ve Kapandı",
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
  // Bildirimden gelen bağlantı (/izleme?kayit=…) ilgili kaydı açar; süzgeç temizlenene kadar yalnız o kayıt listelenir.
  const linkedRef = useQueryParam("kayit");
  const [showAll, setShowAll] = useState(false);
  const onlyRef = showAll ? "" : linkedRef;
  const [selectedRef, setSelectedRef] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [channelFilter, setChannelFilter] = useState<string>("all");
  const [page, setPage] = useState(1);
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
  const [transferUnit, setTransferUnit] = useState("");
  const [transferReason, setTransferReason] = useState("");
  const [approveNote, setApproveNote] = useState("");

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== "all") qs.set("status", statusFilter);
      if (channelFilter !== "all") qs.set("channel", channelFilter);
      if (page > 1) qs.set("page", String(page));
      if (onlyRef) qs.set("kayit", onlyRef);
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
  }, [statusFilter, channelFilter, page, onlyRef]);

  useEffect(() => {
    let active = true;
    const qs = new URLSearchParams();
    if (statusFilter !== "all") qs.set("status", statusFilter);
    if (channelFilter !== "all") qs.set("channel", channelFilter);
    if (page > 1) qs.set("page", String(page));
    if (onlyRef) qs.set("kayit", onlyRef);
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
  }, [statusFilter, channelFilter, page, onlyRef]);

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

  const kpis = snap?.kpis;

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
  const can = (action: ProcessChainDTO["allowedActions"][number]) => !!selectedChain?.allowedActions.includes(action);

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
          <span className="iz-emergency-actions"><a href="tel:112">112’yi ara</a><Link href="/kodlar?renk=mavi">Mavi kod ekibini çağır</Link></span>
        </div>

        <main className="iz-main">
          <h1 style={{ fontSize: "1.35rem", margin: "0 0 10px" }}>Süreç İzleme ve Otomasyon</h1>
          {feedback && (
            <div className={`iz-alert ${feedback.kind}`} role="status">
              {feedback.text}
            </div>
          )}

          <section className="iz-kpis" aria-label="Süreç özeti">
            <div className="iz-kpi"><b>{kpis?.counts.acik ?? "—"}</b><span>Kabul Bekleyen</span></div>
            <div className="iz-kpi"><b>{kpis ? kpis.counts.islemde + kpis.counts.onay_bekliyor : "—"}</b><span>İşlemde</span></div>
            <div className={`iz-kpi ${(kpis?.overdueOpen ?? 0) > 0 ? "warn" : ""}`}><b>{kpis?.overdueOpen ?? "—"}</b><span>Hedef Süre (SLA) Aşımı</span></div>
            <div className="iz-kpi"><b>{kpis?.counts.tamamlandi ?? "—"}</b><span>Tamamlanan</span></div>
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

            <div className="iz-eff-kpis" aria-label="Verimlilik göstergeleri">
              <div className="iz-eff-kpi">
                <small>Hedef süreye uyum</small>
                <b>{kpis?.slaCompliancePct != null ? `%${kpis.slaCompliancePct}` : "Veri yok"}</b>
                <span>{kpis?.measuredCount ?? 0} ölçülen iş · son {kpis?.days ?? 30} gün</span>
              </div>
              <div className="iz-eff-kpi">
                <small>Ort. kabul süresi</small>
                <b>{kpis?.avgAcceptMinutes != null ? `${kpis.avgAcceptMinutes} dk` : "Veri yok"}</b>
                <span>Yönlendirme → kabul</span>
              </div>
              <div className="iz-eff-kpi">
                <small>Ort. adım bekleme</small>
                <b>{kpis?.avgHopWaitMinutes != null ? `${kpis.avgHopWaitMinutes} dk` : "Veri yok"}</b>
                <span>Bir adımdan sonrakine</span>
              </div>
              <div className={`iz-eff-kpi ${(kpis?.overdueOpen ?? 0) > 0 ? "warn" : ""}`}>
                <small>Geciken açık iş</small>
                <b>{kpis?.overdueOpen ?? "—"}</b>
                <span>Geç kapanan: {kpis?.closedLate ?? 0}</span>
              </div>
              <div className="iz-eff-kpi">
                <small>En çok bekleten birim</small>
                <b>{kpis?.bottleneckUnit?.unitCode ?? "Veri yok"}</b>
                <span>{kpis?.bottleneckUnit ? `${kpis.bottleneckUnit.unitName} · ort. ${kpis.bottleneckUnit.avgWaitMinutes} dk` : "Ölçülecek bekleme yok"}</span>
              </div>
            </div>

            <details className="iz-matrix-more"><summary>Otomasyon zincirlerini göster</summary>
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
                        <Link href={step.targetPath} className="iz-flow-node">
                          <strong>{step.unitCode} · {step.targetLabel}</strong>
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
            </details>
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
                  <select aria-label="Durum filtresi" value={statusFilter} onChange={(e) => { setPage(1); setStatusFilter(e.target.value); }}>
                    <option value="all">Tüm durumlar</option>
                    <option value="acik">Açık</option>
                    <option value="islemde">İşlemde</option>
                    <option value="onay_bekliyor">Onay bekliyor</option>
                    <option value="tamamlandi">Tamamlandı</option>
                    <option value="reddedildi">Reddedildi</option>
                  </select>
                  <select aria-label="Kanal filtresi" value={channelFilter} onChange={(e) => { setPage(1); setChannelFilter(e.target.value); }}>
                    <option value="all">Tüm kanallar</option>
                    <option value="Telefon">Telefon</option>
                    <option value="Web">Web</option>
                    <option value="QR">QR</option>
                    <option value="Periyodik">Periyodik</option>
                    <option value="Uygulama">İşlerim talepleri</option>
                  </select>
                  <button type="button" className="iz-btn secondary" onClick={() => void load()}>
                    Yenile
                  </button>
                </div>
              </div>

                {onlyRef && <p className="iz-sub" role="status">Yalnız {onlyRef} gösteriliyor. <button type="button" className="iz-btn secondary" onClick={() => { window.history.replaceState(null, "", "/izleme"); setShowAll(true); }}>Tüm kayıtları göster</button></p>}
                {snap && snap.total > snap.pageSize && (
                  <div className="iz-action-row" role="group" aria-label="Sayfalar">
                    <button type="button" className="iz-btn secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Önceki</button>
                    <span className="iz-sub">{page} / {Math.ceil(snap.total / snap.pageSize)} · {snap.total} kayıt</span>
                    <button type="button" className="iz-btn secondary" disabled={page * snap.pageSize >= snap.total} onClick={() => setPage(page + 1)}>Sonraki</button>
                  </div>
                )}

              <div className="iz-split">
                <div className="iz-list" role="group" aria-label="Süreç zincirleri">
                  {!snap?.chains.length && (
                    <p className="iz-sub">Bu filtrede süreç zinciri bulunmuyor. Soldaki formdan yeni kayıt açabilirsiniz.</p>
                  )}
                  {snap?.chains.map((chain) => (
                    <button
                      key={chain.reference}
                      type="button"
                      aria-pressed={chain.reference === selectedRef}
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
                          {selectedChain.source === "talep" && <p className="iz-sub">{selectedChain.waitingFor}. Bu talep <Link href="/islerim">İşlerim</Link> ekranından yürütülür.{selectedChain.note ? ` Not: ${selectedChain.note}` : ""}</p>}
                          {selectedChain.stepKind && <p className="iz-sub">Bu adım <Link href={chainPathOf(selectedChain)}>{selectedChain.stepKind === "depo" ? "Depo" : "Hasta akışı"}</Link> ekranından yürütülür.</p>}
                          {selectedChain.source === "zincir" && selectedChain.waitingFor && <p className="iz-sub">{selectedChain.waitingFor}.</p>}
                          <div className="iz-action-row">
                            {can("accept") && <button type="button" className="iz-btn primary" disabled={busy} onClick={() => void runAction({ action: "accept", reference: selectedChain.reference }, "İş üzerinize kabul edildi.")}>Kabul Et</button>}
                            {can("complete") && <button type="button" className="iz-btn primary" disabled={busy} onClick={() => void runAction({ action: "complete", reference: selectedChain.reference, reason: approveNote.trim() || undefined }, "İş bitti; bağımsız onaya gönderildi.")}>İşi Bitirdim</button>}
                            {can("approve") && <button type="button" className="iz-btn info" disabled={busy} onClick={() => void runAction({ action: "approve", reference: selectedChain.reference, reason: approveNote.trim() || undefined }, selectedChain.status === "onay_bekliyor" ? "Onaylandı ve kapandı." : "Ara onay kaydedildi.")}>{selectedChain.status === "onay_bekliyor" ? "Onayla ve Kapat" : "Ara Onay Ver"}</button>}
                            {can("rework") && <button type="button" className="iz-btn secondary" disabled={busy || approveNote.trim().length < 5} onClick={() => void runAction({ action: "rework", reference: selectedChain.reference, reason: approveNote.trim() }, "Eksik gerekçesiyle işi yapana geri gönderildi.")}>Eksik Var, Geri Gönder</button>}
                          </div>
                          {(can("complete") || can("approve")) && <div className="iz-action-box">
                            <label className="iz-field">
                              {can("rework") ? "Not (geri göndermek için zorunlu, en az 5 karakter)" : "Not (isteğe bağlı)"}
                              <input value={approveNote} maxLength={250} onChange={(e) => setApproveNote(e.target.value)} />
                            </label>
                          </div>}

                          {can("transfer") && <div className="iz-action-box">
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
                          </div>}

                          {(can("return") || can("reject")) && <div className="iz-action-box">
                            <strong>İade veya Ret</strong>
                            <div className="iz-action-row">
                              <input
                                value={rejectReason}
                                maxLength={300}
                                onChange={(e) => setRejectReason(e.target.value)}
                                placeholder="Ret gerekçesi (en az 5 karakter)"
                              />
                              {can("return") && <button type="button" className="iz-btn danger" disabled={busy || rejectReason.trim().length < 5} onClick={() => void runAction({ action: "reject", reference: selectedChain.reference, reason: rejectReason.trim(), returnToPrevious: true }, "İş önceki birime iade edildi.")}>Önceki Birime İade Et</button>}
                              {can("reject") && <button type="button" className="iz-btn danger" disabled={busy || rejectReason.trim().length < 5} onClick={() => void runAction({ action: "reject", reference: selectedChain.reference, reason: rejectReason.trim(), returnToPrevious: false }, "Kayıt reddedilerek kapatıldı.")}>Reddet ve Kapat</button>}
                            </div>
                          </div>}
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
