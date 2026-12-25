<p align="center">
  <img src="docs/media/jerico-logo.png" alt="شعار Jerico المتفرع ثلاثي الأبعاد بلمسة معدنية" width="120">
</p>
<h1 align="center">Jerico</h1>
<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.ko.md">한국어</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ja.md">日本語</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.de.md">Deutsch</a> · <strong>العربية</strong>
</p>
<h3 align="center" dir="rtl">فكّر بعقلية مدير تقني (CTO)، وأنجز العمل كفريق متكامل.</h3>
<p align="center" dir="rtl">نسّق عمل وكلاء الذكاء الاصطناعي الذين تستخدمهم بالفعل عبر أجهزتك الخاصة.<br>
خطّط للعمل، وقارن النتائج المستقلة، واعتمد القرارات، وسلّم التغييرات التي تم التحقق منها من مساحة عمل واحدة.</p>
<p align="center" dir="rtl">
  <a href="https://github.com/Appnova-EU-OU/jerico/releases/latest"><strong>تنزيل</strong></a> ·
  <a href="#quick-start">البدء السريع</a> ·
  <a href="https://jerico.appnova.io">فتح التطبيق المستضاف</a> ·
  <a href="mailto:hello@appnova.io">طلب الوصول إلى الخدمة المستضافة</a> ·
  <a href="docs/tutorials/README.md">17 درسًا</a> ·
  <a href="docs/client-reference.md">المرجع التقني</a> ·
  <a href="CONTRIBUTING.md">المساهمة</a>
</p>
<p align="center">
  <img src="docs/media/jerico-branches.gif" width="900" alt="تتصل أدوات Claude Code وCodex وAntigravity بمركز تحكم Jerico عبر خيوط ملوّنة.">
</p>

