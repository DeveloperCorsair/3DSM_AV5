import { envInt } from './lib/config';

/** Limiares do enunciado como padrão; as janelas podem ser encurtadas no ".env" para demonstrações. */
export const lerParametros = () => ({
  intervaloS: envInt('GOV_INTERVALO_S', 15),
  latenciaLimiteS: envInt('GOV_LATENCIA_LIMITE_MS', 2000) / 1000,
  latenciaJanelaS: envInt('GOV_LATENCIA_JANELA_S', 300),
  retornoEstrategiaS: envInt('GOV_RETORNO_ESTRATEGIA_S', 900),
  cacheHitMin: envInt('GOV_CACHE_HIT_MIN_PCT', 30) / 100,
  cacheHitMax: envInt('GOV_CACHE_HIT_MAX_PCT', 80) / 100,
  cacheAmostraMin: envInt('GOV_CACHE_AMOSTRA_MIN', 20),
  cacheEsperaS: envInt('GOV_CACHE_ESPERA_S', 300),
  cacheTtlMin: 15,
  cacheTtlMax: 600,
  cacheEntradasMax: 1600,
  cpuAlta: envInt('GOV_CPU_ALTA_PCT', 70),
  cpuBaixa: envInt('GOV_CPU_BAIXA_PCT', 30),
  cpuJanelaAltaS: envInt('GOV_CPU_JANELA_ALTA_S', 600),
  cpuJanelaBaixaS: envInt('GOV_CPU_JANELA_BAIXA_S', 300),
  replicasExtrasMax: envInt('GOV_REPLICAS_EXTRAS_MAX', 3),
  volumeLimiteBytes: envInt('GOV_VOLUME_LIMITE_MB', 1024) * 1024 * 1024,
  crescimentoLimiteBytesHora: envInt('GOV_CRESCIMENTO_LIMITE_MB_H', 500) * 1024 * 1024,
  crescimentoJanelaS: envInt('GOV_CRESCIMENTO_JANELA_S', 300),
  traceReduzido: envInt('GOV_TRACE_REDUZIDO_PCT', 20) / 100,
  logsRetencaoReduzidaH: envInt('GOV_LOGS_RETENCAO_REDUZIDA_H', 24),
});
export type Parametros = ReturnType<typeof lerParametros>;
