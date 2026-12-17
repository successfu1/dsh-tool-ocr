# Распознавание текста и PDF

**Русский** · [English](#english) · [中文](#中文)

Распознаёт текст на локальном файле движком nbocr (PaddleOCR PP-OCRv6 / PP-OCRv5),
запускаемым отдельным процессом через сервис `subprocess`. Неуверенные строки
помечаются `[[...]]`.

## Использование

```text
ocr_image({ path: "C:\\path\\to\\screenshot.png" })
ocr_image({ path: "C:\\path\\to\\scan.pdf", language: "rus+eng" })
ocr_image({ attachment_id: "sha256:1a2b3c4d" })
ocr_image({})
```

Без `path` и `attachment_id` берётся самый свежий файл из папки-приёмника
`%USERPROFILE%\.dsh\ocr-inbox`.

## Точность

- Режимы `fast` / `high` / `max` (настройка `accuracy`, по умолчанию `high`).
- `high`: deskew, upscale мелких страниц, повтор строк с уверенностью ниже 85 %,
  латинские строки на кириллических страницах перечитываются латинской моделью.
- `max`: модель v6-medium, порог повтора 92 %, сравнение двух моделей; сильное расхождение
  помечает страницу как `needsReview`.
- `region: "x,y,w,h"`: перечитать только область (кроп + увеличение).
- `vlm: true`: необязательная vision-модель для рукописи/фото; по умолчанию выключена.
- `action: "install"` ставит только движок и модели; сторонние плагины (например, MinerU) — отдельно.

## Ориентация страницы

В `high` и `max` страница выравнивается до чтения (настройка `autoOrient`):

- ось определяется проекцией тёмных пикселей, без распознавания;
- направление («вверх ногами?») — двумя пробами одной полосы страницы, с поворотом и без;
  для страницы, которую пришлось повернуть на четверть, проба берёт модель её письменности;
- результат виден в `review.orientation` (`angle`, `probes`); стоимость ~0,3 с, до ~1,2 с
  на плотном большом скане. `region` не переориентируется.

## Таблицы

`table: true` собирает Markdown-таблицу по геометрии строк. В `high` и `max` (настройка
`tableRefine`) неуверенные ячейки перечитываются отдельно: кроп с запасом, увеличение ×3,
распознавание без соседей. Счётчики — `review.refined.cellsRetried` / `cellsReplaced`.

## Настройки

Карточка в **Plugins** (страница плагина и его строка) пишет
`%USERPROFILE%\.dsh\ocr-cache\settings.json`, который лежит поверх конфигурации плагина:
не записанные карточкой поля продолжают брать значение из `cordis.patch.yml`.
`status.settings.source` показывает, откуда взяты значения.

Подписи карточки лежат в `locale/<код>.json` (секция `settings`), и карточка берёт их на
языке интерфейса. Новый язык — новый файл локали; отсутствующий перевод берётся из
английского.

## Форматы

```text
.png .jpg .jpeg .bmp .gif .webp .tif .tiff
.pdf
.heic .heif
```

Любой другой тип отклоняется сразу с ошибкой `unsupported image type`.

## Поведение

- Перед запуском проверяются существование файла, что это файл, размер и формат.
- Растровые файлы передаются движку напрямую, если не нужен поворот по EXIF или
  увеличение мелкого текста; иначе готовится PNG во временной папке.
- PDF растеризуется PDFium (WebAssembly) при масштабе 2x и распознаётся постранично;
  страницы помечаются.
- Многостраничный TIFF разбивается постранично, HEIC/HEIF конвертируется в JPEG.
- Каждый вызов запускает отдельный процесс движка; модели переиспользуются из кэша.
- Области с уверенностью ниже 60 % оборачиваются в `[[...]]`; ниже 40 % отбрасываются;
  строки со средней ниже 45 % и строки целиком из неуверенных областей удаляются.
- В Word помеченные строки заливаются цветом #B85C5C.

## Установка движка

Движок и модели не входят в npm-пакет:

```text
ocr_image({ action: "install" })
```

скачивает закреплённый релиз nbocr для текущей платформы, проверяет SHA-256,
распаковывает в `%USERPROFILE%\.dsh\ocr-engine` и прогревает модели в
`%USERPROFILE%\.dsh\ocr-cache\nbocr`. Вне харнесса — `npm run engine:install`.
Если nbocr уже установлен, задайте путь в настройке `command`.

## Настройки конфигурации

| Поле | По умолчанию |
|---|---|
| `command` | `''` (автопоиск) |
| `language` | `auto` |
| `accuracy` | `high` |
| `autoOrient` | `true` |
| `tableRefine` | `true` |
| `detModel` | `v6-tiny` |
| `modelsDir` | `%USERPROFILE%\.dsh\ocr-cache\nbocr` |
| `maxImageBytes` | 20 МБ |
| `maxTextChars` | 200 000 |
| `timeoutMs` | 180 000 |

## Языки

- Одна модель распознавания на страницу.
- `rus` (и другие кириллические коды) — PP-OCRv5 Cyrillic; `eng`, `chi_sim`, `chi_tra` и
  большинство латинских — PP-OCRv6 (тир `detModel`); `jpn` — PP-OCRv6 small/medium либо
  PP-OCRv5 Chinese; `kor`, `ara`, `fas`, `urd`, `hin`, `ell`, `tam`, `tel`, `tha` —
  соответствующие PP-OCRv5 модели.
- Несколько кодов через `+`: `rus+eng` выбирает кириллическую модель, она читает и латиницу.

## Ограничения

- Рукопись и шум распознаются с ошибками.
- Одна модель на страницу: смешанная страница «кириллица + иероглифы» прочитается
  кириллической моделью, иероглифы потеряются.
- Уверенность приходит по областям, поэтому пометка `[[...]]` построчная, а не пословная.
- Очень мелкий шрифт в PDF может потребовать увеличения.
- `attachment_id` требует смонтированного сервиса attachment и картинки в истории сеанса.

---

## English

**Русский** · [English](#english) · [中文](#中文)

Recognizes text in a local file with the nbocr engine (PaddleOCR PP-OCRv6 / PP-OCRv5),
spawned as a separate process through the `subprocess` service. Unsure lines are marked
`[[...]]`.

### Usage

```text
ocr_image({ path: "C:\\path\\to\\screenshot.png" })
ocr_image({ path: "C:\\path\\to\\scan.pdf", language: "rus+eng" })
ocr_image({ attachment_id: "sha256:1a2b3c4d" })
ocr_image({})
```

Without `path` and `attachment_id` the newest file in `%USERPROFILE%\.dsh\ocr-inbox` is taken.

### Accuracy

- Modes `fast` / `high` / `max` (the `accuracy` setting, `high` by default).
- `high`: deskew, upscale of small pages, a second pass over lines below 85 % confidence, and
  Latin lines on Cyrillic pages are re-read with the Latin model.
- `max`: the v6-medium model, a 92 % retry threshold, and a comparison of two models; a large
  disagreement marks the page as `needsReview`.
- `region: "x,y,w,h"`: re-read only one area (crop plus upscale).
- `vlm: true`: an optional vision model for handwriting and photos; off by default.
- `action: "install"` installs only the engine and its models; third-party plugins (MinerU, for
  example) are separate.

### Page orientation

In `high` and `max` the page is straightened before reading (the `autoOrient` setting):

- the axis comes from the projection of dark pixels, without recognition;
- the direction ("is it upside down?") comes from two probes of one strip of the page, rotated
  and not rotated; for a page that had to be turned by a quarter, the probe uses the model of
  its script;
- the result is visible in `review.orientation` (`angle`, `probes`); the cost is about 0.3 s,
  up to about 1.2 s on a dense large scan. `region` is never re-oriented.

### Tables

`table: true` rebuilds a Markdown table from the geometry of the lines. In `high` and `max` (the
`tableRefine` setting) unsure cells are re-read on their own: a crop with margin, ×3 upscale, and
recognition without neighbours. The counters are `review.refined.cellsRetried` /
`cellsReplaced`.

### Settings

The card in **Plugins** (the plugin page and its row) writes
`%USERPROFILE%\.dsh\ocr-cache\settings.json`, which sits on top of the plugin configuration:
fields the card never wrote keep taking their value from `cordis.patch.yml`.
`status.settings.source` says where the values came from.

The card's labels live in `locale/<code>.json` (the `settings` section), and the card takes them
in the interface language. A new language is a new locale file; a missing translation falls back
to English.

### Formats

```text
.png .jpg .jpeg .bmp .gif .webp .tif .tiff
.pdf
.heic .heif
```

Any other type is rejected at once with the `unsupported image type` error.

### Behaviour

- Before anything runs, the file must exist, be a file, and have an acceptable size and format.
- Raster files go to the engine directly unless an EXIF rotation or an upscale for small text is
  needed; otherwise a PNG is prepared in a temporary directory.
- PDFs are rasterized by PDFium (WebAssembly) at 2x and read page by page; pages are marked.
- A multi-page TIFF is split page by page, and HEIC/HEIF is converted to JPEG.
- Every call spawns one engine process; models are reused from the cache.
- Areas below 60 % confidence are wrapped in `[[...]]`; below 40 % they are dropped; lines
  averaging below 45 % and lines made only of unsure areas are removed.
- In Word the marked lines are filled with colour #B85C5C.

### Installing the engine

The engine and the models are not part of the npm package:

```text
ocr_image({ action: "install" })
```

downloads the pinned nbocr release for the current platform, verifies its SHA-256, unpacks it
into `%USERPROFILE%\.dsh\ocr-engine`, and warms the models in
`%USERPROFILE%\.dsh\ocr-cache\nbocr`. Outside the harness use `npm run engine:install`. If nbocr
is already installed, point the `command` setting at it.

### Configuration settings

| Field | Default |
|---|---|
| `command` | `''` (auto-discovery) |
| `language` | `auto` |
| `accuracy` | `high` |
| `autoOrient` | `true` |
| `tableRefine` | `true` |
| `detModel` | `v6-tiny` |
| `modelsDir` | `%USERPROFILE%\.dsh\ocr-cache\nbocr` |
| `maxImageBytes` | 20 MB |
| `maxTextChars` | 200000 |
| `timeoutMs` | 180000 |

### Languages

- One recognition model per page.
- `rus` (and the other Cyrillic codes) — PP-OCRv5 Cyrillic; `eng`, `chi_sim`, `chi_tra` and most
  Latin languages — PP-OCRv6 (the `detModel` tier); `jpn` — PP-OCRv6 small/medium or PP-OCRv5
  Chinese; `kor`, `ara`, `fas`, `urd`, `hin`, `ell`, `tam`, `tel`, `tha` — the matching PP-OCRv5
  models.
- Several codes joined with `+`: `rus+eng` picks the Cyrillic model, which reads Latin as well.

### Limitations

- Handwriting and noise are recognized with mistakes.
- One model per page: a mixed "Cyrillic + CJK" page is read by the Cyrillic model and the CJK
  characters are lost.
- Confidence arrives per area, so the `[[...]]` mark is per line, not per word.
- Very small print in a PDF may need an upscale.
- `attachment_id` needs the attachment service and an image in the session history.

---

## 中文

**Русский** · [English](#english) · [中文](#中文)

用 nbocr 引擎（PaddleOCR PP-OCRv6 / PP-OCRv5）识别本地文件中的文字，引擎通过 `subprocess`
服务以独立进程启动。不确定的行用 `[[...]]` 标出。

### 使用

```text
ocr_image({ path: "C:\\path\\to\\screenshot.png" })
ocr_image({ path: "C:\\path\\to\\scan.pdf", language: "rus+eng" })
ocr_image({ attachment_id: "sha256:1a2b3c4d" })
ocr_image({})
```

没有 `path` 和 `attachment_id` 时，取收件目录 `%USERPROFILE%\.dsh\ocr-inbox` 中最新的文件。

### 精度

- `fast` / `high` / `max` 三档（`accuracy` 设置，默认 `high`）。
- `high`：纠偏、放大过小的页面、重读置信度低于 85% 的行；西里尔页面上的拉丁行改用拉丁
  模型重读。
- `max`：使用 v6-medium 模型，重读阈值 92%，并用两个模型对比；差异过大时把页面标为
  `needsReview`。
- `region: "x,y,w,h"`：只重读一块区域（裁剪并放大）。
- `vlm: true`：可选的视觉模型，用于手写和照片；默认关闭。
- `action: "install"` 只安装引擎和模型；第三方插件（例如 MinerU）另行处理。

### 页面方向

在 `high` 和 `max` 下，识别前先把页面摆正（`autoOrient` 设置）：

- 通过暗像素投影判断轴向，无需识别；
- 通过同一块页面的两次试读（旋转与不旋转）判断方向（“是否倒置”）；需要转四分之一圈的
  页面，试读会使用其文字的模型；
- 结果见 `review.orientation`（`angle`、`probes`）；代价约 0.3 秒，密集的大扫描件最多约
  1.2 秒。`region` 不做方向校正。

### 表格

`table: true` 按行的几何关系重建 Markdown 表格。在 `high` 和 `max` 下（`tableRefine` 设置）
不确定的单元格会单独重读：带余量的裁剪、放大 3 倍、不带相邻单元格识别。计数见
`review.refined.cellsRetried` / `cellsReplaced`。

### 设置

**Plugins** 中的卡片（插件页和插件行）写入 `%USERPROFILE%\.dsh\ocr-cache\settings.json`，
它覆盖插件配置：卡片没有写过的字段继续取 `cordis.patch.yml` 中的值。
`status.settings.source` 说明取值来源。

卡片文案在 `locale/<代码>.json` 的 `settings` 段，卡片按界面语言取用。新增语言就是新增
语言文件；缺少翻译时回退到英文。

### 格式

```text
.png .jpg .jpeg .bmp .gif .webp .tif .tiff
.pdf
.heic .heif
```

其他类型会立即以 `unsupported image type` 错误拒绝。

### 行为

- 运行前检查文件是否存在、是否为文件、大小与格式。
- 如果不需要按 EXIF 旋转或放大过小的文字，位图文件直接交给引擎；否则在临时目录生成 PNG。
- PDF 由 PDFium（WebAssembly）按 2 倍缩放栅格化并逐页识别；页面会被标注。
- 多页 TIFF 逐页拆分，HEIC/HEIF 转为 JPEG。
- 每次调用启动一个独立引擎进程；模型从缓存复用。
- 置信度低于 60% 的区域用 `[[...]]` 包裹；低于 40% 的丢弃；整行平均低于 45%、或整行都由
  不确定区域组成的行会被删除。
- 在 Word 中，被标记的行填充 #B85C5C 颜色。

### 安装引擎

引擎和模型不在 npm 包内：

```text
ocr_image({ action: "install" })
```

会下载当前平台的固定 nbocr 发行版，校验 SHA-256，解压到 `%USERPROFILE%\.dsh\ocr-engine`，
并把模型预热到 `%USERPROFILE%\.dsh\ocr-cache\nbocr`。在 harness 之外用
`npm run engine:install`。如果已经装好 nbocr，把 `command` 设置指向它。

### 配置项

| 字段 | 默认值 |
|---|---|
| `command` | `''`（自动查找） |
| `language` | `auto` |
| `accuracy` | `high` |
| `autoOrient` | `true` |
| `tableRefine` | `true` |
| `detModel` | `v6-tiny` |
| `modelsDir` | `%USERPROFILE%\.dsh\ocr-cache\nbocr` |
| `maxImageBytes` | 20 MB |
| `maxTextChars` | 200000 |
| `timeoutMs` | 180000 |

### 语言

- 每页使用一个识别模型。
- `rus`（以及其他西里尔代码）—— PP-OCRv5 Cyrillic；`eng`、`chi_sim`、`chi_tra` 和大多数
  拉丁语言 —— PP-OCRv6（`detModel` 档位）；`jpn` —— PP-OCRv6 small/medium 或 PP-OCRv5
  Chinese；`kor`、`ara`、`fas`、`urd`、`hin`、`ell`、`tam`、`tel`、`tha` —— 对应的 PP-OCRv5
  模型。
- 用 `+` 连接多个代码：`rus+eng` 选择西里尔模型，它也能读拉丁字母。

### 限制

- 手写和噪点识别会出错。
- 每页一个模型：“西里尔字母 + 汉字”的混排页面会用西里尔模型读取，汉字会丢失。
- 置信度按区域返回，所以 `[[...]]` 标记是整行的，而不是逐词的。
- PDF 中极小的字号可能需要放大。
- `attachment_id` 需要已挂载的附件服务和会话历史中的图片。
