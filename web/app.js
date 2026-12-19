const $ = (id) => document.getElementById(id);

/** Build an element. Job text comes from other websites, so it is only ever added as text, never as HTML. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.flat().filter((c) => c !== undefined && c !== null && c !== '' && c !== false));
  return node;
}
const button = (textContent, onclick, className = '') => el('button', { type: 'button', textContent, onclick, className });

async function api(path, data) {
  const response = await fetch(
    path,
    data && { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Job-Bot': '1' }, body: JSON.stringify(data) },
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

let state = { inbox: [], jobs: [], followUps: [], problems: {}, statuses: [] };
let tab = 'inbox';
let stage = 'All';
let busy = false;
let searching = false;
const picked = new Set();
const active = new Set(); // Filters that are switched on
const selected = { inbox: undefined, jobs: undefined };

const problem = (text) => $('problems').append(el('p', { textContent: text }));
const isLink = (url) => /^https?:\/\//.test(url ?? '');
const capital = (text) => text[0].toUpperCase() + text.slice(1);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const isoDay = (date) => date.toLocaleDateString('en-CA');
const day = (iso) => new Date(`${iso}T00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const closes = (item) => item.closes ?? item.check?.closes;
const closingSoon = (item) => {
  const date = closes(item);
  return Boolean(date) && date >= isoDay(new Date()) && date <= isoDay(new Date(Date.now() + 7 * 86_400_000));
};

// ---------- Filters ----------

const FILTERS = {
  'Latest search': (i) => state.search?.ids.includes(i.id),
  Remote: (i) => /\bremote\b/i.test(`${i.title} ${i.location ?? ''}`),
  'Direct from company': (i) => i.direct,
  'Closing this week': closingSoon,
};
const STAGES = {
  All: () => true,
  Ready: (j) => j.status === 'ready',
  Applied: (j) => j.status === 'applied',
  Interview: (j) => j.status === 'interview',
  Offer: (j) => j.status === 'offer',
  Finished: (j) => ['skipped', 'rejected', 'closed'].includes(j.status),
};
const SORTS = {
  // The server already sends found jobs best match first.
  match: (a, b) => (b.score ?? 0) - (a.score ?? 0),
  closing: (a, b) => (closes(a) ?? '9999').localeCompare(closes(b) ?? '9999'),
  newest: (a, b) => b.id - a.id,
};

function chip(name, on, onclick, count) {
  const node = button(name, onclick, 'chip');
  if (count !== undefined) node.append(el('span', { textContent: count }));
  node.setAttribute('aria-pressed', on);
  return node;
}

function drawChips() {
  // Redrawing replaces the buttons, so put the keyboard focus back on the one that was used.
  const focused = [...$('chips').children].indexOf(document.activeElement);
  const change = (work) => () => {
    work();
    draw(true);
  };
  if (tab === 'jobs') {
    $('chips').replaceChildren(
      ...Object.entries(STAGES).map(([name, test]) =>
        chip(name, stage === name, change(() => (stage = name)), state.jobs.filter(test).length),
      ),
    );
  } else {
    const toggle = (name) => change(() => active.delete(name) || active.add(name));
    const inScope = state.inbox.filter((i) => !active.has('Latest search') || FILTERS['Latest search'](i));
    const hidden = inScope.filter((i) => i.check.problem).length;
    const names = Object.keys(FILTERS).filter((name) => name !== 'Latest search' || state.search);
    $('chips').replaceChildren(
      ...names.map((name) => chip(name, active.has(name), toggle(name))),
      ...(hidden ? [chip('Show unsuitable', active.has('unsuitable'), toggle('unsuitable'), hidden)] : []),
    );
  }
  $('chips').children[focused]?.focus();
}

function visible() {
  const words = $('filter-text').value.toLowerCase().split(/\s+/).filter(Boolean);
  const hasWords = (i) => {
    const text = `${i.title} ${i.company ?? ''} ${i.location ?? ''}`.toLowerCase();
    return words.every((w) => text.includes(w));
  };
  const fits = (i) =>
    (!i.check.problem || active.has('unsuitable')) && Object.entries(FILTERS).every(([name, test]) => !active.has(name) || test(i));
  const items = tab === 'jobs' ? state.jobs.filter(STAGES[stage]) : state.inbox.filter(fits);
  return items.filter(hasWords).sort(SORTS[$('sort').value]);
}

// ---------- List ----------

function logo(company) {
  const name = company || '?';
  const colour = [...name].reduce((sum, c) => sum + c.codePointAt(0), 0) % 6;
  const node = el('span', { className: `logo c${colour}`, textContent: name.match(/[\p{L}\p{N}]/u)?.[0].toUpperCase() ?? '?' });
  node.setAttribute('aria-hidden', 'true');
  return node;
}

const tag = (textContent, className = '') => el('span', { className: `tag ${className}`, textContent });
const closingTag = (item) => closes(item) && tag(`Closes ${day(closes(item))}`, closingSoon(item) ? 'soon' : '');
const level = (share) => (share >= 0.7 ? 'high' : share >= 0.4 ? 'mid' : 'low');

function matchTag(item) {
  if (item.score !== undefined) return tag(`${item.score}% match`, level(item.score / 100));
  const { has, lacks } = item.check;
  const total = has.length + lacks.length;
  return total ? tag(`${has.length} of ${total} skills`, level(has.length / total)) : tag('No skills named');
}

const foundTags = (item) => [
  matchTag(item),
  item.check.years && tag(`${item.check.years}+ years`),
  closingTag(item),
  item.direct && tag('Direct from company'),
  item.partial && tag('Short description'),
  item.check.problem && tag(capital(item.check.problem), 'soon'),
];
const trackedTags = (job) => [
  tag(capital(job.status), `status ${job.status}`),
  matchTag(job),
  job.status === 'ready' && closingTag(job),
  job.followUpOn && tag(`Follow up on ${day(job.followUpOn)}`),
];

function card(item) {
  let tick;
  if (tab === 'inbox') {
    tick = el('input', { type: 'checkbox', id: `pick-${item.id}`, checked: picked.has(item.id) });
    tick.setAttribute('aria-label', `Choose ${item.title}`);
    tick.onchange = () => {
      if (tick.checked) picked.add(item.id);
      else picked.delete(item.id);
      drawPick();
    };
  }
  const row = el(
    'li',
    { className: 'card' },
    logo(item.company),
    el(
      'div',
      {},
      button(item.title, () => select(item.id), 'title'),
      el('p', { textContent: item.company || 'Company not stated' }),
      item.location && el('p', { className: 'soft', textContent: item.location }),
      el('div', { className: 'tags' }, tab === 'jobs' ? trackedTags(item) : foundTags(item)),
    ),
    tick && el('label', { className: 'tick' }, tick),
  );
  row.dataset.id = item.id;
  return row;
}

function markSelected() {
  for (const row of $('list').children) row.toggleAttribute('data-current', row.dataset.id === String(selected[tab]));
}

function select(id) {
  selected[tab] = id;
  markSelected();
  openPanel();
  drawPanel();
}

/** Redraw the page. After a filter changes, the open job must be one that is still in the list. */
function draw(filtersChanged = false) {
  const { inbox, jobs, followUps, problems, model } = state;
  $('model').textContent = model ? `Writing with ${model.replace('models/', '')}` : '';
  $('count-inbox').textContent = inbox.filter((i) => !i.check.problem).length;
  $('count-jobs').textContent = jobs.length;
  for (const name of ['inbox', 'jobs']) $(`tab-${name}`).toggleAttribute('aria-current', tab === name);

  $('problems').replaceChildren();
  Object.values(problems).filter(Boolean).forEach(problem);
  $('followups').hidden = !followUps.length;
  $('followups-list').replaceChildren(...followUps.map(followUpRow));

  drawChips();
  const items = visible();
  const all = tab === 'jobs' ? jobs : inbox;
  $('filters').hidden = !all.length;
  const latest = tab === 'inbox' && active.has('Latest search');
  shownText = $('shown').textContent = all.length ? `${plural(items.length, 'job')}${latest ? ` for "${state.search.name}". Turn off "Latest search" to see older jobs too.` : ''}` : '';
  $('list').replaceChildren(...items.map(card));
  if (!items.length) {
    const text = all.length
      ? latest
        ? 'This search found no suitable jobs. Try a wider location or another role, or turn off "Latest search" to see older jobs.'
        : 'No jobs match these filters.'
      : tab === 'jobs'
        ? 'Nothing here yet. Choose a found job and write its documents.'
        : 'No jobs are waiting. Search for a role above, or add a job you found yourself.';
    $('list').append(el('li', { className: 'empty', textContent: text }));
  }
  if (!(filtersChanged ? items : all).some((i) => i.id === selected[tab])) {
    selected[tab] = items[0]?.id;
    closePanel();
  }
  markSelected();
  drawPanel();
  drawPick();
}

