"use client";
// Uygulamanın tek kabuğu: sol menü, konum izi, bildirim zili, oturum bilgisi ve çıkış bütün ekranlarda aynıdır.
// Menü ve açılış ekranı lib/b-menu.ts (appMenu / appHome) kaynağından gelir; ekranlar kendi menüsünü çizmez.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import {
  Activity, ArrowLeftRight, BedDouble, Bell, Bot, Briefcase, Building2, CalendarDays, ChartColumn, CheckCheck, ClipboardCheck, ClipboardList, FlaskConical, GitBranch, HandCoins, HeartPulse, ListChecks, MessagesSquare, ScanLine, TestTubes, TrendingUp, UserPlus,
  LayoutDashboard, LogOut, Menu, Package, Phone, Plug, ScrollText, Shield, ShieldAlert, ShieldCheck, Sparkles, Stethoscope, Truck, UserRoundX, Users, Wrench, X,
  type LucideIcon,
} from "lucide-react";
import { appHome, appMenu, jobTitleOf } from "../lib/b-menu";
import { PhonePush } from "./phone-push";
import { chatGPTSignOutPath } from "./auth-paths";
import "./corporate-shell.css";

const ICONS: Record<string, LucideIcon> = {
  hastalar: HeartPulse, kabul: UserPlus, poliklinik: Stethoscope, laboratuvar: TestTubes, goruntuleme: ScanLine, konsultasyon: MessagesSquare, vezne: HandCoins, analiz: TrendingUp, katalog: ListChecks,
  komuta: LayoutDashboard, birimim: Building2, islerim: Briefcase, temizlik: Sparkles, tasima: Truck, "tasima-dagitim": Truck, "hasta-akisi": GitBranch,
  yatak: BedDouble, transfer: ArrowLeftRight, devir: ClipboardCheck, depo: Package, izleme: Activity, kodlar: ShieldAlert, sks: ShieldCheck, varliklar: Wrench,
  onaylar: CheckCheck, cagrilar: Phone, talepler: ClipboardList, randevular: CalendarDays, "hekim-yoklugu": UserRoundX,
  raporlar: ChartColumn, staff: Users, routing: GitBranch, audit: ScrollText, denetim: ScrollText, kvkk: ShieldCheck, basvuru: ClipboardCheck, guvenlik: Shield,
  otomasyon: Bot, entegrasyon: Plug, simulasyon: FlaskConical,
};

export type ShellActor = { label: string; role: string; unitCodes: string[]; unitRoles?: string[] };
type Notice = { id: number; kind: string; title: string; detail: string; path: string; createdAt: string | number; readAt: string | number | null };
type Feed = { actor: ShellActor | null; items: Notice[]; unread: number };
// Ekranlar arası geçişte menü boş görünmesin diye son bilinen oturum bilgisi bellekte tutulur (depolanmaz).
let lastFeed: Feed = { actor: null, items: [], unread: 0 };

type CorporateShellProps = {
  activePath: string;
  moduleTitle: string;
  subtitle?: string;
  badgeText?: string;
  /** Yönetici "rol gözünden önizle" dediğinde menü bu role göre çizilir; yetki değişmez. */
  previewActor?: { role: string; unitCodes?: string[]; unitRoles?: string[] } | null;
  /** Üst çubuğa ekrana özel araç (ör. rol önizleme seçimi). */
  tools?: ReactNode;
  /** Panel içi geçiş: true dönerse sayfa yeniden yüklenmez. */
  onNavigate?: (href: string) => boolean;
  children: ReactNode;
};

const when = (value: string | number) => new Date(value).toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

