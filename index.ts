import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { DEFAULT_MIN_SCORE, UserError } from './src/config.js';
import { addToInbox, onlyNew, pickItems, readInbox, type InboxItem } from './src/inbox.js';
import { checkModelConfig } from './src/llm.js';
import { precheck } from './src/precheck.js';
import { processJob, type ProcessOptions } from './src/process.js';
import { loadResume } from './src/resume.js';
import {
  adzunaKeys,
  jobFromFile,
  jobFromUrl,
  listJobFiles,
  searchAdzuna,
  withFullDescription,
  type SearchQuery,
} from './src/sources.js';
import { loadJobs, markJob, STATUSES } from './src/tracker.js';
import type { Job } from './src/types.js';

const HELP = `Job application bot

  npx tsx index.ts files [file...]          Use job.txt and jobs/*.txt, or the files you name
  npx tsx index.ts url <link...>            Read job pages
  npx tsx index.ts search                   Search Adzuna, rank the jobs, and choose which to process
  npx tsx index.ts inbox                    Show found jobs that are still waiting (--all includes hidden ones)
  npx tsx index.ts pick <number...>         Process waiting jobs, for example: pick i3 i5
  npx tsx index.ts list                     Show every job processed so far
  npx tsx index.ts mark <number> <status>   Set status: ${STATUSES.join(', ')}

Options
  --role, --location, --skills  Answer the search questions up front (skills separated by commas)
  --limit <n>                   With search: process the best n jobs without asking
  --min-score <n>               Lowest score that gets documents (default ${DEFAULT_MIN_SCORE})
  --force                       Process finished, closed or low-scoring jobs anyway`;

const label = (job: { title?: string; company?: string }) =>
  `${job.title || 'Untitled job'}${job.company ? ` at ${job.company}` : ''}`;

function wholeNumber(value: string | undefined, fallback: number, name: string, min: number, max: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new UserError(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return n;
}

interface SearchAnswers {
  role?: string | undefined;
  location?: string | undefined;
  skills?: string | undefined;
}

async function askSearch({ role, location, skills }: SearchAnswers): Promise<SearchQuery> {
  if (process.stdin.isTTY && (role === undefined || location === undefined || skills === undefined)) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      while (!role?.trim()) role = await rl.question('Role (for example: flutter developer): ');
      location ??= await rl.question('Location (city, "remote", or Enter for all of India): ');
      skills ??= await rl.question('Skills, separated by commas (Enter for any): ');
    } finally {
      rl.close();
    }
  }
  if (!role?.trim()) throw new UserError('Please give a role, for example: --role "flutter developer"');
  return {
    role: role.trim(),
    location: location ?? '',
    skills: (skills ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  };
}

/** Load and process jobs one by one. One bad job does not stop the rest. */
async function run(sources: { name: string; load: () => Promise<Job> }[], resume: string, options: ProcessOptions) {
  const done = new Map((await loadJobs()).map((j) => [j.key, j]));
  let failures = 0;
  for (const { name, load } of sources) {
    console.log(`\n${name}`);
    try {
      const job = await load();
      const earlier = done.get(job.key);
      if (earlier && !options.force) {
        console.log(`  Already done as number ${earlier.id} (${earlier.score}%). Use --force to redo it.`);
        continue;
      }
      const { problem } = precheck(job, resume, options.minScore);
      if (problem && !options.force) {
        console.log(`  Skipped before using AI: ${problem}. Use --force to process it anyway.`);
        continue;
      }
      const { tracked, warnings, skipped, closed } = await processJob(job, resume, options);
      done.set(tracked.key, tracked);
      console.log(`  ${label(tracked)}: ${tracked.score}% fit`);
      if (tracked.closes) console.log(closed ? `  Closed on ${tracked.closes}.` : `  Apply by ${tracked.closes}.`);
      const reason = closed ? 'The job is closed' : `Below ${options.minScore}%`;
      console.log(skipped ? `  ${reason}, so only the report was saved.` : '  Resume and cover letter written.');
      if (warnings.length) console.log(`  ${warnings.length} thing(s) to check, listed in report.md.`);
      console.log(`  Folder: ${tracked.folder}`);
    } catch (error) {
      failures++;
      console.error(`  Failed: ${(error as Error).message}`);
    }
  }
  if (failures) {
    console.error(`\n${failures} of ${sources.length} job(s) failed.`);
    process.exitCode = 1;
  }
}

/** Read the full descriptions, a few at a time to be gentle on the site. */
async function readDescriptions(jobs: Job[]): Promise<Job[]> {
  const result: Job[] = [];
  for (let i = 0; i < jobs.length; i += 3) {
    result.push(...(await Promise.all(jobs.slice(i, i + 3).map(withFullDescription))));
  }
  return result;
}

