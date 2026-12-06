import './instrumentation';
import { z } from 'zod';
import { asyncHandler, closeServer, createApp, finalizeApp, registerShutdown, startServer } from './lib/http';
import { env, envInt } from './lib/config';
import { escutarGovernanca } from './lib/governanca';
import {
  EventoProjeto,
  EventoRecomendacao,
  eventoProjetoSchema,
  eventoRecomendacaoSchema,
  parseOrThrow,
  QUEUES,
} from './lib/contracts';
import { checkDb, createPool, waitForDb } from './lib/db';
import { createLogger } from './lib/logger';
import { RabbitClient } from './lib/rabbit';
import { migrate } from './db';
import { Notificador } from './notificador';
import {
  ConviteAceitoObserver,
  ProdutorProjetoObserver,
  ProdutorRecomendacaoObserver,
  ProfissionalRecomendadoObserver,
  Subject,
} from './observers';

const SERVICE = 'cinebridge-notificacoes';
const log = createLogger(SERVICE);

async function main(): Promise<void> {
  const pool = createPool(env('DATABASE_URL'), log);
  await waitForDb(pool, log);
  await migrate(pool);

  const notificador = new Notificador(pool, log);

  // Observer: cada Subject despacha o evento recebido para os observadores do seu tipo.
  const projetos = new Subject<EventoProjeto>();
  const produtorProjeto = new ProdutorProjetoObserver(notificador);
  projetos
    .subscribe('projeto.criado', produtorProjeto)
    .subscribe('projeto.atualizado', produtorProjeto)
    .subscribe('projeto.finalizado', produtorProjeto);

  const recomendacoes = new Subject<EventoRecomendacao>();
  recomendacoes
    .subscribe('recomendacao.gerada', new ProdutorRecomendacaoObserver(notificador))
    .subscribe('recomendacao.gerada', new ProfissionalRecomendadoObserver(notificador))
    .subscribe('convite.aceito', new ConviteAceitoObserver(notificador));

  const rabbit = new RabbitClient(env('RABBITMQ_URL'), log);
  escutarGovernanca(rabbit, SERVICE, log);
  rabbit.consume(QUEUES.EVENTOS_PROJETOS, async (payload) => {
    const evento = parseOrThrow(eventoProjetoSchema, payload);
    log.info(`Evento recebido: ${evento.evento}`, { projetoId: evento.projeto.id });
    await projetos.emit(evento);
  });
  rabbit.consume(QUEUES.EVENTOS_RECOMENDACOES, async (payload) => {
    const evento = parseOrThrow(eventoRecomendacaoSchema, payload);
    log.info(`Evento recebido: ${evento.evento}`, { projetoId: evento.projeto.id });
    await recomendacoes.emit(evento);
  });

  const app = createApp(SERVICE, {
    database: () => checkDb(pool),
    rabbitmq: async () => rabbit.isReady(),
  });

  const consultaSchema = z.object({
    projetoId: z.string().uuid().optional(),
    destinatario: z.string().max(200).optional(),
    limite: z.coerce.number().int().min(1).max(500).default(50),
  });
  app.get(
    '/notificacoes',
    asyncHandler(async (req, res) => {
      const filtro = parseOrThrow(consultaSchema, req.query);
      res.json(await notificador.listar(filtro));
    }),
  );
  finalizeApp(app, log);

  const server = await startServer(app, envInt('PORT', 3003), log);
  registerShutdown(log, [() => closeServer(server), () => rabbit.close(), () => pool.end()]);

  await rabbit.start();
}

main().catch((e) => {
  log.error('Falha fatal na inicialização', e);
  process.exit(1);
});
