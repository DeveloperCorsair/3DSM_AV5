#!/usr/bin/env node
/** Gera os três painéis do Grafana. Edite aqui e rode: node scripts/gerar-dashboards.js */
const fs = require('node:fs');
const path = require('node:path');

const PROM = { type: 'prometheus', uid: 'prometheus' };
const LOKI = { type: 'loki', uid: 'loki' };
const VERDE = { color: 'green', value: null };
const limiares = (amarelo, vermelho) => [VERDE, { color: 'orange', value: amarelo }, { color: 'red', value: vermelho }];

const alvos = (lista, ds) =>
  lista.map(([expr, legendFormat], i) => ({ datasource: ds, refId: String.fromCharCode(65 + i), expr, legendFormat }));

function serie(title, queries, { unit = 'short', w = 12, h = 8, steps, description } = {}) {
  return {
    type: 'timeseries', title, description, w, h, datasource: PROM,
    targets: alvos(queries, PROM),
    fieldConfig: {
      defaults: {
        unit,
        custom: { fillOpacity: 10, showPoints: 'never', thresholdsStyle: { mode: steps ? 'line+area' : 'off' } },
        thresholds: { mode: 'absolute', steps: steps ?? [VERDE] },
      },
      overrides: [],
    },
    options: { legend: { displayMode: 'list', placement: 'bottom' }, tooltip: { mode: 'multi' } },
  };
}

function numero(title, expr, { unit = 'short', w = 6, h = 4, steps, decimals, description } = {}) {
  return {
    type: 'stat', title, description, w, h, datasource: PROM,
    targets: alvos([[expr, '']], PROM),
    fieldConfig: { defaults: { unit, decimals, noValue: 'sem dados', thresholds: { mode: 'absolute', steps: steps ?? [VERDE] } }, overrides: [] },
    options: { colorMode: steps ? 'background' : 'value', graphMode: 'area', reduceOptions: { calcs: ['lastNotNull'] } },
  };
}

function barras(title, expr, legend, { unit = 'short', w = 12, h = 8, max } = {}) {
  return {
    type: 'bargauge', title, w, h, datasource: PROM,
    targets: alvos([[expr, legend]], PROM).map((t) => ({ ...t, instant: true })),
    fieldConfig: { defaults: { unit, min: 0, max, thresholds: { mode: 'absolute', steps: [VERDE] } }, overrides: [] },
    options: { orientation: 'horizontal', displayMode: 'gradient', reduceOptions: { calcs: ['lastNotNull'] } },
  };
}

const alertas = {
  type: 'table', title: 'Alertas ativos (limiares críticos)', w: 24, h: 6, datasource: PROM,
  targets: [{ datasource: PROM, refId: 'A', expr: 'ALERTS{alertstate="firing"}', format: 'table', instant: true }],
  fieldConfig: { defaults: { noValue: 'Nenhum alerta ativo' }, overrides: [] },
  transformations: [{ id: 'organize', options: { excludeByName: { Time: true, Value: true, __name__: true, alertstate: true, instance: true } } }],
  options: {},
};

const logs = (title, expr) => ({
  type: 'logs', title, w: 24, h: 10, datasource: LOKI, targets: alvos([[expr, '']], LOKI),
  options: { showTime: true, wrapLogMessage: true, enableLogDetails: true, sortOrder: 'Descending' },
});

/** Posiciona os painéis em uma grade de 24 colunas. */
function montar(uid, title, panels, annotations = []) {
  let x = 0, y = 0, altura = 0;
  const posicionados = panels.map(({ w, h, ...p }, i) => {
    if (x + w > 24) { x = 0; y += altura; altura = 0; }
    const gridPos = { x, y, w, h };
    x += w; altura = Math.max(altura, h);
    return { id: i + 1, ...p, gridPos };
  });
  return {
    uid, title, tags: ['cinebridge'], schemaVersion: 39, refresh: '10s', editable: true, graphTooltip: 1,
    time: { from: 'now-1h', to: 'now' }, annotations: { list: annotations }, panels: posicionados,
  };
}

const todas = (m) => `sum by (servico) (rate(${m}[5m]))`;

