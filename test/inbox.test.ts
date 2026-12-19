import assert from 'node:assert/strict';
import { test } from 'node:test';
import { foundAgain, type InboxItem } from '../src/inbox.js';

const item = (id: number, key: string, title?: string, company?: string): InboxItem => ({
  id,
  job: { key, description: 'x', ...(title ? { title } : {}), ...(company ? { company } : {}) },
  check: { has: [], lacks: [], rank: 0 },
});

test('a search returns its own jobs, also ones already waiting, and no older jobs', () => {
  const items = [item(1, 'adzuna:1', 'Dev', 'Old Co'), item(2, 'adzuna:2', 'Dev', 'Acme Pvt Ltd'), item(3, 'adzuna:3', 'Dev', 'New Co'), item(4, 'text:4')];
  const found = [
    { key: 'lever:acme:9', title: 'Dev', company: 'Acme', description: 'x' },
    { key: 'adzuna:3', title: 'Dev', company: 'New Co', description: 'x' },
    { key: 'adzuna:5', description: 'x' },
  ];
  assert.deepEqual(foundAgain(items, found).map((i) => i.id), [2, 3]);
});