**عميل مفتوح المصدر + طبقة تحكم مستضافة.** هذا هو مستودع عميل Jerico وفق نموذج النواة المفتوحة (open-core): يُنشر هنا الوكيل المحلي، وتطبيق سطح المكتب، وخوادم MCP، والأدوات المشتركة. تظل واجهة الويب المستضافة وخدمات التخطيط وطابور المهام وتوزيعها والترحيل مغلقة المصدر ومتاحة بالدعوة فقط. الاستضافة الذاتية غير متاحة حاليًا. راجع [خريطة التراخيص](LICENSE.md) و[البنية المعمارية](#what-runs-where).

**فيديو رؤية Jerico (32 ثانية)**

https://github.com/user-attachments/assets/4bc0d815-9a17-4cbb-80a4-f11e55989328

[تنزيل ملف MP4 الأصلي](docs/media/jerico-brand-film.mp4) · [مصادر المواد الإعلامية](docs/media/CREDITS.md)

<sub>فيديو تعريفي توضيحي بالعلامة التجارية، وليس تنفيذًا مباشرًا أو تأييدًا من أي جهة خارجية.</sub>

<a name="why-jerico"></a>

## لماذا Jerico؟

لا يقتصر مستقبل فرق البرمجيات الصغيرة على زيادة عدد طرفيات الذكاء الاصطناعي، بل يتعلق بالقدرة على تنسيق العمل دون فقدان السياق أو التحكم.

| مجال العمل | ما يساعدك Jerico على إنجازه |
|---|---|
| **مساحة عمل واحدة، ووكلاء متعددون** | افتح أدوات البرمجة المثبتة التي تعمل عبر سطر الأوامر (CLI)، واربط الأجهزة، وراقب الجلسات المتوازية، وأدر المشاريع المختلفة. |
| **أدلة مستقلة** | استخدم Orchestration Clash لمقارنة النتائج، والتحقيق في الاختلافات، والاتفاق على إصلاح. |
| **التخطيط ثم الاعتماد ثم التنفيذ** | حوّل المواصفات إلى مهام مرتبة حسب اعتماد كل منها على الأخرى، وراجع الخطة، ووزّع المهام الجاهزة. |
| **سير عمل قابل للتكرار** | استخدم Automations (الأتمتة) وDuty Inbox (صندوق المهام) والأدوار المخصصة (personas) ومخططات الفرق القابلة لإعادة الاستخدام لتنسيق العمل المتكرر. |
| **سياق مشترك** | احتفظ بالخطط من خلال Blueprints وقواعد الفريق وسجل الأحداث (Event Log) وسياق المشروع، وتتبّع مواضع استدعاء الشيفرة وأثر الفروق (diff) باستخدام Codegraph. |
| **المراجعة والتسليم** | افحص تغييرات الملفات ومخرجات الجلسات، واستخدم المراجعين واختبارات التحقق الأولية (smoke checks) وطلبات الدمج (pull requests)، مع إبقاء القرار بيد الإنسان. |

<a name="agents"></a>

ينسّق Jerico أدوات سطر الأوامر المثبتة لديك: Claude Code وCodex وAntigravity وOpenCode وQwen وKimi وForge وGitHub Copilot CLI وAider وOllama وصدفة الأوامر العادية (shell) وPi عند تفعيلها اختياريًا. ويستخدم عادةً جلسات تسجيل الدخول الحالية لأدوات سطر الأوامر؛ أما Pi فتستخدم تسجيل دخول منفصلًا لمساحة العمل. [جدول التوافق الكامل](docs/client-reference.md#agents).

تتطلب مسارات العمل المذكورة أعلاه الخدمة المستضافة، فهي ليست مزايا مستقلة للعميل المفتوح المصدر، ولا تضمن أن الوكلاء سينتجون نتائج صحيحة.

<a name="what-it-looks-like"></a>

<a name="see-it-in-action"></a>

## شاهد كيف يعمل

<p align="center"><img src="docs/media/orchestration-run.gif" alt="يرسل Orchestrator موجز مهمة إلى ثلاث جلسات متصلة لوكلاء التنفيذ ويراقب تقاريرها" width="860"></p>

<a name="how-a-run-works-hosted"></a>

يُظهر التسجيل توزيع موجز المهمة مباشرةً، وليس اعتماد خطة مرتبة حسب التبعيات. اقرأ [كيفية التنفيذ عبر الخدمة المستضافة](docs/client-reference.md#how-a-run-works-hosted). واستكشف [المزيد من تسجيلات سير العمل المستضاف](docs/client-reference.md#what-it-looks-like) و[مكتبة الدروس الكاملة](docs/tutorials/README.md).

<a name="get-started"></a>

<a name="quick-start"></a>

## البدء السريع

قبل التثبيت، اقرأ [الإفصاح عن الأذونات وتدفق البيانات](#permissions-and-sandboxing): يعمل الوكيل المحلي بصلاحيات حسابك، دون بيئة عزل (sandbox) خاصة به.

1. ثبّت [إصدارًا منشورًا](https://github.com/Appnova-EU-OU/jerico/releases/latest) أو نفّذ الأمر التالي باستخدام Node.js 20 أو أحدث: `npm install -g bridge-agent`.
2. اطلب الوصول إلى الخدمة المستضافة عبر [hello@appnova.io](mailto:hello@appnova.io). سجّل الدخول وافتح **Connect a machine** (ربط جهاز) في تطبيق الويب ([`/connect`](https://jerico.appnova.io/connect)) ثم اختر **Generate token** (إنشاء رمز وصول).
3. ألصق رمز الوصول في التطبيق أو نفّذ `bridge-agent auth` ثم اربط جهازك.
4. أضف مشروعًا، وشغّل وكيلًا مثبتًا، وافتح طرفيته. قبل المتابعة، راجع أي مربع حوار يتعلق بالثقة أو التكامل يظهر عند تشغيل أداة سطر الأوامر للمرة الأولى.

| المنصة | تطبيق سطح المكتب | الوكيل المحلي |
|---|---|---|
| macOS 12+ (Apple silicon / Intel) | موقّع وموثّق لدى Apple | في المقدمة أو الخلفية |
| Linux | — | في المقدمة عبر npm |
| Windows 10 / 11 x64 | مثبّت غير موقّع؛ قد يتأخر إصداره عن إصدار macOS | عملية مضمّنة تعمل في الخلفية |

قد يعرض مثبّت Windows تحذيرًا بأن الناشر غير معروف؛ افحص الإصدار والملف قبل التثبيت. راجع [تفاصيل التثبيت والمنصات](docs/client-reference.md#get-started).

**التشغيل الأول:** قد يطلب منك Claude Code الوثوق بمجلد المشروع، وقد تسألك أدوات سطر الأوامر الأخرى عن عمليات التكامل. تحقق من المجلد والأذونات المطلوبة قبل قبولها، وألغِ الطلب إذا لم تكن تتوقعه. لا يعني ظهور طلب تأكيد أن الوكيل أخفق في بدء التشغيل. لا تعطّل فحوص الأمان لمجرد إكمال الإعداد الأولي.

<a name="17-guided-tutorials"></a>

## 17 درسًا إرشاديًا

تعلّم استخدام Jerico خطوة بخطوة دون مغادرة GitHub. اختر عنوان الدرس لقراءة الخطوات، أو اضغط على معاينته المتحركة لفتح مشغّل الفيديو المدمج في GitHub. يتوفر تنزيل ملف MP4 الأصلي في كل درس. نصوص الدروس المفصّلة باللغة الإنجليزية، وتتوفر ترجمة نصية بالإنجليزية والتركية للمقاطع الرسمية الستة. [تصفّح مكتبة الدروس الكاملة](docs/tutorials/README.md).

> هذه عروض توضيحية للواجهة المستضافة المتاحة بالدعوة فقط (بما في ذلك مشروع Orbit Studio التجريبي)، وليست تنفيذًا مباشرًا. تلخص ستة مقاطع رسمية قصيرة الدروس الكاملة، أما المقاطع الأحد عشر الأخرى فهي تسجيلات لإعادة العرض التفاعلي.

<a name="start-here--0104"></a>

### ابدأ هنا · 01–04

<table>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/compare-agent-terminals.md">01 · مقارنة طرفيات الوكلاء</a></strong><br><br>
      تابع Codex وClaude Code وAntigravity أثناء التحقيق في المشكلة نفسها.<br><br>
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial">شاهد على GitHub ←</a> · 0:22 · إعادة عرض تفاعلية
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/01-compare-agent-terminals.preview.webp" type="image/webp"><img src="docs/media/tutorials/01-compare-agent-terminals.webp" alt="شاهد الدرس 01: مقارنة طرفيات الوكلاء" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/connect-workspace-machine-project.md">02 · ربط مساحة العمل والجهاز والمشروع</a></strong><br><br>
      أنشئ مساحة عمل، واقرن وكيل سطح المكتب، واختر مجلد مشروع.<br><br>
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial">شاهد على GitHub ←</a> · 0:26 · إعادة عرض تفاعلية
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/02-connect-workspace-machine-project.preview.webp" type="image/webp"><img src="docs/media/tutorials/02-connect-workspace-machine-project.webp" alt="شاهد الدرس 02: ربط مساحة العمل والجهاز والمشروع" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/initialize-orchestrator-blueprint.md">03 · تهيئة Orchestrator وBlueprint</a></strong><br><br>
      ابدأ جلسة Orchestrator، واعتمد السياق، واستأنف العمل من Blueprint محفوظ.<br><br>
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial">شاهد على GitHub ←</a> · 1:10 · إعادة عرض تفاعلية
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/03-initialize-orchestrator-blueprint.preview.webp" type="image/webp"><img src="docs/media/tutorials/03-initialize-orchestrator-blueprint.webp" alt="شاهد الدرس 03: تهيئة Orchestrator وBlueprint" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/inspect-file-changes.md">04 · فحص تغييرات الملفات</a></strong><br><br>
      راجع الملفات المعدّلة وقارن فروق العمل الحالية بالفرع الرئيسي.<br><br>
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial">شاهد على GitHub ←</a> · 0:14 · إعادة عرض تفاعلية
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/04-inspect-file-changes.preview.webp" type="image/webp"><img src="docs/media/tutorials/04-inspect-file-changes.webp" alt="شاهد الدرس 04: فحص تغييرات الملفات" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="investigate-fix--review--0510"></a>

### التحقيق والإصلاح والمراجعة · 05–10

<table>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/orchestration-clash-compare-findings.md">05 · Orchestration Clash</a></strong><br><br>
      قارن النتائج المستقلة انطلاقًا من المرجع الأساسي نفسه قبل الاتفاق على الإصلاح.<br><br>
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial">شاهد على GitHub ←</a> · 1:34 · إعادة عرض تفاعلية
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/05-orchestration-clash-compare-findings.preview.webp" type="image/webp"><img src="docs/media/tutorials/05-orchestration-clash-compare-findings.webp" alt="شاهد الدرس 05: Orchestration Clash" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/implement-the-agreed-fix.md">06 · تنفيذ الإصلاح المتفق عليه</a></strong><br><br>
      سلّم المواصفات التي تم التحقق منها إلى وكيل تطوير يعمل في شجرة عمل (worktree) منفصلة.<br><br>
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial">شاهد على GitHub ←</a> · 1:19 · إعادة عرض تفاعلية
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/06-implement-the-agreed-fix.preview.webp" type="image/webp"><img src="docs/media/tutorials/06-implement-the-agreed-fix.webp" alt="شاهد الدرس 06: تنفيذ الإصلاح المتفق عليه" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/review-and-merge-pull-request.md">07 · مراجعة طلب دمج ودمجه</a></strong><br><br>
      راجع الالتزام (commit) نفسه بصورة مستقلة، ثم اطلب موافقة بشرية على الدمج.<br><br>
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial">شاهد على GitHub ←</a> · 0:52 · إعادة عرض تفاعلية
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/07-review-and-merge-pull-request.preview.webp" type="image/webp"><img src="docs/media/tutorials/07-review-and-merge-pull-request.webp" alt="شاهد الدرس 07: مراجعة طلب دمج ودمجه" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/resume-from-event-log.md">08 · استئناف العمل من سجل الأحداث (Event Log)</a></strong><br><br>
      استعد القرارات والأدلة السابقة والاختبار التالي المتفق عليه في جلسة جديدة.<br><br>
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial">شاهد على GitHub ←</a> · 0:12 · مقطع رسمي
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/08-resume-from-event-log.preview.webp" type="image/webp"><img src="docs/media/tutorials/08-resume-from-event-log.webp" alt="شاهد الدرس 08: استئناف العمل من سجل الأحداث (Event Log)" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/trace-code-with-codegraph.md">09 · تتبّع الشيفرة باستخدام Codegraph</a></strong><br><br>
      تتبّع الرموز المفهرسة ومواضع استدعائها دون إعادة قراءة كل ملف.<br><br>
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial">شاهد على GitHub ←</a> · 0:14 · مقطع رسمي
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/09-trace-code-with-codegraph.preview.webp" type="image/webp"><img src="docs/media/tutorials/09-trace-code-with-codegraph.webp" alt="شاهد الدرس 09: تتبّع الشيفرة باستخدام Codegraph" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/verify-reconnect-regression.md">10 · التحقق من تراجع وظيفي عند إعادة الاتصال</a></strong><br><br>
      كرّر اختبار إعادة الاتصال وافحص أعداد مستمعي الأحداث والصفوف الواردة في النتائج.<br><br>
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial">شاهد على GitHub ←</a> · 0:32 · إعادة عرض تفاعلية
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/10-verify-reconnect-regression.preview.webp" type="image/webp"><img src="docs/media/tutorials/10-verify-reconnect-regression.webp" alt="شاهد الدرس 10: التحقق من تراجع وظيفي عند إعادة الاتصال" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="automate--scale--1117"></a>

### الأتمتة والتوسع · 11–17

<table>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/automate-github-issue-fixes.md">11 · أتمتة قضايا GitHub باستخدام Flow</a></strong><br><br>
      اربط مراحل استقبال القضايا والتحقق والاعتماد واختبارات التحقق الأولية وطلب الدمج.<br><br>
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial">شاهد على GitHub ←</a> · 0:30 · مقطع رسمي
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/11-automate-github-issue-fixes.preview.webp" type="image/webp"><img src="docs/media/tutorials/11-automate-github-issue-fixes.webp" alt="شاهد الدرس 11: أتمتة قضايا GitHub باستخدام Flow" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/prioritize-jira-with-persona.md">12 · جدولة دور مخصص (Persona) في Jira</a></strong><br><br>
      اضبط دورًا مخصصًا ومهمة دورية، ثم افحص موجزها الصباحي.<br><br>
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial">شاهد على GitHub ←</a> · 0:20 · مقطع رسمي
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/12-prioritize-jira-with-persona.preview.webp" type="image/webp"><img src="docs/media/tutorials/12-prioritize-jira-with-persona.webp" alt="شاهد الدرس 12: جدولة دور مخصص (Persona) في Jira" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/reuse-review-team-schema.md">13 · إعادة استخدام مخطط فريق المراجعة</a></strong><br><br>
      احفظ اختيارات الوكلاء والنماذج، ثم استخدم الفريق في تحقيق مختلف.<br><br>
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial">شاهد على GitHub ←</a> · 0:34 · إعادة عرض تفاعلية
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/13-reuse-review-team-schema.preview.webp" type="image/webp"><img src="docs/media/tutorials/13-reuse-review-team-schema.webp" alt="شاهد الدرس 13: إعادة استخدام مخطط فريق المراجعة" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/resolve-conflicting-agent-reports.md">14 · حل التعارض بين تقارير الوكلاء</a></strong><br><br>
      قارن الفرضيات المتنافسة واستخدم اختبارات قابلة لإعادة الإنتاج للتحقق من الإصلاح.<br><br>
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial">شاهد على GitHub ←</a> · 0:18 · مقطع رسمي
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/14-resolve-conflicting-agent-reports.preview.webp" type="image/webp"><img src="docs/media/tutorials/14-resolve-conflicting-agent-reports.webp" alt="شاهد الدرس 14: حل التعارض بين تقارير الوكلاء" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/switch-between-project-teams.md">15 · التبديل بين فرق المشاريع</a></strong><br><br>
      تفحّص مشروعًا آخر بينما يواصل الفريق الأصلي عمله.<br><br>
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial">شاهد على GitHub ←</a> · 0:39 · إعادة عرض تفاعلية
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/15-switch-between-project-teams.preview.webp" type="image/webp"><img src="docs/media/tutorials/15-switch-between-project-teams.webp" alt="شاهد الدرس 15: التبديل بين فرق المشاريع" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/inspect-session-outputs.md">16 · فحص مخرجات الجلسات</a></strong><br><br>
      ابحث عن الوسائط والملفات الأخرى الناتجة خلال الجلسات، وصفّها وافحصها.<br><br>
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial">شاهد على GitHub ←</a> · 0:18 · مقطع رسمي
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/16-inspect-session-outputs.preview.webp" type="image/webp"><img src="docs/media/tutorials/16-inspect-session-outputs.webp" alt="شاهد الدرس 16: فحص مخرجات الجلسات" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle" dir="rtl">
      <strong><a href="docs/tutorials/control-ios-simulator.md">17 · فحص تفاعل مع محاكي iOS</a></strong><br><br>
      افتح لوحة المحاكي وتابع تسجيلًا لعملية التمرير في معرض الصور بالاتجاهين.<br><br>
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial">شاهد على GitHub ←</a> · 0:18 · إعادة عرض تفاعلية
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/17-control-ios-simulator.preview.webp" type="image/webp"><img src="docs/media/tutorials/17-control-ios-simulator.webp" alt="شاهد الدرس 17: فحص تفاعل مع محاكي iOS" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="what-runs-where"></a>

## أين يعمل كل مكوّن؟

```mermaid
flowchart LR
  B[Browser] -- HTTPS / WSS --> UI
  subgraph H[Hosted Jerico service - closed source]
    UI[Web interface] --> O[Plans, task queue and dispatch]
    O --> R[Relay]
  end
  R -- Outbound WSS --> A
  subgraph M[Your machine - open client]
    A[Local agent] --> C[AI CLIs in local terminals]
    C --> P[MCP servers and codegraph]
    D[Desktop app] -. supervises .-> A
  end
```

<a name="whats-in-this-repository"></a>

| العميل المفتوح المصدر / الحزمة | الترخيص |
|---|---|
| [الوكيل المحلي](packages/daemon) (`bridge-agent`) | MIT |
| [خادم MCP](packages/mcp-server) | Apache-2.0 |
| [Codegraph](packages/codegraph) | Apache-2.0 |
| [بيئة تشغيل Inspect](packages/inspect-runtime) | Apache-2.0 |
| [البروتوكول المشترك](packages/shared) | Apache-2.0 |
| [تطبيق سطح المكتب](apps/desktop) | Apache-2.0 |

<a name="technical-reference"></a>

### المرجع التقني

- <a name="deployment-options"></a>[خيارات النشر](docs/client-reference.md#deployment-options) · <a name="compared-with-running-agents-by-hand"></a>[مقارنة بتشغيل الوكلاء يدويًا](docs/client-reference.md#compared-with-running-agents-by-hand).
- <a name="build-and-run-from-source"></a>[البناء من الشيفرة المصدرية](docs/client-reference.md#build-and-run-from-source) · <a name="run-the-agent-against-the-hosted-service"></a>[تشغيل وكيل مبني من المصدر](docs/client-reference.md#run-the-agent-against-the-hosted-service) · <a name="run-the-tests-safely"></a>[تشغيل الاختبارات بأمان](docs/client-reference.md#run-the-tests-safely) · <a name="package-the-desktop-app-unsigned"></a>[إنشاء حزمة تطبيق سطح المكتب غير الموقّع](docs/client-reference.md#package-the-desktop-app-unsigned).
- [تفاصيل التراخيص والعلامات التجارية](LICENSE.md) · [المساهمة](CONTRIBUTING.md).

<a name="safety-stated-both-ways"></a>

<a name="security--privacy"></a>

### الأمان والخصوصية

يعمل الوكيل المحلي بحساب المستخدم الخاص بك دون بيئة عزل (sandbox). تعلّق آليات الاعتماد في الخدمة المستضافة نصوص المهام التي يتم التعرّف عليها عند نقاط مراجعة محددة؛ وهي **لا تفحص** كل أمر تنفذه أداة سطر الأوامر. قد تؤدي أوضاع التشغيل غير المراقب لأدوات سطر الأوامر إلى تعطيل طلبات التأكيد الخاصة بها. قد تمر مخرجات الطرفية والبيانات الوصفية للمشاريع المرتبطة والملفات أو بيانات المعاينة التي تطلبها في المتصفح عبر الخدمة المستضافة. وقد تقرأ فحوص الحصص المحلية بيانات اعتماد تسجيل الدخول لدى مزودي الأدوات وتستعلم من المزود المعني.

اقرأ المستندات التالية قبل ربط مساحات عمل حساسة:

- <a name="what-the-service-holds-back"></a>[المهام التي تعلّقها الخدمة بانتظار الموافقة](docs/client-reference.md#what-the-service-holds-back) · <a name="what-the-local-agent-does"></a>[ما يفعله الوكيل المحلي](docs/client-reference.md#what-the-local-agent-does).
- <a name="what-the-agent-sends-and-reads"></a>[ما يرسله الوكيل وما يقرأه](docs/client-reference.md#what-the-agent-sends-and-reads) · <a name="what-the-agent-sends-to-the-service"></a>[البيانات المرسلة إلى الخدمة](docs/client-reference.md#what-the-agent-sends-to-the-service).
- <a name="permissions-and-sandboxing"></a>[الأذونات والعزل](docs/client-reference.md#permissions-and-sandboxing) · <a name="other-ai-tools-credentials"></a>[استخدام بيانات الاعتماد](docs/client-reference.md#other-ai-tools-credentials) · [SECURITY.md](SECURITY.md).

<a name="more"></a>

<a name="join-the-community"></a>

## انضم إلى المجتمع

- [الشيفرة المصدرية والمساهمات](CONTRIBUTING.md) — ابدأ بقضية محددة النطاق وطلب دمج يتضمن إقرار المساهمة (Signed-off-by).
- [الأسئلة والأجوبة والأفكار والإعلانات](https://github.com/Appnova-EU-OU/jerico/discussions) — شارك أنماط المشاريع وملاحظاتك وأسئلتك.
- [القضايا](https://github.com/Appnova-EU-OU/jerico/issues) · [الإصدارات](https://github.com/Appnova-EU-OU/jerico/releases) · [مدونة السلوك](CODE_OF_CONDUCT.md) · [الأمان](SECURITY.md)
- [الخصوصية](https://jerico.appnova.io/privacy) · [سياسة العلامات التجارية](TRADEMARKS.md) · <a name="faq"></a>[المرجع التقني والأسئلة الشائعة](docs/client-reference.md#faq)

<p align="center" dir="rtl"><strong>منحك الذكاء الاصطناعي مزيدًا من الأيدي. ويمنحك Jerico زمام التحكم.</strong></p>
