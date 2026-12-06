import { Pool } from 'pg';
import { QUEUES } from './lib/contracts';
import { errorMessage } from './lib/errors';
import { Logger } from './lib/logger';
import { RabbitClient } from './lib/rabbit';

/**
 * Publica na fila "eventos-projetos" os eventos gravados na tabela outbox.
 * FOR UPDATE SKIP LOCKED permite várias réplicas do serviço sem publicar o mesmo evento duas vezes.
 */
export class OutboxRelay {
  private running = false;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly pool: Pool,
    private readonly rabbit: RabbitClient,
    private readonly log: Logger,
  ) {}

  start(intervalMs = 2000): void {
    this.timer = setInterval(() => void this.flush(), intervalMs);
    void this.flush();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async flush(): Promise<void> {
    if (this.running || !this.rabbit.isReady()) return;
    this.running = true;
    try {
      for (;;) {
        const publicados = await this.publicarLote();
        if (publicados === 0) break;
      }
    } catch (e) {
      this.log.warn('Falha ao publicar eventos pendentes (nova tentativa no próximo ciclo)', errorMessage(e));
    } finally {
      this.running = false;
    }
  }

  private async publicarLote(): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string; payload: unknown }>(
        `SELECT id, payload FROM outbox
          WHERE enviado_em IS NULL
          ORDER BY seq
          LIMIT 50
          FOR UPDATE SKIP LOCKED`,
      );
      for (const row of rows) {
        await this.rabbit.publish(QUEUES.EVENTOS_PROJETOS, row.payload, { messageId: row.id });
        await client.query('UPDATE outbox SET enviado_em = now() WHERE id = $1', [row.id]);
      }
      await client.query('COMMIT');
      return rows.length;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }
}
