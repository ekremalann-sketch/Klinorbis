// Hasta akışı adımları (istemci ve sunucu ortak; bağımlılıksız).
export const STEP_LABELS = {
  provizyon: "Provizyon sorunu", poliklinik: "Poliklinik muayenesi", "tetkik-gotur": "Tetkike götürme", tetkik: "Tetkik", "tetkik-getir": "Tetkikten geri getirme",
  yatis: "Servise yatış", "yatis-tasima": "Servise götürme", "taburcu-evrak": "Taburcu evrakı", "taburcu-ilac": "Taburcu ilaçları", "taburcu-ulasim": "Taburcu ulaşımı", "taburcu-vezne": "Vezne işlemleri", cikis: "Fiziksel çıkış",
  lab: "Laboratuvar istemi", goruntuleme: "Görüntüleme istemi", konsultasyon: "Konsültasyon isteği", islem: "İşlem / müdahale",
} as const;
export type StepKind = keyof typeof STEP_LABELS;
export const DISCHARGE_STEPS: StepKind[] = ["taburcu-evrak", "taburcu-ilac", "taburcu-ulasim", "taburcu-vezne"];
export const DELIVERY_STEPS: StepKind[] = ["tetkik-gotur", "tetkik-getir", "yatis-tasima"];
export const TEST_KINDS = { numune: "Numune (kan, idrar, doku…)", hasta: "Hasta birime gider (görüntüleme, işlem)" } as const;
export const PROVISION_ERRORS = { sistem: "Sistem yanıt vermiyor", hak: "Hak sahipliği doğrulanamadı", belge: "Belge veya sevk eksik", diger: "Diğer" } as const;
export const STEP_STATUS: Record<string, string> = { acik: "Kabul bekliyor", islemde: "Sürüyor", onay_bekliyor: "Onay bekliyor", tamamlandi: "Tamamlandı", reddedildi: "Geri çevrildi / iptal" };
/** Hasta dosyasındaki istemlerden açılan adımlar: kendi iş listelerinden yürür (lib/clinical-file.ts). */
export const ORDER_KINDS = ["lab", "goruntuleme", "konsultasyon", "islem"] as const;
export type OrderKind = (typeof ORDER_KINDS)[number];
export const isOrderKind = (kind: string | null | undefined): kind is OrderKind => (ORDER_KINDS as readonly string[]).includes(kind ?? "");
export const ORDER_PATHS: Record<OrderKind, string> = { lab: "/laboratuvar", goruntuleme: "/goruntuleme", konsultasyon: "/konsultasyon", islem: "/konsultasyon" };
/** İstem durumları. Son durumlar: onaylandi, cevaplandi, yapildi, iptal. */
export const ORDER_STATUS: Record<string, string> = {
  istendi: "İstendi", numune_alindi: "Numune alındı", numune_reddedildi: "Numune reddedildi", kabul_edildi: "Kabul edildi", calisildi: "Çalışıldı", sonuc_girildi: "Uzman onayı bekliyor",
  siraya_alindi: "Randevu verildi", cekildi: "Çekim yapıldı", rapor_yazildi: "Rapor onayı bekliyor", onaylandi: "Sonuçlandı", cevaplandi: "Cevaplandı", yapildi: "Yapıldı", iptal: "İptal",
};
export const ORDER_FINAL = ["onaylandi", "cevaplandi", "yapildi", "iptal"];
export const RECORD_KINDS = { muayene: "Muayene kaydı", recete: "Reçete / ilaç notu", izlem: "İzlem notu", epikriz: "Epikriz" } as const;
export type RecordKind = keyof typeof RECORD_KINDS;
export const PAYMENT_METHODS = { nakit: "Nakit", kart: "Kart", havale: "Havale / EFT", kurum: "Kurum / sigorta payı" } as const;
