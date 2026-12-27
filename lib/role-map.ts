// Rol haritası: istemci ve sunucu ortak kullanır (veri tabanı bağımlılığı yok).
export type RoleKey = "operations_manager" | "unit_manager" | "clinician" | "call_agent" | "privacy_officer" | "security_officer";
/** Rol haritası: kim nerede çalışır, ne yapar, neyi yapamaz. Arayüz ve README aynı kaynağı kullanır. */
export const ROLE_MAP: Record<RoleKey, { title: string; home: string; homePath: string; does: string[]; cannot: string[] }> = {
  operations_manager: {
    title: "Operasyon Yöneticisi",
    home: "Operasyon Merkezi (dikkat şeridi, akışlar, birimler)", homePath: "/merkez",
    does: ["Tüm birimleri ve hastaneleri görür", "Personel ekler, rol ve birim atar, pasife alır", "İnsan onayı verir, devirleri izler ve iptal eder", "Otomasyonu durdurur/başlatır, güvenlik olaylarını görür"],
    cannot: ["Kendi hesabını pasife alamaz veya rolünü düşüremez"],
  },
  unit_manager: {
    title: "Birim Sorumlusu",
    home: "Birimim (kendi birimlerinin işleri)", homePath: "/birimim",
    does: ["Birim kuyruğundaki talepleri üstlenir, işler, sonuçlandırır, başka birime aktarır", "Birimindeki insan onaylarını verir", "Vardiya devri başlatır ve kabul eder"],
    cannot: ["Başka birimin kayıtlarını göremez", "Personel ve rol atayamaz"],
  },
  clinician: {
    title: "Hekim",
    home: "İşlerim ve insan onayları", homePath: "/islerim",
    does: ["Kritik adımda insan onayı verir veya reddeder", "Birim taleplerini işler", "Vardiya devri başlatır ve kabul eder"],
    cannot: ["Sistem tanı veya tedavi kararı üretmez; karar klinik personeldedir", "Başka birimin kayıtlarını göremez"],
  },
  call_agent: {
    title: "Birim Görevlisi",
    home: "İşlerim (temizlik ve taşımada kendi iş ekranı)", homePath: "/islerim",
    does: ["Biriminin işlerini yürütür; çağrı merkezinde çağrı karşılar, talep açar, yönlendirir", "Kendi birimindeki talepleri üstlenir ve işler", "Vardiya devri başlatır ve kabul eder"],
    cannot: ["İnsan onayı veremez (kritik karar)", "Başka birimin kayıtlarını göremez"],
  },
  privacy_officer: {
    title: "KVKK Yetkilisi",
    home: "KVKK ve Etik · Denetim İzleri", homePath: "/privacy",
    does: ["Tüm birimleri salt okunur izler", "Denetim izini ve maskeleme kurallarını denetler", "Rapor dışa aktarır"],
    cannot: ["Talep, onay veya devir üzerinde işlem yapamaz (görev ayrılığı)"],
  },
  security_officer: {
    title: "Bilgi Güvenliği Yetkilisi",
    home: "Siber Güvenlik Merkezi", homePath: "/security",
    does: ["Güvenlik olaylarını ve webhook durumunu izler", "Otomasyonu acil durdurma anahtarıyla durdurur ve yeniden başlatır", "Denetim izini okur"],
    cannot: ["Talep, onay veya devir üzerinde işlem yapamaz (görev ayrılığı)"],
  },
};

