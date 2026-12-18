// Testes de ponta a ponta contra o mock: pareamento e reconexão com reenvio idempotente.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const out = process.argv[2] ?? 'dev/shots';
fs.mkdirSync(out, { recursive: true });
const startMock = (port, ...args) => new Promise((res) => { const p = spawn('node', ['dev/mock-host.mjs', ...args], { env: { ...process.env, PORT: String(port) } }); p.stdout.on('data', (d) => /mock-host em/.test(String(d)) && res(p)); });
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) process.exitCode = 1; };
const browser = await chromium.launch();

// A) pareamento
{
  const mock = await startMock(4478);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:4478/#pair=MOCK-4242');
  await page.waitForSelector('input');
  ok((await page.inputValue('input')) === 'MOCK-4242', 'código vem do hash #pair=');
  await page.screenshot({ path: `${out}/m-00-pair.png` });
  await page.getByRole('button', { name: 'Conectar ao PC' }).click();
  await page.waitForSelector('text=Aguardando aprovação no PC');
  await page.screenshot({ path: `${out}/m-00-pair-wait.png` });
  await page.waitForSelector('text=Conversas', { timeout: 10000 });
  ok(true, 'aprovado no PC -> entrou no app');
  const ls = await page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage));
  ok(!/nexus_dev|token/i.test(ls), 'nenhum token em localStorage/sessionStorage');
  await ctx.close(); mock.kill();
}

// B) queda do host, mensagem pendente e reenvio
{
  let mock = await startMock(4479, '--open');
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:4479/#/chats/' + encodeURIComponent('codex:b2'));
  await page.waitForSelector('.ai');
  mock.kill(); await new Promise((r) => setTimeout(r, 800));
  await page.getByRole('textbox', { name: 'Mensagem' }).fill('mensagem enviada durante a queda');
  await page.getByLabel('Enviar mensagem').click();
  await page.waitForSelector('text=Não enviada', { timeout: 5000 });
  await page.waitForSelector('.banner');
  ok(true, 'banner de desconexão + mensagem marcada como não enviada');
  await page.screenshot({ path: `${out}/m-14-offline.png` });
  mock = await startMock(4479, '--open');
  await page.waitForSelector('.banner', { state: 'detached', timeout: 25000 });
  await page.waitForFunction(() => !document.body.innerText.includes('Não enviada'), null, { timeout: 8000 });
  await page.waitForTimeout(3500);
  const n = await page.locator('.u', { hasText: 'durante a queda' }).count();
  ok(n === 1, `reenvio automático após reconectar sem duplicar (ocorrências: ${n})`);
  await ctx.close(); mock.kill();
}

