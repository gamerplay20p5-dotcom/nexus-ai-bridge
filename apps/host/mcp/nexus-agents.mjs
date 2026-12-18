// Servidor MCP (stdio) "nexus_agents": deixa uma IA consultar outras IAs instaladas no PC através do host Nexus.
// Env: NEXUS_URL (padrão http://127.0.0.1:4477) e NEXUS_TOKEN (token efêmero do turno, minado pelo host).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const BASE = (process.env.NEXUS_URL || 'http://127.0.0.1:4477').replace(/\/+$/, '');
const TOKEN = process.env.NEXUS_TOKEN || '';

async function call(method, path, body, timeoutMs) {
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, 'X-Nexus-Client': 'local', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error?.message || `HTTP ${res.status}`);
  return json;
}
const asText = (text, isError = false) => ({ content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) });

const server = new McpServer({ name: 'nexus_agents', version: '0.1.0' });

server.registerTool('listar_ias', {
  description: 'Lista as IAs instaladas neste PC (codex, claude, antigravity) que podem ser consultadas com consultar_ia.',
  inputSchema: {},
}, async () => {
  try { return asText(JSON.stringify(await call('GET', '/v1/internal/ias', undefined, 30_000), null, 2)); }
  catch (e) { return asText(`Erro: ${e.message}`, true); }
});

server.registerTool('consultar_ia', {
  description: 'Pergunta algo a outra IA instalada neste PC e devolve a resposta (somente leitura por padrão). Use para uma segunda opinião; não use em loop.',
  inputSchema: {
    provider: z.enum(['codex', 'claude', 'antigravity']).describe('IA a consultar'),
    pergunta: z.string().min(1).describe('Pergunta completa e autocontida'),
    permitir_escrita: z.boolean().optional().describe('Permite que a outra IA edite arquivos (só funciona se o usuário liberou o nível "all")'),
  },
}, async ({ provider, pergunta, permitir_escrita }) => {
  try {
    const r = await call('POST', '/v1/internal/delegate', { provider, pergunta, permitir_escrita }, 11 * 60_000);
    return asText(r.text, !r.ok);
  } catch (e) { return asText(`Erro: ${e.message}`, true); }
});

await server.connect(new StdioServerTransport());
