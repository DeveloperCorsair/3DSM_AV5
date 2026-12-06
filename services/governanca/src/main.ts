import './instrumentation';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Auditoria, tamanho } from './armazenamento';
import { Docker, Instancia } from './docker';
import { env, envInt } from './lib/config';
import { correlation } from './lib/context';
import { errorMessage } from './lib/errors';
import { configSchema, EXCHANGE_GOVERNANCA, novaOrdem } from './lib/governanca';
import { asyncHandler, closeServer, createApp, finalizeApp, registerShutdown, startServer } from './lib/http';
import { createLogger } from './lib/logger';
import { counter, gauge } from './lib/metrics';
import { RabbitClient } from './lib/rabbit';
import { sleep } from './lib/util';
import { lerParametros } from './parametros';
import { CONSULTAS, consultar } from './prometheus';
import { Acao, avaliar, Estado, estadoInicial, Observacao } from './regras';

const SERVICE = 'cinebridge-governanca';
const log = createLogger(SERVICE);

const ESCALAVEIS = ['cinebridge-api', 'cinebridge-profissionais', 'cinebridge-projetos', 'cinebridge-notificacoes'];

const acoesTotal = counter('cinebridge_governanca_acoes_total', 'Ações autônomas executadas', ['acao', 'servico']);
const configGauge = gauge('cinebridge_governanca_config', 'Configuração dinâmica em vigor', ['parametro']);
const replicasGauge = gauge('cinebridge_replicas', 'Instâncias em execução por serviço', ['servico']);
const cpuGauge = gauge('cinebridge_container_cpu_percent', 'CPU por container (100 = um núcleo)', ['container', 'servico']);
const memGauge = gauge('cinebridge_container_memoria_bytes', 'Memória por container', ['container', 'servico']);
const volumeGauge = gauge('cinebridge_armazenamento_bytes', 'Dados de observabilidade em disco', ['origem']);
for (const acao of ['alternar_estrategia', 'ajustar_cache', 'reduzir_volume', 'restaurar_volume']) {
  acoesTotal.inc({ acao, servico: acao.includes('volume') ? '*' : 'cinebridge-api' }, 0);
}
for (const servico of ESCALAVEIS) for (const acao of ['escalar', 'reduzir_replicas']) acoesTotal.inc({ acao, servico }, 0);

