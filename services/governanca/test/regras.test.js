const test = require('node:test');
const assert = require('node:assert');
const { avaliar, estadoInicial } = require('../dist/regras');
const { lerParametros } = require('../dist/parametros');

const p = lerParametros();
const obs = (extra = {}) => ({ cpu: {}, replicasExtras: {}, ...extra });
/** aplica a mesma observação nos instantes informados (em segundos) */
function rodar(instantes, o, inicial = estadoInicial()) {
  let estado = inicial;
  const historico = [];
  for (const t of instantes) {
    const r = avaliar(estado, o, 1e12 + t * 1000, p);
    estado = r.estado;
    historico.push(...r.acoes.map((a) => ({ t, ...a })));
  }
  return { estado, historico };
}

test('latência alta só troca a estratégia depois de 5 minutos contínuos', () => {
  assert.strictEqual(rodar([0, 150, 299], obs({ latenciaP95S: 2.5 })).historico.length, 0);
  const r = rodar([0, 150, 300], obs({ latenciaP95S: 2.5 }));
  assert.strictEqual(r.estado.config.estrategia, 'orcamento');
  assert.strictEqual(r.historico[0].tipo, 'alternar_estrategia');
});

test('uma interrupção (ou falta de dado) zera a contagem', () => {
  let r = rodar([0, 200], obs({ latenciaP95S: 3 }));
  r = rodar([250], obs(), r.estado);
  r = rodar([300, 400], obs({ latenciaP95S: 3 }), r.estado);
  assert.strictEqual(r.estado.config.estrategia, 'ponderada');
});

test('volta à estratégia principal após o período de retorno', () => {
  const r = rodar([0, 300], obs({ latenciaP95S: 3 }));
  assert.strictEqual(rodar([300 + p.retornoEstrategiaS], obs(), r.estado).estado.config.estrategia, 'ponderada');
});

test('cache: acerto baixo aumenta TTL e tamanho; alto reduz TTL; respeita a espera', () => {
  const baixo = rodar([0, 10], obs({ cacheHit: 0.1, cacheConsultas: 100 }));
  assert.strictEqual(baixo.historico.length, 1);
  assert.strictEqual(baixo.estado.config.cacheTtlSegundos, 120);
  assert.strictEqual(baixo.estado.config.cacheMaxEntradas, 200);
  assert.strictEqual(rodar([0], obs({ cacheHit: 0.95, cacheConsultas: 100 })).estado.config.cacheTtlSegundos, 30);
});

test('cache: sem amostra suficiente ou entre os limiares nada muda', () => {
  assert.strictEqual(rodar([0], obs({ cacheHit: 0, cacheConsultas: 3 })).historico.length, 0);
  assert.strictEqual(rodar([0], obs({ cacheHit: 0.5, cacheConsultas: 100 })).historico.length, 0);
});

test('CPU alta por 10 minutos cria uma réplica; CPU baixa encerra as extras', () => {
  const alto = { cpu: { s: 90 }, replicasExtras: { s: 0 } };
  assert.strictEqual(rodar([0, 599], alto).historico.length, 0);
  assert.strictEqual(rodar([0, 600], alto).historico[0].tipo, 'escalar');
  const baixo = rodar([0, p.cpuJanelaBaixaS], { cpu: { s: 5 }, replicasExtras: { s: 2 } });
  assert.strictEqual(baixo.historico[0].tipo, 'reduzir_replicas');
  assert.strictEqual(baixo.historico[0].depois, 0);
});

test('CPU: respeita o máximo de réplicas e não encerra o container original', () => {
  assert.strictEqual(rodar([0, 600], { cpu: { s: 99 }, replicasExtras: { s: p.replicasExtrasMax } }).historico.length, 0);
  assert.strictEqual(rodar([0, 900], { cpu: { s: 1 }, replicasExtras: { s: 0 } }).historico.length, 0);
});

test('volume excessivo reduz logs/traces e restaura quando há folga', () => {
  const r = rodar([0], obs({ volumeBytes: p.volumeLimiteBytes * 2 }));
  assert.strictEqual(r.estado.config.logLevel, 'warn');
  assert.strictEqual(r.estado.config.traceSampleRatio, p.traceReduzido);
  const volta = rodar([100, 100 + p.cacheEsperaS], obs({ volumeBytes: 1000 }), r.estado);
  assert.strictEqual(volta.estado.config.logLevel, 'info');
});

test('crescimento do volume só age se for sustentado', () => {
  const rapido = obs({ volumeBytes: 1000, crescimentoBytesHora: p.crescimentoLimiteBytesHora * 2 });
  assert.strictEqual(rodar([0, p.crescimentoJanelaS - 1], rapido).historico.length, 0);
  assert.strictEqual(rodar([0, p.crescimentoJanelaS], rapido).historico[0].tipo, 'reduzir_volume');
});

test('auditoria continua legível depois da rotação compactada', async () => {
  const { Auditoria } = require('../dist/armazenamento');
  const dir = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'aud-'));
  const a = new Auditoria(dir);
  await a.registrar({ n: 1 });
  await a.rotacionar();
  await a.registrar({ n: 2 });
  assert.deepStrictEqual(await a.ultimas(10), [{ n: 2 }, { n: 1 }]);
});
