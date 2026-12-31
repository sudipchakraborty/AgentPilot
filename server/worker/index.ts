import type { Db } from '../db.ts';
import { executeClaim } from './execute.ts';
import { claimNextRun, maintainQueue, type WorkerOptions } from './queue.ts';

export { parseScheduleInstant, setSchedule, WorkerValidationError, type Schedule } from './schedule.ts';
export { putSimulatedEmail, type ActionAdapter } from './adapters.ts';
export { cancelTaskRuns, claimNextRun, enqueueManual, maintainQueue, readWorkerHeartbeat,
  type WorkRun, type WorkerOptions, type WorkerTransition } from './queue.ts';
export { executeClaim } from './execute.ts';
export { workNextTask } from './ai.ts';
export { configuredWorkModel, type WorkModel } from './models.ts';

const workPerTick = 8;

/** @brief Perform one bounded polling pass for a separately hosted AgentPilot worker. */
export function tickWorker(db: Db, options: WorkerOptions = {}): number {
  maintainQueue(db, options);
  let processed = 0;
  for (let slot = 0; slot < workPerTick; slot++) {
    const claim = claimNextRun(db, options);
    if (!claim) break;
    if (executeClaim(db, claim, options)) processed++;
  }
  return processed;
}
