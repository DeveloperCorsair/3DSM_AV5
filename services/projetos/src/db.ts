import { Pool } from 'pg';

export async function migrate(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS projetos (
      id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      titulo                  TEXT        NOT NULL,
      descricao               TEXT,
      competencias_requeridas TEXT[]      NOT NULL,
      orcamento               NUMERIC(14,2),
      status                  TEXT        NOT NULL DEFAULT 'rascunho'
                              CHECK (status IN ('rascunho', 'em_andamento', 'finalizado')),
      produtor_email          TEXT        NOT NULL,
      metricas                JSONB       NOT NULL DEFAULT '{}'::jsonb,
      resultados              JSONB,
      criado_em               TIMESTAMPTZ NOT NULL DEFAULT now(),
      atualizado_em           TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE projetos ADD COLUMN IF NOT EXISTS genero TEXT NOT NULL DEFAULT 'nao informado';
    CREATE INDEX IF NOT EXISTS idx_projetos_status ON projetos (status);

    -- Outbox transacional: o evento é gravado na MESMA transação da alteração do projeto
    -- e publicado no RabbitMQ por um relay, então nenhum evento se perde se o broker cair.
    CREATE TABLE IF NOT EXISTS outbox (
      seq         BIGSERIAL PRIMARY KEY,
      id          UUID        NOT NULL UNIQUE,
      payload     JSONB       NOT NULL,
      criado_em   TIMESTAMPTZ NOT NULL DEFAULT now(),
      enviado_em  TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_outbox_pendentes ON outbox (seq) WHERE enviado_em IS NULL;
  `);
}
