// Teste REAL sem custo de tokens: `codex login --device-auth` em CODEX_HOME vazio -> captura URL+código -> cancela.
import { homedir } from 'node:os';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { createAdapter } from '../src/index.ts';
const HOME = homedir() + '\\NexusTestWorkspace\\.codex-home-login-test'; // fora do %TEMP% (o codex recusa)
rmSync(HOME, { recursive: true, force: true }); mkdirSync(HOME, { recursive: true });
let f = 0; const ok = (n: string, c: unknown, x = '') => { if (!c) f++; console.log(`  ${c ? 'OK  ' : 'FAIL'} ${n}${x ? ' - ' + x : ''}`); };
const a = createAdapter({ profileId: 'teste', env: { CODEX_HOME: HOME }, allowedRoots: [homedir() + '\\NexusTestWorkspace'] });
try {
  const info = await a.accountInfo!();
  ok('app-server inicia com CODEX_HOME vazio; não logado', info.loggedIn === false, JSON.stringify(info));
  const q = await a.quota();
  ok('quota sem login não quebra', q.source === 'unknown' || q.source === 'provider', q.source);
  const lg = await a.beginLogin!();
  const s: any = lg.state;
  console.log('   url:', s.verificationUrl, '| código:', s.userCode ? s.userCode.replace(/[A-Z0-9]/g, '*') : s.userCode, '| expira em', Math.round((s.expiresAt - Date.now()) / 60000), 'min');
  ok('state pending', s.state === 'pending');
  ok('URL de verificação https', /^https:\/\//.test(s.verificationUrl ?? ''));
  ok('código do usuário extraído', /^[A-Z0-9]{3,8}(-[A-Z0-9]{3,8})+$/.test(s.userCode ?? ''));
  lg.cancel();
  const fin = await lg.done;
  ok('cancel => canceled', fin.state === 'canceled', fin.state);
  ok('nenhum auth.json criado', !existsSync(HOME + '\\auth.json'));
} finally {
  await a.shutdown();
  await new Promise((r) => setTimeout(r, 1500));
  try { rmSync(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { console.log('   (aviso: não foi possível apagar', HOME, ')'); }
}
console.log(f ? `\n${f} FALHA(S)` : '\nOK');
process.exit(f ? 1 : 0);