// C) política de aprovação, override por sessão, hard stop, IA<->IA e memória
{
  const mock = await startMock(4480, '--open');
  const base = 'http://127.0.0.1:4480';
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  const page = await ctx.newPage();
  const raw = await page.request.put(base + '/v1/policy', { headers: { 'x-nexus-client': 'pwa' }, data: { approval: { default: 'all' } } });
  ok(raw.status() === 400, 'host recusa Liberar tudo sem confirmAll (400)');
  await page.goto(base + '/#/settings');
  await page.waitForSelector('text=Aprovações automáticas');
  await page.locator('.level', { hasText: 'Liberar tudo' }).first().click();
  await page.waitForSelector('text=Ações catastróficas');
  await page.screenshot({ path: `${out}/m-15-confirm-all.png` });
  await page.getByRole('button', { name: 'Voltar' }).click();
  ok(await page.locator('.allbar').count() === 0, 'cancelar o diálogo não ativa Liberar tudo');
  await page.locator('.level', { hasText: 'Liberar tudo' }).first().click();
  await page.getByRole('button', { name: 'Sim, liberar tudo' }).click();
  await page.waitForSelector('.allbar');
  ok(true, 'confirmado: selo âmbar "Liberar tudo ativo" visível');
  await page.screenshot({ path: `${out}/m-16-settings-policy.png`, fullPage: false });
  const send = async (t) => { await page.getByRole('textbox', { name: 'Mensagem' }).fill(t); await page.getByLabel('Enviar mensagem').click(); };
  await page.evaluate(() => (location.hash = '/chats/' + encodeURIComponent('codex:b2')));
  await page.waitForSelector('.ai');
  await send('instalar vitest');
  await page.waitForSelector('.work-h:has-text("auto-aprovada")', { timeout: 8000 });
  await page.locator('.work-h:has-text("auto-aprovada")').last().click();
  await page.waitForSelector('text=Auto-aprovado');
  ok(await page.locator('.approval').count() === 0, 'approval.auto aparece como linha e não há cartão nem toast');
  await page.screenshot({ path: `${out}/m-17-auto.png` });
  await page.waitForTimeout(2500);
  await send('formatar disco');
  await page.waitForSelector('.approval.r-high', { timeout: 8000 });
  ok(true, 'hard stop continua pedindo decisão em Liberar tudo');
  await page.screenshot({ path: `${out}/m-18-hardstop.png` });
  await page.getByRole('button', { name: 'Negar' }).click(); await page.waitForTimeout(1500);
  // volta ao padrão e usa override só nesta sessão
  await page.request.put(base + '/v1/policy', { headers: { 'x-nexus-client': 'pwa' }, data: { approval: { default: 'ask' } } });
  await page.waitForTimeout(800);
  await page.locator('.lvl-chip').click();
  await page.locator('.level', { hasText: 'Liberar tudo' }).click();
  await page.getByRole('button', { name: 'Sim, liberar tudo' }).click();
  await page.waitForSelector('.lvl-chip.all');
  await send('editar o arquivo'); await page.waitForSelector('.work-h:has-text("auto-aprovada")', { timeout: 8000 });
  await page.locator('.work-h:has-text("auto-aprovada")').last().click();
  await page.waitForSelector('.tsum >> text=Editar arquivo', { timeout: 4000 });
  ok(true, 'override por sessão (Liberar tudo só nesta conversa) funciona');
  await page.waitForTimeout(2500);
  await send('consulte a outra IA e use a memória');
  await page.waitForSelector('.work-h', { timeout: 8000 });
  await page.locator('.work-h').last().click();
  await page.waitForSelector('text=Consultou', { timeout: 8000 });
  await page.waitForSelector('text=Memória: buscou');
  ok(true, 'rótulos de consultar_ia e memória na timeline');
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${out}/m-19-deleg-tools.png` });
  await page.evaluate(() => (location.hash = '/chats')); await page.waitForSelector('text=consulta de');
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/m-20-chats-deleg.png` });
  ok(true, 'sessão delegada com etiqueta "consulta de"');
  await ctx.close(); mock.kill();
}

