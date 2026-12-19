import fs from 'node:fs/promises';
import path from 'node:path';
import { analyzeJob, fitScore, type Analysis } from './analyze.js';
import { companySite, loadCompanies, type CompanySite } from './boards.js';
import { OUTPUT_DIR, UserError } from './config.js';
import { currentModel } from './llm.js';
import { closingDate, today } from './precheck.js';
import { shortHash } from './sources.js';
import { checkAgainstResume, writeDocuments } from './tailor.js';
import { trackJob, type TrackedJob } from './tracker.js';
import type { Job } from './types.js';
import { coverLetterDocx, resumeDocx } from './word.js';

export interface ProcessOptions {
  minScore: number;
  /** Redo finished jobs, and write documents even when the score is too low. */
  force: boolean;
}

const slug = (text: string) =>
  text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 50).replace(/^-+|-+$/g, '');

function report(
  job: Job,
  analysis: Analysis,
  score: number,
  warnings: string[],
  skipped: boolean,
  closed: boolean,
  site: CompanySite | undefined,
): string {
  const section = (title: string, status: string) => {
    const items = analysis.requirements.filter((r) => r.status === status);
    if (!items.length) return [];
    const lines = items.map((r) => `- **${r.requirement}**${r.mandatory ? ' (mandatory)' : ''}: ${r.evidence}`);
    return [`## ${title}`, '', ...lines, ''];
  };
  return [
    `# ${analysis.title || 'Untitled job'}${analysis.company ? ` at ${analysis.company}` : ''}`,
    '',
    `**Fit score: ${score}%**`,
    '',
    ...(job.closes ? [closed ? `**Closed on ${job.closes}.**` : `**Apply by ${job.closes}.**`, ''] : []),
    ...(job.location ? [`Location: ${job.location}`, ''] : []),
    ...(job.url ? [`Link: ${job.url}`, ''] : []),
    ...(site && site.kind !== 'direct' ? [`Company site: ${site.url}`, ''] : []),
    ...(job.partial
      ? ['Only a shortened description was available, so the score is rough. Read the full one at the link before applying.', '']
      : []),
    ...(skipped ? ['No resume or cover letter was written because ' + (closed ? 'the job is closed.' : 'the score is below your minimum.'), ''] : []),
    analysis.advice,
    '',
    `Written with ${currentModel()}.`,
    '',
    ...(warnings.length ? ['## Check before sending', '', ...warnings.map((w) => `- ${w}`), ''] : []),
    ...section('Missing', 'missing'),
    ...section('Partly covered', 'partial'),
    ...section('Confirm yourself', 'unknown'),
    ...section('Covered', 'met'),
  ].join('\n');
}

export async function processJob(
  source: Job,
  resume: string,
  options: ProcessOptions,
): Promise<{ tracked: TrackedJob; warnings: string[]; skipped: boolean; closed: boolean }> {
  const found = await analyzeJob(source, resume);
  const closes = closingDate(source.description) ?? source.closes ?? found.closingDate.match(/^\d{4}-\d{2}-\d{2}$/)?.[0];
  const job: Job = closes ? { ...source, closes } : source;
  if (!found.isJobPosting) {
    throw new UserError(
      'This text is not a job description. If it came from a link, the site may need a login; paste the text into a file instead.',
    );
  }
  const analysis = { ...found, title: job.title || found.title, company: job.company || found.company };
  const score = fitScore(analysis.requirements);
  if (score === undefined) {
    throw new UserError('The description names no skills or requirements to compare with your resume.');
  }

  const closed = closes !== undefined && closes < today();
  const skipped = (closed || score < options.minScore) && !options.force;
  const files: Record<string, string | Buffer> = { 'job.txt': job.description };
  let warnings: string[] = [];
  if (!skipped) {
    const checked = checkAgainstResume(await writeDocuments(job, analysis, resume), resume, analysis.title);
    warnings = checked.warnings;
    files['resume.docx'] = await resumeDocx(checked.docs);
    files['cover-letter.docx'] = await coverLetterDocx(checked.docs, analysis.title, analysis.company, new Date());
  }
  const site = companySite({ ...job, title: analysis.title, company: analysis.company }, await loadCompanies());
  files['report.md'] = report(job, analysis, score, warnings, skipped, closed, site);

  // The hash keeps two jobs with the same title and company apart.
  const name = slug(`${analysis.company} ${analysis.title}`) || 'job';
  const folder = path.join(OUTPUT_DIR, `${name}-${shortHash(job.key).slice(0, 6)}`);
  await fs.mkdir(folder, { recursive: true });
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(folder, file);
    try {
      await fs.writeFile(target, content);
    } catch (error) {
      if (['EBUSY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) {
        throw new UserError(`${target} is open in another program. Close it and run again.`);
      }
      throw error;
    }
  }

  const tracked = await trackJob({
    key: job.key,
    title: analysis.title || 'Untitled job',
    company: analysis.company,
    score,
    status: closed ? 'closed' : skipped ? 'skipped' : 'ready',
    date: today(),
    folder,
    ...(closes ? { closes } : {}),
    ...(job.url ? { url: job.url } : {}),
  });
  return { tracked, warnings, skipped, closed };
}
