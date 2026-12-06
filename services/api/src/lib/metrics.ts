import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';
import { errorMessage } from './errors';
import { Logger } from './logger';

export const registry = new Registry();
collectDefaultMetrics({ register: registry }); // CPU do processo, memória heap, event loop, GC

const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 3, 5, 10];
const BYTES = [100, 500, 1000, 5000, 10000, 50000, 100000, 500000, 1000000];

export const histogram = <L extends string>(name: string, help: string, labelNames: L[], buckets = BUCKETS) =>
  new Histogram<L>({ name, help, labelNames, buckets, registers: [registry] });

export const counter = <L extends string>(name: string, help: string, labelNames: L[] = []) =>
  new Counter<L>({ name, help, labelNames, registers: [registry] });

export const gauge = <L extends string>(name: string, help: string, labelNames: L[] = []) =>
  new Gauge<L>({ name, help, labelNames, registers: [registry] });

export const httpRequests = counter('http_requests_total', 'Requisições HTTP recebidas', ['method', 'route', 'status']);
export const httpDuration = histogram('http_request_duration_seconds', 'Tempo de resposta por rota', ['method', 'route']);
export const httpRequestSize = histogram('http_request_size_bytes', 'Tamanho do corpo recebido', ['route'], BYTES);
export const httpResponseSize = histogram('http_response_size_bytes', 'Tamanho do corpo enviado', ['route'], BYTES);

/** Operações atendidas via RabbitMQ: é por onde passa o tráfego dos serviços sem rotas REST. */
export const mqMessages = counter('rabbitmq_operations_total', 'Mensagens processadas', ['queue', 'tipo', 'resultado']);
export const mqDuration = histogram('rabbitmq_operation_duration_seconds', 'Tempo de processamento de mensagens', [
  'queue',
  'tipo',
]);

/**
 * Gauge preenchido por consulta ao banco no momento da coleta. Se a consulta falhar, as séries
 * são removidas (melhor "sem dado" do que um valor antigo) e o restante de /metrics continua saindo.
 */
export function dbGauge<L extends string>(
  name: string,
  help: string,
  labelNames: L[],
  query: () => Promise<Array<{ labels?: Partial<Record<L, string>>; value: number }>>,
  log: Logger,
): void {
  new Gauge<L>({
    name,
    help,
    labelNames,
    registers: [registry],
    async collect() {
      try {
        const linhas = await query();
        this.reset();
        for (const l of linhas) this.set((l.labels ?? {}) as Partial<Record<L, string | number>>, l.value);
      } catch (e) {
        this.reset();
        log.warn(`Falha ao coletar a métrica ${name}`, errorMessage(e));
      }
    },
  });
}
