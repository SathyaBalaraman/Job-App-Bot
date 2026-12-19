import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { findJobs, label, processItems, run } from './src/app.js';
import { addCompany, loadCompanies } from './src/boards.js';
import { DEFAULT_MIN_SCORE, UserError } from './src/config.js';
import { daysBetween, dueFollowUps, followUpMessage } from './src/followup.js';
import { pickItems, readInbox, type InboxItem } from './src/inbox.js';
import { checkModelConfig } from './src/llm.js';
import { today } from './src/precheck.js';
import { loadResume } from './src/resume.js';
import {
  jobFromFile,
  jobFromUrl,
  listJobFiles,
  type SearchQuery,
} from './src/sources.js';
import { loadJobs, markFollowedUp, markJob, STATUSES } from './src/tracker.js';
import { startServer } from './src/server.js';

const HELP = `Job application bot

  npx tsx index.ts web                      Open the dashboard in your browser
  npx tsx index.ts files [file...]          Use job.txt and jobs/*.txt, or the files you name
  npx tsx index.ts url <link...>            Read job pages
  npx tsx index.ts search                   Search Adzuna and company job boards, rank the jobs, and choose
  npx tsx index.ts inbox                    Show found jobs that are still waiting (--all includes hidden ones)
  npx tsx index.ts pick <number...>         Process waiting jobs, for example: pick i3 i5
  npx tsx index.ts companies                Show the companies whose job boards are searched
  npx tsx index.ts companies add <link>     Add a company, using its Greenhouse or Lever link
  npx tsx index.ts list                     Show every job processed so far
  npx tsx index.ts mark <number> <status>   Set status: ${STATUSES.join(', ')}
                                            For an earlier day: mark 3 applied 2026-01-31
  npx tsx index.ts followups                Show applications with no reply for 7 days, and a message to send
  npx tsx index.ts followups done <number>  Note that you sent a follow-up

Options
  --role, --location, --skills  Answer the search questions up front (skills separated by commas)
  --limit <n>                   With search: process the best n jobs without asking
  --min-score <n>               Lowest score that gets documents (default ${DEFAULT_MIN_SCORE})
  --port <n>                    Port for the dashboard (default 4321)
  --force                       Process finished, closed or low-scoring jobs anyway`;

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
      role ??= await rl.question('Role, for example flutter developer (Enter for any): ');
      location ??= await rl.question('Location (city, "remote", or Enter for all of India): ');
      skills ??= await rl.question('Skills, separated by commas (Enter for any): ');
    } finally {
      rl.close();
    }
  }
  return {
    role: (role ?? '').trim(),
    location: location ?? '',
    skills: (skills ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  };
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
      /^(greenhouse|lever):/.test(job.key) ? 'direct from the company' : '',
      check.problem ? `HIDDEN: ${check.problem}` : '',
    ];
    console.log(`      ${facts.filter(Boolean).join(' | ')}`);
  }
  if (hidden.length && !all) console.log(`\n${hidden.length} unsuitable job(s) hidden. Use "inbox --all" to see why.`);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      role: { type: 'string' },
      location: { type: 'string' },
      skills: { type: 'string' },
      limit: { type: 'string' },
      port: { type: 'string' },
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
      console.log(`     ${j.applied ? `Applied ${j.applied}. ` : ''}${j.closes ? `Closes ${j.closes}. ` : ''}${j.folder}`);
    }
    const due = dueFollowUps(jobs, today()).length;
    if (due) console.log(`\n${due} application(s) need a follow-up. See: npx tsx index.ts followups`);
    return;
  }
  if (command === 'mark') {
    const job = await markJob(Number(args[0]), args[1] ?? '', args[2]);
    return console.log(`Number ${job.id}, ${job.title}, is now "${job.status}".`);
  }
  if (command === 'followups') {
    if (args[0] === 'done') {
      const job = await markFollowedUp(Number(args[1]));
      return console.log(`Noted: you followed up on number ${job.id}, ${label(job)}.`);
    }
    const due = dueFollowUps(await loadJobs(), today());
    if (!due.length) return console.log('No follow-ups are due.');
    for (const job of due) {
      console.log(`Number ${job.id}: ${label(job)}. Applied ${daysBetween(job.applied!, today())} days ago.\n`);
      console.log(`${followUpMessage(job).replace(/^(?=.)/gm, '    ')}\n`);
    }
    return console.log('After sending one: npx tsx index.ts followups done <number>\nIf they replied, update its status: npx tsx index.ts mark <number> interview');
  }
  if (command === 'companies') {
    if (args[0] === 'add') {
      const { company, jobs } = await addCompany(args[1] ?? '');
      return console.log(`Added ${company.name}, which has ${jobs} open job(s). It is included in every search from now on.`);
    }
    const companies = await loadCompanies();
    return console.log(`${companies.length} companies: ${companies.map((c) => c.name).join(', ')}`);
  }
  if (command === 'web') {
    const port = wholeNumber(values.port, 4321, '--port', 1024, 65535);
    await startServer(port);
    return console.log(`Dashboard: http://127.0.0.1:${port}\nOnly this computer can open it. Press Ctrl+C to stop.`);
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
  const resume = await loadResume();
  const finish = (failures: number) => {
    if (failures) process.exitCode = 1;
  };

  if (command === 'files') {
    const files = await listJobFiles(args);
    return finish(await run(files.map((f) => ({ name: f, load: () => jobFromFile(f) })), resume, options));
  }
  if (command === 'url') {
    return finish(await run(args.map((u) => ({ name: u, load: () => jobFromUrl(u) })), resume, options));
  }

  if (command === 'pick') {
    const chosen = pickItems(await readInbox(resume, options.minScore), args.join(' '));
    return finish(await processItems(chosen, resume, options));
  }

  const items = await findJobs(await askSearch(values), resume, options.minScore);
  console.log();
  showInbox(items, values.all);
  console.log('Jobs from earlier searches: npx tsx index.ts inbox');

  const suitable = items.filter((i) => !i.check.problem);
  if (limit) return finish(await processItems(suitable.slice(0, limit), resume, options));
  if (!suitable.length) return;
  if (!process.stdin.isTTY) return console.log('\nTo write documents, run: npx tsx index.ts pick <number...>');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('\nWhich jobs should get documents? (for example: i3 i5, or Enter for none): ');
  rl.close();
  if (answer.trim()) finish(await processItems(pickItems(items, answer), resume, options));
}

main().catch((error: Error & { code?: string }) => {
  const expected = error instanceof UserError || error.code?.startsWith('ERR_PARSE_ARGS');
  console.error(expected ? error.message : error);
  process.exitCode = 1;
});
