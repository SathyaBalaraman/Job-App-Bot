// What the commands and the dashboard have in common.
import { addToInbox, onlyNew, readInbox, type InboxItem } from './inbox.js';
import { say } from './log.js';
import { precheck } from './precheck.js';
import { processJob, type ProcessOptions } from './process.js';
import { searchAdzuna, withFullDescription, type SearchQuery } from './sources.js';
import { loadJobs } from './tracker.js';
import type { Job } from './types.js';

export const label = (job: { title?: string; company?: string }) =>
  `${job.title || 'Untitled job'}${job.company ? ` at ${job.company}` : ''}`;

export interface Source {
  name: string;
  load: () => Promise<Job>;
}

/** Load and process jobs one by one. One bad job does not stop the rest. Returns the number of failures. */
export async function run(sources: Source[], resume: string, options: ProcessOptions): Promise<number> {
  const done = new Map((await loadJobs()).map((j) => [j.key, j]));
  let failures = 0;
  for (const { name, load } of sources) {
    say(`\n${name}`);
    try {
      const job = await load();
      const earlier = done.get(job.key);
      if (earlier && !options.force) {
        say(`  Already done as number ${earlier.id} (${earlier.score}%). Use --force to redo it.`);
        continue;
      }
      const { problem } = precheck(job, resume, options.minScore);
      if (problem && !options.force) {
        say(`  Skipped before using AI: ${problem}. Use --force to process it anyway.`);
        continue;
      }
      const { tracked, warnings, skipped, closed } = await processJob(job, resume, options);
      done.set(tracked.key, tracked);
      say(`  ${label(tracked)}: ${tracked.score}% fit`);
      if (tracked.closes) say(closed ? `  Closed on ${tracked.closes}.` : `  Apply by ${tracked.closes}.`);
      const reason = closed ? 'The job is closed' : `Below ${options.minScore}%`;
      say(skipped ? `  ${reason}, so only the report was saved.` : '  Resume and cover letter written.');
      if (warnings.length) say(`  ${warnings.length} thing(s) to check, listed in report.md.`);
      say(`  Folder: ${tracked.folder}`);
    } catch (error) {
      failures++;
      say(`  Failed: ${(error as Error).message}`);
    }
  }
  if (failures) say(`\n${failures} of ${sources.length} job(s) failed.`);
  return failures;
}

export const processItems = (items: InboxItem[], resume: string, options: ProcessOptions) =>
  run(
    items.map(({ id, job }) => ({ name: `i${id} ${label(job)}`, load: async () => job })),
    resume,
    options,
  );

/** Search, read the full descriptions and put new jobs in the inbox. Uses no AI. */
export async function findJobs(query: SearchQuery, resume: string, minScore: number): Promise<InboxItem[]> {
  const found = await searchAdzuna(query);
  const fresh = await onlyNew(found);
  say(`Found ${found.length} job(s), ${fresh.length} new. Reading and ranking them, without AI...`);
  const complete: Job[] = [];
  // A few at a time, to be gentle on the site.
  for (let i = 0; i < fresh.length; i += 3) {
    complete.push(...(await Promise.all(fresh.slice(i, i + 3).map(withFullDescription))));
  }
  await addToInbox(complete);
  return readInbox(resume, minScore);
}
