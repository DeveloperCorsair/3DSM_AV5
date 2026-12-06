import { Pool } from 'pg';
import { Profissional, Projeto } from './lib/contracts';
import { ItemRecomendado } from './recomendador';

export interface Recomendacao {
  id: string;
  projeto: Projeto;
  recomendacoes: ItemRecomendado[];
  criadoEm: string;
}

interface Row {
  id: string;
  projeto: Projeto;
  itens: ItemRecomendado[];
  criado_em: Date;
}

const toRecomendacao = (r: Row): Recomendacao => ({
  id: r.id,
  projeto: r.projeto,
  recomendacoes: r.itens,
  criadoEm: new Date(r.criado_em).toISOString(),
});

export class RecomendacoesRepository {
  constructor(private readonly pool: Pool) {}

  async salvar(id: string, projeto: Projeto, itens: ItemRecomendado[], estrategia: string): Promise<Recomendacao> {
    const { rows } = await this.pool.query<Row>(
      `INSERT INTO recomendacoes (id, projeto_id, projeto, itens, estrategia)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5) RETURNING *`,
      [id, projeto.id, JSON.stringify(projeto), JSON.stringify(itens), estrategia],
    );
    return toRecomendacao(rows[0]);
  }

  async obter(id: string): Promise<Recomendacao | null> {
    const { rows } = await this.pool.query<Row>('SELECT * FROM recomendacoes WHERE id = $1', [id]);
    return rows[0] ? toRecomendacao(rows[0]) : null;
  }

  async listar(limite: number, projetoId?: string): Promise<Recomendacao[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM recomendacoes
        WHERE ($1::uuid IS NULL OR projeto_id = $1)
        ORDER BY criado_em DESC LIMIT $2`,
      [projetoId ?? null, limite],
    );
    return rows.map(toRecomendacao);
  }

  /** O profissional consta em alguma recomendação gerada para o projeto? */
  async foiRecomendado(projetoId: string, profissionalId: string): Promise<boolean> {
    const { rows } = await this.pool.query<{ existe: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM recomendacoes WHERE projeto_id = $1 AND itens @> $2::jsonb
       ) AS existe`,
      [projetoId, JSON.stringify([{ profissional: { id: profissionalId } }])],
    );
    return rows[0].existe;
  }

  /** Grava o aceite uma única vez. Devolve a estratégia que originou a indicação, ou null se repetido. */
  async registrarConvite(projeto: Projeto, p: Profissional): Promise<string | null> {
    const { rows } = await this.pool.query<{ estrategia: string }>(
      `INSERT INTO convites_aceitos (projeto_id, profissional_id, nome, competencias, estrategia)
       SELECT $1, $2, $3, $4,
              (SELECT estrategia FROM recomendacoes
                WHERE projeto_id = $1 AND itens @> $5::jsonb ORDER BY criado_em DESC LIMIT 1)
       ON CONFLICT (projeto_id, profissional_id) DO NOTHING
       RETURNING estrategia`,
      [projeto.id, p.id, p.nome, p.competencias, JSON.stringify([{ profissional: { id: p.id } }])],
    );
    return rows[0]?.estrategia ?? null;
  }
}
