import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright-core';
let server, browser, page;
before(async () => {
  server = await createServer({ configFile: false, root: resolve('.'), plugins: [react()], server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
  await server.listen();
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH, headless: true } : { channel: 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/tests/fixtures/components-accessibility.html`);
});
after(async () => { await browser?.close(); await server?.close(); });
test('公共组件键盘、语义与焦点', async () => {
  const input = page.getByLabel('名称');
  assert.equal(await input.getAttribute('aria-invalid'), 'true');
  const ids = (await input.getAttribute('aria-describedby')).split(' ');
  assert.equal(ids.length, 3);
  for (const id of ids) assert.ok(await page.locator(`[id="${id}"]`).count());
  assert.equal(await page.getByRole('alert').count(), 2);
  assert.equal(await page.getByRole('status').count(), 1);
  assert.equal(await page.getByRole('region', { name: '示例表格' }).count(), 1);
  assert.equal(await page.getByRole('table', { name: '图表数据' }).count(), 1);
  const trigger = page.getByRole('button', { name: '打开确认' });
  await trigger.focus(); await page.keyboard.press('Enter');
  const dialog = page.getByRole('alertdialog', { name: '确认操作' });
  assert.ok(await dialog.isVisible());
  const describedBy = await dialog.getAttribute('aria-describedby');
  assert.equal(await page.locator(`[id="${describedBy}"]`).textContent(), '确认后继续');
  const cdp = await page.context().newCDPSession(page);
  const tree = await cdp.send('Accessibility.getFullAXTree');
  const axDialog = tree.nodes.find(node => node.role?.value === 'alertdialog');
  assert.equal(axDialog?.name?.value, '确认操作');
  assert.equal(axDialog?.description?.value, '确认后继续');
  await cdp.detach();
  assert.ok(await dialog.getByRole('button', { name: '取消' }).evaluate(el => el === globalThis.document.activeElement));
  await page.keyboard.press('Shift+Tab');
  assert.ok(await dialog.getByRole('button', { name: '确认' }).evaluate(el => el === globalThis.document.activeElement));
  await page.keyboard.press('Tab');
  assert.ok(await dialog.getByRole('button', { name: '取消' }).evaluate(el => el === globalThis.document.activeElement));
  await page.keyboard.press('Escape');
  assert.equal(await dialog.count(), 0);
  assert.ok(await trigger.evaluate(el => el === globalThis.document.activeElement));
  await trigger.click(); await dialog.getByRole('button', { name: '确认' }).click();
  await page.keyboard.press('Escape'); assert.ok(await dialog.isVisible());
});
test('公共组件两主题文字、字段边框及焦点对比度', async t => {
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { globalThis.document.documentElement.dataset.theme = value; }, theme);
    const results = await page.evaluate(() => {
      const parse = value => { const m = value.match(/[\d.]+/g); return m ? m.slice(0, 3).map(Number) : [0, 0, 0]; };
      const lum = c => { const v = c.map(n => { n /= 255; return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; }); return .2126 * v[0] + .7152 * v[1] + .0722 * v[2]; };
      const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((x, y) => y - x); return (x + .05) / (y + .05); };
      function bg(el) { for (let node = el; node; node = node.parentElement) { const v = globalThis.getComputedStyle(node).backgroundColor; if (!v.endsWith(', 0)') && v !== 'transparent') return parse(v); } return [255,255,255]; }
      const selectors = ['button.btn', '.form-label', '.form-help', '.gl-field-error', '.badge', '.gl-loading', '.empty strong', '.gl-state.notice.bad', '.gl-state.notice.bad strong', '.gl-state.notice.bad p', '.section-title', '.section-sub', '.table th', '.table td'];
      const text = selectors.flatMap(selector => [...globalThis.document.querySelectorAll(selector)].filter(el => el.getClientRects().length && !el.disabled).map(el => ({ sample: `${selector} ${el.textContent.trim()}`, ratio: ratio(parse(globalThis.getComputedStyle(el).color), bg(el)), min: 4.5 })));
      const field = globalThis.document.querySelector('.field');
      const fieldStyle = globalThis.getComputedStyle(field);
      text.push({ sample: 'field border', ratio: ratio(parse(fieldStyle.borderColor), bg(field)), min: 3 });
      const button = globalThis.document.querySelector('button.btn:not(.primary):not(.accent):not(.danger):not(.ghost)');
      text.push({ sample: 'default button border', ratio: ratio(parse(globalThis.getComputedStyle(button).borderColor), bg(button)), min: 3 });
      field.focus(); const focused = globalThis.getComputedStyle(field); text.push({ sample: 'focus outline', ratio: ratio(parse(focused.outlineColor), bg(field)), min: 3 });
      return text;
    });
    for (const { sample, ratio, min } of results) { t.diagnostic(`${theme} ${sample}: ${ratio.toFixed(2)}:1`); assert.ok(ratio >= min, `${theme} ${sample}: ${ratio.toFixed(2)} < ${min}`); }
  }
});
test('确认弹窗跳过不可见、不可交互和禁止 Tab 的控件', async () => {
  await page.reload();
  const trigger = page.getByRole('button', { name: '打开筛选测试' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('alertdialog', { name: '焦点筛选' });
  const input = dialog.getByLabel('有效输入');
  assert.ok(await input.evaluate(el => el === globalThis.document.activeElement), '初始焦点应落在首个可见可交互控件');
  await page.keyboard.press('Shift+Tab');
  assert.ok(await dialog.getByRole('button', { name: '完成' }).evaluate(el => el === globalThis.document.activeElement));
  await page.keyboard.press('Tab');
  assert.ok(await input.evaluate(el => el === globalThis.document.activeElement), 'Tab 应回到首个可见可交互控件');
  await page.keyboard.press('Escape');
  assert.ok(await trigger.evaluate(el => el === globalThis.document.activeElement));
});
test('公共组件在根字号增大时保持文字与控件可读', async () => {
  await page.reload();
  const before = await page.locator('.form-label').evaluate(el => parseFloat(globalThis.getComputedStyle(el).fontSize));
  assert.equal(before, 11, '默认字号应与 V4 保持一致');
  await page.evaluate(() => { globalThis.document.documentElement.style.fontSize = '200%'; });
  const after = await page.locator('.form-label').evaluate(el => parseFloat(globalThis.getComputedStyle(el).fontSize));
  assert.ok(after >= before * 1.95, `字段标签字号未随根字号扩大: ${before} -> ${after}`);
  const field = page.getByLabel('名称');
  assert.ok(await field.evaluate(el => el.clientHeight >= parseFloat(globalThis.getComputedStyle(el).fontSize) * 1.2));
  await page.getByRole('button', { name: '打开确认' }).click();
  const dialog = page.getByRole('alertdialog', { name: '确认操作' });
  assert.ok(await dialog.isVisible());
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
});
