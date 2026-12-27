// K7: koordinasyon işleri kural tablosu (istemci ve sunucu ortak; bağımlılıksız). Buradaki dakikalar yalnız ürün
// varsayılanıdır; geçerli hedef kurum ayarından okunur (lib/coord-settings.ts).
export const COORD_RULES = {
  cleaning: { label: "Temizlik", acceptMin: 15, doneMin: 45, checkMin: 15 },
  transport: { label: "Taşıma", acceptMin: 5, doneMin: 30, checkMin: 0 },
  review: { label: "İnceleme", acceptMin: 30, doneMin: 60, checkMin: 0 },
} as const;
export type CoordRules = Record<keyof typeof COORD_RULES, { label: string; acceptMin: number; doneMin: number; checkMin: number }>;
/** Hedef aşıldıktan sonra: 0 dk kişi (işi yapan ya da birim), +15 dk lider (birim sorumlusu), +30 dk yönetim. */
export const CHAIN = [{ level: 1, after: 0, who: "Kişi" }, { level: 2, after: 15, who: "Ekip lideri" }, { level: 3, after: 30, who: "Yönetim" }] as const;


// K6: taşıma ayrıntıları (operasyon bilgisi; klinik uygunluğu yetkili personel belirler).
export const TRANSPORT_MODES = { sedye: "Sedye", tekerlekli: "Tekerlekli sandalye", yatak: "Yatakla", yuruyerek: "Yürüyerek (refakatli)" } as const;
export const URGENCY = { planli: "Planlı", acil: "Acil" } as const;
export const DELAY_REASONS = { hasta_hazir_degil: "Hasta hazır değildi", personel_yok: "Taşıma personeli yoktu", ekipman_yok: "Sedye/sandalye yoktu", hedef_hazir_degil: "Hedef birim hazır değildi", asansor: "Asansör/yol sorunu", diger: "Diğer" } as const;
/** Taşıma hedef süresi (kabul + bitirme) aşıldı mı. */
export function transportLate(createdAt: number, now: number, rules: CoordRules = COORD_RULES) { return now - createdAt > (rules.transport.acceptMin + rules.transport.doneMin) * 60_000; }

/** İş kaydındaki durum nedeni kodlarının ekranda görünen karşılığı; listede olmayan metin (ör. gerekçe) olduğu gibi gösterilir. */
export const REASON_TEXT: Record<string, string> = {
  WAIT_ACCEPT: "Kabul bekliyor", WAIT_TARGET: "Hedef birimin kararı bekleniyor", WAIT_INSPECTION: "Bağımsız kontrol bekliyor", IN_PROGRESS: "Çalışma sürüyor", DONE: "Tamamlandı",
  TARGET_REJECTED: "Hedef birim reddetti", RESERVATION_EXPIRED: "Yatak ayırma süresi doldu", ASSIGNED_BY_LEADER: "Birim sorumlusu atadı", SOURCE_CORRECTION: "Kaynak kayıt düzeltildi",
  SOURCE_RECONCILED: "Mutabakatla kapandı", HBYS_MATCHED: "HBYS kaydıyla eşleşti",
};
export const reasonText = (reason: string | null | undefined) => (reason ? REASON_TEXT[reason] ?? reason : "");
/** HBYS olayı ve sonuç kodlarının karşılığı. */
export const EVENT_TEXT: Record<string, string> = { "discharge.recorded": "Taburcu kaydı", "departure.confirmed": "Fiziksel ayrılış", "occupancy.confirmed": "Doluluk doğrulaması", cancel: "Kaynak iptali", correction: "Kaynak düzeltmesi" };
export const RESULT_TEXT: Record<string, string> = { OK: "Uygulandı", PENDING: "Sırada", OUT_OF_ORDER: "Eski sürüm; uygulanmadı", SOURCE_TIME_REGRESSION: "Kaynak saati geriye gitti; inceleniyor", SOURCE_REVIEW_REQUIRED: "Mutabakat gerekli", BED_MAPPING_MISSING: "Yatak eşlemesi bulunamadı" };
