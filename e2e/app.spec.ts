import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

/** 打开应用并等待数据加载完成、首屏渲染结束 */
async function waitApp(page: Page) {
  await expect(page.locator("#slotTabs .slot-chip").first()).toBeVisible();
  await expect(page.locator("#result")).not.toContainText("加载数据中");
}

/** 当前所有账号槽在 localStorage 里的 costLimit (按槽名) */
async function storedCosts(page: Page): Promise<Record<string, number>> {
  return page.evaluate(() => {
    const idx = JSON.parse(localStorage.getItem("fgo-bond-slot-index-v2") ?? "null");
    if (!idx) return {};
    const out: Record<string, number> = {};
    for (const s of idx.slots as { id: string; name: string }[]) {
      const raw = localStorage.getItem("fgo-bond-slot-data-v2:" + s.id);
      if (!raw) continue;
      out[s.name] = JSON.parse(raw).settings.costLimit;
    }
    return out;
  });
}

async function activeSlotSettings(page: Page) {
  return page.evaluate(() => {
    const idx = JSON.parse(localStorage.getItem("fgo-bond-slot-index-v2")!);
    const raw = localStorage.getItem("fgo-bond-slot-data-v2:" + idx.activeId);
    return raw ? JSON.parse(raw).settings : null;
  });
}

async function activeSlotConfig(page: Page) {
  return page.evaluate(() => {
    const idx = JSON.parse(localStorage.getItem("fgo-bond-slot-index-v2")!);
    const raw = localStorage.getItem("fgo-bond-slot-data-v2:" + idx.activeId);
    return raw ? JSON.parse(raw) : null;
  });
}

/** 与 src/config.ts 的 z1 格式一致: deflate + base64url */
async function compressedCfg(json: string): Promise<string> {
  const stream = new Blob([new TextEncoder().encode(json)])
    .stream()
    .pipeThrough(new CompressionStream("deflate"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return "z1." + btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

test("多账号配置槽: 新建 / 切换 / 复制 / 重命名 / 删除 / 刷新保持", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);

  await expect(page.locator("#slotTabs .slot-chip")).toHaveText(["账号 1"]);
  await expect(page.locator("#autoCalc")).toBeChecked();

  await page.fill("#costLimit", "100");
  await expect.poll(() => storedCosts(page)).toEqual({ "账号 1": 100 });

  await page.click("#slotNew");
  await expect(page.locator("#slotTabs .slot-chip")).toHaveText(["账号 1", "账号 2"]);
  await expect(page.locator("#slotTabs .slot-chip.active")).toHaveText("账号 2");
  await expect(page.locator("#costLimit")).toHaveValue("116");
  await page.fill("#costLimit", "120");

  await page.locator("#slotTabs .slot-chip").filter({ hasText: /^账号 1$/ }).click();
  await expect(page.locator("#slotTabs .slot-chip.active")).toHaveText("账号 1");
  await expect(page.locator("#costLimit")).toHaveValue("100");

  await page.click("#slotDup");
  await expect(page.locator("#slotTabs .slot-chip")).toHaveText(["账号 1", "账号 2", "账号 1 副本"]);

  page.once("dialog", (d) => d.accept("日服大号"));
  await page.click("#slotRename");
  await expect(page.locator("#slotTabs .slot-chip.active")).toHaveText("日服大号");

  page.once("dialog", (d) => d.accept());
  await page.click("#slotDelete");
  await expect(page.locator("#slotTabs .slot-chip")).toHaveText(["账号 1", "账号 2"]);
  await expect(page.locator("#slotTabs .slot-chip.active")).toHaveText("账号 2");
  await expect(page.locator("#costLimit")).toHaveValue("120");

  await page.reload();
  await waitApp(page);
  await expect(page.locator("#slotTabs .slot-chip.active")).toHaveText("账号 2");
  await expect(page.locator("#costLimit")).toHaveValue("120");
});

test("旧版单账号配置自动迁移为 v2 分槽存储", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);

  await page.evaluate(() => {
    const idx = JSON.parse(localStorage.getItem("fgo-bond-slot-index-v2")!);
    const data = JSON.parse(localStorage.getItem("fgo-bond-slot-data-v2:" + idx.activeId)!);
    data.settings.costLimit = 111;
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith("fgo-bond-slot-")) localStorage.removeItem(k);
    }
    sessionStorage.clear();
    localStorage.setItem("fgo-bond-config-v2", JSON.stringify(data));
  });

  await page.reload();
  await waitApp(page);
  await expect(page.locator("#slotTabs .slot-chip")).toHaveText(["账号 1"]);
  await expect(page.locator("#costLimit")).toHaveValue("111");
  await expect
    .poll(() =>
      page.evaluate(() => ({
        legacy: localStorage.getItem("fgo-bond-config-v2"),
        hasIndex: !!localStorage.getItem("fgo-bond-slot-index-v2"),
      })),
    )
    .toEqual({ legacy: null, hasIndex: true });
});

