# st-pjsk-live2d

SillyTavern「PJSK 剧情」前端的**页面 + 入口脚本**仓库（素材在另一个 Pages 项目）。

两种接入方式并存：

| | 同层方案（新） | 正则方案（旧，保留） |
|---|---|---|
| 怎么进 | 酒馆助手「角色脚本」import 一个 mjs | 一条正则把 `<game>` 换成加载器 |
| 界面 | 全屏接管，聊天和输入框藏起来 | 每个楼层里一个 iframe |
| 页面 | `pjsk-app.html`（开场白 + 剧情合并） | `pjsk-game.html`（只有剧情） |
| 状态 | 常驻，模型只加载一次 | 每层重来一次 |

## 目录

| 路径 | 内容 |
|---|---|
| `regex/pjsk-app.html` | **同层应用页**：开场白 + 剧情播放器合并版 |
| `regex/tavern/fullscreen.mjs` | **同层入口**：玩家在角色脚本里 import 这一个文件 |
| `regex/tavern/s2t.js` | 简→繁转换表：宿主自己的按钮 / 输入层跟着「切换繁体」用（按需动态加载） |
| `regex/pjsk-game.html` | 旧正则方案用的纯剧情页 |
| `regex/player/bundle.js` | 播放器本体（pixi + cubism4） |
| `regex/_headers` | Pages 响应头：CORS + 短缓存 |
| `live2d/` `motions/` `background/` `fonts/` `ui/` `Profile/` `fx/` | 素材本体（另传 `st-pjsk-assets` 项目） |
| `models.json` `backgrounds.json` `model_manifest.json` | 素材索引 |
| `酒馆正则.json` | 旧方案的正则（同层方案不需要） |

`regex/` 就是 Cloudflare Pages 的部署目录，**push 到 main 自动部署**。

## 地址

- 页面（Pages）：`https://st-pjsk-live2d.pages.dev/pjsk-app` · `.../pjsk-game`
- 入口脚本：`https://st-pjsk-live2d.pages.dev/tavern/fullscreen.mjs`
- 素材（另一个 Pages 项目 `st-pjsk-assets`）：`https://st-pjsk-assets.pages.dev/`

页面里的 `assetBase` 指向素材站，`playerBundle` 指向本项目的 `player/bundle.js`。

## 同层方案：怎么装

打开角色卡 → **酒馆助手 → 脚本库 → 当前角色卡 → 角色脚本**，新建一个脚本，
内容只有一行，启用：

```js
import 'https://st-pjsk-live2d.pages.dev/tavern/fullscreen.mjs';
```

装好后页面右下角会出现「打开剧情界面」入口按钮（沿用 `loading.html` 的 MIKU 头像：
薄荷色头发填满 + 眨眼 + 轻微浮沉，浅蓝→浅粉渐变胶囊 + 副标题 `PJSK STORY`；
整体叠了一层很淡的暗紫滤镜，暗色酒馆主题下不刺眼）。按钮可以**按住拖动**调整位置，
拖到屏幕任意边缘松手会**折叠成只剩 Miku 头像的 64×64 小方块**并吸边（再拖回中间恢复胶囊），
位置与折叠状态记在 `localStorage`（`pjsk.entry.pos`）。点它：

1. 隐藏 `#chat` / 输入区 / 顶栏，全屏挂起应用页
2. 聊天里还没有任何 `<game>` → 播开场白（起名、选组合、出发）
3. 开场白发出提示词 → 酒馆生成 → 新楼层的 `<game>` 自动推给应用页接续播放
4. 「对话」和「返回酒馆」在播放器右上角的菜单（三个点）里，不在画面外面；
   用「对话」发出消息后，菜单按钮左边会出现「等待回复」提示（转圈 + 三个点），
   直到 AI 回复到达 / 生成结束才收起；发出时如果这层回复没写 `<game>` 也会提示
   同菜单的「播放历史」会列出历史楼层里带 `<game>` 的 AI 对话（默认最新 8 条，
   底部可加载更多）：预览只有旁白和台词，右侧是该层出场角色头像，`i` 看完整原文，
   点卡片回放那一话（旧楼层回放不动当前聊天记录）
