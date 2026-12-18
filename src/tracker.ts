import fs from 'node:fs/promises';
import path from 'node:path';
import { OUTPUT_DIR, UserError } from './config.js';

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
  const job: TrackedJob = { ...entry, id, status: progressed ? existing.status : entry.status };
  if (existing) jobs[index] = job;
  else jobs.push(job);
  await saveJobs(jobs);
  return job;
}

export async function markJob(id: number, status: string): Promise<TrackedJob> {
  if (!STATUSES.includes(status as Status)) throw new UserError(`Status must be one of: ${STATUSES.join(', ')}`);
  const jobs = await loadJobs();
  const job = jobs.find((j) => j.id === id);
  if (!job) throw new UserError(`There is no job number ${id}. Use "list" to see them.`);
  job.status = status as Status;
  await saveJobs(jobs);
  return job;
}
