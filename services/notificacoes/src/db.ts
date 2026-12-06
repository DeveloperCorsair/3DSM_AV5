import { Pool } from 'pg';

export async function migrate(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS notificacoes (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      evento_id    UUID        NOT NULL,
      tipo         TEXT        NOT NULL,
      projeto_id   UUID,
      canal        TEXT        NOT NULL CHECK (canal IN ('email', 'interno')),
      destinatario TEXT        NOT NULL,
      assunto      TEXT        NOT NULL,
      mensagem     TEXT        NOT NULL,
      status       TEXT        NOT NULL DEFAULT 'enviada',
      criado_em    TIMESTAMPTZ NOT NULL DEFAULT now(),
      -- idempotência: reentrega do mesmo evento não gera notificação duplicada
      UNIQUE (evento_id, destinatario, canal)
    );
    CREATE INDEX IF NOT EXISTS idx_notificacoes_projeto ON notificacoes (projeto_id);
    CREATE INDEX IF NOT EXISTS idx_notificacoes_destinatario ON notificacoes (destinatario);
    CREATE INDEX IF NOT EXISTS idx_notificacoes_criado_em ON notificacoes (criado_em DESC);
  `);
}
