import fs from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import mammoth from 'mammoth';
import { z } from 'zod';
import { findJobs, label, processItems } from './app.js';
import { companySite, loadCompanies } from './boards.js';
import { DEFAULT_MIN_SCORE, OUTPUT_DIR, UserError } from './config.js';
import { daysBetween, dueFollowUps, followUpMessage, followUpOn } from './followup.js';
import { addToInbox, dismiss, onlyNew, pickItems, readInbox } from './inbox.js';
import { checkModelConfig, currentModel } from './llm.js';
import { say, sendProgressTo } from './log.js';
import { today, yearsHeld } from './precheck.js';
import { loadResume } from './resume.js';
import { hasAdzunaKeys, jobFromText, jobFromUrl } from './sources.js';
import { loadJobs, markFollowedUp, markJob, STATUSES } from './tracker.js';

const WEB_DIR = path.join(import.meta.dirname, '..', 'web');
const PAGES: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'],
};
const DOCUMENTS = ['resume.docx', 'cover-letter.docx', 'cover-letter-improved.docx'];
const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// One task at a time: jobs share the AI model and the saved lists.
const task = { name: '', running: false, failed: false, log: [] as string[] };

function start(name: string, work: () => Promise<unknown>): void {
  if (task.running) throw new HttpError(409, `Please wait: "${task.name}" is still running.`);
  Object.assign(task, { name, running: true, failed: false, log: [] });
  work()
    .then((failures) => {
      task.failed = typeof failures === 'number' && failures > 0;
    })
    .catch((error: Error) => {
      task.failed = true;
      say(error.message);
    })
    .finally(() => {
      task.running = false;
    });
}

/** The last search, so the page can show its results apart from older jobs. */
let latestSearch: { time: number; name: string; ids: number[] } | undefined;

const reasonOrText = (promise: Promise<string>) =>
  promise.then(
    (text) => ({ text, problem: undefined }),
    (error: Error) => ({ text: '', problem: error.message }),
  );

async function state() {
  const resume = await reasonOrText(loadResume());
  const problemWith = (check: () => unknown) => {
    try {
      check();
      return undefined;
    } catch (error) {
      return (error as Error).message;
    }
  };
  const inbox = await readInbox(resume.text, DEFAULT_MIN_SCORE);
  const jobs = await loadJobs();
  const companies = await loadCompanies();
  return {
    problems: {
      resume: resume.problem,
      years:
        resume.text && yearsHeld(resume.text) === undefined
          ? 'Your resume does not state your years of experience, so jobs asking for too many are not hidden. Add YEARS_EXPERIENCE=2 (your number) to .env and restart.'
          : undefined,
      model: problemWith(checkModelConfig),
      search: hasAdzunaKeys()
        ? undefined
        : 'Only company job boards are searched. To find more jobs, add free Adzuna keys to .env (https://developer.adzuna.com) and restart.',
    },
    model: problemWith(checkModelConfig) ? undefined : currentModel(),
    statuses: STATUSES,
    search: latestSearch,
    inbox: inbox.map(({ id, job, check }) => ({
      id,
      title: job.title || 'Untitled job',
      company: job.company,
      location: job.location,
      url: job.url,
      site: companySite(job, companies),
      partial: job.partial,
      direct: /^(greenhouse|lever):/.test(job.key),
      description: job.description,
      check,
    })),
    jobs: jobs.map((tracked) => {
      const { key: _key, folder: _folder, ...job } = tracked;
      return { ...job, site: companySite(tracked, companies), followUpOn: followUpOn(tracked) };
    }),
    followUps: dueFollowUps(jobs, today()).map((job) => ({
      id: job.id,
      days: daysBetween(job.applied!, today()),
      message: followUpMessage(job),
    })),
  };
}

/** The folder of a processed job. Only folders inside the output folder are ever opened. */
async function folderOf(id: string): Promise<string> {
  const job = (await loadJobs()).find((j) => String(j.id) === id);
  const root = path.resolve(OUTPUT_DIR);
  const folder = job && path.resolve(job.folder);
  if (!folder || !folder.startsWith(root + path.sep)) throw new HttpError(404, 'This job has no saved files.');
  return folder;
}

async function details(id: string) {
  const folder = await folderOf(id);
  const read = (file: string) => fs.readFile(path.join(folder, file), 'utf8').catch(() => '');
  const documents = [];
  for (const name of DOCUMENTS) {
    const buffer = await fs.readFile(path.join(folder, name)).catch(() => undefined);
    if (buffer) documents.push({ name, text: (await mammoth.extractRawText({ buffer })).value });
  }
  return { report: await read('report.md'), description: await read('job.txt'), documents };
}

async function body<T extends z.ZodType>(request: IncomingMessage, schema: T): Promise<z.infer<T>> {
  let text = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    text += chunk;
    if (text.length > 500_000) throw new HttpError(413, 'That text is too long.');
  }
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    throw new HttpError(400, 'Some of the information is missing or not valid.');
  }
}

