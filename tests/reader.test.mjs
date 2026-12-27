import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";

const directory = await mkdtemp(join(tmpdir(), "novel-reader-test-"));
process.env.PASEO_HOME = directory;
let browser;
let script;
let iosScript;
let server;
const handlers = new Map();
before(async () => {
  const outfile = join(directory, "server.cjs");
  await build({ entryPoints: ["index.server.ts"], platform: "node", bundle: true, outfile });
  const module = await import(pathToFileURL(outfile).href);
  server = module.default.default({ handle(contract, handler) {
    handlers.set(contract.name, async input => contract.output.parse(await handler(contract.input.parse(input))));
  } });
  const options = {
    entryPoints: ["tests/browser.jsx"], platform: "browser", bundle: true, write: false, jsx: "automatic",
    alias: { "react-native": "react-native-web" }, define: { "process.env.NODE_ENV": '"production"', __DEV__: "false" },
  };
  script = (await build(options)).outputFiles[0].text;
  // Keep the test renderer in Chromium, but give plugin code the native
  // globals: window exists without DOM events and browser storage is absent.
  iosScript = (await build({ ...options, plugins: [{
    name: "native-environment",
    setup(builder) {
      builder.onLoad({ filter: /[\\/]client[\\/][^\\/]+\.tsx?$/ }, async ({ path }) => {
        if (path.includes("node_modules")) return;
        const source = await readFile(path, "utf8");
        return { loader: "tsx", contents: `
          const window = {}, globalThis = window, indexedDB = undefined, localStorage = undefined;
          ${source.replaceAll('from "react-native"', 'from "mock-native"')}
        ` };
      });
      builder.onResolve({ filter: /^mock-native$/ }, () => ({ path: join(process.cwd(), "tests", "ios.jsx") }));
    },
  }] })).outputFiles[0].text;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
});
after(async () => {
  await browser?.close();
  server?.();
  await rm(directory, { recursive: true, force: true });
});

async function setup(t, title, width = 360, height = 660, length = 80, ios = false, sample = {}) {
  const path = join(directory, title + ".txt");
  const chapters = Array.from({ length }, (_, index) =>
    `第${index + 1}章 示例\n` + (index === 0 ? sample.text ?? Array.from({ length: 42 }, (_, line) =>
      `行${line + 1} 测试中文阅读。🌿`).join("\n") : "短章正文" + (index + 1)));
  await writeFile(path, chapters.join("\n") + "\n" + title);
  const { book } = await handlers.get("library.import")({ path });
  await handlers.get("library.preferences")(sample.preferences ?? {});
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = [];
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.on("pageerror", error => { errors.push(error.message); console.error(error); });
  const state = { offline: false, fail: null, turns: [], calls: [] };
  await page.exposeFunction("callServer", async (name, input) => {
    state.calls.push(name);
    await state.delay?.(name, input);
    if (state.offline || state.fail?.(name, input)) throw new Error("主机断开");
    if (name === "library.position") state.turns.push(input);
    return handlers.get(name)(input);
  });
  await page.route("http://reader.test/**", route => route.fulfill({
    contentType: "text/html", body: '<!doctype html><meta charset="utf-8"><style>body{margin:0}#app{display:flex;flex-direction:column;height:100vh}</style><div id="app"></div>',
  }));
  await page.goto("http://reader.test/");
  const button = name => page.getByRole("button", { name, exact: true });
  const click = name => button(name).click({ timeout: 4000 });
  const open = () => click("阅读 " + title);
  const start = async () => {
    if (ios) await page.evaluate(() => { window.testPlatform = "ios"; Array.prototype.findLast = undefined; });
    await page.addScriptTag({ content: ios ? iosScript : script });
    await expect(button("导入小说")).toBeVisible();
  };
  await start();
  await expect(button("阅读 " + title)).toBeVisible();
  return { page, state, book, button, click, open, start };
}

