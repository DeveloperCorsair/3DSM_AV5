# cinebridge — plataforma observável e auto-adaptativa (Atividades ATVIV e ATVV)

Plataforma **cinebridge** containerizada, instrumentada e com evolução autônoma: 5 microsserviços Node.js/TypeScript, mensageria com **RabbitMQ**,
um **PostgreSQL por serviço** e uma rede interna `cinebridge-net`, orquestrados com **Docker Compose**.

Projetada para **Windows 10 ou superior**, **Ubuntu 24.04.03 ou superior** e distribuições derivadas do Ubuntu:
só usa recursos padrão do Docker Compose, não tem caminhos absolutos nem scripts que dependam de bash, e os finais de
linha LF são garantidos por `.gitattributes`.

---

## ATVV — observabilidade e evolução autônoma

### Como subir (Windows 10+ com Docker Desktop/WSL 2, Ubuntu 24.04.03+ e derivadas)

**1. Uma única vez por máquina**, instale o driver de logging do Loki (o mesmo comando vale no PowerShell e no bash):

```bash
docker plugin install grafana/loki-docker-driver:3.7.0-amd64 --alias loki --grant-all-permissions
docker plugin ls        # a coluna ENABLED deve mostrar true
```

Em máquinas ARM64 troque o sufixo por `-arm64`. Sem o plugin, o `up` falha com `plugin "loki" not found`.

**2.** `docker compose up -d --build`

**3.** `docker compose --profile test run --rm smoke-test` e depois `docker compose --profile test run --rm carga`

| Interface | Endereço |
| --- | --- |
| API (gateway) | <http://localhost:3000> |
| Grafana (`admin`/`admin`), pasta *cinebridge* | <http://localhost:3030> |
| Prometheus (alertas em `/alerts`) | <http://localhost:9090> |
| Jaeger | <http://localhost:16686> |
| Governança: estado e auditoria | <http://localhost:3004/estado> · <http://localhost:3004/auditoria> |
| RabbitMQ | <http://localhost:15672> |

### Etapa 1 — instrumentação (`shared/lib`)

- **Métricas** (`/metrics`, `prom-client`): requisições, latência por rota, erros, tamanho de payload, heap, operações RabbitMQ.
  - profissionais: total e por especialidade · projetos: ativos por gênero e receita potencial
  - api (recomendações): tempo e cobertura por algoritmo, cache, aceitação, formação de equipes
  - notificacoes: entregas e falhas por canal
- **Logs** (`pino`, JSON na saída padrão): `timestamp`, `level`, `service`, `correlationId`, `traceId`, `spanId`, `message`, `meta`.
- **Traces** (OpenTelemetry, padrão W3C `traceparent`): propagados por HTTP e pelos cabeçalhos das mensagens, inclusive RPC.
  Toda resposta HTTP traz `x-trace-id` e `x-correlation-id`. Limite: eventos de projeto saem pelo *outbox* depois de gravados;
  o relay disparado logo após o comando mantém o trace, mas um reenvio pelo ciclo periódico inicia um trace novo.

### Etapa 2 — stack

Prometheus, Grafana, Loki e Jaeger em `cinebridge-net`, cada um com volume. O RabbitMQ é coletado pelo exporter oficial
(`rabbitmq_prometheus`, porta 15692). Os logs vão ao Loki pelo driver de logging do Docker.

### Etapa 3 — painéis (provisionados; gerados por `scripts/gerar-dashboards.js`)

- **Saúde Operacional:** p50/p90/p99, erros, CPU e memória por container, filas, DLQ e alertas (`observability/prometheus/alerts.yml`).
- **Inteligência de Negócio:** recomendações por hora, aceitação por profissional, tempo de formação de equipes, gênero, receita.
- **Evolução Dinâmica:** latência e precisão por algoritmo, cache, réplicas, volume de dados, anotações a cada ação e auditoria.

Definições usadas: *receita potencial* = soma dos orçamentos de projetos não finalizados x `TAXA_PLATAFORMA` (10%, premissa);
*equipe formada* = convites aceitos cobrem todas as competências do projeto; *precisão* = fração das competências cobertas
pela equipe sugerida e convites aceitos por recomendação.

### Etapa 4 — `cinebridge-governanca`

A cada 15 s consulta o Prometheus, aplica `services/governanca/src/regras.ts` e publica a configuração na exchange
`cinebridge.governanca` (uma fila por instância, para que réplicas também recebam).

