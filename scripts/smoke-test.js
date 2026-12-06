#!/usr/bin/env node
/**
 * Teste de ponta a ponta da plataforma cinebridge (requer Node 18+; dentro do Docker usa node:18-alpine).
 *
 *   docker compose --profile test run --rm smoke-test      (recomendado, não precisa de Node local)
 *   node scripts/smoke-test.js                              (contra os containers publicados no host)
 *
 * Verifica: health checks, consulta de profissionais via RabbitMQ, criação do projeto no serviço de
 * projetos, recomendação, notificações assíncronas, filas no RabbitMQ e tratamento de erros.
 */
const API = process.env.API_URL ?? 'http://localhost:3000';
const PROFISSIONAIS = process.env.PROFISSIONAIS_URL ?? 'http://localhost:3001';
const PROJETOS = process.env.PROJETOS_URL ?? 'http://localhost:3002';
const NOTIFICACOES = process.env.NOTIFICACOES_URL ?? 'http://localhost:3003';
const RABBIT_API = process.env.RABBITMQ_API_URL ?? 'http://localhost:15672';
const RABBIT_AUTH = 'Basic ' + Buffer.from(`${process.env.RABBITMQ_USER ?? 'guest'}:${process.env.RABBITMQ_PASS ?? 'guest'}`).toString('base64');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const resultados = [];

async function http(method, url, body, headers = {}) {
  const res = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = text;
  }
  return { status: res.status, body: json };
}

async function etapa(nome, fn) {
  try {
    const detalhe = await fn();
    resultados.push({ nome, ok: true });
    console.log(`  ✔ ${nome}${detalhe ? ` — ${detalhe}` : ''}`);
  } catch (e) {
    resultados.push({ nome, ok: false });
    console.log(`  ✘ ${nome}\n      ${e.message}`);
  }
}

