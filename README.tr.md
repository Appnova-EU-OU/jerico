<p align="center">
  <img src="docs/media/jerico-logo.png" alt="Jerico metalik, üç boyutlu dallanan logosu" width="120">
</p>
<h1 align="center">Jerico</h1>
<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.ko.md">한국어</a> · <strong>Türkçe</strong> · <a href="README.ja.md">日本語</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.de.md">Deutsch</a> · <a href="README.ar.md">العربية</a>
</p>
<h3 align="center">CTO gibi düşün. Bir ekip gibi ürün çıkar.</h3>
<p align="center">Halihazırda kullandığın yapay zekâ ajanlarını kendi makinelerin arasında koordine et.<br>
Tek bir çalışma alanından işleri planla, bağımsız bulguları karşılaştır, kararları onayla ve doğrulanmış değişiklikleri teslim et.</p>
<p align="center">
  <a href="https://github.com/Appnova-EU-OU/jerico/releases/latest"><strong>İndir</strong></a> ·
  <a href="#quick-start">Hızlı başlangıç</a> ·
  <a href="https://jerico.appnova.io">Barındırılan uygulamayı aç</a> ·
  <a href="mailto:hello@appnova.io">Barındırılan hizmete erişim iste</a> ·
  <a href="docs/tutorials/README.md">17 eğitim</a> ·
  <a href="docs/client-reference.md">Teknik referans</a> ·
  <a href="CONTRIBUTING.md">Katkıda bulun</a>
</p>
<p align="center">
  <img src="docs/media/jerico-branches.gif" width="900" alt="Claude Code, Codex ve Antigravity, renkli dallar üzerinden Jerico kontrol merkezine bağlanır.">
</p>

