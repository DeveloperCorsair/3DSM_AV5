/** Executa uma consulta instantânea no Prometheus e devolve as séries com valor numérico válido. */
export async function consultar(base: string, query: string): Promise<Array<{ labels: Record<string, string>; valor: number }>> {
  const res = await fetch(`${base}/api/v1/query?query=${encodeURIComponent(query)}`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Prometheus respondeu ${res.status}`);
  const corpo = (await res.json()) as { data: { result: Array<{ metric: Record<string, string>; value: [number, string] }> } };
  return corpo.data.result
    .map((r) => ({ labels: r.metric, valor: Number(r.value[1]) }))
    .filter((r) => Number.isFinite(r.valor));
}

export const CONSULTAS = {
  latenciaP95:
    'histogram_quantile(0.95, sum by (le) (rate(cinebridge_recomendacao_duracao_segundos_bucket{estrategia="ponderada"}[1m])))',
  cacheHit:
    'sum(increase(cinebridge_cache_requests_total{resultado="hit"}[5m])) / sum(increase(cinebridge_cache_requests_total[5m]))',
  cacheConsultas: 'sum(increase(cinebridge_cache_requests_total[5m]))',
  cpu: 'avg by (servico) (cinebridge_container_cpu_percent)',
  volume: 'sum(cinebridge_armazenamento_bytes)',
  crescimento: 'sum(clamp_min(deriv(cinebridge_armazenamento_bytes[15m]), 0)) * 3600',
};
