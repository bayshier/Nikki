# Nikki 游戏合集 · Agent 开发约定

给 AI 编码代理的项目速览。动手前先读这里,可以少踩坑。

## 项目形态

- **纯原生 HTML/CSS/JS,零依赖、零构建**:打开网页即玩,部署在 GitHub Pages。
  不引入 npm/打包器;three.js 走 `vendor/three/` 本地 vendor + importmap(r160)。
- 每个游戏一个自包含文件:`games/*.html`;大型游戏用目录(`games/match3/`、`games/dopa/`)。
- 3D 大场景在 `isle3d/`(模块化 js + `CONTRACT.md`),公共 three.js 封装在 `shared/three-kit.js`。
  画面升级层在 `isle3d/js/post.js`(卡通着色注入 / 描边 / 泛光 / 调色),约定见下方「isle3d 渲染约定」。
- 公共系统层 `shared/common.js`(命名空间 `Nikki`):统一钱包 Wallet、每日挑战 Daily、
  猫咪图鉴 Dex、存档读写 jget/jset(带 `{v}` schema 版本包裹)、手感系统 Feel。
  所有游戏共用金币与图鉴,新游戏必须接这套而不是自己开新的 localStorage 键。
- **有独立上游的游戏不要手改副本**:`games/pelican-isle/`(鹈鹕环岛记)来自独立仓库
  [bayshier/pelican-isle](https://github.com/bayshier/pelican-isle)。改游戏请改上游,
  再跑 `python3 tools/sync_pelican.py` 同步进合集(脚本只做三件事:复制 `js/`、改写 index.html
  的 importmap 并挂上 `common.js`、把用到的 addons 补到 `vendor/three/addons/`)。
  上游里所有合集相关代码都用 `typeof Nikki !== 'undefined'` 守卫,独立运行时自动跳过。
- **`games/slipper-battle/`、`games/pig-wash/`、`games/butter-pan/` 是小红书小工具的独立包,
  不接合集公共层**(用户明确要求:不走 Nikki 钱包 / 存档 / 每日挑战),见下方「小红书小工具约定」。

## 小红书小工具约定(三款独立包)

- 平台规则(官方文档站外网打不开,以下是代码里已落实的约束):`window.xhs.miniTool` API 按客户端
  build 号门控(`platform.js` 的 `MIN` 表:存储 9460 / 振动 9500 / 关注 9510 / 分享 9530 / 赞赏 9533 / 常亮 9550);
  **禁止一切网络请求**(§3.2)、禁止内联脚本和行内事件(§2.5)、禁 eval / Worker / WASM / iframe;
  上传有文件类型白名单(wav 实测被拒)。
- 所以**美术与音频全部 base64 内嵌**:`art-data.js` / `tex-data.js` / `audio-data.js` 是生成物,不要手改。
  出图走 `python3 tools/artgen.py xhs --only <名字>`,源图落 `assets/xhs/<game>/`,再转 WebP(体积约为 PNG 的 1/5)
  写进数据文件;游戏里图没到位就用代码绘制 / 纯色材质兜底,零图片也能跑。
- three.js 是 r128 UMD:`new THREE.Texture(img)` 之后必须手动 `tex.needsUpdate = true`,否则 version 停在 0
  永远不上传,采样全黑(洗猪墙体贴图踩过)。
- IIFE 空参调用时 `_host` 是 undefined:读 `_host.xxx` 之前先判空,全局注入值(`SB_EDITION` / `G`)要从
  `globalThis` 上取(拖鞋 core.js 踩过:加载即崩,`window.game` 不存在,画面全黑)。
- **通关判定不能是死门槛**:黄油锅(覆盖率 ≥ 90%)和洗猪(泥量 < 3% 且最深斑 < 130)都被真人试玩撞上
  "涂满/洗净了却不过关"。现在黄油锅多了"≥ 85% 且停手 5 秒直接判过",洗猪泥量达标后深斑还在也给 1.5 秒宽限。
  另外黄油锅 `coat.js` 的贴边膨胀必须按快照判邻居(原地改同一数组会沿每行级联到画布边缘,圆锅的方块角
  全被算成锅内,覆盖率上限 85%)。
- **验证通关要走真实输入路径**(模拟拖动 / 冲水),别只用 `skip()` 这类直接写满掩膜的测试钩子——
  上一轮就是只信了钩子,没发现真人根本涂不到 90%。
- 平台按钮(关注 / 分享 / 赞赏)只在能力存在时显示,浏览器里别出现点了没反应的按钮;
  `platform.js` 的版本号是异步解析的,门控要放在 `PWPlatform.init` 回调里。
- 这三款保留 `user-scalable=no`(拖拽玩法防止误触缩放),体检报的 noZoom 是有意为之。
- 后台标签 rAF 不跑:测试用 `/tmp/xhs-test/raf-shim.js` 接管 `requestAnimationFrame` + `performance.now`,
  `window.__step(n, ms)` 逐帧推进,画布内容在同一个 evaluate 里紧跟渲染 `toDataURL` 同步抓。

## 「解压撸撸」系列(12 款,复刻 X 上的触感游戏合集)

- **引擎 v3 是真正的软体**(`shared/squish.js`,ES 模块):图片铺在质点网格上(格子 ~22px),结构 / 剪切 / 弯曲弹簧 +
  每格保面积(压力),手指是有半径的指腹(按 = 把质点吸向指腹中心,拖 = 注入手速),毛发发根跟着网格、发梢有惯性,
  three.js 按变形后的网格贴图。v2 只让轮廓变形、图片内部是刚性的,用户说"不是单纯把图片凹陷",所以整个重写了。
- 用 v3 的页面要:`<script type="importmap">{ "imports": { "three": "../vendor/three/three.module.min.js" } }</script>` +
  `<script type="module">import { Squish } from '../shared/squish.js'`;`Chill` / `Nikki` 仍是普通脚本。
  引擎会把 2D 画布包进 `.squish-stack`,上面叠一层透明的 WebGL 画布;截图要用整页截图,`toDataURL` 抓不到主体。
- 游戏传的 `k` / `d` 还是老语义(基准 140 / 9),引擎内部换算成倍率;保面积的静止面积是**半格**(更新时算的是三角形面积),
  写成整格会让每个格子都以压扁了一半 → 静止也炸。`deepest()` 在按着时报压扁量(实按 ≈ 0.3),松手 / 拽边缘时报负的拉伸量;
  撕软糖的 tear 用含边缘点的拉伸,给游戏看的只用主体内的弹簧。

- 入口:`games/pet-*.html`(撸猫 / 马 / 垂耳兔 / 鱼糕)、`games/squish-*.html`(面包 / 果冻 / 布丁 / 软糖)、
  `games/melon-soda.html`、`games/lizard-shed.html`、`games/dog-welcome.html`、`games/chikuwa-stuff.html`。主页分类 `chill`。
- **共用引擎 `shared/squish.js`**:抠图 → 从中心沿 N 个方向采 alpha 轮廓 → 每个边界点一根弹簧。手指在主体里滑动 = 边界
  硬约束跟到手指(松手弹簧回弹);按住边缘拖 = 拎起来(`lift`,松手掉落 `onLand`),拽太狠触发 `onTear`;可选沿轮廓长毛。
  音效全 WebAudio 合成(`Squish.Sfx.squish / setPurr / pop / crackle`)。页面胶水在 `shared/chill.js`(画布自适应、
  兜底 blob、HUD、公共层接法),样式 `shared/chill.css`。新增一款 = 抠图 + 30 行参数 + 玩法回调。
- 三个踩过的坑:① 按压必须用硬约束,用速度冲量会被弹簧抵消,只能凹进去 1%;② `Feel.play` 的 update 不传 dt,
  胶水层统一喂 1/60;③ 后台标签 rAF 被节流,测试要靠 `window.__chill.step(n)` 手动推帧(每款都有)。
- v2 引擎多了 `face` 配置(眼睛 / 嘴的归一化坐标 + `patch` 用毛色盖掉原图的眼睛):`body.setFace('happy'|'dizzy'|'scared', 秒)`。
  原图没有脸的(果冻 / 布丁 / 面包 / 软糖 / 鱼糕)用 `eyesAlways` 直接画一对眼睛。拎起的 `lift ≤ 0`,重力把它拉回 0。
- 三个只有真人路径才暴露的坑:① 满级判定 `>= 1` 永远到不了(同一帧里先衰减再判定)→ 用 0.995;② 拎起后重力方向写反,
  果冻悬在半空;③ "按了多久"用了 `performance.now()`,推帧测试时墙钟不走 → 用帧数。**每款都要跑到"满级时刻"再截图**。
- 游戏自己的"死区"也要防:汽水起始液面 86% + 最大倾角 26° 永远洒不出来;蜥蜴撕皮曾要求单次事件跳过 8% 才记进度,
  真人慢拖永远撕不动 —— 阈值类玩法一律用"慢操作"的真实输入再试一遍。

## 游戏循环约定(重要)

- **逻辑必须跑在固定 60Hz 步长上**,不要裸 `requestAnimationFrame` 按渲染帧跑逻辑——
  高刷屏(144Hz)上游戏会等比加速。二选一:
  1. 接 `Nikki.Feel.play(update, draw)`(2D 游戏首选,自带 hit-stop 与 trauma 屏震);
  2. 自写累加器(参考 `games/mario.html` 的 STEP/acc 模式,渲染可用 alpha 插值)。
- update 里的数值都是「每 tick 常量」(60Hz 下校准),不要混入真实 dt;
  渲染侧动画(云、水纹)用真实 dt 缩放。
- 手感三件套从 `Nikki.Feel` 拿:`shake(0..1)` 屏震、`hitStop(ticks)` 顿帧、
  `offset(maxX, maxY)` 在 draw 开头取偏移量做 `ctx.translate`(背景多画一圈遮露边)。
- 切后台:rAF 会被浏览器冻结,恢复时累加器必须钳制(参考 Feel.play 的 MAX_LAG)。

## 存档约定

- 经 `Nikki.jget/jset` 读写,自动带 schema 版本;读取端兼容无版本的旧格式。
- 跨游戏数据(金币/图鉴/每日挑战)只走 Wallet/Daily/Dex,键名 `nikki_*`。
- **`Nikki` 是顶层 `const`(词法绑定),不是 `window` 的属性**——判断"是否在合集里"要写
  `typeof Nikki !== 'undefined'`,写成 `window.Nikki` 永远是 undefined(踩过:并入了却没发金币)。
- 新游戏接入三件套:最佳成绩键 `nikki_<game>_best`、`DAILY_POOL` 加一条、主页卡片加一行。
- 子目录里的游戏在 `common.js` / 主页里没有统一的路径表,每日挑战横幅靠主页里的 `PATHS` 查表——
  新增子目录游戏记得补。

## 主页(index.html)约定

- 主页是「纸上游戏架」:精选舞台 → 猫窝大厅(3D 猫窝 + 今日挑战票券 + 资产便签 + 图鉴进度)→
  带分类筛选的游戏架。皮肤(纸 / 墨线 / 胶带 / 便利贴)直接写在 `index.html` 里,
  **不再引用 `shared/sketch.css`**(那个文件现在只给 `dex.html` 用)。
- **封面用真图,不用 emoji 当图标**:3D 游戏放真实游戏截图到 `assets/covers/*.jpg`(960×540);
  其余游戏用 AI 出的 Key Art `assets/covers/key/<游戏>.jpg`(960×720,`tools/artgen.py covers` 生成,
  提示词就是配方,写在脚本的 `COVERS` 里);配对 / 打地鼠两张用的是猫咪真实照片。
  新增游戏 = 在 `COVERS` 里加一条提示词 → 出图 → 加一张 `.card`。
- 卡片是静态 HTML(不依赖 JS 也能看到全部游戏),JS 只负责成绩、每日挑战和筛选。
- **这个仓库有多个会话同时在改**(本机的、远端的)。`index.html` 被整文件覆盖过一次
  (2026-12-01:另一个会话基于改版前的旧文件加卡片,把改版和两个游戏的入口一起盖掉了)。
  **重写整个文件之前先 `git pull --ff-only`,并以当前版本的副本为底**;同步之后如果发现某个文件
  被换回了旧样子,从历史恢复再合并,别二选一。独立拷进来的小游戏(黄油锅锅 / 洗猪模拟器 / 拖鞋大作战)
  还没接合集的钱包与存档,主页卡片上已注明。
- 改版后跑设计审计(两种屏宽必须修的应为 0):
  `node <design 技能目录>/scripts/audit.mjs "http://127.0.0.1:8931/index.html" --project`。

## 美术:出图管线与槽位

- **出图渠道**:内网中转的 qwen-image-3.0-pro(2026-11-25 重测已恢复)。统一走
  `python3 tools/artgen.py list|slots|covers|all [--only a,b] [--force]`:串行、每张间隔 ≥20 秒
  (并发 3 路就 429)、断点续跑、白底抠图、按规格落盘。**提示词和游戏一起进仓库**,
  想重出某张图就改 `SLOTS` / `COVERS` 再跑。密钥由 `qwen-image` 技能的 `imggen.py` 从
  `~/.zcode/v2/provider_config.json` 读,换机器要保证这个文件在。**改了提示词要删 `/tmp/artgen_raw/<key>.png`**
  (原图缓存键是输出路径,不含提示词,`--force` 只重做抠图)。清单里的 `xhs` 现在也承接合集内部的全图贴图(不抠图)。
- **游戏内精灵走美术槽位**(`shared/art-slots.js`):游戏声明
  `ArtSlots.define("<game>", { 槽位: { file, size:[w,h] } })`,绘制处写
  `if (!ArtSlots.draw(ctx, "<game>", "槽位", x, y, 尺寸, 旋转)) { …代码兜底画法… }`。
  图在就用图,没图自动退回代码绘制,零依赖不受影响;`whenSettled(game, cb)` 等所有槽位图落定后回调
  (要把贴图放进页面 DOM 时用)。已接:守塔(老鼠 / Boss / 三座炮塔)、弹幕(主机 / 三种敌机 / 母舰)、
  高尔夫(毛线球)、飞飞猫(猫咪)、猫吃小鱼(猫头);2048 的方块图标走它自己的 `ICON_SRC` 表。
  **出图时主体必须被完整描边包住**,否则白色部分会连到背景被一起抠掉;带朝向的槽位
  (弹幕主机机头朝上)出图后一定在游戏里看一眼。
- **仓库里现成可复用的道具图**:`assets/icons/`(24 张猫咪道具)和 `assets/items/`(12 张)都是
  256² 透明底,新游戏先翻一遍再决定要不要出图。

## 页面规范(2026-11-25 全站体检后统一)

- **不外链 Google Fonts**:拉丁字体自托管在 `shared/fonts.css`(Fredoka / Nunito 可变字体,SIL OFL),
  中文走系统字体栈。国内访客多半连不上 Google,外链会阻塞首屏。
- **不禁缩放**:viewport 只写 `width=device-width, initial-scale=1.0`;玩法区靠 canvas 的
  `touch-action: none` 防误触,不靠全局 `user-scalable=no`。
- **文字对比度 ≥ 4.5:1**:粉色主题里当文字色用的两个变量统一加深为 `--hk-deep: #c2185b`、
  `--hk-muted: #8f5267`(原来的 #ff6b9d 对白底只有 2.68:1);白字按钮的渐变两端都得够深。
- **最小字号 12px**(HUD 标签、道具名、说明文字都算);多行中文行高 ≥ 1.5。
- 每个页面都加「减少动态效果」规则:
  `@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: .001s !important; animation-iteration-count: 1 !important; transition-duration: .001s !important; } }`。
- **体检命令**(任何页面都可以,约 20 秒):
  `node <design 技能目录>/scripts/audit.mjs "http://127.0.0.1:8931/<路径>" --project --all`。
  注意它会把守塔 / 高尔夫 / 消消乐误判成"幻灯片",报出的文字重叠 / 超出画布 / 打印样式是假阳性
  (坐标里出现负数就是这类),这几款直接看截图。
- **开局 / 结算面板统一用「实心纸卡 + 深色字」**(`.ovcard`,卡丁车 / 高尔夫 / 高尔夫 3D / 弹幕 / 守塔已是):
  半透明深底 + 白字压在 HUD 上,手机上糊成一团。结算页如果复用 `#overlay` 做 `innerHTML`,记得把内容包进
  `<div class="ovcard">`。画布游戏的字号按**缩放后**的尺寸算(960 宽画布缩到 360,13px 只剩 5px)。
- three-kit 的 `initRenderer` 不管尺寸:每个 3D 游戏必须自己 `renderer.setSize(cv.clientWidth, cv.clientHeight, false)`
  并设 `camera.aspect`,监听 resize(卡丁车从没调过,一直拿 canvas 默认 300×150 的缓冲被 CSS 拉伸)。
- 竖屏手机上 3D 画布要撑满高度(`height: calc(100dvh - 头部)`),别留一条 16:9 的窄带。
- **小游戏接 BGM**:`shared/bgm.js` 复用艺术长卷的曲库(`shared/art-music.js`),一行
  `BGM.use(曲目号, "#overlay", "放开关的容器")`;遮罩显示时停、对局中播、切后台停。

## isle3d 渲染约定

- **主循环只调 `post.render(t)`**,不要直接 `renderer.render`:低画质时它内部会退化成直出。
- **卡通着色是自动的**:模块装载完后 `applyToon(scene)` 给全场 `MeshStandardMaterial` 注入
  三阶色阶 + 边缘光,模块写普通标准材质即可,不用自己处理。自定义 `ShaderMaterial` 不在注入范围内。
- **改 three 内置着色器的三个坑**(都踩过,症状都是"画面全白/物体消失"而不是报错):
  1. `onBeforeCompile` 拿到的着色器里 `#include <...>` **还没展开**。要改某个 chunk 内部,
     必须手动展开 `THREE.ShaderChunk.xxx`、在展开后的文本上打补丁、再替换回原位;
     直接搜函数名会搜不到,补丁静默失效。
  2. 挂进 `shader.uniforms` 的同时,GLSL 里必须写 `uniform vec3 uX;` 声明,否则整个程序编译失败。
  3. 自定义 `ShaderMaterial` 开 `fog: true` 时,uniforms 必须合并 `THREE.UniformsLib.fog`。
- **自定义着色器收尾两行不能省**:`#include <tonemapping_fragment>` + `#include <colorspace_fragment>`。
  渲染进 HDR 缓冲时它们自动为空操作,低画质直出时才做色调映射——两条路径的画面才一致。
- 画质三档:high = 描边 + 实时投影 + 泛光(整帧约为中档 3 倍),mid = 泛光 + 调色,low = 直出。
  切换画质走 `applyQuality()`(会通知模块的 `ctx.onQuality` 回调),不要只调 `post.setQuality`。
- 循环平移 / 超出画面的内容要自己裁剪或做到"够大"(海面 3000²、穹顶 1100);
  海平线处天空的"地平线以下色"必须等于 `scene.fog.color`,否则会出一条接缝线。

## 验证方式

- **全集合集体检两条命令**:`node tools/scorecard.mjs`(静态:公共层接入 / 固定步长 / 美术槽位 / 页面规范,一张表)
  和 `tools/shot-harness.mjs`(ZCode 浏览器里跑:真页面、真 rAF、手机尺寸,每款截「标题 / 开局 / 玩两秒」,
  拼成对比图看哪款还是代码色块、哪款下面空着半屏)。改版前先跑这两条拿基线。
- 零构建没有测试框架;3D 游戏留确定性钩子(参考 `window.__golf3d.step(n)`,
  后台标签 rAF 冻结时也能跑物理断言),改动后起本地服务 + 浏览器冒烟。
- **本地服务用 `python3 tools/serve.py 8931`**(带 `Cache-Control: no-store`),不要用
  `python -m http.server`:后者不发缓存头,Chrome 会给"很久没改过的模块"判很长的缓存新鲜期,
  改完刷新可能还在跑旧代码(而刚改过的文件又能生效),测试结论会悄悄失真。
- isle3d 的钩子都在 `window.__isle`:`step(t)` 确定性推进并跑一遍模块 update、`checkViewport()` 视口自检、
  `setQualityLevel(0|1|2)` 切画质、`post.debug(1..5)` 看预通道 / 描边掩码 / 纯场景色 / 纯泛光。
  IAB 后台标签 rAF 会暂停,相机停在原点——测试要自己摆好 `camera.position` + `lookAt` 再渲染。
- **改过着色器必须查编译结果**:`renderer.info.programs.filter(p => p.diagnostics).length` 应为 0。
  three 的编译错误只打在控制台,不抛异常,表现是"那些面没画出来"。
- 2D 游戏至少验证:加载无报错、开局、核心事件路径(死亡/进洞/消行)不抛错。
