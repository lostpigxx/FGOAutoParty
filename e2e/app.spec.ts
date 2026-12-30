import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

/** 打开应用并等待数据加载完成、首屏渲染结束 */
async function waitApp(page: Page) {
  await expect(page.locator("#slotTabs .slot-chip").first()).toBeVisible();
  await expect(page.locator("#result")).not.toContainText("加载数据中");
}

async function openCeConfig(page: Page) {
  await page.click("#openCeConfig");
  await expect(page.locator("#ceConfigModal")).toBeVisible();
}

async function closeCeConfig(page: Page) {
  await page.click("#ceConfigModal .config-modal-close");
  await expect(page.locator("#ceConfigModal")).toBeHidden();
}

async function openSvConfig(page: Page) {
  await page.click("#openSvConfig");
  await expect(page.locator("#svConfigModal")).toBeVisible();
}

async function closeSvConfig(page: Page) {
  await page.click("#svConfigModal .config-modal-close");
  await expect(page.locator("#svConfigModal")).toBeHidden();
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

test("配队预设: 锁定+职阶筛选可新建、重命名并快速切换", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);
  await expect(page.locator("#teamTabs .team-chip")).toHaveText(["配队 1"]);

  await openSvConfig(page);
  await page.locator('#classFilter .trait-chip[data-class="Assassin"]').click();
  await page.fill("#svSearch", "河上彦斋");
  const row = page.locator('#svList .sv-row[data-title="河上彦斋"]');
  await row.locator(".sv-owned").check();
  await row.locator("button.lock").click();
  await closeSvConfig(page);

  page.once("dialog", (d) => d.accept("杀阶队"));
  await page.click("#teamRename");
  await expect(page.locator("#teamTabs .team-chip")).toHaveText(["杀阶队"]);

  await page.click("#teamNew");
  await expect(page.locator("#teamTabs .team-chip")).toHaveText(["杀阶队", "配队 1"]);
  await expect(page.locator("#teamTabs .team-chip.active")).toHaveText("配队 1");

  await openSvConfig(page);
  await page.locator('#classFilter .trait-chip[data-class=""]').click();
  await page.locator("#lockedBar button.unlock").first().click();
  await closeSvConfig(page);

  await page.locator("#teamTabs .team-chip").filter({ hasText: /^杀阶队$/ }).click();
  await expect(page.locator("#teamTabs .team-chip.active")).toHaveText("杀阶队");
  await openSvConfig(page);
  await expect(page.locator('#classFilter .trait-chip[data-class="Assassin"]')).toHaveClass(/active/);
  await expect(page.locator("#lockedBar .locked-chip").first()).toContainText("河上彦斋");
  await closeSvConfig(page);

  await page.reload();
  await waitApp(page);
  await expect(page.locator("#teamTabs .team-chip.active")).toHaveText("杀阶队");
  await openSvConfig(page);
  await expect(page.locator('#classFilter .trait-chip[data-class="Assassin"]')).toHaveClass(/active/);
  await expect(page.locator("#lockedBar .locked-chip").first()).toContainText("河上彦斋");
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
  await openCeConfig(page);
  await page.click("#ceSelectAll");
  await closeCeConfig(page);
  await openSvConfig(page);
  await page.click("#svSelectAll");
  await closeSvConfig(page);
  await page.click("#presetCrown");
  await page.click("#calcBtn");
  await expect(page.locator("#result .eq-item").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("#calcHint")).toHaveText("");

  const resultSlots = page.locator("#result .team .slot:not(.support-slot)");
  await expect(resultSlots).toHaveCount(5);
  await expect(resultSlots.locator(".sv-meta")).toHaveCount(5);
  await expect(resultSlots.first().locator(".slot-rarity")).toHaveText(/^★[1-5]$/);
  await expect(resultSlots.first().locator(".slot-class")).toContainText(/[A-Za-z]/);
  const resultClassIcon = resultSlots.first().locator(".slot-class .class-icon");
  await expect(resultClassIcon).toBeVisible();
  await expect
    .poll(() => resultClassIcon.evaluate((el) => (el as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);

  const list = page.locator("#result .eq-list").first();
  const cards = list.locator(".eq-item");
  expect(await cards.count()).toBeGreaterThanOrEqual(2);
  await expect(list).toHaveCSS("display", "grid");

  const img = cards.first().locator("img.eq-img");
  await expect(img).toHaveAttribute("src", /\.webp(\?v=.+)?$/);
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

test("礼装与从者配置在弹窗中打开 / 关闭", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);

  await expect(page.locator("#ceConfigModal")).toBeHidden();
  await expect(page.locator("#svConfigModal")).toBeHidden();
  await expect(page.locator("#ceList")).toBeHidden();
  await expect(page.locator("#svList")).toBeHidden();

  // 卡面大图弹窗叠在礼装配置弹窗之上, Escape 先关注卡面弹窗
  await openCeConfig(page);
  await expect(page.locator("#ceList")).toBeVisible();
  await page.locator("#ceList img.ce-art").first().click();
  await expect(page.locator("#artModal")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#artModal")).toBeHidden();
  await expect(page.locator("#ceConfigModal")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#ceConfigModal")).toBeHidden();

  // 从者弹窗打开后聚焦搜索框, 关闭按钮与遮罩都能关闭
  await openSvConfig(page);
  await expect(page.locator("#svList")).toBeVisible();
  await expect(page.locator("#svSearch")).toBeFocused();
  await expect(page.locator("#svConfigModal .sv-tip")).toContainText("未拥有请反选");
  await expect(page.locator("#svConfigModal .sv-toolbar")).toBeVisible();
  const classIcon = page.locator("#svList .class-icon").first();
  await expect(classIcon).toBeVisible();
  await expect
    .poll(() => classIcon.evaluate((el) => (el as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await expect(
    page.locator('#svList .sv-row[data-title="U－奥尔加玛丽"] .class-icon'),
  ).toHaveAttribute("src", /\/Beast\.png(\?v=.+)?$/);
  const chipIcon = page.locator("#classFilter .class-chip-icon").first();
  await expect(chipIcon).toBeVisible();
  await expect
    .poll(() => chipIcon.evaluate((el) => (el as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  const firstRow = page.locator("#svList .sv-row").first();
  await expect(firstRow.locator(".sv-line1")).toBeVisible();
  await expect(firstRow.locator(".sv-line2")).toBeVisible();
  await expect(firstRow.locator(".sv-line3")).toBeVisible();
  await closeSvConfig(page);

  await openSvConfig(page);
  await page.locator("#svConfigModal").click({ position: { x: 5, y: 5 } });
  await expect(page.locator("#svConfigModal")).toBeHidden();
});

test("满羁绊标记: 只能给已持有从者标记, 锁定后显示 不计入加成计算", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);
  await openSvConfig(page);
  await page.fill("#svSearch", "所罗门");
  const row = page.locator('#svList .sv-row[data-title="所罗门(Pretender)"]');
  await expect(row).toHaveCount(1);
  await expect(row.locator(".max-bond-btn")).toBeDisabled();

  await row.locator(".sv-owned").check();
  await expect(row.locator(".max-bond-btn")).toBeEnabled();
  await row.locator(".max-bond-btn").click();
  const maxBondRow = page.locator('#svList .sv-row[data-title="所罗门(Pretender)"]');
  await expect(maxBondRow.locator(".max-bond-btn")).toHaveAttribute("aria-pressed", "true");
  await expect(maxBondRow.locator(".max-bond-btn")).toHaveText("已满羁绊");

  await maxBondRow.locator("button.lock").click();
  await expect(page.locator("#lockedBar .locked-chip").first()).toContainText("满羁绊 · 不计入加成计算");
  expect((await activeSlotConfig(page)).maxBondSv).toEqual(["所罗门(Pretender)"]);
  await closeSvConfig(page);

  await page.reload();
  await waitApp(page);
  await openSvConfig(page);
  await page.fill("#svSearch", "所罗门");
  await expect(
    page.locator('#svList .sv-row[data-title="所罗门(Pretender)"] .max-bond-btn'),
  ).toHaveAttribute("aria-pressed", "true");
});

test("结果卡快捷『标记羁绊已满』按钮: 与移除持有并排, 标记后按不计入加成计算", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);
  await page.fill("#ownSlots", "1");
  await openSvConfig(page);
  await page.fill("#svSearch", "所罗门");
  const row = page.locator('#svList .sv-row[data-title="所罗门(Pretender)"]');
  await row.locator(".sv-owned").check();
  await closeSvConfig(page);

  const slot = page.locator("#result .team .slot:not(.support-slot)").first();
  await expect(slot).toBeVisible();
  const actionRow = slot.locator(".slot-action-row");
  await expect(actionRow.locator("button.sv-kick")).toHaveText("移除持有");
  await expect(actionRow.locator("button.sv-maxbond")).toHaveText("标记羁绊已满");

  await openSvConfig(page);
  await page.fill("#svSearch", "所罗门");
  await page.locator('#svList .sv-row[data-title="所罗门(Pretender)"] button.lock').click();
  await closeSvConfig(page);
  await expect(actionRow.locator("button.sv-kick")).toHaveCount(0); // 已锁定时只有快捷满羁绊按钮

  await actionRow.locator("button.sv-maxbond").click();
  await expect(slot.locator(".max-bond-tag")).toContainText("满羁绊 · 不计入加成计算");
  await expect(slot.locator("button.sv-maxbond")).toHaveText("已满羁绊");
});

test("从者列表: 隐藏未勾选开关", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);
  await openSvConfig(page);
  const allRows = page.locator("#svList .sv-row");
  expect(await allRows.count()).toBeGreaterThan(100);
  const hide = page.locator("#svHideUnowned");
  await expect(hide).not.toBeChecked();

  // 勾选玛修
  await page.fill("#svSearch", "玛修");
  const row = page.locator('#svList .sv-row[data-title="玛修·基列莱特"]');
  await expect(row).toBeVisible();
  await row.locator(".sv-owned").check();
  await page.fill("#svSearch", "");

  await hide.check();
  await expect(page.locator("#svList .sv-row")).toHaveCount(1);
  await expect(page.locator("#svList .sv-row")).toHaveAttribute(
    "data-title",
    "玛修·基列莱特",
  );

  // 刷新后开关状态和隐藏结果保持
  await page.reload();
  await waitApp(page);
  await openSvConfig(page);
  await expect(page.locator("#svHideUnowned")).toBeChecked();
  await expect(page.locator("#svList .sv-row")).toHaveCount(1);

  // 取消唯一的已勾选从者 → 立即隐藏
  await page.locator('#svList .sv-row[data-title="玛修·基列莱特"] .sv-owned').click();
  await expect(page.locator("#svList .sv-row")).toHaveCount(0);
  await expect(page.locator("#svList")).toContainText("没有已勾选的从者");

  // 关闭开关恢复全部从者
  await hide.uncheck();
  await expect(page.locator("#svList .sv-row").first()).toBeVisible();
  expect(await page.locator("#svList .sv-row").count()).toBeGreaterThan(100);

  // 隐藏未勾选不影响「全选」的作用范围: 全选后原来的未勾选从者被选中并显示
  await hide.check();
  await expect(page.locator("#svList .sv-row")).toHaveCount(0);
  await page.click("#svSelectAll");
  await expect(page.locator("#svList .sv-row").first()).toBeVisible();
  expect(await page.locator("#svList .sv-row").count()).toBeGreaterThan(100);
  await hide.uncheck();
  await closeSvConfig(page);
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

test("冠位从者数: 模式预设 1 / 0, 联动礼装数上限并支持手动修改", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);
  await expect(page.locator(".field-stack")).toHaveCount(4);
  await expect(page.locator(".field-stack:has(#maxCes) #grandFreeTip")).toHaveCount(1);
  await expect(page.locator(".field-stack:has(#grandServants) #grandNote")).toHaveCount(1);
  await expect(page.locator("#grandNote")).toContainText("终章柱子战等可编入多个冠位从者");
  await expect(page.locator("#grandNote")).not.toContainText("6 冠位就填 6");
  await expect(page.locator(".preset-row .preset-label")).toHaveText("快捷选择");
  await expect(page.locator("#grandFreeTip")).toHaveText("5 张普通礼装 + 0 张冠位 0 cost 礼装");
  const boxes = await page.locator(".field-stack input[type=number]").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top) };
    }),
  );
  expect(new Set(boxes.map((b) => `${b.left}-${b.right}`)).size).toBe(1);
  expect(new Set(boxes.map((b) => b.top)).size).toBe(4);
  const maxTip = await page.locator("#grandFreeTip").boundingBox();
  const maxInput = await page.locator("#maxCes").boundingBox();
  expect(maxTip!.x).toBeGreaterThan(maxInput!.x + maxInput!.width);

  await page.click("#presetCrown");
  await expect(page.locator("#grandServants")).toHaveValue("1");
  await expect(page.locator("#maxCes")).toHaveValue("6");
  await expect(page.locator("#grandFreeTip")).toHaveText("5 张普通礼装 + 1 张冠位 0 cost 礼装");
  await page.click("#presetNormal");
  await expect(page.locator("#grandServants")).toHaveValue("0");
  await expect(page.locator("#maxCes")).toHaveValue("5");
  await expect(page.locator("#grandFreeTip")).toHaveText("5 张普通礼装 + 0 张冠位 0 cost 礼装");

  await page.fill("#ownSlots", "6");
  await expect(page.locator("#maxCes")).toHaveValue("6");
  await page.fill("#grandServants", "6");
  await expect(page.locator("#maxCes")).toHaveValue("12");
  await expect(page.locator("#grandFreeTip")).toHaveText("6 张普通礼装 + 6 张冠位 0 cost 礼装");
  await expect(page.locator("#ownSlots")).toHaveValue("6");
  await expect(page.locator("#maxCes")).toHaveValue("12");
  await expect(page.locator("#grandServants")).toHaveValue("6");
  await expect.poll(async () => (await activeSlotSettings(page))?.grandServants).toBe(6);
  await expect.poll(async () => (await activeSlotSettings(page))?.maxCes).toBe(12);

  await page.fill("#maxCes", "18"); // 仍可手动修改
  await expect(page.locator("#maxCes")).toHaveValue("18");
  await page.fill("#grandServants", "5"); // 修改冠位从者数后自动联动
  await expect(page.locator("#maxCes")).toHaveValue("11");
  await expect(page.locator("#grandFreeTip")).toHaveText("6 张普通礼装 + 5 张冠位 0 cost 礼装");
  await page.fill("#ownSlots", "5");
  await expect(page.locator("#maxCes")).toHaveValue("10");
  await expect(page.locator("#grandFreeTip")).toHaveText("5 张普通礼装 + 5 张冠位 0 cost 礼装");
});

