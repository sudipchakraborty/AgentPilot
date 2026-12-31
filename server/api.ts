import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { login, logout, sessionUser } from './auth.ts';
import { all, readSnapshot, run, tx } from './db.ts';
import { metrics } from './metrics.ts';
import { bad, bodyOf, enumOf, found, HttpError, listOf, organizationRoles, requireRole, stringOf, userColumns, workRoles } from './model.ts';
import type { Body, Viewer } from './model.ts';
import { notificationEvents, notificationSettings, recipients } from './notifications.ts';
import type { Office } from './office.ts';
import { createManagerService, ManagerCommandError } from './manager/index.ts';
import { executeManagerAction, managerScope } from './manager/office-integration.ts';
import { createOllamaCommandProvider } from './manager/provider.ts';
import { cancelWork, queueNow, saveSchedule } from './work-control.ts';
import { configuredWorkModel, putSimulatedEmail, readWorkerHeartbeat, WorkerValidationError } from './worker/index.ts';

const cookieName = 'agentpilot_session';
const maxBodyBytes = 3_000_000;
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};
const demoIdentities = new Set(['demo-owner','demo-admin','demo-manager','demo-lead','demo-viewer','demo-auditor']);
const loginAttempts = new WeakMap<Office, { since: number; count: number }>();

async function requestBody(request: IncomingMessage): Promise<Body> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > maxBodyBytes) throw new HttpError(413, 'Request exceeds the 3 MB limit.');
    chunks.push(chunk as Buffer);
  }
  if (!size) return {};
  if ((request.headers['content-type'] ?? '').toLowerCase().split(';')[0].trim() !== 'application/json') {
    throw new HttpError(415, 'Use an application/json request body.');
  }
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { return bad('The request body contains invalid JSON.'); }
  return bodyOf(value);
}

function header(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === 'string' ? value : undefined;
}

function sessionToken(request: IncomingMessage): string {
  return request.headers.cookie?.split(';').map(piece => piece.trim()).find(piece => piece.startsWith(cookieName + '='))?.slice(cookieName.length + 1) ?? '';
}

