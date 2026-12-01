// 静态体检:合集各游戏对「三条小红书基准线」的达成情况
//   集成 = Wallet / Dex / Daily / 最佳成绩键;循环 = 固定步长(Feel.play 或自写累加器);
//   美术 = ArtSlots 槽位图 / 真实照片 / emoji 兜底;规范 = fonts.css / reduced-motion / 禁缩放
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";

const ROOT = "/Users/radar/Downloads/gitlab127001/Nikki";
const pages = [
  "games/2048.html", "games/breakout.html", "games/flappy.html", "games/golf.html", "games/golf3d.html",
  "games/kart.html", "games/mario.html", "games/memory.html", "games/shmup.html", "games/snake.html",
  "games/td.html", "games/tetris.html", "games/whack.html", "games/match3/index.html", "games/dopa/index.html",
  "games/pelican-isle/index.html", "isle.html", "art.html", "dex.html",
];
const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;

function filesOf(page) {
  const dir = join(ROOT, dirname(page));
  const out = [join(ROOT, page)];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isFile() && /\.js$/.test(f)) out.push(p);
  }
  return out;
}
const has = (text, re) => (re.test(text) ? "✓" : "·");
const count = (text, re) => (text.match(re) || []).length;

const rows = [];
for (const page of pages) {
  const fs = filesOf(page);
  let text = "";
  let lines = 0;
  for (const f of fs) { const t = readFileSync(f, "utf8"); text += "\n" + t; lines += t.split("\n").length; }
  const html = readFileSync(join(ROOT, page), "utf8");
  const name = page.replace("games/", "").replace("/index.html", "").replace(".html", "");
  const art = [...new Set((text.match(/assets\/art\/[a-z0-9]+\/[a-z0-9_-]+\.(?:png|webp|jpg)|assets\/cats\/[^"'\s)]+|assets\/icons\/[^"'\s)]+|assets\/items\/[^"'\s)]+|assets\/covers\/key\/[^"'\s)]+/g) || []).map(s => s.split("/").slice(0, 3).join("/") + "/…"))];
  rows.push({
    name, lines,
    Wallet: has(text, /Nikki\.Wallet/), Dex: has(text, /Nikki\.Dex/), Daily: has(text, /Nikki\.Daily|DAILY_POOL/), Best: has(text, /_best/),
    Feel: has(text, /Feel\.play/), Acc: has(text, /acc\s*\+=|STEP\s*=|fixedStep|accumulator/i),
    ArtSlots: count(text, /ArtSlots\.draw\(/), Art: art.length, Emoji: count(text, emoji),
    fonts: has(html, /fonts\.css/), rdm: has(html, /prefers-reduced-motion/), zoom: has(html, /user-scalable=no|maximum-scale/),
    google: has(html, /fonts\.googleapis/), art,
  });
}
const cols = ["name", "lines", "Wallet", "Dex", "Daily", "Best", "Feel", "Acc", "ArtSlots", "Art", "Emoji", "fonts", "rdm", "zoom", "google"];
console.log(cols.join("\t"));
for (const r of rows) console.log(cols.map(c => r[c]).join("\t"));
console.log("\n-- art dirs per game --");
for (const r of rows) if (r.art.length) console.log(r.name + ": " + r.art.join(" "));