5. 手机上：竖持打开时会尽量切到系统全屏并在宿主文档上锁横屏（Android Chrome 里屏幕真的转成
   横屏，这样软键盘也横过来）；点「对话」时也会借手势再申请一次全屏+横屏锁。iOS 和
   TauriTavern（Android WebView 不支持 Screen Orientation 锁）拿不到方向锁时，「对话」
   退回与键盘同向的竖版输入层。输入区打开期间每 120ms 按「布局视口 / visualViewport /
   TauriTavern layout 快照」取小值重算位置：停靠键盘时顶到键盘上沿；若键盘是悬浮式、
   视口完全不缩（Sogou 横屏九宫格等），800ms 后自动改停到屏幕顶部，保证不会被盖住；
   背景只叠一层很淡的底部渐变，不再把画面压黑
6. 「返回酒馆」原样还原界面（草稿还在）
7. 菜单 → 更多 → **切换繁体**：界面文字换成繁体（台词与剧情文本保持原样），选择会记住；
   同层宿主自己的「对话」输入层（按钮 / 占位符）也跟着转

> 不想让它自动全屏：脚本内容写成下面两行（第一行关掉手机沉浸横屏）。
>
> ```js
> window.parent.PJSK_FS_NO_IMMERSIVE = true;
> import 'https://st-pjsk-live2d.pages.dev/tavern/fullscreen.mjs';
> ```

想停用就关掉脚本；关掉时界面会自己还原。

> 旧的正则如果还开着，测试同层前先关掉它，否则同一段剧本会被渲染两次。

## 同层方案：它是怎么工作的

```
酒馆宿主页
├─ fullscreen.mjs（隐藏的角色脚本 iframe，同源，能操作父页 DOM）
│    ├─ 顶栏按钮 / 隐藏 #chat
│    └─ <iframe src=".../pjsk-app?host=1">   ← 跨域，只走 postMessage
├─ 应用页（开场白 + 剧情，共用一套 PJSK_APP）
└─ 消息楼层（剧本和选择仍然写在这里，可重生成 / 可回滚）
```

postMessage 协议（改代码时对照）：

| 方向 | 消息 | 作用 |
|---|---|---|
| 宿主 → 页面 | `hello` | 问就绪，回 `ready` |
| 宿主 → 页面 | `intro` / `script` | 播内置开场 / 播指定剧本 |
| 宿主 → 页面 | `state` | 查进度 |
| 页面 → 宿主 | `ready` | `booted:true` 才算内核就绪（此前推的剧本会排队） |
| 页面 → 宿主 | `loaded` | 这段剧本装载成功 / 失败原因 |
| 页面 → 宿主 | `end` | 演到最后一帧了（不额外弹提示，剧本自己有收尾横幅） |
| 页面 → 宿主 | `intent` | 要往酒馆发一条消息（开局提示词 / 地图前往 / 玩家输入） |
| 页面 → 宿主 | `choice` | 选项收口，带要写回那一层的正文和 extra |
| 页面 → 宿主 | `fatal` | 致命错误：应用页错误页左上角自带「返回酒馆」按钮（发 `ui: chat`），宿主不再弹 toast / 兜底按钮条 |
| 页面 → 宿主 | `api` | 调酒馆接口（好感变量 / 世界书）：`name` + JSON `args` |
| 宿主 → 页面 | `api-result` | 把接口返回值 JSON 化发回（白名单，只放行读写所需接口） |
| 宿主 → 页面 | `pending` | `{on: true/false}`：发消息后等 AI 回复时亮起「等待回复」提示（`MESSAGE_RECEIVED` / `GENERATION_ENDED` / `GENERATION_STOPPED` / 切聊天时收起） |
| 页面 → 宿主 | `locale` | `{trad: true/false}`：界面繁体开关变了；`ready` 里也带上当前值，宿主据此把按钮 / 输入层文字折繁体（按需加载同目录 `s2t.js`） |

