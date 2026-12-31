import { hashPassword, emailOf } from './auth.ts';
import { all, id, one, run, tx } from './db.ts';
import type { Db } from './db.ts';
import { bad, boolOf, canSee, conflict, enumOf, found, HttpError, organizationRoles, requireRole,
  roles, stringOf, systemClock, timezoneOf, userColumns, workRoles, listOf } from './model.ts';
import type { Agent, Body, Clock, Company, Department, Viewer } from './model.ts';
import { Workspace } from './workspace.ts';

type AgentRow = Omit<Agent, 'capabilities'> & { capabilities: string };
export const decodeAgent = (agent: AgentRow): Agent => ({ ...agent, capabilities: JSON.parse(agent.capabilities) as string[] });

/** Scope and maintain the company hierarchy independently of API request handling. */
export class Organization {
  readonly db: Db;
  readonly workspace: Workspace;
  readonly clock: Clock;
  readonly demo: boolean;

  constructor(db: Db, workspace: Workspace, options: { clock?: Clock; demo?: boolean } = {}) {
    this.db = db;
    this.workspace = workspace;
    this.clock = options.clock ?? systemClock;
    this.demo = options.demo ?? false;
  }

  now() { return this.clock().toISOString(); }

  audit(viewer: Viewer | string, action: string, entityId: string,
    scope: { company_id: string; department_id: string | null },
    before: Body = {}, after: Body = {}, at = this.now()): void {
    run(this.db, 'INSERT INTO audit VALUES (?,?,?,?,?,?,?,?,?)', id(), scope.company_id, scope.department_id,
      typeof viewer === 'string' ? viewer : viewer.id, action, entityId, at, JSON.stringify(before), JSON.stringify(after));
  }

  demoActor(userId: string): Viewer {
    return found(one<Viewer>(this.db, 'SELECT ' + userColumns + ' FROM users WHERE id=?', userId), 'Demo account');
  }

  company(viewer: Viewer): Company {
    return found(one<Company>(this.db, 'SELECT * FROM companies WHERE id=?', viewer.company_id), 'Company');
  }

  /** Switch only across memberships held by the same local principal. */
  memberships(viewer: Viewer): Viewer[] {
    return all<Viewer>(this.db, `SELECT ${userColumns} FROM users
      WHERE id=? OR (email=? AND password_hash IS NOT NULL AND password_hash=(SELECT password_hash FROM users WHERE id=?))
      OR (?=1 AND email=? AND role='owner' AND password_hash IS NULL AND ?='owner') ORDER BY rowid`,
    viewer.id, viewer.email, viewer.id, Number(this.demo), viewer.email, viewer.role);
  }

  chooseCompany(viewer: Viewer, companyId?: string): Viewer {
    if (!companyId || companyId === viewer.company_id) return viewer;
    return found(this.memberships(viewer).find(member => member.company_id === companyId), 'Company membership');
  }

  createCompany(viewer: Viewer, input: Body): Company {
    requireRole(viewer, ['owner']);
    const name = stringOf(input.name, 'Company name').trim();
    const zone = timezoneOf(input.timezone ?? 'Asia/Kolkata');
    const companyId = id();
    return tx(this.db, () => {
      run(this.db, 'INSERT INTO companies (id,name,timezone,manager_id,created_at) VALUES (?,?,?,?,?)',
        companyId, name, zone, id(), this.now());
      const owner = { ...viewer, id: id(), company_id: companyId, department_id: null };
      run(this.db, `INSERT INTO users (id,company_id,name,email,role,password_hash)
        VALUES (?,?,?,?,?,(SELECT password_hash FROM users WHERE id=?))`, owner.id, companyId, viewer.name, viewer.email, 'owner', viewer.id);
      this.workspace.folder([companyId]);
      this.audit(viewer, 'company.created', companyId, owner, {}, { manager: true });
      return this.company(owner);
    });
  }