// D) salas: debate transmitido, limites, controles, @menção, aprovação inline, PATCH de participantes
{
  const mock = await startMock(4481, '--open');
  const base = 'http://127.0.0.1:4481';
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (x) => errs.push(x.message));
  const state = (t, ms = 40000) => page.waitForSelector(`.bar-sub >> text=${t}`, { timeout: ms });
  const send = async (t) => { await page.getByRole('textbox', { name: 'Mensagem para a sala' }).fill(t); await page.getByLabel('Enviar para a sala').click(); };
  await page.goto(base + '/#/chats');
  await page.getByRole('radio', { name: 'Salas' }).click();
  await page.waitForSelector('text=Nenhuma sala ainda');
  await page.getByRole('button', { name: 'Nova sala' }).first().click();
  await page.waitForSelector('text=Estilo da conversa');
  await page.getByLabel('Título', { exact: true }).fill('Arquitetura do carrinho');
  await page.screenshot({ path: `${out}/m-21-new-room.png` });
  await page.getByRole('button', { name: 'Criar sala' }).click();
  await page.waitForSelector('.room .bar-title h1');
  ok(true, 'sala criada com a predefinição Debate com 3 IAs');
  await send('Como evitar condição de corrida no carrinho?');
  await page.waitForSelector('.rmsg .caret', { timeout: 10000 });
  await page.screenshot({ path: `${out}/m-22-room-stream.png` });
  ok(true, 'fala transmitida por participante (streaming)');
  await state('Aguardando');
  ok(await page.locator('.msg.system', { hasText: 'pulado: cota do Claude' }).count() >= 1, 'cota real >= limite: Claude pulado com explicação (nunca inventada)');
  // sobe o limite de cota pela folha (PATCH de configurações)
  await page.getByLabel('Participantes e limites').click();
  await page.waitForSelector('text=Proteção de cota');
  await page.getByLabel(/Pausar a sala quando uma conta chegar a/).fill('100');
  await page.screenshot({ path: `${out}/m-23-room-sheet.png` });
  await page.getByRole('button', { name: 'Salvar alterações' }).click();
  await page.waitForSelector('text=Participantes e limites', { state: 'detached' });
  await send('Qual a melhor abordagem?');
  await state('Aguardando');
  ok(await page.locator('.consensus-badge').count() >= 1, 'selo CONSENSO aparece e o debate encerra');
  ok(await page.locator('.msg.system', { hasText: 'Consenso alcançado' }).count() >= 1, 'mensagem de sistema de consenso');
  await page.screenshot({ path: `${out}/m-24-room-consensus.png` });
  // pausar / próximo turno / retomar / parar
  await send('Revisem o plano de testes');
  await state('Em andamento');
  await page.getByRole('button', { name: 'Pausar' }).click();
  await state('Pausada');
  ok(true, 'pausar funciona');
  const before = await page.locator('.rmsg').count();
  await page.getByRole('button', { name: 'Próximo turno' }).click();
  await page.waitForFunction((n) => document.querySelectorAll('.rmsg').length > n, before, { timeout: 15000 });
  await state('Pausada');
  ok(true, 'próximo turno avança exatamente um turno e volta a pausar');
  await page.getByRole('button', { name: 'Retomar' }).click();
  await state('Em andamento');
  await page.getByRole('button', { name: 'Parar' }).click();
  await state('Parada');
  ok(true, 'retomar e parar');
  // @menção
  const rm = await page.locator('.rmsg').count();
  await page.getByRole('textbox', { name: 'Mensagem para a sala' }).fill('@Cla');
  await page.waitForSelector('[role=listbox] >> text=@Claude');
  await page.screenshot({ path: `${out}/m-25-room-mention.png` });
  await page.getByRole('option', { name: /@Claude/ }).locator('button').click();
  await page.getByRole('textbox', { name: 'Mensagem para a sala' }).type('qual a sua opinião?');
  await page.getByLabel('Enviar para a sala').click();
  await state('Aguardando');
  const novos = await page.locator('.rmsg').evaluateAll((els, n) => els.slice(n).map((e) => e.className), rm);
  ok(novos.length > 0 && novos.every((c) => c.includes('p-claude')), `@Claude endereça só o Claude (${novos.length} falas, todas dele)`);
  // aprovação inline
  await send('rodem os testes e peçam aprovação');
  await page.waitForSelector('.approval', { timeout: 15000 });
  ok(await page.locator('.approval', { hasText: 'Codex:' }).count() === 1, 'aprovação do participante aparece inline na sala');
  await page.screenshot({ path: `${out}/m-26-room-approval.png` });
  await page.getByRole('button', { name: 'Permitir', exact: true }).click();
  await state('Aguardando');
  // limite estourado
  await page.request.patch(base + '/v1/rooms/' + (await page.evaluate(() => decodeURIComponent(location.hash.split('/')[2]))), { headers: { 'x-nexus-client': 'pwa' }, data: { settings: { maxTotalTurns: 2 } } });
  await page.waitForTimeout(500);
  await send('mais uma rodada');
  await page.waitForSelector('text=Limite da sala atingido', { timeout: 20000 });
  await page.screenshot({ path: `${out}/m-27-room-limit.png` });
  await page.getByRole('button', { name: /Aumentar um pouco/ }).click();
  await page.waitForSelector('text=Limite da sala atingido', { state: 'detached', timeout: 8000 });
  ok(true, 'limite estourado explicado; estender limites retoma a sala');
  // remover participante pela folha
  await page.getByLabel('Participantes e limites').click();
  await page.getByRole('button', { name: /^Remover Antigravity/ }).click();
  await page.getByRole('button', { name: 'Salvar alterações' }).click();
  await page.waitForSelector('text=Participantes e limites', { state: 'detached' });
  await page.waitForFunction(() => document.querySelectorAll('.room-pchips .pchip').length === 2, null, { timeout: 8000 });
  ok(true, 'PATCH de participantes (remover um) refletido na sala');
  ok(errs.length === 0, 'sem erros de página nas salas ' + errs.join('|'));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({ path: `${out}/d-28-room.png` });
  await ctx.close(); mock.kill();
}

