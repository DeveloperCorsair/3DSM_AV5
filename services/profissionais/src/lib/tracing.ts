import { Attributes, context, Context, propagation, Span, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { Resource } from '@opentelemetry/resources';
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  Sampler,
  SamplingResult,
  TraceIdRatioBasedSampler,
} from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';

/** Amostrador cuja proporção pode ser alterada sem reiniciar o serviço (volume de traces). */
class AmostradorDinamico implements Sampler {
  private atual = new TraceIdRatioBasedSampler(1);

  definir(proporcao: number): void {
    this.atual = new TraceIdRatioBasedSampler(proporcao);
  }

  shouldSample(...args: Parameters<Sampler['shouldSample']>): SamplingResult {
    const [ctx, traceId] = args;
    return this.atual.shouldSample(ctx, traceId);
  }

  toString(): string {
    return 'AmostradorDinamico';
  }
}

const amostrador = new AmostradorDinamico();
let provider: NodeTracerProvider | undefined;

export const setSampleRatio = (proporcao: number): void => amostrador.definir(proporcao);

/**
 * Registra o OpenTelemetry (contexto assíncrono + propagação W3C "traceparent").
 * Os spans só são exportados quando OTEL_EXPORTER_OTLP_ENDPOINT estiver definido (Jaeger).
 */
export function initTracing(service: string): void {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  provider = new NodeTracerProvider({
    resource: new Resource({ 'service.name': service }),
    sampler: new ParentBasedSampler({ root: amostrador }),
  });
  if (endpoint) {
    provider.addSpanProcessor(new BatchSpanProcessor(new OTLPTraceExporter({ url: `${endpoint}/v1/traces` })));
  }
  provider.register();
}

export const shutdownTracing = async (): Promise<void> => {
  await provider?.shutdown();
};

const tracer = () => trace.getTracer('cinebridge');

/** Executa `fn` dentro de um span, registrando erro e encerrando-o ao final. */
export function withSpan<T>(
  nome: string,
  kind: SpanKind,
  attributes: Attributes,
  fn: (span: Span) => Promise<T>,
  parent: Context = context.active(),
): Promise<T> {
  return tracer().startActiveSpan(nome, { kind, attributes }, parent, async (span) => {
    try {
      return await fn(span);
    } catch (e) {
      span.recordException(e as Error);
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw e;
    } finally {
      span.end();
    }
  });
}

export function injectContext(headers: Record<string, unknown> = {}): Record<string, unknown> {
  propagation.inject(context.active(), headers);
  return headers;
}

export const extractContext = (headers: Record<string, unknown> | undefined): Context =>
  propagation.extract(context.active(), headers ?? {});
