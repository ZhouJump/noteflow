# NoteFlow

![NoteFlow](./public/noteflow.jpg)
NoteFlow是一个曲谱、曲谱集管理的工具，并且所有数据都在本地处理与储存。[在线体验](https://noteflow.zhoujump.com)  
![界面示例1](./public/pic1.jpg)
你可以对你的曲谱进行手写标注、也可以使用节拍器辅助演奏，甚至可以帮你翻谱。  
> ps:高速演奏与提琴的识别率堪忧  

![界面示例2](./public/pic2.jpg)

你可以上传你的图片、PDF，并将其转换为电子版的MusicXML数据并导出以便在其它应用中使用。

## 功能与实现

乐谱识别与演奏跟踪应用（Nuxt 4 + Nuxt UI 4）。当前进度是 **M8：纵向曲谱、三视图、播放、练习与评分**，
界面以手机为主 —— 图片与多页 PDF 按页导入，缩略图网格里可以继续添加、长按拖动排序，确认后整批识别；
识别结果存到浏览器本机（IndexedDB），谱架只显示封面与标题。曲谱页把一份曲谱的所有页面从上往下
排开，不再有翻页按钮、页码或翻页标记：播放、练习与评分都覆盖整份曲谱，自动滚动按当前目标所在的
视觉行（简谱行、五线谱系统或原图谱表带）定位，只在目标换到另一行或另一页时滚动，同一行内换音不动
视口，用户也可以随时手动滚动。乐谱两侧各有一条固定控件栏：左侧最上方是视图切换（简谱 /
五线谱 / 原图，原图只在图片与 PDF 曲谱出现，按钮图标与文字都随当前视图变化），下面依次是节拍器、BPM、拍点与声部筛选（只在双手谱出现）；
右侧是当前模式的播放/暂停与停止（播放、练习与评分完成后都回到初始未开始状态，不显示“重来”），以及画笔、橡皮、撤销和清空。顶栏正中是 播放 / 练习 / 评分
三个模式 tab，右侧按钮始终只操作当前模式。

图片页面直接显示识别后的页面图，也可以切到简谱或五线谱查看同一份识别结果；三种视图各自保存批注。
简谱视图按小节换行、按起拍列对齐双手谱表，小节与各列从顶部对齐，和弦叠放在同一列且数字字号紧凑；同一小节内左右手行距收紧，
不同小节之间留出更明显的间隔，长小节自动换行，不会撑出页面横向滚动。
点音符看底部音符卡；定位圈会吸到音符头上，不跟着模型给出的注意力点漂。练习（原「跟随」）与评分
开始前先选输入方式：麦克风优先走复音检测（AudioWorklet + Basic Pitch，和弦与双声部可以分开；模型
或 ORT 一时拿不到时退回 Pitchy 单音检测，功能不中断），MIDI 键盘通过 Web MIDI 直接给出按键；暂停后继续
不会重复询问。浏览器不支持、权限被拒绝或找不到输入设备时给出中文错误提示。

输入方式与播放音色作为全局偏好保存在 localStorage（`noteflow:pref:input-mode` / `noteflow:pref:sound-source`），
默认都是“每次询问”：首次开始练习或评分时在输入方式对话框选择麦克风或 MIDI，首次开始播放时在播放音色对话框
选择钢琴或小提琴，选过之后后续开始与刷新后都直接使用已保存的偏好。曲谱页右上角 ⋯ 菜单里有
“输入方式：…”与“播放音色：…”两项并显示当前选择；点开可以在对话框中修改偏好（只保存偏好，不会开始播放、
练习或评分），取消不改动；暂停、继续与出错重试都不会重复弹出选择框。
练习时演奏对目标音就往前推进，演奏错或没听清时停在原地，点任意音符可以从那里继续。双手谱按手
计数，两只手都在时间窗内各演奏一个音才推进。追丢时不会盲目向前搜索：记住最近 8 个按键，如果其中
命中当前音不足 3 个，而这 8 个音又完整命中乐谱别处连续 8 个音，就把箭头跳到那 8 个音之后并滚动过去。
暂停会停住游标和节拍器，继续时重新布防跟踪器，不会把暂停前的半只手状态带进来。练习完成（所有目标都跟上）后释放麦克风 / MIDI、隐藏面板与箭头并回到初始未开始状态，同时弹出“练习完成”提示。直接导入的 MusicXML
没有页面图，默认用 Verovio 排版五线谱，同样显示箭头并按系统行自动滚动。

练习听音时如果按下错误音，或连续 2 秒没有输入，会在当前目标行上方或下方浮出可穿透的练习提示：
提示窗口略微收紧但保持清晰可读（五线谱 SVG 手机约 260px / 桌面 310px，简谱数字 20px）；五线谱视图改用 Verovio 排版的小五线谱
（含谱号、符干与下加线，不再手绘五线，且不显示拍号），目标音以和弦形式显示为琥珀色；误按只显示最近一次按键
（连续误按替换上一次而不累积；同时按下多个错音时显示该次按键的错音，多个错音按顺序显示为各自独立的红色单音，
不再叠成一个和弦）；提示按目标和误按音高在谱线上的加线负担自动选择高音谱号或低音谱号
（低音/左手音符优先低音谱号，平局保留高音谱号），SVG 裁掉左侧预留空白，C/G 文字标记/谱表/音符贴近左缘。
C/G 参考放在五线谱左侧一条窄列里，使用无边框、无底色、无描边的纯文字标记（不再绘制圆角底框），
每个标记按渲染出的真实谱线坐标对齐到对应位置
（高音谱号 G5/C5/G4/C4；低音谱号 C4/G3/C3/G2），并用实线连接点和无描边圆点指向谱表边缘，随 SVG 缩放保持对齐。
简谱视图显示 1–7 数字，不再有分离的 C/G 竖列，而是把无边框、无底色、无圆环的纯文字 C/G 直接放在
当前调号对应音级格的内部上方（位于数字上方、不压住音级格边框，如 C 调 C 在 1、G 在 5；G 调 C 在 4、G 在 1）。
参考文字标记、谱面墨色、连接线/端点与浅色/深色主题联动
（跟随 Nuxt UI 的 `.dark` 类切换高对比配色，浅色目标琥珀 #b45309 / 误按红 #dc2626，深色使用更亮的琥珀/红），
目标/误按标注无边框，简谱音级格与卡片保留结构边框；原图视图用紧凑的音名提示。
小五线谱与 EngravedScore 共用同一条串行 Verovio 队列，
按目标/误按音高集合与所选谱号缓存（最多 24 份，缓存键包含谱号）且只在内容变化时重新排版，隐藏/显示不重排；
Verovio 加载或排版失败时保留提示并回退为音名文本行。连续 2 秒无输入只在到达阈值时触发一次并保持可见（stale 翻转、结果或误按列表更新不会重置空闲基线；
新输入、正确推进、暂停/恢复或 seek/rearm 才重新计时），按对目标音后、暂停、停止、出错或离开练习模式时提示自动消失。
提示定位同时避开当前系统行带与当前目标音符锚点（双手锚点取并集，并保留至少 8px 间距），且始终位于顶栏与底部面板之间；
上下空间不足时按比例缩小提示（保持可读比例），必要时轻微调整页面滚动把当前行移到一侧后重新放置，
不会使用会压住当前行的夹取兜底；SVG 加载占位预留与成品一致的尺寸，缓存替换或排版完成后在 DOM 更新同一帧同步重算位置，
滚动、缩放、视图/谱号/内容变化时也会立即重算，避免异步尺寸变化造成遮挡。

曲谱页右上角 ⋯ 菜单里有“瀑布流模式”入口（进入后标签变为“退出瀑布流模式”）：切到练习模式并在主区域显示钢琴卷帘式下落音轨，按半音音高分列（包含中间未出现的半音，比例与真实键盘一致），每个音符是一个独立下落块。
瀑布流只显示和跟随高音谱号（G 谱号）音符：解析 MusicXML 时记录每个 part/staff 的谱号并支持中途换谱号，低音谱号（F 谱号）与打击乐等其他谱号音符既不显示也不参与练习推进，混合谱号曲谱只保留高音谱号声部；图片曲谱按每页识别出的 MusicXML 同样过滤，缺少谱号信息时以 staff 1 / 音高不低于 G3 作为高音谱号兜底，界面会显示参与与排除的音符数量。
开始前（以及暂停时）可以横向对齐键盘：拖动轨道、滑杆或左右方向键平移，滚轮 / Ctrl+滚轮 / + - 或缩放滑杆缩放（50%–400%），0 或“重置”恢复默认铺满；开始时锁定缩放/平移。开始后音符按当前 BPM 从顶部落向判定线，当前目标落到判定线仍未按或按下错音时轨道立即冻结并显示原因（等待按下某音 / 误按某音），不会越过当前目标，直到按对当前目标才解除冻结继续下落；按对目标后推进到下一个高音谱号目标，暂停/恢复/停止沿用现有练习控制，退出瀑布流模式或切换顶部模式 tab 会回到普通曲谱视图。

播放模式按当前 BPM 用钢琴或小提琴音色（默认钢琴，首次开始可选钢琴或小提琴）把整份曲谱放出来；
底部状态条显示当前音与进度，播放中同样按目标所在行或系统自动滚动，同一行内换音不移动视口。播放完成后状态条自动收起、控件回到初始未开始状态并弹出“播放完成”提示，下次开始从头播放。节拍器开着时，每次播放真正开始（开始、继续、重新开始或播放中定位）都会从第一个音起拍的第一拍重新对齐并清掉旧的待响拍点；节拍器关着时开始播放不会自动打开它。暂停播放和暂停练习一样会停住节拍器，继续时重新启动并从第一拍对齐；停止播放会清掉暂停时的记忆。播放中仍可手动开关节拍器：打开时从第一拍开始计时，关闭时立即停掉已排的拍点和拍点指示。评分模式与练习共用输入链路（麦克风或 MIDI），但按 BPM
排好一条时间线：在顶部切到“评分”并点开始后先选输入方式、再等当前音，首音一落就以它为原点计时，
之后每个音按应演奏时间判定，超过容错窗口直接记漏音，
不因错音停住。评分也可以暂停；继续后回到等待状态，等下一个未判音落下再以它为新原点，
暂停前已判的音保留，暂停时长不计入成绩。每个音
给出完美 / 良好 / 偏早 / 偏晚 / 八度 / 错音 / 漏音和毫秒偏差，音高占 0.6、时间占 0.4；演奏完
弹出成绩与逐音列表，并把这次演奏（BPM、拍号、声部、逐音结果）写进本机评分记录。曲谱页
菜单里可以查看历史成绩，删除曲谱时一并删除。

每首曲谱的 BPM、拍号与默认声部单独保存；BPM 与节奏型都通过对话框选择（4/4、3/4、2/4）；
双手谱的左右手各有一个手形图标，激活时与谱面上的箭头同色，左手图标镜像显示；单谱表不显示声部筛选。批注是黑色
细笔画，两端收锋；橡皮按住拖动时沿路径连续擦除，按真实半径裁掉经过的部分，而不是整条删除。所有确认、重命名与首次保存
信息都使用 Nuxt UI 对话框。识别统计、坐标、模型版本和 MusicXML 都不上界面。识别结果只读，
不提供音符人工校正。

开发里程碑与约束见 [`.doc/开发指引.md`](.doc/开发指引.md)。

## 目录

```
app/                  应用源码（Nuxt srcDir）
  pages/index.vue       谱架：谱集与独立曲谱，长按拖拽整理
  pages/collections/[id].vue 谱集页：曲谱列表、封面、重命名、移出与删除谱集
  pages/import/         导入入口、图片与 PDF 识别、MusicXML 导入
  pages/scores/[id].vue 曲谱页：纵向多页、播放/练习/评分、简谱/五线谱/原图、自动滚动、侧栏、节拍器、批注
  components/           PageHeader、EngravedScore、JianpuScore、PageImage、PlaybackPanel、WaterfallTrack（瀑布流音轨）、练习/评分面板、成绩对话框、侧栏、批注层
  composables/          Worker 生命周期、Blob 临时地址、usePlayback（把练习目标排程到钢琴/小提琴音色）、麦克风与 MIDI 练习/评分、Web Audio 节拍器
  lib/audio/            音高换算、midi.ts（Web MIDI）、piano.ts（钢琴音色合成）、violin.ts（小提琴音色合成）、instrument.ts（播放音色契约）、basicPitch.ts / livePitch.ts（复音音高检测）、练习跟踪与评分时间线（不碰 DOM，可在 Node 里回归）
  lib/waterfall.ts      瀑布流纯逻辑：高音谱号筛选、半音轨道、横向缩放/平移与冻结推进（不碰 DOM，可在 Node 里回归）
  workers/              pipeline.worker.ts（整条 HOMR 链）与 pitch.worker.ts（Basic Pitch 复音推理）
  lib/homr/             HOMR 的 TS 移植（模型、掩码、谱表、词表、MusicXML）
  lib/musicxml/         安全解析、音符模型、渲染副本、jianpu.ts（简谱换算）、jianpuLayout.ts（简谱排版）
  lib/db/               IndexedDB 实体与仓储（曲谱、谱集、设置、批注、评分记录）
  lib/presets/          library.ts：两份自带曲集（钢琴经典曲集 / 小提琴经典曲集）的首次安装与旧版清理
  lib/verovio.ts        Verovio 懒加载与串行渲染
  lib/vision/           图像前置：缩放、灰度、CLAHE
public/               运行时静态资源（models/ ort/ 为 ≤10 MB 分片，samples/ verovio/ pdf/ 为复制，均由脚本生成、不入库；
                      presets/ 是预识别的自带曲集，直接入库；图标、manifest.webmanifest 与 og.png 也直接入库）
reference/            只读参考资料，不入运行时
  homr/                 上游 HOMR 源码与 ONNX 模型（体积大，本地准备）
  homr-web/             参考实现：可运行的浏览器端 demo（Vite）
  samples/              样例输入 reference/samples/input/*.jpg（含一份两页 PDF）
  artifacts/            基准与验收产物（Python 链、参考浏览器输出、本应用输出）
scripts/              prepare-assets.mjs、check-bundle-size.mjs、各 check-*.mjs
```

`reference/` 之外就是应用本身，根目录只留 `app/ public/ scripts/ reference/` 和配置文件。

## 准备

需要 Node 24 与 pnpm。模型、样例、ORT 运行时都不入库，首次运行前生成一次：

```bash
pnpm install
pnpm assets          # 准备模型分片、样例与 Verovio，并生成 public/ort 的 wasm 分片
```

`pnpm dev` / `pnpm build` 会自动先跑这一步。资产来源：

| 运行时路径 | 来源 |
| --- | --- |
| `public/models/*.onnx.part-*`、`*.onnx.json` | `reference/homr/homr/{segmentation,transformer}/*.onnx`，按 10 MB 切片 |
| `public/models/nmp.onnx` | Basic Pitch 复音模型（约 225 KB，从 Hugging Face 下载并缓存；拿不到时练习退回单音检测） |
| `public/samples` | `reference/samples/input`（逐个文件同步，目录里其他素材原样保留） |
| `public/ort/ort.wasm.js`、`ort-wasm-simd-threaded.js` | `node_modules/onnxruntime-web/dist`（API 与胶水代码） |
| `public/ort/ort-wasm-simd-threaded.wasm.*` | 同目录的 wasm 按 10 MB 切片，附 `ort-wasm-simd-threaded.wasm.json` 清单 |
| `public/verovio/*.js` | `node_modules/verovio/dist`（排版引擎，wasm 内嵌，复制） |
| `public/pdf/pdf.min.js`、`pdf.worker.min.js` | `node_modules/pdfjs-dist/build`（PDF 解析与渲染，`.mjs` 落成 `.js`） |
| `public/pdf/{cmaps,standard_fonts,wasm}` | `node_modules/pdfjs-dist`（中文 CMap、标准字体与图像解码器，渲染时按需取） |

`public/presets/piano` 与 `public/presets/violin` 是两份自带曲集（「钢琴经典曲集」与「小提琴经典曲集」，
各 4 首），都是结构化 MusicXML 加 Verovio 渲染的首页 SVG 预览，随仓库入库。
应用首次打开谱架时把两份曲集写进 IndexedDB，删除后不会再出现，清除站点数据后重新安装；
旧版由图片识别生成的小提琴曲集会被自动清理，谱架上不会留两份。
重新生成可用 `node scripts/build-preset.mjs`（钢琴取 musetrainer/library，小提琴取
bach-violin-dataset 的公有领域 MusicXML，压掉空白并渲染首页 SVG；缓存放在 `.cache/preset-src`）。
`pnpm assets` 只同步 `reference/samples/input` 里的文件，不会清掉这个目录。

构建环境（例如 EdgeOne）里没有 `reference/homr` 时，`prepare-assets` 会从
`https://github.com/liebharc/homr/releases/download/onnx_checkpoints/` 下载 fp32 模型
（约 152 MB），解压后缓存在 `.cache/noteflow-models/` 再切片。下载慢或不可达时用
`HOMR_MODEL_BASE` 指向镜像；拿不到模型会让构建直接失败，而不是产出没有模型的包。

## 开发

```bash
pnpm dev             # http://localhost:3000
pnpm lint
pnpm typecheck
```

多线程 WASM 需要跨源隔离，`nuxt.config.ts` 因此给页面和 Vite 的 `/_nuxt/*`、`public/` 都加了
`Cross-Origin-Opener-Policy: same-origin` 与 `Cross-Origin-Embedder-Policy: require-corp`。
少了后一组头，Worker 脚本会被浏览器以 `ERR_BLOCKED_BY_RESPONSE` 拦掉，页面只剩“准备中 0/0”。

## 构建产物体积

构建产物里不允许出现超过 10 MB 的单个文件，大资产全部按需切片：

- `ort-wasm-simd-threaded.wasm` 原始 14.2 MB，切成两片（10,000,000 + 4,239,897 字节）并写
  `ort-wasm-simd-threaded.wasm.json`；Worker 第一次识别时按清单取回并拼成 Blob。ORT 的 JS
  （`ort.wasm.js`）也从 `public/ort/` 动态加载，不进入 Worker bundle，`_nuxt/` 里不再有
  14 MB 的 wasm 副本。
- ORT、Verovio 与 PDF.js 的模块脚本一律落成 `.js`：EdgeOne 这类静态托管没给 `.mjs` 配 MIME，
  会以 `application/octet-stream` 返回，浏览器按模块脚本加载时直接拒绝。
- 三个 ONNX 模型（57.3 / 52.9 / 47.3 MB）各切成 5–6 片，附 `<name>.onnx.json`；
  `pipeline.worker.ts` 顺序取回分片、写进一块连续内存后再建 session，避免手机端同时持有整份模型的多份拷贝。
- Verovio（7.3 MB）与样例图直接复制，不再用符号链接——部署只会带走 `.output` / `.edgeone`，
  链接指向的仓库外路径不会跟着走。

`pnpm build` 末尾运行 `node scripts/check-bundle-size.mjs`（也可以单独执行 `pnpm check:size`），
同时扫描 `.output` 与 EdgeOne 生成的 `.edgeone`：任何文件超过 10,000,000 字节就失败。

首次识别要下载约 166 MB 的模型与 wasm 分片，之后由浏览器缓存；耗时计入现有 `modelLoad` 阶段。

## 验收

### 识别（M4）

```bash
pnpm dev                                   # 另开一个终端
pnpm check:recognition                     # 默认跑样例 1
node scripts/check-recognition.mjs --image path/to.jpg
```

脚本用无头 Edge 通过 CDP 打开 `/import/images`、塞入图片、点“开始识别”，等页面进入“识别完成”，把 MusicXML 和
截图写到 `reference/artifacts/nuxt-browser/<页名>/`，再和基准逐行对比：

- `reference/artifacts/browser/<页名>/` 参考实现的浏览器输出（同一张图）——本移植必须逐字节一致；
- `reference/artifacts/browser-reference/`、`reference/artifacts/python/` 只作参考：Python 链和浏览器链
  在个别记号（例如 `staccatissimo`）上本来就不一致，标题也取自各自的输入文件名。

样例 1 的实测结果（8 线程、Edge 152、`永远同在1.jpg`，开发服务器与生产包一致）：

| 项 | 值 |
| --- | --- |
| 页面 / 谱表 | 1920×2714，4 个谱表 / 2 个系统 |
| 识别 | 127 音符、5 休止符、136 音符头，165 符号全部定位 |
| 耗时 | 约 40 s（其中推理 34 s） |
| MusicXML | 41271 字符，与参考实现的浏览器输出**逐字节一致** |

生产构建同样验收过：`pnpm build` 后 `PORT=3100 node .output/server/index.mjs`，再
`node scripts/check-recognition.mjs --url http://127.0.0.1:3100/import/images`。Nitro 的 `/**`
路由头也会覆盖 `_nuxt/*`、`public/*`，所以生产下 Worker 与多线程 WASM 同样可用。

### 多页导入、谱架与乐谱（M5 / M7）

```bash
pnpm dev
pnpm check:score
```

脚本在手机视口（390×844）下从 `/import/images` 一次选入两页样例，确认识别缩略图末尾仍有“添加图片”，
用真实指针事件长按拖动交换两页、再换回来，然后手动开始识别；保存到谱架后打开曲谱页，确认两页
从上往下排开、没有翻页按钮与页码，并按侧车坐标（吸附到符头后的落点）点击页面图核对底部音符卡，
在画布上采样琥珀圈确认圈心落在音符上；第二页有自己的页面图，音符编号沿用全局序号并标出所在页。
随后验证两侧控件分居乐谱左右、顶栏三个模式 tab 为播放 / 练习 / 评分并居中、BPM 数字与文案共用一个触发按钮、
节拍器默认 80 BPM、BPM 对话框输入 96、节奏型对话框切到 3/4 再切回 4/4（拍点数随之变化且保持单行）、
刷新后 BPM 与节奏型都按曲谱持久化；在点击音符与批注测试前先打开左侧最上方的视图切换对话框，确认简谱、
五线谱、原图三个选项都存在，切到简谱再切到五线谱最后回到原图，左上视图按钮的图标与文字随当前视图变化；
输入方式对话框只列麦克风与 MIDI 两项，没有底部说明文字；右上角菜单包含“输入方式”与“播放音色”两项偏好及当前值，
修改后写入 localStorage、取消不改动，刷新后菜单标签保持；首次播放弹出播放音色对话框（只列钢琴 / 小提琴两项，
标题为“选择播放音色”），选过之后同会话再次开始与刷新后开始都不再弹选择框。随后确认底部出现播放状态条并能停止；节拍器开着时开始播放会把拍点
重置到第一拍，暂停会停住节拍器，继续与手动开关节拍器都从第一拍重新对齐；停止后切回练习模式。画笔使用黑色细笔画，
按住橡皮拖过笔画确认能连续擦除路径上的部分，批注写入 IndexedDB、刷新后恢复、继续添加、撤销和清空都会同步删除本地记录。
最后用静音假麦克风开始练习（偏好已保存为麦克风，直接开始不再弹输入方式对话框），点第二页的音符让目标跨页，
确认文档按视觉行自动向下滚动（同时把视口缩到 390×480 留出滚动空间）；同一系统行内换目标时页面不滚动。
谱架的 SEO 标题与描述由统一产品简介和页面用途组成。
回谱架确认曲谱出现后，两页曲谱会把第二页斜垫在封面下面；长按拖动时跟随指针的 ghost 用的就是第一页缩略图。
在 `/import/musicxml` 导入同一份 MusicXML，确认它能排版、不显示纵向页容器
与页面图，且存入 IndexedDB 的文本与文件逐字节一致。最后长按把两首独立曲谱拖到一起组成谱集，
确认谱集卡封面里显示名称、右下角显示曲谱数量；在谱集页的编辑对话框里选一张图片设置封面，保存后
回到谱架确认封面替掉默认叠纸、名称移到卡片下方且封面内不再重复标题；同一个对话框里改名后，把其中一首拖到底部移出区后
回到谱架，再把独立曲谱拖到谱集卡上重新加入，最后删除谱集确认两首曲谱都恢复为独立曲谱。
最后从 `/import/pdf` 导入一份两页 PDF，确认逐页渲染成带页码的缩略图、识别完成后保存成另一份两页曲谱。
最后移除干净库的跳过标记并重新打开谱架，确认首次自动安装「钢琴经典曲集」与「小提琴经典曲集」：
封面、各 4 首曲谱，都是结构化 MusicXML（没有页面图）且曲名与作曲家分开保存（例如「G 大调小步舞曲 · 佩措尔德」）。
通过时输出全部检查与截图，写在 `reference/artifacts/m5/<页名>/`。

### 练习（M6）

```bash
pnpm dev
pnpm check:tracker       # 合成音高帧，不需要浏览器
pnpm check:pitch         # Basic Pitch 分帧与 onset（有 public/models/nmp.onnx 时含真实推理）
pnpm check:resample      # 音频重采样回归
pnpm check:practice      # 真实浏览器 + 假麦克风
```

跟踪器不依赖 Web Audio，`scripts/check-tracker.mjs` 用合成帧覆盖以下规则：稳定帧确认、持续音
只算一次、错音不推进、后面的音不会跳过当前目标、重复音重新起音、八度等价、低清晰度忽略、
同一拍点按手分组、只演奏一只手不推进、两只手补齐才推进、时间窗边界、和弦/休止/装饰音/延音线整理、
手动定位、连续 8 键匹配别处后的追寻跳转和超时提示。报告在 `reference/artifacts/m6/tracker.run.json`。

`check:practice` 生成一份双谱表八音 MusicXML（右手 C5–F5、左手 C4–F4）和对应的 WAV，用 Edge 的
`--use-file-for-fake-audio-capture` 当作麦克风输入。首次开始练习时先确认输入方式对话框出现，选择麦克风并
保存偏好后，应用再走真实的 getUserMedia → AudioContext → 复音检测（模型不可用时退回 Pitchy 单音检测）→ 跟踪器链路，
状态条会标出当前是复音检测还是单音检测。WAV 开头先反复只演奏右手 C5，
脚本确认状态保持“正在聆听”、游标停在“第 1 / 4 音”；随后双手交替，确认每个目标出现两个不同颜色的箭头、
左右手图标用各自主题色且左手镜像、音高推进到第 2 个音就暂停并保持不动、暂停与恢复都不弹选择框、恢复后继续监听，
直到四个目标全部完成后确认面板与箭头消失、右侧控件回到“开始”和禁用的“停止”且不出现“重来”，并弹出“练习完成”
提示；再次开始练习直接使用已保存的麦克风（不再弹输入方式对话框），点第三个音符确认能重新定位并手动结束。
随后切到播放模式，首次播放先在播放音色对话框选钢琴并保存偏好，验证短谱播放完成后同样回到初始状态、
不出现“重来”、弹出“播放完成”提示，再次开始直接使用已保存音色且不再弹选择框、从第一音播放。
最后清除输入偏好并用假 MIDI 键盘重新进入练习：用 50ms 时间线确认无输入 2 秒前提示不出现、约 2 秒首次出现后
到 5 秒每个采样都持续可见且为 idle（覆盖 4 秒 stale 翻转和 Verovio SVG 加载完成），确认空闲 2 秒出现
Verovio 五线谱提示（无拍号、左侧内容贴近 SVG 左缘、含五线谱系统、谱号、下加线与琥珀色目标和弦），
C/G 标记按实际谱线/间/加线对齐并由实线连接线指向谱表、无边框/无底色纯文字（无 rect 底框/描边/圆环/阴影）、
按错音立即显示目标与红色误按音并复用缓存 SVG、连续误按只保留最新误按音（不累积旧误按）、
再按低音误按验证自动切换低音谱号、目标仍为和弦且低音谱号的 C4/G3/C3/G2 标记对齐；按对目标音后提示自动消失，切到简谱确认 1–7 数字
与位于对应音级格内部上方、无边框无底色透明的 C/G 纯文字、暂停/恢复与停止隐藏提示；
通过系统 prefers-color-scheme 切换实际深色/浅色主题，校验五线谱与简谱 C/G 标记、谱面墨色、连接线/端点及目标/误按
的文字/描边/背景透明性与颜色自适应、对比度，并恢复浅色；同时验证手机 390x844、短屏 390x600/480、桌面 1280x800 下提示不遮挡当前行、
尺寸保持紧凑可读；另注入临时高行带验证高行与锚点避让，并从提示首次出现前开始用逐帧 + 50ms + MutationObserver
持续采样提示矩形与当前行/目标锚点，覆盖占位加载→SVG 就绪、错误内容切换、缩放、深色主题、低音谱号与简谱切换，
断言全程零重叠/零越界且最小间距不小于 6px；
原图视图 390x480（含上下滚动变化）与桌面 1280x800 的紧凑空闲提示、持续逐帧避让与行上下自适应由 check-score 覆盖。
然后导入一份单谱表曲谱，确认不显示声部筛选。全部检查通过后把截图和报告写到 `reference/artifacts/m6/`。

### 评分模式（M7-评分）

```bash
pnpm dev
pnpm check:scoring           # 纯逻辑与浏览器检查
node scripts/check-scoring.mjs --pure
```

`ScoreTracker` 不依赖 Web Audio 和 DOM，前半段用合成音高帧覆盖以下规则：首音锚定、准点完美、
偏早/偏晚、错音、八度 0.8 音高分、漏音窗口、暂停后重新锚定、等待首音时取消、主动结束补齐漏音。
后半段生成八音单声部 MusicXML 和 60 BPM WAV，让 Edge 把 WAV 当作麦克风，走完整的
`getUserMedia → Pitchy → 评分时间线 → 成绩对话框 → IndexedDB` 链路：首次点开始后在输入方式对话框选麦克风并
保存偏好，再确认状态条停在“等待首音”；演奏完后成绩对话框列出 8 个逐音结果，此时确认右侧控件已回到初始状态
（“开始”可用、停止禁用、不出现“重来”），评分记录写入 `runs` store，打开右上角菜单确认包含
“输入方式：麦克风”“播放音色：每次询问”与“评分记录”等入口，菜单里的“评分记录”能打开本次成绩详情；
再单独开始一轮直接使用已保存的麦克风、不再弹输入方式对话框，确认暂停后继续会回到等待当前音，而且暂停/继续
都不会再次弹出选择框。报告和截图在 `reference/artifacts/m7/`。

当前边界：验收使用 Chromium 假麦克风，尚未用真实乐器或手机麦克风记录验证；Pitchy 是单音检测，
同一只手的和弦演奏任意一个音就算这只手到齐，双手同时发声无法完整评分；两只手必须在上一次命中
后 1.5 秒内各演奏一次，超过时间窗只保留后演奏的那只手。

### 播放音色（M8）

播放音色选择 Web Audio 实时加法合成，而不是采样音色或 SoundFont：`app/lib/audio/piano.ts`
约 12.3 KB 源码、gzip 后约 3.5 KB，`app/lib/audio/violin.ts` 约 14.3 KB 源码、gzip 后约 4 KB；
`public/` 下不新增任何二进制素材（0 字节），没有新的运行时资源，`prepare-assets.mjs` 也未改动。

- 钢琴分音模型：按音区取 6–10 个略带非谐性的分音（低音区 10、中音区 8、高音区 6），
  每个分音有独立衰减，高次分音衰减更快；幅度按幂次衰减并归一化到总和 1；
- 钢琴自然延音与松键尾音：每音先有极短槌击起音（≤5ms），按音符时值自然衰减，到时后不硬切，
  而是按音区追加约 0.24–0.42 秒指数松键尾音（低音更长），振荡器在尾音结束后才停止；
  暂停、停止、定位与音源切换用约 40ms 的淡出，自然播完保留最后尾音，下次开始或停止时再清理；
- 小提琴音源（`app/lib/audio/violin.ts`）：按音区取 8–12 个带限加法谐波（偶次谐波减弱、
  高次滚降，幅度归一化），叠加约 0.04–0.12 秒起音、持续段与约 0.18–0.32 秒松键尾音；
  带延迟的 5.4Hz 轻颤音（约 3–6 音分，带轻微幅度调制）、琴体低通与 460Hz / 2200Hz 共振峰、
  短促带通弓噪起音和共享压缩器；`stopAll`/`close` 同样使用短淡出；
- 调度：播放模式仍用 25ms 前瞻循环与 120ms 前瞻窗口，暂停、停止、定位、切到后台或卸载时
  淡出并停掉所有声部；自然播完后停止调度、清空状态并回到初始未开始状态，最后尾音自然收完；
  卸载时还会关闭音源与 AudioContext；`usePlayback` 支持 `soundSource`（`piano` / `violin`，
  默认钢琴），音源在音频恢复后懒创建，切换音源时关闭旧音源并按当前选择重建；
- 错误处理：音源创建失败或排程失败时状态条显示中文提示（“无法播放：这个浏览器用不了音频播放。”/
  “无法播放：钢琴播放出错，请重试。”/“无法播放：小提琴播放出错，请重试。”/“无法播放：播放出错，请重试。”），不会让异常逃出定时器回调。

验证命令与结果：

```bash
pnpm check:piano                              # 纯逻辑回归，28/28，报告 reference/artifacts/m8/piano.run.json
pnpm check:violin                             # 纯逻辑回归，24/24，报告 reference/artifacts/m8/violin.run.json
pnpm check:pitch                              # Basic Pitch 分帧/onset/真实推理，15/15
pnpm check:resample                           # 重采样回归，8/8
pnpm check:tracker                            # 跟踪器合成帧，41/41
node scripts/check-scoring.mjs --pure         # 评分纯逻辑，23/23
pnpm lint                                     # exit 0
pnpm typecheck                                # exit 0
node scripts/check-jianpu.mjs                # 简谱排版纯逻辑，16/16
pnpm check:hint                               # 练习提示纯逻辑，41/41，报告 reference/artifacts/m10/hint.run.json
pnpm check:waterfall                          # 瀑布流纯逻辑，12/12，报告 reference/artifacts/m11/waterfall.run.json
node scripts/check-waterfall-browser.mjs --url http://localhost:3000 # 瀑布流真实浏览器检查（假 MIDI），9/9，报告 reference/artifacts/m11/waterfall-browser.run.json
node scripts/check-score.mjs --url http://localhost:3000   # 144/144
node scripts/check-practice.mjs --url http://localhost:3000 # 54/54
node scripts/check-scoring.mjs --url http://localhost:3000  # 44/44
node scripts/check-recognition.mjs --url http://localhost:3000/import/images
pnpm check:size                               # 547 files, max 10,000,000 bytes
```

浏览器验收覆盖播放开始/停止、完成回到初始状态、节拍器同步与按行自动滚动，不验证真实扬声器上的钢琴/小提琴音色；音色听感仍需人耳复核。

### PWA 安装

浏览器打开应用后，每次启动都会询问一次是否安装；在独立窗口
（standalone / window-controls-overlay）里运行或安装成功后不再询问，
「以后再说」只对本次启动有效。

- Manifest 的应用名是 `NoteFlow`，站点默认标题为「NoteFlow · 乐谱识别与演奏辅助」，各页标题为
  「页面名 · NoteFlow · 乐谱识别与演奏辅助」；
- 浏览器允许自动安装时，`beforeinstallprompt` 提供一键安装按钮；
  还没拿到安装事件时（例如首次访问）会改为显示浏览器菜单步骤；
- iOS 显示分享菜单 →「添加到主屏幕」；
- 安装后的桌面窗口使用 Window Controls Overlay：顶栏同时是拖动区，并按
  `env(titlebar-area-*)` 避让最小化 / 最大化 / 关闭按钮，按钮、链接和输入框不参与拖动；
- 验收脚本在文档加载前写入 `noteflow:install:off`，避免安装对话框挡住自动操作。

## 参考实现

`reference/homr-web` 是移植来源，可单独运行（它有自己的 node_modules）：

```bash
cd reference/homr-web
pnpm preview        # 或 npm run dev / npm run test:browser
```

## 数据与设置

IndexedDB 当前是 v4，业务数据分布在 `scores`、`collections`、`pages`、`assets`、`recognitions`、
`settings`、`annotations`、`runs` 八个 store：

- `collections`：谱集名称、封面资源与谱架排序；封面由用户拍摄或从图片选择，缩到 640 宽的 JPEG
  后存进 `assets`，不设封面时用默认叠纸封面。`scores.collectionId` 指向所属谱集，
  `scores.collectionOrder` 保存谱集内顺序。删除谱集只清空这两个字段，曲谱仍在本机。

- `settings`：每首曲谱一条，保存 BPM、拍号（`beats` / `beatType`）与默认声部；打开曲谱时若没有记录，
  按 MusicXML 的拍号生成默认值（BPM 80、双手）。切换曲谱不会互相覆盖。
- `annotations`：按视图分别保存，每页一条。原图视图用页面 ID（结构化乐谱用 `structured`），
  五线谱视图用 `staff:<页面 ID>`（结构化仍用 `structured`），简谱视图用 `jianpu:<页面 ID>`
  （结构化为 `jianpu:structured`）。笔迹存归一化 0–1 坐标与屏幕像素线宽，换设备或旋转屏幕后按页宽
  重算。撤销与清空只作用于当前视图，切换视图不会清掉其他视图的笔迹；清空时直接删记录，不留下空壳。
- `runs`：每次评分一条，按曲谱 ID 建索引；记录 BPM、拍号、声部、总分、四项统计、时长与逐音结果
  （音名、手、判定、偏差、实际听到的音）。历史列表按结束时间倒序，删除曲谱时一并删除。

旧版本的曲谱、页面、资源和识别结果会自动升级到 v4，不受影响。

## 还没做的

- 音符人工校正：识别结果只读，导出的是 Worker 写出的原始 MusicXML；
- MIDI 输入目前只在模拟环境里验证过，验收环境没有真实 MIDI 键盘；
- 播放模式的钢琴音色是 Web Audio 实时合成（加法分音 + 槌击噪声），不是真实采样或 SoundFont，音色与真实钢琴仍有差距，且尚未用真实扬声器/人耳验收音色；
- 评分时间线目前按 BPM 等分拍点，不处理渐慢 / 渐快、装饰音和跨小节的自由速度；双手同时发声仍
  受 Pitchy 单音检测限制；
- 批注重做：目前只有撤销与清空，历史栈不跨刷新保存；
- 真实乐器、噪声环境与手机麦克风下的跟踪调参：验收用的是 Chromium 假麦克风；
- 多页曲谱的旋转、裁切与重新排序后的识别复用；
- 练习复音检测依赖 Basic Pitch 模型（`public/models/nmp.onnx`，约 225 KB，`pnpm assets` 时下载）；
  拿不到模型时退回单音检测，界面会标为“单音检测”；
- PWA 离线：manifest、WCO 自定义标题栏、启动安装提示、图标与各页 SEO（统一产品简介 + 页面用途）已就位，
  Service Worker 与离线缓存还没做；
- 模型首次加载：还没有下载进度与持久化缓存，弱网下第一次识别要等约 152 MB 分片。
