"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import {
  Activity,
  BedDouble,
  Briefcase,
  LayoutDashboard,
  Menu,
  ShieldAlert,
  ShieldCheck,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import "./corporate-shell.css";

export type CorporateModulePath =
  | "/merkez"
  | "/izleme"
  | "/sks-kalite"
  | "/varliklar"
  | "/kodlar"
  | "/yatak"
  | "/islerim";

type NavItem = {
  href: CorporateModulePath;
  label: string;
  shortLabel: string;
  icon: LucideIcon;
};

export const CORPORATE_NAV_ITEMS: readonly NavItem[] = [
  { href: "/merkez", label: "Komuta Merkezi", shortLabel: "Komuta", icon: LayoutDashboard },
  { href: "/izleme", label: "Süreç İzleme", shortLabel: "İzleme", icon: Activity },
  { href: "/sks-kalite", label: "SKS & Kalite", shortLabel: "SKS", icon: ShieldCheck },
  { href: "/varliklar", label: "Varlık & Cihaz", shortLabel: "Varlık", icon: Wrench },
  { href: "/kodlar", label: "Renkli Kodlar", shortLabel: "Kodlar", icon: ShieldAlert },
  { href: "/yatak", label: "Yatak & Temizlik", shortLabel: "Yatak", icon: BedDouble },
  { href: "/islerim", label: "İşlerim", shortLabel: "İşlerim", icon: Briefcase },
] as const;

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
          <Link href="/merkez" className="cs-brand" onClick={() => setDrawerOpen(false)}>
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

        <nav className="cs-nav" aria-label="Kurumsal modüller">
          <span className="cs-nav-label">Kurumsal Modüller</span>
          {CORPORATE_NAV_ITEMS.map((item) => {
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
              <Link href="/merkez">Klinorbis</Link>
              <span aria-hidden="true">/</span>
              <strong>{moduleTitle}</strong>
            </nav>

            <span className="cs-pill">
              <span className="cs-pill-dot" aria-hidden="true" />
              {badgeText ?? moduleTitle}
            </span>
          </div>

          <nav className="cs-quick-links" aria-label="Hızlı modül geçişi">
            {CORPORATE_NAV_ITEMS.map((item) => {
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
