// Sıfır maliyetli, yerel, deterministik Türkçe operasyonel talep yönlendirici.
// KESİN SINIR: Klinik karar, tanı, tıbbi sınıflandırma veya serbest metinden aciliyet puanı ASLA üretilmez.
// Yalnızca operasyonel/idari birim yönlendirmesi ve sabit 112 bilgilendirmesi sunar.
import { HOSPITAL_UNITS } from "./hospital-units";
import { EMERGENCY_NOTICE_TEXT, redactForDisplay, redactPII } from "./privacy";
import { UNIT_SERVICES, requestType } from "./unit-directory";

export const INTAKE_CHANNELS = ["Telefon", "Web", "QR", "Periyodik"] as const;
export type IntakeChannel = (typeof INTAKE_CHANNELS)[number];

export function isIntakeChannel(value: unknown): value is IntakeChannel {
  return typeof value === "string" && (INTAKE_CHANNELS as readonly string[]).includes(value);
}

export const CHANNEL_ENTRY_POINTS: Record<IntakeChannel, { unitCode: string; label: string }> = {
  Telefon: { unitCode: "CAG", label: "Çağrı Masası" },
  Web: { unitCode: "HIL", label: "Web Başvuru Noktası" },
  QR: { unitCode: "HIL", label: "QR Nokta Bildirimi" },
  Periyodik: { unitCode: "KLT", label: "Periyodik Takvim" },
};

const UNIT_NAME_BY_CODE = new Map(HOSPITAL_UNITS.map((u) => [u.code, u.name]));

export function unitLabelOf(code: string): string {
  return UNIT_NAME_BY_CODE.get(code) ?? code;
}

