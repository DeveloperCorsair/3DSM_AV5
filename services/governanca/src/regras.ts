import { CONFIG_PADRAO, ConfigDinamica } from './lib/governanca';
import { Parametros } from './parametros';

export interface Estado {
  config: ConfigDinamica;
  /** instante (ms) desde o qual cada condição está continuamente verdadeira */
  desde: Record<string, number>;
  /** instante (ms) da última ação de cada regra */
  ultima: Record<string, number>;
  volumeReduzido: boolean;
}

export const estadoInicial = (): Estado => ({
  config: { ...CONFIG_PADRAO },
  desde: {},
  ultima: {},
  volumeReduzido: false,
});

/** `undefined` significa "sem dado": nenhuma regra age sobre ausência de informação. */
export interface Observacao {
  latenciaP95S?: number;
  cacheHit?: number;
  cacheConsultas?: number;
  cpu: Record<string, number | undefined>;
  replicasExtras: Record<string, number>;
  volumeBytes?: number;
  crescimentoBytesHora?: number;
}

export interface Acao {
  tipo:
    | 'alternar_estrategia'
    | 'ajustar_cache'
    | 'escalar'
    | 'reduzir_replicas'
    | 'reduzir_volume'
    | 'restaurar_volume';
  servico: string;
  motivo: string;
  valorObservado: number;
  antes: unknown;
  depois: unknown;
}

/** true quando a condição se mantém, sem interrupção, há pelo menos `janelaS` segundos. */
function sustentada(e: Estado, chave: string, condicao: boolean, agora: number, janelaS: number): boolean {
  if (!condicao) {
    delete e.desde[chave];
    return false;
  }
  e.desde[chave] ??= agora;
  return agora - e.desde[chave] >= janelaS * 1000;
}

const pct = (v: number): string => `${(v * 100).toFixed(1)}%`;

