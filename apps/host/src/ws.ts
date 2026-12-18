import type { FastifyInstance } from 'fastify';
import type { WsEnvelope } from '../../../packages/contracts/src/index.ts';
import type { Ctx } from './ctx.ts';
import { GLOBAL_TYPES } from './events.ts';

type Sock = {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  on(ev: string, fn: (...a: any[]) => void): void;
  bufferedAmount: number;
  readyState: number;
};

export function registerWs(app: FastifyInstance, ctx: Ctx): { sockets: Map<string, Set<Sock>>; count: () => number } {
  const sockets = new Map<string, Set<Sock>>();
  const count = () => { let n = 0; for (const s of sockets.values()) n += s.size; return n; };

  app.get('/v1/events', { websocket: true }, (socket: Sock, req) => {
    const device = (req as unknown as { device: { id: string } }).device;
    const q = req.query as { after?: string };
    const after = Math.max(0, parseInt(q.after ?? '0', 10) || 0);
    const subs = new Set<string>();
    const roomSubs = new Set<string>();
    let alive = true;
    let lastRx = Date.now();

    const send = (obj: unknown): boolean => {
      if (socket.readyState !== 1) return false;
      if (socket.bufferedAmount > 4 * 1024 * 1024) { socket.close(1013, 'lento demais'); return false; }
      socket.send(JSON.stringify(obj));
      return true;
    };

    let set = sockets.get(device.id);
    if (!set) { set = new Set(); sockets.set(device.id, set); }
    set.add(socket);

    const live = (env: WsEnvelope) => {
      if (GLOBAL_TYPES.has(env.event.type) || (env.sessionId && subs.has(env.sessionId)) || (env.roomId && roomSubs.has(env.roomId))) send(env);
    };

    // hello + replay + listener: tudo síncrono, sem intercalar eventos novos.
    send({ type: 'hello', lastSeq: ctx.bus.lastSeq() });
    if (ctx.bus.isGap(after)) send({ type: 'gap', firstSeq: ctx.bus.firstSeq() });
    else for (const env of ctx.bus.replay(after, { globalOnly: true })) send(env);
    ctx.bus.listeners.add(live);

    const ping = setInterval(() => {
      if (!alive) return;
      if (Date.now() - lastRx > 65_000) { socket.terminate(); return; }
      send({ type: 'ping', t: Date.now() });
    }, 20_000);

    socket.on('message', (raw: Buffer) => {
      lastRx = Date.now();
      let m: { type?: string; sessionId?: string; roomId?: string; after?: number };
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.type === 'subscribe' && typeof m.sessionId === 'string') {
        if (subs.size >= 50) return;
        const from = typeof m.after === 'number' ? m.after : after;
        if (!subs.has(m.sessionId)) {
          if (!ctx.bus.isGap(from)) {
            for (const env of ctx.bus.replay(from, { sessionId: m.sessionId })) if (!GLOBAL_TYPES.has(env.event.type)) send(env);
          }
          subs.add(m.sessionId);
        }
      } else if (m.type === 'subscribe' && typeof (m as { roomId?: string }).roomId === 'string') {
        const rid = (m as { roomId: string }).roomId;
        if (roomSubs.size >= 50) return;
        const from = typeof m.after === 'number' ? m.after : after;
        if (!roomSubs.has(rid)) {
          if (!ctx.bus.isGap(from)) {
            for (const env of ctx.bus.replay(from, { roomId: rid })) if (!GLOBAL_TYPES.has(env.event.type)) send(env);
          }
          roomSubs.add(rid);
        }
      } else if (m.type === 'unsubscribe' && typeof m.sessionId === 'string') {
        subs.delete(m.sessionId);
      } else if (m.type === 'ping') {
        send({ type: 'pong', t: Date.now() });
      }
    });
    const cleanup = () => {
      alive = false;
      clearInterval(ping);
      ctx.bus.listeners.delete(live);
      set!.delete(socket);
      if (set!.size === 0) sockets.delete(device.id);
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);
  });

  return { sockets, count };
}