test("重置配置需要确认, 且只影响当前账号", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);
  await page.fill("#costLimit", "100");
  await page.click("#slotNew");
  await page.fill("#costLimit", "120");

  page.once("dialog", (d) => d.dismiss());
  await page.click("#resetConfig");
  await expect(page.locator("#costLimit")).toHaveValue("120");

  page.once("dialog", (d) => d.accept());
  await page.click("#resetConfig");
  await expect(page.locator("#costLimit")).toHaveValue("116");
  await expect.poll(() => storedCosts(page)).toEqual({ "账号 1": 100, "账号 2": 116 });
});

test("佩戴礼装卡片布局、排序偏好与 Web Worker 计算", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);

  // 关闭自动计算, 批量勾选后再手动计算
  await page.uncheck("#autoCalc");
  await page.click("#ceSelectAll");
  await page.click("#svSelectAll");
  await page.click("#presetCrown");
  await page.click("#calcBtn");
  await expect(page.locator("#result .eq-item").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("#calcHint")).toHaveText("");

  const list = page.locator("#result .eq-list").first();
  const cards = list.locator(".eq-item");
  expect(await cards.count()).toBeGreaterThanOrEqual(2);
  await expect(list).toHaveCSS("display", "grid");

  const img = cards.first().locator("img.eq-img");
  await expect(img).toHaveAttribute("src", /\.webp$/);
  await expect
    .poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);

  const usedWorker = await page.evaluate(() =>
    performance.getEntriesByType("resource").some((r) => r.name.includes("optimizer.worker")),
  );
  expect(usedWorker).toBe(true);

  const costs = () =>
    cards.evaluateAll((els) => els.map((el) => Number((el as HTMLElement).dataset.ceCost)));
  await page.locator("#result select.eq-sort").first().selectOption("cost");
  await expect
    .poll(async () => {
      const a = await costs();
      return a.every((v, i) => i === 0 || a[i - 1] >= v);
    })
    .toBe(true);
  await expect.poll(async () => (await activeSlotSettings(page))?.ceSort).toBe("cost");

  await page.reload();
  await waitApp(page);
  await expect(page.locator("#result .eq-item").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("#result select.eq-sort").first()).toHaveValue("cost");
  const costsAfter = await page
    .locator("#result .eq-list")
    .first()
    .locator(".eq-item")
    .evaluateAll((els) => els.map((el) => Number((el as HTMLElement).dataset.ceCost)));
  expect(costsAfter.every((v, i, a) => i === 0 || a[i - 1] >= v)).toBe(true);

  await page.locator("#result select.eq-sort").first().selectOption("name");
  const sortedByName = await page.evaluate(() => {
    const list = document.querySelector("#result .eq-list")!;
    const names = [...list.querySelectorAll(".eq-name")].map((el) => el.textContent ?? "");
    return names.join("\u0000") === [...names].sort((a, b) => a.localeCompare(b, "zh-Hans-CN")).join("\u0000");
  });
  expect(sortedByName).toBe(true);
});

test("分享链接导入默认新建账号槽, 不覆盖当前账号", async ({ page, context }) => {
  await page.goto("/");
  await waitApp(page);
  await page.fill("#costLimit", "100");
  await expect.poll(() => storedCosts(page)).toEqual({ "账号 1": 100 });

  const cfgJson = await page.evaluate(() => {
    const idx = JSON.parse(localStorage.getItem("fgo-bond-slot-index-v2")!);
    return localStorage.getItem("fgo-bond-slot-data-v2:" + idx.activeId)!;
  });
  const link = new URL(page.url());
  link.searchParams.set("cfg", await compressedCfg(cfgJson));

  const page2 = await context.newPage();
  await page2.goto(link.toString());
  await expect(page2.locator("#choiceModal")).toBeVisible();
  await page2.click("#choiceA");
  await expect(page2.locator("#choiceModal")).toBeHidden();
  await expect(page2.locator("#slotTabs .slot-chip")).toHaveText(["账号 1", "分享配置"]);
  await expect(page2.locator("#slotTabs .slot-chip.active")).toHaveText("分享配置");
  await expect(page2.locator("#costLimit")).toHaveValue("100");
  expect(page2.url()).not.toContain("cfg=");

  const costs = await storedCosts(page2);
  expect(costs["账号 1"]).toBe(100);
  expect(costs["分享配置"]).toBe(100);
  await expect(page.locator("#slotTabs .slot-chip.active")).toHaveText("账号 1");
  await expect(page.locator("#costLimit")).toHaveValue("100");
});

