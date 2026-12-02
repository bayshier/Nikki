#!/usr/bin/env python3
"""AI 美术生成管线:出图 → 白底抠图 → 按规格落进仓库。

出图走内网中转的 qwen-image-3.0-pro(密钥由 qwen-image 技能的 imggen.py 从
~/.zcode/v2/provider_config.json 读取)。**提示词就是素材配方**,和游戏一起进仓库 ——
以后想重出某张图、调风格、补新槽位,改这里的 SPECS 再跑一遍就行。

用法:
  python3 tools/artgen.py list                 # 列出全部条目与完成状态
  python3 tools/artgen.py slots                # 填美术槽位 assets/art/<游戏>/<槽位>.png
  python3 tools/artgen.py covers               # 主页插画封面 assets/covers/key/<游戏>.jpg
  python3 tools/artgen.py all --only mario,td/mouse --force
                                              # 只出指定的;--force 覆盖已有文件

规矩:
  · 串行、每张间隔 ≥20 秒(中转并发 3 路就 429),断点续跑(目标文件已存在就跳过)
  · 原图缓存 /tmp/artgen_raw(不入库);主体必须被完整描边包住,
    否则白色部分会连到背景被一起抠掉
  · 槽位尺寸必须和游戏里 ArtSlots.define 声明的一致(td/shmup/golf 各自 256²,母舰 512×256)
"""
import argparse
import os
import re
import subprocess
import sys
import time

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = "/tmp/artgen_raw"
GAP = 21                       # 两次出图之间的间隔(秒)
IMGGEN = os.environ.get("QWEN_IMGGEN") or os.path.expanduser(
    "~/.zcode/skills/qwen-image/scripts/imggen.py")

# 游戏内精灵:和 assets/icons 已有的 24 张道具同一套风格
STYLE_ICON = ("cute cartoon game icon, kawaii style, thick clean dark-brown outline, "
              "vibrant saturated colors, soft shading with glossy highlights, single object "
              "perfectly centered, isolated on pure solid white background, no shadow, no ground, "
              "no text, no watermark, no border, mobile casual game asset, full object visible")
# 主页封面:粗墨线贴纸插画风
STYLE_COVER = ("cute kawaii cartoon sticker illustration, bold thick dark outline, flat vivid colors "
               "with simple cel shading, centered composition, isolated on pure solid white background, "
               "no shadow, no ground, no text, no watermark, no border, clean vector-like look, "
               "full subject visible with generous margin")

