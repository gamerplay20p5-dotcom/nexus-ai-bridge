// Servidor MCP stdio mínimo (JSON-RPC cru, NDJSON) para testes: ferramenta `echo`.
import { createInterface } from 'node:readline';
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return; // notificações
  if (m.method === 'initialize') {
    return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'nexus-echo', version: '0.0.1' } } });
  }
  if (m.method === 'tools/list') {
    return send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'echo', description: 'Devolve o texto recebido com prefixo ECHO:', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } });
  }
  if (m.method === 'tools/call') {
    const t = String(m.params?.arguments?.text ?? '');
    return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `ECHO:${t}` }] } });
  }
  send({ jsonrpc: '2.0', id: m.id, result: {} });
});
