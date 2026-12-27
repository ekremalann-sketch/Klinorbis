"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import {
  Activity,
  BedDouble,
  Bell,
  Briefcase,
  Building2,
  LayoutDashboard,
  LogOut,
  Menu,
  ShieldAlert,
  ShieldCheck,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import { chatGPTSignOutPath } from "./auth-paths";
import "./corporate-shell.css";

export type CorporateModulePath =
  | "/merkez"
  | "/birimim"
  | "/izleme"
  | "/sks-kalite"
  | "/varliklar"
  | "/kodlar"
  | "/yatak"
  | "/islerim"
  | "/temizlik"
  | "/tasima";

type NavItem = {
  href: CorporateModulePath;
  label: string;
  shortLabel: string;
  icon: LucideIcon;
  roles?: readonly string[];
};

export const CORPORATE_NAV_ITEMS: readonly NavItem[] = [
  { href: "/merkez", label: "Komuta Merkezi", shortLabel: "Komuta", icon: LayoutDashboard, roles: ["operations_manager", "privacy_officer", "security_officer"] },
  { href: "/birimim", label: "Birimim", shortLabel: "Birimim", icon: Building2, roles: ["operations_manager", "unit_manager"] },
  { href: "/islerim", label: "İşlerim", shortLabel: "İşlerim", icon: Briefcase, roles: ["operations_manager", "unit_manager", "clinician", "call_agent"] },
  { href: "/izleme", label: "Süreç İzleme", shortLabel: "İzleme", icon: Activity },
  { href: "/yatak", label: "Yatak & Temizlik", shortLabel: "Yatak", icon: BedDouble, roles: ["operations_manager", "unit_manager", "clinician", "call_agent"] },
  { href: "/sks-kalite", label: "SKS & Kalite", shortLabel: "SKS", icon: ShieldCheck },
  { href: "/varliklar", label: "Varlık & Cihaz", shortLabel: "Varlık", icon: Wrench, roles: ["operations_manager", "unit_manager", "clinician", "call_agent"] },
  { href: "/kodlar", label: "Renkli Kodlar", shortLabel: "Kodlar", icon: ShieldAlert, roles: ["operations_manager", "unit_manager", "clinician", "call_agent"] },
] as const;

type ShellActor = { label: string; role: string; unitCodes: string[] };

const ROLE_LABELS: Record<string, string> = {
  operations_manager: "Operasyon Yöneticisi",
  unit_manager: "Birim Sorumlusu",
  clinician: "Klinisyen",
  call_agent: "Operasyon Görevlisi",
  privacy_officer: "KVKK Sorumlusu",
  security_officer: "Bilgi Güvenliği",
};

export function homePathForRole(role?: string): CorporateModulePath {
  if (role === "unit_manager") return "/birimim";
  if (role === "clinician" || role === "call_agent") return "/islerim";
  return "/merkez";
}

export function visibleNavForRole(role?: string) {
  if (!role) return CORPORATE_NAV_ITEMS;
  return CORPORATE_NAV_ITEMS.filter((item) => !item.roles || item.roles.includes(role));
}

type CorporateShellProps = {
  activePath: CorporateModulePath;
  moduleTitle: string;
  subtitle?: string;
  badgeText?: string;
  children: ReactNode;
};

