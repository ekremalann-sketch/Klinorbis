"use client";
import { PhonePush } from "./phone-push";
import { LayoutDashboard, ListTodo, Building2, GitBranch, Inbox, Route, ClipboardList, CalendarDays, UserRoundX, Phone, CheckCheck, Bot, Workflow, FlaskConical, ArrowLeftRight, Plug, PanelsTopLeft, Users, ChartColumn, ShieldCheck, Shield, ScrollText, type LucideIcon } from "lucide-react";
import ExportMenu from "./export-menu";

import { attentionItems } from "../lib/attention";
import { AutomationControls } from "./automation-controls";
import {PatientCoordination} from "./patient-coordination";
import { StaffManagement } from "./staff-management";
import { FhirValidator, OperationsForms } from "./operations-forms";


import { workspaceContentKey } from "../lib/workspace-content";
import { filterInboxTasks } from "../lib/inbox";
import { ScreenHelpBox } from "./screen-help-box";
import { bMenu, SETTINGS_LINKS } from "../lib/b-menu";

import {
  lazy,
  Suspense,
  Fragment,
  FormEvent,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { chatGPTSignInPath, chatGPTSignOutPath } from "./auth-paths";
import { FormDialog } from "./work-ui";

const PatientAccess = lazy(() => import("./patient-access").then(m => ({default:m.PatientAccess})));
const Playbooks = lazy(() => import("./playbooks").then(m => ({default:m.Playbooks})));
const Simulation = lazy(() => import("./simulation").then(m => ({default:m.Simulation})));
const MyWork = lazy(() => import("./my-work").then(m => ({default:m.MyWork})));
const MyUnit = lazy(() => import("./my-unit").then(m => ({default:m.MyUnit})));
const RoutingCenter = lazy(() => import("./routing-center").then(m => ({default:m.RoutingCenter})));
const OpsFocus = lazy(() => import("./ops-focus").then(m => ({default:m.OpsFocus})));
const ScreenLoading = () => <div className="screen-loading" role="status"><span /><span /><span /><p>Çalışma ekranı hazırlanıyor…</p></div>;

export type View =
  | "dashboard"
  | "mywork"
  | "myunit"
  | "routing"
  | "inbox"
  | "flow"
  | "requests"
  | "appointments"
  | "access"
  | "playbooks"
  | "simulation"
  | "calls"
  | "approvals"
  | "automation"
  | "capacity"
  | "integrations"
  | "units"
  | "staff"
  | "reports"
  | "privacy"
  | "security"
  | "audit";
type DateValue = string | number | Date | null | undefined;
type Task = {
  reference: string;
  ticketReference?: string | null;
  callReference?: string | null;
  unitCode: string;
  assignedRole: string;
  status: string;
  priority: string;
  dueAt?: DateValue;
  acceptedBy?: string | null;
  acceptedAt?: DateValue;
  updatedAt?: DateValue;
  sourceType?: string;
  escalationLevel?: number;
  title?: string | null;
  location?: string | null;
};
// Görevin açılacağı ekran: kayda bağlıysa kayıt, görüşmeye bağlıysa görüşme; operasyon akışı ve
// hekim yokluğu görevleri kendi ekranlarına gider (önceden bu görevlere tıklamak boş sayfa açıyordu).
function taskPath(task: Task) {
  if (task.ticketReference) return `/requests/${task.ticketReference}`;
  if (task.callReference) return `/calls/${task.callReference}`;
  if (task.sourceType === "playbook") return "/playbooks";
  if ((task.sourceType === "appointment" || task.sourceType === "calendar_confirmation")) return "/access";
  return "/inbox";
}
function taskSource(task: Task) {
  return task.ticketReference || task.callReference || (task.sourceType === "playbook" ? "Operasyon akışı" : (task.sourceType === "appointment" || task.sourceType === "calendar_confirmation") ? "Hasta bilgilendirme" : "Görev");
}
type TicketEvent = {
  id: number;
  eventType: string;
  actor: string;
  fromUnitCode?: string | null;
  toUnitCode?: string | null;
  detail: string;
  createdAt: DateValue;
};
type Ticket = {
  id: number;
  reference: string;
  patientAlias: string;
  subject: string;
  unit: string;
  unitCode: string;
  previousUnitCode?: string | null;
  assignedRole: string;
  acceptedBy?: string | null;
  acceptedAt?: DateValue;
  priority: string;
  status: string;
  channel: string;
  createdAt: DateValue;
  updatedAt: DateValue;
  slaDueAt?: DateValue;
  humanApprovalRequired?: boolean;
  task?: Task | null;
  history: TicketEvent[];
};
type Unit = {
  code: string;
  name: string;
  kind: string;
  scope: string;
  slaMinutes: number;
  queue: number;
  assignedRole: string;
};
type Facility = {
  code: string;
  name: string;
  campusType: string;
  city: string;
  status: string;
  totalBeds: number;
  training: boolean;
  updatedAt: DateValue;
};
type Capacity = {
  facilityCode: string;
  unitCode: string;
  resourceCode: string;
  resourceLabel: string;
  total: number;
  occupied: number;
  reserved: number;
  blocked: number;
  cleaning: number;
  staffed: number;
  dischargeForecast: number;
  incoming: number;
  outgoing: number;
  available: number;
  status: string;
  training: boolean;
  updatedAt: DateValue;
};
type Transfer = {
  reference: string;
  patientAlias: string;
  sourceFacilityCode: string;
  targetFacilityCode: string;
  requestedUnitCode: string;
  resourceCode: string;
  resourceLabel: string;
  requestedCount: number;
  priority: string;
  status: string;
  decisionCode?: string | null;
  decisionDetail?: string | null;
  alternatives: Array<{ facilityCode?: string; available?: number }>;
  ticketReference?: string | null;
  training: boolean;
  createdAt: DateValue;
  decidedAt?: DateValue;
  updatedAt: DateValue;
};
type Shift = {
  reference: string;
  staffLabel: string;
  facilityCode: string;
  unitCode: string;
  role: string;
  shiftCode: string;
  status: string;
  handoffTo?: string | null;
  training: boolean;
  startedAt: DateValue;
  endsAt: DateValue;
  updatedAt: DateValue;
};
type ReportAssignment = {
  reference: string;
  reportCode: string;
  title: string;
  scopeType: string;
  facilityCode?: string | null;
  unitCode?: string | null;
  assignedRole: string;
  schedule: string;
  status: string;
  delivery: string;
  result: Record<string, unknown>;
  training: boolean;
  lastRunAt?: DateValue;
  nextRunAt: DateValue;
};
type CallMessage = {
  id: number;
  sequence: number;
  speakerType: string;
  speakerLabel: string;
  message: string;
  redacted: boolean;
  createdAt: DateValue;
};
type Call = {
  reference: string;
  patientAlias: string;
  source: string;
  direction: string;
  status: string;
  unitCode: string;
  assignedRole: string;
  summary?: string | null;
  training: boolean;
  requiresHuman: boolean;
  startedAt: DateValue;
  lastMessageAt: DateValue;
  endedAt?: DateValue;
  messages: CallMessage[];
  task?: Task | null;
};
type Event = {
  id: number;
  ticketReference: string;
  rule: string;
  outcome: string;
  unitCode?: string | null;
  eventType: string;
  actor: string;
  createdAt: DateValue;
};
type Approval = {
  reference: string;
  ticketReference?: string | null;
  callReference?: string | null;
  unitCode: string;
  approvalType: string;
  status: string;
  createdAt: DateValue;
};
type Staff = {
  accountKey: string;
  displayLabel: string;
  systemRole: string;
  active: boolean;
  lastSeenAt?: DateValue;
  memberships: Array<{
    unitCode: string;
    unitRole: string;
    canManageTickets: boolean;
    canReadCalls: boolean;
  }>;
};
type Audit = {
  id: number;
  actor: string;
  action: string;
  resource: string;
  result: string;
  detail?: string | null;
  previousHash: string;
  currentHash: string;
  createdAt: DateValue;
};
type Snapshot = {
  generatedAt: string;
  identity: {
    email?: string;
    label: string;
    role: string;
    unitCodes: string[];
    unitRoles?: string[];
    canSeeAllUnits: boolean;
  };
  units: Unit[];
  tickets: Ticket[];
  tasks: Task[];
  calls: Call[];
  events: Event[];
  approvals: Approval[];
  jobs: { queued: number; completed: number; local?: number; localCompleted: number; deadLetter: number };
  features?: { demo: boolean; ai: boolean; profile?: string; profileNotice?: string };
  aiSuggestion?: { text: string; createdAt: string } | null;
  automation: {
    settings?: { demoMode: boolean; automationPaused: boolean; updatedBy: string | null; updatedAt: string | null };
    pilot: null | {
      enabled: true;
      disclosure: string;
      runReference: string;
      callReference: string;
      ticketReference: string;
      scenarioCode: string;
      scenarioTitle: string;
      unitCode: string;
      step: number;
      totalSteps: number;
      stepLabel: string;
      nextStepAt: string;
      engine: string;
    };
    controlTower: null | {
      enabled: true;
      disclosure: string;
      runReference: string;
      transferReference: string;
      ticketReference: string;
      scenarioCode: string;
      sourceFacilityCode: string;
      targetFacilityCode: string;
      unitCode: string;
      step: number;
      totalSteps: number;
      stepLabel: string;
      nextStepAt: string;
      engine: string;
    };
    agent: {
      state: "running" | "degraded" | "stale" | "waiting";
      lastRunAt: DateValue;
      lastSuccessfulRunAt: DateValue;
      lastRunSucceeded: boolean;
      lastCycleStatus: string | null;
      lastActor: string | null;
      ageSeconds: number | null;
      heartbeatWindowSeconds: number;
      trigger: string;
    };
    connectors: Array<{
      id: string;
      name: string;
      provider: string;
      state: "active" | "connected" | "adapter_ready" | "not_configured";
      truthLabel: string;
      detail: string;
      configuration: { endpointConfigured: boolean; signingKeyConfigured: boolean };
    }>;
  };
  facilities: Facility[];
  capacity: Capacity[];
  capacitySummary: {
    total: number;
    occupied: number;
    reserved: number;
    available: number;
    blocked: number;
    dischargeForecast: number;
    incoming: number;
    outgoing: number;
    transfersOpen: number;
    autoAccepted: number;
    autoRejected: number;
    checking: number;
  };
  transfers: Transfer[];
  shifts: Shift[];
  reports: ReportAssignment[];
  security: Array<{
    id: number;
    eventType: string;
    severity: string;
    path: string;
    detail: string;
    createdAt: DateValue;
  }>;
  staff: Staff[];
  audit: Audit[];
};
type SecurityStatus = {
  posture: string;
  controls: Record<string, boolean>;
  eventCount: number;
  recent: Snapshot["security"];
  generatedAt: string;
};
type Receipt = {
  title: string;
  detail: string;
  path: string;
  actionLabel: string;
};
type DialogKind = "ticket" | "appointment" | "call" | null;
type ApiError = { error?: string };
type Destination = {
  unitCode: string;
  unitName: string;
  assignedRole: string;
  taskReference?: string;
  queueStatus?: string;
};
type CallCreateResponse = ApiError & { call: Call; destination: Destination };
type TicketCreateResponse = ApiError & {
  ticket: Ticket;
  destination: Destination;
};
type CallMessageResponse = ApiError & {
  call: Call;
  destination: Destination;
  emergency: boolean;
};
type ApprovalDecisionResponse = ApiError & {
  approval: Approval;
  relatedReference: string;
};

const viewPaths: Record<View, string> = {
  dashboard: "/merkez",
  mywork: "/islerim",
  myunit: "/birimim",
  routing: "/yonlendirme",
  inbox: "/inbox",
  flow: "/flow",
  requests: "/requests",
  appointments: "/appointments",
  access: "/access",
  playbooks: "/playbooks",
  simulation: "/simulation",
  calls: "/calls",
  approvals: "/approvals",
  automation: "/automation",
  capacity: "/capacity",
  integrations: "/integrations",
  units: "/units",
  staff: "/staff",
  reports: "/reports",
  privacy: "/privacy",
  security: "/security",
  audit: "/audit",
};
const titles: Record<View, string> = {
  dashboard: "Operasyon",
  mywork: "İşlerim",
  myunit: "Birimim",
  routing: "Birimler ve Yönlendirme",
  inbox: "Ortak İş Kutusu",
  flow: "Uçtan Uca Akış",
  requests: "Hasta Talepleri",
  appointments: "Randevu Talepleri",
  access: "Hekim Yokluğu ve Hasta Bilgilendirme",
  playbooks: "Operasyon Akışları",
  simulation: "Sanal Hastane Simülasyonu",
  calls: "Çağrı ve Konuşmalar",
  approvals: "İnsan Onayları",
  automation: "Canlı Otomasyon",
  capacity: "Kapasite ve Transfer",
  integrations: "Entegrasyon Sağlığı",
  units: "Hastane Birimleri",
  staff: "Personel ve Yetki",
  reports: "Operasyon Raporları",
  privacy: "KVKK ve Etik",
  security: "Siber Güvenlik Merkezi",
  audit: "Denetim İzleri",
};
const nav: Array<{ view: View; icon: LucideIcon; label: string; group?: string }> =
  [
    { view: "dashboard", icon: LayoutDashboard, label: "Operasyon", group: "GÜNLÜK İŞ" },
    { view: "mywork", icon: ListTodo, label: "İşlerim" },
    { view: "myunit", icon: Building2, label: "Birimim" },
    { view: "routing", icon: GitBranch, label: "Birimler ve yönlendirme" },
    { view: "inbox", icon: Inbox, label: "Ortak iş kutusu" },
    { view: "flow", icon: Route, label: "Uçtan uca akış" },
    { view: "requests", icon: ClipboardList, label: "Hasta talepleri" },
    { view: "appointments", icon: CalendarDays, label: "Randevu talepleri" },
    { view: "access", icon: UserRoundX, label: "Hekim yokluğu ve bilgilendirme" },
    { view: "calls", icon: Phone, label: "Çağrı ve konuşmalar" },
    { view: "approvals", icon: CheckCheck, label: "İnsan onayları" },
    {
      view: "automation",
      icon: Bot,
      label: "Canlı otomasyon",
      group: "OPERASYON",
    },
    { view: "playbooks", icon: Workflow, label: "Operasyon akışları" },
    { view: "simulation", icon: FlaskConical, label: "Sanal hastane" },
    { view: "capacity", icon: ArrowLeftRight, label: "Kapasite ve transfer" },
    { view: "integrations", icon: Plug, label: "Entegrasyon sağlığı" },
    { view: "units", icon: PanelsTopLeft, label: "Birim çalışma masaları" },
    { view: "staff", icon: Users, label: "Personel ve yetki", group: "YÖNETİM" },
    { view: "reports", icon: ChartColumn, label: "Raporlar" },
    { view: "privacy", icon: ShieldCheck, label: "KVKK ve etik", group: "GÜVENCE" },
    { view: "security", icon: Shield, label: "Siber güvenlik" },
    { view: "audit", icon: ScrollText, label: "Denetim izleri" },
  ];
function NavigationIcon({view}:{view:View}){const Icon=nav.find(item=>item.view===view)?.icon;return Icon?<Icon aria-hidden="true" size={20}/>:null;}
// Rol bazlı menü: her rol yalnız kendi işine ait ekranları görür; ilk eleman rolün ana ekranıdır.
// Yetki sunucuda uygulanır; menüden gizlemek güvenlik değil kolaylıktır. Rol ekranları lib/b-menu.ts (K14) kaynağından türetilir.
const ROLE_VIEWS: Record<string, View[]> = Object.fromEntries(
  ["operations_manager", "unit_manager", "clinician", "call_agent", "unit_staff", "privacy_officer", "security_officer"].map((role) => [role, [...new Set(bMenu(role).flatMap((item) => (item.view ? [item.view as View] : [])))]]),
);
/** Menü rolü: sistem rolü "call_agent" olan ama çağrı merkezinde çalışmayan personel "birim görevlisi" menüsünü görür. */
function menuRoleOf(role: string, unitCodes: string[]) { return role === "call_agent" && !unitCodes.includes("CAG") ? "unit_staff" : role; }
const MOBILE_LABELS: Partial<Record<View, string>> = {
  mywork: "İşlerim", myunit: "Birimim", routing: "Yönlendirme",
  dashboard: "Operasyon", inbox: "İşler", calls: "Çağrı", approvals: "Onay", access: "Yokluk", units: "Birim",
  appointments: "Randevu", flow: "Akış", privacy: "KVKK", audit: "Denetim", reports: "Rapor", security: "Güvenlik",
  automation: "Otomasyon", integrations: "Entegr.", simulation: "Simülasyon", capacity: "Kapasite", staff: "Personel",
};
const roleNames: Record<string, string> = {
  operations_manager: "Operasyon Yöneticisi",
  unit_manager: "Birim Sorumlusu",
  clinician: "Hekim",
  call_agent: "Çağrı Merkezi Görevlisi",
  privacy_officer: "KVKK Yetkilisi",
  security_officer: "Bilgi Güvenliği Yetkilisi",
};
const controlNames: Record<string, [string, string]> = {
  platformIdentity: [
    "Platform kimliği",
    "Oturum kimliği sunucu başlığından alınır; tarayıcı rol seçemez.",
  ],
  serverAuthorization: [
    "Sunucu yetkilendirmesi",
    "Her yazma işlemi sunucuda rol ve yetki kontrolünden geçer.",
  ],
  unitIsolation: [
    "Birim izolasyonu",
    "Personel yalnız üyeliği bulunan birim kuyruğunu görür.",
  ],
  objectAuthorization: [
    "Kayıt bazlı erişim",
    "Talep ve görüşme kimliği değiştirilse bile birim yetkisi yeniden doğrulanır.",
  ],
  csrfOriginDefense: [
    "CSRF ve köken koruması",
    "Başka siteden işlem üretme denemeleri engellenir.",
  ],
  rateLimiting: [
    "Hız sınırlama",
    "Aşırı API kullanımı D1 sayaçlarıyla durdurulur ve olay kaydı açılır.",
  ],
  bodySizeLimit: [
    "İstek boyutu sınırı",
    "Aşırı büyük gövdeler işlenmeden reddedilir.",
  ],
  piiRedaction: [
    "PII maskeleme",
    "TCKN, telefon ve e-posta iş akışına girmeden maskelenir.",
  ],
  tamperEvidentAudit: [
    "Zincirli denetim izi",
    "Kayıtlar önceki hash ile bağlanarak değişiklik izi oluşturur.",
  ],
  signedWebhooks: [
    "İmzalı santral webhook'u",
    "HMAC, zaman penceresi ve olay kimliğiyle sahte/replay çağrı olayı engellenir.",
  ],
  securityHeaders: [
    "Tarayıcı güvenlik başlıkları",
    "CSP, clickjacking, MIME ve izin politikaları Worker katmanında uygulanır.",
  ],
  externalHealthDataTransfer: [
    "Dış sağlık verisi aktarımı",
    "Bu pilotta kapalıdır; genel AI/n8n bulutuna sağlık verisi çıkmaz.",
  ],
};

// Alt bileşenlerden sayfa yenilemeden ekran değiştirmek için (Dashboard bu olayı dinler).
function softGo(path: string) { window.dispatchEvent(new CustomEvent("klinorbis:go", { detail: path })); }

// Panel yeniden kurulursa (ör. tarayıcıda geri) son veri hemen gösterilir; arkadan tazelenir.


export default function Dashboard({
  initialView: viewProp = "dashboard",
  initialReference: referenceProp,
}: {
  initialView?: View;
  initialReference?: string;
}) {
  const router = useRouter();
  // Ekranlar arası geçiş sayfayı yeniden yüklemez: görünüm ve kayıt durumu burada tutulur, adres çubuğu
  // history.pushState ile güncellenir. Önceden her tıklamada tüm panel yeniden kuruluyor, veri baştan
  // alınıyor ve sayfa en üste atıyordu (özellikle Çağrı ve Konuşmalar ekranında).
  const [initialView, setViewState] = useState<View>(viewProp);
  const [initialReference, setReferenceState] = useState<string | undefined>(referenceProp);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [security, setSecurity] = useState<SecurityStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [menu, setMenu] = useState(false);
  const [bell, setBell] = useState(false);
  // Kişiye özel bildirimler (iş atandı, gecikme yükseltmesi): /api/notifications'tan dakikada bir alınır.
  const [personal, setPersonal] = useState<{ items: PersonalNotice[]; unread: number }>({ items: [], unread: 0 });
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [query, setQuery] = useState("");
  // Rol önizlemesi: operasyon yöneticisi "hekim / çağrı görevlisi … bu ekranı nasıl görüyor?" diye bakabilir.
  // Yalnız menü, ana ekran ve dikkat şeridi değişir; veriler ve yetki yöneticinin kendi oturumundan gelir.
  const [previewRole, setPreviewRole] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [callConfirm, setCallConfirm] = useState<{ reference: string; action: string; targetUnitCode?: string } | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [clockNow, setClockNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setClockNow(Date.now()), 10000); return () => window.clearInterval(timer); }, []);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const knownCalls = useRef<Set<string>>(new Set());
  const initialized = useRef(false);
  const refreshInFlight = useRef(false);
  const refreshAbort = useRef<AbortController | null>(null);
  const firstLoadDone = useRef(false);
  const unmounted = useRef(false);
  // "signin": oturum yok (401) · "norole": oturum var ama rol/erişim yok (403).
  const [authProblem, setAuthProblem] = useState<"" | "signin" | "norole">("");
  const pollFailures = useRef(0);
  const lastPayload = useRef("");
  const identityRole = useRef("");
  const lastIdentity = useRef("");
  const refreshRef = useRef<(() => Promise<void>) | null>(null);

  const navigate = useCallback(
    (view: View, reference?: string, replace = false) => {
      const base = viewPaths[view];
      const url = reference ? `${base}/${encodeURIComponent(reference)}` : base;
      const sameView = view === viewRef.current;
      if (replace) window.history.replaceState({ klinorbis: true }, "", url);
      else window.history.pushState({ klinorbis: true }, "", url);
      window.dispatchEvent(new Event('klinorbis:location'));
      viewRef.current = view;
      setViewState(view);
      setReferenceState(reference);
      setMenu(false);
      setBell(false);
      // Aynı ekranda kayıt seçmek sayfayı kaydırmaz; başka ekrana geçince başa dönülür ve önceki ekranın
      // arama/filtre metni yeni ekrana taşınmaz.
      if (!sameView) { window.scrollTo({ top: 0 }); setQuery(""); }
    },
    [],
  );
  const viewRef = useRef<View>(viewProp);
  // Bildirim ve uyarılardaki adresler de aynı yoldan açılır.
  const go = useCallback((path: string) => {
    const [pathOnly, search] = path.split("?");
    const [section, ref] = pathOnly.replace(/^\//, "").split("/");
    const view = (Object.entries(viewPaths).find(([, p]) => p === `/${section ?? ""}`)?.[0] ?? (section ? null : "dashboard")) as View | null;
    if (!view) { router.push(path); return; }
    navigate(view, ref ? decodeURIComponent(ref) : undefined);
    // Bağlantıdaki filtre (ör. /birimim?birim=CTM) adres çubuğunda kalır; yenileyince aynı ekran açılır.
    if (search) window.history.replaceState({ klinorbis: true }, "", `${window.location.pathname}?${search}`);
    window.dispatchEvent(new Event('klinorbis:location'));
  }, [navigate, router]);
  useEffect(() => {
    const onPop = () => {
      const [section, ref] = window.location.pathname.replace(/^\//, "").split("/");
      const view = (Object.entries(viewPaths).find(([, p]) => p === `/${section ?? ""}`)?.[0] ?? "dashboard") as View;
      viewRef.current = view;
      setViewState(view);
      setReferenceState(ref ? decodeURIComponent(ref) : undefined);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useEffect(() => {
    const onGo = (event: globalThis.Event) => go(String((event as unknown as CustomEvent<string>).detail || "/"));
    window.addEventListener("klinorbis:go", onGo);
    return () => window.removeEventListener("klinorbis:go", onGo);
  }, [go]);
  useEffect(() => {
    const onRefresh = () => void refreshRef.current?.();
    window.addEventListener("klinorbis:refresh", onRefresh);
    return () => window.removeEventListener("klinorbis:refresh", onRefresh);
  }, []);
  useEffect(() => { document.title = `${titles[initialView] ?? "Klinorbis"} | Klinorbis`; }, [initialView]);
  // Rol ana ekranı: /merkez (eski adres) ilk açılışta rolün ana ekranına yönlendirilir (geçmişe yeni kayıt eklemeden).
  // Menüden bilerek "Operasyon" açılırsa yönlendirme yapılmaz.
  const homeRedirected = useRef(false);
  const [opsDetail, setOpsDetail] = useState(false);
  useEffect(() => {
    if (!snapshot || homeRedirected.current) return;
    homeRedirected.current = true;
    const home = ROLE_VIEWS[menuRoleOf(snapshot.identity.role, snapshot.identity.unitCodes)]?.[0];
    if (viewRef.current === "dashboard" && !initialReference && home && home !== "dashboard") navigate(home, undefined, true);
  }, [snapshot, navigate, initialReference]);

  useEffect(()=>{if(!initialReference||!["calls","requests","inbox","appointments"].includes(initialView))return;const controller=new AbortController();void fetch("/api/read-events",{method:"POST",headers:{"content-type":"application/json","x-klinorbis-request":"browser"},body:JSON.stringify({kind:initialView==="calls"?"call":"ticket",reference:initialReference}),signal:controller.signal}).catch(()=>{});return()=>controller.abort();},[initialReference,initialView]);

  const refresh = useCallback(
    async (silent = false, attempt = 0): Promise<void> => {
      if (refreshInFlight.current) return;
      refreshInFlight.current = true;
      const controller = new AbortController();
      refreshAbort.current = controller;
      let timedOut = false;
      // 20 sn: D1 soğuk başlangıcı için yeterli; daha uzun beklemek ekranı "donmuş" gösterir.
      const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, 20000);
      let retry = false;
      try {
        const response = await fetch("/api/workspace", { cache: "no-store", signal: controller.signal });
        const text = await response.text();
        let data: Snapshot & { error?: string };
        try { data = JSON.parse(text) as Snapshot & { error?: string }; }
        catch { throw new Error(response.ok ? "Sunucu yanıtı okunamadı." : `Sunucu geçici olarak yanıt vermiyor (${response.status}).`); }
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) { setAuthProblem(response.status === 401 ? "signin" : "norole"); setSnapshot(null); setSecurity(null); setReceipt(null); identityRole.current = ""; lastIdentity.current = ""; lastPayload.current = ""; knownCalls.current.clear(); initialized.current = false; }
          throw new Error(data.error || "Çalışma alanı okunamadı.");
        }
        setAuthProblem("");
        setLastSyncedAt(Date.now());
        pollFailures.current = 0;
        firstLoadDone.current = true;
        const identity = `${data.identity.email}|${data.identity.role}`;
        if (identity !== lastIdentity.current) {
          knownCalls.current.clear(); initialized.current = false; lastPayload.current = ""; setReceipt(null); setSecurity(null); lastIdentity.current = identity;
        }
        identityRole.current = data.identity.role;
        const content = workspaceContentKey(data);
        if (content === lastPayload.current) { setLoading(false); setError(""); return; }
        if (initialized.current) {
          const incoming = data.calls.find(
            (call) =>
              !knownCalls.current.has(call.reference) &&
              ["ringing", "active", "human_handoff"].includes(call.status),
          );
          if (incoming) {
            setReceipt({
              title: incoming.training
                ? "Yeni kimliksiz pilot görüşme akışa düştü"
                : "Yeni gelen görüşme otomatik açıldı",
              detail: `${incoming.reference} · ${unitName(data, incoming.unitCode)} · ${incoming.assignedRole}${incoming.training ? " · GERÇEK HASTA DEĞİL" : ""}`,
              path: `/calls/${encodeURIComponent(incoming.reference)}`,
              actionLabel: "Görüşmeye dön",
            });
          }
        }
        knownCalls.current = new Set(data.calls.map((call) => call.reference));
        initialized.current = true;
        lastPayload.current = content;
        if (silent) startTransition(() => setSnapshot(data));
        else setSnapshot(data);
        setError("");
        setLoading(false);
      } catch (cause) {
        const aborted = controller.signal.aborted || (cause instanceof DOMException && cause.name === "AbortError");
        // Ekran kapanırken/yenilenirken iptal edilen istek hata değildir; kullanıcıya "signal is aborted" gösterilmez.
        if (aborted && !timedOut) {
          // Ekran kapandıysa veya "Yeniden bağlan" yeni bir istek başlattıysa sessizce çık.
          if (unmounted.current || refreshAbort.current !== controller) return;
          if (!firstLoadDone.current) {
            if (attempt < 1) { retry = true; return; }
            setError("Bağlantı kesildi. “Yeniden bağlan”a basın; tekrar giriş yapmanız gerekmez.");
            setLoading(false);
          }
          return;
        }
        // İlk açılışta zaman aşımı veya ağ kesintisinde bir kez sessizce yeniden dene.
        if (!firstLoadDone.current && attempt < 1 && !unmounted.current && (timedOut || cause instanceof TypeError)) { retry = true; return; }
        pollFailures.current = Math.min(2, pollFailures.current + 1);
        const raw = cause instanceof Error ? cause.message : "";
        setError(
          timedOut ? "Sunucu 20 saniyede yanıt vermedi. Bağlantınızı kontrol edip “Yeniden bağlan”a basın; tekrar giriş yapmanız gerekmez."
            : cause instanceof TypeError || /abort|fetch|network/i.test(raw) ? "Sunucuya ulaşılamadı. İnternet/VPN bağlantınızı kontrol edip “Yeniden bağlan”a basın."
            : raw || "Sunucu bağlantısı kurulamadı.",
        );
        setLoading(false);
      } finally {
        window.clearTimeout(timeout);
        if (refreshAbort.current === controller) { refreshInFlight.current = false; refreshAbort.current = null; }
        if (retry && !unmounted.current) window.setTimeout(() => void refresh(silent, attempt + 1), 1200);
      }
    },
    [],
  );
  // "Yeniden bağlan": takılı kalmış isteği iptal edip temiz bir deneme başlatır (sayfa yenilemeden).
  const reconnect = useCallback(() => {
    refreshAbort.current?.abort();
    refreshAbort.current = null;
    refreshInFlight.current = false;
    pollFailures.current = 0;
    setError("");
    setLoading(true);
    void refresh(false, 0);
  }, [refresh]);

  const refreshSecurity = useCallback(async () => {
    try {
      const response = await fetch("/api/security/status", {
        cache: "no-store",
      });
      if (response.ok) setSecurity((await response.json()) as SecurityStatus);
    } catch {
      /* Main workspace remains available if assurance telemetry is temporarily unavailable. */
    }
  }, []);

  // Kasma önlemi: yenileme aralığı ekrana ve kullanıcının etkinliğine göre ayarlanır.
  //  - Çağrı ve iş kutusu gibi canlı ekranlarda 15 sn, diğer ekranlarda 30 sn,
  //  - kendi verisini ayrıca yükleyen ekranlarda (hekim yokluğu, akışlar, personel) 60 sn,
  //  - 2 dakikadır dokunulmadıysa 60 sn, sekme gizliyse hiç; sekmeye dönünce hemen yenilenir.
  const lastInteraction = useRef(0);
  useEffect(() => {
    refreshRef.current = () => refresh(true);
    lastInteraction.current = Date.now();
    unmounted.current = false;
    let timer = 0;
    let stopped = false;
    const intervalFor = () => {
      const view = viewRef.current;
      if (Date.now() - lastInteraction.current > 120_000) return 60_000;
      if (["calls", "inbox", "requests"].includes(view)) return 15_000;
      if (["access", "playbooks", "staff"].includes(view)) return 60_000;
      return 30_000;
    };
    const schedule = () => { window.clearTimeout(timer); if (!stopped) timer = window.setTimeout(tick, intervalFor()); };
    const tick = async () => {
      // İlk yükleme bitmeden periyodik yenileme başlamaz (ilk isteği iptal edip yarış yaratmasın).
      if (document.visibilityState === "visible" && firstLoadDone.current) await refresh(true);
      schedule();
    };
    const onVisible = () => { if (document.visibilityState === "visible" && firstLoadDone.current) { window.clearTimeout(timer); void refresh(true).then(schedule); } };
    const onActivity = () => { const idle = Date.now() - lastInteraction.current > 120_000; lastInteraction.current = Date.now(); if (idle && firstLoadDone.current) { window.clearTimeout(timer); void refresh(true).then(schedule); } };
    const first = window.setTimeout(() => void refresh().then(schedule), 0);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pointerdown", onActivity, { passive: true });
    window.addEventListener("keydown", onActivity);
    // Otomasyon nabzı: zamanlayıcı çalışmıyorsa panel açıkken akışların ilerlemesini sağlar (bkz. /api/automation/heartbeat).
    const beat = async () => {
      if (!firstLoadDone.current || document.visibilityState !== "visible" || identityRole.current !== "operations_manager") return;
      try {
        const r = await fetch("/api/automation/heartbeat", { method: "POST", headers: { "content-type": "application/json", "x-klinorbis-request": "browser" }, body: "{}" });
        if (r.ok && ((await r.json()) as { ran?: boolean }).ran) void refresh(true);
      } catch { /* nabız başarısız olursa bir sonraki denemede tekrar denenir */ }
    };
    const firstBeat = window.setTimeout(() => void beat(), 4000);
    const heartbeat = window.setInterval(() => void beat(), 30_000);
    return () => {
      unmounted.current = true;
      stopped = true;
      window.clearTimeout(first);
      window.clearTimeout(timer);
      refreshAbort.current?.abort();
      refreshInFlight.current = false;
      window.clearTimeout(firstBeat);
      window.clearInterval(heartbeat);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pointerdown", onActivity);
      window.removeEventListener("keydown", onActivity);
    };
  }, [refresh, refreshSecurity]);
  useEffect(() => { if (initialView !== "security" && initialView !== "privacy") return; const t = window.setTimeout(() => void refreshSecurity(), 0); return () => window.clearTimeout(t); }, [initialView, refreshSecurity]);

  const loadPersonal = useCallback(async () => {
    try {
      const response = await fetch("/api/notifications", { cache: "no-store" });
      if (response.ok) setPersonal(await response.json() as { items: PersonalNotice[]; unread: number });
    } catch { /* bildirim alınamazsa panel çalışmaya devam eder */ }
  }, []);
  useEffect(() => {
    if (!snapshot?.identity.email) return;
    const first = window.setTimeout(() => void loadPersonal(), 1500);
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void loadPersonal(); }, 60_000);
    return () => { window.clearTimeout(first); window.clearInterval(timer); };
  }, [snapshot?.identity.email, loadPersonal]);
  const readPersonal = useCallback(async (ids: number[] | "all") => {
    setPersonal((current) => ({ unread: ids === "all" ? 0 : Math.max(0, current.unread - current.items.filter((n) => ids.includes(n.id) && !n.readAt).length), items: current.items.map((n) => (ids === "all" || ids.includes(n.id) ? { ...n, readAt: n.readAt ?? Date.now() } : n)) }));
    await fetch("/api/notifications", { method: "POST", headers: { "content-type": "application/json", "x-klinorbis-request": "browser" }, body: JSON.stringify(ids === "all" ? { action: "read.all" } : { action: "read", ids }) }).catch(() => undefined);
  }, []);

  const notices = useMemo(() => {
    if (!snapshot) return [];
    const mine = personal.items.slice(0, 10).map((n) => ({
      id: `n${n.id}`, personalId: n.id, unread: !n.readAt, kind: n.kind,
      title: n.title, detail: n.detail, time: formatTime(n.createdAt), path: n.path, urgent: n.kind === "escalation",
    }));
    const pendingApprovals = snapshot.approvals
      .filter((approval) => approval.status === "pending")
      .map((approval) => ({
        id: approval.reference,
        title: "İnsan onayı bekleniyor",
        detail: `${approval.reference} · ${unitName(snapshot, approval.unitCode)}`,
        time: formatTime(approval.createdAt),
        path: approval.ticketReference
          ? `/requests/${approval.ticketReference}`
          : approval.callReference ? `/calls/${approval.callReference}` : "/approvals",
        urgent: Boolean(snapshot.tickets.find(t => t.reference === approval.ticketReference)?.priority === "Acil"),
      }));
    const queuedTasks = snapshot.tasks
      .filter((task) => task.status === "queued")
      .slice(0, 8)
      .map((task) => ({
        id: task.reference,
        title: `${task.assignedRole} kuyruğunda yeni görev`,
        detail: `${task.reference} · ${unitName(snapshot, task.unitCode)}`,
        time: formatTime(task.updatedAt),
        path: taskPath(task),
        urgent: task.priority === "Acil",
      }));
    return [...mine, ...pendingApprovals, ...queuedTasks].slice(0, 16);
  }, [snapshot, personal.items]);

  async function secureMutation<T extends ApiError>(
    url: string,
    body?: unknown,
  ): Promise<T> {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-klinorbis-request": "browser",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await response.json()) as T;
    if (!response.ok) throw new Error(data.error || "İşlem tamamlanamadı.");
    return data;
  }

  async function ticketAction(
    reference: string,
    action: "accept" | "start" | "resolve" | "transfer",
    targetUnitCode?: string,
  ) {
    setBusy(`${reference}:${action}`);
    try {
      const response = await fetch("/api/tickets", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-klinorbis-request": "browser",
        },
        body: JSON.stringify({ reference, action, targetUnitCode }),
      });
      const data = (await response.json()) as ApiError;
      if (!response.ok) throw new Error(data.error || "İşlem tamamlanamadı.");
      await refresh(true);
      setReceipt({
        title: action === "transfer" ? "Talep hedef birime aktarıldı" : "Talep işlemi kaydedildi",
        detail: action === "transfer" ? `${reference} · Yeni birimin kabulü bekleniyor; kayıt işlem geçmişine eklendi.` : `${reference} · Durum güncellendi.`,
        path: "/requests",
        actionLabel: "Talepleri aç",
      });
    } catch (cause) {
      setReceipt({
        title: "Talep işlemi uygulanmadı",
        detail: cause instanceof Error ? cause.message : "Sunucu işlemi reddetti.",
        path: viewPaths[initialView],
        actionLabel: "Ekrana dön",
      });
    } finally {
      setBusy("");
    }
  }

  async function sendCallMessage(
    reference: string,
    speakerType: "caller" | "agent" | "clinician",
    message: string,
    staffUrgent = false,
  ) {
    setBusy(`${reference}:message`);
    try {
      const data = await secureMutation<CallMessageResponse>(
        "/api/calls/messages",
        { callReference: reference, speakerType, message, staffUrgent },
      );
      setReceipt({
        title: data.emergency
          ? "Acil insan devri açıldı (görevli işareti)"
          : "Konuşma satırı görüşmeye eklendi",
        detail: data.emergency
          ? `${data.destination.unitName} · ${data.destination.assignedRole} · insan onayı bekleniyor`
          : `${reference} · ${data.destination.unitName} · kalıcı görüşme kaydı`,
        path: `/calls/${reference}`,
        actionLabel: "Görüşmeye dön",
      });
      await refresh(true);
    } catch (cause) {
      setReceipt({
        title: "Konuşma eklenmedi",
        detail:
          cause instanceof Error ? cause.message : "Sunucu işlemi reddetti.",
        path: `/calls/${reference}`,
        actionLabel: "Görüşmeye dön",
      });
    } finally {
      setBusy("");
    }
  }

  async function actOnCall(reference: string, action: string, targetUnitCode?: string, confirmed = false) {
    if (busy) return;
    // Sonuçlandırma geri alınamaz: tarayıcı kutusu yerine erişilebilir onay penceresi.
    if (action === "CALL_COMPLETED" && !confirmed) { setCallConfirm({ reference, action, targetUnitCode }); return; }
    setBusy(`${reference}:${action}`);
    try {
      const data = await secureMutation<ApiError & {outcome:string}>("/api/calls/actions", {callId:reference, action, targetUnitCode});
      setReceipt({title:"Görüşme işlemi kaydedildi",detail:data.outcome,path:`/calls/${reference}`,actionLabel:"Görüşmeye dön"});
      await refresh(true);
    } catch (cause) {
      setReceipt({title:"Görüşme işlemi uygulanmadı",detail:cause instanceof Error ? cause.message : "İşlem reddedildi.",path:`/calls/${reference}`,actionLabel:"Görüşmeye dön"});
    } finally { setBusy(""); }
  }

  async function decideApproval(
    reference: string,
    decision: "approve" | "reject" | "transfer",
    options?: { note?: string; targetUnitCode?: string },
  ) {
    setBusy(`${reference}:${decision}`);
    try {
      const data = await secureMutation<ApprovalDecisionResponse>(
        "/api/approvals",
        { reference, decision, note: options?.note, targetUnitCode: options?.targetUnitCode },
      );
      const isCall = Boolean(data.approval.callReference);
      setReceipt({
        title:
          decision === "approve"
            ? "İnsan onayı verildi"
            : decision === "transfer"
              ? "Onay bir sonraki birime aktarıldı"
              : "Onay reddedildi ve insan incelemesine bırakıldı",
        detail: `${reference} · ${unitName(snapshot!, data.approval.unitCode)} · ${data.relatedReference}`,
        path: isCall
          ? `/calls/${data.relatedReference}`
          : `/requests/${data.relatedReference}`,
        actionLabel: "İlgili kaydı aç",
      });
      await refresh(true);
    } catch (cause) {
      setReceipt({
        title: "Onay kararı uygulanmadı",
        detail:
          cause instanceof Error ? cause.message : "Sunucu işlemi reddetti.",
        path: "/approvals",
        actionLabel: "Onaylara dön",
      });
    } finally {
      setBusy("");
    }
  }

  async function submitDialog(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const kind = String(form.get("kind"));
    setBusy("create");
    try {
      if (kind === "call") {
        const data = await secureMutation<CallCreateResponse>("/api/calls", {
          patientAlias: form.get("patientAlias"),
          openingMessage: form.get("openingMessage"),
          staffUrgent: form.get("staffUrgent") === "1",
        });
        setDialog(null);
        setReceipt({
          title: "Gelen çağrı kaydı açıldı",
          detail: `${data.call.reference} · ${data.destination.unitName} · ${data.destination.taskReference}`,
          path: `/calls/${data.call.reference}`,
          actionLabel: "Görüşmeyi aç",
        });
        await refresh(true);
        go(`/calls/${data.call.reference}`);
      } else {
        const subject =
          kind === "appointment"
            ? `${form.get("branch")} randevu talebi · tercih edilen tarih ${form.get("date")}`
            : form.get("subject");
        const response = await fetch("/api/tickets", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-klinorbis-request": "browser",
          },
          body: JSON.stringify({
            patientAlias: form.get("patientAlias"),
            subject,
            unitCode: kind === "appointment" ? "RND" : form.get("unitCode"),
            channel: "Web",
            requestType: kind === "appointment" ? "book" : form.get("requestType") || "info",
            priority: form.get("priority") === "Yüksek" ? "Yüksek" : "Normal",
            staffUrgent: form.get("staffUrgent") === "1",
          }),
        });
        const data = (await response.json()) as TicketCreateResponse;
        if (!response.ok)
          throw new Error(data.error || "Talep oluşturulamadı.");
        setDialog(null);
        setReceipt({
          title: "Talep oluşturuldu ve kalıcı birim kuyruğuna gönderildi",
          detail: `${data.ticket.reference} · ${data.destination.unitName} · ${data.destination.assignedRole} · ${data.destination.taskReference}`,
          path: `/units/${data.destination.unitCode}`,
          actionLabel: "Hedef birimi aç",
        });
        await refresh(true);
        go(`/${kind === "appointment" ? "appointments" : "requests"}/${data.ticket.reference}`);
      }
    } catch (cause) {
      setReceipt({
        title: "Kayıt oluşturulmadı",
        detail:
          cause instanceof Error ? cause.message : "Sunucu işlemi reddetti.",
        path: viewPaths[initialView],
        actionLabel: "Ekrana dön",
      });
    } finally {
      setBusy("");
    }
  }

  if (loading)
    return (
      <main className="loading-screen">
        <span className="brand-mark">K</span>
        <b>KLINORBIS çalışma alanı güvenli biçimde açılıyor…</b>
      </main>
    );
  if (!snapshot && authProblem === "norole")
    return (
      <main className="loading-screen error-screen">
        <b>Hesabınıza rol atanmamış</b>
        <p role="alert">{error || "Bu hesaba KLINORBIS rolü veya birimi atanmadı."}</p>
        <p>Oturumunuz açık; tekrar giriş yapmak sorunu çözmez. Kurumunuzdaki operasyon yöneticisinden hesabınıza rol ve birim atamasını isteyin. Farklı bir hesapla çalışacaksanız önce çıkış yapın.</p>
        {/* Çıkış üst belge gezintisi olmalı; istemci yönlendiricisi kullanılmaz. */}
        <a className="secondary" href={chatGPTSignOutPath("/")} target="_top">Çıkış yap / hesap değiştir</a>
        <Link href="/">Ana sayfaya dön</Link>
      </main>
    );
  if (!snapshot)
    return (
      <main className="loading-screen error-screen">
        <b>{authProblem === "norole" ? "Bu hesapta çalışma alanı yetkisi yok" : "Çalışma alanı açılamadı"}</b>
        <p role="alert">{error}</p>
        {authProblem === "signin" ? (
          /* Authentication must navigate the top-level document, not the client router. */
          <a className="primary" href={chatGPTSignInPath(typeof window === "undefined" ? "/workspace" : window.location.pathname)} target="_top">Giriş yap</a>
        ) : (
          <button className="primary" onClick={reconnect}>
            Yeniden bağlan
          </button>
        )}
        <Link href="/">Ana sayfaya dön</Link>
      </main>
    );

  const realRole = snapshot.identity.role;
  const effectiveRole = realRole === "operations_manager" && previewRole ? previewRole : realRole;
  const menuRole = previewRole && realRole === "operations_manager" ? previewRole : menuRoleOf(realRole, snapshot.identity.unitCodes);
  const selectedTicket =
    initialReference &&
    ["requests", "inbox", "appointments"].includes(initialView)
      ? snapshot.tickets.find((ticket) => ticket.reference === initialReference)
      : undefined;
  const selectedCall =
    initialReference && initialView === "calls"
      ? snapshot.calls.find((call) => call.reference === initialReference)
      : snapshot.calls[0];
  const selectedUnit =
    initialReference && initialView === "units"
      ? snapshot.units.find((unit) => unit.code === initialReference)
      : undefined;

  return (
    <main className="shell">
      {menu && (
        <button
          className="menu-scrim"
          aria-label="Menüyü kapat"
          onClick={() => setMenu(false)}
        />
      )}
      <aside className={`sidebar ${menu ? "open" : ""}`}>
        <div className="brand">
          <span className="brand-mark">K</span>
          <div>
            <b>KLINORBIS</b>
            <small>Hastane operasyonları</small>
          </div>
        </div>
        <nav>
          {/* K14: menü B listesindeki ekranlardır (lib/b-menu.ts); ürün dışı ekranlar menüde yok. */}
          {bMenu(menuRole, previewRole ? [] : snapshot.identity.unitRoles).map((item, index) => {
            const active = item.view ? initialView === item.view : false;
            const badge = item.view === "capacity" ? snapshot.approvals.filter((approval) => approval.status === "pending").length : 0;
            return (
              <span key={item.key}>
                {index === 0 && <p>BENİM İŞİM</p>}
                {item.href ? (
                  <Link className="nav-link" href={item.href}>{item.label}</Link>
                ) : (
                  <button className={active ? "active" : ""} onClick={() => navigate(item.view as View)}>
                    {item.label}
                    {badge > 0 && <i>{badge}</i>}
                  </button>
                )}
              </span>
            );
          })}
          {SETTINGS_LINKS[menuRole] && (
            <details className="nav-settings" open={SETTINGS_LINKS[menuRole].some((link) => link.view === initialView)}>
              <summary>Yönetim ve ayarlar</summary>
              {SETTINGS_LINKS[menuRole].map((link) => (
                <button key={link.view} type="button" className={initialView === link.view ? "active" : ""} onClick={() => navigate(link.view as View)}>{link.label}</button>
              ))}
            </details>
          )}
          <div className="nav-modules" aria-label="Kurumsal modüller">
            <p>KURUMSAL MODÜLLER</p>
            <Link className="nav-link" href="/izleme">Süreç İzleme</Link>
            <Link className="nav-link" href="/sks-kalite">SKS &amp; Kalite</Link>
            <Link className="nav-link" href="/varliklar">Varlık &amp; Cihaz</Link>
            <Link className="nav-link" href="/kodlar">Renkli Kodlar</Link>
            <Link className="nav-link" href="/yatak">Yatak &amp; Temizlik</Link>
          </div>
        </nav>
        <div className="system">
          <span className={`pulse ${error ? "off" : ""}`} />
          <div>
            <b>{error ? "Güncelleme bekleniyor" : "Güncel"}</b>
            <small>Son eşitleme {formatTime(snapshot.generatedAt)}</small>
          </div>
        </div>
      </aside>
      <section className="content">
        <header>
          <div className="header-title">
            <button
              aria-label="Menüyü aç"
              className="mobile-menu"
              onClick={() => setMenu(!menu)}
            >
              ☰
            </button>
            <div>
              <h1>{titles[initialView]}</h1>
              <p>
                {snapshot.identity.canSeeAllUnits
                  ? "Tüm hastane operasyon kapsamı"
                  : `${snapshot.identity.unitCodes.length} yetkili birim`}{" "}
                · {error ? "Eşitleme başarısız" : lastSyncedAt ? `Son güncelleme · ${Math.max(0, Math.floor((clockNow - lastSyncedAt) / 1000))} sn önce` : "Güncelleniyor…"}
              </p>
            </div>
          </div>
          <div className="header-actions">
            {/* Yinelenen "Çıkış yap" kaldırıldı; tek çıkış bağlantısı zilin yanında. */}
            {realRole === "operations_manager" && (
              <label className="preview-select">
                <span className="sr-only">Rol gözünden önizle</span>
                <select value={previewRole ?? ""} onChange={(event) => { const role = event.target.value || null; setPreviewRole(role); const home = role ? ROLE_VIEWS[role]?.[0] : "dashboard"; if (home) navigate(home); }} aria-label="Rol gözünden önizle">
                  <option value="">Kendi görünümüm</option>
                  {Object.entries(roleNames).filter(([key]) => key !== "operations_manager").map(([key, label]) => <option key={key} value={key}>{label} gözünden</option>)}
                  <option value="unit_staff">Birim görevlisi (temizlik, transport…) gözünden</option>
                </select>
              </label>
            )}
            <div className="identity-chip">
              <span className="avatar" aria-hidden="true">{initials(snapshot.identity.label)}</span>
              <div>
                <b>{snapshot.identity.label}</b>
                <small>
                  {roleNames[snapshot.identity.role] || snapshot.identity.role}
                </small>
              </div>
            </div>
            <button
              className="bell"
              aria-label="Bildirim merkezini aç"
              onClick={() => setBell(!bell)}
            >
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>{(personal.unread + notices.filter((n) => !("personalId" in n)).length) > 0 && <i>{Math.min(99, personal.unread + notices.filter((n) => !("personalId" in n)).length)}</i>}
            </button>
            {/* Paylaşılan bilgisayarlarda oturumu kapatmak için; üst belge gezintisi gerekir. */}
            <a className="secondary logout-link" href={chatGPTSignOutPath("/")} target="_top">Çıkış yap</a>
            {bell && (
              <NotificationPanel
                notices={notices}
                open={go}
                close={() => setBell(false)}
                markRead={(ids) => void readPersonal(ids)}
                unread={personal.unread}
              />
            )}
          </div>
        </header>
        {snapshot.features?.profileNotice && <details className="profile-banner"><summary>Demo ortamı: yalnız kurgusal veri girin.</summary><p>{snapshot.features.profileNotice}</p></details>}
        {previewRole && realRole === "operations_manager" && (
          <div className="preview-banner" role="status">
            <span><b>Önizleme:</b> {roleNames[previewRole]} gözünden görüyorsunuz. Veriler ve yetki sizin oturumunuzdan gelir.</span>
            <button type="button" onClick={() => setPreviewRole(null)}>Önizlemeyi kapat</button>
          </div>
        )}
        {/* Günlük iş ekranlarının kendi özet şeritleri var; üst şerit yalnız diğer ekranlarda gösterilir (tekrar ve kalabalık olmasın). */}
        {!["mywork", "myunit", "routing"].includes(initialView) && <ControlRibbon snapshot={snapshot} navigate={navigate} currentView={initialView} role={menuRole} />}
        <ScreenHelpBox key={initialView} view={initialView} />
        {receipt && (
          <ReceiptBar
            receipt={receipt}
            go={go}
            close={() => setReceipt(null)}
          />
        )}
        {error && (
          <div className="notice danger">Son eşitleme başarısız: {error}</div>
        )}
        {initialView === "dashboard" && (
          effectiveRole === "clinician" ? <ClinicianHome snapshot={snapshot} navigate={navigate} />
          : effectiveRole === "unit_manager" ? <UnitManagerHome snapshot={snapshot} navigate={navigate} />
          : effectiveRole === "operations_manager" ? <>
            <Suspense fallback={<ScreenLoading />}><OpsFocus detailOpen={opsDetail} showDetail={() => setOpsDetail((v) => !v)} /></Suspense>
            {opsDetail && <Overview snapshot={snapshot} navigate={navigate} create={() => setDialog("ticket")} />}
          </>
          : <Overview
            snapshot={snapshot}
            navigate={navigate}
            create={() => setDialog("ticket")}
          />
        )}
        {initialView === "mywork" && <Suspense fallback={<ScreenLoading />}><MyWork /></Suspense>}
        {initialView === "myunit" && <Suspense fallback={<ScreenLoading />}><MyUnit /></Suspense>}
        {initialView === "routing" && <Suspense fallback={<ScreenLoading />}><RoutingCenter /></Suspense>}
        {initialView === "inbox" && (
          <InboxWorkspace snapshot={snapshot} query={query} setQuery={setQuery} open={(task) => softGo(taskPath(task))} />
        )}
        {initialView === "flow" && (
          <FlowWorkspace
            snapshot={snapshot}
            openTicket={(reference) => navigate("requests", reference)}
            openCall={(reference) => navigate("calls", reference)}
          />
        )}
        {snapshot.identity.role === "operations_manager" && snapshot.staff.length === 0 && initialView !== "staff" && (
          <div className="setup-banner" role="note">
            <b>Ekibiniz henüz eklenmedi.</b>
            <span>Çalışanları “Personel ve Yetki” ekranından rol ve birimiyle ekleyin. Uygulamaya erişim izni ile işlem yetkisi ayrı yönetilir.</span>
            <button type="button" onClick={() => navigate("staff")}>Personel ekle</button>
          </div>
        )}
        {initialView === "requests" && <OperationsForms />}
        {initialView === "requests" && (
          <TicketWorkspace
            title="Hasta talepleri"
            text="Her talebin hedef birimi, görev sahibi, hedef süresi ve kalıcı işlem geçmişi görünür."
            snapshot={snapshot}
            query={query}
            setQuery={setQuery}
            open={(reference) => navigate("requests", reference)}
            create={() => setDialog("ticket")}
          />
        )}
        {initialView === "appointments" && (
          <AppointmentWorkspace
            snapshot={snapshot}
            open={(reference) => navigate("appointments", reference)}
            create={() => setDialog("appointment")}
          />
        )}
        {initialView === "access" && <Suspense fallback={<ScreenLoading />}><PatientAccess /></Suspense>}
        {initialView === "playbooks" && <Suspense fallback={<ScreenLoading />}><Playbooks /></Suspense>}
        {initialView === "simulation" && <Suspense fallback={<ScreenLoading />}><Simulation /></Suspense>}
        {initialView === "calls" && (
          <CallsWorkspace
            snapshot={snapshot}
            selected={selectedCall}
            open={(reference) => navigate("calls", reference)}
            create={() => setDialog("call")}
            sendMessage={sendCallMessage}
            act={actOnCall}
            busy={busy}
          />
        )}
        {initialView === "approvals" && (
          <ApprovalWorkspace
            snapshot={snapshot}
            decide={decideApproval}
            openTicket={(reference) => navigate("requests", reference)}
            openCall={(reference) => navigate("calls", reference)}
            busy={busy}
          />
        )}
        {initialView === "automation" && (
          <AutomationWorkspace
            snapshot={snapshot}
            security={security}
            openRecord={(reference) =>
              navigate(reference.startsWith("CAG-") || reference.startsWith("TRN-") ? "calls" : "requests", reference)
            }
          />
        )}
        {initialView === "capacity" && (
          <CapacityWorkspace
            snapshot={snapshot}
            openUnit={(code) => navigate("units", code)}
            openTicket={(reference) => navigate("requests", reference)}
            decideTransfer={async (body) => { await secureMutation("/api/transfer-decisions", body); await refresh(true); }}
          />
        )}
        {initialView === "integrations" && ["operations_manager", "security_officer"].includes(snapshot.identity.role) && <FhirValidator />}
        {initialView === "integrations" && (
          <IntegrationWorkspace
            snapshot={snapshot}
            openAutomation={() => navigate("automation")}
            openCapacity={() => navigate("capacity")}
            openCalls={() => navigate("calls")}
            openAppointments={() => navigate("appointments")}
          />
        )}
        {initialView === "units" &&
          (selectedUnit ? (
            <UnitWorkspace
              snapshot={snapshot}
              unit={selectedUnit}
              openTicket={(reference) => navigate("requests", reference)}
              openCall={(reference) => navigate("calls", reference)}
              back={() => navigate("units")}
            />
          ) : (
            <UnitsWorkspace
              snapshot={snapshot}
              open={(code) => navigate("units", code)}
            />
          ))}
        {initialView === "staff" && <StaffWorkspace snapshot={snapshot} />}
        {initialView === "reports" && <ReportsWorkspace snapshot={snapshot} />}
        {initialView === "privacy" && <><Link className="primary" href="/data-governance">İlgili kişi başvuruları ve saklama politikaları →</Link><PrivacyWorkspace security={security} /></>}
        {initialView === "security" && <p className="sm-muted">Otomasyonu durdurma/başlatma kontrolü yalnız <Link href="/automation">Otomasyon</Link> ekranındadır.</p>}
        {initialView === "security" && (
          <SecurityWorkspace
            status={security}
            workspaceEvents={snapshot.security}
            refresh={() => void refreshSecurity()}
          />
        )}
        {initialView === "audit" && <AuditWorkspace audit={snapshot.audit} />}
      </section>
      {/* Mobil alt çubuk: rolün ilk 4 ekranı (+ yazma yetkisi olan rollerde "Yeni talep"). */}
      <nav className="mobile-bottom" aria-label="Hızlı geçiş">
        {(ROLE_VIEWS[menuRole] ?? ["dashboard", "inbox", "calls", "approvals"]).slice(0, 4).map((view, index) => (
          <Fragment key={view}>
            {index === 2 && ["operations_manager", "unit_manager", "clinician", "call_agent"].includes(effectiveRole) && (
              <button className="mobile-create" aria-label="Yeni talep" onClick={() => setDialog("ticket")}><span>＋</span></button>
            )}
            <button className={initialView === view ? "active" : ""} onClick={() => navigate(view)}>
              <NavigationIcon view={view}/>{MOBILE_LABELS[view] ?? titles[view]}
            </button>
          </Fragment>
        ))}
      </nav>
      <FormDialog open={!!callConfirm} title="Görüşme sonuçlandırılsın mı?" danger submitLabel="Sonuçlandır"
        description="Görüşme kapanır. İnsan onayı gerektiren kayıtlar onay verilmeden kapatılamaz; sunucu bunu ayrıca denetler."
        onClose={() => setCallConfirm(null)}
        onSubmit={async () => { const c = callConfirm!; setCallConfirm(null); await actOnCall(c.reference, c.action, c.targetUnitCode, true); }} />
      {selectedTicket && (
        <TicketDrawer
          snapshot={snapshot}
          ticket={selectedTicket}
          close={() => navigate(initialView)}
          busy={busy}
          act={ticketAction}
        />
      )}
      {dialog && (
        <CreateDialog
          kind={dialog}
          units={snapshot.units}
          busy={busy === "create"}
          close={() => setDialog(null)}
          submit={submitDialog}
        />
      )}
    </main>
  );
}

