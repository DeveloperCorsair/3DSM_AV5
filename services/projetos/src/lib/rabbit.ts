import { Context, SpanKind } from '@opentelemetry/api';
import { connect, ConfirmChannel, ConsumeMessage, Options } from 'amqplib';
import { randomUUID } from 'node:crypto';
import { AppError, ErrorCode, errorMessage } from './errors';
import { correlation, correlationId as correlacaoAtual } from './context';
import { Logger } from './logger';
import { mqDuration, mqMessages } from './metrics';
import { extractContext, injectContext, withSpan } from './tracing';
import { sleep } from './util';

type Connection = Awaited<ReturnType<typeof connect>>;
type Setup = (ch: ConfirmChannel) => Promise<void>;

/** Cabeçalhos AMQP que carregam o trace (traceparent) e o identificador de correlação. */
const cabecalhos = (extra: Record<string, unknown> = {}): Record<string, unknown> =>
  injectContext({ ...extra, 'x-correlation-id': correlacaoAtual() ?? randomUUID() });

/** Retoma, no consumidor, o trace e a correlação iniciados pelo produtor. */
function noContexto<T>(queue: string, msg: ConsumeMessage, fn: () => Promise<T>): Promise<T> {
  const headers = (msg.properties.headers ?? {}) as Record<string, unknown>;
  const id = String(headers['x-correlation-id'] ?? randomUUID());
  const pai: Context = extractContext(headers);
  return correlation.run(id, () =>
    withSpan(`${queue} process`, SpanKind.CONSUMER, { 'messaging.system': 'rabbitmq', 'messaging.destination': queue }, fn, pai),
  );
}

export type RpcResponse<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: ErrorCode; message: string; details?: unknown } };

/**
 * Declara uma fila de trabalho durável com dead-letter queue (<fila>.dlq).
 * Todos os serviços usam esta função, então os argumentos da fila são sempre idênticos
 * (o RabbitMQ rejeita redeclarações com argumentos diferentes).
 */
export async function assertWorkQueue(ch: ConfirmChannel, queue: string): Promise<void> {
  await ch.assertQueue(`${queue}.dlq`, { durable: true });
  await ch.assertQueue(queue, {
    durable: true,
    arguments: {
      'x-dead-letter-exchange': '',
      'x-dead-letter-routing-key': `${queue}.dlq`,
    },
  });
}

/**
 * Cliente RabbitMQ com reconexão automática.
 * - filas duráveis, mensagens persistentes e publisher confirms (confirmação de entrega);
 * - consumidores com ack manual: 1 reentrega e depois dead-letter;
 * - RPC com fila de resposta exclusiva e nome único por requisição.
 */
export class RabbitClient {
  private conn?: Connection;
  private ch?: ConfirmChannel;
  private ready = false;
  private closing = false;
  private connecting = false;
  private readonly setups: Setup[] = [];

  constructor(
    private readonly url: string,
    private readonly log: Logger,
  ) {}

  isReady(): boolean {
    return this.ready;
  }

  /** Registra um passo de configuração (filas, consumidores) reexecutado a cada reconexão. */
  addSetup(setup: Setup): void {
    this.setups.push(setup);
    if (this.ch && this.ready) {
      setup(this.ch).catch((e) => this.log.error('Falha ao aplicar configuração do RabbitMQ', e));
    }
  }

  declare(...queues: string[]): void {
    this.addSetup(async (ch) => {
      for (const queue of queues) await assertWorkQueue(ch, queue);
    });
  }

  async start(): Promise<void> {
    await this.connectLoop();
  }

  async close(): Promise<void> {
    this.closing = true;
    this.ready = false;
    try {
      await this.ch?.close();
    } catch {
      /* canal já fechado */
    }
    try {
      await this.conn?.close();
    } catch {
      /* conexão já fechada */
    }
  }

  async publish(queue: string, payload: unknown, options: Options.Publish = {}): Promise<void> {
    const ch = this.channel();
    await withSpan(`${queue} publish`, SpanKind.PRODUCER, { 'messaging.system': 'rabbitmq' }, async () => {
      ch.sendToQueue(queue, Buffer.from(JSON.stringify(payload)), {
        persistent: true,
        contentType: 'application/json',
        timestamp: Date.now(),
        ...options,
        headers: cabecalhos(options.headers),
      });
      await ch.waitForConfirms();
    });
  }

