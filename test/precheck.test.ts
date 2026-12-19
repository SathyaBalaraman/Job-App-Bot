import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readPosting } from '../src/sources.js';
import { closingDate, precheck, sameJobKey, yearsHeld, yearsRequired } from '../src/precheck.js';

const resume = `Engineer with 2+ years of experience in React Native.
Mobile | React Native, Redux, TypeScript, REST APIs, Git
Learning | React.js, Python`;

test('required years are read from the wording jobs really use', () => {
  assert.equal(yearsRequired('- 1–3 years of experience with React Native'), 1);
  assert.equal(yearsRequired('- 6+ years of mobile development, with 3+ years of hands-on React Native work.'), 6);
  assert.equal(yearsRequired('Experience: 1–4 Years (Flexible)'), 1);
  assert.equal(yearsRequired('We have 25 years of experience serving clients. You get 2 years of warranty.'), undefined);
  assert.equal(yearsRequired('Good to have skills:\n- 5 years of Kotlin experience'), undefined);
  assert.equal(yearsRequired('- 8 years of experience preferred'), undefined);
});

test('closing dates are read, and unclear ones are left out', () => {
  assert.equal(closingDate('Apply by 20 Nov 2026.'), '2026-11-20');
  assert.equal(closingDate('Posting Dates:\nDecember 14, 2026 - December 20, 2026'), '2026-12-20');
  assert.equal(closingDate('Last date to apply: 2027-01-05'), '2027-01-05');
  assert.equal(closingDate('Posted on 1 Jan 2026. Apply by email.'), undefined);
  assert.equal(closingDate('Posting Dates: December 14, 2026'), undefined);
});

test('an Adzuna listing expiry is not shown as the closing date', () => {
  const data = { '@type': 'JobPosting', title: 'Dev', description: 'Build apps', validThrough: '2027-01-01T15:30:41' };
  const html = `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
  assert.equal(readPosting(html, 'https://www.adzuna.in/details/1')!.closes, undefined);
  assert.equal(readPosting(html, 'https://jobs.example.com/1')!.closes, '2027-01-01');
});

test('closed and out-of-reach jobs are stopped, reachable ones are not', () => {
  const check = (description: string) => precheck({ key: 'x', description }, resume, 60);
  assert.equal(yearsHeld(resume), 2);
  assert.match(check('Apply by 20 Nov 2020').problem!, /closed on 2020-11-20/);
  assert.match(check('4+ years of experience').problem!, /asks for 4\+ years and you have 2/);
  assert.equal(check('3+ years of experience').problem, undefined);
});

test('skills being learned do not count, and better matches rank higher', () => {
  const check = (description: string) => precheck({ key: 'x', description }, resume, 60);
  const good = check('React Native, Redux, TypeScript, Git and REST APIs');
  const poor = check('React.js, Python, AWS and Git');
  assert.deepEqual(poor.has, ['git']);
  assert.ok(poor.lacks.includes('python') && poor.lacks.includes('react'));
  assert.ok(good.rank > poor.rank);
  const senior = precheck({ key: 'x', title: 'Senior Developer', description: 'React Native, Redux, TypeScript, Git and REST APIs' }, resume, 60);
  assert.ok(good.rank > senior.rank);
});

test('the same job under slightly different company names is one job', () => {
  const title = 'Software Engineer - React Native';
  assert.equal(sameJobKey({ title, company: 'Northwind' }), sameJobKey({ title, company: 'Northwind, Inc.' }));
  assert.notEqual(sameJobKey({ title, company: 'Northwind' }), sameJobKey({ title, company: 'Contoso' }));
  assert.equal(sameJobKey({ title }), undefined);
});

test('years in the title count too', () => {
  const years = (title: string) => precheck({ key: 'k', title, description: 'Build apps.' }, '2 years of experience', 60).years;
  assert.equal(years('Senior Platform Developers (12 or more yrs experience mandatory)'), 12);
  assert.equal(years('Solutions Consultant - 5yrs - AI tools'), 5);
  assert.equal(years('Software Engineer II'), undefined);
});
