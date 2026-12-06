export type ErrorCode =
  | 'VALIDACAO'
  | 'NAO_ENCONTRADO'
  | 'CONFLITO'
  | 'TIMEOUT'
  | 'INDISPONIVEL'
  | 'INTERNO';

/** Erro de negócio/infra com código estável, trafega pelo RabbitMQ e vira status HTTP na API. */
export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

const HTTP_STATUS: Record<ErrorCode, number> = {
  VALIDACAO: 400,
  NAO_ENCONTRADO: 404,
  CONFLITO: 409,
  TIMEOUT: 504,
  INDISPONIVEL: 503,
  INTERNO: 500,
};

export const httpStatusFor = (code: ErrorCode): number => HTTP_STATUS[code];

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