function json(response: ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

function download(response: ServerResponse, filename: string, data: string | Buffer, contentType: string): void {
  const safeAscii = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  response.writeHead(200, { 'Content-Type': contentType, 'Content-Disposition': 'attachment; filename="' + safeAscii + '"' });
  response.end(data);
}

function browserBoundary(request: IncomingMessage): void {
  const host = request.headers.host;
  if (!host || !/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(host)) throw new HttpError(403, 'AgentPilot serves the local computer only.');
  const origin = request.headers.origin;
  if ((origin && origin !== 'http://' + host) || request.headers['sec-fetch-site'] === 'cross-site') {
    throw new HttpError(403, 'Use the AgentPilot workspace in its own tab.');
  }
}

function serveUi(response: ServerResponse, at: string, rootDir: string): void {
  const pathname = at === '/' ? '/index.html' : at;
  const file = resolve(rootDir, '.' + pathname);
  const candidate = relative(rootDir, file);
  if (!candidate || candidate.startsWith('..') || !mime[extname(file)]) throw new HttpError(404, 'Page not found.');
  try {
    const root = realpathSync(rootDir);
    const actual = realpathSync(file);
    if (relative(root, actual).startsWith('..') || !statSync(actual).isFile()) throw new HttpError(404, 'Page not found.');
    response.writeHead(200, { 'Content-Type': mime[extname(file)] });
    response.end(readFileSync(actual));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    throw new HttpError(at === '/' ? 503 : 404, at === '/' ? 'Build the office with npm run build, then reload.' : 'File not found.');
  }
}

function filteredMetrics(office: Office, viewer: Viewer, search: URLSearchParams) {
  return metrics(office, viewer, { from: search.get('from') || undefined, to: search.get('to') || undefined,
    department_id: search.get('department_id') || undefined, agent_id: search.get('agent_id') || undefined });
}

/** Build the local HTTP entry point around a caller-provided office and optional adapters. */
export function createOfficeServer(office: Office, options: { staticRoot?: string; env?: NodeJS.ProcessEnv } = {}) {
  const env = options.env ?? process.env;
  let ollama: ReturnType<typeof createOllamaCommandProvider> | undefined;
  if (env.AGENTPILOT_OLLAMA_MODEL) {
    try {
      ollama = createOllamaCommandProvider({
        url: env.AGENTPILOT_OLLAMA_URL ?? 'http://127.0.0.1:11434', model: env.AGENTPILOT_OLLAMA_MODEL,
      });
    } catch {
      console.error('The optional Ollama provider could not be configured. The local command parser is available.');
    }
  }
  const manager = createManagerService({ db: office.db, clock: office.clock, ai: ollama });
  const workModel = configuredWorkModel(env)?.label ?? null;
  const staticRoot = resolve(options.staticRoot ?? join('dist', 'web'));

  function authenticate(request: IncomingMessage) {
    const actor = header(request, 'x-demo-user') || 'demo-owner';
    if (office.demo && !demoIdentities.has(actor)) throw new HttpError(404, 'Demo account not found.');
    const account = office.demo ? office.demoActor(actor) : sessionUser(office.db, sessionToken(request), office.now());
    return account ? office.chooseCompany(account, header(request, 'x-company-id')) : undefined;
  }

  function bootstrap(viewer: Viewer) {
    const accounts = ['owner','admin'].includes(viewer.role) ? office.users(viewer) : [];
    const demoUsers = office.demo ? all<Viewer>(office.db, 'SELECT ' + userColumns +
      " FROM users WHERE company_id='demo-company' AND id IN ('demo-owner','demo-admin','demo-manager','demo-lead','demo-viewer','demo-auditor') ORDER BY rowid")
      .map(({ id, name, role, department_id }) => ({ id, name, role, department_id })) : [];
    const worker = readWorkerHeartbeat(office.db, office.now());
    const policy = ['owner','admin'].includes(viewer.role) ? notificationSettings(office.db, viewer.company_id) : { events: [], recipient_ids: [] };
    return {
      demo: office.demo, viewer, company: office.company(viewer),
      companies: office.memberships(viewer).map(member => office.company(member)),
      users: office.demo ? demoUsers : accounts,
      accounts,
      departments: office.departments(viewer), agents: office.agents(viewer), tasks: office.tasks(viewer),
      ...office.scopedWork(viewer), ...office.notices(viewer), metrics: metrics(office, viewer),
      worker: worker ? { online: worker.online, last_seen_at: worker.observed_at } : { online: false, last_seen_at: null },
      settings: policy, providers: { ai: Boolean(ollama), work: workModel, smtp: !office.demo && env.AGENTPILOT_SMTP_ENABLED === '1' },
    };
  }

  async function dispatch(request: IncomingMessage, response: ServerResponse, url: URL): Promise<unknown> {
    const method = request.method;
    const [root, key, action, sub, ...extra] = url.pathname.split('/').slice(2).map(decodeURIComponent);
    if (extra.length) throw new HttpError(404, 'Endpoint not found.');
    if (method === 'GET' && root === 'health' && !key) return { ok: true };
    if (method === 'POST' && root === 'login' && !key) {
      if (office.demo) throw new HttpError(400, 'Choose a demo account from the workspace menu.');
      const now = office.clock().getTime();
      const attempt = loginAttempts.get(office);
      const current = attempt && now - attempt.since < 60_000 ? attempt : { since: now, count: 0 };
      if (current.count >= 15) throw new HttpError(429, 'Try signing in again in one minute.');
      current.count++;
      loginAttempts.set(office, current);
      const input = await requestBody(request);
      const token = login(office.db, input.email, input.password, office.now());
      loginAttempts.delete(office);
      response.setHeader('Set-Cookie', cookieName + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200');
      return { ok: true };
    }
    if (method === 'POST' && root === 'logout' && !key) {
      if (!office.demo) logout(office.db, sessionToken(request));
      response.setHeader('Set-Cookie', cookieName + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
      return { ok: true };
    }
    const inputBody = method === 'GET' ? {} : await requestBody(request);
    const viewer = authenticate(request);
    if (method === 'GET' && root === 'bootstrap' && !key) return viewer ? readSnapshot(office.db, () => bootstrap(viewer)) : { demo: false, viewer: null };
    if (!viewer) throw new HttpError(401, 'Sign in to open the workspace.');
    if (root === 'companies' && !key && method === 'POST') return office.createCompany(viewer, inputBody);
    if (root === 'company' && !key && method === 'PATCH') return office.saveCompany(viewer, inputBody);
    if (root === 'departments' && !action && (key ? method === 'PATCH' : method === 'POST')) return office.saveDepartment(viewer, inputBody, key);
    if (root === 'agents' && !action && (key ? method === 'PATCH' : method === 'POST')) return office.saveAgent(viewer, inputBody, key);
    if (root === 'users' && !action && (key ? method === 'PATCH' : method === 'POST')) return office.saveUser(viewer, inputBody, key);

    if (root === 'tasks') {
      if (!key && method === 'POST') return office.saveTask(viewer, inputBody);
      if (key && !action && method === 'PATCH') return office.saveTask(viewer, inputBody, key);
      if (key && !action && method === 'GET') return readSnapshot(office.db, () => office.detail(viewer, key));
      if (key && action === 'export' && !sub && method === 'GET') {
        return download(response, key + '.md', office.exportPrompt(viewer, key), 'text/markdown; charset=utf-8');
      }
      if (key && action === 'schedule' && !sub && method === 'PUT') return saveSchedule(office, viewer, key, inputBody);
      if (key && method === 'POST') {
        if (action === 'import') {
          const { markdown } = inputBody;
          if (sub === 'preview') return office.previewImport(viewer, key, markdown);
          if (!sub) return office.importPrompt(viewer, key, markdown);
        }
        if (!sub && action === 'reassign') return office.reassign(viewer, key, inputBody);
        if (!sub && action === 'manual') return office.submitManual(viewer, key, inputBody);
        if (!sub && action === 'approve') return office.approve(viewer, key, inputBody.expected_version);
        if (!sub && action === 'run') return queueNow(office, viewer, key, inputBody.expected_version);
        if (!sub && action === 'cancel') return cancelWork(office, viewer, key);
      }
    }
    if (root === 'runs' && key && action === 'review' && !sub && method === 'POST') return office.review(viewer, key, inputBody);
    if (root === 'drafts' && key && !action && method === 'PATCH') return office.editDraft(viewer, key, inputBody);
    if (root === 'artifacts' && key && !action && method === 'GET') {
      const file = office.artifact(viewer, key);
      return download(response, file.filename, file.data, 'application/octet-stream');
    }
    if (root === 'demo' && key === 'incoming' && !action && method === 'POST' && office.demo) {
      requireRole(viewer, workRoles);
      const input = inputBody;
      const dept = office.department(viewer, stringOf(input.department_id ?? viewer.department_id ??
        (viewer.company_id === 'demo-company' ? 'purchase' : undefined), 'Department'));
      if (dept.archived) bad('Choose an active department.');
      return tx(office.db, () => {
        const result = putSimulatedEmail(office.db, viewer.company_id, { ...input, department_id: dept.id }, office.now());
        office.audit(viewer, 'demo.incoming', dept.id, { company_id: viewer.company_id, department_id: dept.id }, {}, { source_recorded: true });
        return result;
      });
    }
    if (root === 'commands' && !action && method === 'POST') {
      const input = inputBody;
      if (key === 'preview') return manager.preview(managerScope(office, viewer), input.text, input.provider);
      if (key === 'confirm') return manager.confirm(
        () => managerScope(office, found(authenticate(request), 'Account')), input.id,
        proposal => executeManagerAction(office, found(authenticate(request), 'Account'), proposal,
          (actor, taskId, schedule) => saveSchedule(office, actor, taskId, schedule)));
    }
    if (root === 'settings' && key === 'notifications') {
      requireRole(viewer, organizationRoles);
      if (!action && method === 'PUT') {
        const input = inputBody;
        const events = listOf(input.events, 'Events').map(value => enumOf(value, notificationEvents, 'event'));
        const recipientIds = listOf(input.recipient_ids, 'Recipients');
        return tx(office.db, () => {
          for (const recipientId of recipientIds) office.user(viewer, recipientId);
          const before = notificationSettings(office.db, viewer.company_id);
          run(office.db, `INSERT INTO notification_settings VALUES (?,?,?) ON CONFLICT(company_id) DO UPDATE SET
            events=excluded.events,recipient_ids=excluded.recipient_ids`, viewer.company_id, JSON.stringify(events), JSON.stringify(recipientIds));
          office.audit(viewer, 'notification.policy_updated', viewer.company_id, viewer,
            { events: before.events, recipient_count: before.recipient_ids.length }, { events, recipient_count: recipientIds.length });
          return notificationSettings(office.db, viewer.company_id);
        });
      }
      if (action === 'preview' && !sub && method === 'POST') {
        const input = inputBody;
        const task = office.task(viewer, stringOf(input.task_id, 'Task'));
        const ids = input.recipient_ids === undefined ? undefined : listOf(input.recipient_ids, 'Recipients');
        return { recipients: recipients(office.db, task, ids) };
      }
    }
    if (root === 'notifications' && key && action === 'read' && !sub && method === 'POST') {
      office.markNotice(viewer, key);
      return { ok: true };
    }
    if (root === 'metrics' && !key && method === 'GET') return readSnapshot(office.db, () => filteredMetrics(office, viewer, url.searchParams));
    if (root === 'audit' && !key && method === 'GET') return office.scopedAudit(viewer);
    throw new HttpError(404, 'Endpoint not found.');
  }

  return createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data:; media-src 'self' blob:");
    try {
      browserBoundary(request);
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (!url.pathname.startsWith('/api/')) {
        if (request.method !== 'GET') throw new HttpError(404, 'Page not found.');
        return serveUi(response, decodeURIComponent(url.pathname), staticRoot);
      }
      const value = await dispatch(request, response, url);
      if (!response.writableEnded) json(response, value);
    } catch (error) {
      if (response.writableEnded || response.destroyed) return;
      if (error instanceof HttpError || error instanceof WorkerValidationError || error instanceof ManagerCommandError) {
        json(response, { error: error.message }, error.status);
      } else if (error instanceof URIError) {
        json(response, { error: 'The request path contains invalid encoding.' }, 400);
      } else {
        console.error('AgentPilot request failed.', error instanceof Error ? error.message : 'Unknown error.');
        json(response, { error: 'The workspace could not complete this request. Reload or check the local server log.' }, 500);
      }
    }
  });
}