const saude = montar('cb-saude', 'Saúde Operacional', [
  numero('Serviços no ar', 'sum(up{job=~"cinebridge-.*"})', { steps: [{ color: 'red', value: null }, { color: 'green', value: 5 }] }),
  numero('Alertas ativos', 'count(ALERTS{alertstate="firing"}) or vector(0)', { steps: [VERDE, { color: 'red', value: 1 }] }),
  numero('Mensagens prontas nas filas', 'sum(rabbitmq_queue_messages_ready{queue!~".*[.]dlq"})', { steps: limiares(50, 100) }),
  numero('Mensagens em DLQ', 'sum(rabbitmq_queue_messages_ready{queue=~".*[.]dlq"})', { steps: [VERDE, { color: 'red', value: 1 }] }),
  alertas,
  serie('Latência HTTP p50 por serviço', [['histogram_quantile(0.5, sum by (le, servico) (rate(http_request_duration_seconds_bucket[5m])))', '{{servico}} HTTP'], ['histogram_quantile(0.5, sum by (le, servico) (rate(rabbitmq_operation_duration_seconds_bucket[5m])))', '{{servico}} fila']], { unit: 's', w: 8, steps: limiares(1, 2) }),
  serie('Latência p90 por serviço', [['histogram_quantile(0.9, sum by (le, servico) (rate(http_request_duration_seconds_bucket[5m])))', '{{servico}} HTTP'], ['histogram_quantile(0.9, sum by (le, servico) (rate(rabbitmq_operation_duration_seconds_bucket[5m])))', '{{servico}} fila']], { unit: 's', w: 8, steps: limiares(1, 2) }),
  serie('Latência p99 por serviço', [['histogram_quantile(0.99, sum by (le, servico) (rate(http_request_duration_seconds_bucket[5m])))', '{{servico}} HTTP'], ['histogram_quantile(0.99, sum by (le, servico) (rate(rabbitmq_operation_duration_seconds_bucket[5m])))', '{{servico}} fila']], { unit: 's', w: 8, steps: limiares(1, 2) }),
  serie('Taxa de erros HTTP (5xx)', [[`(${todas('http_requests_total{status=~"5.."}')} or ${todas('http_requests_total')} * 0) / ${todas('http_requests_total')}`, '{{servico}}']], { unit: 'percentunit', steps: limiares(0.01, 0.05) }),
  serie('Taxa de erros no processamento de mensagens', [[`(${todas('rabbitmq_operations_total{resultado="erro"}')} or ${todas('rabbitmq_operations_total')} * 0) / ${todas('rabbitmq_operations_total')}`, '{{servico}}']], { unit: 'percentunit', steps: limiares(0.01, 0.05) }),
  serie('CPU por container (100% = 1 núcleo)', [['cinebridge_container_cpu_percent', '{{container}}']], { unit: 'percent', steps: limiares(50, 70) }),
  serie('Memória por container', [['cinebridge_container_memoria_bytes', '{{container}}']], { unit: 'bytes' }),
  serie('Fila do RabbitMQ: prontas', [['sum by (queue) (rabbitmq_queue_messages_ready{queue!~"resposta.*|governanca.*"})', '{{queue}}']], { steps: limiares(50, 100) }),
  serie('Fila do RabbitMQ: em processamento', [['sum by (queue) (rabbitmq_queue_messages_unacked{queue!~"resposta.*|governanca.*"})', '{{queue}}']]),
  serie('Memória heap usada', [['sum by (servico) (nodejs_heap_size_used_bytes)', '{{servico}}']], { unit: 'bytes' }),
  serie('Tamanho médio do payload enviado', [['sum by (servico) (rate(http_response_size_bytes_sum[5m])) / sum by (servico) (rate(http_response_size_bytes_count[5m]))', '{{servico}}']], { unit: 'bytes' }),
  logs('Logs de aviso e erro', '{servico=~"cinebridge-.*"} | json | level=~"warn|error"'),
]);

const negocio = montar('cb-negocio', 'Inteligência de Negócio', [
  numero('Recomendações na última hora', 'max(cinebridge_recomendacoes_ultima_hora)'),
  numero('Taxa geral de aceitação de convites', 'avg(max by (profissional) (cinebridge_taxa_aceitacao))', { unit: 'percentunit', decimals: 1, description: 'Média entre os 20 profissionais mais indicados' }),
  numero('Tempo médio de formação de equipe', 'max(cinebridge_tempo_formacao_equipe_segundos)', { unit: 's', description: 'Da criação do projeto até os convites aceitos cobrirem todas as competências' }),
  numero('Receita potencial', 'max(cinebridge_receita_potencial_reais)', { unit: 'currencyBRL', decimals: 2, description: 'Orçamento dos projetos ativos x TAXA_PLATAFORMA (10%)' }),
  serie('Recomendações geradas por hora', [['max(cinebridge_recomendacoes_ultima_hora)', 'últimos 60 min']], { w: 16 }),
  numero('Equipes formadas', 'max(cinebridge_equipes_formadas)', { w: 8, h: 8 }),
  barras('Taxa de aceitação por profissional', 'sort_desc(max by (profissional) (cinebridge_taxa_aceitacao))', '{{profissional}}', { unit: 'percentunit', max: 1, h: 10 }),
  barras('Projetos ativos por gênero', 'sort_desc(max by (genero) (cinebridge_projetos_ativos))', '{{genero}}', { h: 10 }),
  numero('Profissionais cadastrados', 'max(cinebridge_profissionais_total)', { w: 8, h: 8 }),
  barras('Profissionais por especialidade', 'sort_desc(max by (especialidade) (cinebridge_profissionais_por_especialidade))', '{{especialidade}}', { w: 16 }),
  serie('Receita potencial ao longo do tempo', [['max(cinebridge_receita_potencial_reais)', 'R$']], { unit: 'currencyBRL' }),
  serie('Taxa de entrega de notificações por canal', [['sum by (canal) (rate(cinebridge_notificacoes_total{resultado="entregue"}[5m])) / sum by (canal) (rate(cinebridge_notificacoes_total[5m]))', '{{canal}}']], { unit: 'percentunit' }),
]);

