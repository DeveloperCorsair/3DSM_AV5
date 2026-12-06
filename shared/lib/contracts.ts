import { z } from 'zod';
import { AppError } from './errors';

// ------------------------------------------------------------------------------------------------
// Filas
// ------------------------------------------------------------------------------------------------
export const QUEUES = {
  /** RPC: api -> profissionais (listar / obter / cadastrar) */
  CONSULTA_PROFISSIONAIS: 'consulta-profissionais',
  /** RPC: api -> projetos (criar / atualizar / finalizar / obter / listar) */
  COMANDOS_PROJETOS: 'comandos-projetos',
  /** Eventos: projetos -> notificacoes */
  EVENTOS_PROJETOS: 'eventos-projetos',
  /** Eventos: api -> notificacoes */
  EVENTOS_RECOMENDACOES: 'eventos-recomendacoes',
} as const;

// ------------------------------------------------------------------------------------------------
// Utilidades
// ------------------------------------------------------------------------------------------------
/** minúsculas, sem acentos e sem espaços repetidos: "Edição  " -> "edicao" */
export const normalizar = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

const competencia = z.string().trim().min(1).max(60).transform(normalizar);
export const competenciasSchema = z
  .array(competencia)
  .min(1, 'Informe ao menos uma competência')
  .max(30)
  .transform((lista) => [...new Set(lista)]);

const genero = z.string().trim().min(2).max(40).transform(normalizar);

const uuid = z.string().uuid();

export function parseOrThrow<S extends z.ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new AppError(
      'VALIDACAO',
      'Dados inválidos',
      result.error.issues.map((i) => ({ campo: i.path.join('.'), mensagem: i.message })),
    );
  }
  return result.data;
}

// ------------------------------------------------------------------------------------------------
// Profissionais
// ------------------------------------------------------------------------------------------------
export const profissionalSchema = z.object({
  id: uuid,
  nome: z.string(),
  email: z.string(),
  funcao: z.string(),
  competencias: z.array(z.string()),
  avaliacao: z.number(),
  disponivel: z.boolean(),
  cidade: z.string().nullable(),
  criadoEm: z.string(),
});
export type Profissional = z.infer<typeof profissionalSchema>;

export const profissionalInputSchema = z.object({
  nome: z.string().trim().min(2).max(120),
  email: z.string().trim().toLowerCase().email().max(200),
  funcao: z.string().trim().min(2).max(80),
  competencias: competenciasSchema,
  avaliacao: z.number().min(0).max(5).default(0),
  disponivel: z.boolean().default(true),
  cidade: z.string().trim().max(80).optional(),
});
export type ProfissionalInput = z.output<typeof profissionalInputSchema>;

export const consultaProfissionaisSchema = z.discriminatedUnion('acao', [
  z.object({
    acao: z.literal('listar'),
    competencias: competenciasSchema.optional(),
    apenasDisponiveis: z.boolean().default(false),
    limite: z.number().int().min(1).max(200).default(50),
  }),
  z.object({ acao: z.literal('obter'), id: uuid }),
  z.object({ acao: z.literal('cadastrar'), profissional: profissionalInputSchema }),
]);
export type ConsultaProfissionaisRequest = z.input<typeof consultaProfissionaisSchema>;

// ------------------------------------------------------------------------------------------------
// Projetos
// ------------------------------------------------------------------------------------------------
export const STATUS_PROJETO = ['rascunho', 'em_andamento', 'finalizado'] as const;

export const projetoSchema = z.object({
  id: uuid,
  titulo: z.string(),
  descricao: z.string().nullable(),
  competenciasRequeridas: z.array(z.string()),
  genero: z.string(),
  orcamento: z.number().nullable(),
  status: z.enum(STATUS_PROJETO),
  produtorEmail: z.string(),
  metricas: z.record(z.unknown()),
  resultados: z.record(z.unknown()).nullable(),
  criadoEm: z.string(),
  atualizadoEm: z.string(),
});
export type Projeto = z.infer<typeof projetoSchema>;

export const projetoInputSchema = z.object({
  titulo: z.string().trim().min(3).max(150),
  descricao: z.string().trim().max(2000).optional(),
  competenciasRequeridas: competenciasSchema,
  genero: genero.default('nao informado'),
  orcamento: z.number().nonnegative().optional(),
  produtorEmail: z.string().trim().toLowerCase().email().max(200).default('produtor@cinebridge.local'),
});
export type ProjetoInput = z.output<typeof projetoInputSchema>;

export const projetoAlteracoesSchema = z
  .object({
    titulo: z.string().trim().min(3).max(150).optional(),
    descricao: z.string().trim().max(2000).optional(),
    competenciasRequeridas: competenciasSchema.optional(),
    genero: genero.optional(),
    orcamento: z.number().nonnegative().optional(),
    status: z.enum(['rascunho', 'em_andamento']).optional(),
    metricas: z.record(z.unknown()).optional(),
  })
  .strict()
  .refine((o) => Object.values(o).some((v) => v !== undefined), {
    message: 'Informe ao menos um campo a ser alterado',
  });
export type ProjetoAlteracoes = z.output<typeof projetoAlteracoesSchema>;

export const comandosProjetosSchema = z.discriminatedUnion('acao', [
  z.object({ acao: z.literal('criar'), projeto: projetoInputSchema }),
  z.object({ acao: z.literal('atualizar'), id: uuid, alteracoes: projetoAlteracoesSchema }),
  z.object({ acao: z.literal('finalizar'), id: uuid, resultados: z.record(z.unknown()).default({}) }),
  z.object({ acao: z.literal('obter'), id: uuid }),
  z.object({
    acao: z.literal('listar'),
    status: z.enum(STATUS_PROJETO).optional(),
    limite: z.number().int().min(1).max(200).default(50),
  }),
]);
export type ComandoProjetoRequest = z.input<typeof comandosProjetosSchema>;

// ------------------------------------------------------------------------------------------------
// Eventos
// ------------------------------------------------------------------------------------------------
const eventoBase = { id: uuid, ocorridoEm: z.string() };

export const eventoProjetoSchema = z.object({
  ...eventoBase,
  evento: z.enum(['projeto.criado', 'projeto.atualizado', 'projeto.finalizado']),
  projeto: projetoSchema,
});
export type EventoProjeto = z.infer<typeof eventoProjetoSchema>;

const projetoResumo = z.object({ id: uuid, titulo: z.string(), produtorEmail: z.string() });

export const eventoRecomendacaoSchema = z.discriminatedUnion('evento', [
  z.object({
    ...eventoBase,
    evento: z.literal('recomendacao.gerada'),
    recomendacaoId: uuid,
    projeto: projetoResumo,
    recomendados: z.array(z.object({ profissionalId: uuid, nome: z.string(), email: z.string(), score: z.number() })),
  }),
  z.object({
    ...eventoBase,
    evento: z.literal('convite.aceito'),
    projeto: projetoResumo,
    profissional: z.object({ id: uuid, nome: z.string(), email: z.string() }),
  }),
]);
export type EventoRecomendacao = z.infer<typeof eventoRecomendacaoSchema>;