async function main(): Promise<void> {
  const p = lerParametros();
  const prometheus = env('PROMETHEUS_URL', 'http://prometheus:9090');
  const loki = env('LOKI_URL', 'http://loki:3100');
  const dir = env('DADOS_DIR', '/dados/governanca');
  const volumes: Record<string, string> = {
    loki: env('LOKI_DADOS', '/dados/loki'),
    jaeger: env('JAEGER_DADOS', '/dados/jaeger'),
  };
  await mkdir(dir, { recursive: true });
  const arquivoEstado = join(dir, 'estado.json');
  const auditoria = new Auditoria(dir);
  const docker = new Docker(process.env.COMPOSE_PROJECT);

  // O estado sobrevive a reinicializações (volume), para não "esquecer" decisões em vigor.
  let estado: Estado = estadoInicial();
  try {
    const salvo = JSON.parse(await readFile(arquivoEstado, 'utf8')) as Estado;
    configSchema.parse(salvo.config);
    estado = { ...salvo, desde: {} };
    log.info('Estado anterior restaurado', estado.config);
  } catch {
    log.info('Iniciando com a configuração padrão');
  }

  const rabbit = new RabbitClient(env('RABBITMQ_URL'), log);
  rabbit.addSetup(async (ch) => {
    await ch.assertExchange(EXCHANGE_GOVERNANCA, 'fanout', { durable: true });
  });

  const publicarConfig = (motivo: string) => rabbit.broadcast(EXCHANGE_GOVERNANCA, novaOrdem(estado.config, motivo));

  /** Coleta CPU/memória pela API do Docker e o tamanho dos volumes; o Prometheus raspa estes valores. */
  async function coletarInfra(): Promise<Instancia[] | undefined> {
    for (const [origem, caminho] of Object.entries(volumes)) {
      try {
        volumeGauge.set({ origem }, await tamanho(caminho));
      } catch {
        volumeGauge.remove({ origem });
      }
    }
    try {
      const instancias = await docker.instancias();
      const usos = await Promise.all(
        instancias.map(async (i) => ({ i, uso: await docker.uso(i.id).catch(() => undefined) })),
      );
      cpuGauge.reset();
      memGauge.reset();
      for (const { i, uso } of usos) {
        if (!uso) continue;
        const labels = { container: i.nome, servico: i.servico };
        cpuGauge.set(labels, uso.cpu);
        memGauge.set(labels, uso.memoria);
      }
      for (const servico of ESCALAVEIS) replicasGauge.set({ servico }, instancias.filter((i) => i.servico === servico).length);
      return instancias;
    } catch (e) {
      cpuGauge.reset();
      memGauge.reset();
      log.warn('API do Docker indisponível: escalonamento suspenso', errorMessage(e));
      return undefined;
    }
  }

  async function observar(instancias: Instancia[] | undefined): Promise<Observacao> {
    const um = async (q: string) => (await consultar(prometheus, q))[0]?.valor;
    const [latenciaP95S, cacheHit, cacheConsultas, volumeBytes, crescimentoBytesHora, cpus] = await Promise.all([
      um(CONSULTAS.latenciaP95),
      um(CONSULTAS.cacheHit),
      um(CONSULTAS.cacheConsultas),
      um(CONSULTAS.volume),
      um(CONSULTAS.crescimento),
      consultar(prometheus, CONSULTAS.cpu),
    ]);
    const cpu: Observacao['cpu'] = {};
    const replicasExtras: Observacao['replicasExtras'] = {};
    if (instancias) {
      for (const servico of ESCALAVEIS) {
        cpu[servico] = cpus.find((s) => s.labels.servico === servico)?.valor;
        replicasExtras[servico] = instancias.filter((i) => i.servico === servico && i.replica).length;
      }
    }
    return { latenciaP95S, cacheHit, cacheConsultas, volumeBytes, crescimentoBytesHora, cpu, replicasExtras };
  }

  async function executar(acao: Acao): Promise<unknown> {
    if (acao.tipo === 'escalar') return { criado: await docker.criarReplica(acao.servico) };
    if (acao.tipo === 'reduzir_replicas') return { removidos: await docker.removerReplicas(acao.servico) };
    if (acao.tipo === 'reduzir_volume') {
      // Rotação: compacta a auditoria e pede ao Loki a exclusão dos logs mais antigos.
      // Os traces são contidos pela amostragem menor e expiram pelo TTL do Jaeger (badger).
      await auditoria.rotacionar();
      const fim = Math.floor(Date.now() / 1000) - p.logsRetencaoReduzidaH * 3600;
      const query = encodeURIComponent('{servico=~".+"}');
      const inicio = fim - 30 * 86400; // cobre com folga a retenção de 7 dias
      try {
        const res = await fetch(`${loki}/loki/api/v1/delete?query=${query}&start=${inicio}&end=${fim}`, {
          method: 'POST',
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return { falhaExclusaoLoki: `${res.status}: ${await res.text()}` };
        return { exclusaoLogsAnterioresA: new Date(fim * 1000).toISOString(), statusLoki: res.status };
      } catch (e) {
        return { falhaExclusaoLoki: errorMessage(e) };
      }
    }
    await publicarConfig(acao.motivo);
    return undefined;
  }

  async function registrar(acao: Acao, resultado: unknown, sucesso: boolean): Promise<void> {
    const { tipo: nomeAcao, ...detalhes } = acao;
    const entrada = { id: randomUUID(), timestamp: new Date().toISOString(), tipo: 'auditoria', acao: nomeAcao, sucesso, ...detalhes, resultado };
    if (sucesso) acoesTotal.inc({ acao: acao.tipo, servico: acao.servico });
    // nível "warn" para a auditoria continuar visível mesmo com o volume de logs reduzido
    log.warn(`AUDITORIA ${acao.tipo} (${acao.servico}): ${acao.motivo}`, entrada);
    await auditoria.registrar(entrada);
  }

  async function ciclo(): Promise<void> {
    const instancias = await coletarInfra();
    const { estado: novo, acoes } = avaliar(estado, await observar(instancias), Date.now(), p);
    estado = novo;
    for (const acao of acoes) {
      try {
        const resultado = await executar(acao);
        // ordens de volume precisam chegar aos serviços além da rotação
        if (acao.tipo === 'reduzir_volume') await publicarConfig(acao.motivo);
        await registrar(acao, resultado, true);
      } catch (e) {
        await registrar(acao, { erro: errorMessage(e) }, false);
      }
    }
    for (const [parametro, valor] of Object.entries({
      estrategia_rapida: estado.config.estrategia === 'orcamento' ? 1 : 0,
      cache_ttl_segundos: estado.config.cacheTtlSegundos,
      cache_max_entradas: estado.config.cacheMaxEntradas,
      trace_sample_ratio: estado.config.traceSampleRatio,
      volume_reduzido: estado.volumeReduzido ? 1 : 0,
    })) {
      configGauge.set({ parametro }, valor);
    }
    await writeFile(arquivoEstado, JSON.stringify(estado));
    // republicado a cada ciclo: réplicas novas ou reiniciadas recebem a configuração vigente
    await publicarConfig('sincronização periódica');
  }

  const app = createApp(SERVICE, { rabbitmq: async () => rabbit.isReady() });
  app.get('/estado', (_req, res) => res.json({ ...estado, parametros: p }));
  app.get(
    '/auditoria',
    asyncHandler(async (req, res) => {
      res.json(await auditoria.ultimas(Math.min(Number(req.query.limite) || 50, 500)));
    }),
  );
  finalizeApp(app, log);
  const server = await startServer(app, envInt('PORT', 3004), log);

  let parar = false;
  registerShutdown(log, [
    async () => {
      parar = true;
    },
    // réplicas não pertencem ao Compose: sem isto, "docker compose down" não conseguiria remover a rede
    async () => void (await docker.removerReplicas()),
    () => closeServer(server),
    () => rabbit.close(),
  ]);

  await rabbit.start();
  while (!parar) {
    await correlation.run(randomUUID(), () => ciclo().catch((e) => log.error('Falha no ciclo de governança', errorMessage(e))));
    await sleep(p.intervaloS * 1000);
  }
}

main().catch((e) => {
  log.error('Falha fatal na inicialização', e);
  process.exit(1);
});