  saveCompany(viewer: Viewer, input: Body): Company {
    requireRole(viewer, organizationRoles);
    const company = this.company(viewer);
    const name = stringOf(input.name ?? company.name, 'Company name').trim();
    const zone = timezoneOf(input.timezone ?? company.timezone);
    const manager = stringOf(input.manager_name ?? company.manager_name, 'Manager name').trim();
    const instructions = stringOf(input.manager_instructions ?? company.manager_instructions, 'Manager instructions', 30_000, false);
    return tx(this.db, () => {
      run(this.db, 'UPDATE companies SET name=?,timezone=?,manager_name=?,manager_instructions=? WHERE id=?',
        name, zone, manager, instructions, company.id);
      this.audit(viewer, 'company.updated', company.id, viewer, { timezone: company.timezone }, { timezone: zone, managerEdited: manager !== company.manager_name });
      return this.company(viewer);
    });
  }

  departments(viewer: Viewer): Department[] {
    return all<Department>(this.db, 'SELECT * FROM departments WHERE company_id=? AND (? IS NULL OR id=?) ORDER BY archived,name,id',
      viewer.company_id, viewer.department_id, viewer.department_id);
  }

  department(viewer: Viewer, departmentId: string): Department {
    const result = one<Department>(this.db, 'SELECT * FROM departments WHERE company_id=? AND id=?', viewer.company_id, departmentId);
    return found(result && canSee(viewer, result.company_id, result.id) ? result : undefined, 'Department');
  }

  saveDepartment(viewer: Viewer, input: Body, departmentId?: string): Department {
    requireRole(viewer, organizationRoles);
    return tx(this.db, () => {
      const before = departmentId ? this.department(viewer, departmentId) : undefined;
      const name = stringOf(input.name ?? before?.name, 'Department name').trim();
      const archived = boolOf(input.archived ?? before?.archived ?? false, 'Archived');
      const key = before?.id ?? id();
      if (archived && !before?.archived && one(this.db, `SELECT r.id FROM runs r JOIN tasks t ON t.id=r.task_id
        WHERE t.department_id=? AND r.state IN ('queued','running','retrying') LIMIT 1`, key)) {
        conflict('Cancel or finish active runs before archiving this department.');
      }
      if (before) run(this.db, 'UPDATE departments SET name=?,archived=? WHERE id=?', name, archived, key);
      else run(this.db, 'INSERT INTO departments VALUES (?,?,?,?)', key, viewer.company_id, name, archived);
      this.workspace.folder([viewer.company_id, key]);
      this.audit(viewer, before ? 'department.updated' : 'department.created', key,
        { company_id: viewer.company_id, department_id: key }, before ? { archived: before.archived } : {}, { archived });
      return this.department(viewer, key);
    });
  }

  agents(viewer: Viewer): Agent[] {
    return all<AgentRow>(this.db, 'SELECT * FROM agents WHERE company_id=? AND (? IS NULL OR department_id=?) ORDER BY archived,name,id',
      viewer.company_id, viewer.department_id, viewer.department_id).map(decodeAgent);
  }

  agent(viewer: Viewer, agentId: string): Agent {
    const result = one<AgentRow>(this.db, 'SELECT * FROM agents WHERE id=? AND company_id=?', agentId, viewer.company_id);
    return decodeAgent(found(result && canSee(viewer, result.company_id, result.department_id) ? result : undefined, 'Agent'));
  }

