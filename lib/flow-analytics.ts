// Klinik dışı operasyonel otomasyon bağlantı matrisi ve verimlilik KPI hesaplamaları.
// Yalnız süreç zamanlaması, birim aktarım süreleri ve hedef süre (SLA) uyumu ölçülür; klinik karar üretilmez.
import { COORD_RULES } from "./coord-rules";
import type { ChainHopDTO, ProcessChainDTO } from "./chain-tracker";

export type AutomationChainStep = { label: string; unitCode: string; targetLabel: string; targetPath: string; automatic: boolean };
export type OperationalAutomationChain = {
  id: string; code: string; title: string; trigger: string; triggerPath: string; steps: readonly AutomationChainStep[];
  nextAutoLinkLabel: string; nextAutoLinkPath: string; escalationTarget: string; totalSlaLabel: string; clinicalDecision: false;
};

const clean = COORD_RULES.cleaning;
/** Çalışan zincirlerin gerçek kuralları: süreler lib/coord-rules, lib/sks-operations ve birim kataloğundan gelir.
 *  "automatic" adım, önceki adım bitince sistem tarafından kendiliğinden açılır; diğerleri görevlinin işlemidir. */
export const OPERATIONAL_AUTOMATION_CHAINS: readonly OperationalAutomationChain[] = [
  {
    id: "yatak-donus", code: "OTO-01", title: "Yatak dönüşü", trigger: "Hasta yataktan ayrıldı", triggerPath: "/yatak",
    steps: [
      { label: "Temizlik işi kendiliğinden açılır", unitCode: "CTM", targetLabel: `kabul ${clean.acceptMin} dk · bitirme ${clean.doneMin} dk (varsayılan)`, targetPath: "/temizlik", automatic: true },
      { label: "Temizliği yapmayan yetkili kontrol eder", unitCode: "CTM", targetLabel: `kontrol ${clean.checkMin} dk (varsayılan)`, targetPath: "/temizlik", automatic: false },
      { label: "Yatak, HBYS ve engel denetiminden sonra hazır görünür", unitCode: "YTK", targetLabel: "kontrol sonrası", targetPath: "/yatak", automatic: true },
    ],
    nextAutoLinkLabel: "Yatak panosu", nextAutoLinkPath: "/yatak", escalationTarget: "Birim sorumlusu, sonra operasyon yöneticisi", totalSlaLabel: `varsayılan ${clean.acceptMin + clean.doneMin + clean.checkMin} dk; kurum ayarı`, clinicalDecision: false,
  },
  {
    id: "cihaz-ariza", code: "OTO-02", title: "Cihaz arızası", trigger: "Cihaz arızası bildirildi", triggerPath: "/varliklar",
    steps: [
      { label: "Biyomedikal iş akışı kendiliğinden açılır", unitCode: "BMD", targetLabel: "iş akışındaki süre", targetPath: "/varliklar", automatic: true },
      { label: "Onarım ya da yedek cihaz", unitCode: "BMD", targetLabel: "iş akışındaki süre", targetPath: "/varliklar", automatic: false },
      { label: "Bildiren kişi “giderildi” der", unitCode: "BMD", targetLabel: "bildirenin onayı", targetPath: "/islerim", automatic: false },
    ],
    nextAutoLinkLabel: "Varlık ve cihaz", nextAutoLinkPath: "/varliklar", escalationTarget: "Birim sorumlusu, sonra operasyon yöneticisi", totalSlaLabel: "kurum ayarı", clinicalDecision: false,
  },
  {
    id: "tibbi-atik", code: "OTO-03", title: "Tıbbi atık depo süresi", trigger: "Atık depoya alındı", triggerPath: "/sks-kalite",
    steps: [
      { label: "Sürenin %80’inde ve dolduğunda bildirim gider", unitCode: "CEV", targetLabel: "48 sa · soğuk ve uygun depoda 168 sa", targetPath: "/sks-kalite", automatic: true },
      { label: "Taşıyıcıya belgeyle teslim", unitCode: "CEV", targetLabel: "süre dolmadan", targetPath: "/sks-kalite", automatic: false },
    ],
    nextAutoLinkLabel: "SKS ve kalite", nextAutoLinkPath: "/sks-kalite", escalationTarget: "Atık ve Çevre Yönetimi, sonra operasyon yöneticisi", totalSlaLabel: "48 sa / 168 sa", clinicalDecision: false,
  },
  {
    id: "renkli-kod", code: "OTO-04", title: "Renkli kod", trigger: "Kod çağrıldı", triggerPath: "/kodlar",
    steps: [
      { label: "Ekibe ve yönetime anında bildirim; onay ve varış süresi ölçülür", unitCode: "GVN", targetLabel: "süre hedefi kurum prosedüründe", targetPath: "/kodlar", automatic: true },
      { label: "Kapanınca Kalite biriminde değerlendirme kaydı açılır", unitCode: "KLT", targetLabel: "kapanışta", targetPath: "/sks-kalite", automatic: true },
    ],
    nextAutoLinkLabel: "Renkli kodlar", nextAutoLinkPath: "/kodlar", escalationTarget: "Operasyon yöneticisi", totalSlaLabel: "kurum prosedürü", clinicalDecision: false,
  },
];

