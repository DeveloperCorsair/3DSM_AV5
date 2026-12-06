import { Express } from 'express';
import { z } from 'zod';
import { ProfissionaisClient, ProjetosClient } from './clients';
import { parseOrThrow, projetoAlteracoesSchema, STATUS_PROJETO } from './lib/contracts';
import { AppError } from './lib/errors';
import { asyncHandler } from './lib/http';
import { RecomendacaoService } from './recomendacao-service';
import { RecomendacoesRepository } from './repository';

interface Deps {
  profissionais: ProfissionaisClient;
  projetos: ProjetosClient;
  recomendacoes: RecomendacaoService;
  repo: RecomendacoesRepository;
  cache: { limpar(): void };
}

const uuid = z.string().uuid();
const limiteQuery = z.coerce.number().int().min(1).max(200).optional();

const listaProfissionaisQuery = z.object({
  competencias: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(',').map((c) => c.trim()).filter(Boolean) : undefined)),
  apenasDisponiveis: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  limite: limiteQuery,
});

const listaProjetosQuery = z.object({ status: z.enum(STATUS_PROJETO).optional(), limite: limiteQuery });
const listaRecomendacoesQuery = z.object({ projetoId: uuid.optional(), limite: limiteQuery });
const finalizarBody = z.object({ resultados: z.record(z.unknown()).default({}) }).default({});
const conviteBody = z.object({ projetoId: uuid, profissionalId: uuid });

export function registerRoutes(app: Express, d: Deps): void {
  // --- Profissionais (serviço cinebridge-profissionais, via RabbitMQ) -----------------------------
  app.get(
    '/profissionais',
    asyncHandler(async (req, res) => {
      const q = parseOrThrow(listaProfissionaisQuery, req.query);
      res.json(await d.profissionais.listar(q));
    }),
  );

  app.post(
    '/profissionais',
    asyncHandler(async (req, res) => {
      const novo = await d.profissionais.cadastrar(req.body ?? {});
      d.cache.limpar(); // um profissional novo precisa aparecer nas próximas recomendações
      res.status(201).json(novo);
    }),
  );

  // --- Projetos (serviço cinebridge-projetos, via RabbitMQ) --------------------------------------
  app.get(
    '/projetos',
    asyncHandler(async (req, res) => {
      const q = parseOrThrow(listaProjetosQuery, req.query);
      res.json(await d.projetos.listar(q));
    }),
  );

  app.get(
    '/projetos/:id',
    asyncHandler(async (req, res) => {
      res.json(await d.projetos.obter(parseOrThrow(uuid, req.params.id)));
    }),
  );

  app.patch(
    '/projetos/:id',
    asyncHandler(async (req, res) => {
      const id = parseOrThrow(uuid, req.params.id);
      const alteracoes = parseOrThrow(projetoAlteracoesSchema, req.body ?? {});
      res.json(await d.projetos.atualizar(id, alteracoes));
    }),
  );

  app.post(
    '/projetos/:id/finalizar',
    asyncHandler(async (req, res) => {
      const id = parseOrThrow(uuid, req.params.id);
      const { resultados } = parseOrThrow(finalizarBody, req.body);
      res.json(await d.projetos.finalizar(id, resultados));
    }),
  );

  // --- Recomendações -----------------------------------------------------------------------------
  app.post(
    '/recomendacoes',
    asyncHandler(async (req, res) => {
      res.status(201).json(await d.recomendacoes.gerar(req.body ?? {}));
    }),
  );

  app.get(
    '/recomendacoes',
    asyncHandler(async (req, res) => {
      const q = parseOrThrow(listaRecomendacoesQuery, req.query);
      res.json(await d.repo.listar(q.limite ?? 50, q.projetoId));
    }),
  );

  app.get(
    '/recomendacoes/:id',
    asyncHandler(async (req, res) => {
      const id = parseOrThrow(uuid, req.params.id);
      const recomendacao = await d.repo.obter(id);
      if (!recomendacao) throw new AppError('NAO_ENCONTRADO', `Recomendação ${id} não encontrada`);
      res.json(recomendacao);
    }),
  );

  // --- Convites ----------------------------------------------------------------------------------
  app.post(
    '/convites/aceitar',
    asyncHandler(async (req, res) => {
      const { projetoId, profissionalId } = parseOrThrow(conviteBody, req.body);
      await d.recomendacoes.aceitarConvite(projetoId, profissionalId);
      res.status(202).json({ mensagem: 'Convite aceito; notificações serão enviadas de forma assíncrona' });
    }),
  );
}