export default function CorporateShell({ activePath, moduleTitle, subtitle, badgeText, previewActor, tools, onNavigate, children }: CorporateShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [feed, setFeed] = useState<Feed>(lastFeed);
  const bellRef = useRef<HTMLDivElement>(null);
  const { actor, items, unread } = feed;

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/notifications", { cache: "no-store" });
      if (!response.ok) return;
      const data = (await response.json()) as { items?: Notice[]; unread?: number; actor?: ShellActor };
      lastFeed = { actor: data.actor ?? null, items: data.items ?? [], unread: Number(data.unread ?? 0) };
      setFeed(lastFeed);
    } catch { /* bildirim alınamazsa ekran çalışmaya devam eder */ }
  }, []);
  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0);
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 60_000);
    const refresh = () => void load();
    window.addEventListener("klinorbis:refresh", refresh);
    return () => { window.clearTimeout(first); window.clearInterval(timer); window.removeEventListener("klinorbis:refresh", refresh); };
  }, [load]);

  useEffect(() => {
    if (!drawerOpen && !bellOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { setDrawerOpen(false); setBellOpen(false); } };
    const onDown = (event: PointerEvent) => { if (bellOpen && !bellRef.current?.contains(event.target as Node)) setBellOpen(false); };
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown, true);
    return () => { window.removeEventListener("keydown", onKey); document.removeEventListener("pointerdown", onDown, true); };
  }, [drawerOpen, bellOpen]);

  async function markRead(ids: number[] | "all") {
    const now = Date.now();
    lastFeed = { ...feed, unread: ids === "all" ? 0 : Math.max(0, unread - items.filter((n) => ids.includes(n.id) && !n.readAt).length), items: items.map((n) => (ids === "all" || ids.includes(n.id) ? { ...n, readAt: n.readAt ?? now } : n)) };
    setFeed(lastFeed);
    await fetch("/api/notifications", { method: "POST", keepalive: true, headers: { "content-type": "application/json", "x-klinorbis-request": "browser" }, body: JSON.stringify(ids === "all" ? { action: "read.all" } : { action: "read", ids }) }).catch(() => undefined);
  }
  const follow = (href: string) => (event: MouseEvent) => {
    setDrawerOpen(false); setBellOpen(false);
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (onNavigate?.(href)) event.preventDefault();
  };

  const menuActor = previewActor ?? actor;
  const menu = menuActor ? appMenu(menuActor) : [];
  const groups = [...new Set(menu.map((m) => m.group))];
  const home = menuActor ? appHome(menuActor) : "/workspace";
  const signOut = chatGPTSignOutPath("/");
  const units = actor?.unitCodes.length ? ` · ${actor.unitCodes.slice(0, 3).join(", ")}${actor.unitCodes.length > 3 ? "…" : ""}` : "";

  return (
    <div className="cs-shell">
      {drawerOpen && <div className="cs-backdrop" aria-hidden="true" onClick={() => setDrawerOpen(false)} />}
      <aside id="corporate-sidebar" className="cs-sidebar" data-open={drawerOpen ? "true" : "false"} aria-label="Uygulama menüsü">
        <div className="cs-brand-row">
          <Link href={home} className="cs-brand" aria-label="Klinorbis ana ekran" onClick={follow(home)}>
            <span className="cs-brand-mark" aria-hidden="true">K</span>
            <span className="cs-brand-text"><b>KLINORBIS</b><small>Hasta ve işlem yönetimi</small></span>
          </Link>
          <button type="button" className="cs-close-btn" aria-label="Menüyü kapat" onClick={() => setDrawerOpen(false)}><X size={18} aria-hidden="true" /></button>
        </div>
        <nav className="cs-nav" aria-label="Ekranlar">
          {!menu.length && <span className="cs-nav-label" role="status">Menü yükleniyor…</span>}
          {groups.map((group) => (
            <div key={group} className="cs-nav-group" role="group" aria-label={group}>
              <span className="cs-nav-label" aria-hidden="true">{group}</span>
              {menu.filter((m) => m.group === group).map((m) => {
                const Icon = ICONS[m.key] ?? Briefcase;
                return (
                  <Link key={m.key} href={m.href} className="cs-nav-link" aria-current={m.href === activePath ? "page" : undefined} onClick={follow(m.href)}>
                    <Icon className="cs-nav-icon" aria-hidden="true" /><span>{m.label}</span>
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="cs-sidebar-foot">
          {actor && <div className="cs-user-card"><b>{actor.label}</b><small>{jobTitleOf(actor)}{units}</small></div>}
          {/* Çıkış üst belge gezintisi olmalı; istemci yönlendiricisi kullanılmaz. */}
          <a className="cs-logout-btn" href={signOut} target="_top"><LogOut size={15} aria-hidden="true" /><span>Çıkış yap</span></a>
          <p>Sistem tanı, tedavi veya öncelik önermez; kararları yetkili personel verir.</p>
          <Link className="cs-foot-link" href="/">Tanıtım sitesi</Link>
        </div>
      </aside>

      <div className="cs-body">
        <header className="cs-topbar">
          <div className="cs-topbar-left">
            <button type="button" className="cs-menu-btn" aria-label="Menüyü aç" aria-controls="corporate-sidebar" aria-expanded={drawerOpen} onClick={() => setDrawerOpen((prev) => !prev)}><Menu size={18} aria-hidden="true" /></button>
            <nav className="cs-breadcrumb" aria-label="Konum izi">
              <Link href={home} onClick={follow(home)}>Ana sayfa</Link>
              <span aria-hidden="true">/</span>
              <strong>{moduleTitle}</strong>
            </nav>
            {badgeText && badgeText !== moduleTitle && <span className="cs-pill"><span className="cs-pill-dot" aria-hidden="true" />{badgeText}</span>}
          </div>
          <div className="cs-topbar-right">
            {tools}
            <div className="cs-bell" ref={bellRef}>
              <button type="button" className="cs-bell-link" aria-expanded={bellOpen} aria-controls="cs-bell-panel" aria-label={`Bildirimler, ${unread} okunmamış`} onClick={() => setBellOpen((prev) => !prev)}>
                <Bell size={18} aria-hidden="true" />
                {unread > 0 && <span className="cs-bell-badge" aria-hidden="true">{unread > 99 ? "99+" : unread}</span>}
              </button>
              {bellOpen && (
                <section id="cs-bell-panel" className="cs-bell-panel" aria-label="Bildirimler">
                  <div className="cs-bell-head"><b>Bildirimler</b>{unread > 0 && <button type="button" onClick={() => void markRead("all")}>Tümünü okundu say</button>}</div>
                  {!items.length && <p className="cs-bell-empty">Bildirim yok.</p>}
                  <ul>
                    {items.slice(0, 15).map((n) => (
                      <li key={n.id} data-unread={n.readAt ? undefined : "true"} data-kind={n.kind}>
                        <Link href={n.path} onClick={(event) => { void markRead([n.id]); follow(n.path)(event); }}><b>{n.title}</b><span>{n.detail}</span><small>{when(n.createdAt)}</small></Link>
                      </li>
                    ))}
                  </ul>
                  <div className="cs-bell-push"><PhonePush /></div>
                </section>
              )}
            </div>
            {actor && <span className="cs-top-user" title={`${actor.label} · ${jobTitleOf(actor)}${units}`}><b>{actor.label}</b><small>{jobTitleOf(actor)}{units}</small></span>}
            <a className="cs-top-logout" href={signOut} target="_top">Çıkış</a>
          </div>
        </header>
        {subtitle && <div className="cs-subtitle-bar"><span>{subtitle}</span></div>}
        <div className="cs-content">{children}</div>
      </div>
    </div>
  );
}