const foldTr = (value: string) =>
  value
    .toLocaleLowerCase("tr-TR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ı/g, "i");

// Yalnızca klinik dışı operasyonel/lojistik/teknik iş kategorileri için sabit eşleme tablosu.
// Belirti/semptom ifadeleri burada yer almaz ve asla aciliyet/öncelik üretmez.
const OPERATIONAL_HINTS: { code: string; terms: string[] }[] = [
  { code: "ariza-asansor", terms: ["asansor"] },
  { code: "ariza-cihaz", terms: ["tibbi cihaz", "monitor", "ventilator", "infuzyon", "pompa", "kalibrasyon", "biyomedikal"] },
  { code: "ariza-elektrik", terms: ["elektrik", "priz", "lamba", "sigorta", "aydinlatma", "jenerator", "ups"] },
  { code: "ariza-su", terms: ["tesisat", "su akinti", "musluk", "lavabo", "tikaniklik", "sicak su"] },
  { code: "ariza-iklim", terms: ["klima", "kalorifer", "havalandirma", "isitma", "sogutma"] },
  { code: "ariza-oda", terms: ["kapi", "dolap", "mobilya", "yatak mekanizma", "pencere"] },
  { code: "bt-barkod", terms: ["barkod", "etiket yazici"] },
  { code: "bt-hbys-erisim", terms: ["hbys", "kullanici yetki", "sifre sifirla", "oturum acilmiyor"] },
  { code: "bt-ag", terms: ["internet", "ag baglanti", "wifi", "ag kesinti"] },
  { code: "bt-bilgisayar", terms: ["bilgisayar", "yazici", "toner", "ekran", "klavye"] },
  { code: "atik-toplama", terms: ["tibbi atik", "atik kutu", "atik poset", "atik toplama"] },
  { code: "temizlik-alan", terms: ["dokulme", "koridor temizlik", "bekleme alani temizlik"] },
  { code: "temizlik-oda", terms: ["oda temizlik", "yatak temizlik", "taburcu temizlik", "izolasyon temizlik", "temizlik"] },
  { code: "numune-tasima", terms: ["numune tasima", "numune gotur", "laboratuvar numune"] },
  { code: "hasta-tasima", terms: ["hasta tasima", "sedye", "tekerlekli sandalye", "transport"] },
  { code: "steril-set", terms: ["steril set", "sterilizasyon", "kirli set"] },
  { code: "tekstil", terms: ["carsaf", "nevresim", "onluk", "tekstil", "camasir"] },
  { code: "yemek", terms: ["yemek", "diyet tepsi", "refakatci yemek", "mutfak"] },
  { code: "ilac-teslim", terms: ["eczane teslim", "sarf malzeme", "ilac teslim"] },
  { code: "kan-alma", terms: ["kan alma koordinasyon"] },
  { code: "lab-gecikme", terms: ["laboratuvar gecikme", "sonuc gecik"] },
  { code: "goruntuleme-sira", terms: ["rontgen sira", "bt sira", "mr sira", "ultrason sira", "goruntuleme sira"] },
  { code: "goruntuleme-gecikme", terms: ["goruntuleme rapor gecik", "radyoloji rapor gecik"] },
  { code: "kan-urunu", terms: ["kan urunu teslim"] },
  { code: "patoloji-materyal", terms: ["patoloji materyal", "biyopsi teslim"] },
  { code: "arsiv-dosya", terms: ["arsiv", "dosya talep"] },
  { code: "sosyal-hizmet", terms: ["sosyal hizmet", "barinma", "refakatci destek"] },
  { code: "guvenlik", terms: ["guvenlik", "kayip esya", "ziyaretci kontrol"] },
];

export type GuidedIntakeInput = {
  channel: IntakeChannel;
  requestTypeCode?: string | null;
  description?: string | null;
  location?: string | null;
  routingOverrides?: Record<string, string>;
};

export type GuidedRouteStep = {
  step: number;
  unitCode: string;
  label: string;
  role: string;
};

export type GuidedIntakeSuggestion = {
  channel: IntakeChannel;
  entryPoint: { unitCode: string; label: string };
  requestTypeCode: string;
  requestTypeLabel: string;
  matchedBy: "explicit_selection" | "operational_catalog" | "default_desk";
  targetUnitCode: string;
  targetUnitName: string;
  targetServices: string[];
  slaMinutes: number;
  priority: "Normal";
  maskedDescription: string;
  detectedPii: string[];
  routePreview: GuidedRouteStep[];
  routeSummaryText: string;
  emergencyNotice: string;
  clinicalInterpreted: false;
  urgencyInferredFromText: false;
};

export function suggestNonClinicalRoute(input: GuidedIntakeInput): GuidedIntakeSuggestion {
  const channel: IntakeChannel = isIntakeChannel(input.channel) ? input.channel : "Telefon";
  const entryPoint = CHANNEL_ENTRY_POINTS[channel];
  const rawDescription = typeof input.description === "string" ? input.description.trim() : "";
  const pii = redactPII(rawDescription);
  const maskedDescription = redactForDisplay(rawDescription);
  const overrides = input.routingOverrides ?? {};

  let matchedType = input.requestTypeCode ? requestType(input.requestTypeCode) : undefined;
  let matchedBy: GuidedIntakeSuggestion["matchedBy"] = matchedType ? "explicit_selection" : "default_desk";

  if (!matchedType && rawDescription) {
    const folded = foldTr(rawDescription);
    const hit = OPERATIONAL_HINTS.find((item) => item.terms.some((term) => folded.includes(term)));
    if (hit) {
      matchedType = requestType(hit.code);
      if (matchedType) matchedBy = "operational_catalog";
    }
  }

  const requestTypeCode = matchedType?.code ?? "genel-operasyon";
  const requestTypeLabel = matchedType?.label ?? "Genel operasyonel başvuru";
  const defaultUnit = matchedType?.defaultUnit ?? "HIL";
  const targetUnitCode = overrides[requestTypeCode] ?? defaultUnit;
  const targetUnitName = unitLabelOf(targetUnitCode);
  const slaMinutes = matchedType?.minutes ?? 60;

  const routePreview: GuidedRouteStep[] = [
    {
      step: 1,
      unitCode: entryPoint.unitCode,
      label: `${entryPoint.label} (${entryPoint.unitCode})`,
      role: "Alan / Kayıt Açan Kişi",
    },
    {
      step: 2,
      unitCode: targetUnitCode,
      label: `${targetUnitName} (${targetUnitCode})`,
      role: "Kabul Eden / İşlemi Yürüten Birim",
    },
    {
      step: 3,
      unitCode: targetUnitCode,
      label: "Birim Sorumlusu Onayı",
      role: "Bağımsız Onay / Kontrol (SoD)",
    },
    {
      step: 4,
      unitCode: targetUnitCode,
      label: "Kapanış ve Denetim İzi",
      role: "Süre & Teslim Kaydı",
    },
  ];

  return {
    channel,
    entryPoint,
    requestTypeCode,
    requestTypeLabel,
    matchedBy,
    targetUnitCode,
    targetUnitName,
    targetServices: UNIT_SERVICES[targetUnitCode] ?? [],
    slaMinutes,
    // Öncelik serbest metinden ASLA çıkarılmaz.
    priority: "Normal",
    maskedDescription,
    detectedPii: pii.detected,
    routePreview,
    routeSummaryText: routePreview.map((s) => s.label).join(" → "),
    emergencyNotice: EMERGENCY_NOTICE_TEXT,
    clinicalInterpreted: false,
    urgencyInferredFromText: false,
  };
}
