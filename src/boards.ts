import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { OUTPUT_DIR, UserError } from './config.js';
import { htmlToText } from './html.js';
import { say } from './log.js';
import { isSkill, plain } from './precheck.js';
import type { SearchQuery } from './sources.js';
import type { Job } from './types.js';

// Greenhouse and Lever publish the open jobs of each company that uses them. No key is needed.

const CompanySchema = z.object({
  name: z.string(),
  board: z.enum(['greenhouse', 'lever']),
  id: z.string().regex(/^[\w-]+$/),
  /** The careers page, when the board has no public list of its own. */
  careers: z.url({ protocol: /^https$/ }).optional(),
  /** False when the board's pages for single jobs don't open either. */
  jobPages: z.boolean().optional(),
});
export type Company = z.infer<typeof CompanySchema>;

const STARTER_FILE = path.join(import.meta.dirname, '..', 'companies.json');
// Companies you add stay out of git, because they show where you want to work.
const OWN_FILE = path.join(OUTPUT_DIR, 'companies.json');
const MAX_DESCRIPTION = 30_000;

async function readCompanies(file: string): Promise<Company[]> {
  const text = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '[]';
    throw error;
  });
  try {
    return z.array(CompanySchema).parse(JSON.parse(text));
  } catch {
    throw new UserError(`${file} has a mistake in it. Each company needs a name, a board (greenhouse or lever) and an id.`);
  }
}

export async function loadCompanies(): Promise<Company[]> {
  const all = [...(await readCompanies(OWN_FILE)), ...(await readCompanies(STARTER_FILE))];
  return [...new Map(all.map((c) => [`${c.board}:${c.id}`, c])).values()];
}

/** Read the company from a careers link such as https://jobs.lever.co/acme/... */
export function companyFromLink(link: string): Omit<Company, 'name'> | undefined {
  if (!URL.canParse(link)) return undefined;
  const url = new URL(link);
  const [first] = url.pathname.split('/').filter(Boolean);
  const id = url.searchParams.get('for') ?? first;
  if (!id || !/^[\w-]+$/.test(id)) return undefined;
  if (/^(job-)?boards(\.eu)?\.greenhouse\.io$/.test(url.hostname)) return { board: 'greenhouse', id };
  if (url.hostname === 'jobs.lever.co') return { board: 'lever', id };
  return undefined;
}

export async function addCompany(link: string): Promise<{ company: Company; jobs: number }> {
  const found = companyFromLink(link);
  if (!found) {
    throw new UserError(
      'That is not a Greenhouse or Lever link. Open a job on the company careers page and copy an address that starts with https://boards.greenhouse.io/, https://job-boards.greenhouse.io/ or https://jobs.lever.co/',
    );
  }
  if ((await loadCompanies()).some((c) => c.board === found.board && c.id === found.id)) {
    throw new UserError(`"${found.id}" is already in your list.`);
  }
  const jobs = await fetchBoard({ ...found, name: found.id });
  const company: Company = { ...found, name: jobs[0]?.company ?? found.id };
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  await fs.writeFile(OWN_FILE, JSON.stringify([...(await readCompanies(OWN_FILE)), company], null, 2));
  return { company, jobs: jobs.length };
}

/**
 * Where to apply with the employer itself.
 * direct: the job's own page. careers: the company's job list. search: a web search, because the site isn't known.
 */
export interface CompanySite {
  kind: 'direct' | 'careers' | 'search';
  url: string;
}

export function companySite(
  job: { key: string; title?: string; company?: string; url?: string },
  companies: Company[],
): CompanySite | undefined {
  if (/^(greenhouse|lever):/.test(job.key) && job.url) return { kind: 'direct', url: job.url };
  const name = plain(job.company);
  if (!name) return undefined;
  const known = companies.find((c) => plain(c.name) === name);
  if (known) {
    const host = known.board === 'greenhouse' ? 'boards.greenhouse.io' : 'jobs.lever.co';
    return { kind: 'careers', url: known.careers ?? `https://${host}/${known.id}` };
  }
  const words = [job.company, job.title, 'careers'].filter(Boolean).join(' ');
  return { kind: 'search', url: `https://www.google.com/search?${new URLSearchParams({ q: words })}` };
}

// ---------- Reading the boards ----------

interface GreenhouseJob {
  id: number;
  title: string;
  absolute_url: string;
  content?: string;
  company_name?: string;
  application_deadline?: string | null;
  location?: { name?: string };
}

interface LeverJob {
  id: string;
  text: string;
  hostedUrl: string;
  country?: string | null;
  workplaceType?: string;
  descriptionPlain?: string;
  additionalPlain?: string;
  lists?: { text: string; content: string }[];
  categories?: { location?: string; allLocations?: string[] };
}

/** A posting whose description is only prepared when the job turns out to be relevant. */
type Listed = Omit<Job, 'description'> & { title: string; company: string; location: string; describe: () => string };

export const fromGreenhouse = (data: { jobs: GreenhouseJob[] }, company: Company): Listed[] =>
  data.jobs.map((job) => {
    const closes = job.application_deadline?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    return {
      key: `greenhouse:${company.id}:${job.id}`,
      title: job.title.trim(),
      company: company.name === company.id ? (job.company_name?.trim() ?? company.name) : company.name,
      location: job.location?.name ?? '',
      url: job.absolute_url,
      ...(closes ? { closes } : {}),
      // The HTML arrives escaped, so it has to be decoded before its tags can be read.
      describe: () => htmlToText(htmlToText(job.content ?? '')),
    };
  });