# ── 美术槽位:(输出文件, 画布宽, 画布高, 主体描述) ──────────────────
# 朝向要求来自各游戏的绘制代码:守塔的老鼠不旋转(正面即可);
# 弹幕的敌机朝向玩家、主角机头朝上、母舰是横构图;高尔夫是毛线球。
SLOTS = [
    ("assets/art/td/mouse.png", 256, 256,
     "a small gray robot mouse toy with big round pink ears, glowing red eyes, "
     "a wind-up key on its back and tiny wheels, front view"),
    ("assets/art/td/boss.png", 256, 256,
     "a big chubby dark-gray robot mouse boss wearing a black pilot cap and goggles, "
     "hugging a round black bomb with a lit fuse, wide mischievous grin, front view"),
    ("assets/art/shmup/enemy.png", 256, 256,
     "an orange robot mouse with big round pink ears and red eyes riding a tiny gray "
     "propeller airplane, top-down view, facing the viewer"),
    ("assets/art/shmup/enemy-dive.png", 256, 256,
     "a sleek silver-blue robot mouse with swept-back metal wings and red eyes, "
     "diving toward the viewer, top-down view"),
    ("assets/art/shmup/enemy-gunner.png", 256, 256,
     "a purple robot mouse with round pink ears and red eyes operating a small twin-gun "
     "turret, facing the viewer, top-down view"),
    ("assets/art/shmup/boss.png", 512, 256,
     "a huge wide flying fortress shaped like a dark-gray robot mouse head with big round "
     "pink ears, glowing red eyes and bomb bays under its belly, front view, very wide shape"),
    ("assets/art/shmup/plane.png", 256, 256,
     "a white paper airplane with a cute orange cat head wearing a tiny red pilot scarf "
     "sitting on it, nose pointing straight up, top-down view"),
    ("assets/art/golf/ball.png", 128, 128,
     "a round ball of white knitting yarn wrapped with pink thread stripes"),
    # 2026-12-01 合集对齐小红书基准线新增:打地鼠的「洞」(俯视,压在草地贴图上)、
    # 打砖块的猫爪拍(横放,朝上);两张背景贴图在 XHS 清单里(那是全图,不是抠图)
    ("assets/art/whack/hole.png", 256, 256,
     "a round dark brown dirt hole seen from directly above with a ring of piled soil around the rim, "
     "cartoon style for a whack-a-mole game board, empty hole, centered, bold outline"),
    ("assets/art/breakout/paddle.png", 256, 128,
     "a very wide flat pink cat paw lying horizontally, seen from above, four round toe beans in a row along the top edge "
     "and one big bean below, like a soft mitten shape, no handle, no arm, extremely wide and short silhouette, "
     "cartoon sticker style, bold outline"),
    # 2026-12-02 「解压撸撸」系列(复刻 X 上那篇触感游戏合集):主体图都是抠图,轮廓要闭合;
    # 引擎 shared/squish.js 会按 alpha 轮廓采样出软体边界,所以主体要居中、四周留白
    ("assets/art/pet/cat.png", 512, 512,
     "a chubby fluffy white cat lying down relaxed on its side, eyes half closed in bliss, full body, "
     "seen from the side, no background objects, centered, bold dark outline"),
    ("assets/art/pet/horse.png", 512, 512,
     "a cute chubby brown horse with a flowing dark mane standing, full body, side view, friendly face, "
     "centered, bold dark outline"),
    ("assets/art/pet/rabbit.png", 512, 512,
     "a cute white lop-eared rabbit sitting with very long floppy ears hanging down, full body, three-quarter view, "
     "centered, bold dark outline"),
    ("assets/art/pet/nerimono.png", 512, 512,
     "a thick plain white Japanese fish cake slab (hanpen), rounded rectangle, slightly glossy surface, "
     "seen from the side, nothing else, centered, bold dark outline"),
    ("assets/art/pet/lizard.png", 512, 512,
     "a cute green leopard gecko with orange spots lying flat, full body, seen from directly above, "
     "centered, bold dark outline"),
    ("assets/art/pet/dog.png", 512, 512,
     "a happy golden retriever puppy jumping toward the viewer with both front paws up, wagging tail, "
     "full body, front view, centered, bold dark outline"),
    ("assets/art/pet/bread.png", 512, 512,
     "a round fluffy white Japanese milk bread loaf, soft squishy looking, side view, nothing else, "
     "centered, bold dark outline"),
    ("assets/art/pet/jelly.png", 512, 512,
     "a tall wobbly translucent yellow mango jelly, dome shape, glossy highlights, no plate, "
     "centered, bold dark outline"),
    ("assets/art/pet/pudding.png", 512, 512,
     "a cute caramel custard pudding with a dark caramel top, no plate, centered, bold dark outline"),
    ("assets/art/pet/chikuwa.png", 512, 256,
     "a Japanese chikuwa grilled fish cake tube, golden brown, cut open at one end showing the hollow center, "
     "lying horizontally, very wide shape, centered, bold dark outline"),
    ("assets/art/pet/sweets.png", 512, 512,
     "a round pink squishy mochi candy dusted with powder and tiny colorful sprinkles, soft and stretchy looking, "
     "centered, bold dark outline"),
    # 守塔的三座炮塔(画在底座圆盘上方,正面)
    ("assets/art/td/tower-orange.png", 256, 256,
     "a cute orange tabby cat peeking out of a small wooden cannon that shoots oranges, compact round turret, front view"),
    ("assets/art/td/tower-ice.png", 256, 256,
     "a cute white cat wearing a blue scarf sitting in a giant ice cream cone turret with a swirl top, compact round turret, front view"),
    ("assets/art/td/tower-elec.png", 256, 256,
     "a cute yellow cat with a lightning bolt shaped tuft wearing a tiny Tesla coil backpack with electric sparks, compact round turret, front view"),
    # 2048 方块图标里缺的五张(其余用 assets/icons、assets/items 里现成的道具图)
    ("assets/art/2048/kitten.png", 256, 256, "a tiny cute orange tabby kitten face with big round sparkling eyes, front view"),
    ("assets/art/2048/paw.png", 256, 256, "a big soft pink cat paw print with four round toe beans"),
    ("assets/art/2048/balloon.png", 256, 256, "a pink party balloon with a cute sleeping cat face printed on it, with a small curly string"),
    ("assets/art/2048/rainbow.png", 256, 256, "a glossy pastel rainbow arcing over a small fluffy white cloud"),
    ("assets/art/2048/castle.png", 256, 256, "a cute pink sand castle with cat-ear shaped towers and tiny flags"),
    # 飞飞猫的猫咪(随速度旋转,本身朝右)、猫吃小鱼的蛇头(不旋转,正面)
    ("assets/art/flappy/cat.png", 256, 256,
     "a chubby white cat with a pink collar and big round eyes, small pink wings spread wide, "
     "side view facing right, flying happily"),
    ("assets/art/snake/head.png", 256, 256,
     "a cute orange tabby cat face with big round eyes, a tiny smile and pink cheeks, front view"),
]

