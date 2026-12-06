import { request } from 'node:http';
import { hostname } from 'node:os';

/** Cliente mínimo da API do Docker Engine pelo socket Unix (mesmo caminho no Docker Desktop e no Ubuntu). */
function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const socketPath = process.env.DOCKER_SOCKET ?? '/var/run/docker.sock';
  return new Promise((resolve, reject) => {
    const dados = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      {
        socketPath,
        method,
        path,
        timeout: 20000,
        headers: dados ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(dados) } : {},
      },
      (res) => {
        const partes: Buffer[] = [];
        res.on('data', (d: Buffer) => partes.push(d));
        res.on('end', () => {
          const texto = Buffer.concat(partes).toString('utf8');
          const status = res.statusCode ?? 500;
          if (status >= 400) return reject(new Error(`Docker ${method} ${path} -> ${status}: ${texto.slice(0, 300)}`));
          resolve((texto ? JSON.parse(texto) : undefined) as T);
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('Tempo esgotado na API do Docker')));
    req.on('error', reject);
    req.end(dados);
  });
}

export interface Instancia {
  id: string;
  nome: string;
  servico: string;
  replica: boolean;
}

interface Resumo {
  Id: string;
  Names: string[];
  Labels: Record<string, string>;
}

interface Detalhe {
  Config: {
    Image: string;
    Env: string[];
    Labels: Record<string, string>;
    Cmd?: string[];
    Entrypoint?: string[];
    WorkingDir?: string;
    User?: string;
    Healthcheck?: unknown;
  };
  HostConfig: { LogConfig: unknown; NetworkMode: string };
}

interface Stats {
  cpu_stats: { cpu_usage: { total_usage: number }; system_cpu_usage?: number; online_cpus?: number };
  precpu_stats: { cpu_usage: { total_usage: number }; system_cpu_usage?: number };
  memory_stats: { usage?: number; stats?: { inactive_file?: number; total_inactive_file?: number } };
}

const filtro = (labels: string[]): string => encodeURIComponent(JSON.stringify({ label: labels, status: ['running'] }));

export class Docker {
  constructor(
    private projeto?: string,
    private readonly rede = 'cinebridge-net',
  ) {}

  /** Descobre o nome do projeto Compose a partir do próprio container. */
  private async nomeProjeto(): Promise<string> {
    if (!this.projeto) {
      const eu = await api<Detalhe>('GET', `/containers/${hostname()}/json`);
      this.projeto = eu.Config.Labels['com.docker.compose.project'];
    }
    if (!this.projeto) throw new Error('Projeto do Compose não identificado');
    return this.projeto;
  }

  async instancias(): Promise<Instancia[]> {
    const projeto = await this.nomeProjeto();
    const [originais, replicas] = await Promise.all([
      api<Resumo[]>('GET', `/containers/json?filters=${filtro([`com.docker.compose.project=${projeto}`])}`),
      api<Resumo[]>('GET', `/containers/json?filters=${filtro([`cinebridge.projeto=${projeto}`])}`),
    ]);
    const mapear = (r: Resumo, replica: boolean): Instancia => ({
      id: r.Id,
      nome: r.Names[0].replace(/^\//, ''),
      servico: r.Labels[replica ? 'cinebridge.servico' : 'com.docker.compose.service'],
      replica,
    });
    return [...originais.map((r) => mapear(r, false)), ...replicas.map((r) => mapear(r, true))];
  }

  /** Uso de CPU (100% = um núcleo, como no "docker stats") e memória sem o cache de arquivos. */
  async uso(id: string): Promise<{ cpu: number; memoria: number }> {
    const s = await api<Stats>('GET', `/containers/${id}/stats?stream=false`);
    const cpuDelta = s.cpu_stats.cpu_usage.total_usage - s.precpu_stats.cpu_usage.total_usage;
    const sysDelta = (s.cpu_stats.system_cpu_usage ?? 0) - (s.precpu_stats.system_cpu_usage ?? 0);
    const cpu = sysDelta > 0 && cpuDelta >= 0 ? (cpuDelta / sysDelta) * (s.cpu_stats.online_cpus ?? 1) * 100 : 0;
    const m = s.memory_stats;
    const memoria = (m.usage ?? 0) - (m.stats?.inactive_file ?? m.stats?.total_inactive_file ?? 0);
    return { cpu, memoria };
  }

  /** Cria uma cópia do container do serviço, na mesma rede e respondendo pelo mesmo nome DNS. */
  async criarReplica(servico: string): Promise<string> {
    const projeto = await this.nomeProjeto();
    const todas = await this.instancias();
    const modelo = todas.find((i) => i.servico === servico && !i.replica);
    if (!modelo) throw new Error(`Container original de ${servico} não está em execução`);
    const d = await api<Detalhe>('GET', `/containers/${modelo.id}/json`);
    const nome = `${servico}-replica-${Date.now().toString(36)}`;
    const { Id } = await api<{ Id: string }>('POST', `/containers/create?name=${nome}`, {
      Image: d.Config.Image,
      Env: d.Config.Env,
      Cmd: d.Config.Cmd,
      Entrypoint: d.Config.Entrypoint,
      WorkingDir: d.Config.WorkingDir,
      User: d.Config.User,
      Healthcheck: d.Config.Healthcheck,
      // sem os rótulos do Compose, para não confundir o "docker compose"
      Labels: { 'cinebridge.projeto': projeto, 'cinebridge.servico': servico },
      HostConfig: {
        NetworkMode: this.rede,
        RestartPolicy: { Name: 'unless-stopped' },
        LogConfig: d.HostConfig.LogConfig, // mesmos logs no Loki
      },
      NetworkingConfig: { EndpointsConfig: { [this.rede]: { Aliases: [servico] } } },
    });
    try {
      await api('POST', `/containers/${Id}/start`);
    } catch (e) {
      await api('DELETE', `/containers/${Id}?force=true`).catch(() => undefined);
      throw e;
    }
    return nome;
  }

  async removerReplicas(servico?: string): Promise<string[]> {
    const projeto = await this.nomeProjeto();
    const labels = [`cinebridge.projeto=${projeto}`, ...(servico ? [`cinebridge.servico=${servico}`] : [])];
    const q = encodeURIComponent(JSON.stringify({ label: labels }));
    const lista = await api<Resumo[]>('GET', `/containers/json?all=true&filters=${q}`);
    await Promise.all(
      lista.map(async (r) => {
        await api('POST', `/containers/${r.Id}/stop?t=10`).catch(() => undefined);
        await api('DELETE', `/containers/${r.Id}?force=true`);
      }),
    );
    return lista.map((r) => r.Names[0].replace(/^\//, ''));
  }
}
