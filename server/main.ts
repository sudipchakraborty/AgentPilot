import { createOfficeServer } from './api.ts';
import { configuration, openOffice } from './config.ts';
import { startWorker } from './runtime.ts';

const config = configuration();
const office = openOffice(config);
const stop = config.embedWorker ? startWorker(office) : undefined;
const server = createOfficeServer(office);
server.listen(config.port, '127.0.0.1', () => {
  const address = server.address();
  console.log('AgentPilot ' + (office.demo ? 'demo' : 'live') + ' workspace at http://127.0.0.1:' + (typeof address === 'object' ? address?.port : config.port));
});
const shutdown = () => {
  server.close(async () => { await stop?.(); office.db.close(); process.exit(0); });
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