function Hero({
  title,
  text,
  button,
  onClick,
}: {
  title: string;
  text: string;
  button?: string;
  onClick?: () => void;
}) {
  return (
    <div className="hero-row">
      <div>
        <h2>{title}</h2>
        {/* Açıklama iki satırla sınırlı; tamamı üzerine gelince görünür (ekranı kaplamasın). */}
        <p title={text}>{text}</p>
      </div>
      {button && (
        <button className="primary" onClick={onClick}>
          {button}
        </button>
      )}
    </div>
  );
}
function Stat({
  value,
  label,
  sub,
}: {
  value: string | number;
  label: string;
  sub?: string;
}) {
  return (
    <article className="stat">
      <span className="stat-icon blue">◉</span>
      <div>
        <strong>{value}</strong>
        <p>{label}</p>
        <small>{sub || "Kalıcı sunucu kaydı"}</small>
      </div>
    </article>
  );
}
function ReceiptBar({
  receipt,
  go,
  close,
}: {
  receipt: Receipt;
  go: (path: string) => void;
  close: () => void;
}) {
  return (
    <div
      role={receipt.title.includes("uygulanmadı") || receipt.title.includes("oluşturulmadı") ? "alert" : "status"}
      className={`receipt-bar ${receipt.title.includes("uygulanmadı") || receipt.title.includes("oluşturulmadı") ? "error" : ""}`}
    >
      <span aria-hidden="true">{receipt.title.includes("uygulanmadı") || receipt.title.includes("oluşturulmadı") ? "⚠" : "✓"}</span>
      <div>
        <b>{receipt.title}</b>
        <p>{receipt.detail}</p>
      </div>
      <button onClick={() => go(receipt.path)}>{receipt.actionLabel} →</button>
      <button
        className="receipt-close"
        aria-label="Bildirimi kapat"
        onClick={close}
      >
        ×
      </button>
    </div>
  );
}
type PersonalNotice = { id: number; kind: string; title: string; detail: string; path: string; createdAt: DateValue; readAt: DateValue };
function NotificationPanel({
  notices,
  open,
  close,
  markRead,
  unread,
}: {
  notices: Array<{
    id: string;
    title: string;
    detail: string;
    time: string;
    path: string;
    urgent: boolean;
    personalId?: number;
    unread?: boolean;
    kind?: string;
  }>;
  open: (path: string) => void;
  close: () => void;
  markRead: (ids: number[] | "all") => void;
  unread: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Dışarı dokununca veya Esc'ye basınca kapanır (önceden yalnız × ile kapanıyordu).
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      if (ref.current?.contains(target) || target.closest?.(".bell")) return;
      close();
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onDown, true); window.removeEventListener("keydown", onKey); };
  }, [close]);
  return (
    <div className="notification-pop" ref={ref} role="dialog" aria-label="İşlem bildirimleri">
      <div className="pop-head">
        <div>
          <b>İşlem bildirimleri</b>
          <small>Her bildirim doğrudan ilgili kayda gider</small>
        </div>
        <button onClick={close}>×</button>
      </div>
      {notices.length ? (
        notices.map((notice) => (
          <button
            key={notice.id}
            className={notice.unread ? "unread" : undefined}
            onClick={() => {
              if (notice.personalId && notice.unread) markRead([notice.personalId]);
              close();
              open(notice.path);
            }}
          >
            <i className={notice.kind === "escalation" ? "escalation" : notice.urgent ? "urgent" : "task"} />
            <span>
              <b>{notice.title}</b>
              <small>{notice.detail}</small>
            </span>
            <time>{notice.time}</time>
          </button>
        ))
      ) : (
        <div className="empty">Bekleyen bildirim yok.</div>
      )}
      <div className="pop-foot">
        {unread > 0 && <button type="button" className="pop-mark" onClick={() => markRead("all")}>Tümünü okundu say ({unread})</button>}
        <span>Size atanan işler, gecikme yükseltmeleri, onaylar ve kuyruktaki görevler.</span>
      </div>
      <PhonePush />
    </div>
  );
}