let shownText = '';
function drawPick() {
  $('shown').textContent = searching && tab === 'inbox' ? 'Still searching. New jobs will replace this list when it finishes.' : shownText;
  for (const id of picked) if (!state.inbox.some((i) => i.id === id)) picked.delete(id);
  $('pick').hidden = !picked.size || tab !== 'inbox';
  $('pick-text').textContent = `${plural(picked.size, 'job')} chosen. Your resume text goes to the AI model.`;
  for (const node of [$('pick-go'), $('write-one'), $('search').querySelector('button')]) if (node) node.disabled = busy;
}

// ---------- Details ----------

/** Show simple text as paragraphs, headings and lists. Two stars mark bold text in the report. */
function prose(text) {
  const inline = (line) => line.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? el('strong', { textContent: part }) : part));
  const out = [];
  for (const line of text.split('\n').map((l) => l.trim())) {
    if (!line || /^# |^(Link|Company site): /.test(line)) continue;
    const bullet = line.match(/^[-•*·]\s+(.*)/)?.[1];
    if (bullet) {
      if (out.at(-1)?.tagName !== 'UL') out.push(el('ul'));
      out.at(-1).append(el('li', {}, inline(bullet)));
    } else if (line.startsWith('## ')) out.push(el('h3', { textContent: line.slice(3) }));
    else if (line.length < 60 && line.endsWith(':')) out.push(el('h3', { textContent: line.slice(0, -1) }));
    else out.push(el('p', {}, inline(line)));
  }
  return out;
}