页面只在带 `?host=1` 时进外部模式；不带就是普通网页，行为和老版一致。

应用页是跨域 iframe，拿不到酒馆注入的 `TavernHelper`；所以好感变量、剧情条目、
学年人设开关、播放历史（`getChatMessages` + `getLastMessageId`）都走 `api` / `api-result`
这组消息，由同源的 `fullscreen.mjs` 代调 `getChatMessages` / `getVariables` /
`getWorldbook` / `replaceWorldbook` 等接口。
页面这边在 `window.TavernHelper` 上挂了同名影子对象（只在 `?host=1` 且没有真接口时），
`thApi()` 和 `story.core.js` 的 `IN_TAVERN` 判断不用改。

### 两个踩过的坑（改这段代码前先看一眼）

1. **页面 → 宿主的消息必须听父页。** 应用页是 `#pjsk-fs-root` 里的跨域 iframe，
   `postMessage` 打给的是 `window.parent`（酒馆页面）；而 `fullscreen.mjs` 自己跑在
   酒馆给的 srcdoc 子帧里。只听 `window` 的话，`ready` / `loaded` / `end` / `choice`
   **一条都收不到**——现象是剧本能推下去（宿主 → 页面方向正常），但宿主永远以为内核没就绪：
   选项写不回楼层、开场白推不进去、`end` 也没人管。现在两个 window 都听，`WeakSet` 去重。
2. **合并页在宿主模式下不要自己播开场白。** 应用页里内嵌着开场白，如果 boot 时先播一遍，
   宿主的 `ready` 又推一次 `intro`，同一段开场白会连播两遍、进度被重置（看着像「点了没反应」）。
   现在 `?host=1` 时 boot 完成后只发 `ready` 待命，播什么全交给宿主决定。
   宿主推新剧本时还会调 `PJSK_INTRO.abort()`，把名字框 / 选项 / 世界面板收掉。

## 重新构建

改完 `game-renderer/` 或 `intro-player/` 之后：

```bash
# 1. 播放器页面（两个产物都从它派生）
cd game-renderer
python tools/build_player.py \
  --asset-base https://st-pjsk-assets.pages.dev/ \
  --player-bundle https://st-pjsk-live2d.pages.dev/player/bundle.js \
  --out dist-player

# 2. 同层应用页（开场白 + 剧情合并）
cd ../intro-player
python build_intro.py --with-game          # -> pjsk-app.html

# 3. 旧正则页 + 开场白单独版
cp ../game-renderer/dist-player/pjsk-game.html ../st-pjsk-live2d/regex/pjsk-game.html
python build_intro.py                      # -> pjsk-intro.html + regex-replacement.txt

# 4. 放进部署目录，push 自动部署
cp pjsk-app.html ../st-pjsk-live2d/regex/pjsk-app.html
cp tavern/fullscreen.mjs ../st-pjsk-live2d/regex/tavern/fullscreen.mjs
cp ../game-renderer/js/s2t.js tavern/s2t.js
cp tavern/s2t.js ../st-pjsk-live2d/regex/tavern/s2t.js
```

## 注意

- **文件名大小写不能改**：Pages 和本地 Windows 的大小写规则不一样，改完本地能跑、线上 404。
- `regex/_headers` 的 `Access-Control-Allow-Origin: *` 不能删：酒馆和 Pages 不同源，
  跨域 import 入口脚本、`$('body').load()` 拉页面都靠它。
- **首次打开要等模型**：遮罩会显示「角色 2/5 · 文件 40/40」。同层方案下这份等待只付一次，
  之后换剧本复用已下载的素材；但每次换剧本仍会重建舞台（上游库 `load()` 每次都 new Stage），
  大约 1~3 秒，由播放器自带的加载遮罩盖住。
- **素材改了文件名**要重跑 `tools/build_index.py` 更新 `models.json` / `backgrounds.json`，
  页面不用重建。
- `buildStamp` 写在页面里，右下角报错卡片能对照，用来确认线上跑的是哪一版。