test("助战礼装: 仅当前持有池, 按羁绊加成升序, 5% 合并, 常规增加黑杯 0%", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);
  // 默认未持有任何礼装: 助战下拉只剩控制项 (常规多一个黑杯 0% 选项)
  expect(await page.locator("#supportCeMode option").allTextContents()).toEqual([
    "自动选最优",
    "黑杯 / 其他 · 0% 羁绊加成",
  ]);
  expect(await page.locator("#supportCeMode2 option").allTextContents()).toEqual([
    "自动选最优",
    "无",
  ]);

  await openCeConfig(page);
  await page.click("#ceSelectAll");
  await closeCeConfig(page);
  const bonusOf = (text: string): number | null => {
    if (text.includes("0% 羁绊加成")) return 0;
    const m = text.match(/\+(\d+)%/);
    return m ? Number(m[1]) : null;
  };
  const texts = await page.locator("#supportCeMode option").allTextContents();
  const crownTexts = await page.locator("#supportCeMode2 option").allTextContents();
  const bonuses = texts.map(bonusOf).filter((b): b is number => b !== null);
  const crownBonuses = crownTexts.map(bonusOf).filter((b): b is number => b !== null);
  expect(bonuses).toEqual([...bonuses].sort((a, b) => a - b));
  expect(crownBonuses).toEqual([...crownBonuses].sort((a, b) => a - b));
  expect(bonuses.filter((b) => b === 5)).toHaveLength(1);
  expect(crownBonuses.filter((b) => b === 5)).toHaveLength(1);
  expect(texts).toContain("黑杯 / 其他 · 0% 羁绊加成");
  expect(crownTexts).not.toContain("黑杯 / 其他 · 0% 羁绊加成");
  expect(bonuses[0]).toBe(0);

  const classNames = new Set(["Saber", "Archer", "Lancer", "Rider", "Caster", "Assassin", "Berserker"]);
  const attrTraits = new Set(["星", "恶", "中立", "秩序·善", "秩序的女性", "混沌且七骑士", "星 或 恶"]);
  for (const list of [texts, crownTexts]) {
    const twenty = list.filter((t) => t.includes("+20%"));
    const traitOf = (t: string) => t.split(" · ")[1] ?? "";
    const classIdx = twenty.flatMap((t, i) => (classNames.has(traitOf(t)) ? [i] : []));
    const attrIdx = twenty.flatMap((t, i) => (attrTraits.has(traitOf(t)) ? [i] : []));
    expect(classIdx).toHaveLength(4);
    expect(attrIdx).toHaveLength(5);
    expect(classIdx[classIdx.length - 1]).toBeLessThan(attrIdx[0]);
    expect(classIdx.every((v, i) => i === 0 || v === classIdx[i - 1] + 1)).toBe(true);
    expect(attrIdx.every((v, i) => i === 0 || v === attrIdx[i - 1] + 1)).toBe(true);
  }

  // 取消持有后立刻从助战池中移除
  await openCeConfig(page);
  await page
    .locator("#ceList .ce-row")
    .filter({ hasText: "军火经销商" })
    .locator(".ce-owned")
    .uncheck();
  await closeCeConfig(page);
  expect(
    (await page.locator("#supportCeMode option").allTextContents()).filter((t) =>
      t.includes("· Assassin ·"),
    ),
  ).toHaveLength(0);
});