function ControlRibbon({ snapshot, navigate, currentView, role }: { snapshot: Snapshot; navigate:(view:View,reference?:string)=>void; currentView:View; role?:string }) {
 const allowed=ROLE_VIEWS[role ?? snapshot.identity.role];
 const items=attentionItems(snapshot).filter(item=>!allowed||allowed.includes(item.view as View));
 return <section className="attention-bar" aria-label="Öncelikli işler">{items.map(item=>{
  const content=<><span className="attention-label">{item.label === "Onay bekleyen" ? "Onaylar" : item.label}</span><b>{item.value}</b></>;
  return item.view===currentView?<div key={item.view} className="attention-item current" aria-current="page">{content}</div>:<button type="button" className="attention-item" key={item.view} onClick={()=>navigate(item.view as View)} aria-label={`${item.label}: ${item.value}. ${item.detail}`}>{content}</button>;
 })}</section>;
}

function initials(label: string) {
  const parts = label.replace(/[^\p{L}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
  return (parts.slice(0, 2).map((part) => part[0]).join("") || "K").toLocaleUpperCase("tr-TR");
}

// Hekim ana ekranı: kararını bekleyen onaylar, biriminin açık işleri, vardiyası ve hekim yokluğu bildirimi.
// Sistem tanı veya tedavi önerisi üretmez; hekim yalnız operasyonel kararları (onay/ret) verir.
function ClinicianHome({ snapshot, navigate }: { snapshot: Snapshot; navigate: (view: View, reference?: string) => void }) {
  const pending = snapshot.approvals.filter((approval) => approval.status === "pending");
  const open = snapshot.tasks.filter((task) => !["completed", "cancelled", "scheduled"].includes(task.status));
  const myShifts = snapshot.shifts.filter((shift) => shift.status === "active" || shift.status === "handoff").slice(0, 4);
  return (
    <>
      <Hero title="Bugün sizi bekleyenler" text="Onaylar ve biriminizin açık işleri. Sistem klinik karar vermez; karar sizindir." />
      <section className="stats">
        <Stat value={pending.length} label="Onayınızı bekleyen" />
        <Stat value={open.filter((task) => task.priority === "Acil").length} label="Acil açık iş" />
        <Stat value={open.length} label="Birimimdeki açık iş" />
      </section>
      <div className="ops-grid">
        <section className="panel">
          <div className="panel-head"><div><h3>Sizi bekleyen onaylar</h3><p>En eski en üstte.</p></div><button className="text-button" onClick={() => navigate("approvals")}>Onaylar →</button></div>
          {pending.length ? (
            <ul className="plain-list">
              {[...pending].sort((a, b) => new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime()).slice(0, 6).map((approval) => (
                <li key={approval.reference}><button type="button" onClick={() => navigate("approvals")}><b>{approvalLabel(approval.approvalType)}</b><span>{unitName(snapshot, approval.unitCode)} · {formatTime(approval.createdAt)}</span></button></li>
              ))}
            </ul>
          ) : <div className="empty">Bekleyen onay yok.</div>}
        </section>
        <section className="panel">
          <div className="panel-head"><div><h3>Biriminizin açık işleri</h3><p>Acil olanlar önce.</p></div><button className="text-button" onClick={() => navigate("units")}>Birim masası →</button></div>
          <TaskList snapshot={snapshot} tasks={[...open].sort((a, b) => Number(b.priority === "Acil") - Number(a.priority === "Acil")).slice(0, 6)} open={(task) => task.ticketReference || task.callReference ? navigate(task.ticketReference ? "requests" : "calls", task.ticketReference || task.callReference || undefined) : softGo(taskPath(task))} />
        </section>
      </div>
      <section className="panel quick-actions">
        <div className="panel-head"><div><h3>Hızlı işlemler</h3></div></div>
        <div className="quick-row">
          <button type="button" className="secondary" onClick={() => navigate("access")}>Hekim yokluğu bildir</button>
          <button type="button" className="secondary" onClick={() => navigate("units")}>Vardiya devri</button>
        </div>
        {myShifts.length > 0 && <p className="muted">Aktif vardiya: {myShifts.map((shift) => `${unitName(snapshot, shift.unitCode)} ${shift.shiftCode}`).join(" · ")}</p>}
      </section>
    </>
  );
}

// Birim sorumlusu ana ekranı: her birimi için açık / geciken / onay sayıları ve devir bekleyen vardiyalar.
// İdari işler, İK, bilgi işlem, laboratuvar … her birim aynı kartla kendi masasına açılır.
function UnitManagerHome({ snapshot, navigate }: { snapshot: Snapshot; navigate: (view: View, reference?: string) => void }) {
  const now = new Date(snapshot.generatedAt).getTime();
  const codes = snapshot.identity.canSeeAllUnits ? [...new Set(snapshot.tasks.map((task) => task.unitCode))].slice(0, 12) : snapshot.identity.unitCodes;
  const open = snapshot.tasks.filter((task) => !["completed", "cancelled", "scheduled"].includes(task.status));
  const handoffs = snapshot.shifts.filter((shift) => shift.status === "handoff");
  return (
    <>
      <Hero title="Birimlerim" text="Her birimin açık işi, gecikeni ve onay bekleyeni tek bakışta. Karta tıklayınca birim masası açılır." />
      <section className="unit-cards">
        {codes.map((code) => {
          const unitTasks = open.filter((task) => task.unitCode === code);
          const late = unitTasks.filter((task) => task.dueAt && new Date(task.dueAt).getTime() < now).length;
          const approvalsWaiting = snapshot.approvals.filter((approval) => approval.status === "pending" && approval.unitCode === code).length;
          return (
            <button key={code} type="button" className={`unit-card ${late ? "late" : ""}`} onClick={() => navigate("units", code)}>
              <b>{unitName(snapshot, code)}</b>
              <span><strong>{unitTasks.length}</strong> açık</span>
              <span className={late ? "danger-text" : ""}><strong>{late}</strong> gecikmiş</span>
              <span><strong>{approvalsWaiting}</strong> onay</span>
            </button>
          );
        })}
        {!codes.length && <div className="empty">Size atanmış birim yok. Operasyon yöneticisinden birim ataması isteyin.</div>}
      </section>
      <FlowSummary snapshot={snapshot} navigate={navigate} />
      {handoffs.length > 0 && (
        <section className="panel">
          <div className="panel-head"><div><h3>Devir bekleyen vardiyalar</h3></div><button className="text-button" onClick={() => navigate("staff")}>Personel →</button></div>
          <ul className="plain-list">{handoffs.slice(0, 6).map((shift) => <li key={shift.reference}><span><b>{shift.staffLabel}</b> · {unitName(snapshot, shift.unitCode)} → {shift.handoffTo || "devir alacak kişi bekleniyor"}</span></li>)}</ul>
        </section>
      )}
    </>
  );
}

function Overview({
  snapshot,
  navigate,
  create,
}: {
  snapshot: Snapshot;
  navigate: (view: View, reference?: string) => void;
  create: () => void;
}) {
  const openTasks = snapshot.tasks.filter(
    (task) => !["completed", "cancelled", "scheduled"].includes(task.status),
  );
  const activeCalls = snapshot.calls.filter(
    (call) =>
      ["ringing", "active", "human_handoff"].includes(call.status) &&
      !call.training,
  );
  const activePilotCalls = snapshot.calls.filter(
    (call) => ["ringing", "active", "human_handoff"].includes(call.status) && call.training,
  );
  return (
    <>
      <Hero
        title="Bugün hastanede ne bekliyor?"
        text="Birimler arası işler, onaylar ve görüşmeler tek yerde. Sistem işi doğru birime taşır ve süreyi izler; klinik ve kabul/ret kararlarını yetkili personel verir."
        button="＋ Yeni talep"
        onClick={create}
      />
      <section className="stats">
        <Stat value={openTasks.length} label="Açık iş" />
        <Stat value={snapshot.approvals.filter((approval) => approval.status === "pending").length} label="Onay bekleyen" />
        <Stat value={activeCalls.length + activePilotCalls.length} label="Aktif görüşme" sub={activePilotCalls.length ? `${activePilotCalls.length} eğitim` : undefined} />
        <Stat value={snapshot.capacitySummary.available} label="Uygun yatak / kaynak" sub={`${snapshot.capacitySummary.transfersOpen} açık sevk`} />
      </section>
      <FlowSummary snapshot={snapshot} navigate={navigate} />
      <div className="ops-grid">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h3>Öncelikli görevler</h3>
              <p>Hedef birim ve görev sahibi sunucudan gelir.</p>
            </div>
            <button className="text-button" onClick={() => navigate("inbox")}>
              Tümünü aç →
            </button>
          </div>
          <TaskList
            snapshot={snapshot}
            tasks={openTasks.slice(0, 7)}
            open={(task) =>
              task.ticketReference || task.callReference
                ? navigate(task.ticketReference ? "requests" : "calls", task.ticketReference || task.callReference || undefined)
                : softGo(taskPath(task))
            }
          />
        </section>
        <LiveFeed
          events={snapshot.events}
          openRecord={(reference) =>
            navigate(reference.startsWith("CAG-") || reference.startsWith("TRN-") ? "calls" : "requests", reference)
          }
        />
      </div>
    </>
  );
}

// Yönetici için tek bakışta akış: aşama başına iş sayısı, darboğaz birim ve süresi geçen ilk 5 iş.
function FlowSummary({ snapshot, navigate }: { snapshot: Snapshot; navigate: (view: View, reference?: string) => void }) {
  const now = new Date(snapshot.generatedAt).getTime();
  const stages: Array<[string, string, string[]]> = [
    ["new", "Yeni", ["queued"]],
    ["accepted", "Üstlenildi", ["accepted"]],
    ["progress", "İşlemde", ["in_progress"]],
    ["approval", "Onayda", ["pending_approval"]],
  ];
  const open = snapshot.tasks.filter((task) => !["completed", "cancelled", "scheduled"].includes(task.status));
  const overdue = open.filter((task) => task.dueAt && new Date(task.dueAt).getTime() < now)
    .sort((a, b) => new Date(a.dueAt as string).getTime() - new Date(b.dueAt as string).getTime());
  const byUnit = new Map<string, { open: number; overdue: number }>();
  open.forEach((task) => { const row = byUnit.get(task.unitCode) || { open: 0, overdue: 0 }; row.open += 1; byUnit.set(task.unitCode, row); });
  overdue.forEach((task) => { const row = byUnit.get(task.unitCode); if (row) row.overdue += 1; });
  const bottleneck = [...byUnit.entries()].sort((a, b) => (b[1].overdue - a[1].overdue) || (b[1].open - a[1].open))[0];
  const pendingApprovals = snapshot.approvals.filter((approval) => approval.status === "pending").length;
  return (
    <section className="panel flow-summary">
      <div className="panel-head">
        <div><h3>Akış</h3><p>{bottleneck ? <>Darboğaz: <b>{unitName(snapshot, bottleneck[0])}</b> · {bottleneck[1].open} açık{bottleneck[1].overdue ? `, ${bottleneck[1].overdue} gecikmiş` : ""}</> : "Açık iş yok."}</p></div>
        <button className="text-button" onClick={() => navigate("flow")}>Tüm akış →</button>
      </div>
      <div className="flow-stages">
        {stages.map(([key, label, statuses]) => {
          const count = key === "approval" ? pendingApprovals : open.filter((task) => statuses.includes(task.status)).length;
          return <button key={key} type="button" onClick={() => navigate(key === "approval" ? "approvals" : "flow")}><b>{count}</b><span>{label}</span></button>;
        })}
      </div>
      {overdue.length > 0 && (
        <ol className="flow-overdue" aria-label="Süresi geçen ilk 5 iş">
          {overdue.slice(0, 5).map((task) => (
            <li key={task.reference}>
              <button type="button" onClick={() => task.ticketReference || task.callReference ? navigate(task.ticketReference ? "requests" : "calls", task.ticketReference || task.callReference || undefined) : softGo(taskPath(task))}>
                <span>{task.ticketReference || task.callReference || task.reference}</span>
                <small>{unitName(snapshot, task.unitCode)} · {Math.round((now - new Date(task.dueAt as string).getTime()) / 60_000)} dk gecikme</small>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function TicketWorkspace({
  title,
  text,
  snapshot,
  query,
  setQuery,
  open,
  create,
}: {
  title: string;
  text: string;
  snapshot: Snapshot;
  query: string;
  setQuery: (value: string) => void;
  open: (reference: string) => void;
  create?: () => void;
}) {
  // Hızlı filtre: varsayılan "Açık" — çözülmüş işler kalabalık yapmasın; "Benim" üstlendiklerim.
  const [scope, setScope] = useState<"open" | "mine" | "urgent" | "all">("open");
  const me = snapshot.identity.email;
  const inScope = (ticket: Snapshot["tickets"][number]) =>
    scope === "all" ? true
      : scope === "mine" ? Boolean(me) && ticket.acceptedBy === me && ticket.status !== "Çözüldü"
        : scope === "urgent" ? ticket.status !== "Çözüldü" && ["Acil", "Yüksek"].includes(ticket.priority)
          : ticket.status !== "Çözüldü";
  const counts = { open: 0, mine: 0, urgent: 0, all: snapshot.tickets.length };
  for (const t of snapshot.tickets) {
    if (t.status !== "Çözüldü") counts.open++;
    if (me && t.acceptedBy === me && t.status !== "Çözüldü") counts.mine++;
    if (t.status !== "Çözüldü" && ["Acil", "Yüksek"].includes(t.priority)) counts.urgent++;
  }
  const tickets = snapshot.tickets.filter((ticket) => inScope(ticket) &&
    `${ticket.reference} ${ticket.subject} ${ticket.unit} ${ticket.assignedRole} ${ticket.status}`
      .toLocaleLowerCase("tr-TR")
      .includes(query.toLocaleLowerCase("tr-TR")),
  );
  return (
    <>
      <Hero
        title={title}
        text={text}
        button={create ? "＋ Talep oluştur" : undefined}
        onClick={create}
      />
      <div className="toolbar">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Referans, konu, birim, görev sahibi veya durum ara…"
        />
        <span>{tickets.length} kayıt</span>
      </div>
      <div className="scope-chips" role="group" aria-label="Talep filtresi">
        {([["open", "Açık"], ["mine", "Benim üstlendiklerim"], ["urgent", "Acil / yüksek"], ["all", "Tümü"]] as const).map(([key, label]) => (
          <button type="button" key={key} aria-pressed={scope === key} className={scope === key ? "on" : ""} onClick={() => setScope(key)}>{label} <b>{counts[key]}</b></button>
        ))}
      </div>
      {!tickets.length && <div className="empty scope-empty">{scope === "mine" ? "Üstlendiğiniz açık iş yok. “Açık” sekmesinden bir talebi açıp “Görevi üstlen” deyin." : scope === "urgent" ? "Acil veya yüksek öncelikli açık talep yok." : "Bu filtrede talep yok."}</div>}
      {tickets.length > 0 && <TicketTable tickets={tickets} open={open} />}
    </>
  );
}
function TicketTable({
  tickets,
  open,
}: {
  tickets: Ticket[];
  open: (reference: string) => void;
}) {
  return (
    <div className="panel data-panel">
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>TALEP</th>
              <th>HEDEF BİRİM / GÖREV</th>
              <th>ÖNCELİK / SLA</th>
              <th>DURUM</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {tickets.map((ticket) => (
              <tr key={ticket.reference}>
                <td>
                  <b>{ticket.subject}</b>
                  <small>
                    {ticket.reference} · {ticket.patientAlias} ·{" "}
                    {ticket.channel}
                  </small>
                </td>
                <td>
                  <b>{ticket.unit}</b>
                  <small>
                    {ticket.task?.reference || "Görev kaydı bekleniyor"} ·{" "}
                    {ticket.assignedRole}
                  </small>
                </td>
                <td>
                  <span
                    className={`badge ${ticket.priority.toLocaleLowerCase("tr-TR")}`}
                  >
                    {ticket.priority}
                  </span>
                  <small>
                    {ticket.slaDueAt
                      ? `Son süre ${formatTime(ticket.slaDueAt)}`
                      : "Hedef süre tanımsız"}
                  </small>
                </td>
                <td>
                  <span
                    className={`state-pill ${ticket.task?.status || "queued"}`}
                  >
                    {ticket.status}
                  </span>
                  <small>{statusLabel(ticket.task?.status)}</small>
                </td>
                <td>
                  <button
                    className="row-open"
                    onClick={() => open(ticket.reference)}
                  >
                    Kaydı aç →
                  </button>
                </td>
              </tr>
            ))}
            {!tickets.length && (
              <tr>
                <td colSpan={5} className="empty">
                  Yetki kapsamınızda kayıt bulunmuyor.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
function InboxWorkspace({ snapshot, query, setQuery, open }: { snapshot: Snapshot; query: string; setQuery: (value: string) => void; open: (task: Task) => void }) {
  const [scope, setScope] = useState<"open" | "mine" | "urgent" | "scheduled" | "all">("open");
  const searchable = snapshot.tasks.map(task => ({ ...task, searchText: `${task.title ?? ""} ${task.location ?? ""} ${unitName(snapshot, task.unitCode)} ${taskSource(task)}` }));
  const rows = filterInboxTasks(searchable, scope, snapshot.identity.email ?? "", query);
  const filters = [["open", "Açık"], ["mine", "Benim üstlendiklerim"], ["urgent", "Acil / yüksek"], ["scheduled", "Zamanı beklenen"], ["all", "Tümü"]] as const;
  return <><Hero title="Ortak iş kutusu" text="Talep, çağrı, operasyon akışı ve hasta bilgilendirme görevleri aynı kuyrukta. Görevi açınca kendi işlem ekranına geçersiniz." />
    <div className="toolbar"><label>Görev ara<input value={query} onChange={event => setQuery(event.target.value)} placeholder="Referans, birim veya sorumlu rol" /></label></div>
    <div className="scope-chips" role="group" aria-label="Görev filtresi">{filters.map(([key, label]) => <button key={key} type="button" aria-pressed={scope === key} onClick={() => setScope(key)}>{label} {filterInboxTasks(searchable, key, snapshot.identity.email ?? "", "").length}</button>)}</div>
    <p role="status">{rows.length} görev · {scope === "scheduled" ? "Bu işler zamanı gelmeden işleme alınmaz." : "Acil ve yüksek öncelik, ardından en erken hedef süre önce gösterilir."}</p>
    <TaskList snapshot={snapshot} tasks={rows} open={open} />
    {!rows.length && <p>Bu filtrede görev yok. Tümü filtresini veya arama ifadesini kontrol edin.</p>}
  </>;
}

function TaskList({
  snapshot,
  tasks,
  open,
}: {
  snapshot: Snapshot;
  tasks: Task[];
  open: (task: Task) => void;
}) {
  return (
    <div className="compact-list">
      {tasks.map((task) => (
        <button key={task.reference} onClick={() => open(task)}>
          <span
            className={`priority-line ${task.priority.toLocaleLowerCase("tr-TR")}`}
          />
          <span>
            <b>
              {task.title ?? task.reference}{task.location ? ` · ${task.location}` : ""}
              {!!task.escalationLevel && !["completed", "cancelled"].includes(task.status) && <span className="task-escalated">{task.escalationLevel >= 2 ? "Yönetime yükseldi" : "Gecikti · sorumluya bildirildi"}</span>}
            </b>
            <small>
              {unitName(snapshot, task.unitCode)} ·{" "}
              {taskSource(task)} · {task.reference}
            </small>
          </span>
          <strong>{statusLabel(task.status)}</strong>
          <em>→</em>
        </button>
      ))}
      {!tasks.length && <div className="empty">Açık görev yok.</div>}
    </div>
  );
}

function AppointmentWorkspace({
  snapshot,
  open,
  create,
}: {
  snapshot: Snapshot;
  open: (reference: string) => void;
  create: () => void;
}) {
  const tickets = snapshot.tickets.filter(
    (ticket) => ticket.unitCode === "RND" || ticket.previousUnitCode === "RND",
  );
  const confirmed = tickets.filter(
    (ticket) => ticket.status === "Çözüldü",
  ).length;
  return (
    <>
      <Hero
        title="Randevu talepleri"
        text="Bu ekran kesin HBYS takvimi göstermez; yalnız kalıcı randevu taleplerini, doğrulama görevini ve sonucunu gösterir."
        button="＋ Randevu talebi"
        onClick={create}
      />
      <section className="stats">
        <Stat value={tickets.length} label="Toplam talep" />
        <Stat
          value={tickets.filter((t) => t.task?.status === "queued").length}
          label="Kuyrukta"
        />
        <Stat
          value={
            tickets.filter(
              (t) =>
                t.task?.status === "accepted" ||
                t.task?.status === "in_progress",
            ).length
          }
          label="İşlemde"
        />
        <Stat value={confirmed} label="Sonuçlanan" />
      </section>
      <div className="legal-note">
        <b>HBYS bağlantı durumu</b>
        <p>
          Canlı slot ve doktor takvimi henüz kurumsal HBYS tarafından
          sağlanmıyor. Bu nedenle ekranda hayalî randevu saati veya doktor adı
          gösterilmez; doğrulanan entegrasyon geldiğinde aynı görev zincirine
          bağlanır.
        </p>
      </div>
      <TicketTable tickets={tickets} open={open} />
    </>
  );
}

function FlowWorkspace({
  snapshot,
  openTicket,
  openCall,
}: {
  snapshot: Snapshot;
  openTicket: (reference: string) => void;
  openCall: (reference: string) => void;
}) {
  const stages = [
    { key: "queued", title: "Kural kontrolü", text: "Kapasite, vardiya ve politika" },
    {
      key: "accepted",
      title: "Hekim kabulü",
      text: "Yetkili hekim kabul etti, kaynak ayrıldı",
    },
    { key: "in_progress", title: "Sistemler arası işlem", text: "Sevk, devir veya birim işi sürüyor" },
    { key: "completed", title: "Sonuçlandı", text: "Kapanış ve denetim izi" },
  ];
  const items = [
    ...snapshot.tickets.map((ticket) => ({
      id: ticket.reference,
      kind: ticket.channel === "Canlı Pilot" ? "Pilot talep" : "Talep",
      title: ticket.subject,
      unitCode: ticket.unitCode,
      owner: ticket.assignedRole,
      priority: ticket.priority,
      status: ticket.task?.status || "queued",
      updatedAt: ticket.updatedAt,
      open: () => openTicket(ticket.reference),
    })),
    ...snapshot.calls.map((call) => ({
      id: call.reference,
      kind: call.reference === snapshot.automation.pilot?.callReference ? "Canlı pilot görüşme" : call.training ? "Eğitim görüşmesi" : "Görüşme",
      title: call.patientAlias,
      unitCode: call.unitCode,
      owner: call.assignedRole,
      priority: call.requiresHuman ? "Acil" : "Normal",
      status:
        call.task?.status ||
        (call.status === "completed" ? "completed" : "queued"),
      updatedAt: call.lastMessageAt,
      open: () => openCall(call.reference),
    })),
  ];
  const overdue = snapshot.tasks.filter(
    (task) =>
      task.dueAt &&
      new Date(task.dueAt).getTime() < new Date(snapshot.generatedAt).getTime() &&
      !["completed", "cancelled", "scheduled"].includes(task.status),
  ).length;
  return (
    <>
      <Hero
        title="Uçtan uca hastane iş akışı"
        text="Kayıt hangi sistemden gelirse gelsin; kapasite bilgisi, yetkili hekim kararı, işlem ve kapanış aynı panoda izlenir."
      />
      <section className="stats">
        <Stat value={items.length} label="Toplam aktif kayıt" />
        <Stat
          value={items.filter((item) => item.status === "queued").length}
          label="Kural kontrolünde"
        />
        <Stat value={overdue} label="Süre riski" />
        <Stat
          value={
            snapshot.approvals.filter(
              (approval) => approval.status === "pending",
            ).length
          }
          label="İnsan onayı"
        />
      </section>
      <div className="flow-board">
        {stages.map((stage) => {
          const stageItems = items.filter((item) => item.status === stage.key);
          return (
            <section key={stage.key} className={`flow-column ${stage.key}`}>
              <header>
                <div>
                  <b>{stage.title}</b>
                  <small>{stage.text}</small>
                </div>
                <span>{stageItems.length}</span>
              </header>
              <div>
                {stageItems.map((item) => (
                  <button key={item.id} onClick={item.open}>
                    <span
                      className={`badge ${item.priority.toLocaleLowerCase("tr-TR")}`}
                    >
                      {item.priority}
                    </span>
                    <small>
                      {item.kind} · {item.id}
                    </small>
                    <b>{item.title}</b>
                    <p>
                      {unitName(snapshot, item.unitCode)} · {item.owner}
                    </p>
                    <time>{formatDateTime(item.updatedAt)}</time>
                  </button>
                ))}
                {!stageItems.length && (
                  <p className="flow-empty">Bu aşamada kayıt yok.</p>
                )}
              </div>
            </section>
          );
        })}
      </div>
      <div className="legal-note">
        <b>Eksiksiz görünürlük kuralı</b>
        <p>
          Kart açıldığında doğrudan kaynak talep veya görüşmeye gider. Kapasite
          kararı değiştiğinde kart hedef hastane ve birimle birlikte yeni aşamaya
          taşınır; kullanıcı kabul düğmesine basmaz ve tarayıcı içi kopya tutulmaz.
        </p>
      </div>
    </>
  );
}

function ApprovalWorkspace({
  snapshot,
  decide,
  openTicket,
  openCall,
  busy,
}: {
  snapshot: Snapshot;
  decide: (reference: string, decision: "approve" | "reject" | "transfer", options?: { note?: string; targetUnitCode?: string }) => void;
  openTicket: (reference: string) => void;
  openCall: (reference: string) => void;
  busy: string;
}) {
  const pending = snapshot.approvals.filter(
    (approval) => approval.status === "pending",
  );
  const [confirmReject, setConfirmReject] = useState("");
  const [rejectNotes, setRejectNotes] = useState<Record<string, string>>({});
  const [transferUnits, setTransferUnits] = useState<Record<string, string>>({});
  // Sunucu da aynı kuralı uygular; burada yalnız yetkisiz rolde düğmeler gizlenir.
  const canDecide = ["operations_manager", "unit_manager", "clinician"].includes(
    snapshot.identity.role,
  );
  const decided = snapshot.approvals.filter(
    (approval) => approval.status !== "pending",
  );
  const openRelated = (approval: Approval) =>
    approval.ticketReference
      ? openTicket(approval.ticketReference)
      : approval.callReference
        ? openCall(approval.callReference)
        : softGo(approval.approvalType === "absence_reschedule" ? "/access" : "/approvals");
  return (
    <>
      <Hero
        title="İnsan onayı ve güvenli devir kapıları"
        text="Klinik, acil ve hassas işlemler otomasyon tarafından sonuçlandırılmaz; yetkili kişi kararı kalıcı kayda işler."
      />
      <section className="stats">
        <Stat value={pending.length} label="Karar bekliyor" />
        <Stat
          value={decided.filter((item) => item.status === "approved").length}
          label="Onaylandı"
        />
        <Stat
          value={decided.filter((item) => item.status === "rejected").length}
          label="Reddedildi"
        />
        <Stat
          value={snapshot.units.filter((unit) => unit.queue > 0).length}
          label="Aktif birim kuyruğu"
        />
      </section>
      <section className="panel approval-list">
        <div className="panel-head">
          <div>
            <h3>Bekleyen kararlar</h3>
            <p>
              Her karar ilgili görev, görüşme/talep ve denetim izini birlikte
              günceller.
            </p>
          </div>
        </div>
        {pending.map((approval) => (
          <article key={approval.reference}>
            <span className="approval-icon">!</span>
            <div>
              <small>
                {approval.reference} · {approvalLabel(approval.approvalType)}
              </small>
              <b>{unitName(snapshot, approval.unitCode)}</b>
              <p>
                {approval.ticketReference || approval.callReference || (approval.approvalType === "absence_reschedule" ? "Hekim yokluğu planı" : "Onay")} ·{" "}
                {formatDateTime(approval.createdAt)}
              </p>
            </div>
            <button className="secondary" onClick={() => openRelated(approval)}>
              Kaydı aç
            </button>
            {canDecide ? (
              <>
                {confirmReject === approval.reference ? (
                  <span className="inline-confirm" role="group" aria-label="Reddetme onayı">
                    <input
                      type="text"
                      aria-label="Ret gerekçesi"
                      placeholder="Ret gerekçesi yazın"
                      value={rejectNotes[approval.reference] ?? ""}
                      onChange={(e) => setRejectNotes((p) => ({ ...p, [approval.reference]: e.target.value }))}
                    />
                    <button
                      className="danger"
                      disabled={Boolean(busy) || (rejectNotes[approval.reference] ?? "").trim().length < 2}
                      onClick={() => {
                        const note = (rejectNotes[approval.reference] ?? "").trim();
                        setConfirmReject("");
                        decide(approval.reference, "reject", { note });
                      }}
                    >
                      Evet, reddet
                    </button>
                    <button type="button" className="secondary" onClick={() => setConfirmReject("")}>Vazgeç</button>
                  </span>
                ) : (
                  <button
                    disabled={Boolean(busy)}
                    onClick={() => setConfirmReject(approval.reference)}
                  >
                    Reddet
                  </button>
                )}
                <select
                  aria-label="Sonraki birime aktar"
                  value={transferUnits[approval.reference] ?? ""}
                  onChange={(e) => setTransferUnits((p) => ({ ...p, [approval.reference]: e.target.value }))}
                >
                  <option value="">Sonraki birime aktar…</option>
                  {snapshot.units
                    .filter((u) => u.code !== approval.unitCode)
                    .map((u) => (
                      <option key={u.code} value={u.code}>
                        {u.name} ({u.code})
                      </option>
                    ))}
                </select>
                {transferUnits[approval.reference] && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={Boolean(busy)}
                    onClick={() =>
                      decide(approval.reference, "transfer", {
                        targetUnitCode: transferUnits[approval.reference],
                        note: rejectNotes[approval.reference]?.trim() || "Bir sonraki birime aktarıldı.",
                      })
                    }
                  >
                    Aktar
                  </button>
                )}
                <button
                  className="primary"
                  disabled={Boolean(busy)}
                  onClick={() => decide(approval.reference, "approve")}
                >
                  {busy === `${approval.reference}:approve`
                    ? "İşleniyor…"
                    : "Onayla"}
                </button>
              </>
            ) : (
              <small>Karar yetkisi: operasyon/birim yöneticisi veya klinik rol</small>
            )}
          </article>
        ))}
        {!pending.length && (
          <div className="empty">Bekleyen insan onayı yok.</div>
        )}
      </section>
      {decided.length > 0 && (
        <section className="panel approval-history">
          <div className="panel-head">
            <div>
              <h3>Son kararlar</h3>
              <p>Yetki kapsamındaki karar geçmişi</p>
            </div>
          </div>
          {decided.slice(0, 20).map((approval) => (
            <button
              key={approval.reference}
              onClick={() => openRelated(approval)}
            >
              <span className={`state-pill ${approval.status}`}>
                {approval.status === "approved" ? "Onaylandı" : "Reddedildi"}
              </span>
              <b>{approval.reference}</b>
              <small>
                {unitName(snapshot, approval.unitCode)} ·{" "}
                {approval.ticketReference || approval.callReference}
              </small>
              <em>→</em>
            </button>
          ))}
        </section>
      )}
    </>
  );
}

function CallsWorkspace({
  snapshot,
  selected,
  open,
  create,
  sendMessage,
  act,
  busy,
}: {
  snapshot: Snapshot;
  selected?: Call;
  act: (reference:string, action:string, targetUnitCode?:string) => Promise<void>;
  open: (reference: string) => void;
  create: () => void;
  sendMessage: (
    reference: string,
    speakerType: "caller" | "agent" | "clinician",
    message: string,
    staffUrgent?: boolean,
  ) => Promise<void>;
  busy: string;
}) {
  const activePilotReference = snapshot.automation.pilot?.callReference;
  const [targetUnit, setTargetUnit] = useState("");
  const [speaker, setSpeaker] = useState<"caller" | "agent" | "clinician">(
    "agent",
  );
  const [draft, setDraft] = useState("");
  const [urgent, setUrgent] = useState(false);
  async function submitMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || draft.trim().length < 2) return;
    await sendMessage(selected.reference, speaker, draft.trim(), urgent);
    setDraft("");
    setUrgent(false);
  }
  return (
    <>
      <Hero
        title="Çağrı ve konuşma çalışma masası"
        text={snapshot.features?.demo
          ? "Gerçek santral olayları bağlandığında otomatik açılır; eğitim modunda kimliksiz pilot görüşme de sunucuda adım adım ilerler."
          : "İmzalı santral entegrasyonundan veya elle kaydedilen çağrılar burada açılır; ekran 5 saniyede bir yenilenir."}
        button="☎ Gelen çağrı kaydı"
        onClick={create}
      />
      {snapshot.features?.demo && snapshot.automation.pilot ? (
        <div className="integration-strip">
          <span className="pulse" />
          <div>
            <b>Eğitim modu: kimliksiz pilot görüşme akıyor</b>
            <p>
              Pilot ilerlemesi otomasyonun etkinliğine bağlıdır. Pilot kayıtlar “GERÇEK HASTA DEĞİL” etiketiyle gerçek çağrılardan ayrılır.
            </p>
          </div>
        </div>
      ) : (
        <div className="integration-strip">
          <div>
            <b>Gerçek çağrı kaynağı: imzalı santral entegrasyonu</b>
            <p>
              Santral bağlı değilse yeni çağrılar “Gelen çağrı kaydı” ile elle açılır. Ekran 5 saniyede bir yenilenir.
            </p>
          </div>
        </div>
      )}
      <div className="call-layout">
        <section className="panel call-list">
          <div className="panel-head">
            <div>
              <h3>Görüşme oturumları</h3>
              <p>Kalıcı sunucu kaydı · otomatik yenilenir</p>
            </div>
            <div className="call-live-counts">
              <span className="live"><i /> {snapshot.calls.filter((call) => ["ringing", "active", "human_handoff"].includes(call.status) && !call.training).length} GERÇEK</span>
              <span className="live pilot"><i /> {snapshot.calls.filter((call) => ["ringing", "active", "human_handoff"].includes(call.status) && call.training).length} PİLOT</span>
            </div>
          </div>
          {snapshot.calls.map((call) => (
            <button
              key={call.reference}
              className={selected?.reference === call.reference ? "active" : ""}
              onClick={() => open(call.reference)}
            >
              <span className="call-avatar">☎</span>
              <span>
                <b>{call.patientAlias}</b>
                <small>
                  {call.reference} · {unitName(snapshot, call.unitCode)} ·{" "}
                  {formatTime(call.lastMessageAt)}
                </small>
              </span>
              <em>{call.reference === activePilotReference ? "PİLOT CANLI" : call.training ? "EĞİTİM" : callStatus(call.status)}</em>
            </button>
          ))}
          {!snapshot.calls.length && (
            <div className="empty">Henüz görüşme oturumu yok.</div>
          )}
        </section>
        {selected ? (
          <section className="panel transcript">
            <div className="panel-head">
              <div>
                <h3>
                  {selected.reference} · {selected.patientAlias}
                </h3>
                <p>
                  {selected.source} · {unitName(snapshot, selected.unitCode)} ·{" "}
                  {selected.assignedRole}
                </p>
              </div>
              <span className={`state-pill ${selected.status}`}>
                {selected.training
                  ? "EĞİTİM VERİSİ"
                  : callStatus(selected.status)}
              </span>
            </div>
            {selected.training && (
              <div className="training-banner">
                <b>{selected.reference === activePilotReference ? "Kimliksiz canlı pilot senaryo" : "Kimliksiz eğitim kaydı"}</b>
                <span>Sunucuya kalıcı kaydedilir; gerçek hasta veya gerçek santral çağrısı değildir.</span>
              </div>
            )}
            <div className="summary-box">
              <b>Yapılandırılmış görüşme özeti</b>
              <p>
                {selected.status === "completed" && (!selected.summary || selected.summary.startsWith("Görüşme sürüyor")) ? "Görüşme sonuçlandırıldı. Görevli notları ve kapanış kaydı aşağıdaki konuşma geçmişindedir." : selected.summary ||
                  "Görüşme sürüyor; görevli doğrulaması sonrası özet oluşacak."}
              </p>
              <small>
                Kural tabanlı özet klinik karar değildir; insan doğrulaması olmadan sonuç
                kaydına dönüşmez.
              </small>
            </div>
            <div className="call-ownership">
              <span>
                <small>GÖREV</small>
                <b>{selected.task?.reference || "Görev hazırlanıyor"}</b>
              </span>
              <span>
                <small>ATAMA</small>
                <b>
                  {selected.task?.acceptedBy
                    ? maskActor(selected.task.acceptedBy)
                    : "Kural motoru değerlendiriyor"}
                </b>
              </span>
              <span>
                <small>DURUM</small>
                <b>{statusLabel(selected.task?.status)}</b>
              </span>
              <div className="auto-owner-chip"><i /> {selected.task?.acceptedBy?.includes("@") ? "GÖREVLİ" : "KURAL MOTORU"}</div>
            </div>
            {!selected.training && selected.status !== "completed" && ["operations_manager","unit_manager","clinician","call_agent"].includes(snapshot.identity.role) && <div className="call-action-bar">
              <button disabled={Boolean(busy) || Boolean(selected.task?.acceptedBy)} onClick={() => void act(selected.reference,"CALL_ACCEPTED")}>Görevi üstlen</button>
              <button disabled={Boolean(busy) || selected.task?.status === "in_progress"} onClick={() => void act(selected.reference,"CALL_STARTED")}>İşleme al</button>
              <button disabled={Boolean(busy)} onClick={() => void act(selected.reference,"CALLBACK_TASK")}>Geri arama görevi aç</button>
              <label>Aktarılacak birim *<select value={targetUnit} onChange={e => setTargetUnit(e.target.value)}><option value="">Birim seçin</option>{snapshot.units.filter(u => u.code !== selected.unitCode).map(u => <option key={u.code} value={u.code}>{u.name}</option>)}</select></label>
              <button disabled={Boolean(busy) || !targetUnit} onClick={() => void act(selected.reference,"UNIT_TRANSFER",targetUnit)}>Birime aktar</button>
              <button disabled={Boolean(busy)} onClick={() => void act(selected.reference,"CALL_COMPLETED")}>Sonuçlandır</button>
            </div>}
            <p className="sm-muted">Son 100 konuşma satırı gösterilir. Önceki satırlar kalıcı kayıtta korunur.</p>
            <div className="messages" aria-live="polite">
              {selected.messages.map((message) => (
                <div
                  key={message.id}
                  className={`message ${message.speakerType}`}
                >
                  <div className="message-meta">
                    <b>{message.speakerLabel === "AI güvenlik yardımcısı" ? "Kural tabanlı güvenlik kontrolü" : message.speakerLabel}</b>
                    <time>{formatTime(message.createdAt)}</time>
                  </div>
                  <p>{message.message}</p>
                  {message.redacted && <small>Hassas alanlar maskelendi</small>}
                </div>
              ))}
            </div>
            {!selected.training && selected.status !== "completed" && (
              <form className="message-composer" onSubmit={submitMessage}>
                <div>
                  <label htmlFor="speaker-type">Konuşan</label>
                  <select
                    id="speaker-type"
                    value={speaker}
                    onChange={(event) =>
                      setSpeaker(
                        event.target.value as "caller" | "agent" | "clinician",
                      )
                    }
                  >
                    <option value="agent">Çağrı görevlisi</option>
                    <option value="caller">Arayanın ifadesi</option>
                    <option value="clinician">Klinik personel</option>
                  </select>
                </div>
                <textarea
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  minLength={2}
                  maxLength={2000}
                  required
                  placeholder="Görüşmede söylenen yeni cümleyi yazın; kaydedildiği anda tüm yetkili birim ekranlarında görünür…"
                />
                <label className="check-line">
                  <input type="checkbox" checked={urgent} onChange={(event) => setUrgent(event.target.checked)} /> Acil: görevli devri aç
                </label>
                <button className="primary" disabled={Boolean(busy)}>
                  {busy === `${selected.reference}:message`
                    ? "Ekleniyor…"
                    : "Konuşmaya ekle"}
                </button>
              </form>
            )}
            <div className="call-route">
              <span className="auto-route-icon">⇢</span>
              <div>
                <small>OTOMATİK HEDEF VE DURUM</small>
                <b>{unitName(snapshot, selected.unitCode)} · {selected.assignedRole}</b>
                <p>Kapasite ve iş kuralı sonucu sunucuda değiştiğinde bu görüşme kullanıcı aktarımı olmadan hedef çalışma masasına taşınır.</p>
              </div>
              <span className={`state-pill ${selected.task?.status || "queued"}`}>{statusLabel(selected.task?.status)}</span>
            </div>
          </section>
        ) : (
          <section className="panel empty-state">
            <b>Bir görüşme seçin</b>
            <p>
              Konuşma, görev, yönlendirme ve insan devri aynı ekranda açılır.
            </p>
          </section>
        )}
      </div>
    </>
  );
}


function AutomationWorkspace({
  snapshot,
  security,
  openRecord,
}: {
  snapshot: Snapshot;
  security: SecurityStatus | null;
  openRecord: (reference: string) => void;
}) {
  const pilot = snapshot.automation.pilot;
  const control = snapshot.automation.controlTower;
  const agentRunning = snapshot.automation.agent.state === "running" && snapshot.automation.agent.lastCycleStatus !== "failed";
  const agentDegraded = snapshot.automation.agent.state === "degraded";
  const rules = [
    "Sistem talebi → kapasite + vardiya + blokaj kontrolü",
    "Kaynak uygunsa → ön kabul önerisi; kesin kabul koordinatörde",
    "Kaynak yoksa → gerekçeli öneri + alternatif kampüs listesi",
    "Alternatif varsa → yönlendirme önerisi; kararı insan verir",
    "Kabul → transport + hedef birim + devir takibi",
    "Acil sinyal → normal akışı durdur → insan devri",
    "Santral olayı → HMAC + replay kontrolü",
    "Başarısız iş → jitter retry → dead-letter",
    "Her yazma → hash zincirli audit",
    "Yetki dışı istek → engelle → güvenlik olayı",
  ];
  return (
    <>
      <Hero
        title="Otomasyon"
        text="Sistem işleri doğru birime taşır, süreleri izler ve hatırlatır. Klinik ve kabul/ret kararları her zaman yetkili personeldedir. Gerekirse tek tuşla durdurabilirsiniz."
      />
      <AutomationControls />
      {control && (
        <section className="control-live-card" aria-live="polite">
          <div className="pilot-live-head">
            <span className="live"><i /> SİSTEMLER ARASI CANLI</span>
            <small>{control.disclosure} · {control.engine}</small>
          </div>
          <div className="pilot-live-main">
            <div>
              <small>ŞU ANKİ OTOMATİK KARAR DÖNGÜSÜ</small>
              <h3>{control.sourceFacilityCode} → {facilityName(snapshot, control.targetFacilityCode)} · {unitName(snapshot, control.unitCode)}</h3>
              <p>{control.stepLabel}</p>
            </div>
            <button className="primary" onClick={() => openRecord(control.ticketReference)}>Karar kaydını aç →</button>
          </div>
          <div className="pilot-progress" aria-label={`Kapasite akış adımı ${control.step + 1}/${control.totalSteps}`}>
            <progress max={control.totalSteps} value={control.step + 1} aria-label={`Kapasite ilerlemesi ${control.step + 1}/${control.totalSteps}`} />
          </div>
          <div className="pilot-live-meta">
            <span><b>{control.transferReference}</b><small>sevk kaydı</small></span>
            <span><b>{snapshot.capacitySummary.available}</b><small>uygun kaynak</small></span>
            <span><b>{snapshot.capacitySummary.autoAccepted}/{snapshot.capacitySummary.autoRejected}</b><small>kabul / ret</small></span>
            <span><b>{formatTime(control.nextStepAt)}</b><small>sonraki adım</small></span>
          </div>
        </section>
      )}
      {pilot && (
        <section className="pilot-live-card" aria-live="polite">
          <div className="pilot-live-head">
            <span className="live"><i /> PİLOT CANLI</span>
            <small>{pilot.disclosure} · {pilot.engine}</small>
          </div>
          <div className="pilot-live-main">
            <div>
              <small>ŞU AN ÇALIŞAN SENARYO</small>
              <h3>{pilot.scenarioTitle}</h3>
              <p>{pilot.stepLabel}</p>
            </div>
            <button className="primary" onClick={() => openRecord(pilot.callReference)}>
              Canlı görüşmeyi aç →
            </button>
          </div>
          <div className="pilot-progress" aria-label={`Pilot akış adımı ${pilot.step + 1}/${pilot.totalSteps}`}>
            <progress max={pilot.totalSteps} value={pilot.step + 1} aria-label={`Pilot ilerlemesi ${pilot.step + 1}/${pilot.totalSteps}`} />
          </div>
          <div className="pilot-live-meta">
            <span><b>{pilot.runReference}</b><small>çalıştırma</small></span>
            <span><b>{unitName(snapshot, pilot.unitCode)}</b><small>hedef birim</small></span>
            <span><b>{pilot.step + 1}/{pilot.totalSteps}</b><small>canlı adım</small></span>
            <span><b>{formatTime(pilot.nextStepAt)}</b><small>sonraki olay</small></span>
          </div>
        </section>
      )}
      <div className="engine-status">
        <div className="engine-main">
          <span className={agentRunning ? "pulse" : "pulse waiting"} />
          <div>
            <b>{agentRunning ? "Otomasyon ajanı çalışıyor" : agentDegraded ? "Otomasyon ajanının son turu başarısız" : "Otomasyon ajanı zamanlayıcı bağlantısı bekliyor"}</b>
            <small>
              {snapshot.automation.agent.lastRunAt
                ? `Son ajan turu ${formatTime(snapshot.automation.agent.lastRunAt)} · ${cycleStatusLabel(snapshot.automation.agent.lastCycleStatus)} · son başarılı ${formatTime(snapshot.automation.agent.lastSuccessfulRunAt)}`
                : "Henüz doğrulanmış ajan çalıştırması yok"}
            </small>
          </div>
          <span className={`continuous-badge ${agentRunning ? "" : "waiting"}`}><i /> {agentRunning ? "ZAMANLAYICIYLA AKTİF" : "ZAMANLAYICI BAĞLANTISI BEKLİYOR"}</span>
        </div>
        <Stat value={snapshot.jobs.queued} label="Kuyrukta" />
        <Stat value={snapshot.jobs.completed} label="Harici kabul edilen" />
        <Stat value={snapshot.jobs.localCompleted} label="Yalnız yerel kayıt" />
        <Stat value={snapshot.jobs.deadLetter} label="Karantina" />
      </div>
      {snapshot.features?.ai && (
        <section className="panel ai-suggestion" aria-labelledby="ai-suggestion-title">
          <div className="panel-head"><div><h3 id="ai-suggestion-title">Yapay zekâ önerisi (onay gerektirir)</h3><p>Yalnız birim bazlı toplam sayılardan üretilir; hasta adı veya serbest metin gönderilmez. Öneri hiçbir işlemi kendiliğinden yapmaz; en fazla 15 dakikada bir güncellenir.</p></div></div>
          {snapshot.aiSuggestion
            ? <><p className="ai-suggestion-text">{snapshot.aiSuggestion.text}</p><small>Üretildi: {formatTime(snapshot.aiSuggestion.createdAt)} · Uygulamadan önce sorumlu yönetici değerlendirmelidir.</small></>
            : <p>Henüz öneri yok. Zamanlanmış otomasyon turu çalıştığında ilk öneri burada görünür.</p>}
        </section>
      )}
      <div className="automation-layout">
        <section className="panel rule-cards">
          <div className="panel-head">
            <div>
              <h3>Teknik ayrıntılar</h3>
              <p>Her kart kalıcı bir kayda bağlıdır; yapılan işlem geçmişte görünür.</p>
            </div>
          </div>
          <details><summary>İşleyiş kurallarını göster</summary>
          {rules.map((rule, index) => (
            <div key={rule}>
              <span>{String(index + 1).padStart(2, "0")}</span>
              <div>
                <b>{rule}</b>
                <small>Sunucu kontrolü · denetim izi zorunlu</small>
              </div>
              <i>KURAL</i>
            </div>
          ))}
          </details>
        </section>
        <LiveFeed events={snapshot.events} openRecord={openRecord} />
      </div>
      <section className="panel connector-panel">
        <div className="panel-head">
          <div>
            <h3>Otomasyon ve entegrasyon motorları</h3>
            <p>Bağlı, hazır ve yapılandırılmamış durumlar birbirinden ayrılır.</p>
          </div>
          <Link className="secondary button-link" href="/integrations/klinorbis-n8n-workflows.json" download>
            n8n akış paketini indir
          </Link>
        </div>
        <div className="connector-grid">
          {snapshot.automation.connectors.map((connector) => (
            <article key={connector.id}>
              <span className={`connector-state ${connector.state}`}>{connector.truthLabel}</span>
              <small>{connector.provider}</small>
              <b>{connector.name}</b>
              <p>{connector.detail}</p>
            </article>
          ))}
        </div>
      </section>
      <div className="legal-note">
        <b>Gerçek bağlantı sınırı</b>
        <p>
          {security?.controls.signedWebhooks
            ? "İmzalı webhook güvenliği etkin; kurum santrali henüz olay göndermiyor."
            : "Webhook anahtarı yapılandırma kontrolü bekliyor."}{" "}
          Kimliksiz pilot görüşmeler canlılık ve uçtan uca davranışı göstermek için sunucuya gerçekten kaydedilir; gerçek santral veya n8n bağlantısı olarak sunulmaz.
        </p>
      </div>
    </>
  );
}
function LiveFeed({ events, openRecord }: { events: Event[]; openRecord: (reference: string) => void }) {
  return (
    <section className="panel live-panel">
      <div className="panel-head">
        <div>
          <h3>Otomasyon olay akışı</h3>
          <p>Sistemin yaptığı her otomatik adım; eğitim kayıtları ayrıca etiketlenir.</p>
        </div>
        <span className="live">
          <i /> CANLI
        </span>
      </div>
      <div className="timeline">
        {events.slice(0, 15).map((event) => {
          const canOpen = /^(CAG|TRN|TLP|PLT|S2S)-/.test(event.ticketReference);
          return (
          <button className="event" key={event.id} disabled={!canOpen} onClick={() => canOpen && openRecord(event.ticketReference)}>
            <span className={`event-icon ${event.eventType === "pilot" ? "amber" : "green"}`}>
              {event.eventType === "pilot" ? "P" : "✓"}
            </span>
            <div>
              <b>{event.rule} {event.eventType === "pilot" && <em>PİLOT</em>}</b>
              <p>
                {event.ticketReference} · {event.outcome}
              </p>
              <small>
                {formatTime(event.createdAt)} · {event.unitCode || "Sistem"}
              </small>
            </div>
            <span className="event-open">→</span>
          </button>
          );
        })}
        {!events.length && <div className="empty">Henüz sunucu olayı yok.</div>}
      </div>
    </section>
  );
}

function CapacityWorkspace({
  snapshot,
  openUnit,
  openTicket,
  decideTransfer,
}: {
  snapshot: Snapshot;
  openUnit: (code: string) => void;
  openTicket: (reference: string) => void;
  decideTransfer: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [facilityFilter, setFacilityFilter] = useState("ALL");
  const capacity = facilityFilter === "ALL" ? snapshot.capacity : snapshot.capacity.filter((row) => row.facilityCode === facilityFilter);
  const transfers = (facilityFilter === "ALL"
    ? snapshot.transfers
    : snapshot.transfers.filter((row) => row.targetFacilityCode === facilityFilter)
  ).slice(0, 30);
  const visibleTotal = capacity.reduce((sum, row) => sum + row.total, 0);
  const visibleOccupied = capacity.reduce((sum, row) => sum + row.occupied, 0);
  const visibleAvailable = capacity.reduce((sum, row) => sum + row.available, 0);
  const visibleDischarge = capacity.reduce((sum, row) => sum + row.dischargeForecast, 0);
  const openTransfer = (transfer: Transfer) => {
    if (transfer.ticketReference) openTicket(transfer.ticketReference);
    else openUnit(transfer.requestedUnitCode);
  };
  return (
    <>
      <Hero
        title="Hastane ağı kapasite ve otomatik sevk komuta merkezi"
        text="Her hastanenin personelli kapasitesi, dolu/rezerve/bloke kaynakları, taburculuk tahmini ve sistemler arası kabul kararı aynı canlı matriste görünür."
      />
      <section className="stats">
        <Stat value={visibleAvailable} label="Güvenli kullanılabilir kaynak" />
        <Stat value={visibleOccupied} label="Dolu / kullanımda" sub={`${visibleTotal} toplam tanımlı kaynak`} />
        <Stat value={visibleDischarge} label="Beklenen taburculuk" />
        <Stat value={transfers.filter((row) => !["completed", "rejected"].includes(row.status)).length} label="Açık sevk / transfer" />
        <Stat value={transfers.filter((row) => ["accepted", "scheduled", "transport_assigned", "in_transit", "completed"].includes(row.status)).length} label="Hekim kabulü" />
        <Stat value={transfers.filter((row) => row.status === "rejected").length} label="Gerekçeli ret (hekim)" />
        <Stat value={transfers.filter((row) => ["received", "checking"].includes(row.status)).length} label="Kural kontrolünde" />
        <Stat value={snapshot.shifts.filter((shift) => shift.status === "active" && (facilityFilter === "ALL" || shift.facilityCode === facilityFilter)).length} label="Aktif vardiya ekibi" />
      </section>
      <section className="facility-network" aria-label="Hastane filtresi">
        <button className={facilityFilter === "ALL" ? "active" : ""} onClick={() => setFacilityFilter("ALL")}>
          <small>AĞ KAPSAMI</small><b>Tüm hastaneler</b><span>{snapshot.facilities.length} kampüs · {snapshot.capacity.length} kaynak satırı</span>
        </button>
        {snapshot.facilities.map((facility) => {
          const rows = snapshot.capacity.filter((row) => row.facilityCode === facility.code);
          const available = rows.reduce((sum, row) => sum + row.available, 0);
          const discharge = rows.reduce((sum, row) => sum + row.dischargeForecast, 0);
          return (
            <button key={facility.code} className={facilityFilter === facility.code ? "active" : ""} onClick={() => setFacilityFilter(facility.code)}>
              <small>{facility.code} · {facility.city}</small><b>{facility.name}</b><span>{available} uygun · {discharge} taburculuk tahmini</span>
            </button>
          );
        })}
      </section>
      <div className="capacity-command-grid">
        <section className="panel capacity-matrix">
          <div className="panel-head"><div><h3>Canlı kaynak matrisi</h3><p>Bir satıra dokununca ilgili birimin çalışma masası açılır.</p></div><span className="live"><i /> SON EŞİTLEME</span></div>
          <div className="capacity-head"><span>HASTANE / BİRİM</span><span>KAYNAK</span><span>DOLU</span><span>REZ.</span><span>BLOKE</span><span>UYGUN</span><span>TAHMİN</span><span>DURUM</span></div>
          {capacity.map((row) => (
            <button key={`${row.facilityCode}-${row.unitCode}-${row.resourceCode}`} onClick={() => openUnit(row.unitCode)}>
              <span><b>{row.facilityCode} · {row.unitCode}</b><small>{facilityName(snapshot, row.facilityCode)}</small></span>
              <span><b>{row.resourceLabel}</b><small>{row.staffed}/{row.total} personelli</small></span>
              <strong>{row.occupied}</strong><strong>{row.reserved}</strong><strong>{row.blocked + row.cleaning}</strong><strong className={row.available === 0 ? "danger-value" : "success-value"}>{row.available}</strong><strong>{row.dischargeForecast}</strong>
              <em className={`capacity-state ${capacityStatus(row)}`}>{capacityStatusLabel(row)}</em>
            </button>
          ))}
          {!capacity.length && <div className="empty"><b>Kapasite verisi henüz yok</b><p>Bu kapsamda kaynak kaydı alınmadı. Sıfır değeri hastanenin dolu olduğunu göstermez. Gerçek kapasite için kurumun kaynak entegrasyonu ve personelli kapasite tanımları tamamlanmalıdır.</p><Link href="/demo">Kurgusal kapasite akışını demo üzerinden dene →</Link></div>}
        </section>
        <section className="panel transfer-decisions">
          <div className="panel-head"><div><h3>Transfer kararları</h3><p>Kabul veya ret yalnız yetkili hekim tarafından verilir; sistem kapasite bilgisini gösterir.</p></div><span>{transfers.length}</span></div>
          {transfers.map((transfer) => (
            <button key={transfer.reference} onClick={() => openTransfer(transfer)}>
              <span className={`decision-mark ${transfer.status}`}>{transferStatusIcon(transfer.status)}</span>
              <span><small>{transfer.reference} · {transfer.sourceFacilityCode} → {transfer.targetFacilityCode}</small><b>{transfer.resourceLabel} · {unitName(snapshot, transfer.requestedUnitCode)}</b><p>{transfer.decisionDetail || "Kapasite, vardiya ve blokaj kontrolü sürüyor."}</p></span>
              <span><em className={`state-pill ${transfer.status}`}>{transferStatus(transfer.status)}</em><time>{formatTime(transfer.updatedAt)}</time></span>
            </button>
          ))}
          {!transfers.length && <div className="empty">Yetki kapsamınızda sevk kaydı yok.</div>}
          {transfers.filter((t) => t.status === "awaiting_decision").map((t) => <TransferDecision key={"d" + t.reference} reference={t.reference} decide={decideTransfer} />)}
        </section>
      </div>
      <div className="legal-note">
        <b>Veri gerçeği ve klinik sınır</b>
        <p>{snapshot.features?.demo ? "Eğitim modu etkin; kurgusal kapasite kayıtları gerçek kurum verisinden ayrı değerlendirilmelidir." : "Canlı mod: yalnız sunucuda kayıtlı kaynaklar gösterilir. Kurum entegrasyonu doğrulanmadan HBYS/RTLS bağlantısı veya güncel fiziksel kapasite varsayılmamalıdır."} Motor yalnız operasyonel kaynak ön kabulü, ret ve alternatif kampüs kararı verir. Teşhis, tedavi veya klinik uygunluk kararı üretmez.</p>
      </div>
    </>
  );
}

function IntegrationWorkspace({
  snapshot,
  openAutomation,
  openCapacity,
  openCalls,
  openAppointments,
}: {
  snapshot: Snapshot;
  openAutomation: () => void;
  openCapacity: () => void;
  openCalls: () => void;
  openAppointments: () => void;
}) {
  return (
    <>
      <Hero
        title="Entegrasyon sağlığı ve bağlantı gerçeği"
        text="Her dış sistem için gerçekten bağlı, yalnız adaptörü hazır veya henüz yapılandırılmamış durumu ayrı gösterilir."
      />
      <section className="stats">
        <Stat value={snapshot.automation.connectors.filter((item) => item.state === "active" || item.state === "connected").length} label="Canlı bağlantı" />
        <Stat value={snapshot.automation.connectors.filter((item) => item.state === "adapter_ready").length} label="Adaptörü hazır" />
        <Stat value={snapshot.automation.connectors.filter((item) => item.state === "not_configured").length} label="Bağlantı bekliyor" />
        <Stat value={snapshot.jobs.deadLetter} label="Hata karantinası" />
      </section>
      <div className="integration-grid">
        {snapshot.automation.connectors.map((connector) => (
          <article className="panel" key={connector.id}>
            <div className="integration-card-head">
              <span className={`connector-state ${connector.state}`}>{connector.truthLabel}</span>
              <small>{connector.provider}</small>
            </div>
            <h3>{connector.name}</h3>
            <p>{connector.detail}</p>
            {connector.id === "klinorbis-worker" && <button onClick={openAutomation}>Canlı çalıştırmaları aç →</button>}
            {connector.id === "capacity-orchestrator" && <button onClick={openCapacity}>Kapasite planını aç →</button>}
            {connector.id === "n8n-self-hosted" && (
              <Link className="button-link" href="/integrations/klinorbis-n8n-workflows.json" download>Entegrasyon akış dosyasını indir →</Link>
            )}
            {connector.id === "hospital-pbx" && <button onClick={openCalls}>Çağrı alıcı ekranını aç →</button>}
            {connector.id === "hbys" && <button onClick={openAppointments}>Randevu doğrulama ekranını aç →</button>}
          </article>
        ))}
      </div>
      <section className="panel integration-contract">
        <div className="panel-head"><div><h3>Kurum sistemleriyle güvenli bağlantı</h3><p>İş kuralları Klinorbis’te kalır; entegrasyon katmanı (n8n) yalnız kurum sistemleriyle mesaj taşır.</p></div></div>
        <ol>
          <li><b>Olay:</b><span>Klinorbis dışarıya yalnız kimlik içermeyen olay bilgisini gönderir; kurumun kendi sunucusundaki entegrasyon katmanına iletilir.</span></li>
          <li><b>İmza:</b><span>Her callback HMAC-SHA256, olay kimliği ve beş dakikalık replay penceresiyle doğrulanır.</span></li>
          <li><b>Tekrar koruması:</b><span>Aynı olay kimliği ikinci kez işlem üretmez.</span></li>
          <li><b>İnsan kapısı:</b><span>Klinik, acil, veri aktarımı ve hak doğuran işlem insan kararı olmadan tamamlanmaz.</span></li>
          <li><b>Hata:</b><span>Retry bittiğinde iş karantinaya alınır; başarılı gibi gösterilmez.</span></li>
        </ol>
      </section>
    </>
  );
}

function UnitsWorkspace({
  snapshot,
  open,
}: {
  snapshot: Snapshot;
  open: (code: string) => void;
}) {
  // Tasarım bulgusu (14 Kasım): telefonda sayfa ~42.000 px idi. Arama + yoğun birim önce + telefonda kısa kart.
  const [unitQuery, setUnitQuery] = useState("");
  const q = unitQuery.toLocaleLowerCase("tr-TR").trim();
  const units = snapshot.units
    .filter((unit) => !q || `${unit.code} ${unit.name} ${unit.scope}`.toLocaleLowerCase("tr-TR").includes(q))
    .sort((a, b) => b.queue - a.queue || a.name.localeCompare(b.name, "tr"));
  return (
    <>
      <Hero
        title="Birim çalışma masaları"
        text={`${snapshot.units.length} yetkili birim; sayaçlar statik değil, açık görevlerden hesaplanır.`}
      />
      <div className="unit-search"><input aria-label="Birim ara" value={unitQuery} onChange={(event) => setUnitQuery(event.target.value)} placeholder="Birim adı veya kodu ara…" /><span>{units.length} birim · açık görevi çok olan önce</span></div>
      <div className="unit-grid unit-grid-compact">
        {units.map((unit) => (
          <article key={unit.code}>
            <div className="unit-top">
              <span className={`unit-code ${unit.kind}`}>{unit.code}</span>
              <i>{unit.queue} açık görev</i>
            </div>
            <h3>{unit.name}</h3>
            <p>{unit.scope}</p>
            <div className="unit-metrics">
              <span>
                <b>{unit.queue}</b>
                <small>gerçek kuyruk</small>
              </span>
              <span>
                <b>{unit.slaMinutes} dk</b>
                <small>SLA hedefi</small>
              </span>
              <span>
                <b>
                  {snapshot.capacity.filter((row) => row.unitCode === unit.code).reduce((sum, row) => sum + row.available, 0)}
                </b>
                <small>uygun kaynak</small>
              </span>
              <span>
                <b>{snapshot.shifts.filter((shift) => shift.unitCode === unit.code && shift.status === "active").length}</b>
                <small>aktif vardiya</small>
              </span>
            </div>
            <div className="visibility">
              <b>Hedef görev sahibi</b>
              <small>{unit.assignedRole}</small>
            </div>
            <button onClick={() => open(unit.code)}>Birim akışını aç →</button>
          </article>
        ))}
      </div>
    </>
  );
}
function UnitWorkspace({
  snapshot,
  unit,
  openTicket,
  openCall,
  back,
}: {
  snapshot: Snapshot;
  unit: Unit;
  openTicket: (reference: string) => void;
  openCall: (reference: string) => void;
  back: () => void;
}) {
  const tasks = snapshot.tasks.filter((task) => task.unitCode === unit.code);
  const tickets = snapshot.tickets.filter(
    (ticket) => ticket.unitCode === unit.code,
  );
  const calls = snapshot.calls.filter((call) => call.unitCode === unit.code);
  const approvalsForUnit = snapshot.approvals.filter(
    (approval) =>
      approval.unitCode === unit.code && approval.status === "pending",
  );
  const events = snapshot.events.filter(
    (event) => event.unitCode === unit.code,
  );
  const members = snapshot.staff.filter(
    (staff) =>
      snapshot.identity.canSeeAllUnits ||
      staff.memberships.some((membership) => membership.unitCode === unit.code),
  );
  const capacityForUnit = snapshot.capacity.filter((row) => row.unitCode === unit.code);
  const shiftsForUnit = snapshot.shifts.filter((shift) => shift.unitCode === unit.code);
  const transfersForUnit = snapshot.transfers.filter((transfer) => transfer.requestedUnitCode === unit.code);
  return (
    <>
      <div className="hero-row">
        <div>
          <button className="back-link" onClick={back}>
            ← Tüm birimler
          </button>
          <h2>
            {unit.code} · {unit.name} çalışma masası
          </h2>
          <p>{unit.scope}</p>
        </div>
        <span className="unit-access-badge">Sunucu yetkisi doğrulandı</span>
      </div>
      <section className="stats">
        <Stat
          value={
            tasks.filter(
              (task) => !["completed", "cancelled", "scheduled"].includes(task.status),
            ).length
          }
          label="Açık görev"
        />
        <Stat value={capacityForUnit.reduce((sum, row) => sum + row.available, 0)} label="Uygun kaynak" />
        <Stat value={shiftsForUnit.filter((shift) => shift.status === "active").length} label="Aktif vardiya" />
        <Stat value={transfersForUnit.filter((transfer) => !["completed", "rejected"].includes(transfer.status)).length} label="Açık sevk" />
      </section>
      <div className="unit-workspace-grid">
        {capacityForUnit.length > 0 && (
          <section className="panel unit-capacity-panel">
            <div className="panel-head"><div><h3>Birim kaynak ve kapasitesi</h3><p>Hastane bazında personelli, dolu, rezerve ve uygun kaynak</p></div></div>
            {capacityForUnit.map((row) => (
              <div key={`${row.facilityCode}-${row.resourceCode}`}>
                <span><b>{facilityName(snapshot, row.facilityCode)}</b><small>{row.resourceLabel}</small></span>
                <span><small>Dolu</small><b>{row.occupied}/{row.total}</b></span>
                <span><small>Rezerve</small><b>{row.reserved}</b></span>
                <span><small>Uygun</small><b className={row.available ? "success-value" : "danger-value"}>{row.available}</b></span>
                <em className={`capacity-state ${capacityStatus(row)}`}>{capacityStatusLabel(row)}</em>
              </div>
            ))}
          </section>
        )}
        {shiftsForUnit.length > 0 && (
          <section className="panel unit-shift-panel">
            <div className="panel-head"><div><h3>Vardiya ve devir görünümü</h3><p>Kim, hangi hastanede, hangi vardiyada</p></div></div>
            {shiftsForUnit.map((shift) => (
              <div key={shift.reference}>
                <span className="avatar">PE</span>
                <span><b>{shift.staffLabel}</b><small>{facilityName(snapshot, shift.facilityCode)} · {shift.role}</small></span>
                <span><b>{shift.shiftCode}</b><small>{formatTime(shift.startedAt)}–{formatTime(shift.endsAt)}</small></span>
                <em className={`shift-state ${shift.status}`}>{shiftStatus(shift.status)}</em>
              </div>
            ))}
          </section>
        )}
        <section className="panel">
          <div className="panel-head">
            <div>
              <h3>Birim görev kuyruğu</h3>
              <p>
                Bu akış yalnız {unit.name} üyeleri ve yetkili yöneticilerce
                görülür.
              </p>
            </div>
          </div>
          <TaskList
            snapshot={snapshot}
            tasks={tasks}
            open={(task) =>
              task.ticketReference
                ? openTicket(task.ticketReference)
                : task.callReference
                  ? openCall(task.callReference)
                  : softGo(taskPath(task))
            }
          />
        </section>
        <section className="panel">
          <div className="panel-head">
            <div>
              <h3>Görüşmeler</h3>
              <p>Birimle ilişkilendirilmiş gerçek oturumlar</p>
            </div>
          </div>
          <div className="compact-list">
            {calls.map((call) => (
              <button
                key={call.reference}
                onClick={() => openCall(call.reference)}
              >
                <span className="call-avatar">☎</span>
                <span>
                  <b>
                    {call.reference} · {call.patientAlias}
                  </b>
                  <small>
                    {callStatus(call.status)} · {formatTime(call.lastMessageAt)}
                  </small>
                </span>
                <em>→</em>
              </button>
            ))}
            {!calls.length && (
              <div className="empty">Bu birime bağlı görüşme yok.</div>
            )}
          </div>
        </section>
        <section className="panel">
          <div className="panel-head">
            <div>
              <h3>Birim talepleri</h3>
              <p>Kabul, işlem ve aktarım durumu</p>
            </div>
          </div>
          <div className="compact-list">
            {tickets.map((ticket) => (
              <button
                key={ticket.reference}
                onClick={() => openTicket(ticket.reference)}
              >
                <span
                  className={`priority-line ${ticket.priority.toLocaleLowerCase("tr-TR")}`}
                />
                <span>
                  <b>
                    {ticket.reference} · {ticket.subject}
                  </b>
                  <small>
                    {ticket.assignedRole} · {ticket.status}
                  </small>
                </span>
                <em>→</em>
              </button>
            ))}
            {!tickets.length && (
              <div className="empty">Bu birime bağlı talep yok.</div>
            )}
          </div>
        </section>
        <section className="panel">
          <div className="panel-head">
            <div>
              <h3>Onay kapıları</h3>
              <p>Bu birimde insan kararı bekleyen işlemler</p>
            </div>
          </div>
          <div className="compact-list">
            {approvalsForUnit.map((approval) => (
              <button
                key={approval.reference}
                onClick={() =>
                  approval.ticketReference
                    ? openTicket(approval.ticketReference)
                    : approval.callReference
                      ? openCall(approval.callReference)
                      : softGo(approval.approvalType === "absence_reschedule" ? "/access" : "/approvals")
                }
              >
                <span className="approval-icon">!</span>
                <span>
                  <b>{approval.reference}</b>
                  <small>{approvalLabel(approval.approvalType)} · onay bekliyor</small>
                </span>
                <em>→</em>
              </button>
            ))}
            {!approvalsForUnit.length && (
              <div className="empty">Bekleyen onay yok.</div>
            )}
          </div>
        </section>
        <section className="panel">
          <div className="panel-head">
            <div>
              <h3>Yetkili görünürlük</h3>
              <p>Rol yalnız yetkili yönetici tarafından atanır.</p>
            </div>
          </div>
          <div className="member-list">
            {members.map((member) => (
              <div key={member.accountKey}>
                <span className="avatar">{member.displayLabel.trim().slice(0,2).toLocaleUpperCase("tr-TR")}</span>
                <div>
                  <b>{member.displayLabel}</b>
                  <small>
                    {roleNames[member.systemRole] || member.systemRole} ·{" "}
                    {member.memberships.find((m) => m.unitCode === unit.code)
                      ?.unitRole || "Tüm birimler"}
                  </small>
                </div>
                <em>Aktif</em>
              </div>
            ))}
          </div>
        </section>
        <LiveFeed
          events={events}
          openRecord={(reference) =>
            reference.startsWith("CAG-") || reference.startsWith("TRN-")
              ? openCall(reference)
              : openTicket(reference)
          }
        />
      </div>
    </>
  );
}

function StaffWorkspace({ snapshot }: { snapshot: Snapshot }) {
  const [facilityFilter, setFacilityFilter] = useState("ALL");
  const shifts = facilityFilter === "ALL" ? snapshot.shifts : snapshot.shifts.filter((shift) => shift.facilityCode === facilityFilter);
  return (
    <>
      <Hero
        title="Personel, rol ve vardiya devri"
        text="Her çalışan kendi rolü ve birimiyle çalışır. Operasyon yöneticisi personeli ekler ve yetkilendirir; birim görevlileri vardiya devrini birbirine yapar."
      />
      <StaffManagement />
      {/* Sentetik pilot panosu yalnız eğitim/demo modu açıkken; gerçek devirler "Vardiya devri" bölümündedir. */}
      {snapshot.features?.demo && <>
      <h3 className="sm-section-title">Eğitim vardiya panosu</h3>
      <p className="sm-muted">Bu pano eğitim modundaki örnek verilerdir; gerçek devirler “Vardiya devri” bölümündedir.</p>
      <section className="stats">
        <Stat value={shifts.length} label="Vardiya kapsamı" />
        <Stat value={shifts.filter((shift) => shift.status === "active").length} label="Aktif ekip" />
        <Stat value={shifts.filter((shift) => shift.status === "handoff").length} label="Devirde" />
        <Stat value={shifts.filter((shift) => shift.status === "break").length} label="Molada" />
      </section>
      <section className="facility-tabs" aria-label="Hastane vardiya filtresi">
        <button className={facilityFilter === "ALL" ? "active" : ""} onClick={() => setFacilityFilter("ALL")}>Tüm hastaneler</button>
        {snapshot.facilities.map((facility) => <button key={facility.code} className={facilityFilter === facility.code ? "active" : ""} onClick={() => setFacilityFilter(facility.code)}>{facility.code} · {facility.name}</button>)}
      </section>
      <section className="panel shift-board">
        <div className="panel-head">
          <div>
            <h3>Pilot vardiya panosu</h3>
            <p>Kim nerede, hangi hastane ve birimde, hangi devir durumunda</p>
          </div>
          <span className="live pilot"><i /> SENTETİK PİLOT</span>
        </div>
        <div className="shift-head"><span>EKİP / ROL</span><span>HASTANE</span><span>BİRİM</span><span>VARDİYA</span><span>DURUM / DEVİR</span></div>
        {shifts.map((shift) => (
          <div key={shift.reference}>
            <span><b>{shift.staffLabel}</b><small>{shift.role}</small></span>
            <span><b>{shift.facilityCode}</b><small>{facilityName(snapshot, shift.facilityCode)}</small></span>
            <span><b>{shift.unitCode}</b><small>{unitName(snapshot, shift.unitCode)}</small></span>
            <span><b>{shift.shiftCode}</b><small>{formatTime(shift.startedAt)}–{formatTime(shift.endsAt)}</small></span>
            <span><em className={`shift-state ${shift.status}`}>{shiftStatus(shift.status)}</em><small>{shift.handoffTo ? `Devir: ${shift.handoffTo}` : `Güncelleme ${formatTime(shift.updatedAt)}`}</small></span>
          </div>
        ))}
        {!shifts.length && <div className="empty">Yetki kapsamınızda vardiya kaydı yok.</div>}
      </section>
      </>}
      {/* Operasyon yöneticisi personeli "Personel ekle ve yetkilendir" tablosunda görür; liste iki kez gösterilmez. */}
      {snapshot.identity.role !== "operations_manager" && <section className="staff-table panel identity-board">
        <div className="panel-head"><div><h3>Sunucu hesapları ve birim üyelikleri</h3><p>{snapshot.staff.length} etkin hesap · tarayıcıdan rol taklidi yapılamaz</p></div></div>
        {snapshot.staff.map((staff) => (
          <div key={staff.accountKey}><span className="avatar">{staff.displayLabel.trim().slice(0,2).toLocaleUpperCase("tr-TR")}</span><span><b>{staff.displayLabel}</b><small>{roleNames[staff.systemRole] || staff.systemRole} · {staff.memberships.length ? staff.memberships.map((m) => `${m.unitCode}/${m.unitRole}`).join(", ") : "Yönetim kapsamı veya birim üyeliği yok"}</small></span><em>{staff.lastSeenAt ? `Son erişim ${formatTime(staff.lastSeenAt)}` : "Henüz giriş yok"}</em><span className="state-pill active">Atanmış rol</span></div>
        ))}
      </section>}
      <div className="legal-note"><b>Yetki modeli</b><p>Site erişimi tek başına kayıt erişimi vermez. Her talep, çağrı, kapasite satırı, vardiya ve rapor sunucuda hastane/birim üyeliğine göre filtrelenir.</p></div>
    </>
  );
}
function ReportsWorkspace({ snapshot }: { snapshot: Snapshot }) {
  const [selectedCode, setSelectedCode] = useState(snapshot.reports[0]?.reportCode || "NETWORK_SUMMARY");
  const selected = snapshot.reports.find((report) => report.reportCode === selectedCode) || snapshot.reports[0];
  const completed = snapshot.tasks.filter(
    (task) => task.status === "completed",
  ).length;
  const resourceBase = Math.max(1, snapshot.capacitySummary.total);
  const occupancy = Math.round((snapshot.capacitySummary.occupied / resourceBase) * 100);
  const decisions = snapshot.capacitySummary.autoAccepted + snapshot.capacitySummary.autoRejected;
  const acceptance = decisions ? Math.round((snapshot.capacitySummary.autoAccepted / decisions) * 100) : 0;
  return (
    <>
      <Hero
        title="Canlı, görevli ve dışa aktarılabilir operasyon raporları"
        text={snapshot.features?.demo ? "Eğitim raporları zamanlanmış gösterim çevriminden gelir; kurgusal veriler kullanır." : "Rapor özeti ekran yenilemesinde güncel sunucu kayıtlarından hesaplanır. CSV, indirme anındaki yetkili veriyi içerir; eğitim raporu sonuçları canlı değer olarak gösterilmez."}
      />
      <section className="stats">
        <Stat value={`${occupancy}%`} label="Kaynak kullanımı" />
        <Stat value={`${acceptance}%`} label="Hekim kabulü" />
        <Stat value={snapshot.capacitySummary.dischargeForecast} label="Taburculuk tahmini" />
        <Stat value={snapshot.capacitySummary.transfersOpen} label="Açık sevk" />
        <Stat value={snapshot.tasks.length} label="Görev kaydı" />
        <Stat value={completed} label="Tamamlanan görev" />
        <Stat value={snapshot.jobs.deadLetter} label="Karantina" />
        <Stat value={snapshot.reports.filter((report) => report.status === "active").length} label={snapshot.features?.demo ? "Aktif rapor görevi" : "Kullanılabilir rapor türü"} />
      </section>
      <section className="report-assignment-grid">
        {snapshot.reports.map((report) => (
          <button key={report.reportCode} className={selected?.reportCode === report.reportCode ? "active" : ""} onClick={() => setSelectedCode(report.reportCode)}>
            <span className="report-icon">▥</span>
            <span><small>{report.reportCode} · {report.schedule}</small><b>{report.title}</b><p>{report.assignedRole} · {report.delivery}</p></span>
            <span><em className={`state-pill ${report.status}`}>{report.status === "active" ? "AKTİF" : report.status}</em><small>Son {formatTime(report.lastRunAt)}</small></span>
          </button>
        ))}
      </section>
      {selected && (
        <section className="panel report-detail">
          <div className="panel-head"><div><h3>{selected.title}</h3><p>{selected.assignedRole} · {snapshot.features?.demo ? `sonraki çalışma ${formatTime(selected.nextRunAt)}` : `anlık görünüm ${formatTime(selected.lastRunAt)}`}</p></div><ExportMenu><a className="secondary button-link" href={`/api/reports/export?report=${encodeURIComponent(selected.reportCode)}`} download>CSV indir</a></ExportMenu></div>
          <div className="report-kpi-grid">
            {Object.entries(selected.result).slice(0, 12).map(([key, value]) => <span key={key}><small>{reportMetricLabel(key)}</small><b>{formatMetricValue(value)}</b></span>)}
            {!Object.keys(selected.result).length && <div className="empty">İlk zamanlanmış rapor çevrimi hazırlanıyor.</div>}
          </div>
        </section>
      )}
      <div className="report-grid operational-report-grid">
        <section className="panel report-bars">
          <h3>Hastane bazında uygun kaynak</h3>
          {snapshot.facilities.map((facility) => {
            const rows = snapshot.capacity.filter((row) => row.facilityCode === facility.code);
            const available = rows.reduce((sum, row) => sum + row.available, 0);
            const total = rows.reduce((sum, row) => sum + row.total, 0);
            return (
              <div key={facility.code}>
                <span>{facility.code} · {facility.name}</span>
                <i>
                  <progress max={Math.max(1, total)} value={available} aria-label={`${facility.name} uygun kaynak ${available}/${total}`} />
                </i>
                <strong>{available}</strong>
              </div>
            );
          })}
        </section>
        <section className="panel insight">
          <h3>Rapor görevlendirme ve veri kaynağı</h3>
          <p><b>Kapasite:</b> capacity_snapshots; personelli toplamdan dolu, rezerve, bloke ve temizlik düşülür.</p>
          <p><b>Sevk:</b> transfer_requests; kabul, ret, alternatif hedef ve karar gerekçesi.</p>
          <p><b>Vardiya:</b> staff_shifts; hastane, birim, vardiya ve devir durumu.</p>
          <p><b>Otomasyon:</b> workflow_jobs, retry, karantina ve audit olayları.</p>
          <p><b>Kapsam:</b> Atanmış rol ve birim üyeliği; CSV dışa aktarma işlem geçmişine yazılır.</p>
        </section>
      </div>
    </>
  );
}
function PrivacyWorkspace({ security }: { security: SecurityStatus | null }) {
  return (
    <>
      <Hero
        title="KVKK ve etik teknik kapıları"
        text="Uyum iddiası değil; uygulamada çalışan minimizasyon, yetki, maskeleme ve insan onayı kontrolleri."
      />
      <div className="legal-warning">
        <b>Hukuki sınır</b>
        <p>
          Bu teknik kontroller, canlı hastane kullanımı için kurumun hukuk,
          KVKK, bilgi güvenliği ve klinik yönetim onayının yerine geçmez.
          Üretime geçişten önce veri envanteri, saklama-imha, aydınlatma, açık
          rıza gerekliliği, aktarım ve ihlal prosedürleri kurum özelinde
          doğrulanmalıdır.
        </p>
      </div>
      <div className="control-grid">
        {Object.entries(controlNames)
          .filter(([key]) =>
            [
              "unitIsolation",
              "objectAuthorization",
              "piiRedaction",
              "tamperEvidentAudit",
              "externalHealthDataTransfer",
            ].includes(key),
          )
          .map(([key, [title, detail]], index) => (
            <article key={key}>
              <span>{String(index + 1).padStart(2, "0")}</span>
              <div>
                <b>{title}</b>
                <p>{detail}</p>
                <small>
                  {security?.controls[key]
                    ? "Yapılandırma tespit edildi; canlı test gerekli"
                    : key === "externalHealthDataTransfer"
                      ? "Pilot politikası: dışa aktarım kapalı"
                      : "Kodda mevcut; canlı doğrulama bekleniyor"}
                </small>
              </div>
              <em>{security?.controls[key] ? "✓" : "…"}</em>
            </article>
          ))}
      </div>
    </>
  );
}
function SecurityWorkspace({
  status,
  workspaceEvents,
  refresh,
}: {
  status: SecurityStatus | null;
  workspaceEvents: Snapshot["security"];
  refresh: () => void;
}) {
  const events = status?.recent || workspaceEvents;
  return (
    <>
      <Hero
        title="Savunmalı uygulama güvenliği"
        text="Hacklenemezlik vaadi yoktur; saldırı yüzeyini azaltan, engelleyen, kaydeden ve doğrulanabilir kontroller vardır."
        button="Durumu yenile"
        onClick={refresh}
      />
      <div className="security-posture">
        <span className="security-shield">⬡</span>
        <div>
          <b>
            {status
              ? "Pilot güvenlik kontrolleri"
              : "Güvenlik telemetrisi yükleniyor"}
          </b>
          <p>
            Kodda kimlik, yetki, birim izolasyonu, CSRF, hız sınırı, CSP ve olay
            kaydı önlemleri bulunur. Canlı ortam testi ve bağımsız inceleme bekleniyor.
          </p>
        </div>
        <strong>{status?.eventCount ?? workspaceEvents.length} olay</strong>
      </div>
      <div className="control-grid security-controls">
        {Object.entries(controlNames).map(([key, [title, detail]], index) => (
          <article key={key}>
            <span>{String(index + 1).padStart(2, "0")}</span>
            <div>
              <b>{title}</b>
              <p>{detail}</p>
              <small>
                {status?.controls[key]
                  ? "YAPILANDIRMA TESPİT EDİLDİ"
                  : key === "externalHealthDataTransfer"
                    ? "KAPALI (GÜVENLİ VARSAYILAN)"
                    : "CANLI TEST BEKLENİYOR"}
              </small>
            </div>
            <em
              className={
                status?.controls[key] || key === "externalHealthDataTransfer"
                  ? "ok"
                  : "pending"
              }
            >
              {status?.controls[key] || key === "externalHealthDataTransfer"
                ? "✓"
                : "…"}
            </em>
          </article>
        ))}
      </div>
      <section className="panel security-events">
        <div className="panel-head">
          <div>
            <h3>Güvenlik olay günlüğü</h3>
            <p>Ham IP tutulmaz; tek yönlü hash ile olay korelasyonu yapılır.</p>
          </div>
        </div>
        {events.length ? (
          events.map((event) => (
            <div key={event.id}>
              <time>{formatDateTime(event.createdAt)}</time>
              <span className={`severity ${event.severity}`}>
                {event.severity}
              </span>
              <b>{event.eventType}</b>
              <small>
                {event.path} · {event.detail}
              </small>
            </div>
          ))
        ) : (
          <div className="empty">Kaydedilmiş güvenlik olayı yok.</div>
        )}
      </section>
      <div className="legal-note">
        <b>Üretim öncesi zorunlu kalan kontroller</b>
        <p>
          Bağımsız sızma testi, SAST/DAST, bağımlılık ve secret taraması,
          WAF/bot politikası, kurum SSO/MFA, SIEM alarmı, yedekleme-geri dönüş
          testi ve olay müdahale tatbikatı barındırma/kurum altyapısında ayrıca
          tamamlanmalıdır.
        </p>
      </div>
    </>
  );
}
function AuditWorkspace({ audit }: { audit: Audit[] }) {
  return (
    <>
      <Hero
        title="Hash zincirli denetim izleri"
        text="Her yazma işlemi aktör, kaynak, sonuç ve önceki kayıt özetiyle sunucuda tutulur."
      />
      <div className="panel audit-table" tabIndex={0} role="region" aria-label="Denetim kayıtları tablosu">
        <div className="audit-head">
          <span>ZAMAN</span>
          <span>AKTÖR</span>
          <span>İŞLEM</span>
          <span>KAYNAK / DETAY</span>
          <span>HASH</span>
        </div>
        {audit.map((entry) => (
          <div key={entry.id}>
            <time>{formatDateTime(entry.createdAt)}</time>
            <span>{maskActor(entry.actor)}</span>
            <b>{entry.action}</b>
            <small>
              {entry.resource} · {entry.detail || "Ayrıntı yok"}
            </small>
            <em title={entry.currentHash}>{entry.currentHash.slice(0, 10)}…</em>
          </div>
        ))}
        {!audit.length && (
          <div className="empty">Yetki kapsamında audit kaydı yok.</div>
        )}
      </div>
    </>
  );
}

function TicketDrawer({
  snapshot,
  ticket,
  close,
  busy,
  act,
}: {
  snapshot: Snapshot;
  ticket: Ticket;
  close: () => void;
  busy: string;
  act: (reference: string, action: "accept" | "start" | "resolve" | "transfer", targetUnitCode?: string) => void;
}) {
  // Sunucu aynı kuralları uygular (TICKET_OPERATOR_ROLES, kapalı talep); burada yalnız görünürlük.
  const canOperate =
    ["operations_manager", "unit_manager", "clinician", "call_agent"].includes(snapshot.identity.role) &&
    ticket.status !== "Çözüldü";
  const pendingApproval=snapshot.approvals.some(a=>a.ticketReference===ticket.reference&&a.status==="pending");
  const nextAction: "accept"|"start"|"resolve"=ticket.status==="İşlemde"?"resolve":["Kabul edildi","Personele aktarıldı"].includes(ticket.status)?"start":"accept";
  const nextLabel={accept:"Görevi üstlen",start:"İşleme al",resolve:"Görevi sonuçlandır"}[nextAction];
  const [targetUnit, setTargetUnit] = useState("");
  const working = busy.startsWith(`${ticket.reference}:`);
  const transferTarget = targetUnit !== ticket.unitCode && snapshot.units.some(unit => unit.code === targetUnit) ? targetUnit : "";
  const transfer = snapshot.transfers.find((item) => item.ticketReference === ticket.reference);
  const targetCapacity = transfer
    ? snapshot.capacity.find((row) => row.facilityCode === transfer.targetFacilityCode && row.unitCode === transfer.requestedUnitCode && row.resourceCode === transfer.resourceCode)
    : undefined;
  return (
    <div className="drawer-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <aside
        className="ticket-drawer"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="drawer-head">
          <div>
            <small>{ticket.reference}</small>
            <h2>{ticket.subject}</h2>
          </div>
          <button onClick={close}>×</button>
        </div>
        <div className="destination-card">
          <span className="unit-code operational">{ticket.unitCode}</span>
          <div>
            <small>MEVCUT HEDEF</small>
            <b>{ticket.unit}</b>
            <p>
              {ticket.task?.reference || "Görev hazırlanıyor"} ·{" "}
              {ticket.assignedRole} · {statusLabel(ticket.task?.status)}
            </p>
          </div>
        </div>
        <div className="ticket-summary">
          <span>
            <small>Hasta</small>
            <b>{ticket.patientAlias}</b>
          </span>
          <span>
            <small>Öncelik</small>
            <b>{ticket.priority}</b>
          </span>
          <span>
            <small>Durum</small>
            <b>{ticket.status}</b>
          </span>
          <span>
            <small>SLA</small>
            <b>{ticket.slaDueAt ? formatTime(ticket.slaDueAt) : "—"}</b>
          </span>
        </div>
        <section>
          <h3>Otomatik karar ve sahiplik</h3>
          <div className="automatic-decision">
            <span className={`decision-icon ${transfer?.status || ticket.task?.status || "checking"}`}>⌘</span>
            <div>
              <small>OPERASYON YÖNLENDİRMESİ VE GÖREV DURUMU</small>
              <b>{transfer ? transferStatus(transfer.status) : statusLabel(ticket.task?.status)}</b>
              <p>{transfer?.decisionDetail || `${ticket.unit} kural motoru tarafından seçildi; görev ve SLA sunucuda otomatik açıldı.`}</p>
            </div>
          </div>
        </section>
        {transfer && (
          <section>
            <h3>Sistemler arası rota ve kaynak</h3>
            <div className="route-decision-grid">
              <span><small>KAYNAK</small><b>{transfer.sourceFacilityCode}</b></span>
              <span><small>HEDEF</small><b>{facilityName(snapshot, transfer.targetFacilityCode)}</b></span>
              <span><small>İSTENEN</small><b>{transfer.requestedCount} · {transfer.resourceLabel}</b></span>
              <span><small>UYGUN</small><b>{targetCapacity?.available ?? "—"}</b></span>
            </div>
            <p className="muted">Kapasite ve alternatifler kurum kaynağıyla doğrulanmalıdır. Klinik uygunluk ve gerçek hasta sevki yetkili personelin kararıyla yürütülür.</p>
          </section>
        )}
        {canOperate ? (
          <section aria-labelledby={`actions-${ticket.reference}`}>
            <h3 id={`actions-${ticket.reference}`}>Birim işlemleri</h3>
            <div className="drawer-actions"><button type="button" className="primary" disabled={working||pendingApproval} onClick={()=>act(ticket.reference,nextAction)}>{nextLabel}</button></div>
            {pendingApproval&&<p role="status">Önce bekleyen insan onayını sonuçlandırın. <Link href="/approvals">Onay kutusunu aç</Link></p>}
            <form
              className="drawer-transfer"
              onSubmit={(event) => {
                event.preventDefault();
                if (transferTarget) act(ticket.reference, "transfer", transferTarget);
              }}
            >
              <label htmlFor={`transfer-${ticket.reference}`}>Başka birime aktar</label>
              <select id={`transfer-${ticket.reference}`} value={transferTarget} onChange={(event) => setTargetUnit(event.target.value)} required>
                <option value="">Hedef birim seçin</option>
                {snapshot.units.filter((unit) => unit.code !== ticket.unitCode).map((unit) => (
                  <option key={unit.code} value={unit.code}>{unit.name}</option>
                ))}
              </select>
              <button type="submit" disabled={working || !transferTarget}>Aktar</button>
            </form>
            {working && <p className="muted" role="status">İşleniyor…</p>}
          </section>
        ) : (
          <section>
            <h3>Birim işlemleri</h3>
            <p className="muted">
              {ticket.status === "Çözüldü"
                ? "Talep sonuçlandırıldı; yeniden işlenemez."
                : "Bu rol talebi izleyebilir; durum değişikliği birim ekibi veya operasyon yöneticisi tarafından yapılır."}
            </p>
          </section>
        )}
        <PatientCoordination key={ticket.reference} reference={ticket.reference} role={snapshot.identity.role} closed={ticket.status === "Çözüldü"} />
        <section>
          <h3>Kalıcı işlem geçmişi</h3>
          <div className="drawer-timeline">
            {ticket.history.length ? (
              ticket.history.map((event, index) => (
                <div key={event.id}>
                  <span>{index + 1}</span>
                  <div>
                    <b>{eventTitle(event.eventType)}</b>
                    <small>{event.detail}</small>
                    <em>{formatDateTime(event.createdAt)}</em>
                  </div>
                </div>
              ))
            ) : (
              <div>
                <span>1</span>
                <div>
                  <b>Talep alındı</b>
                  <small>
                    {ticket.channel} · {ticket.unit} kuyruğu
                  </small>
                </div>
              </div>
            )}
          </div>
        </section>
        <section>
          <h3>Görünürlük kapsamı</h3>
          <p className="muted">
            {ticket.unit} üyeleri, atanmış görev sahibi ve yetkili operasyon
            yöneticisi. Kayıt kimliği URL üzerinde değiştirilse bile sunucu
            birim yetkisini yeniden denetler.
          </p>
        </section>
      </aside>
    </div>
  );
}
const Star = () => <b className="field-star" aria-hidden="true"> *</b>;
function CreateDialog({
  kind,
  units,
  busy,
  close,
  submit,
}: {
  kind: Exclude<DialogKind, null>;
  units: Unit[];
  busy: boolean;
  close: () => void;
  submit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const clinical = units.filter((unit) => unit.kind === "clinical");
  // Yazılmış veri yanlışlıkla arka plana tıklayınca / Esc ile kaybolmasın: form kirliyse önce onay istenir.
  const [dirty, setDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const requestClose = useCallback(() => { if (dirty) setConfirmDiscard(true); else close(); }, [dirty, close]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") requestClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [requestClose]);
  return (
    <div className="modal-backdrop">
      <form
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={kind === "call" ? "Gelen çağrı kaydı" : kind === "appointment" ? "Randevu talebi" : "Yeni hasta talebi"}
        onSubmit={submit}
        onInput={() => setDirty(true)}
        onChange={() => setDirty(true)}
      >
        <div>
          <span className="brand-mark">K</span>
          <button type="button" aria-label="Kapat" onClick={requestClose}>
            ×
          </button>
        </div>
        {confirmDiscard && (
          <div className="inline-confirm" role="alertdialog" aria-label="Girilen bilgiler silinsin mi?">
            <span>Girdiğiniz bilgiler kaydedilmedi. Pencere kapatılsın mı?</span>
            <button type="button" className="danger" onClick={close}>Evet, kapat</button>
            <button type="button" className="secondary" onClick={() => setConfirmDiscard(false)}>Forma dön</button>
          </div>
        )}
        <p className="sm-muted"><b className="field-star" aria-hidden="true">*</b> zorunlu alan</p>
        <input type="hidden" name="kind" value={kind} />
        <h2>
          {kind === "call"
            ? "Gelen çağrı kaydı"
            : kind === "appointment"
              ? "Randevu talebi"
              : "Yeni hasta talebi"}
        </h2>
        <p>
          Gönderildiğinde kayıt doğrudan sunucuya, hedef birim kuyruğuna ve
          denetim izine yazılır.
        </p>
        <label>
          Hasta/protokol takma adı<Star />
          <input
            name="patientAlias"
            required
            minLength={3}
            maxLength={40}
            placeholder="HST-0001"
            pattern="(?:HST|PAT|TRN|DEMO|TEST)-(?:[A-Z0-9]{1,12}-)*[0-9]{1,6}"
            aria-describedby="patient-alias-help"
            title="Ad yerine HST-0001 gibi kurum kayıt kodu kullanın."
          />
          <small id="patient-alias-help">Takma ad kod olmalı, ör. HST-2026-041. Gerçek ad yazmayın.</small>
        </label>
        {kind === "call" ? (
          <label>
            Arayanın ilk ifadesi<Star />
            <textarea
              name="openingMessage"
              required
              minLength={3}
              maxLength={2000}
              placeholder="Görüşmede gerçekten söylenen ilk ifadeyi girin…"
            />
          </label>
        ) : kind === "appointment" ? (
          <>
            <label>
              Klinik branş<Star />
              <select name="branch" required defaultValue="">
                <option value="" disabled>Seçin</option>
                {clinical.map((unit) => (
                  <option key={unit.code} value={unit.name}>
                    {unit.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Tercih edilen tarih<Star />
              <input name="date" type="date" required />
            </label>
          </>
        ) : (
          <>
            <label>
              Talep özeti<Star />
              <textarea
                name="subject"
                required
                minLength={6}
                maxLength={2000}
                placeholder="Gerekli en az bilgiyi yazın…"
              />
            </label>
            <label>
              İlk hedef birim<Star />
              <select name="unitCode" required defaultValue="">
                <option value="" disabled>Seçin</option>
                {units.map((unit) => (
                  <option value={unit.code} key={unit.code}>
                    {unit.code} · {unit.name}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {kind !== "call" && kind !== "appointment" ? (
          <label>
            Talep türü
            <select name="requestType" defaultValue="info">
              <option value="info">Genel bilgi</option>
              <option value="book">Randevu alma</option>
              <option value="change">Randevu değişikliği</option>
              <option value="cancel">Randevu iptali</option>
              <option value="result">Sonuç bilgisi</option>
              <option value="billing">Fatura ve ödeme</option>
              <option value="complaint">Şikâyet / hasta hakkı</option>
              <option value="clinical">Klinik soru (hekime aktarılır)</option>
            </select>
          </label>
        ) : null}
        {kind !== "call" ? (
          <label>
            Öncelik (talep eden personel)
            <select name="priority" defaultValue="Normal">
              <option value="Normal">Normal</option>
              <option value="Yüksek">Yüksek</option>
            </select>
          </label>
        ) : null}
        <label className="check-line">
          <input type="checkbox" name="staffUrgent" value="1" /> Acil olarak işaretle (112 bilgisi verildi, görevli incelesin)
        </label>
        <div className="form-security-note">
          Ad, kimlik numarası ve gereksiz sağlık bilgisi yazmayın. Maskeleme tüm kişisel verileri tespit etme garantisi değildir. Sistem yazdığınız metni yorumlamaz;
          birim, öncelik ve acil işareti yalnız sizin seçiminizdir. Tıbbi acil durumda 112 aranmalıdır.
        </div>
        <button className="primary" disabled={busy}>
          {busy ? "Sunucuya kaydediliyor…" : "Talebi gönder"}
        </button>
      </form>
    </div>
  );
}

function unitName(snapshot: Snapshot, code: string) {
  return snapshot.units.find((unit) => unit.code === code)?.name || code;
}
function facilityName(snapshot: Snapshot, code: string) {
  return snapshot.facilities.find((facility) => facility.code === code)?.name || code;
}
function transferStatus(status: string) {
  return ({
    received: "Sistem talebi alındı",
    checking: "Kapasite bilgisi toplanıyor",
    awaiting_decision: "Hekim kararı bekliyor",
    accepted: "Hekim kabul etti",
    rejected: "Hekim gerekçeyle reddetti",
    scheduled: "Planlandı",
    transport_assigned: "Transport atandı",
    in_transit: "Sevk sürüyor",
    completed: "Devir tamamlandı",
  } as Record<string, string>)[status] || status;
}
function transferStatusIcon(status: string) {
  if (status === "awaiting_decision") return "?";
  if (["accepted", "scheduled", "transport_assigned", "in_transit", "completed"].includes(status)) return "✓";
  if (status === "rejected") return "×";
  return "⌘";
}
function capacityStatus(row: Capacity) {
  if (row.available <= 0) return "unavailable";
  if (row.available / Math.max(1, row.total) <= 0.1) return "critical";
  if (row.available / Math.max(1, row.total) <= 0.25) return "constrained";
  return "available";
}
function capacityStatusLabel(row: Capacity) {
  return ({ unavailable: "DOLU / KAPALI", critical: "KRİTİK", constrained: "SINIRLI", available: "UYGUN" } as Record<string, string>)[capacityStatus(row)];
}
function shiftStatus(status: string) {
  return ({ active: "Aktif", handoff: "Devirde", break: "Molada", off: "Vardiya dışı" } as Record<string, string>)[status] || status;
}
function reportMetricLabel(key: string) {
  return ({
    generatedAt: "Oluşturma", facilities: "Hastane", resources: "Kaynak satırı", available: "Uygun kaynak",
    dischargeForecast: "Taburculuk tahmini", transfersOpen: "Açık sevk", autoAccepted: "Hekim kabulü",
    autoRejected: "Gerekçeli ret", activeTasks: "Aktif görev", activeShifts: "Aktif vardiya", handoffs: "Devir",
  } as Record<string, string>)[key] || key;
}
function formatMetricValue(value: unknown) {
  if (typeof value === "number") return new Intl.NumberFormat("tr-TR").format(value);
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value)) return formatDateTime(value);
  return String(value ?? "—");
}
function formatTime(value: DateValue) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleTimeString("tr-TR", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
}
function formatDateTime(value: DateValue) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleString("tr-TR", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
}
function statusLabel(status?: string | null) {
  return (
    (
      {
        queued: "Kural kontrolünde",
        accepted: "Kabul edildi / atandı",
        in_progress: "Sistemler arası işlemde",
        completed: "Tamamlandı",
        cancelled: "İptal",
        running: "Çalışıyor",
        dead_letter: "Karantina",
        received: "Sistem talebi alındı",
        checking: "Kapasite bilgisi toplanıyor",
        awaiting_decision: "Hekim kararı bekliyor",
        rejected: "Hekim gerekçeyle reddetti",
        scheduled: "Planlandı",
        transport_assigned: "Transport atandı",
        in_transit: "Sevk sürüyor",
      } as Record<string, string>
    )[status || ""] ||
    status ||
    "Durum bekleniyor"
  );
}
function callStatus(status: string) {
  return (
    (
      {
        ringing: "Çalıyor",
        active: "Görüşme sürüyor",
        human_handoff: "İnsan devri",
        transferred: "Otomatik aktarımda",
        completed: "Tamamlandı",
      } as Record<string, string>
    )[status] || status
  );
}
function eventTitle(eventType: string) {
  return (
    (
      {
        routed: "Birim kuyruğuna yönlendirildi",
        emergency_handoff: "Acil insan devri açıldı",
        accept: "Talep kabul edildi",
        start: "İşleme alındı",
        resolve: "Sonuçlandırıldı",
        transfer: "Birim aktarımı",
      } as Record<string, string>
    )[eventType] || eventType
  );
}
function approvalLabel(type: string) {
  return ({ absence_reschedule: "Hekim yokluğu · randevu yeniden planlama", clinical_handoff: "Klinik devir onayı", staff_review: "Görevli incelemesi (112 bilgilendirmesi)" } as Record<string, string>)[type] || type;
}
function cycleStatusLabel(status?: string | null) {
  return ({ completed: "başarılı", running: "sürüyor", failed: "başarısız" } as Record<string, string>)[status || ""] || "durum bekleniyor";
}
function maskActor(actor: string) {
  if (!actor.includes("@")) return actor;
  const [name, domain] = actor.split("@");
  return `${name.slice(0, 2)}***@${(domain || "").split(".")[0]}`;
}

// Transfer kararı: yalnız yetkili hekim kabul eder veya gerekçeyle reddeder. Sistem öneri sunmaz.
function TransferDecision({ reference, decide }: { reference: string; decide: (body: Record<string, unknown>) => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function send(decision: "accept" | "reject") {
    setBusy(true); setMessage("");
    try { await decide({ reference, decision, reason }); setMessage(decision === "accept" ? "Kabul kaydedildi." : "Ret kaydedildi."); }
    catch (cause) { setMessage(cause instanceof Error ? cause.message : "Karar kaydedilemedi."); }
    finally { setBusy(false); }
  }
  return <form className="transfer-decision" onSubmit={(e) => e.preventDefault()} aria-label={`${reference} kararı`}>
    <b>{reference} · Hekim kararı</b>
    <p className="note">Karar, oturum açmış hekimin adıyla kaydedilir.</p>
    <label>Gerekçe / not<input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Ret için zorunlu" /></label>
    <div><button type="button" className="primary" disabled={busy} onClick={() => void send("accept")}>Kabul et</button><button type="button" disabled={busy || reason.trim().length < 3} onClick={() => void send("reject")}>Gerekçeyle reddet</button></div>
    <small role="status">{message}</small>
  </form>;
}
