import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium, type Page } from 'playwright-core';
import { createOfficeServer } from '../server/api.ts';
import { configuration, openOffice } from '../server/config.ts';
import { startWorker } from '../server/runtime.ts';

const browserPath = process.env.AGENTPILOT_BROWSER_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);

async function preview(page: Page, command: string) {
  await page.getByLabel('Command or transcript').fill(command);
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
}

async function confirm(page: Page) {
  await page.getByRole('button', { name: 'Confirm action' }).click();
  await page.getByText('Manager command confirmed.', { exact: true }).waitFor();
}

test('desktop office uses the live demo API, explicit proposals, voice fallback and persisted assignments', { skip: !browserPath && 'Set AGENTPILOT_BROWSER_PATH to a Chromium executable.', timeout: 60_000 }, async t => {
  assert.ok(existsSync('dist/web/index.html'), 'Run npm run build before the browser smoke test.');
  const dataDir = mkdtempSync(join(tmpdir(), 'agentpilot-browser-'));
  // A local stand-in for Ollama. The first task takes two parts, and later requests finish at once.
  let modelCalls = 0;
  const model = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8').on('data', chunk => { body += chunk; }).on('end', () => {
      if (body.includes('Greet the vendor')) {
        const step = body.includes('Answer: Asha') ? { status: 'done', output: 'Hello Asha.', note: 'Used the name.' } : { status: 'blocked', output: '', note: 'What is the vendor called?' };
        return response.end(JSON.stringify({ message: { content: JSON.stringify(step) }, done: true, done_reason: 'stop' }));
      }
      const first = ++modelCalls === 1;
      const step = first ? { status: 'continue', output: '# Vendor note', note: 'Wrote the heading.' } : { status: 'done', output: `Body from call ${modelCalls}.`, note: 'Finished the note.' };
      response.end(JSON.stringify({ message: { content: JSON.stringify(step) } }) + '\n' + JSON.stringify({ done: true, done_reason: 'stop' }) + '\n');
    });
  }).listen(0, '127.0.0.1');
  await once(model, 'listening');
  const modelAddress = model.address();
  assert.ok(modelAddress && typeof modelAddress !== 'string');
  const env = { AGENTPILOT_MODE: 'demo', AGENTPILOT_DATA_DIR: dataDir, AGENTPILOT_OLLAMA_MODEL: 'fixture', AGENTPILOT_OLLAMA_URL: `http://127.0.0.1:${modelAddress.port}` };
  const office = openOffice(configuration(env), env);
  const stop = startWorker(office, env);
  const server = createOfficeServer(office, { env });
  t.after(async () => {
    await stop();
    model.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    office.db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const browser = await chromium.launch({ executablePath: browserPath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(8_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    class MockSpeech {
      static attempt = 0;
      onresult?: (event: { results: { transcript: string }[][] }) => void;
      onerror?: (event: { error: string }) => void;
      onend?: () => void;
      start() { MockSpeech.attempt += 1; }
      stop() {
        if (MockSpeech.attempt === 1) this.onresult?.({ results: [[{ transcript: 'Nandini এর অবস্থা দেখাও' }]] });
        else this.onerror?.({ error: 'not-allowed' });
        this.onend?.();
      }
      abort() { this.onend?.(); }
    }
    Object.assign(globalThis, { SpeechRecognition: MockSpeech });
  });
  await page.goto(`http://127.0.0.1:${address.port}`);
  await page.getByRole('heading', { name: 'Office overview' }).waitFor();
  await page.getByRole('button', { name: 'Voice settings' }).click();
  await page.getByLabel('Allow browser speech recognition').check();
  await page.getByLabel('Speech language').selectOption('bn-IN');
  await page.getByRole('button', { name: 'Hold to talk' }).press('Space');
  assert.equal(await page.getByLabel('Command or transcript').inputValue(), 'Nandini এর অবস্থা দেখাও');
  assert.equal(await page.getByRole('button', { name: 'Confirm action' }).count(), 0);
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await page.getByRole('region', { name: 'Manager response' }).waitFor();
  await page.getByRole('button', { name: 'Hold to talk' }).press('Space');
  await page.getByRole('alert').filter({ hasText: 'Microphone permission was denied' }).waitFor();
  await page.getByRole('button', { name: 'Voice settings' }).click();

  await preview(page, 'create company Browser Smoke Office');
  await page.getByRole('region', { name: 'Proposed action' }).waitFor();
  assert.equal(await page.getByText('Browser Smoke Office', { exact: true }).count() > 0, true);
  await confirm(page);
  await page.getByText('File', { exact: true }).click();
  await page.getByRole('button', { name: 'Open Workspace' }).click();
  const picker = page.getByRole('dialog', { name: 'Open workspace' });
  await picker.getByRole('combobox').selectOption({ label: 'Browser Smoke Office' });
  await picker.getByRole('button', { name: 'Open workspace' }).click();
  await page.getByRole('heading', { name: 'Office overview' }).waitFor();
  await preview(page, 'create department Quality');
  await confirm(page);
  await preview(page, 'create agent Mira in Quality');
  await confirm(page);
  const sidebar = page.getByRole('complementary', { name: 'Agents' });
  await sidebar.getByRole('button', { name: /Mira/ }).waitFor();

  await page.getByText('File', { exact: true }).click();
  await page.getByRole('button', { name: 'Open Workspace' }).click();
  await picker.getByRole('combobox').selectOption({ label: 'AgentPilot Demo Office' });
  await picker.getByRole('button', { name: 'Open workspace' }).click();
  await sidebar.getByRole('button', { name: /Nandini/ }).click();
  await page.getByRole('heading', { name: 'Nandini', exact: true }).waitFor();

  await page.getByLabel('What should Nandini do?').fill('Write a short vendor note');
  await page.getByRole('button', { name: 'Assign task' }).click();
  const card = page.getByRole('article', { name: 'Write a short vendor note' });
  const expand = async () => { if (await card.locator('.task-card-head').getAttribute('aria-expanded') === 'false') await card.locator('.task-card-head').click(); };
  await expand();
  await card.getByText('# Vendor note\n\nBody from call 2.').waitFor();
  await card.getByLabel('Feedback (needed to send it back)').fill('Add the delivery date.');
  await card.getByRole('button', { name: 'Send back and redo' }).click();
  await card.getByText('Body from call 3.').waitFor();
  if (process.env.AGENTPILOT_SMOKE_SCREENSHOT) await page.screenshot({ path: process.env.AGENTPILOT_SMOKE_SCREENSHOT.replace('.png', '-agent.png') });
  await card.getByRole('button', { name: 'Approve result' }).click();
  await page.getByRole('button', { name: 'Done 1' }).click();
  await card.getByText('Approved result').waitFor();
  await page.getByLabel('What should Nandini do?').fill('Greet the vendor');
  await page.getByRole('button', { name: 'Assign task' }).click();
  await page.getByRole('button', { name: /^Open \d/ }).click();
  const greeting = page.getByRole('article', { name: 'Greet the vendor' });
  await greeting.waitFor();
  if (await greeting.locator('.task-card-head').getAttribute('aria-expanded') === 'false') await greeting.locator('.task-card-head').click();
  await greeting.getByText('What is the vendor called?').first().waitFor();
  await greeting.getByLabel('Your answer').fill('Asha');
  await greeting.getByRole('button', { name: 'Answer and continue' }).click();
  await greeting.getByText('Hello Asha.').waitFor();
  await greeting.getByRole('button', { name: 'Approve result' }).click();
  await page.getByRole('button', { name: 'Done 2' }).click();
  const insights = page.getByRole('complementary', { name: 'Metrics' });
  await insights.getByRole('heading', { name: 'Nandini’s metrics' }).waitFor();
  await insights.getByRole('button', { name: 'Hide metrics' }).click();
  await sidebar.getByRole('button', { name: 'Hide agents' }).click();
  if (process.env.AGENTPILOT_SMOKE_SCREENSHOT) await page.screenshot({ path: process.env.AGENTPILOT_SMOKE_SCREENSHOT.replace('.png', '-collapsed.png') });
  await sidebar.getByRole('button', { name: 'Show agents' }).click();
  await insights.getByRole('button', { name: 'Show metrics' }).click();
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByLabel('Task title').fill('Check smoke-test evidence');
  await page.getByLabel('Instructions and prompt').fill('First revision');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const task = page.getByRole('dialog', { name: 'Check smoke-test evidence', exact: true });
  await task.getByText('First revision', { exact: true }).waitFor();
  await task.getByRole('button', { name: 'Edit task' }).click();
  await page.getByLabel('Instructions and prompt').fill('Second revision');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await task.getByText('Second revision', { exact: true }).waitFor();
  await task.getByRole('button', { name: 'History' }).click();
  await task.getByText(/Version 1/).waitFor();
  await task.getByRole('button', { name: 'Close dialog' }).click();
  await page.reload();
  await sidebar.getByRole('button', { name: /Nandini/ }).click();
  const manualCard = page.getByRole('article', { name: 'Check smoke-test evidence' });
  if (await manualCard.locator('.task-card-head').getAttribute('aria-expanded') === 'false') await manualCard.locator('.task-card-head').click();
  await manualCard.getByRole('button', { name: 'Open full view' }).click();
  await task.getByText('Second revision', { exact: true }).waitFor();
  await task.getByRole('button', { name: 'Add manual evidence' }).click();
  const upload = page.getByRole('dialog', { name: 'Submit manual evidence' });
  await upload.locator('input[type=file]').setInputFiles({ name: 'smoke-evidence.txt', mimeType: 'text/plain', buffer: Buffer.from('Browser smoke manual evidence.') });
  await upload.getByRole('button', { name: 'Submit for review' }).click();
  await task.getByRole('button', { name: 'Review evidence', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'Review execution evidence' });
  await review.getByRole('combobox').selectOption('reject');
  await review.getByLabel('Review note').fill('Confirm with the receiving employee.');
  await review.getByRole('button', { name: 'Record decision' }).click();
  await task.getByText('Confirm with the receiving employee.', { exact: true }).waitFor();
  await task.getByRole('button', { name: 'Details', exact: true }).click();
  await task.getByRole('button', { name: 'Handover' }).click();
  const handover = page.getByRole('dialog', { name: 'Reassign with handover' });
  await handover.getByRole('combobox').selectOption({ label: 'Oishi' });
  await handover.getByLabel('Completed work').fill('Checklist submitted.');
  await handover.getByLabel('Remaining steps').fill('Review checklist after confirming sources.');
  await handover.getByLabel('Blockers').fill('Source approval missing.');
  await handover.getByRole('button', { name: 'Reassign task' }).click();
  await task.getByText('Purchase · Oishi', { exact: true }).waitFor();
  await task.getByRole('button', { name: 'Runs and evidence' }).click();
  const download = page.waitForEvent('download');
  await task.getByRole('button', { name: 'smoke-evidence.txt', exact: true }).click();
  assert.equal((await download).suggestedFilename(), 'smoke-evidence.txt');
  await task.getByRole('button', { name: 'Details', exact: true }).click();
  await task.getByRole('button', { name: 'Edit schedule' }).click();
  const schedule = page.getByRole('dialog', { name: 'Edit schedule' });
  await schedule.getByLabel('Schedule mode').selectOption('continuous');
  assert.equal(await schedule.getByLabel('Polling interval (seconds)').getAttribute('min'), '15');
  page.once('dialog', prompt => void prompt.accept());
  await schedule.getByRole('button', { name: 'Cancel', exact: true }).click();
  await task.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: /^Notifications/ }).click();
  await page.getByRole('button', { name: 'Audit log' }).click();
  const reassigned = page.getByRole('dialog', { name: 'Workspace audit log' }).locator('details').filter({ hasText: 'Task.Reassigned' });
  await reassigned.locator('summary').click();
  await reassigned.getByText(/^Before .*"agent_id":"nandini"/).waitFor();
  await reassigned.getByText(/^After .*"agent_id":"oishi"/).waitFor();
  assert.deepEqual(errors, []);
  if (process.env.AGENTPILOT_SMOKE_SCREENSHOT) await page.screenshot({ path: process.env.AGENTPILOT_SMOKE_SCREENSHOT });
});