  saveAgent(viewer: Viewer, input: Body, agentId?: string): Agent {
    requireRole(viewer, workRoles);
    return tx(this.db, () => {
      const before = agentId ? this.agent(viewer, agentId) : undefined;
      const department = this.department(viewer, stringOf(input.department_id ?? before?.department_id, 'Department'));
      if (department.archived) conflict('Restore the department before editing agents.');
      if (before && before.department_id !== department.id && one(this.db, 'SELECT id FROM tasks WHERE agent_id=? LIMIT 1', before.id)) {
        conflict('Hand over assigned work before moving this agent to another department.');
      }
      const name = stringOf(input.name ?? before?.name, 'Agent name').trim();
      const role = stringOf(input.role ?? before?.role ?? 'Virtual Employee', 'Agent role').trim();
      const instructions = stringOf(input.instructions ?? before?.instructions ?? '', 'Agent instructions', 30_000, false);
      const availability = enumOf(input.availability ?? before?.availability ?? 'available', ['available', 'busy', 'offline'], 'availability');
      const enabled = boolOf(input.enabled ?? before?.enabled ?? true, 'Enabled');
      const archived = boolOf(input.archived ?? before?.archived ?? false, 'Archived');
      const capabilities = listOf(input.capabilities ?? before?.capabilities ?? (viewer.role === 'owner' || viewer.role === 'admin' ? ['manual', 'ai_work'] : ['manual']), 'Capability');
      if (viewer.role === 'lead' || viewer.role === 'manager') {
        const previous = new Set(before?.capabilities ?? []);
        // A Manager or lead can assign the manual capability; only Owner/Admin can grant adapter access.
        if (capabilities.some(capability => capability !== 'manual' && !previous.has(capability))) {
          throw new HttpError(403, 'An Owner or Admin must grant adapter capabilities.');
        }
      }
      const key = before?.id ?? id();
      run(this.db, `INSERT INTO agents VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET department_id=excluded.department_id,name=excluded.name,role=excluded.role,
        capabilities=excluded.capabilities,instructions=excluded.instructions,availability=excluded.availability,enabled=excluded.enabled,archived=excluded.archived`,
      key, viewer.company_id, department.id, name, role, JSON.stringify(capabilities), instructions, availability, enabled, archived);
      this.audit(viewer, before ? 'agent.updated' : 'agent.created', key, { company_id: viewer.company_id, department_id: department.id },
        before ? { availability: before.availability, enabled: before.enabled, archived: before.archived, capabilities: before.capabilities } : {},
        { availability, enabled, archived, capabilities });
      return this.agent(viewer, key);
    });
  }

  users(viewer: Viewer): Viewer[] {
    return all<Viewer>(this.db, 'SELECT ' + userColumns + ' FROM users WHERE company_id=? AND (? IS NULL OR department_id=?) ORDER BY name',
      viewer.company_id, viewer.department_id, viewer.department_id);
  }

  user(viewer: Viewer, userId: string): Viewer {
    return found(one<Viewer>(this.db, 'SELECT ' + userColumns + ' FROM users WHERE company_id=? AND id=? AND (? IS NULL OR department_id=?)',
      viewer.company_id, userId, viewer.department_id, viewer.department_id), 'Account');
  }

  saveUser(viewer: Viewer, input: Body, userId?: string): Viewer {
    requireRole(viewer, organizationRoles);
    return tx(this.db, () => {
      const before = userId ? this.user(viewer, userId) : undefined;
      const role = enumOf(input.role ?? before?.role, roles, 'role');
      if (viewer.role !== 'owner' && ([role, before?.role].some(value => value === 'owner' || value === 'admin'))) {
        throw new HttpError(403, 'Only an Owner can manage Owner or Admin accounts.');
      }
      const scope = input.department_id === undefined ? before?.department_id : input.department_id;
      const departmentId = scope ? this.department(viewer, stringOf(scope, 'Department')).id : null;
      if (role === 'lead' && !departmentId) bad('A Department Lead requires a department.');
      if (departmentId && (role === 'owner' || role === 'admin')) bad('Owner and Admin are company-wide roles.');
      if (before?.role === 'owner' && role !== 'owner' && !one(this.db,
        "SELECT id FROM users WHERE company_id=? AND role='owner' AND id<>?", viewer.company_id, before.id)) conflict('The company requires an Owner.');
      const email = emailOf(input.email ?? before?.email);
      const name = stringOf(input.name ?? before?.name, 'Account name').trim();
      if (one(this.db, 'SELECT id FROM users WHERE company_id=? AND email=? AND id<>?', viewer.company_id, email, before?.id ?? '')) {
        conflict('An account already uses this email in the company.');
      }
      const key = before?.id ?? id();
      const password = input.password === undefined ? null : hashPassword(input.password);
      if (!before && !this.demo && !password) bad('A new account requires a password.');
      run(this.db, `INSERT INTO users (id,company_id,department_id,name,email,role,password_hash) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET department_id=excluded.department_id,name=excluded.name,email=excluded.email,role=excluded.role,
        password_hash=coalesce(excluded.password_hash,users.password_hash)`, key, viewer.company_id, departmentId, name, email, role, password);
      if (password && before) run(this.db, 'DELETE FROM sessions WHERE user_id=?', key);
      this.audit(viewer, before ? 'account.updated' : 'account.created', key, { company_id: viewer.company_id, department_id: departmentId },
        before ? { role: before.role, department_id: before.department_id } : {}, { role, department_id: departmentId });
      return this.user(viewer, key);
    });
  }
}