function showInbox(items: InboxItem[], all: boolean): void {
  const hidden = items.filter((i) => i.check.problem);
  const shown = all ? items : items.filter((i) => !i.check.problem);
  if (!shown.length) console.log('No suitable jobs are waiting.');
  for (const { id, job, check } of shown) {
    console.log(`${`i${id}`.padStart(4)}  ${label(job)}${job.location ? ` (${job.location})` : ''}`);
    const facts = [
      `${check.has.length} of ${check.has.length + check.lacks.length} skills`,
      check.lacks.length ? `not on your resume: ${check.lacks.slice(0, 5).join(', ')}` : '',
      check.years ? `${check.years}+ years` : '',
      check.closes ? `closes ${check.closes}` : '',
      job.partial ? 'short description only' : '',
      check.problem ? `HIDDEN: ${check.problem}` : '',
    ];
    console.log(`      ${facts.filter(Boolean).join(' | ')}`);
  }
  if (hidden.length && !all) console.log(`\n${hidden.length} unsuitable job(s) hidden. Use "inbox --all" to see why.`);
}

const processItems = (items: InboxItem[], resume: string, options: ProcessOptions) =>
  run(items.map(({ id, job }) => ({ name: `i${id} ${label(job)}`, load: async () => job })), resume, options);

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      role: { type: 'string' },
      location: { type: 'string' },
      skills: { type: 'string' },
      limit: { type: 'string' },
      'min-score': { type: 'string' },
      force: { type: 'boolean', default: false },
      all: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [command, ...args] = positionals;
  if (values.help || !command) return console.log(HELP);

  if (command === 'list') {
    const jobs = await loadJobs();
    if (!jobs.length) return console.log('No jobs yet.');
    for (const j of jobs) {
      const score = `${j.score}%`.padStart(4);
      console.log(`${String(j.id).padStart(3)}  ${j.status.padEnd(9)}  ${score}  ${j.date}  ${label(j)}`);
      console.log(`     ${j.closes ? `Closes ${j.closes}. ` : ''}${j.folder}`);
    }
    return;
  }
  if (command === 'mark') {
    const job = await markJob(Number(args[0]), args[1] ?? '');
    return console.log(`Number ${job.id}, ${job.title}, is now "${job.status}".`);
  }
  if (!['files', 'url', 'search', 'inbox', 'pick'].includes(command)) throw new UserError(`Unknown command "${command}".\n\n${HELP}`);

  const options = {
    minScore: wholeNumber(values['min-score'], DEFAULT_MIN_SCORE, '--min-score', 0, 100),
    force: values.force,
  };
  const limit = wholeNumber(values.limit, 0, '--limit', 1, 50);
  if (command === 'url' && !args.length) throw new UserError('Please give at least one link.');
  if (command === 'pick' && !args.length) throw new UserError('Please give at least one job number, for example: pick i3');
  if (command === 'inbox') return showInbox(await readInbox(await loadResume(), options.minScore), values.all);
  checkModelConfig();
  if (command === 'search') adzunaKeys(); // Fail before asking questions.
  const resume = await loadResume();

  if (command === 'files') {
    const files = await listJobFiles(args);
    return run(files.map((f) => ({ name: f, load: () => jobFromFile(f) })), resume, options);
  }
  if (command === 'url') {
    return run(args.map((u) => ({ name: u, load: () => jobFromUrl(u) })), resume, options);
  }

  if (command === 'pick') {
    return processItems(pickItems(await readInbox(resume, options.minScore), args.join(' ')), resume, options);
  }

  const found = await searchAdzuna(await askSearch(values));
  const fresh = await onlyNew(found);
  console.log(`Found ${found.length} job(s), ${fresh.length} new. Reading and ranking them, without AI...\n`);
  await addToInbox(await readDescriptions(fresh));
  const items = await readInbox(resume, options.minScore);
  showInbox(items, values.all);

  const suitable = items.filter((i) => !i.check.problem);
  if (limit) return processItems(suitable.slice(0, limit), resume, options);
  if (!suitable.length) return;
  if (!process.stdin.isTTY) return console.log('\nTo write documents, run: npx tsx index.ts pick <number...>');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('\nWhich jobs should get documents? (for example: i3 i5, or Enter for none): ');
  rl.close();
  if (answer.trim()) await processItems(pickItems(items, answer), resume, options);
}

main().catch((error: Error & { code?: string }) => {
  const expected = error instanceof UserError || error.code?.startsWith('ERR_PARSE_ARGS');
  console.error(expected ? error.message : error);
  process.exitCode = 1;
});