// Inspect actual visible text, independently of the positions sent over RPC.
async function visibleText(page) {
  return page.getByRole("button", { name: /点击正文下一页|全书完/ }).evaluate(root => {
    const body = [...root.querySelectorAll("*")].find(node =>
      getComputedStyle(node).position === "absolute" && node.firstChild?.nodeType === 3 &&
      node.checkVisibility({ opacityProperty: true }));
    if (!body) return "";
    const clip = body.parentElement.getBoundingClientRect();
    const node = body.firstChild;
    const range = document.createRange();
    let visible = "";
    for (let i = 0; i < node.length; i++) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const rect = range.getBoundingClientRect();
      const center = (rect.top + rect.bottom) / 2;
      if (center > clip.bottom) break;
      if (center >= clip.top && rect.width > 0) visible += node.data[i];
    }
    return visible;
  });
}

test("two devices with different widths and type sizes resume at the same first character", async t => {
  const text = Array.from({ length: 150 }, (_, i) => `山路${String(i).padStart(3, "0")}处有一棵🌿树。`).join("");
  const narrow = await setup(t, "跨端", 340, 610, 3, false, { text, preferences: { mode: "page" } });
  await narrow.open();
  await narrow.click("下一页");
  await expect.poll(() => narrow.state.turns.length).toBe(1);
  const expected = await visibleText(narrow.page);
  assert.ok(expected.length > 20);
  const wide = await setup(t, "跨端", 745, 815, 3, false, { text, preferences: { mode: "page", fontSize: 26 } });
  await wide.open();
  await expect(wide.button("下一页")).toBeEnabled();
  const resumed = await visibleText(wide.page);
  assert.equal(resumed.slice(0, 25), expected.slice(0, 25));
  assert.equal(wide.state.turns.length, 0);
  assert.equal(narrow.state.turns[0].position.charOffset, text.indexOf(expected));
  await wide.click("上一页");
  const prefix = await visibleText(wide.page);
  assert.ok(text.includes(prefix + resumed));
  await wide.click("下一页");
  assert.equal(await visibleText(wide.page), resumed);
  await wide.click("下一页");
  const following = await visibleText(wide.page);
  assert.ok(text.includes(resumed + following));
  await expect.poll(async () => {
    const { book } = await handlers.get("library.page")({ id: wide.book.id, page: 0 });
    return book.position.charOffset;
  }).toBe(text.indexOf(following));
  // The narrow client still has the older open session. Resolve its next
  // turn in favour of the host and check the actual start of the screen.
  await narrow.click("下一页");
  await narrow.page.getByRole("button", { name: /使用主机/ }).click();
  await expect.poll(async () => (await visibleText(narrow.page)).slice(0, 25)).toBe(following.slice(0, 25));
  await narrow.page.setViewportSize({ width: 520, height: 715 });
  await expect.poll(async () => (await visibleText(narrow.page)).slice(0, 25)).toBe(following.slice(0, 25));
  await narrow.click("排版");
  await narrow.click("缩小字号");
  await narrow.click("返回阅读");
  await expect.poll(async () => (await visibleText(narrow.page)).slice(0, 25)).toBe(following.slice(0, 25));
  assert.equal(narrow.state.turns.length, 2);
});

test("a cached screen survives offline remount, upload and reflow on a second device", async t => {
  const text = Array.from({ length: 100 }, (_, i) => `故事${i}，小船穿过夜色。`).join("");
  const laptop = await setup(t, "断网续读", 588, 745, 3, false, { text, preferences: { mode: "page" } });
  await laptop.button("阅读 断网续读").locator("..").getByRole("button", { name: "离线缓存 TXT" }).click();
  await expect(laptop.button("移除本机缓存")).toBeVisible();
  await laptop.open();
  laptop.state.offline = true;
  await laptop.click("下一页");
  const expected = (await visibleText(laptop.page)).slice(0, 25);
  assert.equal(expected.length, 25);
  await laptop.page.reload();
  await laptop.page.setViewportSize({ width: 427, height: 712 });
  await laptop.start();
  await laptop.open();
  await expect.poll(async () => (await visibleText(laptop.page)).slice(0, 25)).toBe(expected);
  laptop.state.offline = false;
  await laptop.page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(async () => {
    const { book } = await handlers.get("library.page")({ id: laptop.book.id, page: 0 });
    return book.position.charOffset;
  }).toBe(text.indexOf(expected));
  const phone = await setup(t, "断网续读", 375, 812, 3, true, { text, preferences: { mode: "page", fontSize: 20 } });
  await phone.open();
  await expect.poll(async () => (await visibleText(phone.page)).slice(0, 25)).toBe(expected);
  assert.equal(phone.state.turns.length, 0);
});

