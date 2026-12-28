// K14: Menü 22 maddeden B listesindeki 12 ekrana iner (docs/TASARIM-BELGESI-2026-11.md, B bölümü).
// Her rol yalnız kendi işine ait ekranları görür; ilk madde açılış ekranıdır. Yetki sunucuda ayrıca uygulanır.
// Ürün dışı ekranlar (hasta talepleri, randevu, hekim yokluğu, çağrı, akışlar, sanal hastane, otomasyon…) menüde yoktur.

import { HOSPITAL_UNITS } from "./hospital-units";
import { MAIN_INSTITUTION } from "./institution-names";
import { groupOf } from "./unit-directory";

export type BScreenKey = "bugun" | "yatak" | "temizlik" | "temizlik-kontrol" | "tasima" | "tasima-dagitim" | "transfer" | "ariza" | "devir" | "komuta" | "raporlar" | "ayarlar";
export type BScreen = { key: BScreenKey; label: string; view?: string; href?: string };

export const B_SCREENS: Record<BScreenKey, BScreen> = {
  bugun: { key: "bugun", label: "Bugün", view: "mywork" },
  yatak: { key: "yatak", label: "Yatak panosu", href: "/yatak" },
  temizlik: { key: "temizlik", label: "Temizlik işlerim", href: "/temizlik" },
  "temizlik-kontrol": { key: "temizlik-kontrol", label: "Temizlik kontrolü", view: "myunit" },
  tasima: { key: "tasima", label: "Taşıma işlerim", href: "/tasima" },
  "tasima-dagitim": { key: "tasima-dagitim", label: "Taşıma dağıtım", href: "/hbys#tasima" },
  transfer: { key: "transfer", label: "Transfer talepleri", view: "capacity" },
  // Arıza bildirimi bugün "Bugün" ekranındaki "Arıza bildir" düğmesindedir; ayrı cihaz ekranı gelince bağlanır.
  ariza: { key: "ariza", label: "Arıza ve cihazlar", view: "mywork" },
  devir: { key: "devir", label: "Operasyon devri", href: "/hbys#devir" },
  komuta: { key: "komuta", label: "Komuta ekranı", view: "dashboard" },
  raporlar: { key: "raporlar", label: "Raporlar", view: "reports" },
  ayarlar: { key: "ayarlar", label: "Ayarlar", view: "staff" },
};

/** Yeni iş rolleri: birim üyeliğindeki rol adından tanınır (Personel ve Yetki → birim rolü). */
export const JOB_ROLES = {
  temizlik: "Temizlik personeli",
  tasima: "Taşıma personeli",
  sorumlu_hemsire: "Sorumlu hemşire",
  acil_sekreteri: "Acil sekreteri",
} as const;
export type JobRole = keyof typeof JOB_ROLES;

const fold = (v: string) => v.toLocaleLowerCase("tr-TR").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ı/g, "i");
export function jobRoleOf(unitRoles: readonly string[] | undefined): JobRole | null {
  const roles = (unitRoles ?? []).map(fold);
  if (roles.some((r) => r.includes("sorumlu hemsire"))) return "sorumlu_hemsire";
  if (roles.some((r) => r.includes("acil sekreter"))) return "acil_sekreteri";
  if (roles.some((r) => r.includes("tasima") || r.includes("transport") || r.includes("hasta tasiyici"))) return "tasima";
  if (roles.some((r) => r.includes("temizlik"))) return "temizlik";
  return null;
}

const BY_JOB: Record<JobRole, BScreenKey[]> = {
  temizlik: ["temizlik", "bugun"],
  tasima: ["tasima", "bugun"],
  sorumlu_hemsire: ["bugun", "yatak", "temizlik-kontrol", "transfer", "devir"],
  acil_sekreteri: ["bugun", "yatak", "transfer"],
};
const BY_ROLE: Record<string, BScreenKey[]> = {
  operations_manager: ["komuta", "bugun", "yatak", "transfer", "tasima-dagitim", "devir", "raporlar", "ayarlar"],
  unit_manager: ["bugun", "yatak", "temizlik-kontrol", "transfer", "devir", "raporlar"],
  clinician: ["bugun", "transfer", "yatak"],
  call_agent: ["bugun", "yatak", "transfer"],
  unit_staff: ["bugun"],
  privacy_officer: ["raporlar", "ayarlar"],
  security_officer: ["komuta", "ayarlar"],
};