const anotacao = (name, acao, iconColor) => ({
  name, datasource: PROM, enable: true, iconColor, step: '10s',
  expr: `increase(cinebridge_governanca_acoes_total{acao=~"${acao}"}[20s]) > 0`,
  titleFormat: name, textFormat: '{{acao}} {{servico}}',
});

const evolucao = montar('cb-evolucao', 'Evolução Dinâmica', [
  serie('Latência p95 por algoritmo', [['histogram_quantile(0.95, sum by (le, estrategia) (rate(cinebridge_recomendacao_duracao_segundos_bucket[1m])))', '{{estrategia}}']], { unit: 's', steps: limiares(1, 2) }),
  serie('Estratégia ativa (1 = em uso)', [['max by (estrategia) (cinebridge_estrategia_ativa)', '{{estrategia}}']]),
  serie('Tempo médio de execução por algoritmo', [['sum by (estrategia) (rate(cinebridge_recomendacao_duracao_segundos_sum[5m])) / sum by (estrategia) (rate(cinebridge_recomendacao_duracao_segundos_count[5m]))', '{{estrategia}}']], { unit: 's', w: 8 }),
  serie('Precisão: competências cobertas', [['sum by (estrategia) (rate(cinebridge_recomendacao_cobertura_sum[5m])) / sum by (estrategia) (rate(cinebridge_recomendacao_cobertura_count[5m]))', '{{estrategia}}']], { unit: 'percentunit', w: 8 }),
  serie('Precisão: convites aceitos por recomendação', [['sum by (estrategia) (increase(cinebridge_convites_aceitos_total[1h])) / sum by (estrategia) (increase(cinebridge_recomendacoes_total[1h]))', '{{estrategia}}']], { w: 8 }),
  serie('Cache: taxa de acerto (limiares 30% e 80%)', [['sum(rate(cinebridge_cache_requests_total{resultado="hit"}[5m])) / sum(rate(cinebridge_cache_requests_total[5m]))', 'acerto']], { unit: 'percentunit', steps: [{ color: 'red', value: null }, { color: 'green', value: 0.3 }, { color: 'orange', value: 0.8 }] }),
  serie('Cache: TTL e capacidade', [['max(cinebridge_cache_ttl_segundos)', 'TTL (s)'], ['max(cinebridge_cache_max_entradas)', 'capacidade'], ['sum(cinebridge_cache_entradas)', 'entradas em uso']]),
  serie('Efeito do cache: latência média da recomendação x acerto', [['sum(rate(cinebridge_recomendacao_duracao_segundos_sum[5m])) / sum(rate(cinebridge_recomendacao_duracao_segundos_count[5m]))', 'latência média (s)'], ['sum(rate(cinebridge_cache_requests_total{resultado="hit"}[5m])) / sum(rate(cinebridge_cache_requests_total[5m]))', 'taxa de acerto (0 a 1)']], { w: 24 }),
  serie('Réplicas por serviço', [['cinebridge_replicas', '{{servico}}']]),
  serie('CPU média por serviço (limiares 30% e 70%)', [['avg by (servico) (cinebridge_container_cpu_percent{servico=~"cinebridge-(api|profissionais|projetos|notificacoes)"})', '{{servico}}']], { unit: 'percent', steps: limiares(50, 70) }),
  serie('Volume de dados de observabilidade', [['cinebridge_armazenamento_bytes', '{{origem}}']], { unit: 'bytes' }),
  serie('Amostragem de traces', [['min by (servico) (cinebridge_trace_sample_ratio)', '{{servico}}']], { unit: 'percentunit' }),
  serie('Ações da governança (acumulado)', [['sum by (acao) (cinebridge_governanca_acoes_total)', '{{acao}}']], { w: 24 }),
  logs('Log de auditoria', '{servico="cinebridge-governanca"} |= "AUDITORIA"'),
], [
  anotacao('Troca de estratégia', 'alternar_estrategia', 'purple'),
  anotacao('Ajuste de cache', 'ajustar_cache', 'blue'),
  anotacao('Escalonamento', 'escalar|reduzir_replicas', 'orange'),
  anotacao('Volume de dados', 'reduzir_volume|restaurar_volume', 'red'),
]);

const destino = path.resolve(__dirname, '..', 'observability', 'grafana', 'dashboards');
for (const [nome, painel] of Object.entries({ 'saude-operacional': saude, 'inteligencia-negocio': negocio, 'evolucao-dinamica': evolucao })) {
  fs.writeFileSync(path.join(destino, `${nome}.json`), `${JSON.stringify(painel, null, 2)}\n`);
}
console.log('3 painéis gerados em observability/grafana/dashboards');