const NAMES = { 'resume.docx': 'Resume', 'cover-letter.docx': 'Cover letter', 'cover-letter-improved.docx': 'Improved letter' };
let drawn = ''; // What the panel shows now
let page = ''; // The last page opened, such as "Resume"

// In a narrow window the panel covers the list, so it opens and closes. In a wide one it is always there.
function openPanel() {
  $('panel').classList.add('open');
}
function closePanel() {
  $('panel').classList.remove('open');
}

const panelHead = (item, ...actions) => [
  button('Back to the list', closePanel, 'quiet back'),
  el(
    'div',
    { className: 'panel-head' },
    logo(item.company),
    el(
      'div',
      {},
      el('h2', { textContent: item.title }),
      el('p', { textContent: [item.company, item.location].filter(Boolean).join(', ') || 'Company not stated' }),
    ),
  ),
  el('div', { className: 'actions' }, actions),
];
const outLink = (url, textContent) =>
  isLink(url) && el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', textContent, className: 'button outline' });
const SITE = { careers: 'Company careers page', search: 'Find on company site' };
/** Links to the job page and, when that isn't the employer's own page, to the employer. */
const pageLinks = ({ url, site }) =>
  site?.kind === 'direct'
    ? [outLink(site.url, 'Apply on company site')]
    : [outLink(site?.url, SITE[site?.kind]), outLink(url, /^https?:\/\/([\w-]+\.)*adzuna\./.test(url ?? '') ? 'Open on Adzuna' : 'Open job page')];

function foundPanel(item) {
  const { has, lacks, problem: reason } = item.check;
  const write = button('Write documents', () => writeDocuments([item.id]));
  write.id = 'write-one';
  const skills = (title, names, className) =>
    names.length > 0 &&
    el('div', {}, el('h3', { textContent: title }), el('div', { className: 'tags' }, names.map((s) => tag(s, className))));
  return [
    ...panelHead(
      item,
      write,
      ...pageLinks(item),
      button('Not for me', () => act(() => api('/api/dismiss', { id: item.id })), 'quiet'),
    ),
    reason && el('p', { className: 'reason', textContent: `Probably not suitable: ${reason}.` }),
    has.length + lacks.length > 0 &&
      el('div', { className: 'skills' }, skills('On your resume', has, 'high'), skills('Not on your resume', lacks)),
    el('div', { className: 'prose' }, el('h3', { textContent: 'About the job' }), prose(item.description)),
  ];
}