# ── 主页插画封面:游戏 id → (便签底色, 主体描述) ────────────────────
# 只给"没有真实截图"的游戏用;3D 游戏的封面是真实截图(assets/covers/*.jpg)。
COVERS = {
    "mario":    ("#f6b8b0", "a cute orange tabby cat wearing a red cap with a white round badge, "
                 "mid-jump with one paw raised, beside a red mushroom with white spots and a "
                 "yellow block with a question mark"),
    "flappy":   ("#bcd8f0", "a chubby white cat with tiny blue wings flapping, flying in the gap "
                 "between two green pipes, one pipe from above and one from below"),
    "snake":    ("#cfe6c0", "a cute orange tabby kitten whose long striped body stretches back "
                 "in an S-curve like a snake, chasing three small golden fish snacks"),
    "shmup":    ("#c9b6e4", "a white paper airplane with a cute orange cat pilot flying upward, "
                 "trailed by yellow bullet lines, with three small gray robot mouse planes above it"),
    "breakout": ("#f7e38a", "a pink cat paw paddle at the bottom bouncing a white yarn ball toward "
                 "a wall of colorful candy bricks"),
    "2048":     ("#bcd8f0", "a cute orange cat sitting proudly on top of a pyramid of big plain "
                 "pastel tiles in yellow, orange and pink"),
    "tetris":   ("#f6b8b0", "colorful glossy puzzle blocks in blue, orange, green and pink stacking "
                 "up like tetrominoes, with a white cat paw placing the top piece"),
    "golf":     ("#cfe6c0", "a white yarn ball on a putting green beside a golf hole with a tall "
                 "red flag"),
    "td":       ("#c9b6e4", "a gray stone castle tower with cat-ear shaped battlements and a red "
                 "paw-print flag on top, a small robot mouse marching toward it on the grass"),
    "dopa":     ("#f7e38a", "a cheerful orange calculator character with a smiling face on its "
                 "screen showing a big plus sign, surrounded by yellow sparks and stars"),
    "destroy":  ("#bcd8f0", "a cartoon browser window cracking apart into colorful pixel cubes "
                 "with a star burst"),
    "floorplan": ("#cfe6c0", "an isometric cutaway of a cozy little room with a coral sofa, a bed "
                 "with a pink blanket, a potted plant and a white cat on a yellow rug"),
    "list":     ("#f6b8b0", "a cute white game controller with colored buttons beside a clipboard "
                 "with a checklist"),
    "dex":      ("#c9b6e4", "an open picture book with a cute cat face on the right page and a pink "
                 "paw print on the left page, with a yellow bookmark ribbon"),
    # 2026-12-01 并入的三款独立小游戏
    "butter-pan": ("#f7e38a", "a golden slab of butter melting and spreading inside a shiny gray frying pan, "
                 "tilted view from above, glossy drips and a wooden spatula"),
    "pig-wash":  ("#bcd8f0", "a chubby pink pig covered in brown mud splashes being sprayed by a bright "
                 "orange water gun, soap bubbles and sparkles all around"),
    "slipper-battle": ("#cfe6c0", "a big fluffy pink slipper swinging down to smack a startled little "
                 "brown cockroach, comic impact burst and motion lines"),
    # 2026-12-02「解压撸撸」系列 12 张(复刻 X 上那篇触感游戏合集),主体图在 SLOTS 的 pet/* 里
    "pet-cat":      ("#ffd9e6", "a fluffy white cat lying on a pink cushion with blissful closed eyes, "
                     "a human hand gently stroking its back, tiny hearts floating up"),
    "pet-horse":    ("#d9c9b0", "a cute chubby brown horse with a flowing mane being stroked on the neck by a hand, "
                     "tiny hearts, soft meadow background"),
    "pet-rabbit":   ("#e6e0f5", "a white lop-eared rabbit with very long floppy ears being gently stroked on the head "
                     "by a hand, tiny hearts"),
    "pet-nerimono": ("#f3e7c8", "a thick white Japanese fish cake slab on a wooden cutting board with a hand stroking "
                     "its glossy surface, tiny hearts and steam"),
    "squish-bread": ("#fbe7c6", "a round fluffy white bread loaf being squished by two hands, soft squishy deformation, "
                     "motion lines"),
    "squish-jelly": ("#fff1b8", "a tall wobbly yellow mango jelly with a kawaii face being poked by a finger, "
                     "jiggle motion lines"),
    "squish-pudding": ("#f6d7a8", "a cute caramel pudding with a kawaii face on a plate under a tiny paper parasol, "
                     "tiny hearts"),
    "melon-soda":   ("#d8f3e6", "a tall glass of bright green melon soda with a scoop of vanilla ice cream on top, "
                     "tilted, soda about to spill, bubbles and fizz"),
    "lizard-shed":  ("#d6ecc8", "a cute green leopard gecko lying on a branch while a pair of tweezers gently peels "
                     "a strip of old white skin off its back"),
    "dog-welcome":  ("#fde2c0", "a happy golden retriever puppy jumping up at an open front door, tail wagging, "
                     "tiny hearts and motion lines"),
    "chikuwa-stuff": ("#ffe8c2", "golden brown chikuwa fish cake tubes on a small conveyor belt, hands stuffing "
                     "white fish paste into the hollow centers"),
    "squish-sweets": ("#f9d6e8", "a round pink squishy mochi candy being torn in half by two hands, stretchy strands, "
                     "colorful sprinkles flying"),
}

