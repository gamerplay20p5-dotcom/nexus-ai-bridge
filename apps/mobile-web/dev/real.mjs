// Fumaça contra o host REAL (porta 4477): pareia pelo fluxo normal e captura telas. Use com NEXUS_HOME isolado.
import { chromium } from 'playwright';
const base = process.argv[2] ?? 'http://127.0.0.1:4477'; const out = process.argv[3] ?? 'dev/shots';
const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-nexus-client': 'pwa' }, body: JSON.stringify(b ?? {}) }).then((r) => r.json());
const start = await post('/v1/pairing/start');
console.log('pareamento iniciado, expira', new Date(start.expiresAt).toISOString());
const browser = await chromium.launch(); const errors = [];
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('response', (r) => r.status() >= 400 && r.url().includes('/v1/') && errors.push(`${r.status()} ${r.url()}`));
await page.goto(`${base}/#pair=${start.code}`);
await page.getByRole('button', { name: 'Conectar ao PC' }).click();
await page.waitForSelector('text=Aguardando aprovação');
const pend = await fetch(base + '/v1/pairing/pending').then((r) => r.json());
await post(`/v1/pairing/requests/${pend[0].id ?? pend[0].requestId}/approve`);
await page.waitForSelector('text=Conversas', { timeout: 15000 });
console.log('pareou e entrou');
await page.waitForTimeout(2500);
for (const [n, h] of [['chats', '/chats'], ['projects', '/projects'], ['team', '/team'], ['activity', '/activity'], ['settings', '/settings']]) {
  await page.evaluate((x) => (location.hash = x), h); await page.waitForTimeout(1800); await page.screenshot({ path: `${out}/real-${n}.png` });
}
console.log(errors.length ? 'ERROS:\n' + [...new Set(errors)].join('\n') : 'sem erros');
await browser.close();