| Ação | Regra padrão | Efeito |
| --- | --- | --- |
| Estratégia | p95 do recomendador principal > 2 s por 5 min | muda para regras de orçamento; tenta voltar após 15 min |
| Cache | acerto < 30% / > 80% (mín. 20 consultas, 5 min entre ajustes) | dobra TTL e capacidade / reduz TTL à metade |
| Escalonamento | CPU > 70% por 10 min / < 30% por 5 min | cria réplica pela API do Docker (máx. 3 extras) / remove as extras |
| Volume | dados > 1 GB, ou crescimento > 500 MB/h por 5 min | logs em `warn`, traces a 20%, exclusão de logs > 24 h no Loki |

Rotação permanente: retenção de 7 dias no Loki, TTL de 72 h com compactação no Jaeger (badger), 15 dias/2 GB no Prometheus,
arquivos locais de log limitados e auditoria compactada em gzip.

A CPU é medida pela própria governança através da API do Docker (100% = um núcleo), o que funciona igual no Windows e no Linux.

> **Segurança:** montar `/var/run/docker.sock` dá à governança controle administrativo do Docker (por isso roda como root).
> Em produção, coloque um proxy de socket com permissões restritas e troque todas as senhas padrão.

### Roteiro de demonstração (janelas curtas)

Copie `.env.demo.example` para `.env` e rode `docker compose up -d`. Abra o painel *Evolução Dinâmica*.
No bash use as variáveis antes do comando; no PowerShell, o formato `-e` abaixo funciona nos dois.

```bash
# 1) troca de estratégia: lentidão injetada no recomendador principal
docker compose --profile test run --rm -e ATRASO_MS=2500 -e DURACAO_S=180 carga
# 2) cache: pedidos repetidos (acerto alto) e depois sempre novos (acerto baixo)
docker compose --profile test run --rm -e VARIAR=0 -e DURACAO_S=180 carga
docker compose --profile test run --rm -e VARIAR=1 -e DURACAO_S=180 carga
# 3) escalonamento: carga alta; acompanhe com "docker ps"
docker compose --profile test run --rm -e CONCORRENCIA=40 -e PAUSA_MS=0 -e DURACAO_S=240 carga
# 4) volume: no .env, defina GOV_VOLUME_LIMITE_MB=1 e rode "docker compose up -d"
```

Depois, apague o `.env` e rode `docker compose up -d` para voltar aos valores do enunciado.
Antes de um `docker compose down`, as réplicas são removidas pela própria governança; se sobrar alguma
(governança encerrada à força), use `docker ps --filter label=cinebridge.servico` e `docker rm -f <nome>`.

Testes das regras: `cd services/governanca && npm install && npm test`.

---

## 1. Arquitetura base (ATVIV)

> Desde a ATVV, a porta 3000 é publicada pelo `gateway` (nginx), que balanceia entre a API e suas réplicas.

```
                       host (localhost)
        ┌──────────────────────────────────────────────────────────────┐
        │  :3000 API     :3001..3003 health    :15672 RabbitMQ (UI)    │
        └───────┬──────────────────────────────────────────────────────┘
 ╔══════════════▼════════════════ rede bridge "cinebridge-net" ═══════════════════════════════╗
 ║                                                                                            ║
 ║   ┌──────────────────┐  RPC "consulta-profissionais"   ┌──────────────────────────┐        ║
 ║   │  cinebridge-api  │────────────────────────────────▶│ cinebridge-profissionais │──▶ profissionais-db
 ║   │  (REST, :3000)   │◀──── resposta.<uuid> ───────────│        (:3001)           │       ║
 ║   │                  │                                  └──────────────────────────┘       ║
 ║   │                  │  RPC "comandos-projetos"        ┌──────────────────────────┐        ║
 ║   │                  │────────────────────────────────▶│   cinebridge-projetos    │──▶ projetos-db
 ║   │                  │◀──── resposta.<uuid> ───────────│        (:3002)           │        ║
 ║   └───┬──────────┬───┘                                  └────────────┬─────────────┘       ║
 ║       │          │ evento "eventos-recomendacoes"                    │ evento "eventos-projetos"
 ║       ▼          ▼                                                   ▼                     ║
 ║    api-db   ┌───────────────────────────  cinebridge-mq (RabbitMQ)  ──────────────────┐    ║
 ║             └──────────────────────────────────────┬──────────────────────────────────┘    ║
 ║                                                    ▼                                       ║
 ║                                      ┌──────────────────────────┐                          ║
 ║                                      │ cinebridge-notificacoes  │──▶ notificacoes-db      ║
 ║                                      │        (:3003)           │                          ║
 ║                                      └──────────────────────────┘                          ║
 ╚════════════════════════════════════════════════════════════════════════════════════════════╝
```

