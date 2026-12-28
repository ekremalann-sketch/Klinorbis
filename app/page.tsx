import Link from "next/link";
import { SiteFooter as Footer, SiteHeader as Header } from "./site-chrome";
import "./landing.css";

// Ana sayfa: hastanın girişinden sonucuna uzanan akış. Görseller gerçek ekranların sadeleştirilmiş HTML karşılığıdır; kayıtlar sentetiktir.
// Yalnız çalışan bölümler anlatılır. Klinorbis klinik karar üretmez; dış sistem bağlantısı yoksa öyle yazılır.
const path = [
  ["Kabul", "Randevulu veya randevusuz kayıt, provizyon durumu ve branş sırası."],
  ["Muayene", "Hekim sıradaki hastayı çağırır, kaydını kendi şablonuyla yazar."],
  ["İstem", "Laboratuvar, görüntüleme, konsültasyon ve işlem tek ekrandan istenir."],
  ["Numune ve çekim", "Barkodlu numune kabulü, ret gerekçesi, görüntüleme randevusu."],
  ["Sonuç ve onay", "Sonucu giren onaylayamaz; uzman onayından sonra hekime bildirilir."],
  ["Çıkış", "Epikriz, hizmet dökümü, tahsilat ve fiziksel çıkış kaydı."],
];
const screens = [
  ["Poliklinik", "Sıra, bekleme süresi, muayene kaydı ve gelen sonuçlar hekimin tek ekranında."],
  ["Laboratuvar", "İstem, numune, çalışma, sonuç ve uzman onayı. Referans aralığını laboratuvar girer."],
  ["Görüntüleme", "Randevu, çekim, rapor yazımı ve ikinci uzmanın onayı."],
  ["Hasta dosyası", "Muayene, istem, sonuç, işlem, reçete notu, yatış ve belgeler sekmeli tek dosyada."],
  ["Vezne", "Yapılan hizmet katalog fiyatıyla döküme düşer; tahsilat makbuz numarasıyla kaydedilir."],
  ["İstatistik", "Branş dağılımı, bekleme ve tetkik süresi, iş yükü, gelmeyen hasta. Excel'e aktarılır."],
];

export default function Home() {
  return <main className="marketing-shell lp">
    <Header />
    <section className="lp-hero"><div className="lp-lead"><h1>Hastanın girişinden sonucuna kadar tek akış</h1><p>Kabul, muayene, tetkik istemi, sonuç, yapılan işlem, tahsilat ve çıkış aynı hasta dosyasında ilerler. Her adımın sahibi, saati ve süresi görünür.</p><div className="hero-buttons"><Link href="/giris" className="hero-primary">Çalışma alanına giriş</Link></div></div><TodayView /></section>
    <section className="lp-section" id="akis"><h2>Bir hastanın yolu</h2><ol className="lp-path">{path.map(([a, b], i) => <li key={a}><b>{i + 1}</b><div><strong>{a}</strong><span>{b}</span></div></li>)}</ol></section>
    <section className="lp-section lp-alt"><div className="lp-two"><div><h2>Tetkik istemi kaybolmaz</h2><p>Numune barkodla eşleşmeden kabul edilmez. Reddedilen numunenin gerekçesi istemi yapan hekime gider. Hedef süresini aşan istem ana ekranda ayrı görünür.</p><p>Onaysız sonuç hekime açılmaz. Onaydan sonra hekime bildirim gider ve gördüğü kaydedilir.</p></div><LabView /></div></section>
    <section className="lp-section" id="platform"><h2>Birimlerin ekranları</h2><div className="lp-screens">{screens.map(([a, b]) => <article key={a}><h3>{a}</h3><p>{b}</p></article>)}</div></section>
    <section className="lp-section lp-alt"><div className="lp-two lp-rev"><StatsView /><div><h2>Bekleme ve sonuç süreleri kayıttan hesaplanır</h2><p>Ortanca ve 90. yüzdelik süreler, branş dağılımı, hekim ve birim iş yükü tarih, branş ve birime göre süzülür. Kayıt yoksa ekran sayı üretmez, “veri yok” yazar.</p></div></div></section>
    <section className="lp-section" id="guven"><h2>Yetki ve ürün sınırı</h2><div className="lp-bounds"><article><h3>İçerik izleyen ekibe açıktır</h3><p>Muayene kaydını ve sonuçları hastayı izleyen ekip görür. Vezne ve kayıt birimi görmez; her dosya açılışı kaydedilir.</p></article><article><h3>Karar yetkili personelindir</h3><p>Sistem tanı, tedavi veya öncelik önermez, sonucu yorumlamaz. Aralık karşılaştırması yalnız laboratuvarın girdiği sayılarla yapılır.</p></article><article><h3>Bağlantılar açıkça yazılır</h3><p>Bugün MEDULA, e-Nabız ve e-Reçete bağlantısı yoktur. Kayıtlar takma hasta koduyla tutulur.</p></article></div><p className="lp-support">Yatak, temizlik, hasta taşıma, depo, cihaz bakımı ve kalite takibi destek hizmetleri olarak aynı uygulamadadır.</p></section>
    <section className="lp-section lp-alt" id="pilot"><h2>Kuruma geçiş</h2><ol className="lp-path lp-short">{[["Birim ve yetki", "Personel, birimler ve görevler tanımlanır."], ["Hizmet kataloğu", "Tetkik, işlem, fiyat ve hedef süreler girilir."], ["Kontrollü kullanım", "Seçilen poliklinikte takma kodlu kayıtla denenir."], ["Ölçüm ve karar", "Süreler ölçülür, genişletmeye kurum karar verir."]].map(([a, b], i) => <li key={a}><b>{i + 1}</b><div><strong>{a}</strong><span>{b}</span></div></li>)}</ol></section>
    <Footer home />
  </main>;
}