  /** Publica em uma exchange (ordens de governança). */
  async broadcast(exchange: string, payload: unknown): Promise<void> {
    const ch = this.channel();
    await ch.assertExchange(exchange, 'fanout', { durable: true });
    ch.publish(exchange, '', Buffer.from(JSON.stringify(payload)), {
      contentType: 'application/json',
      headers: cabecalhos(),
    });
    await ch.waitForConfirms();
  }

  consume(
    queue: string,
    handler: (payload: unknown, msg: ConsumeMessage) => Promise<void>,
    opts: { prefetch?: number } = {},
  ): void {
    this.addSetup(async (ch) => {
      await assertWorkQueue(ch, queue);
      await ch.prefetch(opts.prefetch ?? 10);
      await ch.consume(queue, (msg) => {
        if (msg) void noContexto(queue, msg, () => this.handleDelivery(ch, queue, msg, handler));
      });
      this.log.info(`Consumindo a fila "${queue}"`);
    });
  }

  consumeRpc(queue: string, handler: (request: unknown) => Promise<unknown>, opts: { prefetch?: number } = {}): void {
    this.addSetup(async (ch) => {
      await assertWorkQueue(ch, queue);
      await ch.prefetch(opts.prefetch ?? 10);
      await ch.consume(queue, (msg) => {
        if (msg) void noContexto(queue, msg, () => this.handleRpc(ch, queue, msg, handler));
      });
      this.log.info(`Atendendo RPC na fila "${queue}"`);
    });
  }

  /** Chamada RPC: publica em `queue` e aguarda a resposta em `resposta.<uuid>` (fila única por requisição). */
  rpc<TRes>(queue: string, payload: unknown, timeoutMs = 8000): Promise<TRes> {
    return withSpan(`${queue} rpc`, SpanKind.CLIENT, { 'messaging.system': 'rabbitmq' }, () =>
      this.chamar<TRes>(queue, payload, timeoutMs),
    );
  }

