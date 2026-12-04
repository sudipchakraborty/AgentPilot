import { renameSync, existsSync } from 'node:fs';
import { configuration, openOffice } from './config.ts';
import { id } from './db.ts';

if (process.argv[2] !== 'reset-demo') throw new Error('Use npm run demo:reset.');
const config = configuration({ ...process.env, AGENTPILOT_MODE: 'demo' });
if (existsSync(config.base)) {
  const backup = config.base + '-backup-' + id();
  renameSync(config.base, backup);
  console.log('Previous demo moved to ' + backup);
}
openOffice(config).db.close();
console.log('Seeded isolated demo at ' + config.base);