test("backwards across a block boundary saves the first character of its final screen", async t => {
  const text = Array.from({ length: 90 }, (_, i) => `沿岸${i}，船只交错。`).join("");
  const a = await setup(t, "末屏", 355, 625, 3, false, { text, preferences: { mode: "page" } });
  await a.open();
  await a.click("目录");
  await a.click("跳转章节 第2章 示例");
  await a.click("上一页");
  await expect.poll(() => a.state.turns.length).toBe(2);
  const last = await visibleText(a.page);
  assert.ok(last.length > 0 && text.endsWith(last));
  assert.equal(a.state.turns[1].position.charOffset, text.length - last.length);
  const b = await setup(t, "末屏", 690, 750, 3, false, { text, preferences: { mode: "page", fontSize: 18 } });
  await b.open();
  await expect.poll(() => visibleText(b.page)).toBe(last);
  await b.click("下一页");
  await b.click("上一页");
  await expect.poll(() => visibleText(b.page)).toBe(last);
});

test("a shelf already open on the other device picks up a newly synced position", async t => {
  const text = Array.from({ length: 130 }, (_, i) => `长街${i}，清风送来桂花香。`).join("");
  const sample = { text, preferences: { mode: "page" } };
  const a = await setup(t, "常驻书架", 360, 675, 3, false, sample);
  const b = await setup(t, "常驻书架", 615, 825, 3, false, sample);
  await b.button("阅读 常驻书架").locator("..").getByRole("button", { name: "离线缓存 TXT" }).click();
  await expect(b.button("移除本机缓存")).toBeVisible();
  await a.open();
  await a.click("下一页");
  const first = (await visibleText(a.page)).slice(0, 25);
  await expect.poll(async () => {
    const { book } = await handlers.get("library.page")({ id: a.book.id, page: 0 });
    return book.position.charOffset;
  }).toBe(text.indexOf(first));
  await b.open();
  await expect(b.button("下一页")).toBeEnabled();
  assert.equal((await visibleText(b.page)).slice(0, 25), first);
  assert.equal(b.state.turns.length, 0);
  b.state.offline = true;
  await b.page.reload();
  await b.start();
  await b.open();
  await expect.poll(async () => (await visibleText(b.page)).slice(0, 25)).toBe(first);
});

test("native line strings and web wraps agree across empty lines, emoji and older progress", async t => {
  const text = Array.from({ length: 49 }, (_, i) => `Day ${i}。🌿窗外下着雨，小船沿河向前走。`).join("\n\n");
  const native = await setup(t, "换行位置", 370, 719, 3, true, { text, preferences: { mode: "page" } });
  // A pre-upgrade record has only an approximate offset. Opening it must
  // not silently write back a new position.
  await handlers.get("library.position")({ id: native.book.id, position: { page: 0, offset: 0.33 } });
  await native.open();
  await expect(native.button("上一页")).toBeEnabled();
  assert.equal(native.state.turns.length, 0);
  await native.click("下一页");
  await expect.poll(() => native.state.turns.length).toBe(1);
  const first = (await visibleText(native.page)).slice(0, 25);
  const saved = native.state.turns[0].position;
  assert.equal(text.slice(saved.charOffset).replaceAll("\n", "").slice(0, 25), first);
  const web = await setup(t, "换行位置", 716, 850, 3, false, { text, preferences: { mode: "page" } });
  await web.open();
  await expect.poll(async () => (await visibleText(web.page)).slice(0, 25)).toBe(first);
  await web.click("下一页");
  await expect.poll(() => web.state.turns.length).toBe(1);
  const after = await visibleText(web.page);
  assert.equal(text.slice(web.state.turns[0].position.charOffset).replaceAll("\n", "").slice(0, 25), after.slice(0, 25));
});