**Açık kaynak istemci + barındırılan kontrol katmanı.** Bu depo Jerico’nun açık çekirdek (open-core) istemci deposudur: yerel ajan, masaüstü uygulaması, MCP sunucuları ve ortak araçlar burada yayımlanır. Barındırılan web arayüzü, planlama, görev kuyruğu, görev dağıtımı ve aktarma (relay) hizmeti kapalı kaynak olarak kalır ve yalnızca davetle kullanılabilir. Şu anda kendi sunucunda barındırma (self-hosting) seçeneği yoktur. [Lisans haritasına](LICENSE.md) ve [mimariye](#what-runs-where) göz at.

**Jerico vizyon filmi (32 saniye)**

https://github.com/user-attachments/assets/4bc0d815-9a17-4cbb-80a4-f11e55989328

[Orijinal MP4 dosyasını indir](docs/media/jerico-brand-film.mp4) · [Medya kaynakları](docs/media/CREDITS.md)

<sub>Örnek niteliğinde bir marka filmidir; canlı çalıştırmayı veya herhangi bir üçüncü tarafın desteğini göstermez.</sub>

## Neden Jerico?

Küçük yazılım ekiplerinin geleceği yalnızca daha fazla yapay zekâ terminaline sahip olmak değil, bağlamı ve kontrolü kaybetmeden işleri koordine edebilmektir.

| İş akışı | Jerico ile neler yapabilirsin? |
|---|---|
| **Tek çalışma alanı, çok sayıda ajan** | Yüklü kodlama CLI’larını aç, makineleri bağla, paralel oturumları izle ve farklı projeleri yönet. |
| **Bağımsız kanıtlar** | Orchestration Clash ile bulguları karşılaştır, görüş ayrılıklarını araştır ve bir düzeltme üzerinde uzlaş. |
| **Planla → onayla → uygula** | Bir spesifikasyonu bağımlılık sırasına göre düzenlenmiş işlere dönüştür, planı incele ve hazır görevleri dağıt. |
| **Tekrarlanabilir iş akışları** | Automations, Duty Inbox, personalar ve yeniden kullanılabilir ekip şemalarıyla düzenli işleri koordine et. |
| **Ortak bağlam** | Blueprint’ler, ekip kuralları, Event Log ve proje bağlamıyla planları koru; Codegraph ile çağıran kodları ve değişikliklerin etkisini incele. |
| **İnceleme ve teslimat** | Dosya değişikliklerini ve oturum çıktılarını incele; inceleyici ajanları, temel işlev kontrollerini (smoke test) ve pull request’leri insan kararıyla yönet. |

<a name="agents"></a>

Jerico, yüklü CLI’larını koordine eder: Claude Code, Codex, Antigravity, OpenCode, Qwen, Kimi, Forge, GitHub Copilot CLI, Aider, Ollama, standart shell ve isteğe bağlı Pi. Genellikle mevcut CLI oturumlarını kullanır; Pi için çalışma alanına özgü ayrı bir oturum açma işlemi gerekir. [Tam uyumluluk matrisi](docs/client-reference.md#agents).

Yukarıdaki iş akışları barındırılan hizmeti içerir. Açık kaynak istemcinin bağımsız olarak sunduğu özellikler değildir ve ajanların doğru sonuç üreteceğini garanti etmez.

<a name="what-it-looks-like"></a>

## Jerico’yu iş başında gör

<p align="center"><img src="docs/media/orchestration-run.gif" alt="Orchestrator, bağlı üç çalışan ajan oturumuna görev özetini gönderir ve raporları izler" width="860"></p>

<a name="how-a-run-works-hosted"></a>

Kayıt, bağımlılık sırasına göre düzenlenmiş bir planın onayını değil, görev özetinin doğrudan dağıtılmasını gösterir. [Barındırılan bir çalıştırmanın nasıl işlediğini](docs/client-reference.md#how-a-run-works-hosted) oku. [Barındırılan iş akışlarının diğer kayıtlarını](docs/client-reference.md#what-it-looks-like) ve [tüm eğitim kütüphanesini](docs/tutorials/README.md) keşfet.

<a name="get-started"></a>

<a name="quick-start"></a>

## Hızlı başlangıç

Kurulumdan önce [izinler ve veri akışı açıklamasını](#permissions-and-sandboxing) oku: yerel ajan, kendisine ait bir sandbox olmadan kullanıcı hesabının izinleriyle çalışır.

1. Bir [sürümü](https://github.com/Appnova-EU-OU/jerico/releases/latest) yükle veya Node.js 20 ve üzeri ile `npm install -g bridge-agent` komutunu çalıştır.
2. Barındırılan hizmete erişim için [hello@appnova.io](mailto:hello@appnova.io) adresine başvur. Oturum aç, web uygulamasında **Connect a machine** (Makine bağla) bölümünü ([`/connect`](https://jerico.appnova.io/connect)) aç ve **Generate token** (Token oluştur) seçeneğini seç.
3. Token’ı uygulamaya yapıştır veya `bridge-agent auth` komutunu çalıştırarak makineni bağla.
4. Bir proje ekle, yüklü bir ajanı başlat ve terminalini aç. İlerlemeden önce CLI’ın ilk çalıştırmada gösterdiği güven veya entegrasyon iletişim kutularını incele.

| Platform | Masaüstü | Yerel ajan |
|---|---|---|
| macOS 12+ (Apple silicon / Intel) | İmzalı ve Apple noter onayından geçmiş (notarized) | Ön planda veya arka planda |
| Linux | — | npm üzerinden ön planda |
| Windows 10 / 11 x64 | İmzasız yükleyici; sürüm macOS sürümünden daha geç çıkabilir | Pakete dahil arka plan işlemi |

Windows yükleyicisi bilinmeyen yayımcı uyarısı gösterebilir; yüklemeden önce sürümü ve dosyayı incele. [Kurulum ve platform ayrıntılarına](docs/client-reference.md#get-started) göz at.

**İlk çalıştırma:** Claude Code proje klasörüne güvenmeni isteyebilir, diğer CLI’lar ise entegrasyonlarla ilgili onay isteyebilir. Kabul etmeden önce klasörü ve istenen izinleri kontrol et; beklenmedik bir durum varsa iptal et. Böyle bir istem, ajanın başlatılamadığının kanıtı değildir. Yalnızca ilk kurulumu tamamlamak için güvenlik kontrollerini devre dışı bırakma.

## 17 adım adım eğitim

GitHub’dan ayrılmadan Jerico’yu adım adım öğren. Adımları okumak için eğitim başlığını seç veya GitHub’ın yerleşik video oynatıcısını açmak için hareketli önizlemeye tıkla. Her eğitimde orijinal MP4 dosyasını indirme seçeneği bulunur. Ayrıntılı eğitim metinleri İngilizcedir; mevcut olduğu yerlerde İngilizce ve Türkçe altyazılar da sunulur. [Tüm eğitim kütüphanesine göz at](docs/tutorials/README.md).

> Bunlar yalnızca davetle erişilebilen barındırılan arayüzün örnek gösterimleridir (Orbit Studio demo projesi dahil); canlı çalıştırma değildir. Altı resmî kısa video ayrıntılı eğitimlerin özetini sunar; diğer on bir video etkileşimli tekrarın kayıtlarıdır.

### Buradan başla · 01–04

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/compare-agent-terminals.md">01 · Ajan terminallerini karşılaştır</a></strong><br><br>
      Codex, Claude Code ve Antigravity aynı issue’yu araştırırken çalışmalarını takip et.<br><br>
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial">GitHub’da izle →</a> · 0:22 · Etkileşimli tekrar
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/01-compare-agent-terminals.preview.webp" type="image/webp"><img src="docs/media/tutorials/01-compare-agent-terminals.webp" alt="Eğitimi izle 01: Ajan terminallerini karşılaştır" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/connect-workspace-machine-project.md">02 · Çalışma alanını, makineyi ve projeyi bağla</a></strong><br><br>
      Bir çalışma alanı oluştur, masaüstü ajanını eşleştir ve bir proje klasörü seç.<br><br>
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial">GitHub’da izle →</a> · 0:26 · Etkileşimli tekrar
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/02-connect-workspace-machine-project.preview.webp" type="image/webp"><img src="docs/media/tutorials/02-connect-workspace-machine-project.webp" alt="Eğitimi izle 02: Çalışma alanını, makineyi ve projeyi bağla" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/initialize-orchestrator-blueprint.md">03 · Orchestrator’ı başlat ve Blueprint oluştur</a></strong><br><br>
      Bir Orchestrator oturumu başlat, bağlamı onayla ve kayıtlı bir Blueprint üzerinden devam et.<br><br>
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial">GitHub’da izle →</a> · 1:10 · Etkileşimli tekrar
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/03-initialize-orchestrator-blueprint.preview.webp" type="image/webp"><img src="docs/media/tutorials/03-initialize-orchestrator-blueprint.webp" alt="Eğitimi izle 03: Orchestrator’ı başlat ve Blueprint oluştur" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-file-changes.md">04 · Dosya değişikliklerini incele</a></strong><br><br>
      Değiştirilen dosyaları incele ve çalışma alanındaki farkları (diff) main dalıyla karşılaştır.<br><br>
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial">GitHub’da izle →</a> · 0:14 · Etkileşimli tekrar
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/04-inspect-file-changes.preview.webp" type="image/webp"><img src="docs/media/tutorials/04-inspect-file-changes.webp" alt="Eğitimi izle 04: Dosya değişikliklerini incele" width="360"></picture></a>
    </td>
  </tr>
</table>

### Araştır, düzelt ve incele · 05–10

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/orchestration-clash-compare-findings.md">05 · Orchestration Clash</a></strong><br><br>
      Düzeltme üzerinde uzlaşmadan önce aynı referans sürümdeki bağımsız bulguları karşılaştır.<br><br>
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial">GitHub’da izle →</a> · 1:34 · Etkileşimli tekrar
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/05-orchestration-clash-compare-findings.preview.webp" type="image/webp"><img src="docs/media/tutorials/05-orchestration-clash-compare-findings.webp" alt="Eğitimi izle 05: Orchestration Clash" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/implement-the-agreed-fix.md">06 · Üzerinde uzlaşılan düzeltmeyi uygula</a></strong><br><br>
      Doğrulanmış spesifikasyonu ayrı bir worktree’deki geliştirici ajanına aktar.<br><br>
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial">GitHub’da izle →</a> · 1:19 · Etkileşimli tekrar
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/06-implement-the-agreed-fix.preview.webp" type="image/webp"><img src="docs/media/tutorials/06-implement-the-agreed-fix.webp" alt="Eğitimi izle 06: Üzerinde uzlaşılan düzeltmeyi uygula" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/review-and-merge-pull-request.md">07 · Pull request’i incele ve birleştir</a></strong><br><br>
      Aynı commit’i bağımsız olarak incele, ardından birleştirme için insan onayı iste.<br><br>
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial">GitHub’da izle →</a> · 0:52 · Etkileşimli tekrar
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/07-review-and-merge-pull-request.preview.webp" type="image/webp"><img src="docs/media/tutorials/07-review-and-merge-pull-request.webp" alt="Eğitimi izle 07: Pull request’i incele ve birleştir" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resume-from-event-log.md">08 · Event Log üzerinden devam et</a></strong><br><br>
      Önceki kararları, kanıtları ve üzerinde uzlaşılan bir sonraki testi yeni bir oturumda geri yükle.<br><br>
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial">GitHub’da izle →</a> · 0:12 · Resmî kısa video
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/08-resume-from-event-log.preview.webp" type="image/webp"><img src="docs/media/tutorials/08-resume-from-event-log.webp" alt="Eğitimi izle 08: Event Log üzerinden devam et" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/trace-code-with-codegraph.md">09 · Codegraph ile kodun izini sür</a></strong><br><br>
      Her dosyayı yeniden okumadan indekslenmiş sembolleri ve bunları çağıran kodları takip et.<br><br>
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial">GitHub’da izle →</a> · 0:14 · Resmî kısa video
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/09-trace-code-with-codegraph.preview.webp" type="image/webp"><img src="docs/media/tutorials/09-trace-code-with-codegraph.webp" alt="Eğitimi izle 09: Codegraph ile kodun izini sür" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/verify-reconnect-regression.md">10 · Yeniden bağlanma regresyonunu doğrula</a></strong><br><br>
      Yeniden bağlanma testini tekrarla ve raporlanan dinleyici ile satır sayılarını incele.<br><br>
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial">GitHub’da izle →</a> · 0:32 · Etkileşimli tekrar
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/10-verify-reconnect-regression.preview.webp" type="image/webp"><img src="docs/media/tutorials/10-verify-reconnect-regression.webp" alt="Eğitimi izle 10: Yeniden bağlanma regresyonunu doğrula" width="360"></picture></a>
    </td>
  </tr>
</table>

### Otomatikleştir ve ölçeklendir · 11–17

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/automate-github-issue-fixes.md">11 · Flow ile GitHub issue’larını otomatikleştir</a></strong><br><br>
      Issue alımını, doğrulamayı, onayı, smoke test’leri ve pull request’i birbirine bağla.<br><br>
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial">GitHub’da izle →</a> · 0:30 · Resmî kısa video
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/11-automate-github-issue-fixes.preview.webp" type="image/webp"><img src="docs/media/tutorials/11-automate-github-issue-fixes.webp" alt="Eğitimi izle 11: Flow ile GitHub issue’larını otomatikleştir" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/prioritize-jira-with-persona.md">12 · Jira personasını zamanla</a></strong><br><br>
      Bir persona ve yinelenen Duty görevi yapılandır, ardından sabah görev özetini incele.<br><br>
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial">GitHub’da izle →</a> · 0:20 · Resmî kısa video
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/12-prioritize-jira-with-persona.preview.webp" type="image/webp"><img src="docs/media/tutorials/12-prioritize-jira-with-persona.webp" alt="Eğitimi izle 12: Jira personasını zamanla" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/reuse-review-team-schema.md">13 · İnceleme ekibi şemasını yeniden kullan</a></strong><br><br>
      Ajan ve model seçimlerini kaydet, ardından ekibi farklı bir araştırmada kullan.<br><br>
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial">GitHub’da izle →</a> · 0:34 · Etkileşimli tekrar
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/13-reuse-review-team-schema.preview.webp" type="image/webp"><img src="docs/media/tutorials/13-reuse-review-team-schema.webp" alt="Eğitimi izle 13: İnceleme ekibi şemasını yeniden kullan" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resolve-conflicting-agent-reports.md">14 · Çelişen ajan raporlarını çözümle</a></strong><br><br>
      Birbiriyle yarışan hipotezleri karşılaştır ve düzeltmeyi kontrol etmek için tekrarlanabilir testler kullan.<br><br>
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial">GitHub’da izle →</a> · 0:18 · Resmî kısa video
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/14-resolve-conflicting-agent-reports.preview.webp" type="image/webp"><img src="docs/media/tutorials/14-resolve-conflicting-agent-reports.webp" alt="Eğitimi izle 14: Çelişen ajan raporlarını çözümle" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/switch-between-project-teams.md">15 · Proje ekipleri arasında geçiş yap</a></strong><br><br>
      İlk ekip çalışmayı sürdürürken başka bir projeyi kontrol et.<br><br>
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial">GitHub’da izle →</a> · 0:39 · Etkileşimli tekrar
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/15-switch-between-project-teams.preview.webp" type="image/webp"><img src="docs/media/tutorials/15-switch-between-project-teams.webp" alt="Eğitimi izle 15: Proje ekipleri arasında geçiş yap" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-session-outputs.md">16 · Oturum çıktılarını incele</a></strong><br><br>
      Oturumlar sırasında üretilen medya ve diğer dosyaları bul, filtrele ve incele.<br><br>
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial">GitHub’da izle →</a> · 0:18 · Resmî kısa video
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/16-inspect-session-outputs.preview.webp" type="image/webp"><img src="docs/media/tutorials/16-inspect-session-outputs.webp" alt="Eğitimi izle 16: Oturum çıktılarını incele" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/control-ios-simulator.md">17 · iOS Simulator etkileşimini incele</a></strong><br><br>
      Simülatör panelini aç ve her iki yöndeki kayıtlı galeri kaydırma hareketini takip et.<br><br>
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial">GitHub’da izle →</a> · 0:18 · Etkileşimli tekrar
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/17-control-ios-simulator.preview.webp" type="image/webp"><img src="docs/media/tutorials/17-control-ios-simulator.webp" alt="Eğitimi izle 17: iOS Simulator etkileşimini incele" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="what-runs-where"></a>

## Hangi bileşen nerede çalışır?

```mermaid
flowchart LR
  B["Tarayıcı"] -- HTTPS / WSS --> UI
  subgraph H["Barındırılan Jerico hizmeti - kapalı kaynak"]
    UI["Web arayüzü"] --> O["Planlar, görev kuyruğu ve dağıtımı"]
    O --> R["Aktarma (relay)"]
  end
  R -- Giden WSS --> A
  subgraph M["Senin makinen - açık kaynak istemci"]
    A["Yerel ajan"] --> C["Yerel terminallerde yapay zekâ CLI’ları"]
    C --> P["MCP sunucuları ve Codegraph"]
    D["Masaüstü uygulaması"] -. denetler .-> A
  end
```

<a name="whats-in-this-repository"></a>

| Açık kaynak istemci / paket | Lisans |
|---|---|
| [Yerel ajan](packages/daemon) (`bridge-agent`) | MIT |
| [MCP sunucusu](packages/mcp-server) | Apache-2.0 |
| [Codegraph](packages/codegraph) | Apache-2.0 |
| [Inspect çalışma zamanı](packages/inspect-runtime) | Apache-2.0 |
| [Ortak protokol](packages/shared) | Apache-2.0 |
| [Masaüstü uygulaması](apps/desktop) | Apache-2.0 |

### Teknik referans

- <a name="deployment-options"></a>[Dağıtım seçenekleri](docs/client-reference.md#deployment-options) · <a name="compared-with-running-agents-by-hand"></a>[Ajanları elle çalıştırmayla karşılaştırma](docs/client-reference.md#compared-with-running-agents-by-hand).
- <a name="build-and-run-from-source"></a>[Kaynak koddan derle](docs/client-reference.md#build-and-run-from-source) · <a name="run-the-agent-against-the-hosted-service"></a>[Kaynak koddan derlenen ajanı çalıştır](docs/client-reference.md#run-the-agent-against-the-hosted-service) · <a name="run-the-tests-safely"></a>[Testleri güvenle çalıştır](docs/client-reference.md#run-the-tests-safely) · <a name="package-the-desktop-app-unsigned"></a>[İmzasız masaüstü uygulamasını paketle](docs/client-reference.md#package-the-desktop-app-unsigned).
- [Lisans ve marka haklarının ayrıntıları](LICENSE.md) · [Katkıda bulunma](CONTRIBUTING.md).

<a name="safety-stated-both-ways"></a>

### Güvenlik ve gizlilik

Yerel ajan, bir sandbox olmadan kullanıcı hesabınla çalışır. Barındırılan hizmetteki onaylar, tanınan görev metinlerini tanımlı kontrol noktalarında duraklatır; bir CLI’ın çalıştırdığı her komutu **incelemez**. Gözetimsiz CLI modları, kendi onay istemlerini devre dışı bırakabilir. Terminal çıktısı, bağlantılı proje meta verileri ve tarayıcıda talep ettiğin dosyalar veya önizleme verileri barındırılan hizmet üzerinden geçebilir. Yerel kota kontrolleri, sağlayıcı oturum açma kimlik bilgilerini okuyabilir ve ilgili sağlayıcıyı sorgulayabilir.

Hassas çalışma alanlarını bağlamadan önce bunları oku:

- <a name="what-the-service-holds-back"></a>[Hizmetin beklemeye aldığı görevler](docs/client-reference.md#what-the-service-holds-back) · <a name="what-the-local-agent-does"></a>[Yerel ajanın yaptığı işlemler](docs/client-reference.md#what-the-local-agent-does).
- <a name="what-the-agent-sends-and-reads"></a>[Ajanın gönderdiği ve okuduğu veriler](docs/client-reference.md#what-the-agent-sends-and-reads) · <a name="what-the-agent-sends-to-the-service"></a>[Hizmete gönderilen veriler](docs/client-reference.md#what-the-agent-sends-to-the-service).
- <a name="permissions-and-sandboxing"></a>[İzinler ve sandbox kullanımı](docs/client-reference.md#permissions-and-sandboxing) · <a name="other-ai-tools-credentials"></a>[Kimlik bilgilerinin kullanımı](docs/client-reference.md#other-ai-tools-credentials) · [SECURITY.md](SECURITY.md).

<a name="more"></a>

## Topluluğa katıl

- [Kaynak kod ve katkılar](CONTRIBUTING.md) — belirli bir konuya odaklanan issue ve Signed-off-by içeren bir pull request ile başla.
- [Sorular ve yanıtlar, fikirler ve duyurular](https://github.com/Appnova-EU-OU/jerico/discussions) — projelerde kullandığın yöntemleri, geri bildirimlerini ve sorularını paylaş.
- [Issue’lar](https://github.com/Appnova-EU-OU/jerico/issues) · [Sürümler](https://github.com/Appnova-EU-OU/jerico/releases) · [Davranış kuralları](CODE_OF_CONDUCT.md) · [Güvenlik](SECURITY.md)
- [Gizlilik](https://jerico.appnova.io/privacy) · [Marka politikası](TRADEMARKS.md) · <a name="faq"></a>[Teknik referans ve SSS](docs/client-reference.md#faq)

<p align="center"><strong>Yapay zekâ sana daha fazla iş gücü sundu. Jerico ise kontrolü sana verir.</strong></p>