test("礼装只包含 5★, 全选 / 清空作用于当前列表", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);

  await openCeConfig(page);
  const visible = await page.locator("#ceList .ce-row").count();
  expect(visible).toBeGreaterThan(0);
  await expect(page.locator("#ceList .ce-name", { hasText: "★4" })).toHaveCount(0);
  await page.click("#ceSelectAll");
  await expect.poll(async () => (await activeSlotConfig(page))?.ownedCes.length).toBe(visible);
  await page.click("#ceSelectNone");
  await expect.poll(async () => (await activeSlotConfig(page))?.ownedCes.length).toBe(0);
  await closeCeConfig(page);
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

test("导入抓包 JSON: 新建账号槽，识别持有从者与满破 5★ 羁绊礼装", async ({ page }) => {
  await page.goto("/");
  await waitApp(page);

  const capture = {
    response: [{ nid: "login", resCode: "00", success: {} }],
    cache: {
      serverTime: 1795425508,
      replaced: {
        userSvt: [
          { svtId: "100100", limitCount: "4" }, // 阿尔托莉雅·潘德拉贡
          { svtId: "200100", limitCount: "4" }, // 卫宫
          { svtId: "9401970", limitCount: 3 }, // 迦勒底午餐时光，未满破 → 不计入
          { svtId: "9403520", limitCount: 4 }, // 迦勒底午茶时光，满破 → 计入 910
          { svtId: "9406740", limitCount: 4 }, // 梦想衣橱，满破但加成 2.5% → 计算器过滤
          { svtId: "9501300", limitCount: 0 }, // 芙芙（未映射，应忽略）
        ],
        userSvtCollection: [
          { svtId: "100100", friendshipRank: "10", friendshipExceedCount: "0" }, // 满羁绊
          { svtId: "200100", friendshipRank: "10", friendshipExceedCount: "1" }, // 上限 11，未满
        ],
      },
    },
  };
  await page.setInputFiles("#importCaptureFile", {
    name: "capture.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(capture)),
  });

  await expect(page.locator("#choiceModal")).toBeVisible();
  await expect(page.locator("#choiceText")).toContainText("持有从者 2 名、5★ 满破羁绊礼装 1 张");
  await expect(page.locator("#choiceText")).toContainText(
    "另有 1 张 5★ 满破羁绊礼装因加成低于 5% 被计算器过滤",
  );
  await expect(page.locator("#choiceText")).toContainText("已识别满羁绊从者 1 名");
  await page.click("#choiceA");

  await expect(page.locator("#slotTabs .slot-chip.active")).toContainText("抓包导入");
  await expect(page.locator("#slotTabs .slot-chip")).toHaveCount(2);
  await expect(page.locator("#configHint")).toContainText(
    "2 名从者、1 张 5★ 满破羁绊礼装、1 名满羁绊",
  );
  const cfg = await activeSlotConfig(page);
  expect(cfg.ownedCes).toEqual([["910", true]]);
  expect(cfg.maxBondSv).toEqual(["阿尔托莉雅·潘德拉贡"]);
  expect(cfg.svMode).toBe("owned");
  expect([...cfg.svList].sort()).toEqual(["卫宫", "阿尔托莉雅·潘德拉贡"].sort());
  // 原始抓包内容不应被写入 localStorage
  const leaked = await page.evaluate(() =>
    Object.keys(localStorage)
      .filter((k) => k.startsWith("fgo-bond-"))
      .some((k) => /friendCode|userSvt|rkchannel/.test(localStorage.getItem(k) ?? "")),
  );
  expect(leaked).toBe(false);
});
