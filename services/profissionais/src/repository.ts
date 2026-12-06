import { Pool } from 'pg';
import { AppError } from './lib/errors';
import { Profissional, ProfissionalInput } from './lib/contracts';

interface Row {
  id: string;
  nome: string;
  email: string;
  funcao: string;
  competencias: string[];
  avaliacao: string;
  disponivel: boolean;
  cidade: string | null;
  criado_em: Date;
}

const COLUMNS = 'id, nome, email, funcao, competencias, avaliacao, disponivel, cidade, criado_em';

const toProfissional = (r: Row): Profissional => ({
  id: r.id,
  nome: r.nome,
  email: r.email,
  funcao: r.funcao,
  competencias: r.competencias,
  avaliacao: Number(r.avaliacao),
  disponivel: r.disponivel,
  cidade: r.cidade,
  criadoEm: new Date(r.criado_em).toISOString(),
});

export class ProfissionaisRepository {
  constructor(private readonly pool: Pool) {}

  /** Lista profissionais que possuem ao menos uma das competências informadas (ou todos, sem filtro). */
  async listar(filtro: { competencias?: string[]; apenasDisponiveis: boolean; limite: number }): Promise<Profissional[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS}
         FROM profissionais
        WHERE ($1::text[] IS NULL OR competencias && $1::text[])
          AND (NOT $2::boolean OR disponivel)
        ORDER BY avaliacao DESC, nome ASC
        LIMIT $3`,
      [filtro.competencias ?? null, filtro.apenasDisponiveis, filtro.limite],
    );
    return rows.map(toProfissional);
  }

  async obter(id: string): Promise<Profissional | null> {
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM profissionais WHERE id = $1`, [id]);
    return rows[0] ? toProfissional(rows[0]) : null;
  }

  async cadastrar(p: ProfissionalInput): Promise<Profissional> {
    const { rows } = await this.pool.query<Row>(
      `INSERT INTO profissionais (nome, email, funcao, competencias, avaliacao, disponivel, cidade)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (email) DO NOTHING
       RETURNING ${COLUMNS}`,
      [p.nome, p.email, p.funcao, p.competencias, p.avaliacao, p.disponivel, p.cidade ?? null],
    );
    if (!rows[0]) throw new AppError('CONFLITO', `Já existe um profissional com o e-mail ${p.email}`);
    return toProfissional(rows[0]);
  }
}
