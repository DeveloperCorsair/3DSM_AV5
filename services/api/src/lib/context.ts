import { AsyncLocalStorage } from 'node:async_hooks';

/** Identificador de correlação que acompanha a requisição entre HTTP, RabbitMQ e logs. */
export const correlation = new AsyncLocalStorage<string>();
export const correlationId = (): string | undefined => correlation.getStore();
