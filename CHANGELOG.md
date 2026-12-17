# Changelog

**Русский** · [English](#english) · [中文](#中文)

Формат: [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/), версионирование — [SemVer](https://semver.org/lang/ru/).

## 1.0.2

### Совместимость

- Поддержан DeepSeek Harness **0.3.0-rc.2**: диапазон `engines.dsh` расширен до
  `^0.2.2-rc.5 || ^0.3.0-rc.2`. Плагин снова проходит проверку совместимости и
  загружается в 0.3.0.

## 1.0.1

Первый публичный выпуск: локальное распознавание текста в DeepSeek Harness одним
инструментом `ocr_image` (пакет `@successfu1/dsh-tool-ocr`) — изображения, PDF, TIFF и HEIC, без облака и без отправки
файлов куда-либо. Номер 1.0.0 пропущен: версия была удалена из npm до релиза, а npm не позволяет
публиковать удалённый номер повторно. Прежние внутренние итерации остались в истории
репозитория.

### Настройки и карточка

- Карточка настроек показывает реальное состояние движка: проверка готовности дожидается
  результата и ищет движок в том же порядке, что и инструмент — настроенный путь,
  `NBOCR_BIN`, установленная копия, `PATH`.
- Проверка новой версии в npm раз в сутки: если опубликована новее, инструмент добавляет
  строку `⬆ UPDATE AVAILABLE` в вывод, а карточка настроек показывает версию. Отключается
  настройкой `updateCheck: false`.
- Тесты изолированы от рабочего файла настроек (`DSH_OCR_SETTINGS` на временный
  документ): сохранение в карточке не меняет ожидания прогона.

### Распознавание

- Режимы `accuracy`: `fast` (PP-OCRv6 tiny), `high` (по умолчанию: v6-small,
  нормализация страницы, deskew, увеличение мелких страниц), `max` (v6-medium и
  сверка второй моделью; сильное расхождение помечает страницу `needsReview`).
- Повтор слабых строк и повтор латинских строк кириллической страницы латинской
  моделью; бюджет времени и защита от деградации — ясный текст не заменяется догадкой.
- Автоматическое определение языка страницы (русский, английский, CJK, японский).
- Авто-ориентация 0/90/180/270: ось по проекции тёмных пикселей, направление — двумя
  пробными чтениями; результат в `review.orientation`.
- `region: "x,y,w,h"` — перечитать область увеличенной.
- Опциональная vision-модель (`vlm`) для рукописи и фото: OpenAI-совместимый endpoint,
  ключ из переменной окружения, по умолчанию выключена.

### Документы и таблицы

- PDF постранично (PDFium/WebAssembly), многостраничный TIFF, HEIC/HEIF, PNG, JPEG,
  BMP, GIF, WebP; выбор страниц `pages: "1-5,9"`.
- `table: true` — Markdown-таблица по геометрии строк, в том числе с линиями сетки;
  в `high`/`max` неуверенные ячейки перечитываются отдельно (кроп + увеличение).
- `review: true` — суммы, даты, числа, количества и неуверенные строки;
  `boxes: true` — координаты строк; неуверенный текст помечается `[[...]]`.

### Настройка

- Карточка настроек в **Plugins** (страница плагина и его строка): режим, язык,
  путь к движку, каталог моделей, таймаут, авто-ориентация, перечитывание ячеек, VLM.
- Значения — `%USERPROFILE%\.dsh\ocr-cache\settings.json` поверх конфигурации плагина,
  применяются без перезапуска.
- Карточка и метаданные говорят на языке интерфейса: русский, английский, китайский;
  новый язык — новый файл `locale/<код>.json`.
- `action: "status"` — готовность, модели, источник настроек; `"check"` — реальная проба;
  `"install"` — установка движка и моделей (только своего движка, сторонние плагины
  не ставятся).

### Движок

- [nbocr](https://github.com/newbee-labs/ocr-cli) (newbee-ocr 0.2.3), PP-OCRv6
  tiny/small/medium и script-модели PP-OCRv5 (кириллица, eslav, корейский, арабский,
  деванагари, греческий, тамильский, телугу, тайский).
- Движок и модели не входят в пакет: `action: "install"` или `npm run engine:install`
  (~93 МБ моделей, кэш в `%USERPROFILE%\.dsh\ocr-cache\nbocr`).

### Требования

- DeepSeek Harness `^0.2.2-rc.5`, Node.js 22+.
- `sharp`, `@hyzyla/pdfium`, `heic-convert` ставятся как обычные зависимости плагина.

### Тесты

- 200 тестов (unit и интеграционные с реальным движком), ~15 с.

---

## English

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versioning — [SemVer](https://semver.org/).

### 1.0.2

#### Compatibility

- DeepSeek Harness **0.3.0-rc.2** is supported: `engines.dsh` widened to
  `^0.2.2-rc.5 || ^0.3.0-rc.2`. The plugin passes the compatibility check and loads in
  0.3.0 again.

### 1.0.1

First public release: local text recognition in DeepSeek Harness with a single `ocr_image`
tool (package `@successfu1/dsh-tool-ocr`) — images, PDF, TIFF and HEIC, no cloud, nothing
uploaded. Version 1.0.0 is skipped: it was unpublished from npm before the release, and npm never
allows re-publishing an unpublished version number. Earlier internal iterations stay in the
repository history.

#### Settings and card

- The settings card reports the real engine state: the readiness check awaits its result and
  looks for the engine in the same order as the tool — the configured path, `NBOCR_BIN`, the
  installed copy, `PATH`.
- A daily npm version check: when a newer version is published, the tool prepends an
  `⬆ UPDATE AVAILABLE` line to its output and the card shows the version. Turn it off with
  `updateCheck: false`.
- Tests are isolated from the working settings file (`DSH_OCR_SETTINGS` points at a temporary
  document): saving in the card no longer changes the run's expectations.

#### Recognition

- `accuracy` modes: `fast` (PP-OCRv6 tiny), `high` (default: v6-small, page normalization,
  deskew, upscale for small pages), `max` (v6-medium plus a second-model cross-check; a large
  disagreement marks the page `needsReview`).
- A retry pass over weak lines, and over the Latin lines of a Cyrillic page with the Latin
  model; a time budget and a degradation guard keep clear text from being replaced by a guess.
- Automatic page language detection (Russian, English, CJK, Japanese).
- Auto-orientation 0/90/180/270: the axis from the projection of dark pixels, the direction
  from two probe reads; the result is in `review.orientation`.
- `region: "x,y,w,h"` re-reads one area enlarged.
- An optional vision model (`vlm`) for handwriting and photos: OpenAI-compatible endpoint, key
  from an environment variable, off by default.

#### Documents and tables

- PDF page by page (PDFium/WebAssembly), multi-page TIFF, HEIC/HEIF, PNG, JPEG, BMP, GIF,
  WebP; page selection `pages: "1-5,9"`.
- `table: true` — a Markdown table built from the geometry of the lines, including ruled
  ones; in `high`/`max` unsure cells are re-read on their own (crop plus upscale).
- `review: true` — amounts, dates, numbers, quantities and unsure lines; `boxes: true` — line
  coordinates; unsure text is marked `[[...]]`.

#### Setup

- The settings card in **Plugins** (the plugin page and its row): mode, language, engine
  path, models directory, timeout, auto-orientation, cell re-reads, VLM.
- Values live in `%USERPROFILE%\.dsh\ocr-cache\settings.json` over the plugin configuration
  and apply without a restart.
- The card and the metadata speak the interface language: Russian, English, Chinese; a new
  language is a new `locale/<code>.json` file.
- `action: "status"` — readiness, models, settings source; `"check"` — a real probe;
  `"install"` — installs the engine and models (only its own engine, no third-party plugins).

#### Engine

- [nbocr](https://github.com/newbee-labs/ocr-cli) (newbee-ocr 0.2.3), PP-OCRv6
  tiny/small/medium and PP-OCRv5 script models (Cyrillic, eslav, Korean, Arabic, Devanagari,
  Greek, Tamil, Telugu, Thai).
- The engine and models are not part of the package: `action: "install"` or
  `npm run engine:install` (~93 MB of models, cached in `%USERPROFILE%\.dsh\ocr-cache\nbocr`).

#### Requirements

- DeepSeek Harness `^0.2.2-rc.5`, Node.js 22+.
- `sharp`, `@hyzyla/pdfium`, `heic-convert` are ordinary plugin dependencies.

#### Tests

- 200 tests (unit and integration against the real engine), about 15 s.

---

## 中文

格式：[Keep a Changelog](https://keepachangelog.com/en/1.1.0/)，版本号遵循 [SemVer](https://semver.org/)。

### 1.0.2

#### 兼容性

- 支持 DeepSeek Harness **0.3.0-rc.2**：`engines.dsh` 扩展为
  `^0.2.2-rc.5 || ^0.3.0-rc.2`。插件重新通过兼容性检查并在 0.3.0 中加载。

### 1.0.1

首个公开版本：在 DeepSeek Harness 中用单个 `ocr_image` 工具完成本地文字识别
（包 `@successfu1/dsh-tool-ocr`）——图片、PDF、TIFF 和 HEIC，不上传、不经过云端。
版本号重新开始；1.0.0 跳过，因为该版本在发布前已从 npm 删除，而 npm 不允许重新发布
已删除的版本号。此前的内部迭代保留在仓库历史中。

#### 设置与卡片

- 设置卡片显示引擎的真实状态：就绪检查会等待结果，并按与工具相同的顺序查找引擎——
  配置路径、`NBOCR_BIN`、已安装副本、`PATH`。
- 每天检查一次 npm 新版本：若已发布更新版本，工具会在输出中加入 `⬆ UPDATE AVAILABLE`
  行，卡片也会显示版本；可用 `updateCheck: false` 关闭。
- 测试与工作设置文件隔离（`DSH_OCR_SETTINGS` 指向临时文档）：在卡片中保存不再改变
  测试预期。

#### 识别

- `accuracy` 模式：`fast`（PP-OCRv6 tiny）、`high`（默认：v6-small、页面归一化、纠偏、
  放大过小页面）、`max`（v6-medium 并用第二个模型复核；差异过大时把页面标为
  `needsReview`）。
- 对低置信度行重读，并用拉丁模型重读西里尔页面上的拉丁行；有时间预算和防退化保护，
  清晰文本不会被猜测替换。
- 自动判断页面语言（俄语、英语、CJK、日语）。
- 自动转向 0/90/180/270：轴向由暗像素投影判断，方向由两次试读判断；结果见
  `review.orientation`。
- `region: "x,y,w,h"` 放大重读一块区域。
- 可选的视觉模型（`vlm`）用于手写和照片：OpenAI 兼容端点，密钥来自环境变量，默认关闭。

#### 文档与表格

- PDF 逐页（PDFium/WebAssembly）、多页 TIFF、HEIC/HEIF、PNG、JPEG、BMP、GIF、WebP；
  可选页 `pages: "1-5,9"`。
- `table: true` —— 按行的几何关系重建 Markdown 表格，包括带网格线的表格；在
  `high`/`max` 下不确定的单元格单独重读（裁剪并放大）。
- `review: true` —— 金额、日期、数字、数量与不确定行；`boxes: true` —— 行坐标；
  不确定文字用 `[[...]]` 标出。

#### 配置

- **Plugins** 中的设置卡片（插件页和插件行）：模式、语言、引擎路径、模型目录、超时、
  自动转向、单元格重读、VLM。
- 取值在 `%USERPROFILE%\.dsh\ocr-cache\settings.json`，覆盖插件配置，无需重启即可生效。
- 卡片与元数据使用界面语言：俄语、英语、中文；新增语言即新增 `locale/<代码>.json` 文件。
- `action: "status"` —— 就绪状态、模型、设置来源；`"check"` —— 真实探测；
  `"install"` —— 安装引擎和模型（仅安装自己的引擎，不安装第三方插件）。

#### 引擎

- [nbocr](https://github.com/newbee-labs/ocr-cli)（newbee-ocr 0.2.3）、PP-OCRv6
  tiny/small/medium 与 PP-OCRv5 各语种模型（西里尔、eslav、韩语、阿拉伯语、天城文、
  希腊语、泰米尔语、泰卢固语、泰语）。
- 引擎与模型不在包内：`action: "install"` 或 `npm run engine:install`
  （约 93 MB 模型，缓存于 `%USERPROFILE%\.dsh\ocr-cache\nbocr`）。

#### 要求

- DeepSeek Harness `^0.2.2-rc.5`，Node.js 22+。
- `sharp`、`@hyzyla/pdfium`、`heic-convert` 为普通插件依赖。

#### 测试

- 200 个测试（单元测试与对真实引擎的集成测试），约 15 秒。