export type BottleneckUnitInfo = {
  unitCode: string;
  unitName: string;
  avgWaitMinutes: number;
  openCount: number;
};

export type FlowEfficiencyKpis = {
  totalChains: number;
  avgAcceptMinutes: number | null;
  avgHopWaitMinutes: number | null;
  /** Süresi belli olan işlerde (kapanan + hedefi aşan açık iş) hedefe uyum. Ölçülecek iş yoksa null: "veri yok". */
  slaCompliancePct: number | null;
  measuredCount: number;
  overdueOpen: number;
  closedLate: number;
  completedCount: number;
  bottleneckUnit: BottleneckUnitInfo | null;
};

type HopInput = Pick<ChainHopDTO, "action" | "fromUnitCode" | "fromUnitName" | "toUnitCode" | "toUnitName" | "durationSec" | "createdAt">;
type ChainInput = Pick<ProcessChainDTO, "status" | "slaBreached" | "currentUnitCode" | "currentUnitName" | "createdAt" | "updatedAt"> & { slaDueAt?: number | null; hops: HopInput[] };

const round1 = (value: number) => Math.round(value * 10) / 10;
const averageMinutes = (seconds: number[]) => (seconds.length ? round1(seconds.reduce((sum, s) => sum + s, 0) / seconds.length / 60) : null);

export function computeFlowEfficiencyKpis(chains: readonly ChainInput[], nowMs = Date.now()): FlowEfficiencyKpis {
  const accept: number[] = [], waits: number[] = [];
  let closed = 0, closedLate = 0, overdueOpen = 0, completedCount = 0;
  const units = new Map<string, { name: string; seconds: number; samples: number; open: number }>();
  const unit = (code: string, name: string | null) => { const u = units.get(code) ?? { name: name || code, seconds: 0, samples: 0, open: 0 }; units.set(code, u); return u; };
  for (const chain of chains) {
    const isClosed = chain.status === "tamamlandi" || chain.status === "reddedildi";
    if (chain.status === "tamamlandi") completedCount++;
    // Hedef süresi tanımlı olmayan iş (null) uyum hesabına girmez; "uygun" sayılmaz.
    if (isClosed) { if (chain.slaDueAt !== null) closed++; if (chain.slaBreached) closedLate++; }
    else { unit(chain.currentUnitCode, chain.currentUnitName).open++; if (chain.slaBreached) overdueOpen++; }
    for (const hop of chain.hops) {
      if (hop.action === "alindi" || !(hop.durationSec >= 0)) continue;
      if (hop.action === "kabul_edildi") accept.push(hop.durationSec);
      waits.push(hop.durationSec);
      // Süre, işi o adıma kadar elinde tutan birimindir; işi yeni alan birimin değil.
      const holder = hop.fromUnitCode ?? hop.toUnitCode;
      if (holder) { const u = unit(holder, hop.fromUnitCode ? hop.fromUnitName : hop.toUnitName); u.seconds += hop.durationSec; u.samples++; }
    }
    // Açık işte son adımdan bu yana süren bekleme de şu anki birime sayılır.
    const last = chain.hops[chain.hops.length - 1];
    if (!isClosed && last) { const u = unit(chain.currentUnitCode, chain.currentUnitName); u.seconds += Math.max(0, Math.round((nowMs - last.createdAt) / 1000)); u.samples++; }
  }
  let bottleneckUnit: BottleneckUnitInfo | null = null;
  for (const [unitCode, u] of units) {
    if (!u.samples || !u.seconds) continue;
    const avgWaitMinutes = round1(u.seconds / u.samples / 60);
    if (!bottleneckUnit || avgWaitMinutes > bottleneckUnit.avgWaitMinutes || (avgWaitMinutes === bottleneckUnit.avgWaitMinutes && u.open > bottleneckUnit.openCount)) {
      bottleneckUnit = { unitCode, unitName: u.name, avgWaitMinutes, openCount: u.open };
    }
  }
  const measuredCount = closed + overdueOpen;
  return {
    totalChains: chains.length, avgAcceptMinutes: averageMinutes(accept), avgHopWaitMinutes: averageMinutes(waits),
    slaCompliancePct: measuredCount ? Math.round(((closed - closedLate) / measuredCount) * 100) : null,
    measuredCount, overdueOpen, closedLate, completedCount, bottleneckUnit,
  };
}
