import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8', '.webp': 'image/webp',
};

const STATUS_PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nexus Host</title>
<body style="font-family:system-ui;background:#0b0d12;color:#e6e8ee;padding:24px"><h1>Nexus Host</h1>
<p>O host está no ar, mas o PWA ainda não foi compilado (<code>apps/mobile-web/dist</code> não existe).</p>
<p>Status: <a style="color:#7aa2ff" href="/v1/health">/v1/health</a></p></body>`;

/** Serve o PWA com fallback SPA. A pasta é verificada a cada requisição (dist pode surgir depois). */
export function serveStatic(distDir: string) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> => {
    const path = decodeURIComponent((req.url.split('?')[0] ?? '/'));
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply.code(404).send({ error: { code: 'not_found', message: 'Rota inexistente.' } });
    if (path.startsWith('/v1/')) return reply.code(404).send({ error: { code: 'not_found', message: 'Rota inexistente.' } });
    if (!existsSync(join(distDir, 'index.html'))) return reply.type('text/html; charset=utf-8').send(STATUS_PAGE);
    const rel = normalize(path).replace(/^([/\\])+/, '');
    let file = join(distDir, rel);
    if (!(file === distDir || file.startsWith(distDir + sep))) file = join(distDir, 'index.html');
    let isIndex = false;
    try {
      const st = statSync(file);
      if (st.isDirectory()) { file = join(file, 'index.html'); isIndex = true; }
    } catch {
      // arquivo inexistente: rotas SPA caem no index; assets com extensão dão 404
      if (extname(path) && !path.endsWith('.html')) return reply.code(404).send({ error: { code: 'not_found', message: 'Arquivo inexistente.' } });
      file = join(distDir, 'index.html');
      isIndex = true;
    }
    if (!existsSync(file)) return reply.code(404).send({ error: { code: 'not_found', message: 'Arquivo inexistente.' } });
    const ext = extname(file).toLowerCase();
    const noCache = isIndex || ext === '.html' || /(^|[\\/])(sw|service-worker)\.js$/.test(file) || ext === '.webmanifest';
    reply.header('Cache-Control', noCache ? 'no-cache' : 'public, max-age=3600');
    reply.type(MIME[ext] ?? 'application/octet-stream');
    return reply.send(createReadStream(file));
  };
}