function esperar(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function aguardar(nome, fn, timeoutMs = 120000, intervaloMs = 2000) {
  const limite = Date.now() + timeoutMs;
  let ultimoErro = 'sem resposta';
  while (Date.now() < limite) {
    try {
      const r = await fn();
      if (r) return r;
    } catch (e) {
      ultimoErro = e.message;
    }
    await sleep(intervaloMs);
  }
  throw new Error(`Tempo esgotado aguardando ${nome} (${ultimoErro})`);
}

async function main() {
  console.log('\ncinebridge — teste de ponta a ponta\n');

  // 1) Health checks ---------------------------------------------------------------------------
  console.log('1. Health checks');
  for (const [nome, base] of [
    ['cinebridge-api', API],
    ['cinebridge-profissionais', PROFISSIONAIS],
    ['cinebridge-projetos', PROJETOS],
    ['cinebridge-notificacoes', NOTIFICACOES],
  ]) {
    await etapa(`${nome} /health`, async () => {
      const r = await aguardar(`${nome}`, async () => {
        const x = await http('GET', `${base}/health`);
        return x.status === 200 ? x : null;
      });
      esperar(r.body.checks.database === 'up', 'banco de dados fora do ar');
      esperar(r.body.checks.rabbitmq === 'up', 'RabbitMQ fora do ar');
      return 'banco e RabbitMQ conectados';
    });
  }

  // 2) Profissionais via RabbitMQ -------------------------------------------------------------
  console.log('\n2. Consulta de profissionais (API -> RabbitMQ -> cinebridge-profissionais)');
  await etapa('GET /profissionais', async () => {
    const r = await http('GET', `${API}/profissionais?limite=100`);
    esperar(r.status === 200, `status ${r.status}`);
    esperar(Array.isArray(r.body) && r.body.length >= 10, 'esperava ao menos 10 profissionais de demonstração');
    return `${r.body.length} profissionais`;
  });

  // 3) Recomendação ---------------------------------------------------------------------------
  console.log('\n3. Recomendação (cria o projeto, consulta profissionais, notifica)');
  const unico = Date.now();
  let projeto;
  let recomendacao;
  await etapa('POST /recomendacoes', async () => {
    const r = await http('POST', `${API}/recomendacoes`, {
      titulo: `Documentário Teste ${unico}`,
      descricao: 'Projeto criado pelo teste de ponta a ponta',
      competenciasRequeridas: ['Edição', 'Coloração', 'Pós-produção'],
      orcamento: 150000,
      produtorEmail: 'produtor.teste@cinebridge.local',
      limite: 3,
    });
    esperar(r.status === 201, `status ${r.status}: ${JSON.stringify(r.body)}`);
    recomendacao = r.body;
    projeto = r.body.projeto;
    esperar(projeto?.id, 'projeto não foi registrado no serviço de projetos');
    esperar(projeto.status === 'rascunho', 'projeto deveria nascer como rascunho');
    esperar(r.body.recomendacoes.length > 0, 'nenhum profissional recomendado');
    const top = r.body.recomendacoes[0];
    esperar(top.profissional.nome === 'Camila Rocha', `esperava Camila Rocha no topo, veio ${top.profissional.nome}`);
    esperar(top.competenciasFaltantes.length === 0, 'a primeira colocada deveria cobrir todas as competências');
    return `topo: ${top.profissional.nome} (score ${top.score})`;
  });
  if (!projeto) return finalizar();

  await etapa('profissional indisponível não é recomendado', async () => {
    const r = await http('POST', `${API}/recomendacoes`, {
      projetoId: projeto.id,
      limite: 20,
    });
    esperar(r.status === 201, `status ${r.status}`);
    esperar(!r.body.recomendacoes.some((i) => i.profissional.disponivel === false), 'recomendou profissional indisponível');
    return 'ok';
  });

  await etapa('GET /projetos/:id (serviço de projetos via RabbitMQ)', async () => {
    const r = await http('GET', `${API}/projetos/${projeto.id}`);
    esperar(r.status === 200 && r.body.id === projeto.id, `status ${r.status}`);
    esperar(JSON.stringify(r.body.competenciasRequeridas) === JSON.stringify(['edicao', 'coloracao', 'pos-producao']), 'competências não normalizadas');
    return 'projeto persistido';
  });

  await etapa('GET /recomendacoes/:id (histórico no banco da API)', async () => {
    const r = await http('GET', `${API}/recomendacoes/${recomendacao.id}`);
    esperar(r.status === 200 && r.body.id === recomendacao.id, `status ${r.status}`);
    return 'ok';
  });

  // 4) Ciclo de vida + eventos ----------------------------------------------------------------
  console.log('\n4. Ciclo de vida do projeto e convite');
  const top = recomendacao?.recomendacoes?.[0]?.profissional;
  await etapa('POST /convites/aceitar', async () => {
    const r = await http('POST', `${API}/convites/aceitar`, { projetoId: projeto.id, profissionalId: top.id });
    esperar(r.status === 202, `status ${r.status}: ${JSON.stringify(r.body)}`);
    return `${top.nome} aceitou`;
  });

  await etapa('PATCH /projetos/:id (em_andamento + métricas)', async () => {
    const r = await http('PATCH', `${API}/projetos/${projeto.id}`, { status: 'em_andamento', metricas: { diasGravados: 3 } });
    esperar(r.status === 200 && r.body.status === 'em_andamento', `status ${r.status}: ${JSON.stringify(r.body)}`);
    return 'ok';
  });

  await etapa('POST /projetos/:id/finalizar', async () => {
    const r = await http('POST', `${API}/projetos/${projeto.id}/finalizar`, { resultados: { audienciaEstimada: 12000 } });
    esperar(r.status === 200 && r.body.status === 'finalizado', `status ${r.status}: ${JSON.stringify(r.body)}`);
    return 'ok';
  });

  await etapa('projeto finalizado não pode ser alterado (409)', async () => {
    const r = await http('PATCH', `${API}/projetos/${projeto.id}`, { titulo: 'Outro título' });
    esperar(r.status === 409, `esperava 409, veio ${r.status}`);
    return 'ok';
  });

  // 5) Notificações assíncronas -----------------------------------------------------------------
  console.log('\n5. Notificações assíncronas (eventos via RabbitMQ -> cinebridge-notificacoes)');
  await etapa('todas as notificações foram geradas', async () => {
    const esperados = ['projeto.criado', 'recomendacao.gerada', 'convite.aceito', 'projeto.atualizado', 'projeto.finalizado'];
    const lista = await aguardar(
      'notificações',
      async () => {
        const r = await http('GET', `${NOTIFICACOES}/notificacoes?projetoId=${projeto.id}&limite=200`);
        if (r.status !== 200) return null;
        const tipos = new Set(r.body.map((n) => n.tipo));
        return esperados.every((t) => tipos.has(t)) ? r.body : null;
      },
      45000,
      1500,
    );
    const paraProdutor = lista.filter((n) => n.destinatario === 'produtor.teste@cinebridge.local');
    esperar(paraProdutor.length > 0, 'nenhuma notificação para o produtor');
    const paraProfissional = lista.filter((n) => n.destinatario === top.email);
    esperar(paraProfissional.length > 0, 'profissional recomendado não foi notificado');
    return `${lista.length} notificações (${esperados.length} tipos de evento)`;
  });

  // 6) RabbitMQ -------------------------------------------------------------------------------
  console.log('\n6. RabbitMQ');
  await etapa('filas duráveis e dead-letter queues existem', async () => {
    const r = await http('GET', `${RABBIT_API}/api/queues`, undefined, { authorization: RABBIT_AUTH });
    esperar(r.status === 200, `status ${r.status} na API de gerenciamento`);
    const porNome = new Map(r.body.map((q) => [q.name, q]));
    for (const fila of ['consulta-profissionais', 'comandos-projetos', 'eventos-projetos', 'eventos-recomendacoes']) {
      esperar(porNome.has(fila), `fila ausente: ${fila}`);
      esperar(porNome.get(fila).durable === true, `fila não durável: ${fila}`);
      esperar(porNome.has(`${fila}.dlq`), `DLQ ausente: ${fila}.dlq`);
      esperar(porNome.get(`${fila}.dlq`).messages === 0, `há mensagens na DLQ ${fila}.dlq`);
    }
    return '4 filas + 4 DLQs vazias';
  });

  // 7) Erros ----------------------------------------------------------------------------------
  console.log('\n7. Tratamento de erros');
  await etapa('POST /recomendacoes inválido -> 400', async () => {
    const r = await http('POST', `${API}/recomendacoes`, {});
    esperar(r.status === 400 && r.body.erro.codigo === 'VALIDACAO', `status ${r.status}: ${JSON.stringify(r.body)}`);
    return 'ok';
  });
  await etapa('GET /projetos/<uuid inexistente> -> 404 (vindo do outro serviço)', async () => {
    const r = await http('GET', `${API}/projetos/00000000-0000-4000-8000-000000000000`);
    esperar(r.status === 404 && r.body.erro.codigo === 'NAO_ENCONTRADO', `status ${r.status}: ${JSON.stringify(r.body)}`);
    return 'ok';
  });
  await etapa('GET /rota-inexistente -> 404', async () => {
    const r = await http('GET', `${API}/rota-inexistente`);
    esperar(r.status === 404, `status ${r.status}`);
    return 'ok';
  });

  finalizar();
}

function finalizar() {
  const falhas = resultados.filter((r) => !r.ok);
  console.log(`\n${resultados.length - falhas.length}/${resultados.length} verificações passaram.`);
  if (falhas.length) {
    console.log('FALHOU:\n  - ' + falhas.map((f) => f.nome).join('\n  - '));
    process.exit(1);
  }
  console.log('Plataforma cinebridge operando corretamente.\n');
}

main().catch((e) => {
  console.error('Erro inesperado no teste:', e);
  process.exit(1);
});
