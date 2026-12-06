import { randomUUID } from 'node:crypto';
import { ConfirmChannel } from 'amqplib';
import { hostname } from 'node:os';
import { z } from 'zod';
import { Level, Logger, setLogLevel } from './logger';
import { gauge } from './metrics';
import { RabbitClient } from './rabbit';
import { setSampleRatio } from './tracing';

/** Exchange "fanout": cada instância (inclusive réplicas) tem sua própria fila e recebe todas as ordens. */
export const EXCHANGE_GOVERNANCA = 'cinebridge.governanca';

export const configSchema = z.object({
  estrategia: z.enum(['ponderada', 'orcamento']),
  cacheAtivo: z.boolean(),
  cacheTtlSegundos: z.number().int().min(1).max(3600),
  cacheMaxEntradas: z.number().int().min(1).max(100000),
  logLevel: z.enum(['debug', 'info', 'warn', 'error']),
  traceSampleRatio: z.number().min(0).max(1),
});
export type ConfigDinamica = z.infer<typeof configSchema>;

export const CONFIG_PADRAO: ConfigDinamica = {
  estrategia: 'ponderada',
  cacheAtivo: true,
  cacheTtlSegundos: 60,
  cacheMaxEntradas: 100,
  logLevel: 'info',
  traceSampleRatio: 1,
};

export const ordemSchema = z.object({
  id: z.string(),
  ocorridoEm: z.string(),
  motivo: z.string(),
  config: configSchema,
});
export type Ordem = z.infer<typeof ordemSchema>;

export const novaOrdem = (config: ConfigDinamica, motivo: string): Ordem => ({
  id: randomUUID(),
  ocorridoEm: new Date().toISOString(),
  motivo,
  config,
});

const logSample = gauge('cinebridge_trace_sample_ratio', 'Proporção de traces amostrados');
const logNivel = gauge('cinebridge_log_level', 'Nível de log ativo (1 = ativo)', ['level']);

/** Inscreve o serviço nas ordens de configuração publicadas pelo cinebridge-governanca. */
export function escutarGovernanca(
  rabbit: RabbitClient,
  service: string,
  log: Logger,
  aplicar: (config: ConfigDinamica) => void = () => undefined,
): void {
  let anterior = '';
  const fila = `governanca.${service}.${hostname()}`;
  const registrar = (c: ConfigDinamica): void => {
    setLogLevel(c.logLevel as Level);
    setSampleRatio(c.traceSampleRatio);
    logSample.set(c.traceSampleRatio);
    logNivel.reset();
    logNivel.set({ level: c.logLevel }, 1);
  };
  logSample.set(1);

  rabbit.addSetup(async (ch: ConfirmChannel) => {
    await ch.assertExchange(EXCHANGE_GOVERNANCA, 'fanout', { durable: true });
    await ch.assertQueue(fila, { durable: false, autoDelete: true });
    await ch.bindQueue(fila, EXCHANGE_GOVERNANCA, '');
    await ch.consume(
      fila,
      (msg) => {
        if (!msg) return;
        try {
          const ordem = ordemSchema.parse(JSON.parse(msg.content.toString('utf8')));
          const atual = JSON.stringify(ordem.config);
          if (atual === anterior) return; // a governança republica o estado periodicamente
          anterior = atual;
          registrar(ordem.config);
          aplicar(ordem.config);
          log.warn('Configuração alterada pela governança', { motivo: ordem.motivo, config: ordem.config });
        } catch (e) {
          log.error('Ordem de governança inválida ignorada', e);
        }
      },
      { noAck: true },
    );
  });
}
