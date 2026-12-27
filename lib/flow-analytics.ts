// Klinik dışı operasyonel otomasyon bağlantı matrisi ve verimlilik KPI hesaplamaları.
// Yalnız süreç zamanlaması, birim aktarım süreleri ve hedef süre (SLA) uyumu ölçülür; klinik karar üretilmez.
import type { ChainHopDTO, ProcessChainDTO } from "./chain-tracker";

export type AutomationChainStep = {
  label: string;
  unitCode: string;
  slaLabel: string;
  slaMinutes: number;
  targetPath?: string;
};

export type OperationalAutomationChain = {
  id: string;
  code: string;
  title: string;
  trigger: string;
  triggerPath: string;
  steps: readonly AutomationChainStep[];
  nextAutoLinkLabel: string;
  nextAutoLinkPath: string;
  escalationTarget: string;
  totalSlaLabel: string;
  clinicalDecision: false;
};

export const OPERATIONAL_AUTOMATION_CHAINS: readonly OperationalAutomationChain[] = [
  {
    id: "yatak-donus",
    code: "OTO-01",
    title: "Yatak Dönüş & Bağımsız Kontrol Zinciri",
    trigger: "Taburcu / Oda Boşalma",
    triggerPath: "/yatak",
    steps: [
      { label: "Temizlik", unitCode: "CTM", slaLabel: "20 dk", slaMinutes: 20, targetPath: "/yatak" },
      { label: "Bağımsız Kontrol", unitCode: "YTK", slaLabel: "10 dk", slaMinutes: 10, targetPath: "/yatak" },
      { label: "Yatak Hazır", unitCode: "YTK", slaLabel: "Anlık", slaMinutes: 0, targetPath: "/yatak" },
    ],
    nextAutoLinkLabel: "Yatak & Temizlik Panosu",
    nextAutoLinkPath: "/yatak",
    escalationTarget: "Nöbetçi Süpervizör",
    totalSlaLabel: "30 dk toplam dönüş",
    clinicalDecision: false,
  },
  {
    id: "cihaz-ariza",
    code: "OTO-02",
    title: "Cihaz Arıza, Onarım & Kalibrasyon Zinciri",
    trigger: "Cihaz Arıza (/varliklar)",
    triggerPath: "/varliklar",
    steps: [
      { label: "Biyomedikal Kabul", unitCode: "BMD", slaLabel: "15 dk", slaMinutes: 15, targetPath: "/varliklar" },
      { label: "Onarım / Yedek", unitCode: "BMD", slaLabel: "240 dk", slaMinutes: 240, targetPath: "/varliklar" },
      { label: "Kalibrasyon (/sks-kalite)", unitCode: "KLT", slaLabel: "SKS Kayıt", slaMinutes: 60, targetPath: "/sks-kalite" },
    ],
    nextAutoLinkLabel: "Varlık & Cihaz Yönetimi",
    nextAutoLinkPath: "/varliklar",
    escalationTarget: "Teknik Müdür",
    totalSlaLabel: "15 dk kabul · 240 dk çözüm",
    clinicalDecision: false,
  },
  {
    id: "tibbi-atik",
    code: "OTO-03",
    title: "Tıbbi Atık Depo Süresi & Teslim Zinciri",
    trigger: "Tıbbi Atık Kaydı (/sks-kalite)",
    triggerPath: "/sks-kalite",
    steps: [
      { label: "Depo Süresi (%80 eşik: 48s / 168s)", unitCode: "CTM", slaLabel: "48s / 168s", slaMinutes: 2880, targetPath: "/sks-kalite" },
      { label: "Taşıyıcı Teslim (UATF)", unitCode: "KLT", slaLabel: "Süre öncesi", slaMinutes: 60, targetPath: "/sks-kalite" },
    ],
    nextAutoLinkLabel: "SKS & Kalite Merkezi",
    nextAutoLinkPath: "/sks-kalite",
    escalationTarget: "Kalite & İdari İşler",
    totalSlaLabel: "48s (>4°C) · 168s (≤4°C)",
    clinicalDecision: false,
  },
  {
    id: "renkli-kod",
    code: "OTO-04",
    title: "Renkli Kod Varış & Kök Neden Zinciri",
    trigger: "Renkli Kod (/kodlar)",
    triggerPath: "/kodlar",
    steps: [
      { label: "Ekip Varışı", unitCode: "GUV", slaLabel: "2-3 dk", slaMinutes: 3, targetPath: "/kodlar" },
      { label: "Kapanış & SKS Kök Neden", unitCode: "KLT", slaLabel: "Kayıtlı", slaMinutes: 30, targetPath: "/sks-kalite" },
    ],
    nextAutoLinkLabel: "Renkli Kodlar Ekranı",
    nextAutoLinkPath: "/kodlar",
    escalationTarget: "Hastane Yönetimi",
    totalSlaLabel: "2-3 dk varış hedefi",
    clinicalDecision: false,
  },
] as const;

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
  slaCompliancePct: number;
  activeEscalations: number;
  completedCount: number;
  bottleneckUnit: BottleneckUnitInfo | null;
};

