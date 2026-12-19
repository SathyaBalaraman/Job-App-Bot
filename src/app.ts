// What the commands and the dashboard have in common.
import { searchBoards } from './boards.js';
import { addToInbox, foundAgain, onlyNew, readInbox, type InboxItem } from './inbox.js';
import { say } from './log.js';
import { precheck, resumeSkills } from './precheck.js';
import { processJob, type ProcessOptions } from './process.js';
import { hasAdzunaKeys, searchAdzuna, withFullDescription, type SearchQuery } from './sources.js';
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

const MAX_NEW = 60;
// Too common to tell one job from another.
const EVERYWHERE = new Set(['git', 'jira', 'html', 'css', 'rest api']);

/**
 * Search company job boards and Adzuna, and put new jobs in the inbox. Uses no AI.
 * Returns the waiting jobs that match this search, not those left from earlier ones.
 */
export async function findJobs(asked: SearchQuery, resume: string, minScore: number): Promise<InboxItem[]> {
  let query = asked;
  const known = [...resumeSkills(resume)].filter((s) => !EVERYWHERE.has(s));
  if (!asked.role && !asked.skills.length && known.length) {
    say('No role or skills given, so looking for developer jobs that name a skill on your resume.');
    query = { ...asked, role: 'developer', skills: known };
  }
  const adzuna = async () => {
    if (!hasAdzunaKeys()) {
      say('Adzuna: not searched, because its keys are not in .env.');
      return [];
    }
    try {
      const jobs = await searchAdzuna(query);
      say(`Adzuna: ${jobs.length} job(s).`);
      return jobs;
    } catch (error) {
      say(`Adzuna: ${(error as Error).message}`);
      return [];
    }
  };
  say('Searching...');
  const [direct, listed] = await Promise.all([searchBoards(query), adzuna()]);
  // Company boards go first, so when a job is on both, the link leads straight to the employer.
  const found = [...direct, ...listed];
  const fresh = await onlyNew(found);
  say(`${fresh.length} new job(s). Reading and ranking them, without AI...`);
  const complete: Job[] = [];
  // A few at a time, to be gentle on the site.
  for (let i = 0; i < fresh.length; i += 5) {
    complete.push(...(await Promise.all(fresh.slice(i, i + 5).map(withFullDescription))));
  }
  const ranked = complete
    .map((job) => ({ job, check: precheck(job, resume, minScore) }))
    .sort((a, b) => Number(Boolean(a.check.problem)) - Number(Boolean(b.check.problem)) || b.check.rank - a.check.rank);
  if (ranked.length > MAX_NEW) say(`Keeping the best ${MAX_NEW}. A more specific role or location finds fewer, better jobs.`);
  await addToInbox(ranked.slice(0, MAX_NEW).map(({ job }) => job));
  return foundAgain(await readInbox(resume, minScore), found);
}