# 整图贴图 / 背景:要平铺、无透视、受光均匀
STYLE_TEX = ("seamless tileable texture, flat frontal orthographic view, even soft lighting, "
             "no perspective, no shadows, no vignette, no text, no watermark, no border, high detail")
STYLE_SPRITE = ("cute cartoon game sprite, thick clean dark outline, vivid saturated colors, simple cel shading, "
                "seen from directly above, single object perfectly centered, isolated on pure solid white "
                "background, no shadow, no ground, no text, no watermark, full object visible")

# ── 小红书小工具三款游戏的美术(2026-12-01) ──────────────────────────
# 平台规范禁止一切网络请求、上传还有文件类型白名单(实测拒 wav),所以游戏里用的
# 是 base64 内嵌的 JS 数据文件;这里只负责出源图到 assets/xhs/<游戏>/,
# 内嵌见各游戏目录下 art-data.js 的头注释。
# 条目: (游戏, 名称, 类型, 宽, 高, 生成尺寸, 提示词)
#   sprite = 白底抠图透明 PNG(精灵、图标)
#   tex    = 整图 JPEG(贴图 / 背景,不抠图;居中裁到目标比例)
XHS = [
    # 拖鞋大作战:精灵(俯视,小强朝右)+ 竖屏厨房背景
    ("slipper-battle", "roach", "sprite", 256, 256, None,
     "a cartoon cockroach seen from directly above, facing right, glossy reddish-brown oval body "
     "with a lighter wing line, six spiky legs spread out to the sides, two long antennae pointing "
     "forward, comically angry little face"),
    ("slipper-battle", "roach-flat", "sprite", 256, 256, None,
     "a cartoon cockroach squashed completely flat by a slipper, seen from directly above, facing right, "
     "flattened splat silhouette with splayed bent legs and drooping antennae, dizzy crossed eyes, "
     "a little green goo around it"),
    ("slipper-battle", "slipper", "sprite", 256, 256, None,
     "a cozy fluffy pink house slipper seen from directly above, toe pointing up, thick soft straps, "
     "a small cute bow on top"),
    ("slipper-battle", "wp-spray", "sprite", 128, 128, None,
     "an aerosol insect spray can, bright green can with a yellow cap and a tiny cockroach crossed out on "
     "the label, side view"),
    ("slipper-battle", "wp-zap", "sprite", 128, 128, None,
     "an electric bug zapper racket, yellow handle and silver mesh racket, small blue lightning bolts, side view"),
    ("slipper-battle", "wp-trap", "sprite", 128, 128, None,
     "a yellow sticky glue trap board with a small cartoon cockroach stuck on it, seen from above"),
    ("slipper-battle", "kitchen", "tex", 720, 1280, "720x1280",
     "cartoon game background illustration of a cozy kitchen floor at night seen from above at a slight "
     "angle, pale checkered floor tiles in the middle, dark teal cabinets and counters along the top and "
     "sides, a wooden table leg, a trash bin, a potted plant, warm lamp light, no people, no animals, "
     "no insects, no text, vertical portrait composition with a clear empty floor area in the center"),
    # 洗猪模拟器:谷仓墙面 / 泥地 / 栏木
    ("pig-wash", "barn-wall", "tex", 512, 512, None,
     "red painted wooden barn wall made of vertical weathered planks with peeling paint and nail heads"),
    ("pig-wash", "pen-floor", "tex", 512, 512, None,
     "packed dirt ground of a farm pig pen with scattered straw and small pebbles, seen from directly above"),
    ("pig-wash", "fence-wood", "tex", 256, 256, None,
     "rough natural wooden plank texture, light brown with visible grain knots"),
    # 黄油锅锅:木台面 / 瓷砖墙
    ("butter-pan", "counter", "tex", 512, 512, None,
     "light oak butcher block wood countertop made of horizontal planks, warm honey color, subtle wood grain"),
    ("butter-pan", "tiles", "tex", 512, 512, None,
     "glossy white ceramic subway tile wall, light gray grout lines, subtle soft reflections"),
    # 2026-12-01 起这个清单也承接合集内部的全图贴图(不抠图、按规格裁切),不只是小红书三款:
    # 飞飞猫的天空背景(竖屏)、打地鼠的草地。对应的抠图精灵在 SLOTS 里
    ("flappy", "sky", "tex", 720, 1280, "720x1280",
     "pastel cartoon sky background for a cute mobile game, soft gradient from light blue at the top "
     "to pink at the bottom, a few fluffy rounded clouds, far below tiny rolling hills and a cozy little "
     "cat town with round houses, no characters, no text, vertical portrait, flat sticker illustration style"),
    ("whack", "grass", "tex", 512, 512, None,
     "seamless top-down cartoon lawn texture, fresh green grass with tiny daisies and clover, "
     "soft hand-drawn sticker style, even lighting, no objects, no text, tileable"),
    # 解压撸撸系列的背景(竖幅 720×1280,主体压在中间,所以中间要空、别有东西)
    ("pet-cat", "room", "tex", 720, 1280, "720x1280",
     "cozy living room floor seen from above at a slight angle, warm wooden floor, a big soft pink round cushion "
     "in the lower center, a ball of yarn and a small plant in the corners, pastel colors, flat sticker illustration, no characters, no text"),
    ("pet-horse", "meadow", "tex", 720, 1280, "720x1280",
     "sunny meadow with soft green grass and tiny flowers, a wooden fence far in the background under a pale blue sky, "
     "flat sticker illustration style, no characters, no text, empty center"),
    ("pet-rabbit", "room", "tex", 720, 1280, "720x1280",
     "cozy room with a soft lavender rug on a wooden floor, a carrot plush toy and a small bookshelf in the corners, "
     "pastel colors, flat sticker illustration, no characters, no text, empty center"),
    ("dog-welcome", "genkan", "tex", 720, 1280, "720x1280",
     "japanese house entryway (genkan) seen from inside, wooden door closed in the upper center, tiled floor, "
     "a pair of shoes and an umbrella stand at the sides, warm light, flat sticker illustration, no characters, no text"),
]


