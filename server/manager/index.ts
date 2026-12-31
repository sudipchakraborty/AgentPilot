import { id, one, run, tx, type Db } from '../db.ts';
import { parseCommand } from './grammar.ts';
import { resolveCommand, validateConfirmation } from './resolve.ts';
import { ManagerCommandError, type CommandProvider, type ManagerAction, type ManagerResponse, type ManagerScope } from './types.ts';

export type { CommandProvider, ManagerAction, ManagerResponse, ManagerScope } from './types.ts';
export { ManagerCommandError } from './types.ts';

const commandLimit = 13_000;
const proposalLifetimeMs = 15 * 60 * 1000;
const expiredRetentionMs = 24 * 60 * 60 * 1000;
const examples = 'Try “status”, “create agent Tara in Purchase”, “ask Nandini to draft a vendor checklist”, “assign File slips to Nandini in Purchase”, or “schedule File slips weekends 06:00–07:00”.';

interface ProposalRow {
  payload: string;
  expires_at: string;
  consumed_at: string | null;
}

/** Dependencies for Manager requests. The caller authenticates humans and owns business mutations. */
export interface ManagerOptions {
  db: Db;
  clock?: () => Date;
  ai?: CommandProvider;
}

/** Build a command and confirmation service backed by the caller's workspace database. */
export function createManagerService({ db, clock = () => new Date(), ai }: ManagerOptions) {
  return {
    /** Preview a scoped mutation or read status without creating a proposal. */
    async preview(scope: ManagerScope, text: unknown, provider: unknown = 'local'): Promise<ManagerResponse> {
      if (typeof text !== 'string' || !text.trim() || text.length > commandLimit || text.includes('\u0000')) {
        return { kind: 'clarify', message: `Enter one command of up to ${commandLimit.toLocaleString('en-IN')} characters.` };
      }
      if (provider !== 'local' && provider !== 'ai') throw new ManagerCommandError(400, 'Choose a supported command provider.');
      let intent = parseCommand(text.trim(), scope.timezone);
      if (!intent && provider === 'ai') {
        if (!ai) return { kind: 'unavailable', message: 'The local AI provider is disabled. Use a typed command or configure Ollama.' };
        try {
          const candidate = await ai.translate(text.trim());
          if (typeof candidate === 'string' && candidate.length <= commandLimit && !candidate.includes('\u0000')) {
            intent = parseCommand(candidate.trim(), scope.timezone);
          }
        } catch {
          return { kind: 'unavailable', message: 'The local AI provider is unavailable. Check Ollama and its model, or use a typed command.' };
        }
      }
      if (!intent) return { kind: 'clarify', message: `This request does not match a supported command. ${examples}` };

      try {
        const resolved = resolveCommand(intent, scope);
        if ('kind' in resolved) return resolved;
        const now = clock();
        const expires_at = new Date(now.getTime() + proposalLifetimeMs).toISOString();
        const proposalId = id();
        tx(db, () => {
          run(db, 'DELETE FROM manager_proposals WHERE expires_at < ?', new Date(now.getTime() - expiredRetentionMs).toISOString());
          run(db, `INSERT INTO manager_proposals (id, company_id, user_id, payload, created_at, expires_at)
            VALUES (?, ?, ?, ?, ?, ?)`, proposalId, scope.companyId, scope.userId, JSON.stringify(resolved.action), now.toISOString(), expires_at);
        });
        return { kind: 'proposal', id: proposalId, preview: resolved.preview, expires_at };
      } catch (error) {
        if (error instanceof ManagerCommandError) return { kind: 'clarify', message: error.message };
        throw error;
      }
    },

    /** Execute a current, actor-bound proposal once. The callback must be synchronous and transactional. */
    confirm<T>(scope: ManagerScope | (() => ManagerScope), proposalId: unknown, execute: (action: ManagerAction) => T): T {
      if (typeof proposalId !== 'string' || !/^[a-f0-9-]{36}$/u.test(proposalId)) {
        throw new ManagerCommandError(400, 'Choose a valid proposal to confirm.');
      }
      return tx(db, () => {
        const current = typeof scope === 'function' ? scope() : scope;
        const now = clock().toISOString();
        const saved = one<ProposalRow>(db, `SELECT payload, expires_at, consumed_at FROM manager_proposals
          WHERE id=? AND company_id=? AND user_id=?`, proposalId, current.companyId, current.userId);
        if (!saved) throw new ManagerCommandError(404, 'This proposal is unavailable to your account.');
        if (saved.consumed_at) throw new ManagerCommandError(409, 'This proposal has already been confirmed.');
        if (saved.expires_at <= now) throw new ManagerCommandError(410, 'This proposal expired. Build a new proposal.');
        const action = JSON.parse(saved.payload) as ManagerAction;
        validateConfirmation(current, action);
        const result = execute(action);
        if (result && typeof result === 'object' && 'then' in result) throw new Error('Manager confirmation requires a synchronous operation.');
        run(db, 'UPDATE manager_proposals SET consumed_at=?, payload=NULL WHERE id=?', now, proposalId);
        return result;
      });
    },
  };
}
