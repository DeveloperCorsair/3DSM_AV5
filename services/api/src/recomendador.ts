import { Profissional } from './lib/contracts';

export interface Pontuacao {
  score: number;
  competenciasAtendidas: string[];
  competenciasFaltantes: string[];
}

/** Padrão Strategy: o critério de pontuação pode ser trocado sem alterar o fluxo de recomendação. */
export interface EstrategiaPontuacao {
  pontuar(profissional: Profissional, requeridas: string[]): Pontuacao;
}

export interface Pesos {
  cobertura: number;
  avaliacao: number;
  disponibilidade: number;
}

/** score (0-100) = cobertura das competências (60%) + avaliação (30%) + disponibilidade (10%). */
export class PontuacaoPonderada implements EstrategiaPontuacao {
  constructor(private readonly pesos: Pesos = { cobertura: 0.6, avaliacao: 0.3, disponibilidade: 0.1 }) {}

  pontuar(p: Profissional, requeridas: string[]): Pontuacao {
    const possui = new Set(p.competencias);
    const atendidas = requeridas.filter((c) => possui.has(c));
    const faltantes = requeridas.filter((c) => !possui.has(c));

    const cobertura = requeridas.length ? atendidas.length / requeridas.length : 0;
    const avaliacao = Math.min(Math.max(p.avaliacao, 0), 5) / 5;
    const disponibilidade = p.disponivel ? 1 : 0;

    const total =
      cobertura * this.pesos.cobertura + avaliacao * this.pesos.avaliacao + disponibilidade * this.pesos.disponibilidade;

    return {
      score: Math.round(total * 10000) / 100,
      competenciasAtendidas: atendidas,
      competenciasFaltantes: faltantes,
    };
  }
}

/**
 * Estratégia rápida baseada em regras de orçamento: quanto menor o orçamento, menos candidatos são
 * avaliados (consulta menor ao serviço de profissionais) e a pontuação só considera a cobertura
 * das competências, com a avaliação como desempate.
 */
export class RegrasDeOrcamento implements EstrategiaPontuacao {
  pontuar(p: Profissional, requeridas: string[]): Pontuacao {
    const possui = new Set(p.competencias);
    const atendidas = requeridas.filter((c) => possui.has(c));
    const cobertura = requeridas.length ? atendidas.length / requeridas.length : 0;
    return {
      score: Math.round((cobertura * 90 + Math.min(Math.max(p.avaliacao, 0), 5) * 2) * 100) / 100,
      competenciasAtendidas: atendidas,
      competenciasFaltantes: requeridas.filter((c) => !possui.has(c)),
    };
  }
}

export function candidatosPorOrcamento(orcamento: number | null): number {
  if (orcamento === null || orcamento < 50_000) return 20;
  return orcamento < 200_000 ? 50 : 100;
}

export interface ItemRecomendado extends Pontuacao {
  profissional: Profissional;
}

export function ranquear(
  candidatos: Profissional[],
  requeridas: string[],
  estrategia: EstrategiaPontuacao,
  limite: number,
): ItemRecomendado[] {
  return candidatos
    .map((profissional) => ({ profissional, ...estrategia.pontuar(profissional, requeridas) }))
    .filter((item) => item.competenciasAtendidas.length > 0)
    .sort((a, b) => b.score - a.score || a.profissional.nome.localeCompare(b.profissional.nome, 'pt-BR'))
    .slice(0, limite);
}