def gen_raw(key, prompt, style):
    """调技能脚本出一张原图(1024×1024 白底)。已有缓存的直接复用。"""
    os.makedirs(RAW, exist_ok=True)
    raw = os.path.join(RAW, key.replace("/", "_") + ".png")
    if os.path.exists(raw) and os.path.getsize(raw) > 10000:
        return raw, False
    out = os.path.join(RAW, key.replace("/", "_") + "_dl.png")
    cmd = [sys.executable, IMGGEN, f"{prompt}, {style}", "-o", out, "--size", "1024x1024"]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0 or not os.path.exists(out):
        raise RuntimeError(f"出图失败 {key}: {(r.stderr or r.stdout).strip()[-300:]}")
    os.replace(out, raw)
    return raw, True


def cutout(raw_path):
    """去白底:与边界相连的近白连通域当背景;边缘按"离白程度"反抠,再去白边。"""
    a = np.asarray(Image.open(raw_path).convert("RGB")).astype(np.float32)
    cand = a.min(axis=2) > 238
    lab, _ = ndimage.label(cand)
    border = np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))
    bg = np.isin(lab, border[border != 0])
    alpha = np.where(bg, 0, 255).astype(np.float32)
    near = ndimage.binary_dilation(bg, iterations=2) & ~bg
    d = 255.0 - a.min(axis=2)
    alpha = np.where(near, np.clip(d / 80.0 * 255.0, 0, 255), alpha)
    alpha = ndimage.gaussian_filter(alpha, 0.6)
    af = (alpha / 255.0)[..., None]
    fg = np.clip((a - (1 - np.clip(af, 1e-3, 1)) * 255.0) / np.clip(af, 1e-3, 1), 0, 255)
    fg = np.where(af > 0.02, fg, 0)
    img = Image.fromarray(np.dstack([fg, alpha]).astype(np.uint8))
    return img.crop(img.getbbox())


