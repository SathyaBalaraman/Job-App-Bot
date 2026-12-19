import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { requireEnv, UserError } from './config.js';
import { extractJobPosting, htmlToText, type Posting } from './html.js';
import type { Job } from './types.js';

const MIN_DESCRIPTION = 200;
const MAX_DESCRIPTION = 30_000;

export const shortHash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12);
const squash = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// ---------- Pasted text files ----------

/** With no paths, use job.txt and every .txt file in jobs/. */
export async function listJobFiles(paths: string[]): Promise<string[]> {
  if (paths.length) return paths;
  const inFolder = await fs.readdir('jobs').catch(() => [] as string[]);
  const found = inFolder.filter((f) => f.toLowerCase().endsWith('.txt')).map((f) => path.join('jobs', f));
  const single = await fs.access('job.txt').then(() => ['job.txt'], () => []);
  if (!found.length && !single.length) {
    throw new UserError('No job descriptions found. Save each one as a .txt file in the jobs folder.');
  }
  return [...single, ...found.sort()];
}

export function jobFromText(text: string): Job {
  const description = text.replace(/^\uFEFF/, '').trim();
  return { key: `text:${shortHash(description)}`, description: description.slice(0, MAX_DESCRIPTION) };
}

export async function jobFromFile(file: string): Promise<Job> {
  const job = jobFromText(await fs.readFile(file, 'utf8'));
  if (!job.description) throw new UserError(`${file} is empty.`);
  return job;
}

// ---------- Job page URL ----------

async function fetchPage(url: string): Promise<{ html: string; finalUrl: string }> {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; JobAppBot/1.0)', Accept: 'text/html' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`the site answered with status ${response.status}`);
  if (!response.headers.get('content-type')?.includes('html')) throw new Error('the link is not a web page');
  return { html: await response.text(), finalUrl: response.url };
}

/** Job data from a page. Adzuna's own pages carry the listing's expiry date, which is not the employer's deadline. */
export function readPosting(html: string, pageUrl: string): Posting | undefined {
  const posting = extractJobPosting(html);
  if (posting && /(^|\.)adzuna\./.test(new URL(pageUrl).hostname)) delete posting.closes;
  return posting;
}

export async function jobFromUrl(url: string): Promise<Job> {
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) {
    throw new UserError(`"${url}" is not a web address. It should start with https://`);
  }
  const advice = 'Copy the description into a .txt file in the jobs folder instead.';
  let page: { html: string; finalUrl: string };
  try {
    page = await fetchPage(url);
  } catch (error) {
    throw new UserError(`Could not read the page: ${(error as Error).message}. ${advice}`);
  }
  const posting: Posting = readPosting(page.html, page.finalUrl) ?? { description: htmlToText(page.html) };
  if (posting.description.length < MIN_DESCRIPTION) {
    throw new UserError(`The page shows almost no text without a login or a browser. ${advice}`);
  }
  return { ...posting, description: posting.description.slice(0, MAX_DESCRIPTION), key: `url:${url}`, url };
}

// ---------- Adzuna search ----------

/** Every part is optional: an empty one means "any". */
export interface SearchQuery {
  role: string;
  location: string;
  skills: string[];
}

interface AdzunaResult {
  id: string;
  title: string;
  description: string;
  redirect_url: string;
  company?: { display_name?: string };
  location?: { display_name?: string };
}

export function adzunaParams(query: SearchQuery): URLSearchParams {
  const params = new URLSearchParams({ results_per_page: '50', sort_by: 'relevance', max_days_old: '30' });
  // Adzuna has no remote filter, so "remote" is searched as a keyword.
  const remote = /\bremote\b/i.test(query.location);
  const place = query.location.replace(/\b(remote|india)\b/gi, '').replace(/^[\s,]+|[\s,]+$/g, '');
  // "what_or" matches any single word, so one skill such as "react native" is better searched as a whole.
  const oneSkill = !query.role && query.skills.length === 1;
  const what = [query.role, oneSkill ? query.skills[0] : '', remote ? 'remote' : ''].filter(Boolean).join(' ');
  if (what) params.set('what', what);
  if (query.skills.length && !oneSkill) params.set('what_or', query.skills.join(' '));
  if (place) params.set('where', place);
  return params;
}

export const hasAdzunaKeys = () => Boolean(process.env.ADZUNA_APP_ID?.trim() && process.env.ADZUNA_APP_KEY?.trim());

function adzunaKeys(): { app_id: string; app_key: string } {
  const hint = 'Register at https://developer.adzuna.com to get a free app id and key.';
  return { app_id: requireEnv('ADZUNA_APP_ID', hint), app_key: requireEnv('ADZUNA_APP_KEY', hint) };
}

export async function searchAdzuna(query: SearchQuery): Promise<Job[]> {
  const params = adzunaParams(query);
  for (const [name, value] of Object.entries(adzunaKeys())) params.set(name, value);

  const response = await fetch(`https://api.adzuna.com/v1/api/jobs/in/search/1?${params}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 401 || response.status === 403) {
    throw new UserError('Adzuna rejected the keys. Check ADZUNA_APP_ID and ADZUNA_APP_KEY in .env.');
  }
  if (response.status === 429) throw new UserError('Adzuna rate limit reached. Try again later.');
  if (!response.ok) throw new Error(`Adzuna answered with status ${response.status}`);

  const { results } = (await response.json()) as { results: AdzunaResult[] };
  return results.map((r) => {
    const job: Job = {
      key: `adzuna:${r.id}`,
      title: htmlToText(r.title),
      description: htmlToText(r.description),
      url: r.redirect_url,
      partial: true,
    };
    if (r.company?.display_name) job.company = r.company.display_name;
    if (r.location?.display_name) job.location = r.location.display_name;
    return job;
  });
}

/** Is this page text really the same job as the shortened description? */
export function matchesSnippet(pageText: string, snippet: string): boolean {
  const start = squash(snippet).slice(10, 70);
  return start.length >= 40 && squash(pageText).includes(start);
}

/** Try to replace Adzuna's shortened description with the full one; keep the short one if that fails. */
export async function withFullDescription(job: Job): Promise<Job> {
  if (!job.partial || !job.url) return job;
  try {
    const { html, finalUrl } = await fetchPage(job.url);
    const posting = readPosting(html, finalUrl);
    const text = [posting?.description, htmlToText(html)].find(
      (t) => t && t.length > job.description.length && matchesSnippet(t, job.description),
    );
    if (text) {
      const closes = text === posting?.description && posting.closes ? { closes: posting.closes } : {};
      return { ...job, ...closes, description: text.slice(0, MAX_DESCRIPTION), partial: false };
    }
  } catch {
    // Expected on sites that block automated reads.
  }
  return job;
}
