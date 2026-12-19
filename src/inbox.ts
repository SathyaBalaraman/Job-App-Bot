import fs from 'node:fs/promises';
import path from 'node:path';
import { OUTPUT_DIR, UserError } from './config.js';
import { precheck, sameJobKey, type Precheck } from './precheck.js';
import { loadJobs } from './tracker.js';
import type { Job } from './types.js';

interface Saved {
  id: number;
  job: Job;
  /** The user is not interested. Kept so a later search doesn't bring the job back. */
  dismissed?: boolean;
}
export type InboxItem = Saved & { check: Precheck };

const file = path.join(OUTPUT_DIR, 'inbox.json');

async function load(): Promise<Saved[]> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  try {
    return JSON.parse(text) as Saved[];
  } catch {
    throw new UserError(`${file} is damaged. Delete it and search again.`);
  }
}

/** Jobs that are in neither the inbox nor the list of processed jobs, without repeats. */
export async function onlyNew(jobs: Job[]): Promise<Job[]> {
  const known = [...(await loadJobs()), ...(await load()).map((s) => ({ ...s.job }))];
  const seen = new Set(known.flatMap((j) => [j.key, sameJobKey(j)]));
  return jobs.filter((job) => {
    const same = sameJobKey(job);
    if (seen.has(job.key) || (same && seen.has(same))) return false;
    seen.add(job.key);
    if (same) seen.add(same);
    return true;
  });
}

async function save(saved: Saved[]): Promise<void> {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  await fs.writeFile(`${file}.tmp`, JSON.stringify(saved, null, 2));
  await fs.rename(`${file}.tmp`, file);
}

export async function addToInbox(jobs: Job[]): Promise<void> {
  const saved = await load();
  let id = Math.max(0, ...saved.map((s) => s.id));
  await save([...saved, ...jobs.map((job) => ({ id: ++id, job }))]);
}

export async function dismiss(id: number): Promise<void> {
  const saved = await load();
  const item = saved.find((s) => s.id === id);
  if (!item) throw new UserError(`There is no waiting job ${id}.`);
  item.dismissed = true;
  await save(saved);
}

/** Waiting jobs, best match first. Checks run again each time, so jobs that have closed since are noticed. */
export async function readInbox(resume: string, minScore: number): Promise<InboxItem[]> {
  const done = new Set((await loadJobs()).map((j) => j.key));
  return (await load())
    .filter((s) => !s.dismissed && !done.has(s.job.key))
    .map((s) => ({ ...s, check: precheck(s.job, resume, minScore) }))
    .sort((a, b) => b.check.rank - a.check.rank || a.id - b.id);
}

/** The waiting jobs that a search found, including ones that were already in the list. */
export function foundAgain(items: InboxItem[], found: Job[]): InboxItem[] {
  const keys = new Set(found.flatMap((job) => [job.key, sameJobKey(job)]));
  keys.delete(undefined);
  return items.filter(({ job }) => keys.has(job.key) || keys.has(sameJobKey(job)));
}

/** Turn "3 5" or "i3, i5" into inbox items. */
export function pickItems(items: InboxItem[], text: string): InboxItem[] {
  const ids = text.split(/[\s,]+/).filter(Boolean);
  return [...new Set(ids)].map((id) => {
    const item = items.find((i) => `${i.id}` === id.replace(/^i/i, ''));
    if (!item) throw new UserError(`There is no waiting job "${id}". Use "inbox" to see them.`);
    return item;
  });
}
