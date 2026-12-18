// codex.js falso para testes unitários (sem rede, sem tokens). Comportamento pela linha de comando.
import { createInterface } from 'node:readline';
import { existsSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
const home = process.env.CODEX_HOME ?? '';
const marker = join(home, 'loggedin');
const [a, b] = process.argv.slice(2);
if (a === 'app-server') {
  const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  createInterface({ input: process.stdin }).on('line', (l) => {
    const m = JSON.parse(l); if (m.id === undefined) return;
    const R = (result) => send({ jsonrpc: '2.0', id: m.id, result });
    if (m.method === 'initialize') return R({ userAgent: 'nexus/9.9.9 (fake)', codexHome: home });
    if (m.method === 'account/read') return R({ account: existsSync(marker) ? { type: 'chatgpt', email: `home=${home}`, planType: 'plus', workspaceName: null } : null, userId: null, requiresOpenaiAuth: !existsSync(marker) });
    if (m.method === 'thread/start') return R({ thread: { id: 'fake-thread-1' }, model: 'fake' });
    if (m.method === 'thread/list') return R({ data: [{ id: 't1', cwd: home, preview: 'olá', updatedAt: 1, createdAt: 1 }], nextCursor: null });
    if (m.method === 'model/list' || m.method === 'skills/list') return R({ data: [], nextCursor: null });
    R({});
  });
} else if (a === 'login' && b === '--device-auth') {
  process.stdout.write('Welcome to Codex [v\u001b[90m0.0.0\u001b[0m]\n\nFollow these steps:\n\n1. Open this link\n   \u001b[94mhttps://auth.example.test/codex/device\u001b[0m\n\n2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94mABCD-12345\u001b[0m\n\n');
  if (process.env.FAKE_LOGIN_FINISH) setTimeout(() => { writeFileSync(marker, '1'); process.exit(0); }, 300);
  else setInterval(() => {}, 1000);
} else if (a === 'login' && b === 'status') {
  if (existsSync(marker)) { console.log('Logged in using ChatGPT'); process.exit(0); }
  console.log('Not logged in'); process.exit(1);
} else if (a === 'logout') {
  rmSync(marker, { force: true }); console.log('Logged out');
}
