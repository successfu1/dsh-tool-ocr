# Распознавание текста — плагин OCR для DeepSeek Harness

**Русский** · [English](#english) · [中文](#中文)

Читает текст со сканов, фотографий, скриншотов и PDF **на вашем компьютере**: без
облака и без отправки файлов куда-либо. Нужен, когда модель не видит картинку —
например, вы работаете с локальной моделью или не хотите выкладывать документ наружу.

Плагин даёт модели инструмент `ocr_image`: изображение → текст, который можно
цитировать, искать по нему и считать.

## Быстрый старт

1. **Установите плагин** — в DSH: **Plugins → Add plugin** → `@successfu1/dsh-tool-ocr`
   (или `npm install @successfu1/dsh-tool-ocr`; без npm — архив `.tgz` из
   [Releases](https://github.com/successfu1/dsh-tool-ocr/releases)).
2. **Скачайте движок** один раз — попросите модель выполнить `ocr_image({ action: "install" })`
   (около 93 МБ моделей) или, из папки плагина, `npm run engine:install`.
3. **Попросите модель** — «прочитай текст с этого скриншота», «что написано на фото
   квитанции?». Дальше плагин сам подсказывает модели, как его вызвать.

Движок и модели ставятся один раз; после этого распознавание работает без интернета.

## Что умеет

| | |
|---|---|
| **Форматы** | PNG, JPEG, BMP, GIF, WebP, TIFF, PDF, HEIC/HEIF |
| **Многостраничные** | PDF и TIFF постранично, выбор страниц: `pages: "1-5,9"` |
| **Языки** | русский, английский, китайский, японский и ещё ~60 — язык определяется сам |
| **Точность** | три режима: `fast` (быстро), `high` (по умолчанию), `max` (трудные сканы) |
| **Повёрнутая страница** | выравнивается автоматически (0°/90°/180°/270°) |
| **Таблицы** | собираются в Markdown, неуверенные ячейки перечитываются отдельно |
| **Проверка** | список сумм, дат, чисел и сомнительных строк; координаты строк |
| **Помощь модели** | картинка из переписки, папка-приёмник, статус и проверка движка |

Текст, в котором движок не уверен, помечается `[[вот так]]` — такие места стоит
перепроверить глазами.

## Как пользоваться

**Просто попросите.** Модель сама вызовет плагин, если вы приложили картинку или
указали файл:

- «прочитай текст с этого скриншота»
- «выпиши таблицу из счёта в PDF»
- «что написано на этом фото?»

**Если нужен точный вызов** — один инструмент с понятными параметрами:

```js
ocr_image({ path: "C:\\Документы\\счёт.pdf", pages: "1-3" })   // первые три страницы
ocr_image({ path: "C:\\Скан.png", table: true })                // и таблицей в Markdown
ocr_image({ path: "C:\\Фото.jpg", accuracy: "max", review: true }) // суммы и даты
ocr_image({ path: "C:\\Скан.png", region: "120,340,800,200" })   // только фрагмент
```

**Картинка из чата.** Если изображение уже приложено к сообщению, передайте его
идентификатор: `ocr_image({ attachment_id: "sha256:…" })` — плагин сам найдёт файл.

**Без пути.** Положите файл в `~/.dsh/ocr-inbox` (на Windows —
`C:\Users\<вы>\.dsh\ocr-inbox`) и вызовите `ocr_image({})` — возьмётся самый свежий.

## Параметры

| Параметр | По умолчанию | Что делает |
|---|---|---|
| `path` | — | путь к файлу |
| `attachment_id` | — | картинка из переписки вместо `path` |
| `language` | `auto` | код языка (`rus`, `eng`, `chi_sim`) или `rus+eng`; `auto` — определить самому |
| `accuracy` | `high` | `fast`, `high`, `max` |
| `pages` | все | `"1-5"`, `"7"`, `"1-5,9"` |
| `region` | — | `"x,y,w,h"` — распознать только область |
| `table` | `false` | добавить Markdown-таблицу |
| `boxes` | `false` | добавить строки с координатами и уверенностью |
| `review` | `false` | добавить суммы, даты, числа и сомнительные строки |
| `vlm` | `false` | прочитать страницу vision-моделью (рукопись, фото) |
| `action` | `recognize` | `status` — готовность, `check` — проба, `install` — движок |
| `max_text_chars` | 200 000 | ограничение длины ответа |

## Настройки

В **Plugins** у плагина есть карточка настроек: режим точности, язык, путь к движку,
каталог моделей, таймаут, авто-ориентация, перечитывание ячеек и vision-модель.
Изменения применяются сразу, перезапуск не нужен.

Значения хранятся в `~/.dsh/ocr-cache/settings.json` и перекрывают
конфигурацию плагина: поле, которое карточка не записывала, продолжает брать значение
из `cordis.patch.yml`. Карточка говорит на языке интерфейса (русский, английский,
китайский); новый язык — это новый файл `locale/<код>.json`.

## Приватность

По умолчанию всё локально: файл читает движок на этом же компьютере, в интернет уходят
только загрузки движка и моделей. Данные покидают машину только если вы сами включите
vision-модель (`vlm`) — тогда изображение отправляется на указанный вами адрес.

Раз в сутки плагин делает один запрос в npm — узнать, не вышла ли новая версия (без
данных о файлах). Отключается настройкой `updateCheck: false` в конфигурации плагина.

Маршрут настроек карточки слушает тот же Web-сервер, что и панель, и отвергает
межсайтовые запросы, но своей аутентификации не имеет — как и остальные локальные
настройки DSH. Не выставляйте харнесс в сеть без пароля, если это важно.

## Ограничения

- **Рукопись** локальный движок читает плохо — для неё нужна vision-модель.
- **Сложная вёрстка** (формулы, колонки, многоуровневые таблицы) не разбирается:
  плагин читает текст, а не структуру документа. Для научных PDF обычно нужен MinerU
  или похожий инструмент — это отдельный плагин, ставить его или нет, решаете вы.
- **Word, Excel, ODF** не поддерживаются: их читает плагин Office в DSH.
- **Мелкий шрифт** и плохие фото иногда требуют режима `max`.
- **Кириллица** читается моделью PP-OCRv5, у неё нет «большого» тира: прирост дают
  предобработка страницы и повторное чтение, а не размер модели.

## Для разработчиков

- Требования: DeepSeek Harness `^0.2.2-rc.5` или `^0.3.0-rc.2`, Node.js 22+.
- Зависимости — обычные: `sharp`, `@hyzyla/pdfium`, `heic-convert` (нативные модули не
  нужны, движок вызывается отдельным процессом через сервис `subprocess`).
- Репозиторий и есть исходник: `npm test` (187 тестов, включая интеграционные с реальным
  движком) и `npm run engine:install`.
- Готовый для установки набор собирается в `dist/`: `node scripts/build-release.mjs`
  (расхождения с исходником — `--check`, другой каталог — `--out <папка>`). Ровно те же
  36 файлов даёт `npm pack`.
- Архитектура: `index.js` — инструмент и сервис настроек; `lib/` — конвейер
  (рендер страниц → подготовка изображения → движок → повторные проходы → линии,
  таблицы, проверка); `client.js` — карточка настроек в браузере.

Подробности поведения, точности и замеров — в [docs/DETAIL.md](docs/DETAIL.md).
История версий — [CHANGELOG.md](CHANGELOG.md). Лицензия — MIT, см. [LICENSE](LICENSE).

---

## О репозитории

Это репозиторий **официальной сборки** плагина: здесь лежит ровно тот набор файлов, который
публикуется в npm (`npm i @successfu1/dsh-tool-ocr`). Исходники, тесты и CI ведутся в
приватном репозитории и сюда не попадают.

Как убедиться, что пакет соответствует этой сборке:

- `npm pack @successfu1/dsh-tool-ocr@1.0.0` даёт тот же набор файлов — список в `package.json`,
  поле `files`;
- в тарболле есть `package.json` с версией и `CHANGELOG.md` с историей изменений.

Вопросы и отчёты об ошибках — в Issues этого репозитория.

## English

[Русский](#русский) · **English** · [中文](#中文)

Reads text from scans, photos, screenshots and PDFs **on your own computer**: no cloud,
nothing uploaded. It is for the case where the model cannot see an image — a local model,
or a document you are not willing to send anywhere.

The plugin gives the model one tool, `ocr_image`: an image in, text out, ready to quote,
search and count.

### Quick start

1. **Install the plugin** — in DSH: **Plugins → Add plugin** → `@successfu1/dsh-tool-ocr`
   (or `npm install @successfu1/dsh-tool-ocr`; without npm, the `.tgz` from
   [Releases](https://github.com/successfu1/dsh-tool-ocr/releases)).
2. **Fetch the engine once** — ask the model to run `ocr_image({ action: "install" })`
   (about 93 MB of models), or run `npm run engine:install` in the plugin folder.
3. **Ask the model** — "read the text in this screenshot", "what does this receipt say?".
   The plugin already teaches the model how to call it.

The engine and its models are a one-time download; after that recognition works offline.

### What it does

| | |
|---|---|
| **Formats** | PNG, JPEG, BMP, GIF, WebP, TIFF, PDF, HEIC/HEIF |
| **Multi-page** | PDF and TIFF page by page, select pages: `pages: "1-5,9"` |
| **Languages** | Russian, English, Chinese, Japanese and ~60 more — detected automatically |
| **Accuracy** | three modes: `fast` (quick), `high` (default), `max` (hard scans) |
| **Sideways pages** | straightened automatically (0°/90°/180°/270°) |
| **Tables** | rebuilt as Markdown; uncertain cells are re-read on their own |
| **Review** | amounts, dates, numbers and doubtful lines; line coordinates on request |
| **Convenience** | an image from the conversation, an inbox folder, engine status and check |

Text the engine is unsure about is marked `[[like this]]` — worth a second look.

### How to use it

**Just ask.** The model calls the plugin by itself when you attach an image or point at a
file:

- "read the text in this screenshot"
- "pull the table out of this PDF invoice"
- "what is written on this photo?"

**When you want an exact call**, there is one tool with plain parameters:

```js
ocr_image({ path: "C:\\Docs\\invoice.pdf", pages: "1-3" })   // first three pages
ocr_image({ path: "C:\\scan.png", table: true })              // plus a Markdown table
ocr_image({ path: "C:\\photo.jpg", accuracy: "max", review: true }) // amounts and dates
ocr_image({ path: "C:\\scan.png", region: "120,340,800,200" }) // just one area
```

**An image from the chat.** If the picture is already attached to the message, pass its id:
`ocr_image({ attachment_id: "sha256:…" })`.

**No path at all.** Drop a file into `~/.dsh/ocr-inbox` (on Windows:
`C:\Users\<you>\.dsh\ocr-inbox`) and call `ocr_image({})` — the newest file is used.

### Parameters

| Parameter | Default | What it does |
|---|---|---|
| `path` | — | file to read |
| `attachment_id` | — | the attached image instead of `path` |
| `language` | `auto` | a code (`rus`, `eng`, `chi_sim`) or `rus+eng`; `auto` detects it |
| `accuracy` | `high` | `fast`, `high`, `max` |
| `pages` | all | `"1-5"`, `"7"`, `"1-5,9"` |
| `region` | — | `"x,y,w,h"` — read one area only |
| `table` | `false` | append a Markdown table |
| `boxes` | `false` | append lines with coordinates and confidence |
| `review` | `false` | append amounts, dates, numbers and doubtful lines |
| `vlm` | `false` | read the page with a vision model (handwriting, photos) |
| `action` | `recognize` | `status`, `check` (real probe), `install` (engine) |
| `max_text_chars` | 200,000 | response length limit |

### Settings

**Plugins** carries the plugin's own card: accuracy mode, language, engine path, models
directory, timeout, auto-orientation, table cell re-reads and the vision model. Changes
apply immediately — no restart.

Values live in `~/.dsh/ocr-cache/settings.json` and override the plugin
configuration: a field the card never wrote keeps taking its value from
`cordis.patch.yml`. The card speaks the interface language (Russian, English, Chinese);
a new language is a new `locale/<tag>.json` file.

### Privacy

Everything is local by default: the engine runs on this machine, and only engine and model
downloads use the network. Data leaves only if you enable the vision model (`vlm`) — then
the image is sent to the endpoint you configured.

Once a day the plugin makes one request to npm to see whether a newer version exists (it
carries no file data). Turn it off with `updateCheck: false` in the plugin configuration.

The card's settings route is served by the same Web server as the panel and refuses
cross-site requests, but it has no authentication of its own — like the rest of DSH's local
settings. Do not expose the harness to a network without a password if that matters.

### Limitations

- **Handwriting**: the local engine reads it poorly; that is what the vision model is for.
- **Complex layout** (formulas, columns, nested tables) is not analysed: the plugin reads
  text, not document structure. Scientific PDFs usually want MinerU or a similar tool —
  a separate plugin, and your choice to install it.
- **Word, Excel, ODF** are not supported; DSH's Office plugin handles those.
- **Small print** and poor photos sometimes need the `max` mode.
- **Cyrillic** is read by the PP-OCRv5 model, which has no larger tier: gains come from
  page normalization and re-reads, not from model size.

### For developers

- Requirements: DeepSeek Harness `^0.2.2-rc.5` или `^0.3.0-rc.2`, Node.js 22+.
- Dependencies are ordinary packages: `sharp`, `@hyzyla/pdfium`, `heic-convert`. No native
  module is compiled here — the OCR engine runs as a separate process through DSH's
  `subprocess` service.
- The repository is the source: `npm test` (187 tests, including integration runs against
  the real engine) and `npm run engine:install`.
- The installable folder is built into `dist/`: `node scripts/build-release.mjs`
  (`--check` reports drift, `--out <dir>` writes elsewhere). `npm pack` produces the same
  36 files as a tarball.
- Architecture: `index.js` — the tool and the settings service; `lib/` — the pipeline
  (page rendering → image preparation → engine → re-read passes → lines, tables, review);
  `client.js` — the settings card in the browser.

Behaviour, accuracy details and measurements: [docs/DETAIL.md](docs/DETAIL.md) (in Russian).
Version history: [CHANGELOG.md](CHANGELOG.md). License: MIT, see [LICENSE](LICENSE).

---

## About this repository

This is the **official build** repository of the plugin: it holds exactly the files published
to npm (`npm i @successfu1/dsh-tool-ocr`). Sources, tests and CI live in a private repository
and are not published here.

To check that the npm package matches this build:

- `npm pack @successfu1/dsh-tool-ocr@1.0.0` produces the same file set — listed in the
  `files` field of `package.json`;
- the tarball contains `package.json` with the version and `CHANGELOG.md` with the history.

Questions and bug reports: the Issues of this repository.

## 中文

[Русский](#русский) · [English](#english) · **中文**

在**本机**读取扫描件、照片、截图和 PDF 中的文字：不上传、不经过云端。适用于模型看不到
图片的情况——本地模型，或你不愿把文档发到外部的场合。

插件给模型一个工具 `ocr_image`：输入图片，输出可以直接引用、搜索和统计的文字。

### 快速开始

1. **安装插件** —— 在 DSH 中：**Plugins → Add plugin** → `@successfu1/dsh-tool-ocr`
   （或 `npm install @successfu1/dsh-tool-ocr`；没有 npm 时用
   [Releases](https://github.com/successfu1/dsh-tool-ocr/releases) 页面的 `.tgz` 包）。
2. **下载一次引擎** —— 让模型执行 `ocr_image({ action: "install" })`（约 93 MB 模型），
   或在插件目录运行 `npm run engine:install`。
3. **直接请模型读** —— “读一下这张截图里的文字”“这张收据上写了什么？”。
   插件已经告诉模型该怎么调用。

引擎和模型只需下载一次，之后识别完全离线。

### 能做什么

| | |
|---|---|
| **格式** | PNG、JPEG、BMP、GIF、WebP、TIFF、PDF、HEIC/HEIF |
| **多页** | PDF 与 TIFF 逐页处理，可选择：`pages: "1-5,9"` |
| **语言** | 俄语、英语、中文、日语等约 60 种——自动判断 |
| **精度** | 三档：`fast`（快）、`high`（默认）、`max`（难读的扫描件） |
| **歪斜页面** | 自动转正（0°/90°/180°/270°） |
| **表格** | 重建为 Markdown；不确定的单元格单独重读 |
| **检查** | 金额、日期、数字与可疑行；可按需输出行坐标 |
| **便利** | 直接读对话中的图片、收件目录、引擎状态与自检 |

引擎不确定的文字会标成 `[[这样]]`，值得人工再看一眼。

### 怎么用

**直接说就行。** 只要你附上图片或指出文件，模型会自己调用插件：

- “读一下这张截图里的文字”
- “把这份 PDF 发票里的表格提取出来”
- “这张照片上写了什么？”

**需要精确调用时**，只有一个工具，参数都很直白：

```js
ocr_image({ path: "C:\\Docs\\invoice.pdf", pages: "1-3" })   // 前三页
ocr_image({ path: "C:\\scan.png", table: true })              // 同时输出 Markdown 表格
ocr_image({ path: "C:\\photo.jpg", accuracy: "max", review: true }) // 金额与日期
ocr_image({ path: "C:\\scan.png", region: "120,340,800,200" }) // 只读一块区域
```

**对话中的图片。** 图片已经附在消息里时，传它的标识：
`ocr_image({ attachment_id: "sha256:…" })`。

**完全不给路径。** 把文件放进 `~/.dsh/ocr-inbox`（Windows：
`C:\Users\<你>\.dsh\ocr-inbox`），调用 `ocr_image({})` 即可读取最新的文件。

### 参数

| 参数 | 默认值 | 说明 |
|---|---|---|
| `path` | — | 文件路径 |
| `attachment_id` | — | 用对话中的图片代替 `path` |
| `language` | `auto` | 语言代码（`rus`、`eng`、`chi_sim`）或 `rus+eng`；`auto` 自动判断 |
| `accuracy` | `high` | `fast`、`high`、`max` |
| `pages` | 全部 | `"1-5"`、`"7"`、`"1-5,9"` |
| `region` | — | `"x,y,w,h"`，只识别该区域 |
| `table` | `false` | 追加 Markdown 表格 |
| `boxes` | `false` | 追加带坐标与置信度的行 |
| `review` | `false` | 追加金额、日期、数字与可疑行 |
| `vlm` | `false` | 用视觉模型读取（手写、照片） |
| `action` | `recognize` | `status` 状态、`check` 实测、`install` 安装引擎 |
| `max_text_chars` | 200 000 | 返回文本长度上限 |

### 设置

在 **Plugins** 中插件有自己的设置卡片：精度模式、语言、引擎路径、模型目录、超时、
自动转正、表格单元格重读以及视觉模型。改动立即生效，无需重启。

设置保存在 `~/.dsh/ocr-cache/settings.json`，优先于插件配置：卡片没有写过的
字段继续取 `cordis.patch.yml` 里的值。卡片使用界面语言（俄语、英语、中文）；新增语言
就是新增 `locale/<代码>.json` 文件。

### 隐私

默认全部在本机完成：引擎在本机运行，联网只用于下载引擎和模型。只有你主动开启视觉模型
（`vlm`）时，图片才会发送到你指定的地址。

插件每天向 npm 发一次请求，查询是否有新版本（不含文件数据）。可用插件配置中的
`updateCheck: false` 关闭。

设置卡片的接口由面板使用的同一个 Web 服务提供，会拒绝跨站请求，但它本身没有额外的
身份验证——与 DSH 的其他本地设置一样。若这一点重要，请不要在没有口令的情况下把
harness 暴露到网络。

### 限制

- **手写**：本地引擎识别效果差，这正是视觉模型的用途。
- **复杂版式**（公式、分栏、多层表格）不做版面分析：插件读取的是文字，不是文档结构。
  学术 PDF 通常需要 MinerU 之类的工具——那是另一个插件，装不装由你决定。
- **Word、Excel、ODF** 不支持，由 DSH 的 Office 插件负责。
- **小字号**和糟糕的照片有时需要 `max` 模式。
- **西里尔字母**由 PP-OCRv5 模型识别，没有更大的档位：提升来自页面归一化和重读，
  而不是模型规模。

### 给开发者

- 要求：DeepSeek Harness `^0.2.2-rc.5` или `^0.3.0-rc.2`、Node.js 22+。
- 依赖都是普通包：`sharp`、`@hyzyla/pdfium`、`heic-convert`。没有需要编译的原生模块——
  OCR 引擎通过 DSH 的 `subprocess` 服务以独立进程运行。
- 仓库本身就是源码：`npm test`（187 个测试，其中包含对真实引擎的集成测试）与
  `npm run engine:install`。
- 可安装的目录生成在 `dist/`：`node scripts/build-release.mjs`（`--check` 报告差异，
  `--out <目录>` 输出到别处）。`npm pack` 会得到同样的 36 个文件。
- 结构：`index.js` —— 工具与设置服务；`lib/` —— 处理流程（页面渲染 → 图像预处理 →
  引擎 → 重读 → 行、表格、检查）；`client.js` —— 浏览器里的设置卡片。

行为细节、精度与测速见 [docs/DETAIL.md](docs/DETAIL.md)（俄文），
版本历史见 [CHANGELOG.md](CHANGELOG.md)，许可证为 MIT，见 [LICENSE](LICENSE)。

## 关于本仓库

本仓库是插件的**官方构建**：这里只包含发布到 npm 的文件
（`npm i @successfu1/dsh-tool-ocr`）。源码、测试与 CI 保存在私有仓库中，不会出现在这里。

如何确认 npm 包与本构建一致：

- `npm pack @successfu1/dsh-tool-ocr@1.0.0` 得到同一组文件——列表见 `package.json` 的 `files`
  字段；
- 包内包含带版本号的 `package.json` 和记录历史的 `CHANGELOG.md`。

问题与错误报告请提交到本仓库的 Issues。