type ChainInput = Pick<
  ProcessChainDTO,
  "status" | "slaBreached" | "currentUnitCode" | "currentUnitName" | "createdAt" | "updatedAt" | "hops"
>;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function acceptDurationSeconds(chain: ChainInput): number | null {
  const hops: ChainHopDTO[] = chain.hops ?? [];
  const acceptHop = hops.find((h) => h.action === "kabul_edildi");
  if (!acceptHop) return null;
  if (typeof acceptHop.durationSec === "number" && acceptHop.durationSec >= 0) {
    return acceptHop.durationSec;
  }
  const routeHop = hops.find((h) => h.action === "yonlendirildi") ?? hops[0];
  if (!routeHop) return null;
  return Math.max(0, Math.round((acceptHop.createdAt - routeHop.createdAt) / 1000));
}

export function computeFlowEfficiencyKpis(chains: readonly ChainInput[]): FlowEfficiencyKpis {
  const totalChains = chains.length;
  if (totalChains === 0) {
    return {
      totalChains: 0,
      avgAcceptMinutes: null,
      avgHopWaitMinutes: null,
      slaCompliancePct: 100,
      activeEscalations: 0,
      completedCount: 0,
      bottleneckUnit: null,
    };
  }

  const acceptDurationsSec: number[] = [];
  const hopWaitDurationsSec: number[] = [];
  let compliantCount = 0;
  let activeEscalations = 0;
  let completedCount = 0;

  const unitStats = new Map<
    string,
    { unitCode: string; unitName: string; waitSecTotal: number; waitSamples: number; openCount: number }
  >();

  for (const chain of chains) {
    if (!chain.slaBreached) {
      compliantCount += 1;
    }
    const isClosed = chain.status === "tamamlandi" || chain.status === "reddedildi";
    if (chain.status === "tamamlandi") {
      completedCount += 1;
    }
    if (!isClosed && chain.slaBreached) {
      activeEscalations += 1;
    }

    const accSec = acceptDurationSeconds(chain);
    if (accSec !== null) {
      acceptDurationsSec.push(accSec);
    }

    const unitEntry = unitStats.get(chain.currentUnitCode) ?? {
      unitCode: chain.currentUnitCode,
      unitName: chain.currentUnitName || chain.currentUnitCode,
      waitSecTotal: 0,
      waitSamples: 0,
      openCount: 0,
    };
    if (!isClosed) {
      unitEntry.openCount += 1;
    }
    unitStats.set(chain.currentUnitCode, unitEntry);

    for (const hop of chain.hops ?? []) {
      if (hop.action === "alindi") continue;
      if (typeof hop.durationSec === "number" && hop.durationSec >= 0) {
        hopWaitDurationsSec.push(hop.durationSec);
        const hopUnitCode = hop.toUnitCode ?? hop.fromUnitCode ?? chain.currentUnitCode;
        const hopUnitName = hop.toUnitName ?? hop.fromUnitName ?? chain.currentUnitName ?? hopUnitCode;
        const entry = unitStats.get(hopUnitCode) ?? {
          unitCode: hopUnitCode,
          unitName: hopUnitName,
          waitSecTotal: 0,
          waitSamples: 0,
          openCount: 0,
        };
        entry.waitSecTotal += hop.durationSec;
        entry.waitSamples += 1;
        unitStats.set(hopUnitCode, entry);
      }
    }
  }

  const avgAcceptMinutes =
    acceptDurationsSec.length > 0
      ? round1(acceptDurationsSec.reduce((sum, s) => sum + s, 0) / acceptDurationsSec.length / 60)
      : null;

  const avgHopWaitMinutes =
    hopWaitDurationsSec.length > 0
      ? round1(hopWaitDurationsSec.reduce((sum, s) => sum + s, 0) / hopWaitDurationsSec.length / 60)
      : null;

  const slaCompliancePct = Math.round((compliantCount / totalChains) * 100);

  let bottleneckUnit: BottleneckUnitInfo | null = null;
  for (const stat of unitStats.values()) {
    if (stat.waitSamples === 0 && stat.openCount === 0) continue;
    const avgWaitMin = stat.waitSamples > 0 ? round1(stat.waitSecTotal / stat.waitSamples / 60) : 0;
    if (
      !bottleneckUnit ||
      avgWaitMin > bottleneckUnit.avgWaitMinutes ||
      (avgWaitMin === bottleneckUnit.avgWaitMinutes && stat.openCount > bottleneckUnit.openCount)
    ) {
      bottleneckUnit = {
        unitCode: stat.unitCode,
        unitName: stat.unitName,
        avgWaitMinutes: avgWaitMin,
        openCount: stat.openCount,
      };
    }
  }

  return {
    totalChains,
    avgAcceptMinutes,
    avgHopWaitMinutes,
    slaCompliancePct,
    activeEscalations,
    completedCount,
    bottleneckUnit,
  };
}