| Container                                                      | Imagem                         | Papel                                              | Porta (host)                |
| -------------------------------------------------------------- | ------------------------------ | -------------------------------------------------- | --------------------------- |
| `cinebridge-api`                                               | build local                    | REST; recomendação e orquestração                  | via `gateway` (`3000`)      |
| `cinebridge-profissionais`                                     | build local                    | Cadastro e consulta de profissionais               | `3001` (health)             |
| `cinebridge-projetos`                                          | build local                    | Ciclo de vida dos projetos (fonte de verdade)      | `3002` (health)             |
| `cinebridge-notificacoes`                                      | build local                    | E-mails e mensagens internas, acionado por eventos | `3003` (health + consulta)  |
| `cinebridge-mq`                                                | `rabbitmq:3-management-alpine` | Barramento de eventos                              | `5672` (AMQP), `15672` (UI) |
| `api-db`, `profissionais-db`, `projetos-db`, `notificacoes-db` | `postgres:15-alpine`           | Um banco por serviço                               | `5441`–`5444`               |

### Filas (todas duráveis, com _dead-letter queue_ `<fila>.dlq`)

| Fila                     | Tipo   | Produtor → Consumidor                                                          |
| ------------------------ | ------ | ------------------------------------------------------------------------------ |
| `consulta-profissionais` | RPC    | api → profissionais (resposta em `resposta.<uuid>`, fila única por requisição) |
| `comandos-projetos`      | RPC    | api → projetos (resposta em `resposta.<uuid>`)                                 |
| `eventos-projetos`       | evento | projetos → notificacoes (`projeto.criado/atualizado/finalizado`)               |
| `eventos-recomendacoes`  | evento | api → notificacoes (`recomendacao.gerada`, `convite.aceito`)                   |

---

## 2. Requisitos

