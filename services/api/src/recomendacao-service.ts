import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ProfissionaisClient, ProjetosClient } from './clients';
import {
  EventoRecomendacao,
  Profissional,
  parseOrThrow,
  Projeto,
  ProjetoInput,
  projetoInputSchema,
  QUEUES,
} from './lib/contracts';
import { AppError, errorMessage } from './lib/errors';
import { Logger } from './lib/logger';
import { RabbitClient } from './lib/rabbit';
import { CacheDinamico } from './cache';
import { ConfigDinamica } from './lib/governanca';
import { sleep } from './lib/util';
import { candidatosPorOrcamento, PontuacaoPonderada, ranquear, RegrasDeOrcamento } from './recomendador';
import { cobertura, convites, duracao, estrategiaAtiva, recomendacoesGeradas } from './metrics';
import { Recomendacao, RecomendacoesRepository } from './repository';

const limite = z.number().int().min(1).max(20).default(5);

const porProjetoSchema = z.object({ projetoId: z.string().uuid(), limite });
const novoProjetoSchema = projetoInputSchema.extend({ limite });

type Pedido =
  | { tipo: 'existente'; projetoId: string; limite: number }
  | { tipo: 'novo'; projeto: ProjetoInput; limite: number };

/**
 * Gera recomendação para um projeto existente ({ projetoId }) ou cria o projeto e já recomenda.
 * O ramo é escolhido ANTES de validar, para que os erros apontem o campo correto.
 */
function lerPedido(corpo: unknown): Pedido {
  if (typeof corpo === 'object' && corpo !== null && 'projetoId' in corpo) {
    const p = parseOrThrow(porProjetoSchema, corpo);
    return { tipo: 'existente', projetoId: p.projetoId, limite: p.limite };
  }
  const { limite: max, ...projeto } = parseOrThrow(novoProjetoSchema, corpo);
  return { tipo: 'novo', projeto, limite: max };
}

export class RecomendacaoService {
  constructor(
    private readonly profissionais: ProfissionaisClient,
    private readonly projetos: ProjetosClient,
    private readonly repo: RecomendacoesRepository,
    private readonly rabbit: RabbitClient,
    private readonly cache: CacheDinamico<Profissional[]>,
    private readonly log: Logger,
  ) {
    this.definirEstrategia('ponderada');
  }

  private estrategia: ConfigDinamica['estrategia'] = 'ponderada';
  /** Atraso artificial só da estratégia principal, para demonstrar a regra de latência. */
  atrasoSimuladoMs = 0;

  definirEstrategia(nome: ConfigDinamica['estrategia']): void {
    this.estrategia = nome;
    for (const e of ['ponderada', 'orcamento']) estrategiaAtiva.set({ estrategia: e }, e === nome ? 1 : 0);
  }

  async gerar(corpo: unknown): Promise<Recomendacao> {
    const pedido = lerPedido(corpo);

    // 1) Projeto: consulta o existente ou registra um novo no serviço de projetos (via RabbitMQ)
    const projeto: Projeto =
      pedido.tipo === 'existente'
        ? await this.projetos.obter(pedido.projetoId)
        : await this.projetos.criar(pedido.projeto);

    const estrategia = this.estrategia;
    const fim = duracao.startTimer({ estrategia });
    let itens;
    try {
      // 2) Candidatos: cache ou serviço de profissionais (via RabbitMQ, fila "consulta-profissionais")
      const rapida = estrategia === 'orcamento';
      if (!rapida && this.atrasoSimuladoMs > 0) await sleep(this.atrasoSimuladoMs);
      const maximo = rapida ? candidatosPorOrcamento(projeto.orcamento) : 200;
      const chave = JSON.stringify([[...projeto.competenciasRequeridas].sort(), maximo]);
      const candidatos = await this.cache.obter(chave, () =>
        this.profissionais.listar({
          competencias: projeto.competenciasRequeridas,
          apenasDisponiveis: true,
          limite: maximo,
        }),
      );

      // 3) Ranking pela estratégia ativa
      const pontuacao = rapida ? new RegrasDeOrcamento() : new PontuacaoPonderada();
      itens = ranquear(candidatos, projeto.competenciasRequeridas, pontuacao, pedido.limite);
    } finally {
      fim(); // falhas e timeouts também contam na latência
    }

    // "precisão": fração das competências requeridas que a equipe sugerida cobre
    const cobertas = new Set(itens.flatMap((i) => i.competenciasAtendidas));
    cobertura.observe({ estrategia }, cobertas.size / projeto.competenciasRequeridas.length);
    const recomendacao = await this.repo.salvar(randomUUID(), projeto, itens, estrategia);
    recomendacoesGeradas.inc({ estrategia });

    // 4) Evento assíncrono para o serviço de notificações
    await this.publicarGerada(recomendacao);
    return recomendacao;
  }

  async aceitarConvite(projetoId: string, profissionalId: string): Promise<void> {
    const [projeto, profissional] = await Promise.all([
      this.projetos.obter(projetoId),
      this.profissionais.obter(profissionalId),
    ]);

    if (!(await this.repo.foiRecomendado(projetoId, profissionalId))) {
      throw new AppError('CONFLITO', 'Este profissional não foi recomendado para o projeto informado');
    }

    const evento: EventoRecomendacao = {
      id: randomUUID(),
      evento: 'convite.aceito',
      ocorridoEm: new Date().toISOString(),
      projeto: { id: projeto.id, titulo: projeto.titulo, produtorEmail: projeto.produtorEmail },
      profissional: { id: profissional.id, nome: profissional.nome, email: profissional.email },
    };
    await this.rabbit.publish(QUEUES.EVENTOS_RECOMENDACOES, evento, { messageId: evento.id });
    const nova = await this.repo.registrarConvite(projeto, profissional);
    if (nova) convites.inc({ estrategia: nova });
  }

  private async publicarGerada(r: Recomendacao): Promise<void> {
    const evento: EventoRecomendacao = {
      id: randomUUID(),
      evento: 'recomendacao.gerada',
      ocorridoEm: new Date().toISOString(),
      recomendacaoId: r.id,
      projeto: { id: r.projeto.id, titulo: r.projeto.titulo, produtorEmail: r.projeto.produtorEmail },
      recomendados: r.recomendacoes.map((i) => ({
        profissionalId: i.profissional.id,
        nome: i.profissional.nome,
        email: i.profissional.email,
        score: i.score,
      })),
    };
    try {
      await this.rabbit.publish(QUEUES.EVENTOS_RECOMENDACOES, evento, { messageId: evento.id });
    } catch (e) {
      // A recomendação já foi salva; falha de notificação não deve invalidar a resposta.
      this.log.error('Recomendação salva, mas o evento de notificação não pôde ser publicado', errorMessage(e));
    }
  }
}