export const fromLever = (data: LeverJob[], company: Company): Listed[] =>
  data.map((job) => {
    const places = job.categories?.allLocations ?? [job.categories?.location ?? ''];
    const extra = [job.country === 'IN' ? 'India' : '', job.workplaceType === 'remote' ? 'Remote' : ''];
    const location = places.join('; ');
    return {
      key: `lever:${company.id}:${job.id}`,
      title: job.text.trim(),
      company: company.name,
      location: [location, ...extra.filter((e) => e && !location.includes(e))].filter(Boolean).join(', '),
      url: company.jobPages === false && company.careers ? company.careers : job.hostedUrl,
      describe: () =>
        [
          job.descriptionPlain,
          ...(job.lists ?? []).map((l) => `${l.text}\n${htmlToText(l.content)}`),
          job.additionalPlain,
        ]
          .filter(Boolean)
          .join('\n\n'),
    };
  });

async function fetchBoard(company: Company): Promise<Listed[]> {
  const url =
    company.board === 'greenhouse'
      ? `https://boards-api.greenhouse.io/v1/boards/${company.id}/jobs?content=true`
      : `https://api.lever.co/v0/postings/${company.id}?mode=json`;
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (response.status === 404) throw new UserError(`${company.name} has no public ${company.board} job board`);
  if (!response.ok) throw new Error(`${company.name} answered with status ${response.status}`);
  const data = (await response.json()) as never;
  return company.board === 'greenhouse' ? fromGreenhouse(data, company) : fromLever(data, company);
}

// ---------- Choosing relevant jobs ----------

const INDIA =
  /\b(india|bengaluru|bangalore|mumbai|pune|hyderabad|chennai|new delhi|delhi|gurgaon|gurugram|noida|kolkata|ahmedabad|kochi|coimbatore|jaipur|indore|trivandrum|thiruvananthapuram|karnataka|maharashtra|telangana|tamil nadu)\b/i;
const SAME_PLACE = [
  ['bengaluru', 'bangalore'],
  ['gurgaon', 'gurugram'],
  ['mumbai', 'bombay'],
  ['chennai', 'madras'],
  ['thiruvananthapuram', 'trivandrum'],
];

export function matchesLocation(location: string, wanted: string): boolean {
  if (!INDIA.test(location)) return false;
  const text = location.toLowerCase();
  if (/\bremote\b/i.test(wanted) && !text.includes('remote')) return false;
  const place = wanted.toLowerCase().replace(/\b(remote|india)\b/g, '').replace(/[\s,]+/g, ' ').trim();
  if (!place) return true;
  const names = SAME_PLACE.find((group) => group.includes(place)) ?? [place];
  return names.some((name) => text.includes(name));
}

const JOB_NOUN = /\b(developer|engineer|programmer|sde|swe|architect|development)s?\b/i;
const NOT_DISTINCT = /^(developer|engineer|programmer|sde|swe|senior|junior|sr|jr|lead|fresher|intern)s?$/i;

/** Finds whole words only, so "git" is not found in "digital". */
function phrase(words: string[]): RegExp {
  const spelled = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s-]*');
  return new RegExp(`(?<![\\p{L}\\p{N}])${spelled}(?![\\p{L}\\p{N}])`, 'iu');
}

export const namesSkill = (text: string, skills: string[]) =>
  !skills.length || skills.some((skill) => phrase(skill.split(/\s+/)).test(text));

/** "react native developer" needs an engineering title, with React Native in the title or the description. */
export function matchesRole(role: string, title: string, describe: () => string): boolean {
  if (JOB_NOUN.test(role) && !JOB_NOUN.test(title)) return false;
  const distinct = role.split(/[\s,/]+/).filter((w) => w && !NOT_DISTINCT.test(w));
  if (!distinct.length) return true;
  const wanted = phrase(distinct);
  // Words like "mobile" are in too many descriptions to mean anything there; technologies are not.
  return wanted.test(title) || (isSkill(distinct.join(' ')) && wanted.test(describe()));
}

export async function searchBoards(query: SearchQuery): Promise<Job[]> {
  const waiting = await loadCompanies();
  const total = waiting.length;
  const jobs: Job[] = [];
  const problems: string[] = [];
  const worker = async () => {
    for (let company = waiting.shift(); company; company = waiting.shift()) {
      try {
        for (const { describe, ...job } of await fetchBoard(company)) {
          if (!matchesLocation(job.location, query.location) || !matchesRole(query.role, job.title, describe)) continue;
          const description = describe().slice(0, MAX_DESCRIPTION);
          if (!namesSkill(`${job.title}\n${description}`, query.skills)) continue;
          jobs.push({ ...job, description });
        }
      } catch (error) {
        problems.push(error instanceof UserError ? error.message : `${company.name} could not be read`);
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  say(`Company job boards: ${jobs.length} matching job(s) at ${total - problems.length} companies.`);
  if (problems.length) say(`  Skipped: ${problems.join('; ')}.`);
  return jobs;
}
