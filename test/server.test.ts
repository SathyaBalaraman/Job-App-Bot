import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'job-desk-'));
// The output folder is read when the modules load, so set it first.
process.env.OUTPUT_DIR = path.join(dir, 'output');
process.env.RESUME_PATH = path.join(dir, 'missing.docx');
const { startServer } = await import('../src/server.js');

let server: http.Server;
let port: number;

before(async () => {
  const folder = path.join(dir, 'output', 'job-one');
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'report.md'), '# Dev\n\n**Fit score: 80%**');
  await fs.writeFile(path.join(dir, 'resume.docx'), 'private');
  const job = { title: 'Dev', company: 'Acme', score: 80, status: 'ready', date: '2026-01-01' };
  const jobs = [
    { ...job, id: 1, key: 'a', folder },
    { ...job, id: 2, key: 'b', folder: dir },
  ];
  await fs.writeFile(path.join(dir, 'output', 'jobs.json'), JSON.stringify(jobs));
  server = await startServer(0);
  port = (server.address() as AddressInfo).port;
});
after(async () => {
  server.close();
  server.closeAllConnections();
  await fs.rm(dir, { recursive: true });
});

function call(route: string, data?: unknown, headers: Record<string, string> = { 'X-Job-Bot': '1' }) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port, path: route, method: data ? 'POST' : 'GET', headers },
      (response) => {
        let body = '';
        response.on('data', (c) => (body += c)).on('end', () => resolve({ status: response.statusCode!, body }));
      },
    );
    request.on('error', reject).end(data ? JSON.stringify(data) : undefined);
  });
}

test('the page and its data load, and setup problems are explained', async () => {
  assert.match((await call('/')).body, /Job desk/);
  const state = JSON.parse((await call('/api/state')).body);
  assert.equal(state.jobs.length, 2);
  assert.match(state.problems.resume, /was not found/);
  assert.equal(state.jobs[0].folder, undefined);
  assert.match(JSON.parse((await call('/api/jobs/1')).body).report, /80%/);
});

test('other websites cannot read data or start actions', async () => {
  assert.equal((await call('/api/state', undefined, { Host: 'evil.example' })).status, 403);
  assert.equal((await call('/api/mark', { id: 1, status: 'applied' }, {})).status, 403);
});

test('only the documents of a job inside the output folder are served', async () => {
  assert.equal((await call('/api/jobs/2/resume.docx')).status, 404);
  for (const route of ['/.env', '/api/jobs/1/jobs.json', '/api/jobs/1/..%2Fjobs.json', '/../.env', '/api/jobs/9']) {
    assert.equal((await call(route)).status, 404, route);
  }
});

test('a pasted job is added once, can be dismissed, and statuses are checked', async () => {
  const job = { url: '', text: 'We need a React Native developer with Redux.', title: 'Dev <b>', company: 'Contoso' };
  assert.equal((await call('/api/add', job)).status, 200);
  assert.equal((await call('/api/add', job)).status, 409);
  const { inbox } = JSON.parse((await call('/api/state')).body);
  assert.equal(inbox[0].title, 'Dev <b>');
  assert.equal((await call('/api/dismiss', { id: inbox[0].id })).status, 200);
  assert.equal(JSON.parse((await call('/api/state')).body).inbox.length, 0);
  assert.equal((await call('/api/add', job)).status, 409);

  assert.equal((await call('/api/mark', { id: 1, status: 'applied' })).status, 200);
  assert.equal((await call('/api/mark', { id: 1, status: 'nonsense' })).status, 400);
  assert.equal((await call('/api/mark', { id: 'x' })).status, 400);
  assert.equal(JSON.parse((await call('/api/state')).body).jobs[0].status, 'applied');
});

test('an old application is due for a follow-up until you send one', async () => {
  const due = async () => JSON.parse((await call('/api/state')).body).followUps;
  assert.equal((await call('/api/mark', { id: 1, status: 'applied', date: '2026-01-02' })).status, 200);
  const [first] = await due();
  assert.equal(first.id, 1);
  assert.match(first.message, /Acme on 2 January/);
  assert.equal((await call('/api/followed-up', { id: 1 })).status, 200);
  assert.equal((await due()).length, 0);
  assert.equal((await call('/api/followed-up', { id: 2 })).status, 400);
});