/** The day you applied. Saved on picking a day, or on leaving the field after typing. */
function appliedField(job) {
  const input = el('input', { type: 'date', id: `applied-${job.id}`, value: job.applied ?? '', max: isoDay(new Date()) });
  let saved = input.value;
  let typing = false;
  const save = () => {
    if (!input.value || input.value === saved) return;
    saved = input.value;
    act(() => api('/api/mark', { id: job.id, status: 'applied', date: saved }));
  };
  input.onkeydown = () => (typing = true);
  input.onchange = () => typing || save();
  input.onblur = save;
  return el('label', { htmlFor: input.id }, 'Applied on', input);
}

function messagePage(message) {
  const copy = button('Copy message', () =>
    navigator.clipboard.writeText(message).then(
      () => (copy.textContent = 'Copied'),
      () => (copy.textContent = 'Select the text to copy it'),
    ),
  );
  return [copy, ...message.split('\n').filter(Boolean).map((l) => el('p', { textContent: l }))];
}

async function trackedPanel(job) {
  const files = await api(`/api/jobs/${job.id}`).catch((error) => ({ report: error.message, description: '', documents: [] }));
  const message = state.followUps.find((f) => f.id === job.id)?.message;
  const pages = [
    ['Report', prose(files.report)],
    ...files.documents.map((d) => [NAMES[d.name], prose(d.text)]),
    ...(message ? [['Follow-up', messagePage(message)]] : []),
    ['Job description', prose(files.description)],
  ].filter(([, content]) => content.length);
  const body = el('div', { className: 'prose' });
  const tabs = pages.map(([name, content]) => {
    const node = button(name, () => {
      page = name;
      tabs.forEach((t) => t.toggleAttribute('aria-current', t === node));
      body.replaceChildren(...content);
    });
    return node;
  });
  (tabs[pages.findIndex(([name]) => name === page)] ?? tabs[0])?.click();

  const status = el(
    'select',
    { id: `status-${job.id}` },
    state.statuses.map((s) => el('option', { value: s, textContent: capital(s), selected: s === job.status })),
  );
  status.onchange = () => act(() => api('/api/mark', { id: job.id, status: status.value }));
  const facts = [
    `${job.score}% match`,
    `checked ${day(job.date)}`,
    job.closes && `closes ${day(job.closes)}`,
    job.followUps && `followed up ${job.followUps === 1 ? 'once' : 'twice'}, last on ${day(job.followedUp)}`,
  ];
  const downloads = files.documents.map(({ name }, i) =>
    el('a', {
      href: `/api/jobs/${job.id}/${name}`,
      download: name,
      textContent: `Download ${NAMES[name].toLowerCase()}`,
      className: `button ${i ? 'outline' : ''}`,
    }),
  );
  return [
    ...panelHead(job, ...downloads, ...pageLinks(job)),
    el(
      'div',
      { className: 'progress' },
      el('label', { htmlFor: status.id }, 'Status', status),
      job.status === 'applied' && appliedField(job),
    ),
    el('p', { className: 'soft', textContent: capital(facts.filter(Boolean).join(', ')) }),
    el('div', { className: 'pages' }, tabs),
    body,
  ];
}

let shownJob = '';
async function drawPanel() {
  const item = state[tab].find((i) => i.id === selected[tab]);
  // Leave the panel alone when nothing in it changed, so reading is not interrupted.
  const key = JSON.stringify([tab, item, tab === 'jobs' && state.followUps.find((f) => f.id === item?.id)]);
  if (key === drawn) return;
  drawn = key;
  $('panel').hidden = !item;
  if (!item) return $('panel').replaceChildren();
  const content = tab === 'jobs' ? await trackedPanel(item) : foundPanel(item);
  if (drawn !== key) return; // Another job was chosen while this one was loading.
  $('panel').replaceChildren(...content.filter(Boolean));
  if (shownJob !== `${tab} ${item.id}`) $('panel').scrollTop = 0;
  shownJob = `${tab} ${item.id}`;
  drawPick();
}