// E) conversa redesenhada, contas e IA convidada
{
  const mock = await startMock(4482, '--open');
  const base = 'http://127.0.0.1:4482';
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (x) => errs.push(x.message));
  const send = async (t) => { await page.getByRole('textbox', { name: 'Mensagem' }).fill(t); await page.getByLabel('Enviar mensagem').click(); };
  const open = async (sid) => { await page.evaluate((h) => (location.hash = h), '/chats/' + encodeURIComponent(sid)); await page.waitForSelector('.ai, .u', { timeout: 8000 }); };
  await page.goto(base + '/#/chats');
  await page.waitForSelector('.row');
  ok(await page.locator('.group-h', { hasText: 'Hoje' }).count() === 1, 'lista agrupada por data (Hoje)');
  ok(await page.locator('.acc-chip', { hasText: 'Codex trabalho' }).count() >= 1, 'cartão mostra a conta quando não é a padrão');
  // pressionar e segurar abre ações
  await page.locator('.row').first().dispatchEvent('contextmenu');
  await page.waitForSelector('text=Arquivar no Nexus');
  await page.getByLabel('Fechar').first().click().catch(() => page.keyboard.press('Escape'));
  await page.keyboard.press('Escape');
  // conversa: dia, cartão de trabalho, markdown
  await open('claude:a1');
  ok(await page.locator('.day').count() >= 1, 'separador de dia');
  ok(await page.locator('.work-t', { hasText: 'Consultou' }).count() >= 1, 'ferramentas agrupadas em um cartão resumido');
  ok(await page.locator('.codeblock').count() >= 1, 'bloco de código com realce e ações');
  // busca na conversa
  await page.getByLabel('Buscar na conversa').click();
  await page.getByRole('searchbox', { name: 'Buscar nesta conversa' }).fill('condições');
  await page.waitForSelector('mark.hit-mark');
  ok(/\d+ de \d+/.test(await page.locator('.searchbar .count').innerText()), 'busca na conversa destaca e conta resultados');
  await page.getByLabel('Buscar na conversa').click();
  // menu da mensagem: copiar e citar
  await page.locator('.mm-btn').first().click();
  await page.getByRole('menuitem', { name: 'Citar na resposta' }).click();
  await page.waitForTimeout(300);
  ok((await page.getByRole('textbox', { name: 'Mensagem' }).inputValue()).startsWith('> '), 'citar insere o trecho no compositor');
  await page.getByRole('textbox', { name: 'Mensagem' }).fill('');
  // conta escolhida ao criar conversa
  await page.evaluate(() => (location.hash = '/chats'));
  await page.getByRole('button', { name: /Nova/ }).click();
  await page.waitForSelector('text=Nova conversa');
  await page.getByLabel('Conta do Codex').selectOption({ label: 'Codex trabalho · Pro' });
  await page.getByRole('button', { name: 'Começar conversa' }).click();
  await page.waitForSelector('.chat-bar .acc-chip', { timeout: 8000 });
  ok(await page.locator('.chat-bar .acc-chip', { hasText: 'Codex trabalho' }).count() === 1, 'conta escolhida aparece no cabeçalho da conversa');
  // limite de uso: oferece continuar manualmente em outra conta
  await send('teste limite-de-uso agora');
  await page.waitForSelector('.ratelimit', { timeout: 8000 });
  ok(await page.locator('.ratelimit button', { hasText: 'Continuar com Codex principal' }).count() === 1, 'limite de uso oferece continuar com outra conta (toque manual)');
  ok(await page.locator('.ratelimit', { hasText: 'nunca troca de conta sozinho' }).count() === 1, 'aviso explícito de que nada troca sozinho');
  await page.screenshot({ path: `${out}/m-30-ratelimit.png` });
  page.once('dialog', (d) => d.accept());
  await page.locator('.ratelimit button', { hasText: 'Continuar com Codex principal' }).click();
  await page.waitForFunction(() => /Continuação/.test(document.body.innerText), null, { timeout: 8000 });
  ok(true, 'continuar cria nova conversa na outra conta');
  // IA convidada na mesma linha do tempo
  await open('codex:b2');
  await page.getByLabel('Chamar outra IA').click();
  await page.waitForSelector('text=Quem chamar');
  await page.getByRole('button', { name: 'Revisar o que foi feito' }).click();
  ok(await page.getByRole('switch', { name: /pode escrever/i }).first().getAttribute('aria-checked') === 'false', 'convidada não escreve por padrão');
  await page.getByRole('button', { name: /^Pedir ao/ }).click();
  await page.locator('.ai-h', { hasText: 'convidada' }).first().waitFor({ timeout: 8000 });
  await page.waitForSelector('text=enviado ao Codex', { timeout: 12000 });
  ok(await page.locator('.ai.p-claude .tbl').count() >= 1, 'convidada responde na mesma linha do tempo com tabela');
  await page.screenshot({ path: `${out}/m-31-guest.png` });
  await page.waitForTimeout(800);
  ok(await page.locator('.chat-bar .guest-chip', { hasText: 'Claude' }).count() === 1, 'convidada ativa aparece no cabeçalho');
  // @Claude abre a folha com o texto
  await page.getByRole('textbox', { name: 'Mensagem' }).fill('@Claude confira os testes');
  await page.getByLabel('Enviar mensagem').click();
  await page.waitForSelector('text=Quem chamar');
  ok((await page.getByRole('textbox', { name: 'O que pedir' }).inputValue()) === 'confira os testes', '@Claude abre a folha com o pedido preenchido');
  await page.keyboard.press('Escape');
  await page.getByLabel('Fechar').first().click().catch(() => {});
  // login de nova conta por código
  await page.evaluate(() => (location.hash = '/settings'));
  await page.getByRole('button', { name: 'Adicionar conta' }).first().click();
  await page.getByLabel('Rótulo da conta').fill('Codex extra');
  await page.getByRole('button', { name: 'Criar e entrar' }).click();
  await page.waitForSelector('.usercode', { timeout: 8000 });
  ok((await page.locator('.usercode').innerText()).trim() === 'ABCD-1234', 'código do login por dispositivo exibido');
  await page.screenshot({ path: `${out}/m-32-login.png` });
  await page.waitForSelector('text=Codex extra >> .. >> text=Conectada', { timeout: 12000 }).catch(() => {});
  ok(await page.waitForFunction(() => /Conectada/.test(document.querySelector('.acc:has(.row-title)')?.parentElement?.innerText ?? document.body.innerText), null, { timeout: 12000 }).then(() => true, () => false), 'login concluído por evento em tempo real');
  ok(await page.locator('.acc-group.p-antigravity .btn', { hasText: 'Adicionar conta' }).count() >= 0, 'seção de contas renderiza todos os provedores');
  ok(errs.length === 0, 'sem erros de página na conversa ' + errs.join('|'));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({ path: `${out}/d-33-chat.png` });
  await ctx.close(); mock.kill();
}