test("a scroll position resumes at the first source line on a wider paged device", async t => {
  const text = Array.from({ length: 100 }, (_, i) => `晨雾${i}散去，行舟入港。`).join("");
  const a = await setup(t, "滚动换机", 335, 620, 3, false, { text });
  await a.open();
  await expect(a.button("继续下一页 →")).toBeAttached();
  await a.page.mouse.move(160, 275);
  await a.page.mouse.wheel(0, 542);
  await expect.poll(() => a.state.turns.length).toBe(1);
  const anchor = a.state.turns[0].position.charOffset;
  assert.ok(anchor > 0);
  const b = await setup(t, "滚动换机", 659, 804, 3, false, { text, preferences: { mode: "page", fontSize: 18 } });
  await b.open();
  await expect.poll(async () => (await visibleText(b.page)).slice(0, 25)).toBe(text.slice(anchor, anchor + 25));
  assert.equal(b.state.turns.length, 0);
});

test("arrow keys turn one screen at a time and stay scoped to the focused reading area", async t => {
  const { page, state, button, click, open } = await setup(t, "按键翻页");
  await open();
  await expect(button("继续下一页 →")).toBeAttached();
  await page.keyboard.press("ArrowRight");
  await click("排版");
  await click("翻页");
  await click("返回阅读");
  await expect(button("下一页")).toBeEnabled();
  const text = page.getByText("行1 测试中文", { exact: false });
  const top = () => text.evaluate(el => el.getBoundingClientRect().top);
  const first = await top();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Control+ArrowRight");
  assert.equal(state.turns.length, 0);
  await page.keyboard.down("ArrowRight");
  await expect.poll(top).toBeLessThan(first);
  const second = await top();
  await page.keyboard.down("ArrowRight");
  await page.keyboard.up("ArrowRight");
  await page.keyboard.press("ArrowUp");
  await expect.poll(top).toBe(first);
  await page.keyboard.press("ArrowDown");
  await expect.poll(top).toBe(second);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(top).toBe(first);
  await expect.poll(() => state.turns.length).toBe(4);
  await page.evaluate(() => {
    const input = document.createElement("textarea");
    input.style.cssText = "position:fixed;bottom:0;left:0;width:80px;height:24px";
    document.body.append(input);
    input.value = "chat";
    input.focus();
    input.setSelectionRange(0, 0);
  });
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.locator("textarea").evaluate(el => el.selectionStart), 1);
  assert.equal(await top(), first);
  await page.locator("textarea").evaluate(el => el.remove());
  await click("目录");
  const search = page.getByLabel("搜索章节");
  await search.fill("第20章");
  await page.keyboard.press("ArrowLeft");
  await expect(button("跳转章节 第20章 示例")).toBeVisible();
  assert.equal(state.turns.length, 4);
  await click("跳转章节 第20章 示例");
  await expect(button("下一页")).toBeEnabled();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByText("短章正文21", { exact: true })).toBeVisible();
  await expect.poll(() => state.turns.length).toBe(6);
  await click("排版");
  await click("滚动");
  await click("返回阅读");
  await expect(button("继续下一页 →")).toBeAttached();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText("短章正文21", { exact: true })).toBeVisible();
  assert.equal(state.turns.length, 6);
});

test("wheel turns follow pointer location, filter inertia and work across chapter boundaries", async t => {
  const { page, state, button, click, open } = await setup(t, "滚轮翻页");
  await open();
  await click("排版");
  await click("翻页");
  await click("返回阅读");
  await expect(button("下一页")).toBeEnabled();
  const body = button("点击正文下一页");
  await body.hover();
  await page.mouse.wheel(0, -120);
  await page.mouse.wheel(120, 1);
  const wheel = (deltaY, options = {}) => body.evaluate((el, args) => {
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...args });
    return el.dispatchEvent(event);
  }, { deltaY, ...options });
  assert.equal(await wheel(120, { ctrlKey: true }), true);
  assert.equal(await wheel(120, { shiftKey: true }), true);
  assert.equal(state.turns.length, 0);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => state.turns.length).toBe(1);
  assert.ok(state.turns[0].position.offset > 0);
  await page.mouse.wheel(0, -120);
  await expect.poll(() => state.turns.length).toBe(2);
  assert.deepEqual(state.turns[1].position, { page: 0, offset: 0 });
  await click("目录");
  await click("跳转章节 第25章 示例");
  await expect(button("下一页")).toBeEnabled();
  assert.equal(await wheel(3), false);
  assert.equal(await wheel(5), false);
  await expect(page.getByText("短章正文25", { exact: true })).toBeVisible();
  await wheel(16);
  await expect(page.getByText("短章正文26", { exact: true })).toBeVisible();
  for (const delta of [95, 80, 55, 32, 20, 8, 2]) await wheel(delta);
  await page.waitForTimeout(200);
  await wheel(1, { deltaMode: 1 });
  await expect(page.getByText("短章正文27", { exact: true })).toBeVisible();
  await expect.poll(() => state.turns.length).toBe(5);
  assert.deepEqual(state.turns.slice(2).map(turn => turn.position.page), [24, 25, 26]);
  await button("排版").hover();
  await page.mouse.wheel(0, -120);
  await click("目录");
  await button("跳转章节 第27章 示例").hover();
  await page.mouse.wheel(0, 240);
  await click("目录");
  await expect(page.getByText("短章正文27", { exact: true })).toBeVisible();
  assert.equal(state.turns.length, 5);
});

