// Hasta akışı adımları (istemci ve sunucu ortak; bağımlılıksız).
export const STEP_LABELS = {
  provizyon: "Provizyon sorunu", poliklinik: "Poliklinik muayenesi", "tetkik-gotur": "Tetkike götürme", tetkik: "Tetkik", "tetkik-getir": "Tetkikten geri getirme",
  yatis: "Servise yatış", "yatis-tasima": "Servise götürme", "taburcu-evrak": "Taburcu evrakı", "taburcu-ilac": "Taburcu ilaçları", "taburcu-ulasim": "Taburcu ulaşımı", "taburcu-vezne": "Vezne işlemleri", cikis: "Fiziksel çıkış",
} as const;
export type StepKind = keyof typeof STEP_LABELS;
export const DISCHARGE_STEPS: StepKind[] = ["taburcu-evrak", "taburcu-ilac", "taburcu-ulasim", "taburcu-vezne"];
export const DELIVERY_STEPS: StepKind[] = ["tetkik-gotur", "tetkik-getir", "yatis-tasima"];
export const TEST_KINDS = { numune: "Numune (kan, idrar, doku…)", hasta: "Hasta birime gider (görüntüleme, işlem)" } as const;
export const PROVISION_ERRORS = { sistem: "Sistem yanıt vermiyor", hak: "Hak sahipliği doğrulanamadı", belge: "Belge veya sevk eksik", diger: "Diğer" } as const;
export const STEP_STATUS: Record<string, string> = { acik: "Kabul bekliyor", islemde: "Sürüyor", onay_bekliyor: "Onay bekliyor", tamamlandi: "Tamamlandı", reddedildi: "Geri çevrildi / iptal" };
