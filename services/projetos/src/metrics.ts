import { Pool } from 'pg';
import { Logger } from './lib/logger';
import { dbGauge } from './lib/metrics';

/** Métricas de domínio. Valem para o banco inteiro: com réplicas, agregue com max(), não sum(). */
export function registrarMetricas(pool: Pool, log: Logger, taxaPlataforma: number): void {
  dbGauge('cinebridge_projetos_ativos', 'Projetos não finalizados por gênero', ['genero'], async () => {
    const { rows } = await pool.query<{ genero: string; total: string }>(
      "SELECT genero, COUNT(*) AS total FROM projetos WHERE status <> 'finalizado' GROUP BY genero",
    );
    return rows.map((r) => ({ labels: { genero: r.genero }, value: Number(r.total) }));
  }, log);

  dbGauge('cinebridge_receita_potencial_reais', 'Orçamento dos projetos ativos x taxa da plataforma', [], async () => {
    const { rows } = await pool.query<{ total: string }>(
      "SELECT COALESCE(SUM(orcamento), 0) AS total FROM projetos WHERE status <> 'finalizado'",
    );
    return [{ value: Number(rows[0].total) * taxaPlataforma }];
  }, log);
}
