import { randomUUID } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { AppError } from './lib/errors';
import { EventoProjeto, Projeto, ProjetoAlteracoes, ProjetoInput } from './lib/contracts';

interface Row {
  id: string;
  titulo: string;
  descricao: string | null;
  competencias_requeridas: string[];
  genero: string;
  orcamento: string | null;
  status: Projeto['status'];
  produtor_email: string;
  metricas: Record<string, unknown>;
  resultados: Record<string, unknown> | null;
  criado_em: Date;
  atualizado_em: Date;
}

const toProjeto = (r: Row): Projeto => ({
  id: r.id,
  titulo: r.titulo,
  descricao: r.descricao,
  competenciasRequeridas: r.competencias_requeridas,
  genero: r.genero,
  orcamento: r.orcamento === null ? null : Number(r.orcamento),
  status: r.status,
  produtorEmail: r.produtor_email,
  metricas: r.metricas,
  resultados: r.resultados,
  criadoEm: new Date(r.criado_em).toISOString(),
  atualizadoEm: new Date(r.atualizado_em).toISOString(),
});

export class ProjetosRepository {
  constructor(private readonly pool: Pool) {}

  async criar(input: ProjetoInput): Promise<Projeto> {
    return this.tx(async (c) => {
      const { rows } = await c.query<Row>(
        `INSERT INTO projetos (titulo, descricao, competencias_requeridas, orcamento, produtor_email, genero)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [input.titulo, input.descricao ?? null, input.competenciasRequeridas, input.orcamento ?? null, input.produtorEmail, input.genero],
      );
      const projeto = toProjeto(rows[0]);
      await this.registrarEvento(c, 'projeto.criado', projeto);
      return projeto;
    });
  }

  async atualizar(id: string, alt: ProjetoAlteracoes): Promise<Projeto> {
    return this.tx(async (c) => {
      const atual = await this.bloquear(c, id);
      if (atual.status === 'finalizado') {
        throw new AppError('CONFLITO', 'Projeto finalizado não pode ser alterado');
      }

      const sets: string[] = [];
      const values: unknown[] = [];
      const add = (coluna: string, valor: unknown, cast = ''): void => {
        values.push(valor);
        sets.push(`${coluna} = $${values.length}${cast}`);
      };

      if (alt.titulo !== undefined) add('titulo', alt.titulo);
      if (alt.descricao !== undefined) add('descricao', alt.descricao);
      if (alt.competenciasRequeridas !== undefined) add('competencias_requeridas', alt.competenciasRequeridas);
      if (alt.genero !== undefined) add('genero', alt.genero);
      if (alt.orcamento !== undefined) add('orcamento', alt.orcamento);
      if (alt.status !== undefined) add('status', alt.status);
      if (alt.metricas !== undefined) add('metricas', JSON.stringify(alt.metricas), '::jsonb'); // substitui as métricas
      sets.push('atualizado_em = now()');

      values.push(id);
      const { rows } = await c.query<Row>(
        `UPDATE projetos SET ${sets.join(', ')} WHERE id = $${values.length} RETURNING *`,
        values,
      );
      const projeto = toProjeto(rows[0]);
      await this.registrarEvento(c, 'projeto.atualizado', projeto);
      return projeto;
    });
  }

  async finalizar(id: string, resultados: Record<string, unknown>): Promise<Projeto> {
    return this.tx(async (c) => {
      const atual = await this.bloquear(c, id);
      if (atual.status === 'finalizado') throw new AppError('CONFLITO', 'Projeto já está finalizado');

      const { rows } = await c.query<Row>(
        `UPDATE projetos
            SET status = 'finalizado', resultados = $2::jsonb, atualizado_em = now()
          WHERE id = $1 RETURNING *`,
        [id, JSON.stringify(resultados)],
      );
      const projeto = toProjeto(rows[0]);
      await this.registrarEvento(c, 'projeto.finalizado', projeto);
      return projeto;
    });
  }

  async obter(id: string): Promise<Projeto> {
    const { rows } = await this.pool.query<Row>('SELECT * FROM projetos WHERE id = $1', [id]);
    if (!rows[0]) throw new AppError('NAO_ENCONTRADO', `Projeto ${id} não encontrado`);
    return toProjeto(rows[0]);
  }

  async listar(filtro: { status?: Projeto['status']; limite: number }): Promise<Projeto[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM projetos
        WHERE ($1::text IS NULL OR status = $1)
        ORDER BY criado_em DESC
        LIMIT $2`,
      [filtro.status ?? null, filtro.limite],
    );
    return rows.map(toProjeto);
  }

  // -----------------------------------------------------------------------------------------------

  private async bloquear(c: PoolClient, id: string): Promise<Row> {
    const { rows } = await c.query<Row>('SELECT * FROM projetos WHERE id = $1 FOR UPDATE', [id]);
    if (!rows[0]) throw new AppError('NAO_ENCONTRADO', `Projeto ${id} não encontrado`);
    return rows[0];
  }

  private async registrarEvento(c: PoolClient, evento: EventoProjeto['evento'], projeto: Projeto): Promise<void> {
    const payload: EventoProjeto = {
      id: randomUUID(),
      evento,
      ocorridoEm: new Date().toISOString(),
      projeto,
    };
    await c.query('INSERT INTO outbox (id, payload) VALUES ($1, $2::jsonb)', [payload.id, JSON.stringify(payload)]);
  }

  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }
}