test("keyboard navigation survives a footer button becoming disabled at either end", async t => {
  const { page, state, button, click, open } = await setup(t, "首尾翻页");
  await open();
  await click("排版");
  await click("翻页");
  await click("返回阅读");
  await click("下一页");
  await click("上一页");
  await expect(button("上一页")).toBeDisabled();
  await page.keyboard.press("ArrowDown");
  await expect(button("上一页")).toBeEnabled();
  await click("目录");
  await click("跳转章节 第79章 示例");
  await click("下一页");
  await expect(button("下一页")).toBeDisabled();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByText("短章正文79", { exact: true })).toBeVisible();
  await expect.poll(() => state.turns.length).toBe(6);
  assert.deepEqual(state.turns.slice(-3).map(turn => turn.position.page), [78, 79, 78]);
});

test("a slow chapter turn keeps the last screen visible until its replacement is ready", async t => {
  const { page, state, button, click, open } = await setup(t, "平稳翻页", 390, 844, 80, true);
  const blocked = Promise.withResolvers();
  t.after(() => blocked.resolve());
  let requests = 0;
  state.delay = (name, input) => {
    if (name === "library.page" && input.page === 1) {
      requests++;
      return blocked.promise;
    }
  };
  await open();
  await click("排版");
  await click("翻页");
  await click("返回阅读");
  await expect(button("下一页")).toBeEnabled();
  const body = button("点击正文下一页");
  // Sample every animation frame and check the clipping window, not just
  // whether an invisible text node is present somewhere in the document.
  await body.evaluate(root => {
    const result = window.framesSeen = { frames: 0, blank: 0, loading: 0, status: 0, replaced: 0 };
    function sample() {
      result.frames++;
      if (!root.isConnected) result.replaced++;
      if (document.body.innerText.includes("正在打开正文")) result.loading++;
      if (document.body.innerText.includes("待同步")) result.status++;
      const visible = [...root.querySelectorAll("*")].some(el => {
        if (el.childElementCount || !/行1 测试中文|短章正文2/.test(el.textContent)) return false;
        const rect = el.getBoundingClientRect();
        const clip = el.parentElement.getBoundingClientRect();
        return el.checkVisibility({ opacityProperty: true }) &&
          Math.min(rect.bottom, clip.bottom) - Math.max(rect.top, clip.top) >= 40;
      });
      if (!visible) result.blank++;
      window.sample = requestAnimationFrame(sample);
    }
    sample();
  });
  const firstText = page.getByText("行1 测试中文", { exact: false });
  const view = () => firstText.evaluate(el => {
    const text = el.getBoundingClientRect();
    const clip = el.parentElement.getBoundingClientRect();
    return { top: text.top, end: text.bottom <= clip.bottom + 0.5 };
  });
  for (let n = 0; n < 10 && !(await view()).end; n++) await body.click();
  const finalScreen = await view();
  assert.ok(finalScreen.end);
  const saved = state.turns.length;
  const prefetched = requests;
  await click("下一页");
  await body.click();
  await body.click();
  await page.waitForTimeout(240);
  assert.equal(state.turns.length, saved);
  assert.deepEqual(await view(), finalScreen);
  blocked.resolve();
  await expect(page.getByText("短章正文2", { exact: true })).toBeVisible();
  await expect.poll(() => state.turns.length).toBe(saved + 1);
  await click("上一页");
  await expect.poll(view).toEqual(finalScreen);
  const frames = await page.evaluate(() => {
    cancelAnimationFrame(window.sample);
    return window.framesSeen;
  });
  t.diagnostic(JSON.stringify(frames));
  assert.ok(frames.frames > 5);
  assert.equal(frames.blank + frames.loading + frames.status + frames.replaced, 0);
  assert.equal(prefetched, 1);
  assert.equal(requests, 1);
});