test("多标签页: 不同账号互不覆盖, 同账号修改自动同步", async ({ page, context }) => {
  await page.goto("/");
  await waitApp(page);
  await page.fill("#costLimit", "100");
  await page.click("#slotNew");
  await page.fill("#costLimit", "120");
  await expect.poll(() => storedCosts(page)).toEqual({ "账号 1": 100, "账号 2": 120 });

  const page2 = await context.newPage();
  await page2.goto("/");
  await waitApp(page2);
  await expect(page2.locator("#slotTabs .slot-chip.active")).toHaveText("账号 2");

  // 第二个标签页切到账号 1 并修改
  await page2.locator("#slotTabs .slot-chip").filter({ hasText: /^账号 1$/ }).click();
  await expect(page2.locator("#costLimit")).toHaveValue("100");
  await page2.fill("#costLimit", "105");
  await expect.poll(() => storedCosts(page2)).toEqual({ "账号 1": 105, "账号 2": 120 });

  // 第一个标签页仍停留在账号 2, 修改不应影响账号 1
  await expect(page.locator("#slotTabs .slot-chip.active")).toHaveText("账号 2");
  await page.fill("#costLimit", "125");
  await expect.poll(() => storedCosts(page)).toEqual({ "账号 1": 105, "账号 2": 125 });
  await expect(page2.locator("#costLimit")).toHaveValue("105");

  // 两个标签页都在账号 2 时, 修改应自动同步
  await page2.locator("#slotTabs .slot-chip").filter({ hasText: /^账号 2$/ }).click();
  await expect(page2.locator("#costLimit")).toHaveValue("125");
  await page.fill("#costLimit", "126");
  await expect(page2.locator("#costLimit")).toHaveValue("126");
  await expect.poll(() => storedCosts(page)).toEqual({ "账号 1": 105, "账号 2": 126 });
});

test("数字输入边界: maxCes 可设为 0, 清空不会写成旧默认值 113", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);

  await page.fill("#maxCes", "0");
  await expect(page.locator("#maxCes")).toHaveValue("0");
  await expect.poll(async () => (await activeSlotSettings(page))?.maxCes).toBe(0);

  await page.fill("#costLimit", "");
  await expect.poll(async () => (await activeSlotSettings(page))?.costLimit).toBe(116);
  await page.locator("#costLimit").blur();
  await expect(page.locator("#costLimit")).toHaveValue("116");
});

test("礼装只包含 5★, 全选 / 清空作用于当前列表", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);

  const visible = await page.locator("#ceList .ce-row").count();
  expect(visible).toBeGreaterThan(0);
  await expect(page.locator("#ceList .ce-name", { hasText: "★4" })).toHaveCount(0);
  await page.click("#ceSelectAll");
  await expect.poll(async () => (await activeSlotConfig(page))?.ownedCes.length).toBe(visible);
  await page.click("#ceSelectNone");
  await expect.poll(async () => (await activeSlotConfig(page))?.ownedCes.length).toBe(0);
});

test("损坏的配置槽索引会备份并提示", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);
  await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith("fgo-bond-slot-")) localStorage.removeItem(k);
    }
    sessionStorage.clear();
    localStorage.setItem("fgo-bond-slot-index-v2", "{broken");
  });
  await page.reload();
  await waitApp(page);
  await expect(page.locator("#storageWarning")).toBeVisible();
  await expect(page.locator("#storageWarningText")).toContainText("已备份");
  const backup = await page.evaluate(() =>
    Object.keys(localStorage).find((k) => k.startsWith("fgo-bond-slot-index-v2.corrupt-")),
  );
  expect(backup).toBeTruthy();
});

test("导出全部账号 / 导入全部账号 (追加, 不覆盖)", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);
  await page.fill("#costLimit", "100");
  await page.click("#slotNew");
  await page.fill("#costLimit", "120");

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.click("#exportAllConfig"),
  ]);
  const filePath = await download.path();
  expect(filePath).toBeTruthy();
  const text = await readFile(filePath!, "utf-8");
  const payload = JSON.parse(text);
  expect(payload.v).toBe(1);
  expect(payload.slots.map((s: { name: string }) => s.name)).toEqual(["账号 1", "账号 2"]);

  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.reload();
  await waitApp(page);
  await expect(page.locator("#slotTabs .slot-chip")).toHaveText(["账号 1"]);

  page.once("dialog", (d) => d.accept());
  await page.setInputFiles("#importAllFile", {
    name: "all.json",
    mimeType: "application/json",
    buffer: Buffer.from(text),
  });
  await expect(page.locator("#slotTabs .slot-chip")).toHaveText(["账号 1", "账号 2", "账号 3"]);
  await expect(page.locator("#slotTabs .slot-chip.active")).toHaveText("账号 3");
  await expect(page.locator("#costLimit")).toHaveValue("120");
  expect(await storedCosts(page)).toEqual({ "账号 1": 116, "账号 2": 100, "账号 3": 120 });
});
