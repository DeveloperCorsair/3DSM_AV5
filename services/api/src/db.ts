import { Pool } from 'pg';

export async function migrate(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS recomendacoes (
      id         UUID PRIMARY KEY,
      projeto_id UUID        NOT NULL,
      projeto    JSONB       NOT NULL,
      itens      JSONB       NOT NULL,
      criado_em  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_recomendacoes_projeto ON recomendacoes (projeto_id);
    CREATE INDEX IF NOT EXISTS idx_recomendacoes_criado_em ON recomendacoes (criado_em DESC);
    ALTER TABLE recomendacoes ADD COLUMN IF NOT EXISTS estrategia TEXT NOT NULL DEFAULT 'ponderada';
    CREATE TABLE IF NOT EXISTS convites_aceitos (
      projeto_id      UUID        NOT NULL,
      profissional_id UUID        NOT NULL,
      nome            TEXT        NOT NULL,
      competencias    TEXT[]      NOT NULL,
      estrategia      TEXT        NOT NULL,
      aceito_em       TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (projeto_id, profissional_id)
    );
  `);
}
