import { context, propagation, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import express, { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { AppError, httpStatusFor } from './errors';
import { correlation } from './context';
import { createLogger, Logger } from './logger';
import { httpDuration, httpRequests, httpRequestSize, httpResponseSize, registry } from './metrics';
import { shutdownTracing, withSpan } from './tracing';
import { withTimeout } from './util';

export type HealthChecks = Record<string, () => Promise<boolean>>;

const INFRA = new Set(['/health', '/metrics']);

/** Correlação, span de servidor, métricas e log de acesso de cada requisição HTTP. */
function observar(service: string): RequestHandler {
  const log = createLogger(service);
  return (req, res, next) => {
    if (INFRA.has(req.path)) return next();
    const recebido = req.header('x-correlation-id');
    const id = recebido && /^[\w.-]{1,100}$/.test(recebido) ? recebido : randomUUID();
    res.setHeader('x-correlation-id', id);
    const inicio = process.hrtime.bigint();
    const pai = propagation.extract(context.active(), req.headers);

    correlation.run(id, () => {
      void withSpan(`HTTP ${req.method}`, SpanKind.SERVER, { 'http.method': req.method }, (span) => {
        res.setHeader('x-trace-id', span.spanContext().traceId);
        return new Promise<void>((resolve) => {
          const fim = context.bind(context.active(), () => {
            // rota "modelo" (/projetos/:id) para não criar uma série por identificador
            const route = req.route?.path ? String(req.route.path) : 'desconhecida';
            const segundos = Number(process.hrtime.bigint() - inicio) / 1e9;
            const status = String(res.statusCode);
            span.updateName(`HTTP ${req.method} ${route}`);
            span.setAttributes({ 'http.route': route, 'http.status_code': res.statusCode });
            if (res.statusCode >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
            httpRequests.inc({ method: req.method, route, status });
            httpDuration.observe({ method: req.method, route }, segundos);
            httpRequestSize.observe({ route }, Number(req.headers['content-length'] ?? 0));
            httpResponseSize.observe({ route }, Number(res.getHeader('content-length') ?? 0));
            log.info('Requisição concluída', { method: req.method, route, status: res.statusCode, segundos });
            resolve();
          });
          res.once('close', fim);
          next();
        });
      }, pai);
    });
  };
}

/** Cria o app Express com JSON e o endpoint GET /health (200 = operante, 503 = degradado). */
export function createApp(service: string, checks: HealthChecks): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(observar(service));
  app.use(express.json({ limit: '1mb' }));

  app.get('/metrics', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      res.type(registry.contentType).send(await registry.metrics());
    } catch (e) {
      next(e);
    }
  });

  app.get('/health', async (_req: Request, res: Response) => {
    const results: Record<string, 'up' | 'down'> = {};
    let healthy = true;

    await Promise.all(
      Object.entries(checks).map(async ([name, check]) => {
        let up = false;
        try {
          up = await withTimeout(check(), 2500);
        } catch {
          up = false;
        }
        results[name] = up ? 'up' : 'down';
        if (!up) healthy = false;
      }),
    );

    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      service,
      uptime: Math.round(process.uptime()),
      checks: results,
    });
  });

  return app;
}

export const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

/** Deve ser chamado depois de registrar todas as rotas: adiciona 404 e o tratador de erros. */
export function finalizeApp(app: Express, log: Logger): void {
  app.use((_req: Request, res: Response) => {
    res.status(404).json({ erro: { codigo: 'NAO_ENCONTRADO', mensagem: 'Rota não encontrada' } });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res
        .status(httpStatusFor(err.code))
        .json({ erro: { codigo: err.code, mensagem: err.message, detalhes: err.details } });
      return;
    }
    const e = err as { type?: string; status?: number };
    if (typeof e?.type === 'string' && e.type.startsWith('entity.') && typeof e.status === 'number') {
      res.status(e.status).json({ erro: { codigo: 'VALIDACAO', mensagem: 'Corpo da requisição inválido' } });
      return;
    }
    log.error('Erro não tratado na requisição', err);
    res.status(500).json({ erro: { codigo: 'INTERNO', mensagem: 'Erro interno no serviço' } });
  });
}

export function startServer(app: Express, port: number, log: Logger): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, () => {
      log.info(`HTTP escutando na porta ${port}`);
      resolve(server);
    });
    server.on('error', reject);
  });
}

export function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeIdleConnections?.();
  });
}

/** Encerramento gracioso em SIGTERM/SIGINT (docker stop envia SIGTERM). */
export function registerShutdown(log: Logger, tasks: Array<() => Promise<void>>): void {
  let shuttingDown = false;
  const handler = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`Sinal ${signal} recebido; encerrando`);
    const force = setTimeout(() => process.exit(1), 10000);
    force.unref();
    for (const task of tasks) {
      try {
        await task();
      } catch (e) {
        log.warn('Erro durante o encerramento', e);
      }
    }
    await shutdownTracing().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGTERM', () => void handler('SIGTERM'));
  process.on('SIGINT', () => void handler('SIGINT'));
}
