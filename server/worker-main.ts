import { openOffice } from './config.ts';
import { startWorker } from './runtime.ts';

const office = openOffice();
const stop = startWorker(office);
console.log('AgentPilot worker polling the ' + (office.demo ? 'demo' : 'live') + ' workspace.');
const shutdown = async () => { await stop(); office.db.close(); process.exit(0); };
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