def fit(subject, w, h, fill):
    """主体等比缩放到画布的 fill 比例并居中。"""
    k = min(w * fill / subject.width, h * fill / subject.height)
    if k < 1:
        subject = subject.resize((max(1, round(subject.width * k)), max(1, round(subject.height * k))), Image.LANCZOS)
    canvas = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    canvas.paste(subject, ((w - subject.width) // 2, (h - subject.height) // 2), subject)
    return canvas


def jobs(what):
    if what in ("slots", "all", "list"):
        for out, w, h, prompt in SLOTS:
            yield dict(kind="slot", key=out, out=os.path.join(ROOT, out), w=w, h=h, prompt=prompt, style=STYLE_ICON)
    if what in ("covers", "all", "list"):
        for gid, (bg, prompt) in COVERS.items():
            yield dict(kind="cover", key="cover/" + gid, out=os.path.join(ROOT, "assets/covers/key", gid + ".jpg"),
                       w=960, h=720, bg=bg, prompt=prompt, style=STYLE_COVER)
    if what in ("xhs", "list"):
        for game, name, kind, w, h, gsize, prompt in XHS:
            yield dict(kind="xhs-" + kind, key="xhs/" + game + "/" + name,
                       out=os.path.join(ROOT, "assets/xhs", game, name + (".png" if kind == "sprite" else ".jpg")),
                       w=w, h=h, gsize=gsize or "1024x1024", prompt=prompt,
                       style=STYLE_SPRITE if kind == "sprite" else STYLE_TEX)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("what", choices=["list", "slots", "covers", "xhs", "all"])
    ap.add_argument("--only", default="", help="逗号分隔:槽位用 相对路径,封面用 游戏 id,xhs 用 游戏/名称")
    ap.add_argument("--force", action="store_true", help="目标已存在也重做(原图仍复用缓存)")
    a = ap.parse_args()
    only = {s.strip() for s in a.only.split(",") if s.strip()}
    todo = []
    for j in jobs(a.what):
        stem = j["key"].rsplit(".", 1)[0]           # 去掉扩展名再比对,--only golf/ball 即可命中
        if only and not any(stem.endswith(o) for o in only):
            continue
        done = os.path.exists(j["out"])
        if a.what == "list":
            print(("✓ " if done else "  ") + j["key"] + f"  [{j['w']}×{j['h']}]")
        elif not done or a.force:
            todo.append(j)
    if a.what == "list" or not todo:
        print("没有要生成的条目" if a.what != "list" else "", flush=True)
        return
    print(f"待生成 {len(todo)} 张", flush=True)
    last = 0.0
    for j in todo:
        raw, fresh = gen_raw(j["key"], j["prompt"], j["style"])   # 原图缓存里已有的(含用命令行单独出的竖屏图)直接复用
        if fresh and last:
            time.sleep(GAP)                       # 两次真实出图之间留足间隔
        last = time.time()
        try:
            os.makedirs(os.path.dirname(j["out"]), exist_ok=True)
            if j["kind"] == "xhs-tex":
                # 整图:等比放大到盖住目标画布 → 居中裁剪 → 存 JPEG
                im = Image.open(raw).convert("RGB")
                k = max(j["w"] / im.width, j["h"] / im.height)
                im = im.resize((max(j["w"], round(im.width * k)), max(j["h"], round(im.height * k))), Image.LANCZOS)
                x0, y0 = (im.width - j["w"]) // 2, (im.height - j["h"]) // 2
                im.crop((x0, y0, x0 + j["w"], y0 + j["h"])).save(j["out"], "JPEG", quality=84, optimize=True)
            else:
                sub = cutout(raw)
                canvas = fit(sub, j["w"], j["h"], 0.93 if j["kind"].startswith("xhs-") or j["kind"] == "slot" else 0.90)
                if j["kind"] in ("slot", "xhs-sprite"):
                    canvas.save(j["out"], "PNG", optimize=True)
                else:
                    plate = Image.new("RGB", (j["w"], j["h"]), j["bg"])
                    plate.paste(canvas, (0, 0), canvas)
                    plate.save(j["out"], "JPEG", quality=86, optimize=True, progressive=True)
            print(f"[ok] {j['key']} → {os.path.relpath(j['out'], ROOT)} "
                  f"({os.path.getsize(j['out']) // 1024} KB, 原图{'新出' if fresh else '缓存'})", flush=True)
        except Exception as e:
            print(f"[FAIL] {j['key']}: {e}", flush=True)


if __name__ == "__main__":
    main()
