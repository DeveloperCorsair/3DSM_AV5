import {
  ComandoProjetoRequest,
  ConsultaProfissionaisRequest,
  Profissional,
  ProfissionalInput,
  Projeto,
  ProjetoAlteracoes,
  ProjetoInput,
  QUEUES,
} from './lib/contracts';
import { RabbitClient } from './lib/rabbit';

/** Cliente RPC do serviço de profissionais (fila "consulta-profissionais"). */
export class ProfissionaisClient {
  constructor(
    private readonly rabbit: RabbitClient,
    private readonly timeoutMs: number,
  ) {}

  listar(filtro: { competencias?: string[]; apenasDisponiveis?: boolean; limite?: number } = {}): Promise<Profissional[]> {
    const req: ConsultaProfissionaisRequest = { acao: 'listar', ...filtro };
    return this.rabbit.rpc<Profissional[]>(QUEUES.CONSULTA_PROFISSIONAIS, req, this.timeoutMs);
  }

  obter(id: string): Promise<Profissional> {
    const req: ConsultaProfissionaisRequest = { acao: 'obter', id };
    return this.rabbit.rpc<Profissional>(QUEUES.CONSULTA_PROFISSIONAIS, req, this.timeoutMs);
  }

  cadastrar(profissional: Partial<ProfissionalInput> & Record<string, unknown>): Promise<Profissional> {
    const req = { acao: 'cadastrar', profissional } as ConsultaProfissionaisRequest;
    return this.rabbit.rpc<Profissional>(QUEUES.CONSULTA_PROFISSIONAIS, req, this.timeoutMs);
  }
}

/** Cliente RPC do serviço de projetos (fila "comandos-projetos"). */
export class ProjetosClient {
  constructor(
    private readonly rabbit: RabbitClient,
    private readonly timeoutMs: number,
  ) {}

  private call<T>(req: ComandoProjetoRequest): Promise<T> {
    return this.rabbit.rpc<T>(QUEUES.COMANDOS_PROJETOS, req, this.timeoutMs);
  }

  criar(projeto: ProjetoInput): Promise<Projeto> {
    return this.call({ acao: 'criar', projeto });
  }

  atualizar(id: string, alteracoes: ProjetoAlteracoes): Promise<Projeto> {
    return this.call({ acao: 'atualizar', id, alteracoes });
  }

  finalizar(id: string, resultados: Record<string, unknown> = {}): Promise<Projeto> {
    return this.call({ acao: 'finalizar', id, resultados });
  }

  obter(id: string): Promise<Projeto> {
    return this.call({ acao: 'obter', id });
  }

  listar(filtro: { status?: Projeto['status']; limite?: number } = {}): Promise<Projeto[]> {
    return this.call({ acao: 'listar', ...filtro });
  }
}
