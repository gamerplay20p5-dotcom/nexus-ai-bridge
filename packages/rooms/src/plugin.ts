import type { FastifyInstance } from 'fastify';
import { createRoomEngine, RoomError } from './engine.ts';
import type { RoomEngine, RoomEngineDeps } from './engine.ts';

export type RoomsDeps = RoomEngineDeps & { engine?: RoomEngine };

const bad = (reply: any, status: number, code: string, message: string) => reply.code(status).send({ error: { code, message } });

export const roomsPlugin = async (app: FastifyInstance, deps: RoomsDeps): Promise<void> => {
  const engine = deps.engine ?? createRoomEngine(deps);
  app.addHook('onClose', async () => { await engine.stop(); });
  try { app.decorate('nexusRooms', { engine }); } catch { /* já decorado */ }

  const guard = async (reply: any, fn: () => any) => {
    try { return await fn(); } catch (e: any) {
      if (e instanceof RoomError) return bad(reply, e.status, e.code, e.message);
      return bad(reply, 500, 'internal', String(e?.message ?? e).slice(0, 300));
    }
  };
  const bodyOf = (req: any): any => (req.body && typeof req.body === 'object' ? req.body : {});
  const idOf = (req: any): string => String((req.params as any).id);

  app.post('/v1/rooms', async (req, reply) => guard(reply, () => {
    const b = bodyOf(req);
    return engine.createRoom({ title: b.title, projectId: b.projectId, cwd: b.cwd, participants: b.participants, settings: b.settings, confirmAll: b.confirmAll === true });
  }));
  app.get('/v1/rooms', async () => engine.listRooms());
  app.get('/v1/rooms/:id', async (req, reply) => guard(reply, () => {
    if (!engine.getRoom(idOf(req))) throw new RoomError('not_found', 'sala não encontrada', 404);
    return engine.getRoomWithMessages(idOf(req));
  }));
  app.get('/v1/rooms/:id/messages', async (req, reply) => guard(reply, () => {
    const q = (req.query ?? {}) as any;
    const limit = q.limit === undefined ? undefined : Number(q.limit);
    if (limit !== undefined && !Number.isInteger(limit)) throw new RoomError('invalid_request', 'limit inválido');
    return engine.getMessages(idOf(req), { cursor: q.cursor, limit });
  }));
  app.patch('/v1/rooms/:id', async (req, reply) => guard(reply, () => {
    const b = bodyOf(req);
    return engine.updateRoom(idOf(req), { title: b.title, participants: b.participants, settings: b.settings, confirmAll: b.confirmAll === true });
  }));
  app.delete('/v1/rooms/:id', async (req, reply) => guard(reply, () => { engine.archiveRoom(idOf(req)); return { ok: true }; }));
  app.post('/v1/rooms/:id/messages', async (req, reply) => guard(reply, () => {
    const b = bodyOf(req);
    const r = engine.postMessage(idOf(req), { clientMessageId: b.clientMessageId, text: b.text, to: b.to });
    reply.code(202);
    return { accepted: true, duplicate: r.duplicate, message: r.message };
  }));
  app.post('/v1/rooms/:id/pause', async (req, reply) => guard(reply, () => engine.pause(idOf(req))));
  app.post('/v1/rooms/:id/resume', async (req, reply) => guard(reply, () => engine.resume(idOf(req))));
  app.post('/v1/rooms/:id/stop', async (req, reply) => guard(reply, () => engine.stopRoom(idOf(req))));
  app.post('/v1/rooms/:id/next', async (req, reply) => guard(reply, () => engine.next(idOf(req))));
};
(roomsPlugin as any)[Symbol.for('skip-override')] = true;
