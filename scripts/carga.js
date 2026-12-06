#!/usr/bin/env node
/**
 * Gerador de carga para alimentar os painéis e acionar a governança.
 *   docker compose --profile test run --rm carga
 * Variáveis: DURACAO_S (300), CONCORRENCIA (4), PAUSA_MS (300), VARIAR (0..1: fração de pedidos
 * com competências aleatórias, que erram o cache), ATRASO_MS (injeta lentidão na estratégia principal).
 */
const API = process.env.API_URL ?? 'http://localhost:3000';
const API_DIRETA = process.env.API_DIRETA_URL ?? API;
const num = (n, d) => Number(process.env[n] || d);
const DURACAO = num('DURACAO_S', 300);
const CONCORRENCIA = num('CONCORRENCIA', 4);
const PAUSA = num('PAUSA_MS', 300);
const VARIAR = num('VARIAR', 0.2);

const COMPETENCIAS = ['edicao', 'coloracao', 'pos-producao', 'roteiro', 'camera', 'iluminacao', 'vfx', 'mixagem', 'producao', 'direcao', 'drone', 'figurino'];
const GENEROS = ['documentario', 'ficcao', 'animacao', 'publicidade', 'serie'];
const sorteio = (l) => l[Math.floor(Math.random() * l.length)];
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const contagem = { recomendacoes: 0, convites: 0, erros: 0 };

async function chamar(caminho, corpo, base = API) {
  const res = await fetch(base + caminho, {
    method: corpo ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' },
    body: corpo ? JSON.stringify(corpo) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`${caminho}: ${res.status}`);
  return res.json();
}

async function usuario(fim, projetos) {
  while (Date.now() < fim) {
    try {
      let corpo;
      if (projetos.length >= 5 && Math.random() > VARIAR) {
        corpo = { projetoId: sorteio(projetos) };
      } else {
        corpo = {
          titulo: `Projeto de carga ${Math.floor(Math.random() * 1e6)}`,
          competenciasRequeridas: Array.from({ length: 1 + Math.floor(Math.random() * 5) }, () => sorteio(COMPETENCIAS)),
          genero: sorteio(GENEROS),
          orcamento: 10000 + Math.floor(Math.random() * 300000),
        };
      }
      const r = await chamar('/recomendacoes', corpo);
      contagem.recomendacoes++;
      if (projetos.length < 200) projetos.push(r.projeto.id);
      if (r.recomendacoes.length && Math.random() < 0.4) {
        await chamar('/convites/aceitar', { projetoId: r.projeto.id, profissionalId: r.recomendacoes[0].profissional.id });
        contagem.convites++;
      }
      if (Math.random() < 0.1) await chamar('/profissionais');
    } catch (e) {
      contagem.erros++;
      if (contagem.erros <= 5) console.error(e.message);
    }
    await dormir(PAUSA);
  }
}

async function main() {
  const atraso = num('ATRASO_MS', 0);
  if (atraso) await chamar('/simulacao/latencia', { atrasoMs: atraso }, API_DIRETA);
  const fim = Date.now() + DURACAO * 1000;
  const projetos = [];
  const relatorio = setInterval(() => console.log(JSON.stringify(contagem)), 15000);
  try {
    await Promise.all(Array.from({ length: CONCORRENCIA }, () => usuario(fim, projetos)));
  } finally {
    clearInterval(relatorio);
    if (atraso) await chamar('/simulacao/latencia', { atrasoMs: 0 }, API_DIRETA).catch(() => undefined);
  }
  console.log('Fim:', JSON.stringify(contagem));
}
main().catch((e) => { console.error(e.message); process.exit(1); });
