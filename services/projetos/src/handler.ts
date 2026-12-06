import { comandosProjetosSchema, parseOrThrow, Projeto } from './lib/contracts';
import { OutboxRelay } from './outbox-relay';
import { ProjetosRepository } from './repository';

/** Atende os comandos RPC recebidos na fila "comandos-projetos". */
export class ComandosHandler {
  constructor(
    private readonly repo: ProjetosRepository,
    private readonly relay: OutboxRelay,
  ) {}

  async handle(raw: unknown): Promise<Projeto | Projeto[]> {
    const cmd = parseOrThrow(comandosProjetosSchema, raw);

    switch (cmd.acao) {
      case 'criar':
        return this.comEventos(() => this.repo.criar(cmd.projeto));
      case 'atualizar':
        return this.comEventos(() => this.repo.atualizar(cmd.id, cmd.alteracoes));
      case 'finalizar':
        return this.comEventos(() => this.repo.finalizar(cmd.id, cmd.resultados));
      case 'obter':
        return this.repo.obter(cmd.id);
      case 'listar':
        return this.repo.listar({ status: cmd.status, limite: cmd.limite });
    }
  }

  /** Após gravar (evento já está no outbox), dispara a publicação sem esperar o próximo ciclo. */
  private async comEventos<T>(fn: () => Promise<T>): Promise<T> {
    const resultado = await fn();
    void this.relay.flush();
    return resultado;
  }
}
