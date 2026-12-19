import type { Job } from './types.js';

// Quick checks in plain code, so no AI time is spent on jobs that can't work out.

const LEARNING_LINE = /^[-\s]*(currently )?(learning|familiar|basics?|beginner|exposure)\b/i;
const OPTIONAL = /\b(preferred|preferably|nice to have|good to have|bonus|a plus|is a plus|desirable|optional)\b/i;
const YEARS = /(\d{1,2})(?:\.\d)?\s*\+?\s*(?:(?:-|–|—|to)\s*\d{1,2}\s*\+?\s*|or more\s+)?(?:years?|yrs?)\b/gi;
const ABOUT_EXPERIENCE = /\b(experience|exp|hands-on|professional|development|working|react|flutter|industry)\b/i;

/** The highest minimum number of years the text requires, or undefined when it asks for none. */
export function yearsRequired(description: string): number | undefined {
  let highest: number | undefined;
  let optionalSection = false;
  for (const raw of description.split(/\n|(?<=[.;])\s+|\s\+\s(?=[A-Z0-9*])/)) {
    const line = raw.trim();
    if (!line) continue;
    const isHeading = line.length < 60 && !/^[-•*+]/.test(line) && !/\d/.test(line);
    if (isHeading) optionalSection = OPTIONAL.test(line);
    if (optionalSection || OPTIONAL.test(line)) continue;
    for (const match of line.matchAll(YEARS)) {
      const years = Number(match[1]);
      const around = line.slice(Math.max(0, match.index - 40), match.index + match[0].length + 60);
      // Larger numbers are usually about the company's history.
      if (years < 1 || years > 15 || !ABOUT_EXPERIENCE.test(around)) continue;
      highest = Math.max(highest ?? 0, years);
    }
  }
  return highest;
}

