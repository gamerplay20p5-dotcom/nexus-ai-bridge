// Captura telas contra o mock (ou host real): node dev/screenshots.mjs [baseUrl] [outDir]
import { chromium } from 'playwright';
import fs from 'node:fs';
const base = process.argv[2] ?? 'http://127.0.0.1:4477';
const out = process.argv[3] ?? 'dev/shots';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const errors = [];
for (const [name, vp, mobile] of [['m', { width: 390, height: 844 }, true], ['d', { width: 1280, height: 800 }, false]]) {
  const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`${name} console: ${m.text()}`));
  const shot = (n) => page.screenshot({ path: `${out}/${name}-${n}.png` });
  const go = async (h) => { await page.evaluate((x) => (location.hash = x), h); await page.waitForTimeout(500); };
  await page.goto(base + '/#/chats'); await page.waitForTimeout(1200);
  await shot('01-chats');
  await go('/chats/' + encodeURIComponent('claude:a1')); await shot('02-chat');
  // streaming + aprovação
  await go('/chats/' + encodeURIComponent('codex:b2'));
  const ta = page.getByRole('textbox', { name: 'Mensagem' });
  await ta.fill('instalar vitest e pedir aprovação'); await page.getByLabel('Enviar mensagem').click();
  await page.waitForTimeout(1900); await shot('03-stream');
  await page.waitForSelector('.approval', { timeout: 8000 }); await shot('04-approval');
  await page.getByRole('button', { name: 'Permitir', exact: true }).click(); await page.waitForTimeout(3000); await shot('05-after');
  await ta.fill('/'); await page.waitForTimeout(300); await shot('06-slash');
  await ta.fill(''); await page.getByLabel('Modelo, esforço e modo').click(); await shot('07-cfg');
  await go('/chats'); await page.getByRole('button', { name: /Nova/ }).click(); await page.waitForTimeout(600); await shot('08-new');
  await page.keyboard.press('Escape');
  await go('/projects'); await shot('09-projects');
  await go('/projects/p1'); await shot('10-project');
  await go('/team'); await shot('11-team');
  await go('/activity'); await shot('12-activity');
  await go('/settings'); await shot('13-settings');
  await ctx.close();
}
await browser.close();
console.log(errors.length ? 'ERROS:\n' + errors.join('\n') : 'sem erros de console');
