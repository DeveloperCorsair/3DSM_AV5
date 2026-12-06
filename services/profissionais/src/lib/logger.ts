import { isSpanContextValid, trace } from '@opentelemetry/api';
import pino from 'pino';
import { correlationId } from './context';

export type Level = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug(msg: string, meta?: unknown): void;
  info(msg: string, meta?: unknown): void;
  warn(msg: string, meta?: unknown): void;
  error(msg: string, meta?: unknown): void;
}

const loggers: pino.Logger[] = [];
const NIVEIS: Level[] = ['debug', 'info', 'warn', 'error'];

/** Altera em tempo de execução o nível de todos os loggers (usado pela governança). */
export function setLogLevel(level: Level): void {
  for (const l of loggers) l.level = level;
}

const serializar = (meta: unknown): unknown =>
  meta instanceof Error ? { name: meta.name, message: meta.message, stack: meta.stack } : meta;

/** Logs estruturados em JSON na saída padrão: timestamp, level, service, correlationId, traceId, message, meta. */
export function createLogger(service: string, level: string = process.env.LOG_LEVEL ?? 'info'): Logger {
  const base = pino({
    level: NIVEIS.includes(level as Level) ? level : 'info',
    base: { service },
    messageKey: 'message',
    timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
    formatters: { level: (label) => ({ level: label }) },
    mixin: () => {
      const ctx = trace.getActiveSpan()?.spanContext();
      const traceado = ctx && isSpanContextValid(ctx) ? { traceId: ctx.traceId, spanId: ctx.spanId } : {};
      return { correlationId: correlationId() ?? null, ...traceado };
    },
  });
  loggers.push(base);

  const emit = (lvl: Level, msg: string, meta?: unknown): void => {
    base[lvl](meta === undefined ? {} : { meta: serializar(meta) }, msg);
  };

  return {
    debug: (m, x) => emit('debug', m, x),
    info: (m, x) => emit('info', m, x),
    warn: (m, x) => emit('warn', m, x),
    error: (m, x) => emit('error', m, x),
  };
}
