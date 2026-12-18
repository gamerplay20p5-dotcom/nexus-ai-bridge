import { randomBytes, createHash, randomUUID } from 'node:crypto';

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const now = (): number => Date.now();
export const uuid = (): string => randomUUID();
export const sha256hex = (s: string): string => createHash('sha256').update(s).digest('hex');
/** Token de 256 bits em base64url. */
export const newToken = (): string => randomBytes(32).toString('base64url');

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export type Logger = {
  debug(msg: string, meta?: Record<string, unknown>): void;
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
};
