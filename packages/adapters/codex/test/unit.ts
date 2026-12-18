// Testes unitários SEM custo de tokens: CLI/app-server falsos (test/fake-codex.mjs). Uso: node test/unit.ts
import { mkdtempSync, mkdirSync, existsSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAdapter, parseDeviceAuth, sanitizeConfigToml } from '../src/index.ts';

const FAKE = join(import.meta.dirname, 'fake-codex.mjs');
let failures = 0;
const ok = (n: string, c: unknown, x = '') => { if (!c) failures++; console.log(`  ${c ? 'OK  ' : 'FAIL'} ${n}${x ? ' - ' + x : ''}`); };
const base = mkdtempSync(join(tmpdir(), 'nx-unit-'));
const home = (n: string) => { const d = join(base, n); mkdirSync(d, { recursive: true }); return d; };

console.log('== parseDeviceAuth');
const d = parseDeviceAuth('x\u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n2. code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94m68TI-C90G5\u001b[0m\n');
ok('url + código + expiração', d.url === 'https://auth.openai.com/codex/device' && d.code === '68TI-C90G5' && d.expiresMin === 15, JSON.stringify({ ...d, code: '***' }));
ok('sem código => undefined', parseDeviceAuth('só texto').code === undefined);

console.log('== isolamento de env entre duas instâncias + profileId');
const hA = home('A'), hB = home('B');
const A = createAdapter({ profileId: 'A', env: { CODEX_HOME: hA }, codexJsPath: FAKE, allowedRoots: [base] });
const B = createAdapter({ profileId: 'B', env: { CODEX_HOME: hB }, codexJsPath: FAKE, allowedRoots: [base] });
writeFileSync(join(hB, 'loggedin'), '1');
const ia = await A.accountInfo!(), ib = await B.accountInfo!();
ok('A (sem login) loggedIn=false', ia.loggedIn === false);
ok('B logada, vê o próprio CODEX_HOME', ib.loggedIn === true && ib.email === `home=${hB}` && ib.plan === 'plus');
const sa = await A.listSessions(), sb = await B.listSessions();
ok('sessões com profileId da instância', sa[0].profileId === 'A' && sb[0].profileId === 'B' && sa[0].cwd === hA && sb[0].cwd === hB);
const st = await B.start({ cwd: hB, mode: 'read-only' });
ok('start devolve ref.profileId', st.ref.profileId === 'B' && st.ref.externalId === 'fake-thread-1');

console.log('== login: cancelamento');
const lg = await A.beginLogin!();
ok('pending com URL e código', lg.state.state === 'pending' && lg.state.verificationUrl.startsWith('https://') && lg.state.userCode === 'ABCD-12345' && lg.state.expiresAt > Date.now());
lg.cancel();
const fin = await lg.done;
ok('cancel() => done=canceled', fin.state === 'canceled', fin.state);
ok('cancelar A não afetou B', (await B.accountInfo!()).loggedIn === true);

console.log('== login: conclusão confirmada por `login status`');
process.env.FAKE_LOGIN_FINISH = '1';
const lg2 = await A.beginLogin!();
delete process.env.FAKE_LOGIN_FINISH;
const fin2 = await lg2.done;
ok('done=completed', fin2.state === 'completed', fin2.state);
ok('A agora logada (app-server reiniciado)', (await A.accountInfo!()).loggedIn === true);

console.log('== logout');
await A.logout!();
ok('A deslogada após logout', (await A.accountInfo!()).loggedIn === false);
ok('B continua logada', (await B.accountInfo!()).loggedIn === true);

console.log('== seedConfigFrom / sanitize');
const san = sanitizeConfigToml('model = "x"\napi_key = "SEGREDO"\n[mcp_servers.m]\ncommand = "c"\n[mcp_servers.m.env]\nTOKEN = "SEGREDO"\n[agents]\nenabled = true\n');
ok('remove segredos e tabelas env, mantém o resto', !/SEGREDO/.test(san) && /model = "x"/.test(san) && /command = "c"/.test(san) && /enabled = true/.test(san));
const src = join(base, 'seed.toml'); writeFileSync(src, 'model = "m"\nauth_token = "SEGREDO"\n');
const hC = home('C');
const C = createAdapter({ profileId: 'C', env: { CODEX_HOME: hC }, codexJsPath: FAKE, seedConfigFrom: src });
await C.accountInfo!();
const seeded = readFileSync(join(hC, 'config.toml'), 'utf8');
ok('config copiado sem credenciais', /model = "m"/.test(seeded) && !/SEGREDO/.test(seeded));

await Promise.all([A.shutdown(), B.shutdown(), C.shutdown()]);
rmSync(base, { recursive: true, force: true });
console.log(failures ? `\n${failures} FALHA(S)` : '\nTODOS OS TESTES UNITÁRIOS PASSARAM');
process.exit(failures ? 1 : 0);