| Sistema                           | O que instalar                                                                                                                                                                                                  |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Windows 10 (22H2) ou superior** | [Docker Desktop](https://www.docker.com/products/docker-desktop/) (já inclui Docker Engine e Docker Compose). Habilite o backend **WSL 2** quando o instalador pedir.                                           |
| **Ubuntu 24.04.03+ e derivadas**  | Docker Engine + plugin Compose pelo repositório oficial: <https://docs.docker.com/engine/install/ubuntu/> (`docker-ce`, `docker-compose-plugin`). Opcional: `sudo usermod -aG docker $USER` e reabrir a sessão. |

**Etapa 1 — verificar a instalação:**

```bash
docker --version
docker compose version        # ou: docker-compose --version
```

> Nos exemplos usamos `docker compose` (Compose v2). Se o seu ambiente tiver só `docker-compose`, troque o comando — o
> arquivo é compatível com ambos.

---

## 3. Executando

Tudo é feito a partir da raiz do projeto (onde está o `docker-compose.yml`).

**Etapas 2 e 3 — construir as imagens e subir tudo em segundo plano:**

```bash
docker compose up -d --build
```

O Compose respeita as dependências: bancos e RabbitMQ sobem primeiro (aguardando `pg_isready` / `rabbitmq-diagnostics ping`),
depois profissionais, projetos e notificações, e por último a API. Na primeira vez leva alguns minutos (download das imagens + `npm ci`).

**Etapa 7 — verificar o sistema:**

```bash
docker compose ps                 # todos devem ficar "healthy"
docker compose logs -f            # Ctrl+C para sair
```

**Teste de ponta a ponta** (roda dentro da rede do Compose, não precisa de Node instalado):

```bash
docker compose --profile test run --rm smoke-test
```

Ele valida: health checks (banco + RabbitMQ), consulta via RabbitMQ, criação do projeto, ranking, notificações assíncronas,
ciclo de vida, filas/DLQs e tratamento de erros — 18 verificações.

**Interface do RabbitMQ:** <http://localhost:15672> — usuário `guest`, senha `guest` (filas, taxas de entrega, erros).

**Derrubar:**

```bash
docker compose down            # mantém os dados (volumes)
docker compose down -v         # apaga também os dados
```

### Experimentando a API

Linux / macOS / Windows (PowerShell moderno com `curl.exe`):

```bash
# Cria um projeto e já recebe a recomendação de profissionais
curl -s -X POST http://localhost:3000/recomendacoes -H "Content-Type: application/json" -d '{
  "titulo": "Documentário Mar Aberto",
  "competenciasRequeridas": ["Edição", "Coloração", "Pós-produção"],
  "orcamento": 150000,
  "produtorEmail": "produtor@cinebridge.local",
  "limite": 3
}'

# Notificações geradas de forma assíncrona (serviço cinebridge-notificacoes)
curl -s "http://localhost:3003/notificacoes?limite=10"
```

PowerShell (sem curl): `Invoke-RestMethod -Method Post -Uri http://localhost:3000/recomendacoes -ContentType 'application/json' -Body '{"titulo":"Doc","competenciasRequeridas":["edicao"]}'`

| Método         | Rota (serviço `cinebridge-api`)        | Descrição                                                                  |
| -------------- | -------------------------------------- | -------------------------------------------------------------------------- |
| `GET`          | `/health`                              | Status (200 = banco + RabbitMQ ok, 503 = degradado)                        |
| `POST`         | `/recomendacoes`                       | Cria o projeto (ou usa `{ "projetoId": "..." }`) e recomenda profissionais |
| `GET`          | `/recomendacoes`, `/recomendacoes/:id` | Histórico de recomendações                                                 |
| `POST`         | `/convites/aceitar`                    | `{ projetoId, profissionalId }` → evento `convite.aceito`                  |
| `GET` / `POST` | `/profissionais`                       | Lista (`?competencias=a,b&apenasDisponiveis=true`) / cadastra              |
| `GET`          | `/projetos`, `/projetos/:id`           | Consulta projetos                                                          |
| `PATCH`        | `/projetos/:id`                        | Atualiza (`status`, `metricas`, ...)                                       |
| `POST`         | `/projetos/:id/finalizar`              | Finaliza com `{ "resultados": {...} }`                                     |

**Pontuação (0–100):** 60% cobertura das competências requeridas + 30% avaliação + 10% disponibilidade. Só profissionais
**disponíveis** que atendam ao menos uma competência entram no ranking. Competências são normalizadas (sem acento/maiúsculas).

---

## 4. Como cada etapa da atividade foi atendida

| Etapa                       | Onde                                                                                                                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Ambiente                 | Seção 2                                                                                                                                                                                           |
| 2. Dockerfiles              | `services/*/Dockerfile` — base `node:18-alpine`, `WORKDIR /usr/src/app`, `package*.json` copiados antes do código, `EXPOSE` por serviço, `CMD node dist/main.js`                                  |
| 3. `docker-compose.yml`     | Raiz — `postgres:15-alpine`, `rabbitmq:3-management-alpine`, volumes nomeados, portas, `env_file`, rede `cinebridge-net` (bridge)                                                                 |
| 4. Comunicação via RabbitMQ | `shared/lib/rabbit.ts` (`amqplib`); filas duráveis, mensagens persistentes e _publisher confirms_; host `cinebridge-mq`; fila de retorno `resposta.<uuid>` por requisição                         |
| 5. Consumidores             | profissionais: `consulta-profissionais` · projetos: publica `eventos-projetos` · notificacoes: consome os eventos com o padrão **Observer** (`services/notificacoes/src/observers.ts`)            |
| 6. Health checks            | `GET /health` em todos (verifica banco **e** RabbitMQ); `healthcheck` no Compose com `curl -f http://localhost:<porta>/health`; bancos com `pg_isready`; RabbitMQ com `rabbitmq-diagnostics ping` |
| 7. Orquestração             | `docker compose up -d` + `docker compose logs -f` + `smoke-test` + UI do RabbitMQ                                                                                                                 |

### Decisões que vão além (ou ajustam) o enunciado

- **Dockerfile em 2 estágios.** O estágio _build_ compila o TypeScript; a imagem final tem só dependências de produção
  (`npm ci --omit=dev`) e roda como usuário `node`, sem privilégios. `npm ci` (em vez de `npm install`) usa o
  `package-lock.json` para builds reprodutíveis.
- **`curl` instalado na imagem final.** O Alpine não o traz, e o enunciado pede `curl -f .../health` no healthcheck.
- **4 bancos, não 3.** A API guarda o histórico de recomendações (`api-db`) e as notificações ficam em `notificacoes-db`,
  mantendo "cada microsserviço com o seu banco" e health check de banco em todos.
- **Outbox transacional no serviço de projetos.** O evento é gravado na mesma transação da alteração do projeto e
  publicado por um _relay_; assim, se o RabbitMQ estiver fora no momento, o evento **não se perde**.
- **Resiliência:** reconexão automática ao RabbitMQ, reentrega 1 vez e depois _dead-letter queue_, notificações idempotentes
  (reentrega do mesmo evento não duplica e-mail) e encerramento gracioso (`SIGTERM`).
- **Rede `bridge` (não `internal: true`).** O enunciado pede rede interna do tipo _bridge_ com resolução por nome de serviço.
  Uma rede marcada `internal: true` impediria publicar portas no host, e a API e a interface do RabbitMQ precisam ser
  acessíveis. As portas de bancos, RabbitMQ e serviços auxiliares são publicadas apenas em `127.0.0.1`; só a API (`3000`)
  fica exposta na máquina.
- **E-mails simulados.** O serviço de notificações registra e "envia" por log e banco de dados (`GET /notificacoes`). Para
  enviar e-mail de verdade, troque o método `entregar` em `services/notificacoes/src/notificador.ts` por uma chamada SMTP.
- **Credenciais de desenvolvimento** (`guest/guest`, senhas dos bancos) ficam em `env/*.env`. **Troque-as antes de produção.**

---

## 5. Estrutura

```
cinebridge/
├── docker-compose.yml
├── .env.example                 # portas do host (opcional)
├── env/                         # um .env por serviço e por banco (+ rabbitmq.env)
├── scripts/
│   ├── smoke-test.js            # teste de ponta a ponta (roda no container ou com Node 18+)
│   └── sync-lib.js              # copia shared/lib para cada serviço
├── shared/lib/                  # código comum: RabbitMQ, banco, HTTP/health, contratos (fonte única)
├── observability/  gateway/     # Prometheus, Loki, Grafana e nginx
└── services/                    # inclui governanca/
    ├── api/            ├── profissionais/
    ├── projetos/       └── notificacoes/      # cada um: Dockerfile, package.json, src/
```

Cada serviço é construído com **o próprio diretório como contexto Docker** (isolamento total), por isso `shared/lib` é
copiado para `services/*/src/lib`. Ao alterar `shared/lib`, rode `node scripts/sync-lib.js` (use `--check` para só verificar).

---

## 6. Alternativas livres ao Docker

O `docker-compose.yml` usa apenas recursos padrão do Compose Specification, então deve funcionar com os runtimes abaixo
(não testados; o driver do Loki e o escalonamento dependem do Docker Engine):

- **Podman** (rootless, sem daemon): `podman compose up -d --build`
- **containerd + nerdctl**: `nerdctl compose up -d --build`
- **Rancher Desktop** (containerd/nerdctl + Kubernetes local): use o mesmo comando do runtime escolhido nas preferências.

---

## 7. Solução de problemas

| Sintoma                                                    | Causa / solução                                                                                                                                                 |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `port is already allocated`                                | Porta ocupada no host. Copie `.env.example` para `.env` e mude a porta (ex.: `API_PORT=3100`).                                                                  |
| Um serviço fica `unhealthy` no começo                      | Normal por até ~40 s (`start_period`). Veja `docker compose logs <serviço>`.                                                                                    |
| `/health` retorna 503                                      | Banco ou RabbitMQ indisponível; o corpo da resposta mostra qual (`checks`).                                                                                     |
| Windows: erro de conexão/credenciais com valores estranhos | Os arquivos `env/*.env` foram convertidos para CRLF (o `\r` vira parte do valor). Mantenha o `.gitattributes` ao clonar com Git, ou converta os `.env` para LF. |
| Mensagens com erro                                         | Veja as filas `*.dlq` na UI do RabbitMQ (`http://localhost:15672`).                                                                                             |
| Recomeçar do zero                                          | `docker compose down -v && docker compose up -d --build`                                                                                                        |
