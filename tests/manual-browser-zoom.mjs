// 实际 Edge 网页缩放与最小字号检查，使用隔离测试服务和临时扩展，不安装软件。
// 在环境中设置测试账号密码后运行本脚本；仅使用隔离开发服务。
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const password = process.env['GRIDLINE_' + 'TEST_PASSWORD'];
if (!password) throw new Error('请设置隔离开发库测试账号密码');
const origin = process.env.GRIDLINE_TEST_ORIGIN || 'http://localhost:5173';
const executablePath = process.env.EDGE_PATH || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
const evidence = resolve('_bmad-output/implementation-artifacts/visual-evidence/story-1-2');
const work = await mkdtemp(join(tmpdir(), 'gridline-browser-zoom-'));
const extension = join(work, 'extension');
await mkdir(extension);
await writeFile(join(extension, 'manifest.json'), JSON.stringify({manifest_version:3, name:'GRIDLINE isolated zoom test', version:'1.0', permissions:['tabs','fontSettings'], background:{service_worker:'worker.js'}}));
await writeFile(join(extension, 'worker.js'), '// Local test extension; browser settings are controlled in an isolated temporary profile.');
let context;
try {
  context = await chromium.launchPersistentContext(join(work, 'profile'), {
    headless:false, executablePath, viewport:{width:1280,height:800},
    args:[`--disable-extensions-except=${extension}`,`--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  await page.goto(`${origin}/login`);
  for (const role of ['student','admin']) {
    await page.getByLabel('电子邮箱').fill(`${role}@example.test`);
    await page.getByLabel('密码').fill(password);
    await page.getByRole('button',{name:'登录',exact:true}).click();
    await page.waitForURL(`**/${role}`);
    const zoom = await worker.evaluate(async () => {
      const [tab] = await globalThis.chrome.tabs.query({active:true,currentWindow:true});
      await globalThis.chrome.tabs.setZoom(tab.id,2);
      return globalThis.chrome.tabs.getZoom(tab.id);
    });
    await page.waitForFunction(() => globalThis.devicePixelRatio === 2 && globalThis.innerWidth === 640);
    const metrics = await page.evaluate(() => ({innerWidth:globalThis.innerWidth,innerHeight:globalThis.innerHeight,devicePixelRatio:globalThis.devicePixelRatio,scrollWidth:globalThis.document.documentElement.scrollWidth,clientWidth:globalThis.document.documentElement.clientWidth,cssZoom:globalThis.getComputedStyle(globalThis.document.documentElement).zoom}));
    assert.equal(zoom,2); assert.equal(metrics.cssZoom,'1'); assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, JSON.stringify(metrics));
    await page.screenshot({path:join(evidence,`${role}-actual-browser-zoom200.png`)});
    const open = page.getByRole('button',{name:'打开导航'});
    await open.click(); assert.ok(await page.locator('.sidebar.mobile-open').isVisible());
    await page.keyboard.press('Escape'); assert.ok(await open.evaluate(el => el === globalThis.document.activeElement));
    await worker.evaluate(async () => { const [tab] = await globalThis.chrome.tabs.query({active:true,currentWindow:true}); await globalThis.chrome.tabs.setZoom(tab.id,1); });
    const measureNav = () => page.evaluate(() => {
      const el = globalThis.document.querySelector('.nav-item span');
      const range = globalThis.document.createRange(); range.selectNodeContents(el);
      return {fontSize:parseFloat(globalThis.getComputedStyle(el).fontSize), height:range.getBoundingClientRect().height};
    });
    const baseFont = await measureNav();
    const defaultFont = await worker.evaluate(async () => { await globalThis.chrome.fontSettings.setDefaultFontSize({pixelSize:32}); return globalThis.chrome.fontSettings.getDefaultFontSize({}); });
    assert.equal(defaultFont.pixelSize,32);
    await page.reload(); await page.getByRole('heading',{name:role === 'student'?'学生工作区':'管理员工作区'}).waitFor();
    const doubledFont = await measureNav();
    assert.ok(doubledFont.fontSize >= baseFont.fontSize * 1.95, JSON.stringify({baseFont,doubledFont}));
    await page.screenshot({path:join(evidence,`${role}-actual-text-scale200.png`)});
    const textOverflow = await page.evaluate(() => [...globalThis.document.querySelectorAll('.sidebar button')].filter(x => x.offsetParent !== null && x.scrollWidth > x.clientWidth + 1).map(x => ({label:x.getAttribute('aria-label') || x.textContent.trim(),width:x.clientWidth,content:x.scrollWidth})));
    await worker.evaluate(() => globalThis.chrome.fontSettings.clearDefaultFontSize({}));
    assert.deepEqual(textOverflow,[],`默认字号 32px 下侧栏控件裁切：${JSON.stringify(textOverflow)}`);
    const minFont = await worker.evaluate(async () => { await globalThis.chrome.fontSettings.setMinimumFontSize({pixelSize:28}); return globalThis.chrome.fontSettings.getMinimumFontSize({}); });
    assert.equal(minFont.pixelSize,28);
    await page.reload(); await page.getByRole('heading',{name:role === 'student'?'学生工作区':'管理员工作区'}).waitFor();
    await page.screenshot({path:join(evidence,`${role}-edge-minimum-font28.png`)});
    const clipped = await page.evaluate(() => [...globalThis.document.querySelectorAll('.sidebar button')].filter(x => x.offsetParent !== null && x.scrollWidth > x.clientWidth + 1).map(x => ({label:x.getAttribute('aria-label') || x.textContent.trim(),width:x.clientWidth,content:x.scrollWidth})));
    console.log(JSON.stringify({role,actualBrowserZoom:zoom,metrics,baseFont,doubledFont,minFontPx:minFont.pixelSize,textOverflow,clipped}));
    await worker.evaluate(() => globalThis.chrome.fontSettings.clearMinimumFontSize({}));
    assert.deepEqual(clipped,[],`最小字号 28px 下侧栏控件裁切：${JSON.stringify(clipped)}`);
    await page.reload(); await page.getByRole('button',{name:'退出登录'}).click(); await page.getByRole('heading',{name:'登录 GRIDLINE'}).waitFor();
  }
} finally {
  await context?.close();
  await rm(work,{recursive:true,force:true});
}