const SearchBody = z.object({ role: z.string().trim(), location: z.string(), skills: z.string() });
const AddBody = z.object({ url: z.string().trim(), text: z.string().trim(), title: z.string().trim(), company: z.string().trim() });
const PickBody = z.object({ ids: z.array(z.number().int()).min(1).max(50), force: z.boolean() });
const MarkBody = z.object({ id: z.number().int(), status: z.string(), date: z.string().optional() });
const IdBody = z.object({ id: z.number().int() });

async function post(route: string, request: IncomingMessage): Promise<unknown> {
  if (route === '/api/search') {
    const { role, location, skills } = await body(request, SearchBody);
    const resume = await loadResume();
    const query = { role, location, skills: skills.split(',').map((s) => s.trim()).filter(Boolean) };
    const name = [role || query.skills.join(', ') || 'jobs that fit your resume', location.trim()].filter(Boolean).join(', ');
    start(`Searching for ${name}`, async () => {
      const items = await findJobs(query, resume, DEFAULT_MIN_SCORE);
      latestSearch = { time: Date.now(), name, ids: items.map((i) => i.id) };
      const suitable = items.filter((i) => !i.check.problem).length;
      say(`Done. ${suitable} suitable job(s) for this search, ${items.length - suitable} unsuitable.`);
    });
    return {};
  }
  if (route === '/api/process') {
    const { ids, force } = await body(request, PickBody);
    checkModelConfig();
    const resume = await loadResume();
    const items = pickItems(await readInbox(resume, DEFAULT_MIN_SCORE), ids.join(' '));
    const name = items.length === 1 ? label(items[0]!.job) : `${items.length} jobs`;
    start(`Writing documents for ${name}`, () => processItems(items, resume, { minScore: DEFAULT_MIN_SCORE, force }));
    return {};
  }
  if (task.running) throw new HttpError(409, `Please wait: "${task.name}" is still running.`);
  if (route === '/api/add') {
    const { url, text, title, company } = await body(request, AddBody);
    if (!url && !text) throw new HttpError(400, 'Paste a link or a job description.');
    const job = text ? jobFromText(text) : await jobFromUrl(url);
    if (text && url && URL.canParse(url)) job.url = url;
    if (title) job.title = title;
    if (company) job.company = company;
    if (!(await onlyNew([job])).length) throw new HttpError(409, 'This job is already in one of your lists.');
    await addToInbox([job]);
    return {};
  }
  if (route === '/api/mark') {
    const { id, status, date } = await body(request, MarkBody);
    await markJob(id, status, date);
    return {};
  }
  if (route === '/api/followed-up') {
    await markFollowedUp((await body(request, IdBody)).id);
    return {};
  }
  if (route === '/api/dismiss') {
    await dismiss((await body(request, IdBody)).id);
    return {};
  }
  throw new HttpError(404, 'Not found');
}

async function handle(request: IncomingMessage, response: ServerResponse, port: number): Promise<void> {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  );
  // Another website could point its own name at this computer; only answer to our own address.
  if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(request.headers.host ?? '')) {
    throw new HttpError(403, 'Open the dashboard at its own address.');
  }
  const route = new URL(request.url ?? '/', 'http://localhost').pathname;
  const json = (value: unknown) => response.setHeader('Content-Type', 'application/json').end(JSON.stringify(value));

  if (request.method === 'POST') {
    // Browsers don't let other websites send this header, so they can't start actions here.
    if (request.headers['x-job-bot'] !== '1') throw new HttpError(403, 'This request did not come from the dashboard.');
    return void json(await post(route, request));
  }
  if (request.method !== 'GET') throw new HttpError(405, 'Not allowed');

  const page = PAGES[route];
  if (page) {
    const content = await fs.readFile(path.join(WEB_DIR, page[0]));
    return void response.setHeader('Content-Type', `${page[1]}; charset=utf-8`).end(content);
  }
  if (route === '/api/state') return void json(await state());
  if (route === '/api/task') return void json(task);
  const [, id, file] = route.match(/^\/api\/jobs\/(\d+)(?:\/([\w.-]+))?$/) ?? [];
  if (id && !file) return void json(await details(id));
  if (id && file && DOCUMENTS.includes(file)) {
    const content = await fs.readFile(path.join(await folderOf(id), file)).catch(() => undefined);
    if (!content) throw new HttpError(404, 'This document was not written.');
    response.setHeader('Content-Disposition', `attachment; filename="${file}"`);
    return void response.setHeader('Content-Type', WORD).end(content);
  }
  throw new HttpError(404, 'Not found');
}

/** Start the dashboard. It only listens on this computer. */
export function startServer(port: number): Promise<http.Server> {
  sendProgressTo((text) => task.log.push(...text.split('\n').filter((l) => l.trim())));
  const server = http.createServer((request, response) => {
    const address = server.address();
    const actualPort = typeof address === 'object' && address ? address.port : port;
    handle(request, response, actualPort).catch((error: Error) => {
      const status = error instanceof HttpError ? error.status : error instanceof UserError ? 400 : 500;
      if (status === 500) console.error(error);
      if (response.headersSent) return void response.end();
      response.statusCode = status;
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ error: status === 500 ? 'Something went wrong. See the terminal.' : error.message }));
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) =>
      reject(error.code === 'EADDRINUSE' ? new UserError(`Port ${port} is in use. Try: web --port ${port + 1}`) : error),
    );
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}
