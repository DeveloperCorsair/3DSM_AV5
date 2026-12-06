import { Pool } from 'pg';
import { Logger } from './lib/logger';
import { dbGauge } from './lib/metrics';

/** Métricas de domínio. Valem para o banco inteiro: com réplicas, agregue com max(), não sum(). */
export function registrarMetricas(pool: Pool, log: Logger): void {
  dbGauge('cinebridge_profissionais_total', 'Profissionais cadastrados', [], async () => {
    const { rows } = await pool.query<{ total: string }>('SELECT COUNT(*) AS total FROM profissionais');
    return [{ value: Number(rows[0].total) }];
  }, log);

  dbGauge('cinebridge_profissionais_por_especialidade', 'Profissionais por especialidade (função)', ['especialidade'], async () => {
    const { rows } = await pool.query<{ funcao: string; total: string }>(
      'SELECT funcao, COUNT(*) AS total FROM profissionais GROUP BY funcao',
    );
    return rows.map((r) => ({ labels: { especialidade: r.funcao }, value: Number(r.total) }));
  }, log);
}