/** Função pura: recebe o estado e as métricas, devolve o novo estado e as ações a executar. */
export function avaliar(anterior: Estado, o: Observacao, agora: number, p: Parametros) {
  const e: Estado = structuredClone(anterior);
  const acoes: Acao[] = [];
  const c = e.config;

  // 1) Estratégia de recomendação
  if (c.estrategia === 'ponderada') {
    const lenta = o.latenciaP95S !== undefined && o.latenciaP95S > p.latenciaLimiteS;
    if (sustentada(e, 'latencia', lenta, agora, p.latenciaJanelaS)) {
      c.estrategia = 'orcamento';
      e.ultima.estrategia = agora;
      delete e.desde.latencia;
      acoes.push({
        tipo: 'alternar_estrategia',
        servico: 'cinebridge-api',
        motivo: `latência p95 acima de ${p.latenciaLimiteS}s por ${p.latenciaJanelaS}s`,
        valorObservado: o.latenciaP95S as number,
        antes: 'ponderada',
        depois: 'orcamento',
      });
    }
  } else if (agora - (e.ultima.estrategia ?? 0) >= p.retornoEstrategiaS * 1000) {
    c.estrategia = 'ponderada';
    e.ultima.estrategia = agora;
    acoes.push({
      tipo: 'alternar_estrategia',
      servico: 'cinebridge-api',
      motivo: `nova tentativa com a estratégia principal após ${p.retornoEstrategiaS}s`,
      valorObservado: o.latenciaP95S ?? 0,
      antes: 'orcamento',
      depois: 'ponderada',
    });
  }

  // 2) Cache
  const amostraOk = o.cacheHit !== undefined && (o.cacheConsultas ?? 0) >= p.cacheAmostraMin;
  if (amostraOk && agora - (e.ultima.cache ?? 0) >= p.cacheEsperaS * 1000) {
    const hit = o.cacheHit as number;
    const antes = { ttl: c.cacheTtlSegundos, entradas: c.cacheMaxEntradas };
    let motivo = '';
    if (hit < p.cacheHitMin) {
      c.cacheTtlSegundos = Math.min(c.cacheTtlSegundos * 2, p.cacheTtlMax);
      c.cacheMaxEntradas = Math.min(c.cacheMaxEntradas * 2, p.cacheEntradasMax);
      motivo = `taxa de acerto ${pct(hit)} abaixo de ${pct(p.cacheHitMin)}`;
    } else if (hit > p.cacheHitMax) {
      c.cacheTtlSegundos = Math.max(Math.floor(c.cacheTtlSegundos / 2), p.cacheTtlMin);
      motivo = `taxa de acerto ${pct(hit)} acima de ${pct(p.cacheHitMax)}`;
    }
    const depois = { ttl: c.cacheTtlSegundos, entradas: c.cacheMaxEntradas };
    if (motivo && (antes.ttl !== depois.ttl || antes.entradas !== depois.entradas)) {
      e.ultima.cache = agora;
      acoes.push({ tipo: 'ajustar_cache', servico: 'cinebridge-api', motivo, valorObservado: hit, antes, depois });
    }
  }

  // 3) Escalonamento horizontal
  for (const [servico, cpu] of Object.entries(o.cpu)) {
    const extras = o.replicasExtras[servico] ?? 0;
    const alta = sustentada(e, `cpuAlta:${servico}`, cpu !== undefined && cpu > p.cpuAlta, agora, p.cpuJanelaAltaS);
    const baixa = sustentada(
      e,
      `cpuBaixa:${servico}`,
      cpu !== undefined && cpu < p.cpuBaixa && extras > 0,
      agora,
      p.cpuJanelaBaixaS,
    );
    if (alta && extras < p.replicasExtrasMax) {
      delete e.desde[`cpuAlta:${servico}`]; // a próxima réplica exige uma nova janela completa
      acoes.push({
        tipo: 'escalar',
        servico,
        motivo: `CPU média acima de ${p.cpuAlta}% por ${p.cpuJanelaAltaS}s`,
        valorObservado: cpu as number,
        antes: extras,
        depois: extras + 1,
      });
    } else if (baixa) {
      delete e.desde[`cpuBaixa:${servico}`];
      acoes.push({
        tipo: 'reduzir_replicas',
        servico,
        motivo: `CPU média abaixo de ${p.cpuBaixa}% por ${p.cpuJanelaBaixaS}s`,
        valorObservado: cpu as number,
        antes: extras,
        depois: 0,
      });
    }
  }

  // 4) Volume de logs e rastreamentos
  if (o.volumeBytes !== undefined) {
    const crescimento = o.crescimentoBytesHora ?? 0;
    // o tamanho total age na hora; o crescimento precisa se manter, para ignorar picos (ex.: partida do Jaeger)
    const acelerado = sustentada(e, 'crescimento', crescimento > p.crescimentoLimiteBytesHora, agora, p.crescimentoJanelaS);
    const excesso = o.volumeBytes > p.volumeLimiteBytes || acelerado;
    const folga = o.volumeBytes < p.volumeLimiteBytes * 0.8 && crescimento < p.crescimentoLimiteBytesHora * 0.5;
    const motivo = `volume ${(o.volumeBytes / 1048576).toFixed(0)} MB, crescimento ${(crescimento / 1048576).toFixed(0)} MB/h`;
    const normal = { logLevel: 'info', traceSampleRatio: 1 };
    const reduzido = { logLevel: 'warn', traceSampleRatio: p.traceReduzido };
    if (!e.volumeReduzido && excesso) {
      e.volumeReduzido = true;
      Object.assign(c, reduzido);
      acoes.push({ tipo: 'reduzir_volume', servico: '*', motivo, valorObservado: o.volumeBytes, antes: normal, depois: reduzido });
    } else if (e.volumeReduzido && sustentada(e, 'folga', folga, agora, p.cacheEsperaS)) {
      e.volumeReduzido = false;
      delete e.desde.folga;
      Object.assign(c, normal);
      acoes.push({ tipo: 'restaurar_volume', servico: '*', motivo, valorObservado: o.volumeBytes, antes: reduzido, depois: normal });
    }
  }

  return { estado: e, acoes };
}
