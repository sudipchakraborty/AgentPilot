import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDb } from '../server/db.ts';
import { Workspace } from '../server/workspace.ts';
import { Office } from '../server/office.ts';
import { seedDemo } from '../server/seed.ts';

test('scoped task persistence, Markdown conflicts and path traversal', () => {
  const path = mkdtempSync(join(tmpdir(), 'agentpilot-test-'));
  const clock = () => new Date('2026-12-04T01:00:00Z');
  const workspace = new Workspace(join(path, 'workspace'));
  let db = openDb(join(path, 'app.sqlite'));
  try {
    let office = new Office(db, workspace, { demo: true, clock });
    seedDemo(db, workspace, clock);
    const owner = office.demoActor('demo-owner');
    const lead = office.demoActor('demo-lead');
    const task = office.saveTask(owner, { title: 'Purchase checklist', department_id: 'purchase', agent_id: 'nandini', prompt: 'Read stock list' });
    const markdown = office.exportPrompt(owner, task.id);
    assert.match(markdown, /Read stock list/);
    assert.equal(office.previewImport(owner, task.id, markdown.replace('Read stock list', 'Review quotes')).prompt, 'Review quotes');
    assert.throws(() => workspace.path(['purchase', '..', 'secrets']), /unsafe/i);
    office.saveTask(owner, { prompt: 'Normal task edit', expected_version: 1 }, task.id);
    assert.throws(() => office.previewImport(owner, task.id, markdown), /conflict/i);
    const other = office.saveTask(owner, { title: 'Software notes', department_id: 'software', prompt: 'Private' });
    assert.throws(() => office.task(lead, other.id), /not found/i);
    db.close();
    db = openDb(join(path, 'app.sqlite'));
    office = new Office(db, workspace, { demo: true, clock });
    assert.equal(office.task(owner, task.id).prompt, 'Normal task edit');
  } finally {
    db.close();
    rmSync(path, { recursive: true, force: true });
  }
});