test("a delayed turn cancelled by opening the directory cannot save or replace the active page", async t => {
  const { page, button, click, open, state } = await setup(t, "中断翻页");
  const blocked = Promise.withResolvers();
  t.after(() => blocked.resolve());
  state.delay = (name, input) => name === "library.page" && input.page === 2 ? blocked.promise : undefined;
  await open();
  await click("排版");
  await click("翻页");
  await click("返回阅读");
  await click("目录");
  await click("跳转章节 第2章 示例");
  await expect(button("下一页")).toBeEnabled();
  await expect.poll(() => state.turns.length).toBe(1);
  await click("下一页");
  await expect(page.getByText("正在加载…")).toBeVisible();
  await expect(page.getByText("短章正文2", { exact: true })).toBeVisible();
  await click("目录");
  await expect(button("跳转章节 第2章 示例")).toHaveAttribute("aria-selected", "true");
  blocked.resolve();
  await click("目录");
  await expect(page.getByText("短章正文2", { exact: true })).toBeVisible();
  assert.equal(state.turns.length, 1);
  await click("下一页");
  await expect(page.getByText("短章正文3", { exact: true })).toBeVisible();
  await expect.poll(() => state.turns.length).toBe(2);
  assert.deepEqual(state.turns.map(turn => turn.position.page), [1, 2]);
});

test("iOS-like runtime without DOM events, browser storage or findLast", async t => {
  const { page, state, button, click, open } = await setup(t, "手机", 390, 844, 80, true);
  await button("阅读 手机").locator("..").getByRole("button", { name: "缓存 TXT（仅本次会话）" }).click();
  await expect(button("移除本机缓存")).toBeVisible();
  await open();
  await click("排版");
  await click("翻页");
  await click("返回阅读");
  state.offline = true;
  await click("目录");
  await click("跳转章节 第33章 示例");
  await expect(page.getByText("短章正文33")).toBeVisible();
  await click("点击正文下一页");
  await expect(page.getByText("短章正文34")).toBeVisible();
  await expect(page.getByText("待同步 · 仅本次会话")).toBeVisible();
  state.offline = false;
  await page.evaluate(() => window.resumeReader());
  await expect.poll(() => state.turns.length).toBe(1);
  assert.equal(state.turns[0].position.page, 33);
  await page.dispatchEvent("body", "pagehide", { bubbles: true });
  await expect.poll(() => page.evaluate(() => typeof window.resumeReader)).toBe("undefined");
});

