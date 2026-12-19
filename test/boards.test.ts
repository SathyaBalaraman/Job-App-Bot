import assert from 'node:assert/strict';
import { test } from 'node:test';
import { companyFromLink, companySite, fromGreenhouse, fromLever, loadCompanies, matchesLocation, matchesRole, namesSkill } from '../src/boards.js';

test('Greenhouse jobs are read, with decoded text and the employer deadline', () => {
  const [job] = fromGreenhouse(
    {
      jobs: [
        {
          id: 7,
          title: 'Developer ',
          absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/7',
          content: '&lt;p&gt;Build &amp;amp; ship&lt;/p&gt;&lt;ul&gt;&lt;li&gt;React Native&lt;/li&gt;&lt;/ul&gt;',
          application_deadline: '2027-01-08T23:59:00-05:00',
          location: { name: 'Pune, India' },
        },
      ],
    },
    { name: 'Acme', board: 'greenhouse', id: 'acme' },
  );
  assert.equal(job!.key, 'greenhouse:acme:7');
  assert.equal(job!.title, 'Developer');
  assert.equal(job!.closes, '2027-01-08');
  assert.equal(job!.describe(), 'Build & ship\n- React Native');
});

test('Lever jobs are read with their lists and country', () => {
  const [job] = fromLever(
    [
      {
        id: 'x',
        text: 'Engineer',
        hostedUrl: 'https://jobs.lever.co/acme/x',
        country: 'IN',
        workplaceType: 'remote',
        descriptionPlain: 'Intro',
        lists: [{ text: 'You have', content: '<li>2+ years of experience</li>' }],
        categories: { allLocations: ['Kochi'] },
      },
    ],
    { name: 'Acme', board: 'lever', id: 'acme' },
  );
  assert.equal(job!.location, 'Kochi, India, Remote');
  assert.equal(job!.describe(), 'Intro\n\nYou have\n- 2+ years of experience');
});

test('locations: India only, with remote, cities and old city names', () => {
  assert.ok(matchesLocation('Bengaluru-VTP, India', ''));
  assert.ok(matchesLocation('Bengaluru', 'Bangalore'));
  assert.ok(matchesLocation('Remote - India', 'remote'));
  assert.ok(!matchesLocation('Pune, India', 'remote'));
  assert.ok(!matchesLocation('Pune, India', 'Chennai'));
  assert.ok(!matchesLocation('Indianapolis, Indiana', ''));
  assert.ok(!matchesLocation('Remote - US', 'remote'));
});

test('roles: the right kind of job, with technologies also found in the description', () => {
  const role = 'react native developer';
  assert.ok(matchesRole(role, 'React-Native Engineer', () => ''));
  assert.ok(matchesRole(role, 'Software Engineer II', () => 'You know React Native well'));
  assert.ok(!matchesRole(role, 'Software Engineer II', () => 'You know React well'));
  assert.ok(!matchesRole(role, 'Sales Manager', () => 'Our app uses React Native'));
  assert.ok(!matchesRole('mobile developer', 'Backend Engineer', () => 'We have a mobile app'));
  assert.ok(matchesRole('full stack developer', 'Fullstack Engineer', () => ''));
  assert.ok(!matchesRole('java developer', 'JavaScript Engineer', () => ''));
});

test('skills are found as whole words, and empty fields match everything', () => {
  assert.ok(namesSkill('We use React-Native daily', ['redux', 'react native']));
  assert.ok(!namesSkill('Digital team, curiosity', ['git', 'ios']));
  assert.ok(namesSkill('Anything', []));
  assert.ok(matchesRole('', 'Accountant', () => ''));
});

test('the employer link is the job page, the careers page, or a search', () => {
  const companies = [{ name: 'Acme', board: 'lever' as const, id: 'acme' }];
  const url = 'https://www.adzuna.in/details/1';
  assert.deepEqual(companySite({ key: 'lever:acme:1', url: 'https://jobs.lever.co/acme/1' }, []), { kind: 'direct', url: 'https://jobs.lever.co/acme/1' });
  assert.deepEqual(companySite({ key: 'adzuna:1', url, company: 'ACME Pvt. Ltd.' }, companies), { kind: 'careers', url: 'https://jobs.lever.co/acme' });
  const search = companySite({ key: 'adzuna:1', url, company: 'A & B', title: 'C# Dev' }, companies)!;
  assert.equal(search.kind, 'search');
  assert.equal(new URL(search.url).searchParams.get('q'), 'A & B C# Dev careers');
  assert.equal(companySite({ key: 'adzuna:1', url }, companies), undefined);
});

test('companies are recognised from links, and the starter list is valid', async () => {
  assert.deepEqual(companyFromLink('https://jobs.lever.co/acme/123?x=1'), { board: 'lever', id: 'acme' });
  assert.deepEqual(companyFromLink('https://job-boards.eu.greenhouse.io/acme/jobs/1'), { board: 'greenhouse', id: 'acme' });
  assert.deepEqual(companyFromLink('https://boards.greenhouse.io/embed/job_board?for=acme'), { board: 'greenhouse', id: 'acme' });
  assert.equal(companyFromLink('https://evil.example/jobs.lever.co/acme'), undefined);
  assert.equal(companyFromLink('https://jobs.lever.co/'), undefined);
  assert.ok((await loadCompanies()).length > 40);
});
