"use client";
import { useSyncExternalStore } from "react";

const listen = (notify: () => void) => { window.addEventListener("popstate", notify); return () => window.removeEventListener("popstate", notify); };
/** Adres çubuğundaki parametre. Sunucu çıktısında boştur; böylece ilk çizim tarayıcıyla aynı olur (hydration uyuşmazlığı oluşmaz). */
export function useQueryParam(name: string): string {
  return useSyncExternalStore(listen, () => new URLSearchParams(window.location.search).get(name) ?? "", () => "");
}
