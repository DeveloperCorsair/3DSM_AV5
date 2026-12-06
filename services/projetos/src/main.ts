import './instrumentation';
import { env, envInt } from './lib/config';
import { escutarGovernanca } from './lib/governanca';
import { registrarMetricas } from './metrics';
import { QUEUES } from './lib/contracts';
import { checkDb, createPool, waitForDb } from './lib/db';
import { closeServer, createApp, finalizeApp, registerShutdown, startServer } from './lib/http';
import { createLogger } from './lib/logger';
import { RabbitClient } from './lib/rabbit';
import { migrate } from './db';
import { ComandosHandler } from './handler';
import { OutboxRelay } from './outbox-relay';
import { ProjetosRepository } from './repository';

const SERVICE = 'cinebridge-projetos';
const log = createLogger(SERVICE);

async function main(): Promise<void> {
  const pool = createPool(env('DATABASE_URL'), log);
  await waitForDb(pool, log);
  await migrate(pool);

  const rabbit = new RabbitClient(env('RABBITMQ_URL'), log);
  escutarGovernanca(rabbit, SERVICE, log);
  registrarMetricas(pool, log, Number(env('TAXA_PLATAFORMA', '0.1')));
  const relay = new OutboxRelay(pool, rabbit, log);
  const handler = new ComandosHandler(new ProjetosRepository(pool), relay);

  rabbit.declare(QUEUES.EVENTOS_PROJETOS);
  rabbit.consumeRpc(QUEUES.COMANDOS_PROJETOS, (req) => handler.handle(req));

  const app = createApp(SERVICE, {
    database: () => checkDb(pool),
    rabbitmq: async () => rabbit.isReady(),
  });
  finalizeApp(app, log);

  const server = await startServer(app, envInt('PORT', 3002), log);
  registerShutdown(log, [
    () => closeServer(server),
    async () => relay.stop(),
    () => rabbit.close(),
    () => pool.end(),
  ]);

  await rabbit.start();
  relay.start();
}

main().catch((e) => {
  log.error('Falha fatal na inicialização', e);
  process.exit(1);
});
