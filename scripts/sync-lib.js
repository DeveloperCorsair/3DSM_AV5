#!/usr/bin/env node
/**
 * Copia shared/lib para services/<servico>/src/lib.
 *
 * Cada microsserviço é construído com o seu próprio diretório como contexto Docker
 * (isolamento total entre os serviços), então o código comum é copiado, e não referenciado.
 * Edite sempre shared/lib e rode:  node scripts/sync-lib.js
 * Para apenas verificar (CI):       node scripts/sync-lib.js --check
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const shared = path.join(root, 'shared', 'lib');
const services = ['api', 'profissionais', 'projetos', 'notificacoes', 'governanca'];
const check = process.argv.includes('--check');

let divergencias = 0;
for (const service of services) {
  const destino = path.join(root, 'services', service, 'src', 'lib');
  fs.mkdirSync(destino, { recursive: true });
  for (const arquivo of fs.readdirSync(shared).filter((f) => f.endsWith('.ts'))) {
    const origem = fs.readFileSync(path.join(shared, arquivo), 'utf8');
    const alvo = path.join(destino, arquivo);
    const atual = fs.existsSync(alvo) ? fs.readFileSync(alvo, 'utf8') : null;
    if (atual !== origem) {
      divergencias += 1;
      if (check) console.error(`DIVERGENTE: services/${service}/src/lib/${arquivo}`);
      else fs.writeFileSync(alvo, origem);
    }
  }
}

if (check) {
  if (divergencias) {
    console.error(`${divergencias} arquivo(s) fora de sincronia. Rode: node scripts/sync-lib.js`);
    process.exit(1);
  }
  console.log('shared/lib está sincronizado com todos os serviços.');
} else {
  console.log(`Sincronização concluída (${divergencias} arquivo(s) atualizados).`);
}
