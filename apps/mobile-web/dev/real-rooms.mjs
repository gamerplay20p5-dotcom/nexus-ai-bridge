// Fumaça de salas contra o host REAL (sem enviar mensagens, para não gastar cota): node dev/real-rooms.mjs http://127.0.0.1:4488 <outDir>
import { chromium } from 'playwright';
const base = process.argv[2]; const out = process.argv[3] ?? 'dev/shots';
const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-nexus-client': 'pwa' }, body: JSON.stringify(b ?? {}) }).then((r) => r.json());
const start = await post('/v1/pairing/start');
const browser = await chromium.launch(); const errors = [];
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(e.message));
page.on('response', (r) => r.status() >= 400 && r.status() !== 401 && errors.push(`${r.status()} ${r.url()}`));
await page.goto(`${base}/#pair=${start.code}`);
await page.getByRole('button', { name: 'Conectar ao PC' }).click();
await page.waitForSelector('text=Aguardando aprovação');
const pend = await fetch(base + '/v1/pairing/pending').then((r) => r.json());
await post(`/v1/pairing/requests/${pend[0].id ?? pend[0].requestId}/approve`);
await page.waitForSelector('text=Conversas', { timeout: 15000 });
// projeto de teste = primeira raiz permitida (registro só no NEXUS_HOME isolado)
const call = (m, p, b) => page.evaluate(async ([m, p, b]) => { const r = await fetch(p, { method: m, headers: { 'content-type': 'application/json', 'x-nexus-client': 'pwa' }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; }, [m, p, b]);
const roots = (await call('GET', '/v1/fs/roots')).body;
console.log('raízes:', JSON.stringify(roots));
const proj = await call('POST', '/v1/projects', { path: roots[0].path, name: 'teste-salas' });
console.log('projeto:', proj.status);
const list0 = await call('GET', '/v1/rooms'); console.log('GET /v1/rooms', list0.status, JSON.stringify(list0.body));
await page.reload(); await page.waitForSelector('text=Conversas'); await page.waitForTimeout(800);
await page.getByRole('radio', { name: 'Salas' }).click();
await page.getByRole('button', { name: 'Nova sala' }).first().click();
await page.waitForSelector('text=Estilo da conversa');
await page.getByLabel('Título', { exact: true }).fill('Sala de teste');
await page.screenshot({ path: `${out}/real-room-new.png` });
await page.getByRole('button', { name: 'Criar sala' }).click();
await page.waitForSelector('.room .bar-title h1, .form-err', { timeout: 15000 }); if (await page.locator('.form-err').count()) { console.log('ERRO UI:', await page.locator('.form-err').innerText()); await page.screenshot({ path: `${out}/real-room-err.png` }); process.exit(1); }
await page.waitForTimeout(1500);
const id = await page.evaluate(() => decodeURIComponent(location.hash.split('/')[2]));
const det = await call('GET', '/v1/rooms/' + encodeURIComponent(id));
console.log('detalhe', det.status, 'campos:', Object.keys(det.body ?? {}).join(','), 'participantes:', det.body?.participants?.length, 'mensagens:', det.body?.messages?.length);
await page.screenshot({ path: `${out}/real-room.png` });
await page.getByLabel('Participantes e limites').click();
await page.waitForSelector('text=Proteção de cota');
await page.getByRole('button', { name: 'Salvar alterações' }).click();
await page.waitForSelector('text=Participantes e limites', { state: 'detached', timeout: 8000 });
console.log('PATCH pela folha ok');
if (process.env.REAL_SEND) {
  // envio real, curto e somente leitura (2 turnos) no workspace de teste
  console.log('PATCH limites', (await call('PATCH', '/v1/rooms/' + encodeURIComponent(id), { settings: { maxRounds: 1, maxTotalTurns: 2, maxCharsPerTurn: 300 } })).status);
  await page.getByRole('textbox', { name: 'Mensagem para a sala' }).fill('Responda em uma frase curta: qual o seu nome e provedor? Não use ferramentas.');
  await page.getByLabel('Enviar para a sala').click();
  await page.waitForSelector('.rmsg', { timeout: 120000 });
  await page.screenshot({ path: `${out}/real-room-first.png` });
  await page.waitForSelector('.bar-sub >> text=Aguardando', { timeout: 180000 }).catch(() => console.log('não voltou a Aguardando'));
  const d2 = await call('GET', '/v1/rooms/' + encodeURIComponent(id));
  console.log('estado', d2.body.state, 'turnos', d2.body.usage.turns, d2.body.messages.map((m) => m.speaker.kind + ':' + (m.speaker.name ?? '') + ':' + m.text.slice(0, 80)));
  await page.screenshot({ path: `${out}/real-room-done.png` });
}
console.log(errors.length ? 'ERROS:\n' + [...new Set(errors)].join('\n') : 'sem erros');
await browser.close();