test("scroll default, theme changes, paged viewport, no passive saves, directory and boundaries", async t => {
  const { page, state, button, click, open } = await setup(t, "分页");
  await open();
  await expect(button("继续下一页 →")).toBeAttached();
  await click("排版");
  await click("翻页");
  for (const [name, color] of [["亮色","rgb(255, 254, 250)"],["暗色","rgb(23, 25, 30)"],["护眼","rgb(220, 235, 215)"]]) {
    await click(name);
    assert.equal(await button("排版").evaluate(el => {
      for (let node = el.parentElement; node; node = node.parentElement) {
        const color = getComputedStyle(node).backgroundColor;
        if (color !== "rgba(0, 0, 0, 0)") return color;
      }
    }), color);
  }
  await click("返回阅读");
  const body = button("点击正文下一页");
  await expect(button("下一页")).toBeEnabled();
  await expect(button("上一页")).toBeDisabled();
  assert.equal(state.turns.length, 0);
  assert.equal(await body.evaluate(el => [el, ...el.querySelectorAll("*")].some(node =>
    /scroll|auto/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight)), false);
  const text = page.getByText("行1 测试中文", { exact: false });
  const top = () => text.evaluate(el => el.getBoundingClientRect().top);
  const first = await top();
  await body.click({ position: { x: 4, y: 4 } });
  await expect.poll(() => state.turns.length).toBe(1);
  const second = await top();
  assert.ok(second < first);
  assert.equal((first - second) % 42, 0);
  assert.ok(state.turns[0].position.offset > 0);
  await click("上一页");
  await expect.poll(top).toBe(first);
  await click("下一页");
  await expect.poll(top).toBe(second);
  await expect.poll(() => state.turns.length).toBe(3);
  await click("书架");
  await open();
  await expect.poll(top).toBe(second);
  await page.setViewportSize({ width: 900, height: 820 });
  await click("排版");
  await click("放大字号");
  await click("返回阅读");
  await expect(body).toBeVisible();
  assert.equal(state.turns.length, 3);
  await click("目录");
  await click("跳转章节 第57章 示例");
  await expect(page.getByText("短章正文57")).toBeVisible();
  await click("目录");
  const selected = button("跳转章节 第57章 示例");
  await expect(selected).toBeInViewport();
  await expect(selected).toHaveAttribute("aria-selected", "true");
  const search = page.getByLabel("搜索章节");
  await search.fill("第2章");
  await expect(button("跳转章节 第2章 示例")).toBeInViewport();
  await search.fill("");
  await expect(selected).toBeInViewport();
  await click("跳转章节 第80章 示例");
  await expect(button("下一页")).toBeDisabled();
  await expect.poll(() => state.turns.length).toBe(5);
  await click("全书完");
  await click("书架");
  assert.equal(state.turns.length, 5);
});

test("atomic TXT cache, offline restart, host isolation and reconnect after panel closes", async t => {
  const { page, state, book, button, click, open, start } = await setup(t, "离线");
  const cache = button("阅读 离线").locator("..").getByRole("button", { name: "离线缓存 TXT" });
  state.fail = (name, input) => name === "library.txt" && input.start === 32;
  await cache.click();
  await expect(page.getByText(/缓存操作失败/)).toBeVisible();
  await expect(button("移除本机缓存")).toHaveCount(0);
  state.fail = null;
  await cache.click();
  await expect(button("移除本机缓存")).toBeVisible();
  await open();
  await click("排版");
  await click("翻页");
  await click("返回阅读");
  state.offline = true;
  await page.context().setOffline(true);
  await click("目录");
  await click("跳转章节 第75章 示例");
  await expect(page.getByText("进度待同步")).toBeVisible();
  await click("下一页");
  await expect(page.getByText("短章正文76")).toBeVisible();
  await page.context().setOffline(false);
  await page.reload();
  await start();
  await open();
  await expect(page.getByText("短章正文76")).toBeVisible();
  await click("上一页");
  await expect(page.getByText("短章正文75")).toBeVisible();
  await page.evaluate(() => window.mount("other"));
  await expect(button("重新加载书架")).toBeVisible();
  await expect(button("阅读 离线")).toHaveCount(0);
  await page.evaluate(() => window.unmount());
  state.offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => state.turns.length).toBe(1);
  await expect.poll(async () => (await handlers.get("library.page")({ id: book.id, page: 0 })).book.position.page).toBe(74);
  await page.evaluate(() => window.mount());
  await click("移除本机缓存");
  await expect(button("移除本机缓存")).toHaveCount(0);
  assert.equal(state.calls.filter(name => name === "library.page").length, 0);
});

