# KLINORBIS

**Hastane Klinik Dışı Operasyon, Süreç İzleme ve SKS Yönetim Platformu**  
*Hospital Non-Clinical Operations, Cross-Unit Workflow & Compliance Platform* · [English Documentation](README.en.md)

Klinorbis, hastanelerde klinik karar alanının dışında kalan tüm günlük işleyişi — yatak ve temizlik dönüşünden hasta taşımaya, biyomedikal cihaz bakımından SKS periyodik kontrollerine ve birimler arası talep zincirine kadar — tek bir kurumsal platformda toplar.

Her işin kim tarafından alındığı, hangi birime yönlendirildiği, kimin kabul edip onayladığı ve ne kadar sürede tamamlandığı değişmez denetim kaydıyla izlenir.

> **Kapsam sınırı:** Klinorbis klinik karar, tanı, triyaj veya tedavi önerisi üretmez; tıbbi cihaz değildir. Yalnızca klinik dışı operasyon ve kalite süreçlerini yönetir.

---

## Temel Yetenekler

- **Çağrı ve Süreç İzleme Merkezi (`/izleme`):** Telefon, web veya QR üzerinden açılan taleplerin bağlantı noktasından kapanışına kadar *Alan Kişi → Yönlendiren → Kabul Eden → Onaylayan/Reddeden → Sonraki Birim* zincirini adım adım izler.
- **Yatak, Temizlik ve Hasta Taşıma (`/yatak`, `/temizlik`, `/tasima`):** Boşalan yatak için otomatik temizlik işi, yapan kişiden bağımsız kontrol onayı (görevler ayrılığı), 2 saat / 8 saat yatış sayaçları ve mobil tek dokunuşlu saha ekranları.
- **Biyomedikal Cihaz ve Teknik Bakım (`/varliklar`):** Cihaz envanteri, QR etiketleme, imzalı zimmet kaydı ve yaklaşan bakım/kalibrasyon vadelerinde otomatik iş emri.
- **SKS Periyodik Kontroller, Tıbbi Atık ve Kalite (`/sks-kalite`):** Medikal gaz, klor, bina turu kontrolleri; 48 saat / +4 °C 7 gün tıbbi atık depo takibi; görevler ayrılığına bağlı kalite dokümanı onayı; olay, şikâyet, HAP tatbikatı ve malzeme talebi yönetimi.
- **Renkli Kodlar (`/kodlar`):** Mavi, Beyaz, Pembe, Kırmızı ve Turuncu kod çağrıları, ekip bildirimi, varış/kapanış süre kaydı ve tatbikat ayrımı.
- **Türkiye Çekirdeği (`core/`):** Hastane içi veya Türkiye veri merkezinde çalışacak şekilde tasarlanmış PostgreSQL satır düzeyi güvenlik (RLS), şifreli kimlik kasası, salt okunur HL7 v2 / FHIR köprüsü ve KVKK imha/başvuru altyapısı.

---

## Güvenlik ve Veri Gizliliği

- **Birim ve rol izolasyonu:** Her kullanıcı yalnızca yetkili olduğu birimlerin kayıtlarını görür.
- **Görevler ayrılığı (SoD):** Bir işi yapan veya dokümanı hazırlayan kişi kendi kaydını onaylayamaz.
- **KVKK ve maskeleme:** T.C. kimlik, telefon, e-posta, IBAN ve kart biçimleri kayıt öncesi maskelenir.
- **Değişmez denetim zinciri:** Tüm mutasyonlar HMAC zincirli denetim günlüğüne işlenir.

---

## Kurulum ve Doğrulama

```bash
# Kök uygulama
npm ci --ignore-scripts
npm run lint
npx tsc --noEmit
npm test

# Türkiye PostgreSQL çekirdeği
npm --prefix core ci --ignore-scripts
npm --prefix core run typecheck
npm --prefix core test
```

## English Summary

**Klinorbis** is an enterprise hospital operations platform for **non-clinical workflows**: cross-unit request routing with full handoff traceability, bed turnover and independent EVS cleaning inspection, patient transport, biomedical asset/QR/custody tracking, SKS periodic compliance checks, medical waste 48h/7d timers, color codes, and quality document control. Built with Next.js (`vinext`), TypeScript, Drizzle ORM, Cloudflare Workers/D1, and an isolated PostgreSQL RLS core (`core/`) for on-premise/in-country hospital deployments. See [README.en.md](README.en.md) for the full English overview.
