import fs from 'node:fs/promises';
import path from 'node:path';
import { OUTPUT_DIR, UserError } from './config.js';
import { today } from './precheck.js';

export const STATUSES = ['ready', 'skipped', 'closed', 'applied', 'interview', 'offer', 'rejected'] as const;
export type Status = (typeof STATUSES)[number];

export interface TrackedJob {
  id: number;
  key: string;
  title: string;
  company: string;
  score: number;
  status: Status;
  date: string;
  folder: string;
  closes?: string;
  url?: string;
  /** The day you applied. */
  applied?: string;
  /** The day of your last follow-up message, and how many you have sent. */
  followedUp?: string;
  followUps?: number;
}

const file = path.join(OUTPUT_DIR, 'jobs.json');

export async function loadJobs(): Promise<TrackedJob[]> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  try {
    return JSON.parse(text) as TrackedJob[];
  } catch {
    // Stop here: carrying on would overwrite the user's history.
    throw new UserError(`${file} is damaged. Repair it, or move it away to start a new list.`);
  }
}

async function saveJobs(jobs: TrackedJob[]): Promise<void> {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  await fs.writeFile(`${file}.tmp`, JSON.stringify(jobs, null, 2));
  await fs.rename(`${file}.tmp`, file);
}

/** Add a job, or update the existing entry with the same key. */
export async function trackJob(entry: Omit<TrackedJob, 'id'>): Promise<TrackedJob> {
  const jobs = await loadJobs();
  const index = jobs.findIndex((j) => j.key === entry.key);
  const existing = jobs[index];
  const id = existing?.id ?? Math.max(0, ...jobs.map((j) => j.id)) + 1;
  // Running a job again must not undo progress such as "applied".
  const progressed = existing && !['ready', 'skipped', 'closed'].includes(existing.status);
  const job: TrackedJob = { ...entry, id };
  if (progressed) {
    job.status = existing.status;
    if (existing.applied) job.applied = existing.applied;
    if (existing.followedUp) job.followedUp = existing.followedUp;
    if (existing.followUps) job.followUps = existing.followUps;
  }
  if (existing) jobs[index] = job;
  else jobs.push(job);
  await saveJobs(jobs);
  return job;
}

async function changeJob(id: number, change: (job: TrackedJob) => void): Promise<TrackedJob> {
  const jobs = await loadJobs();
  const job = jobs.find((j) => j.id === id);
  if (!job) throw new UserError(`There is no job number ${id}. Use "list" to see them.`);
  change(job);
  await saveJobs(jobs);
  return job;
}

/** Set a job's status. For "applied", also remember the day, which is today unless you give another one. */
export async function markJob(id: number, status: string, appliedOn?: string): Promise<TrackedJob> {
  if (!STATUSES.includes(status as Status)) throw new UserError(`Status must be one of: ${STATUSES.join(', ')}`);
  if (appliedOn !== undefined) {
    if (status !== 'applied') throw new UserError('A date can only be given with "applied".');
    const time = /^\d{4}-\d{2}-\d{2}$/.test(appliedOn) ? Date.parse(appliedOn) : NaN;
    // "2026-02-30" would otherwise quietly become 2 March.
    if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== appliedOn || appliedOn > today()) {
      throw new UserError('The date must look like 2026-01-31 and not be in the future.');
    }
  }
  return changeJob(id, (job) => {
    job.status = status as Status;
    const notSent = ['ready', 'skipped', 'closed'].includes(status);
    if (notSent || (appliedOn && appliedOn !== job.applied)) {
      delete job.applied;
      delete job.followedUp;
      delete job.followUps;
    }
    if (status === 'applied') job.applied ??= appliedOn ?? today();
  });
}

export const markFollowedUp = (id: number): Promise<TrackedJob> =>
  changeJob(id, (job) => {
    if (job.status !== 'applied') throw new UserError(`Job number ${id} is not waiting for a reply.`);
    job.followedUp = today();
    job.followUps = (job.followUps ?? 0) + 1;
  });
