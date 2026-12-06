import './instrumentation';
import { ProfissionaisClient, ProjetosClient } from './clients';
import { env, envInt } from './lib/config';
import { QUEUES } from './lib/contracts';
import { checkDb, createPool, waitForDb } from './lib/db';
import { closeServer, createApp, finalizeApp, registerShutdown, startServer } from './lib/http';
import { createLogger } from './lib/logger';
import { RabbitClient } from './lib/rabbit';
import { migrate } from './db';
import { CacheDinamico } from './cache';
import { CONFIG_PADRAO, escutarGovernanca } from './lib/governanca';
import { Profissional } from './lib/contracts';
import { registrarMetricas } from './metrics';
import { RecomendacaoService } from './recomendacao-service';
import { RecomendacoesRepository } from './repository';
import { registerRoutes } from './routes';
import { registrarSimulacao } from './simulacao';

const SERVICE = 'cinebridge-api';
const log = createLogger(SERVICE);

async function main(): Promise<void> {
  const pool = createPool(env('DATABASE_URL'), log);
  await waitForDb(pool, log);
  await migrate(pool);

  const rabbit = new RabbitClient(env('RABBITMQ_URL'), log);
  // Garante a existência das filas que a API usa como cliente, mesmo que os consumidores ainda não tenham subido.
  rabbit.declare(QUEUES.CONSULTA_PROFISSIONAIS, QUEUES.COMANDOS_PROJETOS, QUEUES.EVENTOS_RECOMENDACOES);

  const timeoutMs = envInt('RPC_TIMEOUT_MS', 8000);
  const profissionais = new ProfissionaisClient(rabbit, timeoutMs);
  const projetos = new ProjetosClient(rabbit, timeoutMs);
  const repo = new RecomendacoesRepository(pool);
  const cache = new CacheDinamico<Profissional[]>(CONFIG_PADRAO);
  const recomendacoes = new RecomendacaoService(profissionais, projetos, repo, rabbit, cache, log);
  recomendacoes.atrasoSimuladoMs = envInt('RECOMENDADOR_ATRASO_MS', 0);
  escutarGovernanca(rabbit, SERVICE, log, (config) => {
    recomendacoes.definirEstrategia(config.estrategia);
    cache.configurar(config);
  });
  registrarMetricas(pool, log);

  const app = createApp(SERVICE, {
    database: () => checkDb(pool),
    rabbitmq: async () => rabbit.isReady(),
  });
  registerRoutes(app, { profissionais, projetos, recomendacoes, repo, cache });
  if (env('SIMULACAO_HABILITADA', 'false') === 'true') registrarSimulacao(app, recomendacoes);
  finalizeApp(app, log);

  const server = await startServer(app, envInt('PORT', 3000), log);
  registerShutdown(log, [() => closeServer(server), () => rabbit.close(), () => pool.end()]);

  await rabbit.start();
}

main().catch((e) => {
  log.error('Falha fatal na inicialização', e);
  process.exit(1);
});
