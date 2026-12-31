import { hashPassword, emailOf } from './auth.ts';
import { id, one, run, tx } from './db.ts';
import type { Db } from './db.ts';
import { Office } from './office.ts';
import type { Clock, Viewer } from './model.ts';
import type { Workspace } from './workspace.ts';
import { putSimulatedEmail } from './worker/index.ts';

/** Populate the isolated demo database with stakeholders and sample assignments. */
export function seedDemo(db: Db, workspace: Workspace, clock?: Clock): void {
  const office = new Office(db, workspace, { demo: true, clock });
  tx(db, () => {
    if (one(db, "SELECT id FROM companies WHERE id='demo-company'")) return;
    const at = office.now();
    run(db, "INSERT INTO companies VALUES ('demo-company','AgentPilot Demo Office','Asia/Kolkata','demo-manager-agent','Office Manager','',?)", at);
    for (const [key, name] of [['purchase','Purchase'], ['embedded','Embedded Systems'], ['software','Software'], ['ai','AI'], ['rd','R&D']]) {
      run(db, 'INSERT INTO departments VALUES (?, ?, ?, 0)', key, 'demo-company', name);
      workspace.folder(['demo-company', key]);
    }
    const accounts = [
      ['demo-owner', 'Aarav Sen', 'owner', null], ['demo-admin', 'Office Admin', 'admin', null],
      ['demo-manager', 'Office Manager', 'manager', null], ['demo-lead', 'Purchase Lead', 'lead', 'purchase'],
      ['demo-viewer', 'Software Viewer', 'viewer', 'software'], ['demo-auditor', 'Office Auditor', 'auditor', null],
    ] as const;
    for (const [key, name, role, department] of accounts) {
      run(db, 'INSERT INTO users (id,company_id,department_id,name,email,role) VALUES (?,?,?,?,?,?)',
        key, 'demo-company', department, name, key + '@example.test', role);
    }
    run(db, 'INSERT INTO agents VALUES (?,?,?,?,?,?,?,?,?,?)', 'nandini', 'demo-company', 'purchase', 'Nandini',
      'Purchase Coordinator', '["manual","ai_work","cash_book"]', 'Check purchase records and attach verifiable evidence.', 'available', 1, 0);
    run(db, 'INSERT INTO agents VALUES (?,?,?,?,?,?,?,?,?,?)', 'oishi', 'demo-company', 'purchase', 'Oishi',
      'Vendor Communications', '["manual","ai_work","email_draft"]', 'Prepare replies for review using the approved local draft adapter.', 'available', 1, 0);
    const owner = office.demoActor('demo-owner');
    office.saveTask(owner, { title: 'Review vendor quotation checklist', department_id: 'purchase', agent_id: 'nandini', priority: 'high',
      objective: 'Review the purchase quotation checklist for completeness.', acceptance: 'Attach the reviewed checklist with any missing items flagged.',
      output_requirements: 'One annotated checklist file.', prompt: 'Compare all supplier quotations with the current checklist. Record gaps and attach the reviewed checklist.' });
    office.saveTask(owner, { title: 'Draft a response to the supply inquiry', department_id: 'purchase', agent_id: 'oishi', capability: 'email_draft',
      inputs: { source_id: 'demo-supply-001' }, objective: 'Prepare a local reply draft for the simulated supply inquiry.',
      acceptance: 'The reply draft references the original inquiry and is ready for review.', prompt: 'Acknowledge the inquiry and leave a reviewer-editable draft.' });
    office.saveTask(owner, { title: 'Prepare the release QA checklist', department_id: 'software', objective: 'Collect test coverage and known release risks.',
      acceptance: 'The checklist can be assigned to a Software agent.', prompt: 'List smoke checks and attach test evidence after assignment.' });
    putSimulatedEmail(db, 'demo-company', { department_id: 'purchase', source_id: 'demo-supply-001', sender: 'vendor@example.test',
      subject: 'Supply inquiry', body: 'Could you confirm when the office supplies can be collected?' }, at);
  });
}

/** Initialize an empty live database from local environment credentials. */
export function seedLive(db: Db, workspace: Workspace, options: { company?: string; email?: string; password?: string }): void {
  tx(db, () => {
    if (one(db, 'SELECT id FROM companies LIMIT 1')) return;
    if (!options.email || !options.password) throw new Error('First live startup requires AGENTPILOT_OWNER_EMAIL and AGENTPILOT_OWNER_PASSWORD.');
    const viewer: Viewer = { id: id(), company_id: id(), department_id: null, email: emailOf(options.email),
      name: 'Owner', role: 'owner' };
    run(db, 'INSERT INTO companies (id,name,manager_id,created_at) VALUES (?,?,?,?)', viewer.company_id,
      options.company?.trim().slice(0, 200) || 'My Office', id(), new Date().toISOString());
    run(db, 'INSERT INTO users (id,company_id,name,email,role,password_hash) VALUES (?,?,?,?,?,?)',
      viewer.id, viewer.company_id, viewer.name, viewer.email, viewer.role, hashPassword(options.password));
    workspace.folder([viewer.company_id]);
  });
}