function followUpRow({ id, days }) {
  const job = state.jobs.find((j) => j.id === id);
  const show = button(
    'Show message',
    () => {
      tab = 'jobs';
      stage = 'All';
      page = 'Follow-up';
      $('filter-text').value = '';
      selected.jobs = id;
      drawn = '';
      draw();
      openPanel();
    },
    'outline',
  );
  show.setAttribute('aria-label', `Show a follow-up message for ${job.title}`);
  const done = button('I followed up', () => act(() => api('/api/followed-up', { id })), 'quiet');
  done.setAttribute('aria-label', `I followed up on ${job.title}`);
  return el(
    'li',
    {},
    el('p', {}, el('strong', { textContent: job.title }), `${job.company ? ` at ${job.company}` : ''}. You applied ${days} days ago.`),
    show,
    done,
  );
}

// ---------- Activity ----------

let seenSearch;
async function refresh() {
  state = await api('/api/state');
  const isNew = state.search && state.search.time !== seenSearch;
  if (isNew) {
    // Show what was just found, not jobs left from earlier searches.
    seenSearch = state.search.time;
    active.clear();
    active.add('Latest search');
    if (tab === 'inbox') $('filter-text').value = '';
    selected.inbox = undefined;
  }
  draw();
}

/** Do something, refresh, and show what went wrong if it failed. */
async function act(work) {
  let message = '';
  try {
    await work();
  } catch (error) {
    message = error.message;
  }
  await refresh();
  if (message) problem(message);
}

async function watch() {
  const task = await api('/api/task');
  const finished = busy && !task.running;
  busy = task.running;
  searching = busy && task.name.startsWith('Searching');
  $('activity').hidden = !task.name;
  $('activity').classList.toggle('running', task.running);
  $('task').textContent = `${task.name}${task.running ? '' : task.failed ? ': finished with problems' : ': finished'}`;
  const log = task.log.join('\n');
  if ($('log').textContent !== log) {
    $('log').textContent = log;
    $('log').scrollTop = $('log').scrollHeight;
  }
  if (finished) await refresh();
  drawPick();
  if (busy) setTimeout(() => watch().catch(lost), 1500);
}
const lost = () => {
  $('problems').replaceChildren();
  problem('The dashboard has stopped. Start it again in the terminal with: npx tsx index.ts web');
};

/** Start a longer task and show its progress. */
const run = (path, data) =>
  act(async () => {
    await api(path, data);
    $('activity-details').open = true;
    closePanel();
    scrollTo({ top: 0 });
    await watch();
  });

// Choosing a job that is marked as unsuitable is deliberate, so it is processed anyway.
const writeDocuments = (ids) =>
  run('/api/process', { ids, force: state.inbox.some((i) => ids.includes(i.id) && Boolean(i.check.problem)) });

// ---------- Actions ----------

for (const name of ['inbox', 'jobs']) {
  $(`tab-${name}`).onclick = () => {
    tab = name;
    $('filter-text').value = '';
    draw();
  };
}
$('filter-text').oninput = () => draw(true);
$('sort').onchange = () => draw();
$('pick-clear').onclick = () => {
  picked.clear();
  draw();
};
$('pick-go').onclick = () => writeDocuments([...picked]);
$('add-close').onclick = () => $('add').close();
$('add-open').onclick = () => {
  $('add-error').textContent = '';
  $('add').showModal();
};
document.onkeydown = (event) => {
  if (event.key === 'Escape') closePanel();
};

const FIELDS = ['role', 'location', 'skills'];
for (const id of FIELDS) $(id).value = localStorage.getItem(id) ?? '';
$('search').onsubmit = (event) => {
  event.preventDefault();
  const query = Object.fromEntries(FIELDS.map((id) => [id, $(id).value]));
  for (const id of FIELDS) localStorage.setItem(id, query[id]);
  tab = 'inbox';
  run('/api/search', query);
};
$('add-form').onsubmit = async (event) => {
  event.preventDefault();
  const form = event.target;
  try {
    await api('/api/add', Object.fromEntries(new FormData(form)));
    form.reset();
    $('add').close();
    tab = 'inbox';
    await refresh();
  } catch (error) {
    $('add-error').textContent = error.message;
  }
};
// A page left open for days should still show new reminders.
document.onvisibilitychange = () => {
  if (!document.hidden && !busy) refresh().catch(lost);
};

refresh().then(watch).catch(lost);
