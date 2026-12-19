import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'follow-up-'));
process.env.OUTPUT_DIR = dir;
const { dueFollowUps, followUpMessage, followUpOn } = await import('../src/followup.js');
const { loadJobs, markFollowedUp, markJob, trackJob } = await import('../src/tracker.js');
const { today } = await import('../src/precheck.js');
after(() => fs.rm(dir, { recursive: true }));

const entry = { key: 'a', title: 'Dev', company: 'Acme', score: 80, status: 'ready' as const, date: '2026-12-01', folder: 'x' };
const job = { ...entry, id: 1, status: 'applied' as const, applied: '2026-12-28' };

test('a follow-up is due after 7 days, again after 7 more, then never', () => {
  assert.equal(followUpOn(job), '2027-01-04');
  assert.equal(dueFollowUps([job], '2027-01-03').length, 0);
  assert.equal(dueFollowUps([job], '2027-01-04').length, 1);
  assert.equal(followUpOn({ ...job, followedUp: '2027-01-05', followUps: 1 }), '2027-01-12');
  assert.equal(followUpOn({ ...job, followedUp: '2027-01-12', followUps: 2 }), undefined);
  assert.equal(followUpOn({ ...job, status: 'interview' }), undefined);
  assert.equal(followUpOn({ ...entry, id: 1, status: 'applied' }), undefined);
});

test('the message names the job and the date, and changes the second time', () => {
  assert.match(followUpMessage(job), /the Dev role at Acme on 28 December/);
  assert.match(followUpMessage({ ...job, company: '', followUps: 1 }), /I wrote recently about my application for the Dev role, /);
});

test('dates are saved, kept when a job runs again, and cleared when it was not sent', async () => {
  await trackJob(entry);
  await assert.rejects(markFollowedUp(1), /not waiting/);
  assert.equal((await markJob(1, 'applied')).applied, today());
  for (const bad of ['2026-02-30', '31-01-2026', '2999-01-01', '']) await assert.rejects(markJob(1, 'applied', bad), /date must/);
  await assert.rejects(markJob(1, 'offer', '2026-01-31'), /only be given/);
  await markJob(1, 'applied', '2026-01-31');
  await markFollowedUp(1);
  await trackJob(entry);
  const [saved] = await loadJobs();
  assert.deepEqual([saved!.status, saved!.applied, saved!.followedUp, saved!.followUps], ['applied', '2026-01-31', today(), 1]);
  await markJob(1, 'interview');
  assert.equal((await markJob(1, 'applied')).applied, '2026-01-31');
  const reset = await markJob(1, 'ready');
  assert.equal(reset.applied ?? reset.followUps, undefined);
});
