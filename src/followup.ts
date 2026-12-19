import type { TrackedJob } from './tracker.js';

const WAIT_DAYS = 7;
const MAX_FOLLOW_UPS = 2;

/** Dates are YYYY-MM-DD and counted in UTC, so clock changes cannot shift a day. */
const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** When to write to the employer next. Nothing after a reply, or once two messages went unanswered. */
export function followUpOn(job: TrackedJob): string | undefined {
  if (job.status !== 'applied' || !job.applied || (job.followUps ?? 0) >= MAX_FOLLOW_UPS) return undefined;
  return addDays(job.followedUp ?? job.applied, WAIT_DAYS);
}

export function dueFollowUps(jobs: TrackedJob[], today: string): TrackedJob[] {
  return jobs
    .filter((job) => (followUpOn(job) ?? '9999') <= today)
    .sort((a, b) => followUpOn(a)!.localeCompare(followUpOn(b)!));
}

export function followUpMessage({ title, company, applied, followUps }: TrackedJob): string {
  const at = company ? ` at ${company}` : '';
  const date = new Date(applied ?? '').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  return [
    `Subject: Following up on my application for ${title}`,
    'Hello,',
    followUps
      ? `I wrote recently about my application for the ${title} role${at}, which I sent on ${date}. Is the role still open?`
      : `I applied for the ${title} role${at} on ${date} and I am still very interested. Could you tell me where my application stands?`,
    'I am happy to send anything else that would help. Thank you for your time.',
    'Kind regards,\n[Your name]',
  ].join('\n\n');
}