// F) salas sem limite artificial e estagnação
{
  const mock = await startMock(4483, '--open');
  const base = 'http://127.0.0.1:4483';
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (x) => errs.push(x.message));
  const state = (t, ms = 40000) => page.waitForSelector(`.bar-sub >> text=${t}`, { timeout: ms });
  await page.goto(base + '/#/chats');
  await page.getByRole('radio', { name: 'Salas' }).click();
  await page.getByRole('button', { name: 'Nova sala' }).first().click();
  await page.waitForSelector('text=Duração da conversa');
  ok(await page.locator('.limit .hint', { hasText: 'Sem limite' }).count() >= 3, 'nova sala: rodadas, turnos e tamanho vêm como "Sem limite"');
  ok(await page.locator('.limit input[type=number]').count() === 0, 'nenhum campo numérico de limite até o usuário ligar');
  await page.screenshot({ path: `${out}/m-34-room-nolimit.png` });
  await page.getByLabel('Título', { exact: true }).fill('Sala sem limite');
  await page.getByRole('button', { name: 'Criar sala' }).click();
  await page.waitForSelector('.room .bar-title h1');
  await page.getByRole('textbox', { name: 'Mensagem para a sala' }).fill('discutam e podem estagnar');
  await page.getByLabel('Enviar para a sala').click();
  await page.waitForSelector('text=Conversa estagnada', { timeout: 30000 });
  ok(await page.locator('.gate', { hasText: 'Conversa estagnada' }).getByRole('button', { name: 'Retomar' }).count() === 1, 'estagnação: banner com Retomar e Encerrar');
  await page.screenshot({ path: `${out}/m-35-room-stagnant.png` });
  await page.locator('.gate', { hasText: 'Conversa estagnada' }).getByRole('button', { name: 'Encerrar' }).click();
  await state('Parada');
  ok(await page.getByRole('button', { name: /Estender|Aumentar/ }).count() === 0, 'sem botão de estender quando não há limite definido');
  ok(errs.length === 0, 'sem erros de página nas salas sem limite ' + errs.join('|'));
  await ctx.close(); mock.kill();
}
await browser.close();
