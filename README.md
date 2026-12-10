# st-pjsk-live2d

SillyTavern「PJSK 剧情」前端用的**素材包 + 页面源文件**。

播放器不是独立应用：酒馆里一条正则把 `<game>` 块换成一个小加载器，
加载器用 `$('body').load()` 把 `regex/pjsk-game.html`（Cloudflare Pages）拉进沙箱，
页面再去 GitHub raw 取这里的模型 / 背景 / 动作。

## 目录

| 路径 | 内容 |
|---|---|
| `live2d/` | Live2D 模型（moc3 / 贴图 / physics3），2044 个文件 |
| `motions/` | 动作与表情 motion3，11057 个文件 |
| `background/` | 背景 webp，319 张 |
| `fonts/` | 剧中字体（子集化） |
| `ui/` | 对话框 / 按钮 / 转场贴图 |
| `Profile/` | 菜单和地图事件用的头像 |
| `fx/` | 全息、转场特效贴图 |
| `models.json` `backgrounds.json` `model_manifest.json` | 素材索引（播放器按它找文件） |
| `player/bundle.js` | 播放器本体（pixi + cubism4） |
| `regex/` | **Cloudflare Pages 的部署目录**：`pjsk-game.html` + `_headers` |
| `酒馆正则.json` | 直接导入酒馆的正则（替换串指向上面的 Pages 地址） |

## 两个地址

- 素材（GitHub raw，页面里的 `assetBase`）：
  `https://raw.githubusercontent.com/Cat-organ/st-pjsk-live2d/main/`
- 页面（Cloudflare Pages）：
  `https://st-pjsk-live2d.pages.dev/pjsk-game.html`

## 把素材搬到 Cloudflare Pages（可选，但快很多）

GitHub raw 在国内经常连不上或者只有几十 KB/s，页面就会一直卡在「正在准备立绘」。
再建一个 Pages 项目专门放素材，走 Cloudflare 的 CDN 会稳很多。

### 方式一：连 Git 自动部署（推荐，不用本地传 1.7 GB）

Workers & Pages → Create → Pages → Connect to Git → 选本仓库，然后：

| 字段 | 填什么 |
|---|---|
| Project name | `st-pjsk-assets`（域名就是 `st-pjsk-assets.pages.dev`） |
| Framework preset | None |
| Build command | `mkdir -p dist && for d in */; do case "$d" in regex/\|player/\|dist/) continue;; esac; cp -r "$d" dist/; done && cp models.json backgrounds.json model_manifest.json _headers dist/` |
| Build output directory | `dist` |

有这一步 `cp` 的原因：仓库根还放着 `.git`、`regex/`、`player/`，直接拿根目录当产物
会把 1.12 GB 的 git 包也传上去（单文件超过 25 MiB 会直接失败）。
`dist/` 里只留素材、三个索引和 `_headers`；用 `for` 遍历是为了以后新增目录
（比如现在的 `intro-sekai map/`）不用回来改命令。

建完到 Settings → Build → **Build watch paths** 填：

```
live2d/*, motions/*, background/*, fonts/*, ui/*, Profile/*, fx/*, *.json, _headers
```

这样改页面（`regex/`）不会触发素材站重建，省构建次数。新增的 `intro-sekai map/`
没写进去，改了它要手动触发一次（或者干脆不填 watch paths，所有 push 都重建）。

### 方式二：本地 wrangler 直传（要自己上传 1.7 GB）

```bash
cd /d K:\st-pjsk-live2d
npx wrangler pages deploy . --project-name=st-pjsk-assets
```

wrangler 会自己跳过 `.git`、`node_modules`、`_headers`（它们是内置忽略名单），
其余文件都会上传，包括 `regex/`、`player/`、`README.md`——不影响使用，只是多几 MB。

### 建完之后

1. 确认素材站能取：
   ```bash
   curl -sI https://st-pjsk-assets.pages.dev/models.json
   ```
   `200` 且带 `Access-Control-Allow-Origin: *` 就成了。
2. 把页面里的素材地址换过去重建（`game-renderer/` 下）：
   ```bash
   python tools/build_player.py --asset-base https://st-pjsk-assets.pages.dev/ --player-bundle https://st-pjsk-live2d.pages.dev/player/bundle.js
   ```
   然后把 `dist-player/pjsk-game.html` 覆盖到 `regex/`，push。
3. `_headers` 里给了 CORS 和缓存（模型 7 天、背景 1 天、索引 10 分钟）。
   换了素材又不想等缓存，控制台 Purge Everything 或者改文件名。

> 限制：Pages 免费版单站 20,000 个文件、单文件 25 MiB。现在是 13,486 个文件、
> 最大 3.7 MB，都在线内。
>
> 想换回去就 `--asset-base https://raw.githubusercontent.com/Cat-organ/st-pjsk-live2d/main/` 重建。

## 注意

- **文件名大小写不能改**：GitHub raw 和 Cloudflare Pages 都是区分大小写的，
  Windows 本地不区分，改完在本地能跑、线上 404。
- `regex/_headers` 里那行 `Access-Control-Allow-Origin: *` 不能删：
  酒馆和 Pages 不同源，没有它 `$('body').load()` 会被浏览器拦掉。
- **首次打开会先等一会儿**：页面进场时先把这一场要出场的几个模型拉进缓存
  （遮罩显示「正在准备立绘 2/3」），备齐再开演。因为播放器给「角色上场」只留
  12 秒，素材在 raw 上经常超时，超时那一句的立绘会被永久丢掉（只剩台词）。
  第二次打开有浏览器缓存，通常几秒就开演。
  想关掉：页面里的 `PJSK_SETTINGS.warmup = false`；想改备几个：`warmupModels`。
- 换页面地址（换 Pages 项目 / 换域名）要同时改两处：
  `regex/pjsk-game.html` 里的 `assetBase`（`build_player.py --asset-base` 重建）
  和 `酒馆正则.json` 里 `replaceString` 的那条 URL。

## 重新构建页面

在开发工作区的 `game-renderer/` 下：

```bash
python tools/build_player.py --asset-base https://raw.githubusercontent.com/Cat-organ/st-pjsk-live2d/main/
cp dist-player/pjsk-game.html <本仓库>/regex/pjsk-game.html
```

`build_player.py` 会连 `assetBase`、`playerBundle` 和构建时间戳一起写进页面。

仓库已经连到 Cloudflare Pages（部署目录 `regex/`），**push 到 main 会自动部署**，
不需要手动上传。`buildStamp` 可以在页面右下角的报错卡片里对照。
