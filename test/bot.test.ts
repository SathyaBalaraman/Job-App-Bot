import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fitScore } from '../src/analyze.js';
import { extractJobPosting, htmlToText } from '../src/html.js';
import { loadResume } from '../src/resume.js';
import { adzunaParams, jobFromUrl, matchesSnippet } from '../src/sources.js';
import { checkAgainstResume, type Documents } from '../src/tailor.js';
import { coverLetterDocx, resumeDocx } from '../src/word.js';

const docs: Documents = {
  name: 'Asha Rao',
  contact: ['asha@example.com', '+91 90000 00000'],
  summary: 'Mobile developer with 3 years of Flutter work.',
  skills: ['Flutter', 'C++', 'Kubernetes'],
  experience: [
    { heading: 'App Developer', organization: 'Acme Labs', dates: '2022 - 2025', bullets: ['Cut start time by 40%'] },
  ],
  projects: [],
  education: [{ heading: 'B.Tech', organization: 'Example College', dates: '2022', bullets: [] }],
  other: [],
  coverLetter: ['I build Flutter apps and would like to do that for your team.'],
};
const resume = `Asha Rao asha@example.com +91 90000 00000
App Developer, Acme Labs, 2022 - 2025. 3 years of Flutter and C++.
B.Tech, Example College, 2022`;

const req = (status: 'met' | 'partial' | 'missing' | 'unknown', mandatory: boolean) => ({
  requirement: 'x',
  evidence: '',
  status,
  mandatory,
});

test('score weighs mandatory requirements and ignores unknown ones', () => {
  assert.equal(fitScore([req('met', true), req('missing', false)]), 75);
  assert.equal(fitScore([req('partial', true), req('unknown', true)]), 50);
  assert.equal(fitScore([req('unknown', true)]), undefined);
});

test('invented skills are removed and invented numbers are reported', () => {
  const { docs: checked, warnings } = checkAgainstResume(docs, resume);
  assert.deepEqual(checked.skills, ['Flutter', 'C++']);
  assert.equal(warnings.length, 2);
  assert.match(warnings.join(), /Kubernetes/);
  assert.match(warnings.join(), /number 40/);
});

test('job data is read from a page, including escaped descriptions', () => {
  const page = (description: string) =>
    `<script type="application/ld+json">${JSON.stringify({
      '@graph': [
        {
          '@type': 'JobPosting',
          title: 'Dev',
          description,
          hiringOrganization: { name: 'Acme' },
          jobLocation: [{ address: { addressLocality: 'Pune' } }],
        },
      ],
    })}</script>`;
  const expected = { title: 'Dev', company: 'Acme', location: 'Pune', description: 'Build apps\n- Dart' };
  const html = '<p>Build apps</p><ul><li>Dart</li></ul>';
  assert.deepEqual(extractJobPosting(page(html)), expected);
  assert.deepEqual(extractJobPosting(page(html.replace(/</g, '&lt;').replace(/>/g, '&gt;'))), expected);
  assert.equal(extractJobPosting('<p>Please log in</p>'), undefined);
});

test('page text leaves out scripts and menus', () => {
  assert.equal(htmlToText('<nav>Menu</nav><script>x()</script><p>Hello</p>'), 'Hello');
});

test('search settings map to Adzuna parameters', () => {
  const all = adzunaParams({ role: 'flutter developer', location: 'India', skills: ['dart', 'react'] });
  assert.equal(all.get('where'), null);
  assert.equal(all.get('what_or'), 'dart react');
  const remote = adzunaParams({ role: 'flutter', location: 'Remote, India', skills: [] });
  assert.equal(remote.get('what'), 'flutter remote');
  assert.equal(remote.get('where'), null);
  assert.equal(adzunaParams({ role: 'x', location: 'Pune', skills: [] }).get('where'), 'Pune');
});

test('a full page is only used when it is the same job', () => {
  const snippet = 'We are looking for a skilled Flutter developer who can build and ship mobile apps with our team…';
  assert.ok(matchesSnippet(`Title\n${snippet.slice(0, -1)} in Pune. More text`, snippet));
  assert.ok(!matchesSnippet('Accept cookies to continue', snippet));
});

test('bad links are refused', async () => {
  await assert.rejects(jobFromUrl('file:///c:/secret.txt'), /not a web address/);
  await assert.rejects(jobFromUrl('nonsense'), /not a web address/);
});

test('generated Word files can be read back', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'job-bot-'));
  try {
    const file = path.join(dir, 'r.docx');
    await fs.writeFile(file, await resumeDocx(docs));
    const text = await loadResume(file);
    for (const part of ['Asha Rao', 'Acme Labs', '- Cut start time by 40%', 'Example College']) {
      assert.ok(text.includes(part), `${part} is missing from:\n${text}`);
    }
    await fs.writeFile(file, await coverLetterDocx(docs, 'Dev', 'Acme', new Date()));
    assert.match(await loadResume(file), /Dear Acme hiring team,/);
    await fs.writeFile(file, 'not a word file');
    await assert.rejects(loadResume(file), /not a valid \.docx/);
  } finally {
    await fs.rm(dir, { recursive: true });
  }
});
