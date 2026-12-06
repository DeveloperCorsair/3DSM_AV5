import { Pool } from 'pg';
import { Logger } from './lib/logger';
import { counter } from './lib/metrics';

const entregas = counter('cinebridge_notificacoes_total', 'Tentativas de entrega por canal e resultado', ['canal', 'resultado']);
for (const canal of ['email', 'interno']) for (const resultado of ['entregue', 'falha']) entregas.inc({ canal, resultado }, 0);

export type Canal = 'email' | 'interno';

export interface NovaNotificacao {
  eventoId: string;
  tipo: string;
  projetoId: string | null;
  destinatario: string;
  assunto: string;
  mensagem: string;
}

export interface Notificacao extends NovaNotificacao {
  id: string;
  canal: Canal;
  status: string;
  criadoEm: string;
}

interface Row {
  id: string;
  evento_id: string;
  tipo: string;
  projeto_id: string | null;
  canal: Canal;
  destinatario: string;
  assunto: string;
  mensagem: string;
  status: string;
  criado_em: Date;
}

/**
 * Envia e registra notificações. O envio de e-mail é simulado (log + registro no banco):
 * para um provedor real, basta trocar o corpo de `entregar` por uma chamada SMTP/API.
 */
export class Notificador {
  constructor(
    private readonly pool: Pool,
    private readonly log: Logger,
  ) {}

  async enviar(n: NovaNotificacao, canais: Canal[] = ['email', 'interno']): Promise<void> {
    for (const canal of canais) {
      const { rowCount } = await this.pool.query(
        `INSERT INTO notificacoes (evento_id, tipo, projeto_id, canal, destinatario, assunto, mensagem)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (evento_id, destinatario, canal) DO NOTHING`,
        [n.eventoId, n.tipo, n.projetoId, canal, n.destinatario, n.assunto, n.mensagem],
      );
      if (!rowCount) continue;
      try {
        this.entregar(canal, n);
        entregas.inc({ canal, resultado: 'entregue' });
      } catch (e) {
        entregas.inc({ canal, resultado: 'falha' });
        await this.pool.query(
          "UPDATE notificacoes SET status = 'falha' WHERE evento_id = $1 AND destinatario = $2 AND canal = $3",
          [n.eventoId, n.destinatario, canal],
        );
        this.log.error(`Falha na entrega (${canal}) para ${n.destinatario}`, e);
      }
    }
  }

  async listar(filtro: { projetoId?: string; destinatario?: string; limite: number }): Promise<Notificacao[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM notificacoes
        WHERE ($1::uuid IS NULL OR projeto_id = $1)
          AND ($2::text IS NULL OR destinatario = $2)
        ORDER BY criado_em DESC, id
        LIMIT $3`,
      [filtro.projetoId ?? null, filtro.destinatario ?? null, filtro.limite],
    );
    return rows.map((r) => ({
      id: r.id,
      eventoId: r.evento_id,
      tipo: r.tipo,
      projetoId: r.projeto_id,
      canal: r.canal,
      destinatario: r.destinatario,
      assunto: r.assunto,
      mensagem: r.mensagem,
      status: r.status,
      criadoEm: new Date(r.criado_em).toISOString(),
    }));
  }

  private entregar(canal: Canal, n: NovaNotificacao): void {
    // FALHA_ENTREGA_PERCENTUAL permite demonstrar a taxa de entrega com falhas simuladas (padrão: 0).
    if (Math.random() * 100 < Number(process.env.FALHA_ENTREGA_PERCENTUAL ?? 0)) throw new Error('falha simulada');
    const rotulo = canal === 'email' ? 'E-MAIL (simulado)' : 'MENSAGEM INTERNA';
    this.log.info(`${rotulo} -> ${n.destinatario} | ${n.assunto}`);
  }
}
