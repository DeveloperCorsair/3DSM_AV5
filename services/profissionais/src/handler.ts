import { AppError } from './lib/errors';
import { consultaProfissionaisSchema, parseOrThrow, Profissional } from './lib/contracts';
import { ProfissionaisRepository } from './repository';

/** Atende as requisições RPC recebidas na fila "consulta-profissionais". */
export class ConsultaHandler {
  constructor(private readonly repo: ProfissionaisRepository) {}

  async handle(raw: unknown): Promise<Profissional[] | Profissional> {
    const req = parseOrThrow(consultaProfissionaisSchema, raw);

    switch (req.acao) {
      case 'listar':
        return this.repo.listar({
          competencias: req.competencias,
          apenasDisponiveis: req.apenasDisponiveis,
          limite: req.limite,
        });
      case 'obter': {
        const profissional = await this.repo.obter(req.id);
        if (!profissional) throw new AppError('NAO_ENCONTRADO', `Profissional ${req.id} não encontrado`);
        return profissional;
      }
      case 'cadastrar':
        return this.repo.cadastrar(req.profissional);
    }
  }
}