/** Ayarlar altındaki kurulum ekranları (yalnız yönetici ve gözetim rolleri). */
export const SETTINGS_LINKS: Record<string, { label: string; view: string }[]> = {
  operations_manager: [{ label: "Personel ve roller", view: "staff" }, { label: "Birimler ve yönlendirme", view: "routing" }, { label: "Denetim izi", view: "audit" }],
  privacy_officer: [{ label: "KVKK", view: "privacy" }, { label: "Denetim izi", view: "audit" }],
  security_officer: [{ label: "Siber güvenlik", view: "security" }, { label: "Entegrasyon", view: "integrations" }, { label: "Otomasyon anahtarı", view: "automation" }, { label: "Denetim izi", view: "audit" }],
};

export function bMenu(menuRole: string, unitRoles?: readonly string[]): BScreen[] {
  // Yönetici ve gözetim rolleri iş rolüne göre daraltılmaz.
  const job = ["operations_manager", "privacy_officer", "security_officer"].includes(menuRole) ? null : jobRoleOf(unitRoles);
  const keys = job ? BY_JOB[job] : BY_ROLE[menuRole] ?? ["bugun"];
  const screens = keys.map((k) => B_SCREENS[k]);
  if (menuRole === "privacy_officer") screens[1] = { ...B_SCREENS.ayarlar, view: "privacy" };
  if (menuRole === "security_officer") screens[1] = { ...B_SCREENS.ayarlar, view: "security" };
  return screens;
}

// ---------------------------------------------------------------------------------------------------------------
// Ortak kabuk menüsü: uygulamanın bütün ekranları (panel, izleme, yatak, SKS, telefon ekranları…) menüsünü ve açılış
// ekranını yalnız buradan alır. Yetki sunucuda ayrıca uygulanır; menü kolaylıktır.
export type AppMenuItem = { key: string; label: string; href: string; group: string };
export type MenuActor = { role: string; unitCodes?: readonly string[]; unitRoles?: readonly string[]; institution?: string };
/** Kurum ayrımı tamamlanan ekranlar: ana kurum dışındaki personele yalnız bunlar sunulur (API sınırı ayrıca uygulanır). */
const MULTI_INSTITUTION = new Set(["/birimim", "/islerim", "/temizlik", "/tasima", "/yatak", "/hbys#tasima", "/hbys#devir", "/izleme", "/sks-kalite", "/reports"]);

const GROUP = { care: "Hasta işlemleri", mine: "Benim işim", stats: "İstatistik ve rapor", support: "Destek hizmetleri", admin: "Yönetim ve ayarlar" } as const;
const item = (group: string, key: string, label: string, href: string): AppMenuItem => ({ key, label, href, group });
const VIEW_HREF: Record<string, string> = { staff: "/staff", routing: "/yonlendirme", audit: "/audit", privacy: "/privacy", security: "/security", integrations: "/entegrasyon", automation: "/automation" };

/** Yatak ve transferle işi olan birimler: klinik birimler, acil, yatak, transfer, taburculuk ve hasta kabul. */
const BED_UNITS = new Set(["YTK", "TRF", "TBR", "KBL", "CTM"]);
const usesBeds = (units: readonly string[]) => units.some((u) => BED_UNITS.has(u) || groupOf({ code: u, kind: unitKind(u) }) === "klinik");
/** Hasta akışında (kayıt → poliklinik → tetkik → taburcu) adımı olan birimler. */
const FLOW_UNITS = new Set(["ULS", "ECZ"]);
const usesFlow = (units: readonly string[]) => units.some((u) => FLOW_UNITS.has(u) || ["klinik", "tani", "hasta"].includes(groupOf({ code: u, kind: unitKind(u) })));
/** Hastayı kaydedebilen birimler (lib/patient-visits.ts ile aynı). */
const INTAKE_UNITS = new Set(["KBL", "RND", "DNS", "HIL", "CAG", "ACS"]);
/** Numune ve laboratuvar iş listesini kullanan tetkik birimleri; diğer tetkik birimleri görüntüleme listesini kullanır. */
const LAB_UNITS = new Set(["LAB", "NMK", "PAT", "KAN"]);
const unitKind = (code: string) => HOSPITAL_UNITS.find((u) => u.code === code)?.kind ?? "operational";