  private async chamar<TRes>(queue: string, payload: unknown, timeoutMs: number): Promise<TRes> {
    const ch = this.channel();
    const correlationId = randomUUID();
    const replyQueue = `resposta.${correlationId}`;

    await ch.assertQueue(replyQueue, { exclusive: true, autoDelete: true, durable: false });

    let settle!: (r: RpcResponse<TRes>) => void;
    const pending = new Promise<RpcResponse<TRes>>((resolve) => {
      settle = resolve;
    });

    // Começa a ouvir a resposta ANTES de publicar a requisição.
    const { consumerTag } = await ch.consume(
      replyQueue,
      (msg) => {
        if (!msg || msg.properties.correlationId !== correlationId) return;
        try {
          settle(JSON.parse(msg.content.toString('utf8')) as RpcResponse<TRes>);
        } catch {
          settle({ ok: false, error: { code: 'INTERNO', message: 'Resposta RPC inválida' } });
        }
      },
      { noAck: true },
    );

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new AppError('TIMEOUT', `Tempo esgotado aguardando resposta de "${queue}"`)),
        timeoutMs,
      );
    });

    try {
      ch.sendToQueue(queue, Buffer.from(JSON.stringify(payload)), {
        persistent: true,
        contentType: 'application/json',
        correlationId,
        replyTo: replyQueue,
        headers: cabecalhos(),
        expiration: String(timeoutMs), // requisições velhas não ficam acumulando
      });
      await ch.waitForConfirms();

      const response = await Promise.race([pending, timeout]);
      if (!response.ok) {
        throw new AppError(response.error.code, response.error.message, response.error.details);
      }
      return response.data;
    } finally {
      if (timer) clearTimeout(timer);
      try {
        await ch.cancel(consumerTag); // autoDelete remove a fila de resposta
      } catch {
        /* canal pode ter fechado */
      }
    }
  }

  // ---------------------------------------------------------------------------------------------

  private channel(): ConfirmChannel {
    if (!this.ch || !this.ready) throw new AppError('INDISPONIVEL', 'Broker de mensagens indisponível');
    return this.ch;
  }

  private async connectLoop(): Promise<void> {
    if (this.connecting) return;
    this.connecting = true;
    let attempt = 0;
    try {
      while (!this.closing) {
        try {
          await this.connectOnce();
          return;
        } catch (e) {
          attempt += 1;
          const delay = Math.min(1000 * attempt, 10000);
          this.log.warn(`RabbitMQ indisponível (tentativa ${attempt}); nova tentativa em ${delay}ms`, errorMessage(e));
          await sleep(delay);
        }
      }
    } finally {
      this.connecting = false;
    }
  }

  private async connectOnce(): Promise<void> {
    const conn = await connect(this.url, { heartbeat: 30 });
    conn.on('error', (e: unknown) => this.log.warn('Erro na conexão com o RabbitMQ', errorMessage(e)));

    let ch: ConfirmChannel;
    try {
      ch = await conn.createConfirmChannel();
      ch.on('error', (e: unknown) => this.log.warn('Erro no canal do RabbitMQ', errorMessage(e)));
      for (const setup of this.setups) await setup(ch);
    } catch (e) {
      await conn.close().catch(() => undefined);
      throw e;
    }

    conn.on('close', () => {
      if (this.conn !== conn) return;
      this.ready = false;
      this.ch = undefined;
      if (!this.closing) {
        this.log.warn('Conexão com o RabbitMQ encerrada; reconectando');
        void this.connectLoop();
      }
    });
    // Um erro de canal (ex.: PRECONDITION_FAILED) fecha só o canal: forçamos nova conexão.
    ch.on('close', () => {
      if (!this.closing && this.conn === conn) conn.close().catch(() => undefined);
    });

    this.conn = conn;
    this.ch = ch;
    this.ready = true;
    this.log.info('Conectado ao RabbitMQ');
  }

  private async handleDelivery(
    ch: ConfirmChannel,
    queue: string,
    msg: ConsumeMessage,
    handler: (payload: unknown, msg: ConsumeMessage) => Promise<void>,
  ): Promise<void> {
    let payload: unknown;
    try {
      payload = JSON.parse(msg.content.toString('utf8'));
    } catch {
      this.log.error(`Mensagem inválida (JSON) na fila "${queue}"; enviando para ${queue}.dlq`);
      this.safe(() => ch.nack(msg, false, false));
      return;
    }

    const fim = mqDuration.startTimer({ queue, tipo: 'evento' });
    try {
      await handler(payload, msg);
      this.safe(() => ch.ack(msg));
      fim();
      mqMessages.inc({ queue, tipo: 'evento', resultado: 'ok' });
      this.log.info('Evento processado', { queue });
    } catch (e) {
      fim();
      mqMessages.inc({ queue, tipo: 'evento', resultado: 'erro' });
      const retry = !msg.fields.redelivered;
      this.log.error(
        `Falha ao processar mensagem da fila "${queue}" (${retry ? 'será reentregue 1 vez' : 'enviada para a DLQ'})`,
        errorMessage(e),
      );
      this.safe(() => ch.nack(msg, false, retry));
    }
  }

  private async handleRpc(
    ch: ConfirmChannel,
    queue: string,
    msg: ConsumeMessage,
    handler: (request: unknown) => Promise<unknown>,
  ): Promise<void> {
    let response: RpcResponse<unknown>;
    const fim = mqDuration.startTimer({ queue, tipo: 'rpc' });
    try {
      const request = JSON.parse(msg.content.toString('utf8'));
      response = { ok: true, data: await handler(request) };
    } catch (e) {
      if (e instanceof AppError) {
        response = { ok: false, error: { code: e.code, message: e.message, details: e.details } };
      } else if (e instanceof SyntaxError) {
        response = { ok: false, error: { code: 'VALIDACAO', message: 'Mensagem não é um JSON válido' } };
      } else {
        this.log.error(`Erro inesperado atendendo RPC "${queue}"`, e);
        response = { ok: false, error: { code: 'INTERNO', message: 'Erro interno no serviço' } };
      }
    }

    fim();
    // erros de negócio (validação, não encontrado...) não contam como falha do serviço
    const falhou = !response.ok && response.error.code === 'INTERNO';
    mqMessages.inc({ queue, tipo: 'rpc', resultado: falhou ? 'erro' : 'ok' });
    this.log.info('Requisição RPC atendida', { queue, ok: response.ok });

    try {
      const replyTo = msg.properties.replyTo as string | undefined;
      if (replyTo) {
        ch.sendToQueue(replyTo, Buffer.from(JSON.stringify(response)), {
          correlationId: msg.properties.correlationId,
          contentType: 'application/json',
        });
        await ch.waitForConfirms();
      }
      ch.ack(msg);
    } catch (e) {
      this.log.error(`Falha ao responder RPC "${queue}"`, errorMessage(e));
    }
  }

  private safe(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.log.warn('Falha ao confirmar/rejeitar mensagem (canal fechado?)', errorMessage(e));
    }
  }
}