function Frame({ title, side, children }: { title: string; side?: string; children: React.ReactNode }) { return <figure className="lp-frame"><figcaption><b>{title}</b><span>{side ?? "Sentetik kayıtlar"}</span></figcaption>{children}</figure>; }
const T = ({ tone, children }: { tone?: string; children: React.ReactNode }) => <i data-tone={tone}>{children}</i>;

function TodayView() {
  return <Frame title="Bugünün hastaları"><div className="lp-strip">{[["58", "Bugün gelen"], ["7", "Bekleyen"], ["11", "Sonuç bekliyor"], ["31 dk", "Ortanca bekleme"]].map(([a, b]) => <div key={b}><b>{a}</b><span>{b}</span></div>)}</div>
    <div className="lp-scroll"><table><thead><tr><th>Hasta</th><th>Birim</th><th>Durum</th><th>Bekleme</th><th>Tetkik</th></tr></thead><tbody>{[["HST-SIM-604", "Kardiyoloji", "Muayene bekliyor", "warn", "18 dk", "—"], ["HST-SIM-731", "İç Hastalıkları", "Sonuç bekliyor", "info", "24 dk", "2/3 hazır"], ["HST-SIM-558", "Ortopedi", "İşlemde", "info", "31 dk", "—"], ["HST-SIM-692", "Genel Cerrahi", "Yatıyor", "", "12 dk", "4/4 hazır"], ["HST-SIM-815", "Nöroloji", "Çıkış yaptı", "ok", "27 dk", "1/1 hazır"]].map(([a, b, c, t, e, f]) => <tr key={a}><td><b>{a}</b></td><td>{b}</td><td><T tone={t}>{c}</T></td><td>{e}</td><td>{f}</td></tr>)}</tbody></table></div></Frame>;
}
function LabView() {
  return <Frame title="Laboratuvar iş listesi"><div className="lp-scroll"><table><thead><tr><th>Hasta</th><th>Hizmet</th><th>Barkod</th><th>Durum</th></tr></thead><tbody>{[["HST-SIM-731", "Biyokimya paneli", "N2612284F19C02", "Uzman onayı bekliyor", "info"], ["HST-SIM-640", "Tam kan sayımı", "N261228A07D31B", "Kabul edildi", "info"], ["HST-SIM-577", "TSH", "—", "İstendi", "warn"], ["HST-SIM-902", "CRP", "—", "Numune reddedildi", "bad"]].map(([a, b, c, d, t]) => <tr key={a}><td><b>{a}</b></td><td>{b}</td><td>{c}</td><td><T tone={t}>{d}</T></td></tr>)}</tbody></table></div></Frame>;
}
function StatsView() {
  const days = [44, 52, 49, 57, 61, 18, 16, 47, 55, 58];
  return <Frame title="Günlük başvuru" side="Sentetik veri"><svg viewBox="0 0 420 150" role="img" aria-label="On günlük sentetik başvuru sayıları grafiği"><line x1="0" x2="420" y1="128" y2="128" />{days.map((d, i) => <g key={i}><rect x={i * 42 + 9} y={128 - d * 1.7} width="24" height={d * 1.7} rx="3" /><text x={i * 42 + 21} y={122 - d * 1.7} textAnchor="middle">{d}</text><text x={i * 42 + 21} y="144" textAnchor="middle">{14 + i}.12</text></g>)}</svg></Frame>;
}