/** Years the candidate states, such as "2+ years of experience". YEARS_EXPERIENCE in .env takes priority. */
export function yearsHeld(resume: string): number | undefined {
  const setting = Number(process.env.YEARS_EXPERIENCE);
  if (process.env.YEARS_EXPERIENCE?.trim() && setting >= 0) return setting;
  const stated = [...resume.matchAll(/(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)\b[^.\n]{0,40}\bexperience/gi)];
  return stated.length ? Math.max(...stated.map((m) => Number(m[1]))) : undefined;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DATE =
  /(\d{4})-(\d{2})-(\d{2})|(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})|([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/gi;
const CLOSING =
  /(?:apply (?:by|before|until)|last date(?: to apply)?|closing date|closes on|application deadline|deadline|applications close|posting dates)\W{0,6}/gi;

/** The last day to apply, when the text states it with a full date. */
export function closingDate(description: string): string | undefined {
  for (const label of description.matchAll(CLOSING)) {
    const after = description.slice(label.index + label[0].length, label.index + label[0].length + 70).split(/\n\s*\n/)[0]!;
    const dates = [...after.matchAll(DATE)].flatMap((m) => {
      const month = MONTHS.indexOf((m[5] ?? m[7] ?? '').toLowerCase()) + 1;
      const [year, mon, day] = m[1] ? [m[1], m[2]!, m[3]!] : [m[6] ?? m[9]!, String(month), m[4] ?? m[8]!];
      return Number(mon) > 0 ? [`${year}-${mon.padStart(2, '0')}-${day.padStart(2, '0')}`] : [];
    });
    // "Posting dates" is a range, so its second date counts. Other labels are followed by the date itself.
    const date = /posting dates/i.test(label[0]) ? dates[1] : dates[0];
    if (date) return date;
  }
  return undefined;
}

// Common technologies, each with other spellings.
const SKILLS = `react native|reactnative;react|react.js|reactjs;next.js|nextjs;node.js|nodejs|node;express|express.js|expressjs;
typescript;javascript;redux;expo;flutter;dart;kotlin;swift;objective-c;java;spring boot;python;django;fastapi;flask;golang|go lang;
php;laravel;ruby on rails|rails;c#;.net|.net core|asp.net;.net maui|maui;xamarin;angular;vue|vue.js|vuejs;html|html5;css|css3;tailwind;
rest api|rest apis|restful apis|restful;graphql;sql;mysql;postgresql|postgres;mongodb|mongo;sqlite;sql server;redis;firebase;
aws;azure;azure devops;gcp|google cloud;docker;kubernetes;ci/cd;github actions;jenkins;jest;detox;cypress;selenium;
git|github;jira;android;ios;ble|bluetooth;push notifications|fcm;websocket|websockets;kafka;microservices;ionic;cordova;figma`
  .split(';')
  .map((entry) => entry.trim().split('|'));

const words = (text: string) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}+#./-]+/gu, ' ').replace(/[./-]+(?= |$)/g, '')} `;

/** Longest names first, so "React Native" is not also counted as "React". */
const SPELLINGS = SKILLS.flatMap((names) => names.map((spelling) => ({ spelling, name: names[0]! }))).sort(
  (a, b) => b.spelling.length - a.spelling.length,
);

function skillsIn(text: string): Set<string> {
  let rest = words(text.replace(/[\/](?!cd\b)/gi, ' ')).replaceAll(' ', '  ');
  const found = new Set<string>();
  for (const { spelling, name } of SPELLINGS) {
    const needle = ` ${spelling.replaceAll(' ', '  ')} `;
    if (!rest.includes(needle)) continue;
    found.add(name);
    rest = rest.replaceAll(needle, '  ');
  }
  return found;
}

/** Technologies on the resume, without those the user is still learning. */
export const resumeSkills = (resume: string) =>
  skillsIn(resume.split('\n').filter((l) => !LEARNING_LINE.test(l)).join('\n'));

const SENIOR = /\b(senior|sr|lead|staff|principal|architect|manager|III|IV)\b/i;

/** Is this the name of a known technology? */
export const isSkill = (text: string) => SPELLINGS.some((s) => s.spelling === text.toLowerCase().trim());

export interface Precheck {
  years?: number;
  closes?: string;
  /** Skills the job names that the resume has, and those it doesn't. */
  has: string[];
  lacks: string[];
  /** For sorting only; the real score comes from the full comparison. */
  rank: number;
  /** Why the job isn't worth processing, if so. */
  problem?: string;
}

/** Today in local time, as YYYY-MM-DD. */
export const today = () => new Date().toLocaleDateString('en-CA');

export function precheck(job: Job, resume: string, minScore: number): Precheck {
  const known = resumeSkills(resume);
  const wanted = [...skillsIn(`${job.title ?? ''}\n${job.description}`)];
  const has = wanted.filter((s) => known.has(s));
  // Years in a title, such as "Developer - 5yrs", are always about experience.
  const years = yearsRequired(`Experience: ${job.title ?? ''}\n${job.description}`);
  const held = yearsHeld(resume);
  const closes = closingDate(job.description) ?? job.closes;
  const tooSenior = SENIOR.test(job.title ?? '') && (held ?? 0) < 5;
  const limit = years && held !== undefined ? Math.min(1, held / years) : 1;

  const result: Precheck = {
    has,
    lacks: wanted.filter((s) => !known.has(s)),
    // The extra 2 keeps a job that names a single skill from ranking first.
    rank: Math.round((100 * has.length * limit * (tooSenior ? 0.6 : 1)) / (wanted.length + 2)),
  };
  if (years) result.years = years;
  if (closes) result.closes = closes;
  if (closes && closes < today()) result.problem = `closed on ${closes}`;
  else if (limit * 100 < minScore) result.problem = `asks for ${years}+ years and you have ${held}`;
  return result;
}

/** A name without "Pvt Ltd", spaces or punctuation, to compare companies and titles. */
export const plain = (text = '') =>
  text
    .toLowerCase()
    .replace(/\b(inc|ltd|limited|pvt|private|llp|llc|corp|corporation|co)\b\.?/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');

/** The same job is often listed twice with small differences in the company name. */
export function sameJobKey(job: { title?: string; company?: string }): string | undefined {
  const [title, company] = [plain(job.title), plain(job.company)];
  return title && company ? `${title}|${company}` : undefined;
}
