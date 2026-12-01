// 可视标签页截图流水线(真页面、真 rAF、手机尺寸):每款截「标题 / 开局 / 玩两秒」
// 用法(Node REPL,先 setupBrowserRuntime):const { harness } = await import("/tmp/xhs-test/harness.mjs?v=<ts>")
import { writeFile, mkdir } from "node:fs/promises";

const BASE = "http://127.0.0.1:8931/";
const OUT = process.env.SHOT_OUT || "/tmp/nikki-shots/";
const START_RE = /开始|继续|开涂|起飞|▶|开战|进入|PLAY|START/i;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export async function harness(agent, page, tag, opts = {}) {
  await mkdir(OUT, { recursive: true });
  const browser = await agent.browsers.getForUrl(BASE + "games/flappy.html");
  const tab = await browser.tabs.new();
  const out = { tag, bad: [], errs: [], shots: [] };
  const shot = async (path) => {
    for (let i = 0; i < 3; i++) { try { const s = await tab.screenshot(); await writeFile(path, s); return true; } catch (e) { await wait(700); } }
    return false;
  };
  try {
    await tab.setViewportSize({ width: opts.w || 390, height: opts.h || 844 });
    await tab.goto(BASE + page + "?bl=" + Date.now());
    await tab.playwright.waitForLoadState({ state: "domcontentloaded" });
    await wait(opts.load || 2500);
    await tab.markDeliverable();
    await wait(900);
    out.shots.push(await shot(`${OUT}${tag}-1title.png`));
    await tab.playwright.evaluate(() => { window.__errs = []; window.addEventListener("error", (e) => window.__errs.push(String(e.message))); window.addEventListener("unhandledrejection", (e) => window.__errs.push("rej:" + String((e.reason && e.reason.message) || e.reason))); });
    out.started = await tab.playwright.evaluate((re) => {
      const rx = new RegExp(re);
      const cands = [...document.querySelectorAll("button, .btn, a.btn, #overlay, #overlay *, .overlay, [class*='start'], [id*='start'], [id*='Start']")].filter((el) => el.offsetParent !== null && rx.test((el.textContent || el.value || "").trim()));
      const b = cands.find((el) => /BUTTON|A/.test(el.tagName)) || cands[0];
      if (b) { b.click(); return "btn:" + (b.textContent || "").trim().slice(0, 12); }
      const cv = document.querySelector("canvas");
      if (cv) { cv.dispatchEvent(new PointerEvent("pointerdown", { clientX: innerWidth / 2, clientY: innerHeight / 2, bubbles: true })); cv.dispatchEvent(new PointerEvent("pointerup", { clientX: innerWidth / 2, clientY: innerHeight / 2, bubbles: true })); cv.click(); }
      for (const k of [" ", "Enter"]) { document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })); window.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })); }
      return "canvas+keys";
    }, START_RE.source);
    await wait(opts.afterStart || 1500);
    out.shots.push(await shot(`${OUT}${tag}-2play.png`));
    if (!opts.noInput) {
      await tab.playwright.evaluate(async () => {
        const cv = document.querySelector("canvas"); const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", " ", "Enter"];
        for (let i = 0; i < 14; i++) {
          const k = keys[(Math.random() * keys.length) | 0];
          for (const t of ["keydown", "keyup"]) { const ev = new KeyboardEvent(t, { key: k, code: k, bubbles: true }); document.dispatchEvent(ev); window.dispatchEvent(ev); }
          if (cv && i % 3 === 0) { const x = innerWidth * (0.3 + Math.random() * 0.4), y = innerHeight * (0.3 + Math.random() * 0.4); cv.dispatchEvent(new PointerEvent("pointerdown", { clientX: x, clientY: y, bubbles: true })); cv.dispatchEvent(new PointerEvent("pointermove", { clientX: x + 40, clientY: y + 30, bubbles: true })); cv.dispatchEvent(new PointerEvent("pointerup", { clientX: x + 40, clientY: y + 30, bubbles: true })); }
          await new Promise((r) => setTimeout(r, 130));
        }
      });
      await wait(400);
    }
    out.shots.push(await shot(`${OUT}${tag}-3play2.png`));
    Object.assign(out, await tab.playwright.evaluate(() => ({ errs: window.__errs, bad: performance.getEntriesByType("resource").filter((x) => x.responseStatus && x.responseStatus >= 400).map((x) => x.name.split("/").pop() + ":" + x.responseStatus), nikki: typeof Nikki !== "undefined" })));
  } catch (e) { out.fail = e.message; }
  try { await tab.close(); } catch (e) {}
  return out;
}
