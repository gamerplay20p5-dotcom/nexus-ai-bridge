// Capturas da conversa redesenhada, contas, convidada: node dev/shots-chat.mjs [baseUrl] [outDir]
import { chromium } from 'playwright';
import fs from 'node:fs';
const base = process.argv[2] ?? 'http://127.0.0.1:4499';
const out = process.argv[3] ?? 'dev/shots';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const errors = [];
let pass = 0;
for (const [name, vp, mobile] of [['m', { width: 390, height: 844 }, true], ['d', { width: 1280, height: 800 }, false]]) {
  const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`${name} console: ${m.text()}`));
  const shot = (n) => page.screenshot({ path: `${out}/${name}-${n}.png` });
  const go = async (h) => { await page.evaluate((x) => (location.hash = x), h); await page.waitForTimeout(700); };
  await page.goto(base + '/#/chats'); await page.waitForTimeout(1200);
  await shot('c01-lista');
  await go('/chats/' + encodeURIComponent('claude:a1')); await shot('c02-conversa');
  const SID = pass++ === 0 ? 'codex:b2' : 'codex:f6';
  await go('/chats/' + encodeURIComponent(SID));
  const ta = page.getByRole('textbox', { name: 'Mensagem' });
  await ta.fill('rodar os testes e editar o checkout'); await page.getByLabel('Enviar mensagem').click();
  await page.waitForTimeout(1500); await shot('c03-trabalhando');
  await page.waitForTimeout(6000); await shot('c04-depois');
  await page.locator('.work-h').first().click(); await page.waitForTimeout(300); await shot('c05-work-aberto');
  // convidada
  await page.getByLabel('Chamar outra IA').click(); await page.waitForTimeout(500); await shot('c06-assist');
  await page.getByRole('button', { name: 'Revisar o que foi feito' }).click();
  await page.getByRole('button', { name: /^Pedir ao/ }).click();
  await page.waitForTimeout(2500); await shot('c07-convidada');
  await page.waitForTimeout(3500); await shot('c08-convidada-fim');
  await ta.fill('/'); await page.waitForTimeout(300); await shot('c09-slash');
  await ta.fill('@'); await page.waitForTimeout(300); await shot('c10-at');
  await ta.fill(''); await page.locator('.cfg-line').click(); await page.waitForTimeout(300); await shot('c11-chips');
  await go('/settings'); await page.waitForTimeout(500); await shot('c12-ajustes');
  await page.getByRole('button', { name: /Adicionar conta/ }).first().click(); await page.waitForTimeout(300);
  await page.getByLabel(/nome|Nome/).first().fill('Codex extra').catch(() => {}); await shot('c13-add-conta');
  await ctx.close();
}
await browser.close();
console.log(errors.length ? 'ERROS:\n' + errors.join('\n') : 'sem erros de console');
