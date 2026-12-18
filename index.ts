import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { DEFAULT_LIMIT, DEFAULT_MIN_SCORE, UserError } from './src/config.js';
import { checkGeminiConfig } from './src/gemini.js';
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
  npx tsx index.ts search                   Search Adzuna; asks for role, location and skills
  npx tsx index.ts list                     Show every job processed so far
  npx tsx index.ts mark <number> <status>   Set status: ${STATUSES.join(', ')}

Options
  --role, --location, --skills  Answer the search questions up front (skills separated by commas)
  --limit <n>                   New jobs to process per search (default ${DEFAULT_LIMIT})
  --min-score <n>               Lowest score that gets documents (default ${DEFAULT_MIN_SCORE})
  --force                       Redo finished jobs and write documents whatever the score`;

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
      const { tracked, warnings, skipped } = await processJob(job, resume, options);
      done.set(tracked.key, tracked);
      console.log(`  ${label(tracked)}: ${tracked.score}% fit`);
      console.log(
        skipped ? `  Below ${options.minScore}%, so only the report was saved.` : '  Resume and cover letter written.',
      );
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
      console.log(`     ${j.folder}`);
    }
    return;
  }
  if (command === 'mark') {
    const job = await markJob(Number(args[0]), args[1] ?? '');
    return console.log(`Number ${job.id}, ${job.title}, is now "${job.status}".`);
  }
  if (!['files', 'url', 'search'].includes(command)) throw new UserError(`Unknown command "${command}".\n\n${HELP}`);

  const options = {
    minScore: wholeNumber(values['min-score'], DEFAULT_MIN_SCORE, '--min-score', 0, 100),
    force: values.force,
  };
  const limit = wholeNumber(values.limit, DEFAULT_LIMIT, '--limit', 1, 50);
  if (command === 'url' && !args.length) throw new UserError('Please give at least one link.');
  checkGeminiConfig();
  if (command === 'search') adzunaKeys(); // Fail before asking questions.
  const resume = await loadResume();

  if (command === 'files') {
    const files = await listJobFiles(args);
    return run(files.map((f) => ({ name: f, load: () => jobFromFile(f) })), resume, options);
  }
  if (command === 'url') {
    return run(args.map((u) => ({ name: u, load: () => jobFromUrl(u) })), resume, options);
  }

  const found = await searchAdzuna(await askSearch(values));
  const seen = new Set((await loadJobs()).map((j) => j.key));
  const fresh = options.force ? found : found.filter((j) => !seen.has(j.key));
  console.log(`Found ${found.length} job(s), ${fresh.length} not processed before. Taking up to ${limit}.`);
  await run(
    fresh.slice(0, limit).map((j) => ({ name: label(j), load: () => withFullDescription(j) })),
    resume,
    options,
  );
}

main().catch((error: Error & { code?: string }) => {
  const expected = error instanceof UserError || error.code?.startsWith('ERR_PARSE_ARGS');
  console.error(expected ? error.message : error);
  process.exitCode = 1;
});
