import { resolve, join } from 'node:path';
import { openDb } from './db.ts';
import { Workspace } from './workspace.ts';
import { Office } from './office.ts';
import { seedDemo, seedLive } from './seed.ts';

/** Resolve isolated storage paths and standalone runtime options. */
export function configuration(env: NodeJS.ProcessEnv = process.env) {
  const mode = env.AGENTPILOT_MODE ?? 'demo';
  if (mode !== 'demo' && mode !== 'live') throw new Error('AGENTPILOT_MODE must be demo or live.');
  const port = Number(env.AGENTPILOT_PORT ?? '4310');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('AGENTPILOT_PORT must be a valid port.');
  const base = join(resolve(env.AGENTPILOT_DATA_DIR ?? 'data'), mode);
  return { demo: mode === 'demo', port, db: join(base, 'office.sqlite'), workspace: join(base, 'workspace'), base, embedWorker: env.AGENTPILOT_EMBED_WORKER !== '0' };
}

export type Configuration = ReturnType<typeof configuration>;

/** Open an office with environment or fixture settings injected by the caller. */
export function openOffice(config = configuration(), env = process.env): Office {
  const db = openDb(config.db);
  try {
    const workspace = new Workspace(config.workspace);
    if (config.demo) seedDemo(db, workspace);
    else seedLive(db, workspace, { company: env.AGENTPILOT_COMPANY_NAME, email: env.AGENTPILOT_OWNER_EMAIL, password: env.AGENTPILOT_OWNER_PASSWORD });
    return new Office(db, workspace, { demo: config.demo });
  } catch (error) {
    db.close();
    throw error;
  }
}
