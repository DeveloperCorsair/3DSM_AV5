import { Pool } from 'pg';
import { Logger } from './lib/logger';
import { counter, dbGauge, gauge, histogram } from './lib/metrics';

export const duracao = histogram('cinebridge_recomendacao_duracao_segundos', 'Tempo de execução de cada algoritmo', ['estrategia']);
export const cobertura = histogram(
  'cinebridge_recomendacao_cobertura',
  'Fração das competências requeridas cobertas pela equipe sugerida (precisão)',
  ['estrategia'],
  [0.25, 0.5, 0.75, 0.9, 1],
);
export const recomendacoesGeradas = counter('cinebridge_recomendacoes_total', 'Recomendações geradas', ['estrategia']);
export const convites = counter('cinebridge_convites_aceitos_total', 'Convites aceitos', ['estrategia']);
export const estrategiaAtiva = gauge('cinebridge_estrategia_ativa', '1 = estratégia em uso', ['estrategia']);
for (const estrategia of ['ponderada', 'orcamento']) {
  recomendacoesGeradas.inc({ estrategia }, 0);
  convites.inc({ estrategia }, 0);
}

/**
 * Uma equipe está formada quando os convites aceitos cobrem todas as competências requeridas.
 * Para cada projeto, toma o primeiro instante em que isso aconteceu.
 */
const SQL_TEMPO_FORMACAO = `
  WITH projetos AS (
    SELECT DISTINCT ON (projeto_id) projeto_id,
           (projeto->>'criadoEm')::timestamptz AS criado_em,
           ARRAY(SELECT jsonb_array_elements_text(projeto->'competenciasRequeridas')) AS requeridas
      FROM recomendacoes ORDER BY projeto_id, criado_em DESC
  ), formadas AS (
    SELECT p.projeto_id, p.criado_em, MIN(c.aceito_em) AS formada_em
      FROM projetos p
      JOIN convites_aceitos c ON c.projeto_id = p.projeto_id
     WHERE p.requeridas <@ ARRAY(
             SELECT unnest(a.competencias) FROM convites_aceitos a
              WHERE a.projeto_id = p.projeto_id AND a.aceito_em <= c.aceito_em)
     GROUP BY p.projeto_id, p.criado_em
  )
  SELECT COUNT(*) AS equipes, AVG(EXTRACT(EPOCH FROM (formada_em - criado_em))) AS media FROM formadas`;

export function registrarMetricas(pool: Pool, log: Logger): void {
  dbGauge('cinebridge_recomendacoes_ultima_hora', 'Recomendações geradas nos últimos 60 minutos', [], async () => {
    const { rows } = await pool.query<{ total: string }>(
      "SELECT COUNT(*) AS total FROM recomendacoes WHERE criado_em > now() - interval '1 hour'",
    );
    return [{ value: Number(rows[0].total) }];
  }, log);

  dbGauge('cinebridge_taxa_aceitacao', 'Convites aceitos / indicações, por profissional (20 mais indicados)', ['profissional'], async () => {
    const { rows } = await pool.query<{ nome: string; taxa: string }>(`
      WITH indicacoes AS (
        SELECT DISTINCT r.projeto_id, i->'profissional'->>'id' AS id, i->'profissional'->>'nome' AS nome
          FROM recomendacoes r, jsonb_array_elements(r.itens) i
      )
      SELECT MAX(i.nome) AS nome, COUNT(c.profissional_id)::float / COUNT(*) AS taxa
        FROM indicacoes i
        LEFT JOIN convites_aceitos c ON c.projeto_id = i.projeto_id AND c.profissional_id::text = i.id
       GROUP BY i.id ORDER BY COUNT(*) DESC LIMIT 20`);
    return rows.map((r) => ({ labels: { profissional: r.nome }, value: Number(r.taxa) }));
  }, log);

  dbGauge('cinebridge_equipes_formadas', 'Projetos com equipe formada', [], async () => {
    const { rows } = await pool.query<{ equipes: string }>(SQL_TEMPO_FORMACAO);
    return [{ value: Number(rows[0].equipes) }];
  }, log);

  dbGauge('cinebridge_tempo_formacao_equipe_segundos', 'Tempo médio entre criar o projeto e formar a equipe', [], async () => {
    const { rows } = await pool.query<{ media: string | null }>(SQL_TEMPO_FORMACAO);
    return rows[0].media === null ? [] : [{ value: Number(rows[0].media) }];
  }, log);
}
