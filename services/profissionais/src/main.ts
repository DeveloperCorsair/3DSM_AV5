import './instrumentation';
import { env, envInt } from './lib/config';
import { escutarGovernanca } from './lib/governanca';
import { registrarMetricas } from './metrics';
import { QUEUES } from './lib/contracts';
import { checkDb, createPool, waitForDb } from './lib/db';
import { closeServer, createApp, finalizeApp, registerShutdown, startServer } from './lib/http';
import { createLogger } from './lib/logger';
import { RabbitClient } from './lib/rabbit';
import { migrate, seed } from './db';
import { ConsultaHandler } from './handler';
import { ProfissionaisRepository } from './repository';

const SERVICE = 'cinebridge-profissionais';
const log = createLogger(SERVICE);

async function main(): Promise<void> {
  const pool = createPool(env('DATABASE_URL'), log);
  await waitForDb(pool, log);
  await migrate(pool);
  await seed(pool, log);

  const rabbit = new RabbitClient(env('RABBITMQ_URL'), log);
  escutarGovernanca(rabbit, SERVICE, log);
  registrarMetricas(pool, log);
  const handler = new ConsultaHandler(new ProfissionaisRepository(pool));
  rabbit.consumeRpc(QUEUES.CONSULTA_PROFISSIONAIS, (req) => handler.handle(req));

  const app = createApp(SERVICE, {
    database: () => checkDb(pool),
    rabbitmq: async () => rabbit.isReady(),
  });
  finalizeApp(app, log);

  const server = await startServer(app, envInt('PORT', 3001), log);
  registerShutdown(log, [() => closeServer(server), () => rabbit.close(), () => pool.end()]);

  await rabbit.start();
}

main().catch((e) => {
  log.error('Falha fatal na inicialização', e);
  process.exit(1);
});
