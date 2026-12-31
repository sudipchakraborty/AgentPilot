import nodemailer from 'nodemailer';
import { id } from './db.ts';
import { deliverOne } from './notifications.ts';
import type { Office } from './office.ts';
import { workerOptions } from './work-control.ts';
import { configuredWorkModel, tickWorker, workNextTask } from './worker/index.ts';

function smtpTransport(office: Office, env: NodeJS.ProcessEnv) {
  if (office.demo || env.AGENTPILOT_SMTP_ENABLED !== '1') return;
  const { AGENTPILOT_SMTP_HOST: host, AGENTPILOT_SMTP_FROM: from } = env;
  if (!host || !from) throw new Error('SMTP requires AGENTPILOT_SMTP_HOST and AGENTPILOT_SMTP_FROM.');
  const secure = env.AGENTPILOT_SMTP_SECURE !== '0';
  const port = Number(env.AGENTPILOT_SMTP_PORT ?? (secure ? 465 : 587));
  const auth = env.AGENTPILOT_SMTP_USER ? { user: env.AGENTPILOT_SMTP_USER, pass: env.AGENTPILOT_SMTP_PASSWORD ?? '' } : undefined;
  const transport = nodemailer.createTransport({ host, port, secure, requireTLS: !secure, auth, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 25_000,
    disableFileAccess: true, disableUrlAccess: true });
  return {
    close: () => transport.close(),
    send: (message: Parameters<Parameters<typeof deliverOne>[1]>[0]) => transport.sendMail({ from, ...message }).then(() => undefined),
  };
}

/** Start one bounded worker and outbox polling loop using the caller's office. */
export function startWorker(office: Office, env = process.env) {
  const smtp = smtpTransport(office, env);
  const options = workerOptions(office, 'worker-' + id(), configuredWorkModel(env));
  const stopping = new AbortController();
  let working: Promise<unknown> | undefined;
  let delivery: Promise<unknown> | undefined;
  const tick = () => {
    try {
      tickWorker(office.db, options);
      // One AI task at a time per worker. Others wait in the queue in order.
      if (!working && !stopping.signal.aborted) {
        working = workNextTask(office.db, options, stopping.signal)
          .catch(() => console.error('AI worker tick failed. Check the database and provider configuration.'))
          .finally(() => { working = undefined; });
      }
      if (smtp && !delivery) {
        delivery = deliverOne(office.db, smtp.send, office.clock)
          .catch(() => console.error('Outbox worker tick failed. Check database and configuration.'))
          .finally(() => { delivery = undefined; });
      }
    } catch (error) {
      console.error('Execution worker tick failed.', error instanceof Error ? error.message : 'Unknown error.');
    }
  };
  tick();
  const interval = setInterval(tick, 1000);
  return async () => {
    clearInterval(interval);
    stopping.abort();
    await working;
    await delivery;
    smtp?.close();
  };
}