export default function CorporateShell({
  activePath,
  moduleTitle,
  subtitle,
  badgeText,
  children,
}: CorporateShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [actor, setActor] = useState<ShellActor | null>(null);
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    let alive = true;
    fetch("/api/notifications", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ unread?: number; actor?: ShellActor }>) : null))
      .then((d) => {
        if (!alive || !d) return;
        setUnread(Number(d.unread ?? 0));
        if (d.actor) setActor(d.actor);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDrawerOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen]);

  const homePath = homePathForRole(actor?.role);
  const navItems = visibleNavForRole(actor?.role);
  const signOutHref = chatGPTSignOutPath("/");

  return (
    <div className="cs-shell">
      {drawerOpen && (
        <div
          className="cs-backdrop"
          aria-hidden="true"
          onClick={() => setDrawerOpen(false)}
        />
      )}

      <aside
        id="corporate-sidebar"
        className="cs-sidebar"
        data-open={drawerOpen ? "true" : "false"}
        aria-label="Kurumsal modül menüsü"
      >
        <div className="cs-brand-row">
          <Link href={homePath} className="cs-brand" onClick={() => setDrawerOpen(false)}>
            <span className="cs-brand-mark" aria-hidden="true">K</span>
            <span className="cs-brand-text">
              <b>KLINORBIS</b>
              <small>Operasyon Kulesi</small>
            </span>
          </Link>
          <button
            type="button"
            className="cs-close-btn"
            aria-label="Menüyü kapat"
            onClick={() => setDrawerOpen(false)}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {actor && (
          <div className="cs-user-card" aria-label="Oturum bilgisi">
            <b>{actor.label}</b>
            <small>
              {ROLE_LABELS[actor.role] ?? actor.role}
              {actor.unitCodes.length ? ` · ${actor.unitCodes.join(", ")}` : ""}
            </small>
          </div>
        )}

        <nav className="cs-nav" aria-label="Kurumsal modüller">
          <span className="cs-nav-label">Kurumsal Modüller</span>
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = item.href === activePath;
            return (
              <Link
                key={item.href}
                href={item.href}
                className="cs-nav-link"
                aria-current={isActive ? "page" : undefined}
                onClick={() => setDrawerOpen(false)}
              >
                <Icon className="cs-nav-icon" aria-hidden="true" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="cs-sidebar-foot">
          <a className="cs-logout-btn" href={signOutHref} target="_top">
            <LogOut size={15} aria-hidden="true" />
            <span>Çıkış yap</span>
          </a>
          <b>Klinik Dışı Operasyon</b>
          Yalnız koordinasyon, süreç izleme ve SKS denetim kaydı yürütülür; klinik karar üretilmez.
        </div>
      </aside>

      <div className="cs-body">
        <header className="cs-topbar">
          <div className="cs-topbar-left">
            <button
              type="button"
              className="cs-menu-btn"
              aria-label="Kurumsal menüyü aç"
              aria-controls="corporate-sidebar"
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen((prev) => !prev)}
            >
              <Menu size={18} aria-hidden="true" />
            </button>

            <nav className="cs-breadcrumb" aria-label="Konum izi">
              <Link href={homePath}>Klinorbis</Link>
              <span aria-hidden="true">/</span>
              <strong>{moduleTitle}</strong>
            </nav>

            <span className="cs-pill">
              <span className="cs-pill-dot" aria-hidden="true" />
              {badgeText ?? moduleTitle}
            </span>
          </div>

          <div className="cs-topbar-right">
            <nav className="cs-quick-links" aria-label="Hızlı modül geçişi">
              {navItems.slice(0, 5).map((item) => {
                const isActive = item.href === activePath;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className="cs-quick-link"
                    aria-current={isActive ? "page" : undefined}
                  >
                    {item.shortLabel}
                  </Link>
                );
              })}
            </nav>

            <Link href="/inbox" className="cs-bell-link" aria-label={`Bildirimler (${unread} okunmamış)`}>
              <Bell size={16} aria-hidden="true" />
              {unread > 0 && <span className="cs-bell-badge">{unread > 99 ? "99+" : unread}</span>}
            </Link>

            {actor && (
              <span className="cs-top-user" title={`${actor.label} (${ROLE_LABELS[actor.role] ?? actor.role})`}>
                {actor.label}
              </span>
            )}

            <a className="cs-top-logout" href={signOutHref} target="_top">
              Çıkış
            </a>
          </div>
        </header>

        {subtitle && (
          <div className="cs-subtitle-bar">
            <span>{subtitle}</span>
          </div>
        )}

        <div className="cs-content">{children}</div>
      </div>
    </div>
  );
}
