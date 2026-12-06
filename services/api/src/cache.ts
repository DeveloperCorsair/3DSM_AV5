import { ConfigDinamica } from './lib/governanca';
import { counter, gauge } from './lib/metrics';

const consultas = counter('cinebridge_cache_requests_total', 'Consultas ao cache de candidatos', ['resultado']);
consultas.inc({ resultado: 'hit' }, 0);
consultas.inc({ resultado: 'miss' }, 0);
const ttlGauge = gauge('cinebridge_cache_ttl_segundos', 'Tempo de expiração do cache');
const maxGauge = gauge('cinebridge_cache_max_entradas', 'Capacidade do cache');
const tamanhoGauge = gauge('cinebridge_cache_entradas', 'Entradas armazenadas');
const ativoGauge = gauge('cinebridge_cache_ativo', '1 = cache ligado');

type ConfigCache = Pick<ConfigDinamica, 'cacheAtivo' | 'cacheTtlSegundos' | 'cacheMaxEntradas'>;

/** Cache LRU em memória com TTL e capacidade ajustáveis em tempo de execução. */
export class CacheDinamico<T> {
  private readonly dados = new Map<string, { valor: T; criadoEm: number }>();

  constructor(
    private config: ConfigCache,
    private readonly agora: () => number = Date.now,
  ) {
    this.configurar(config);
  }

  configurar(config: ConfigCache): void {
    this.config = config;
    if (!config.cacheAtivo) this.dados.clear();
    this.podar();
    ttlGauge.set(config.cacheTtlSegundos);
    maxGauge.set(config.cacheMaxEntradas);
    ativoGauge.set(config.cacheAtivo ? 1 : 0);
  }

  async obter(chave: string, carregar: () => Promise<T>): Promise<T> {
    if (!this.config.cacheAtivo) return carregar();
    const item = this.dados.get(chave);
    // a validade é calculada na leitura, então reduzir o TTL vale também para o que já está guardado
    if (item && this.agora() - item.criadoEm < this.config.cacheTtlSegundos * 1000) {
      this.dados.delete(chave);
      this.dados.set(chave, item);
      consultas.inc({ resultado: 'hit' });
      return item.valor;
    }
    consultas.inc({ resultado: 'miss' });
    const valor = await carregar();
    this.dados.delete(chave);
    this.dados.set(chave, { valor, criadoEm: this.agora() });
    this.podar();
    return valor;
  }

  limpar(): void {
    this.dados.clear();
    tamanhoGauge.set(0);
  }

  private podar(): void {
    while (this.dados.size > this.config.cacheMaxEntradas) {
      this.dados.delete(this.dados.keys().next().value as string);
    }
    tamanhoGauge.set(this.dados.size);
  }
}
