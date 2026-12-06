import { Pool } from 'pg';
import { errorMessage } from './errors';
import { Logger } from './logger';
import { sleep } from './util';

export function createPool(connectionString: string, log: Logger): Pool {
  const pool = new Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
  });
  // Sem este handler, um erro em conexão ociosa derrubaria o processo.
  pool.on('error', (e) => log.error('Erro em conexão ociosa do PostgreSQL', e));
  return pool;
}

export async function waitForDb(pool: Pool, log: Logger, maxAttempts = 30, delayMs = 2000): Promise<void> {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await pool.query('SELECT 1');
      log.info('Conectado ao PostgreSQL');
      return;
    } catch (e) {
      log.warn(`PostgreSQL indisponível (${attempt}/${maxAttempts})`, errorMessage(e));
      await sleep(delayMs);
    }
  }
  throw new Error('Não foi possível conectar ao PostgreSQL');
}

export async function checkDb(pool: Pool): Promise<boolean> {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}
