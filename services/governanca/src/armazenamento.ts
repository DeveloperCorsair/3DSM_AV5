import { appendFile, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

/** Espaço ocupado em disco por um diretório (volumes do Loki e do Jaeger montados somente para leitura). */
export async function tamanho(caminho: string): Promise<number> {
  const info = await lstat(caminho);
  if (!info.isDirectory()) return info.blocks * 512; // blocos alocados: ignora arquivos esparsos
  let total = 0;
  for (const nome of await readdir(caminho)) {
    total += await tamanho(join(caminho, nome)).catch(() => 0); // arquivo pode sumir durante a compactação
  }
  return total;
}

/** Log de auditoria (JSON por linha) com rotação e compactação gzip. */
export class Auditoria {
  private readonly arquivo: string;

  constructor(
    private readonly dir: string,
    private readonly maxBytes = 1024 * 1024,
    private readonly manter = 10,
  ) {
    this.arquivo = join(dir, 'auditoria.jsonl');
  }

  async registrar(entrada: object): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await appendFile(this.arquivo, `${JSON.stringify(entrada)}\n`);
    if ((await stat(this.arquivo)).size > this.maxBytes) await this.rotacionar();
  }

  async rotacionar(): Promise<void> {
    const antigo = `${this.arquivo}.rotacionando`;
    try {
      await rename(this.arquivo, antigo);
    } catch {
      return; // nada para rotacionar
    }
    await writeFile(join(this.dir, `auditoria-${Date.now()}.jsonl.gz`), gzipSync(await readFile(antigo)));
    await rm(antigo);
    const compactados = (await readdir(this.dir)).filter((f) => f.endsWith('.gz')).sort();
    for (const velho of compactados.slice(0, -this.manter)) await rm(join(this.dir, velho));
  }

  async ultimas(limite: number): Promise<unknown[]> {
    const linhas = (texto: string) => texto.split('\n').filter(Boolean);
    let todas = linhas(await readFile(this.arquivo, 'utf8').catch(() => ''));
    // completa com os arquivos já rotacionados, do mais novo para o mais antigo
    const compactados = (await readdir(this.dir).catch(() => [])).filter((f) => f.endsWith('.gz')).sort().reverse();
    for (const nome of compactados) {
      if (todas.length >= limite) break;
      todas = [...linhas(gunzipSync(await readFile(join(this.dir, nome))).toString('utf8')), ...todas];
    }
    return todas.slice(-limite).reverse().map((l) => JSON.parse(l));
  }
}
