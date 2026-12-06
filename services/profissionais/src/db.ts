import { Pool } from 'pg';
import { Logger } from './lib/logger';

export async function migrate(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS profissionais (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      nome         TEXT        NOT NULL,
      email        TEXT        NOT NULL UNIQUE,
      funcao       TEXT        NOT NULL,
      competencias TEXT[]      NOT NULL,
      avaliacao    NUMERIC(3,2) NOT NULL DEFAULT 0 CHECK (avaliacao BETWEEN 0 AND 5),
      disponivel   BOOLEAN     NOT NULL DEFAULT TRUE,
      cidade       TEXT,
      criado_em    TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_profissionais_competencias ON profissionais USING GIN (competencias);
  `);
}

const SEED = [
  ['Marina Costa', 'marina.costa@cinebridge.local', 'Diretora de Fotografia', ['direcao de fotografia', 'iluminacao', 'camera'], 4.8, true, 'São Paulo'],
  ['Rafael Mendes', 'rafael.mendes@cinebridge.local', 'Editor', ['edicao', 'montagem', 'motion graphics'], 4.6, true, 'Rio de Janeiro'],
  ['Beatriz Almeida', 'beatriz.almeida@cinebridge.local', 'Roteirista', ['roteiro', 'desenvolvimento de personagens', 'pesquisa'], 4.9, true, 'Belo Horizonte'],
  ['Lucas Ferreira', 'lucas.ferreira@cinebridge.local', 'Sonoplasta', ['design de som', 'mixagem', 'captacao de audio'], 4.5, true, 'São Paulo'],
  ['Camila Rocha', 'camila.rocha@cinebridge.local', 'Colorista', ['coloracao', 'edicao', 'pos-producao'], 4.7, true, 'Curitiba'],
  ['Thiago Nunes', 'thiago.nunes@cinebridge.local', 'Diretor', ['direcao', 'roteiro', 'producao'], 4.4, false, 'Porto Alegre'],
  ['Juliana Prado', 'juliana.prado@cinebridge.local', 'Produtora Executiva', ['producao', 'orcamento', 'logistica'], 4.3, true, 'São Paulo'],
  ['André Lima', 'andre.lima@cinebridge.local', 'Artista de VFX', ['vfx', 'motion graphics', 'pos-producao'], 4.2, true, 'Recife'],
  ['Larissa Dias', 'larissa.dias@cinebridge.local', 'Diretora de Arte', ['direcao de arte', 'figurino', 'cenografia'], 4.6, true, 'Salvador'],
  ['Pedro Santos', 'pedro.santos@cinebridge.local', 'Operador de Câmera e Drone', ['camera', 'drone', 'iluminacao'], 4.1, true, 'Florianópolis'],
] as const;

/** Popula dados de demonstração apenas se a tabela estiver vazia. */
export async function seed(pool: Pool, log: Logger): Promise<void> {
  const { rows } = await pool.query<{ total: string }>('SELECT COUNT(*) AS total FROM profissionais');
  if (Number(rows[0].total) > 0) return;

  for (const [nome, email, funcao, competencias, avaliacao, disponivel, cidade] of SEED) {
    await pool.query(
      `INSERT INTO profissionais (nome, email, funcao, competencias, avaliacao, disponivel, cidade)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (email) DO NOTHING`,
      [nome, email, funcao, [...competencias], avaliacao, disponivel, cidade],
    );
  }
  log.info(`Banco populado com ${SEED.length} profissionais de demonstração`);
}
