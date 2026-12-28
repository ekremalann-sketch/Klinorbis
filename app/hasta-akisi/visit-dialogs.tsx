"use client";
// Ziyaret adımlarının onay pencereleri: geri çevirme, teslim, yatış, çıkış, yönlendirme ve iptal.
// Hem "Yatış ve çıkış adımları" ekranı hem hasta dosyası aynı pencereleri kullanır; kural sunucudadır (lib/patient-visits.ts).
import { useState } from "react";
import type { StepView, visitBoard } from "../../lib/patient-visits";
import { DISCHARGE_STEPS, STEP_LABELS, TEST_KINDS } from "../../lib/visit-steps";
import { FormDialog, Opt, Req } from "../work-ui";

export type Board = Awaited<ReturnType<typeof visitBoard>>;
export type VisitDialog = { kind: "reject" | "finish" | "noBed"; step: StepView } | { kind: "test" | "admit" | "discharge" | "undo" | "cancelAdmission" | "reroute" | "cancel"; step?: undefined };
const localInput = (t: number) => { const d = new Date(t - new Date(t).getTimezoneOffset() * 60_000); return d.toISOString().slice(0, 16); };

/** dialog değişince alanlar sıfırdan başlar (çağıran key ile yeniler). */
export function VisitDialogs({ dialog, onClose, selected, data, send }: { dialog: VisitDialog; onClose: () => void; selected: string; data: Board | null; send: (body: Record<string, unknown>, done: string) => Promise<void> }) {
  const [fields, setFields] = useState<Record<string, string | boolean>>(() => dialog.kind === "discharge" ? Object.fromEntries(DISCHARGE_STEPS.map((k) => [k, true])) : dialog.kind === "test" ? { transport: true } : {});
  const field = (k: string) => String(fields[k] ?? ""), flag = (k: string) => fields[k] === true, put = (k: string, v: string | boolean) => setFields((f) => ({ ...f, [k]: v }));
  const detail = data?.detail?.reference === selected ? data.detail : null;
  return <>
    <FormDialog open={dialog.kind === "reject"} title={`Geri çevir: ${dialog.step?.label ?? ""}`} description="Adımı isteyen kişi ve hastanın bulunduğu birim gerekçeyi görür." submitLabel="Geri çevir" danger submitDisabled={field("reason").trim().length < 5} onClose={() => onClose()}
      onSubmit={async () => { await send({ action: "reject", reference: dialog.step!.reference, reason: field("reason") }, "Adım gerekçesiyle geri çevrildi."); onClose(); }}>
      <label className="wk-field"><span>Gerekçe <Req /></span><textarea rows={3} maxLength={300} value={field("reason")} onChange={(e) => put("reason", e.target.value)} /></label><small className="wk-hint">En az 5 karakter. Hasta bilgisi yazmayın.</small>
    </FormDialog>

    <FormDialog open={dialog.kind === "noBed"} title="Biriminizde hazır yatak yok" description="Hastayı şimdi kabul ederseniz taşıma işi açılır ve hasta yatak hazır olmadan birime gelebilir." submitLabel="Yine de kabul et" danger submitDisabled={!flag("noBedConfirmed") || field("reason").trim().length < 5} onClose={() => onClose()}
      onSubmit={async () => { await send({ action: "accept", reference: dialog.step!.reference, noBedConfirmed: true, reason: field("reason") }, "Yatış, hazır yatak olmadan gerekçesiyle kabul edildi."); onClose(); }}>
      <label className="fl-check"><input type="checkbox" checked={flag("noBedConfirmed")} onChange={(e) => put("noBedConfirmed", e.target.checked)} /> Hazır yatak olmadığını gördüm</label>
      <label className="wk-field"><span>Gerekçe <Req /></span><textarea rows={3} maxLength={300} value={field("reason")} onChange={(e) => put("reason", e.target.value)} /></label><small className="wk-hint">En az 5 karakter. Hasta bilgisi yazmayın.</small>
    </FormDialog>

    <FormDialog open={dialog.kind === "finish"} title={dialog.step ? dialog.step.kind === "yatis" ? "Hastayı yatağa yerleştir" : dialog.step.kind === "provizyon" ? "Provizyon sonucu" : "Teslim onayı" : ""} description={dialog.step ? `${dialog.step.patientCode} · ${dialog.step.location ?? ""}` : ""} submitLabel="Kaydet" onClose={() => onClose()}
      submitDisabled={!dialog.step || (dialog.step.kind === "yatis" ? !field("bedId") : dialog.step.kind === "provizyon" ? !field("result") : !flag("identifiersVerified") || !flag("receiverConfirmed") || !field("receiver").trim())}
      onSubmit={async () => { const s = dialog.step!; await send({ action: "finish", reference: s.reference, ...(s.kind === "yatis" ? { bedId: field("bedId") } : s.kind === "provizyon" ? { result: field("result") } : { identifiersVerified: true, receiverConfirmed: true, receiver: field("receiver") }) }, `${s.label} tamamlandı.`); onClose(); }}>
      {dialog.step?.kind === "yatis" ? <label className="wk-field"><span>Hazır yatak <Req /></span><select value={field("bedId")} onChange={(e) => put("bedId", e.target.value)}><option value="">{detail?.readyBeds.length ? "Yatak seçin" : "Biriminizde hazır yatak yok"}</option>{detail?.readyBeds.map((b) => <option key={b.id} value={b.id}>{b.id} · {b.floor} · Oda {b.room}</option>)}</select></label>
        : dialog.step?.kind === "provizyon" ? <fieldset className="wk-choice"><legend>Sonuç <Req /></legend><label><input type="radio" name="prv" checked={field("result") === "alindi"} onChange={() => put("result", "alindi")} /> Provizyon alındı</label><label><input type="radio" name="prv" checked={field("result") === "reddedildi"} onChange={() => put("result", "reddedildi")} /> Provizyon reddedildi</label></fieldset>
        : <><label className="fl-check"><input type="checkbox" checked={flag("identifiersVerified")} onChange={(e) => put("identifiersVerified", e.target.checked)} /> {dialog.step?.testKind === "numune" ? "Numune etiketini iki bilgiyle doğruladım" : "Hastayı iki kimlik bilgisiyle doğruladım"}</label>
          <label className="fl-check"><input type="checkbox" checked={flag("receiverConfirmed")} onChange={(e) => put("receiverConfirmed", e.target.checked)} /> Teslim alan kişi teslimi onayladı</label>
          <label className="wk-field"><span>Teslim alan personel kodu <Req /></span><input value={field("receiver")} maxLength={38} onChange={(e) => put("receiver", e.target.value.toUpperCase())} placeholder="PRS-SIM-004" /></label></>}
    </FormDialog>

    <FormDialog open={dialog.kind === "test"} title="Tetkike götürme iste" description="Yalnız hastanın veya numunenin götürülmesi, birimdeki sırası ve geri getirilmesi izlenir. Tetkik istemi hasta dosyasındaki İstemler bölümünden yapılır." submitLabel="Takibi başlat" submitDisabled={!field("kind") || !field("unit") || !field("priority")} onClose={() => onClose()}
      onSubmit={async () => { await send({ action: "test", reference: selected, kind: field("kind"), unit: field("unit"), priority: field("priority"), transport: flag("transport") }, flag("transport") ? "Taşıma ekibine iletildi." : "Tetkik birimine iletildi."); onClose(); }}>
      <label className="wk-field"><span>Tür <Req /></span><select value={field("kind")} onChange={(e) => put("kind", e.target.value)}><option value="">Seçin</option>{Object.entries(TEST_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <label className="wk-field"><span>Birim <Req /></span><select value={field("unit")} onChange={(e) => put("unit", e.target.value)}><option value="">Seçin</option>{data?.testUnits.map((u) => <option key={u.code} value={u.code}>{u.name}</option>)}</select></label>
      <fieldset className="wk-choice"><legend>Öncelik (hekim kararı) <Req /></legend><label><input type="radio" name="prio" checked={field("priority") === "Normal"} onChange={() => put("priority", "Normal")} /> Normal</label><label><input type="radio" name="prio" checked={field("priority") === "Acil"} onChange={() => put("priority", "Acil")} /> Acil</label></fieldset>
      <label className="fl-check"><input type="checkbox" checked={flag("transport")} onChange={(e) => put("transport", e.target.checked)} /> Taşıma ekibi götürsün</label>
    </FormDialog>

    <FormDialog open={dialog.kind === "admit"} title="Yatış kararını kaydet" description="Yalnız kararın saati ve hedef birim kaydedilir. Servis kabul edince taşıma işi açılır." submitLabel="Kararı kaydet" submitDisabled={!field("unit")} onClose={() => onClose()}
      onSubmit={async () => { await send({ action: "admit", reference: selected, unit: field("unit"), ...(field("at") ? { decidedAt: new Date(field("at")).getTime() } : {}) }, "Yatış isteği servise iletildi; yatış sayacı başladı."); onClose(); }}>
      <label className="wk-field"><span>Yatacağı birim <Req /></span><select value={field("unit")} onChange={(e) => put("unit", e.target.value)}><option value="">Seçin</option>{data?.branches.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}</select></label>
      <DecisionTime value={field("at")} max={data?.serverNow} set={(v) => put("at", v)} />
    </FormDialog>

    <FormDialog open={dialog.kind === "discharge"} title={detail?.bedId ? "Taburcu kararını kaydet" : "Çıkış kararını kaydet"} description="Gereken adımlar ilgili birimlere aynı anda gider. Hepsi bitince fiziksel çıkış adımı açılır." submitLabel="Kararı kaydet" onClose={() => onClose()}
      onSubmit={async () => { await send({ action: "discharge", reference: selected, steps: DISCHARGE_STEPS.filter((k) => flag(k)), ...(field("at") ? { decidedAt: new Date(field("at")).getTime() } : {}) }, "Karar kaydedildi; adımlar birimlere iletildi."); onClose(); }}>
      <fieldset className="wk-choice"><legend>Gereken adımlar</legend>{DISCHARGE_STEPS.map((k) => <label key={k}><input type="checkbox" checked={flag(k)} onChange={(e) => put(k, e.target.checked)} /> {STEP_LABELS[k]}</label>)}</fieldset>
      <DecisionTime value={field("at")} max={data?.serverNow} set={(v) => put("at", v)} />
    </FormDialog>

    <FormDialog open={dialog.kind === "reroute"} title="Yeniden yönlendir" description="Hastanın yeni seçtiği branşı girin; yeni sıra numarası verilir." submitLabel="Yönlendir" submitDisabled={!field("branch")} onClose={() => onClose()}
      onSubmit={async () => { await send({ action: "reroute", reference: selected, branch: field("branch") }, "Ziyaret yeni branşa yönlendirildi."); onClose(); }}>
      <label className="wk-field"><span>Branş <Req /></span><select value={field("branch")} onChange={(e) => put("branch", e.target.value)}><option value="">Seçin</option>{data?.branches.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}</select></label>
    </FormDialog>

    <FormDialog open={dialog.kind === "undo" || dialog.kind === "cancelAdmission" || dialog.kind === "cancel"} danger title={dialog.kind === "undo" ? "Taburcu kararını geri al" : dialog.kind === "cancelAdmission" ? "Yatış kararını geri al" : "Ziyareti iptal et"} description="Açık adımlar kapanır; ilgili birimler gerekçeyle bilgilendirilir." submitLabel={dialog.kind === "cancel" ? "Ziyareti iptal et" : "Kararı geri al"} submitDisabled={field("reason").trim().length < 5} onClose={() => onClose()}
      onSubmit={async () => { await send({ action: dialog.kind === "undo" ? "discharge.undo" : dialog.kind === "cancelAdmission" ? "admit.cancel" : "cancel", reference: selected, reason: field("reason"), ...(dialog.kind === "cancel" && flag("noShow") ? { noShow: true } : {}) }, "Kaydedildi."); onClose(); }}>
      {dialog.kind === "cancel" && <label className="fl-check"><input type="checkbox" checked={flag("noShow")} onChange={(e) => put("noShow", e.target.checked)} /> Hasta çağrıldı, gelmedi</label>}
      <label className="wk-field"><span>Gerekçe <Req /></span><textarea rows={3} maxLength={300} value={field("reason")} onChange={(e) => put("reason", e.target.value)} /></label><small className="wk-hint">En az 5 karakter. Tanı veya hasta bilgisi yazmayın.</small>
    </FormDialog>
  </>;
}

function DecisionTime({ value, max, set }: { value: string; max?: number; set: (v: string) => void }) {
  return <label className="wk-field"><span>Karar saati <Opt /></span><input type="datetime-local" value={value} max={max ? localInput(max) : undefined} onChange={(e) => set(e.target.value)} /><small className="wk-hint">Boş bırakılırsa şu an kaydedilir.</small></label>;
}
