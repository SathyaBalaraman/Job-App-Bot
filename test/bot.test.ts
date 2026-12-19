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
  headline: '',
  contact: ['asha@example.com', '+91 90000 00000'],
  summary: 'Mobile developer with 3 years of Flutter work.',
  skills: [{ group: 'Mobile', items: ['Flutter', 'C++', 'Kubernetes'] }],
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
  yearsRequired: 0,
  yearsHeld: 0,
});

test('score weighs mandatory requirements and ignores unknown ones', () => {
  assert.equal(fitScore([req('met', true), req('missing', false)]), 75);
  assert.equal(fitScore([req('partial', true), req('unknown', true)]), 50);
  assert.equal(fitScore([req('unknown', true)]), undefined);
  const years = { ...req('partial', true), yearsRequired: 4, yearsHeld: 2 };
  assert.equal(fitScore([...Array(9).fill(req('met', true)), years]), 50);
  assert.equal(fitScore([req('met', true), { ...years, mandatory: false }]), 88);
});

test('invented skills are removed and invented numbers are reported', () => {
  const { docs: checked, warnings } = checkAgainstResume(docs, resume);
  assert.deepEqual(checked.skills, [{ group: 'Mobile', items: ['Flutter', 'C++'] }]);
  assert.equal(warnings.length, 2);
  assert.match(warnings.join(), /Kubernetes/);
  assert.match(warnings.join(), /number 40/);
});

test('learning skills, glued labels, cut titles and big claims are caught', () => {
  const source = [
    'Asha Rao asha@example.com +91 90000 00000',
    'Mobile | Flutter, Redux, JavaScript',
    'Learning | React.js, Python, Java (practice projects)',
    'Acme Labs | 2022 - 2025',
    'App Developer (from May 2023) | App Intern (2022 - May 2023)',
    'Moved slow APIs to Node.js. B.Tech Example College',
  ].join('\n');
  const { docs: checked, warnings } = checkAgainstResume(
    {
      ...docs,
      summary: 'App developer.',
      skills: [{ group: '', items: ['Mobile Flutter', 'Flutter', 'JavaScript', 'React.js', 'Java'] }],
      experience: [{ heading: 'App Developer', organization: 'Acme Labs', dates: '2022 - 2025', bullets: [] }],
      coverLetter: ['I owned the migration to Node.js.'],
    },
    source,
  );
  assert.deepEqual(checked.skills, [
    { group: '', items: ['Flutter', 'JavaScript'] },
    { group: 'Learning', items: ['React.js', 'Java'] },
  ]);
  const all = warnings.join('\n');
  for (const part of [/Removed skill "Mobile Flutter"/, /left out: Redux/, /left out: Python/, /"owned" is accurate/]) {
    assert.match(all, part);
  }
  assert.equal(checked.experience[0]!.heading, 'App Developer (from May 2023) | App Intern (2022 - May 2023)');
  assert.equal(warnings.length, 4, all);
});

test('layout slips and letter claims about skills still being learned are corrected', () => {
  const { docs: checked, warnings } = checkAgainstResume(
    {
      ...docs,
      skills: [{ group: 'Learning', items: ['React.js', 'Spring Boot (practice projects)'] }],
      experience: [{ heading: 'App Developer', organization: 'Acme Labs | 2022 - 2025', dates: '2022 - 2025', bullets: [] }],
      other: ['github.com/asha'],
      coverLetter: [
        'Dear Hiring Manager,\n\nI build apps in Flutter. I can build web apps using React.js.',
        'I am learning React.js.\n\nSincerely,\nAsha Rao',
      ],
    },
    `${resume}\ngithub.com/asha\nLearning | React.js, Spring Boot (practice projects)`,
  );
  assert.deepEqual(checked.coverLetter, ['I build apps in Flutter.', 'I am learning React.js.']);
  assert.deepEqual(checked.skills, [{ group: 'Learning', items: ['React.js', 'Spring Boot'] }]);
  assert.equal(checked.experience[0]!.organization, 'Acme Labs');
  assert.ok(checked.contact.includes('github.com/asha'));
  assert.deepEqual(checked.other, []);
  assert.match(warnings.join('\n'), /letter is short/);
  assert.equal(warnings.length, 2, warnings.join('\n'));
});

test('promises and stray lines are removed, and lost figures are reported', () => {
  const { docs: checked, warnings } = checkAgainstResume(
    {
      ...docs,
      skills: [],
      experience: [],
      other: ['Cover Letter'],
      coverLetter: ['I build Flutter apps. I am available for a remote position and can start immediately.'],
    },
    `${resume}\nPlay Store (1,000+ downloads)`,
  );
  assert.deepEqual(checked.other, []);
  assert.deepEqual(checked.coverLetter, ['I build Flutter apps.']);
  assert.match(warnings.join('\n'), /Left out "1,000\+"/);
  assert.equal(warnings.length, 4, warnings.join('\n'));
});

test('split promotions and weakened bullets are restored, and weaknesses leave the letter', () => {
  const source = `${resume}
Junior Engineer (from May 2025) | Engineering Intern (Aug 2024 – May 2025)
- Owned 4 of the 8 modules in the migration; tested my changes against a local database.
- Won a prize for 12 apps.`;
  const job = { organization: 'Acme Labs', bullets: ['Code reviews.'] };
  const { docs: checked, warnings } = checkAgainstResume(
    {
      ...docs,
      skills: [],
      experience: [
        { ...job, heading: 'Junior Engineer (from May 2025)', dates: 'Aug 2024 – Oct 2026' },
        { ...job, heading: 'Engineering Intern', dates: 'Aug 2024 – May 2025' },
      ],
      projects: [
        { heading: 'Migration', organization: '', dates: '', bullets: ['Tested my changes against a local database.'] },
      ],
      coverLetter: ['I build Flutter apps. While I have not used Expo, I am keen to learn it.'],
    },
    source,
    'Senior Developer',
  );
  assert.equal(checked.experience.length, 1);
  assert.equal(checked.experience[0]!.dates, 'Aug 2024 – Oct 2026');
  assert.match(checked.experience[0]!.heading, /Junior Engineer .* Engineering Intern/);
  assert.match(checked.projects[0]!.bullets[0]!, /^Owned 4 of the 8 modules/);
  assert.deepEqual(checked.coverLetter, ['I build Flutter apps.']);
  assert.match(warnings.join('\n'), /Left out this line of your resume: "Won a prize/);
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
  assert.equal(adzunaParams({ role: '', location: '', skills: [] }).get('what'), null);
  const oneSkill = adzunaParams({ role: '', location: 'remote', skills: ['react native'] });
  assert.deepEqual([oneSkill.get('what'), oneSkill.get('what_or')], ['react native remote', null]);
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