test("scroll saves genuine movement, failed turns do not advance, older offline writes conflict", async t => {
  const { page, state, book, button, click, open } = await setup(t, "滚动");
  await open();
  await expect(button("继续下一页 →")).toBeAttached();
  await page.mouse.move(150, 280);
  await page.mouse.wheel(0, 410);
  await expect.poll(() => state.turns.length).toBe(1);
  assert.ok(state.turns[0].position.offset > 0);
  await click("排版");
  await click("翻页");
  await click("返回阅读");
  await click("目录");
  state.fail = name => name === "library.page";
  await click("跳转章节 第45章 示例");
  await click("返回原页");
  await expect(button("点击正文下一页")).toBeVisible();
  assert.equal(state.turns.length, 1);
  state.fail = null;
  await handlers.get("library.position")({ id: book.id, position: { page: 50, offset: 0 } });
  await click("下一页");
  await expect(page.getByText(/另一台设备/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^保留本机 \d+\.\d{2}%$/ })).toBeVisible();
  await click("使用主机 62.50%");
  await expect(page.getByText("短章正文51")).toBeVisible();
  assert.equal(state.turns.length, 2);
});

test("progress conflict distinguishes two positions that both round to 76%", async t => {
  const { page, book, button, click, open } = await setup(t, "进度精度");
  await open();
  await click("目录");
  await handlers.get("library.position")({ id: book.id, position: { page: 61, offset: 0.088 } });
  await click("跳转章节 第62章 示例");
  await expect(button("保留本机 76.25%")).toBeVisible();
  await expect(button("使用主机 76.36%")).toBeVisible();
  await click("保留本机 76.25%");
  await expect(page.getByText("短章正文62", { exact: true })).toBeVisible();
  await click("书架");
  await expect(button("阅读 进度精度")).toContainText("读至 76%");
});

test("long directory restores after filtering; pages cover every line and reverse across chapters", async t => {
  const { page, button, click, open, state } = await setup(t, "长篇", 325, 560, 1521);
  await open();
  await click("排版");
  await click("翻页");
  await click("返回阅读");
  await click("目录");
  const search = page.getByLabel("搜索章节");
  await search.fill("第1489章");
  await click("跳转章节 第1489章 示例");
  await expect(page.getByText("短章正文1489")).toBeVisible();
  await click("目录");
  const current = button("跳转章节 第1489章 示例");
  await expect(current).toBeInViewport();
  assert.ok(await page.getByRole("button", { name: /跳转章节/ }).count() < 50);
  await search.fill("第9章");
  await search.fill("");
  await expect(current).toBeInViewport();
  await search.fill("第1章");
  await click("跳转章节 第1章 示例");
  const line = page.getByText("行1 测试中文", { exact: false });
  const bounds = () => line.evaluate(el => {
    const outer = el.parentElement.getBoundingClientRect();
    const text = el.getBoundingClientRect();
    const step = parseFloat(getComputedStyle(el).lineHeight);
    return [(outer.top - text.top) / step, outer.height / step, text.height / step];
  });
  await expect(button("下一页")).toBeEnabled();
  const [start, size, total] = await bounds();
  assert.equal(start, 0);
  assert.equal(total, 42);
  for (let n = size; n < total; n += size) {
    await click("点击正文下一页");
    await expect.poll(bounds).toEqual([n, size, total]);
  }
  await click("点击正文下一页");
  await expect(page.getByText("短章正文2", { exact: true })).toBeVisible();
  await click("上一页");
  await expect.poll(bounds).toEqual([Math.floor((total - 1) / size) * size, size, total]);
  const turns = state.turns.length;
  await click("排版");
  await click("滚动");
  await click("返回阅读");
  await expect(button("继续下一页 →")).toBeInViewport();
  await click("书架");
  assert.equal(state.turns.length, turns);
});

test("daemon-only reconnect retries without online event and preserves the latest rapid turn", async t => {
  const { page, button, click, open, state, book } = await setup(t, "重试");
  await button("阅读 重试").locator("..").getByRole("button", { name: "离线缓存 TXT" }).click();
  await expect(button("移除本机缓存")).toBeVisible();
  await open();
  state.offline = true;
  await click("下一页");
  await click("下一页");
  await click("下一页");
  await expect(page.getByText("短章正文4", { exact: true })).toBeVisible();
  await expect(page.getByText("进度待同步")).toBeVisible();
  state.offline = false;
  await expect.poll(() => state.turns.length, { timeout: 15000 }).toBe(1);
  await expect(page.getByText("进度待同步")).toHaveCount(0);
  const saved = await handlers.get("library.page")({ id: book.id, page: 0 });
  assert.equal(saved.book.position.page, 3);
});
