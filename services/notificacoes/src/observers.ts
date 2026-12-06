import { EventoProjeto, EventoRecomendacao } from './lib/contracts';
import { Notificador } from './notificador';

// ------------------------------------------------------------------------------------------------
// Padrão Observer: um Subject por fila; cada tipo de evento tem seus observadores registrados.
// ------------------------------------------------------------------------------------------------
export interface Observer<E> {
  notificar(evento: E): Promise<void>;
}

export class Subject<E extends { evento: string }> {
  private readonly observers = new Map<string, Observer<E>[]>();

  subscribe(tipo: E['evento'], observer: Observer<E>): this {
    const lista = this.observers.get(tipo) ?? [];
    lista.push(observer);
    this.observers.set(tipo, lista);
    return this;
  }

  async emit(evento: E): Promise<number> {
    const lista = this.observers.get(evento.evento) ?? [];
    for (const observer of lista) await observer.notificar(evento);
    return lista.length;
  }
}

// ------------------------------------------------------------------------------------------------
// Observadores de eventos de projeto (fila "eventos-projetos")
// ------------------------------------------------------------------------------------------------
export class ProdutorProjetoObserver implements Observer<EventoProjeto> {
  constructor(private readonly notificador: Notificador) {}

  async notificar(e: EventoProjeto): Promise<void> {
    const { projeto } = e;
    const competencias = projeto.competenciasRequeridas.join(', ');

    const textos: Record<EventoProjeto['evento'], { assunto: string; mensagem: string }> = {
      'projeto.criado': {
        assunto: `Projeto "${projeto.titulo}" criado`,
        mensagem: `O projeto "${projeto.titulo}" foi criado com status "${projeto.status}". Competências requeridas: ${competencias}.`,
      },
      'projeto.atualizado': {
        assunto: `Projeto "${projeto.titulo}" atualizado`,
        mensagem: `O projeto "${projeto.titulo}" foi atualizado e está com status "${projeto.status}".`,
      },
      'projeto.finalizado': {
        assunto: `Projeto "${projeto.titulo}" finalizado`,
        mensagem: `O projeto "${projeto.titulo}" foi finalizado. Os resultados já estão disponíveis no serviço de projetos.`,
      },
    };

    await this.notificador.enviar({
      eventoId: e.id,
      tipo: e.evento,
      projetoId: projeto.id,
      destinatario: projeto.produtorEmail,
      ...textos[e.evento],
    });
  }
}

// ------------------------------------------------------------------------------------------------
// Observadores de eventos de recomendação (fila "eventos-recomendacoes")
// ------------------------------------------------------------------------------------------------
type RecomendacaoGerada = Extract<EventoRecomendacao, { evento: 'recomendacao.gerada' }>;
type ConviteAceito = Extract<EventoRecomendacao, { evento: 'convite.aceito' }>;

export class ProdutorRecomendacaoObserver implements Observer<EventoRecomendacao> {
  constructor(private readonly notificador: Notificador) {}

  async notificar(e: EventoRecomendacao): Promise<void> {
    if (e.evento !== 'recomendacao.gerada') return;
    const top = e.recomendados
      .slice(0, 5)
      .map((r, i) => `${i + 1}. ${r.nome} (${r.score})`)
      .join('; ');

    await this.notificador.enviar({
      eventoId: e.id,
      tipo: e.evento,
      projetoId: e.projeto.id,
      destinatario: e.projeto.produtorEmail,
      assunto: `${e.recomendados.length} profissionais recomendados para "${e.projeto.titulo}"`,
      mensagem: e.recomendados.length
        ? `Recomendações geradas para "${e.projeto.titulo}": ${top}.`
        : `Nenhum profissional disponível atende às competências de "${e.projeto.titulo}".`,
    });
  }
}

export class ProfissionalRecomendadoObserver implements Observer<EventoRecomendacao> {
  constructor(private readonly notificador: Notificador) {}

  async notificar(e: EventoRecomendacao): Promise<void> {
    if (e.evento !== 'recomendacao.gerada') return;
    for (const r of (e as RecomendacaoGerada).recomendados) {
      await this.notificador.enviar({
        // o id do evento + destinatário garante idempotência por profissional
        eventoId: e.id,
        tipo: e.evento,
        projetoId: e.projeto.id,
        destinatario: r.email,
        assunto: `Você foi recomendado para "${e.projeto.titulo}"`,
        mensagem: `Olá, ${r.nome}! Você foi recomendado para o projeto "${e.projeto.titulo}" com pontuação ${r.score}.`,
      });
    }
  }
}

export class ConviteAceitoObserver implements Observer<EventoRecomendacao> {
  constructor(private readonly notificador: Notificador) {}

  async notificar(e: EventoRecomendacao): Promise<void> {
    if (e.evento !== 'convite.aceito') return;
    const convite = e as ConviteAceito;

    await this.notificador.enviar({
      eventoId: e.id,
      tipo: e.evento,
      projetoId: e.projeto.id,
      destinatario: e.projeto.produtorEmail,
      assunto: `${convite.profissional.nome} aceitou o convite para "${e.projeto.titulo}"`,
      mensagem: `${convite.profissional.nome} aceitou participar do projeto "${e.projeto.titulo}".`,
    });
    await this.notificador.enviar({
      eventoId: e.id,
      tipo: e.evento,
      projetoId: e.projeto.id,
      destinatario: convite.profissional.email,
      assunto: `Participação confirmada em "${e.projeto.titulo}"`,
      mensagem: `Sua participação no projeto "${e.projeto.titulo}" foi confirmada. O produtor foi avisado.`,
    });
  }
}