export function appMenu(actor: MenuActor): AppMenuItem[] {
  const all = fullMenu(actor);
  return !actor.institution || actor.institution === MAIN_INSTITUTION ? all : all.filter((entry) => MULTI_INSTITUTION.has(entry.href));
}
function fullMenu(actor: MenuActor): AppMenuItem[] {
  const units = actor.unitCodes ?? [], out: AppMenuItem[] = [];
  const add = (group: string, key: string, label: string, href: string) => { if (!out.some((x) => x.href === href)) out.push(item(group, key, label, href)); };
  const manager = actor.role === "unit_manager", admin = actor.role === "operations_manager";
  if (actor.role === "privacy_officer" || actor.role === "security_officer") {
    if (actor.role === "privacy_officer") { add(GROUP.mine, "kvkk", "KVKK ve etik", "/privacy"); add(GROUP.mine, "basvuru", "Başvurular ve saklama", "/data-governance"); }
    else { add(GROUP.mine, "guvenlik", "Siber güvenlik", "/security"); add(GROUP.mine, "otomasyon", "Otomasyon anahtarı", "/automation"); add(GROUP.mine, "entegrasyon", "Entegrasyon sağlığı", "/integrations"); }
    add(GROUP.mine, "denetim", "Denetim izi", "/audit");
    add(GROUP.support, "izleme", "Süreç izleme", "/izleme");
    add(GROUP.support, "sks", "SKS ve kalite", "/sks-kalite");
    add(GROUP.support, "raporlar", "Raporlar", "/reports");
    return out;
  }
  const job = admin ? null : jobRoleOf(actor.unitRoles);
  const cleaning = units.includes("CTM"), transport = units.includes("ULS");
  // Hasta işlemleri: hastanın girişinden sonucuna uzanan ekranlar herkes için menünün başındadır.
  const clinical = units.some((u) => groupOf({ code: u, kind: unitKind(u) }) === "klinik"), lab = units.some((u) => LAB_UNITS.has(u)), imaging = units.some((u) => groupOf({ code: u, kind: unitKind(u) }) === "tani" && !LAB_UNITS.has(u));
  const doctor = clinical && actor.role === "clinician", desk = clinical || units.some((u) => groupOf({ code: u, kind: unitKind(u) }) === "hasta");
  if (doctor) add(GROUP.care, "poliklinik", "Poliklinik", "/poliklinik");
  if (lab) add(GROUP.care, "laboratuvar", "Laboratuvar", "/laboratuvar");
  if (imaging) add(GROUP.care, "goruntuleme", "Görüntüleme", "/goruntuleme");
  if (units.includes("VZN")) add(GROUP.care, "vezne", "Vezne", "/vezne");
  if (admin || desk) add(GROUP.care, "hastalar", "Bugünün hastaları", "/hastalar");
  if (admin || units.some((u) => INTAKE_UNITS.has(u))) add(GROUP.care, "kabul", "Hasta kabul", "/kabul");
  if (admin || clinical) { add(GROUP.care, "poliklinik", "Poliklinik", "/poliklinik"); }
  if (admin) { add(GROUP.care, "laboratuvar", "Laboratuvar", "/laboratuvar"); add(GROUP.care, "goruntuleme", "Görüntüleme", "/goruntuleme"); }
  if (admin || clinical) { add(GROUP.care, "konsultasyon", "Konsültasyon ve işlem", "/konsultasyon"); if (clinical) add(GROUP.care, "laboratuvar", "Numune ve sonuçlar", "/laboratuvar"); }
  if (admin || desk) add(GROUP.care, "hasta-akisi", "Yatış ve çıkış adımları", "/hasta-akisi");
  if (admin) add(GROUP.care, "vezne", "Vezne", "/vezne");
  if (manager) add(GROUP.mine, "birimim", "Birimim", "/birimim");
  if (!manager && (job === "temizlik" || cleaning)) add(GROUP.mine, "temizlik", "Temizlik işlerim", "/temizlik");
  if (!manager && (job === "tasima" || transport)) add(GROUP.mine, "tasima", "Taşıma işlerim", "/tasima");
  add(GROUP.mine, "islerim", "İşlerim", "/islerim");
  if (admin) add(GROUP.mine, "birimim", "Birim iş yükü", "/birimim");
  if (admin || manager || actor.role === "clinician") add(GROUP.mine, "onaylar", "İnsan onayları", "/approvals");
  if (units.includes("CAG")) { add(GROUP.mine, "cagrilar", "Çağrılar", "/calls"); add(GROUP.mine, "talepler", "Hasta talepleri", "/requests"); }
  if (units.includes("RND")) { add(GROUP.mine, "randevular", "Randevu talepleri", "/appointments"); add(GROUP.mine, "hekim-yoklugu", "Hekim yokluğu ve bilgilendirme", "/access"); }
  if (manager && cleaning) add(GROUP.mine, "temizlik", "Temizlik ve kontrol", "/temizlik");
  if (manager && transport) { add(GROUP.mine, "tasima", "Taşıma işleri", "/tasima"); add(GROUP.mine, "tasima-dagitim", "Taşıma dağıtım", "/hbys#tasima"); }

  if (admin || clinical && (manager || doctor)) add(GROUP.stats, "analiz", "Hasta istatistikleri", "/analiz");
  else if (manager && (lab || imaging)) add(GROUP.stats, "analiz", "Tetkik istatistikleri", "/analiz");
  if (admin || manager) add(GROUP.stats, "raporlar", "Operasyon raporları", "/reports");
  if (admin) add(GROUP.support, "komuta", "Operasyon merkezi", "/merkez");
  if (usesFlow(units)) add(GROUP.support, "hasta-akisi", "Yatış ve çıkış adımları", "/hasta-akisi");
  if (admin || (usesBeds(units) && job !== "temizlik")) {
    add(GROUP.support, "yatak", "Yatak panosu", "/yatak");
    if (admin || !cleaning || units.length > 1) add(GROUP.support, "transfer", "Transfer talepleri", "/capacity");
  }
  if (admin) add(GROUP.support, "tasima-dagitim", "Taşıma dağıtım", "/hbys#tasima");
  if (admin || manager) add(GROUP.support, "devir", "Vardiya ve devir", "/hbys#devir");
  add(GROUP.support, "depo", "Depo ve malzeme", "/depo");

  add(GROUP.support, "izleme", "Süreç izleme", "/izleme");
  add(GROUP.support, "kodlar", "Renkli kodlar", "/kodlar");
  if (!job || job === "sorumlu_hemsire") { add(GROUP.support, "sks", "SKS ve kalite", "/sks-kalite"); add(GROUP.support, "varliklar", "Varlık ve cihaz", "/varliklar"); }

  if (admin || (manager && (clinical || lab || imaging))) add(GROUP.admin, "katalog", "Hizmet kataloğu", "/katalog");
  for (const link of SETTINGS_LINKS[actor.role] ?? []) add(GROUP.admin, link.view, link.label, VIEW_HREF[link.view] ?? `/${link.view}`);
  if (admin) { add(GROUP.admin, "entegrasyon", "Entegrasyon merkezi", "/entegrasyon"); add(GROUP.admin, "simulasyon", "Eğitim simülasyonu", "/simulasyon"); }
  return out;
}

/** Rolün açılış ekranı: menünün ilk maddesi. "Ana sayfa", logo ve giriş sonrası yönlendirme bunu kullanır. */
export function appHome(actor: MenuActor): string { return appMenu(actor)[0]?.href ?? "/islerim"; }

const ROLE_TITLES: Record<string, string> = { operations_manager: "Operasyon Yöneticisi", unit_manager: "Birim Sorumlusu", clinician: "Hekim", call_agent: "Birim Görevlisi", privacy_officer: "KVKK Yetkilisi", security_officer: "Bilgi Güvenliği Yetkilisi" };
/** Ekranda görünen görev adı: önce kişinin birim rolü ("Acil sekreteri"), yoksa sistem rolü. */
export function jobTitleOf(actor: MenuActor): string {
  const own = (actor.unitRoles ?? []).map((r) => r.trim()).find((r) => r && !/^birim( rolü)?$/i.test(r));
  if (own && ["unit_manager", "clinician", "call_agent"].includes(actor.role)) return own;
  if (actor.role === "call_agent" && actor.unitCodes?.includes("CAG")) return "Çağrı Merkezi Görevlisi";
  return ROLE_TITLES[actor.role] ?? "Personel";
}
