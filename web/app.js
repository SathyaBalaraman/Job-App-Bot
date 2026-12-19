const $ = (id) => document.getElementById(id);

/** Build an element. Job text comes from other websites, so it is only ever added as text, never as HTML. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.flat().filter((c) => c !== undefined && c !== null && c !== ''));
  return node;
}

async function api(path, data) {
  const response = await fetch(
    path,
    data && { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Job-Bot': '1' }, body: JSON.stringify(data) },
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

let state = { inbox: [], jobs: [], problems: {}, statuses: [] };
let tab = 'inbox';
let busy = false;
const picked = new Set();

const problem = (text) => $('problems').append(el('p', { textContent: text }));
const isLink = (url) => /^https?:\/\//.test(url ?? '');
const jobLink = (url) => isLink(url) && el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open the job page' });
const capital = (text) => text[0].toUpperCase() + text.slice(1);
const day = (iso) =>
  new Date(`${iso}T00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

// ---------- Lists ----------

function inboxRow({ id, title, company, location, partial, direct, check, ...job }) {
  const total = check.has.length + check.lacks.length;
  const tick = el('input', { type: 'checkbox', id: `pick-${id}`, checked: picked.has(id) });
  tick.setAttribute('aria-label', `Choose ${title}`);
  tick.onchange = () => {
    if (tick.checked) picked.add(id);
    else picked.delete(id);
    drawPick();
  };
  const open = el('button', { className: 'title', textContent: title });
  open.onclick = () => showFound({ title, company, location, ...job });
  const remove = el('button', { className: 'plain', textContent: 'Not for me' });
  remove.setAttribute('aria-label', `Remove ${title} from the list`);
  remove.onclick = () => act(async () => {
    await api('/api/dismiss', { id });
    picked.delete(id);
  });
  const fill = el('i');
  fill.style.width = `${total ? (100 * check.has.length) / total : 0}%`;
  return el(
    'li',
    { className: `job${check.problem ? ' off' : ''}` },
    el('span', { className: 'tick' }, tick),
    el(
      'div',
      {},
      open,
      el('p', { className: 'where', textContent: [company, location].filter(Boolean).join(', ') }),
      el(
        'div',
        { className: 'facts' },
        total ? el('span', { className: 'meter' }, fill) : '',
        el('span', { textContent: total ? `${check.has.length} of ${total} skills` : 'No skills named' }),
        check.years ? el('span', { textContent: `Asks for ${check.years}+ years` }) : '',
        check.closes ? el('span', { textContent: `Closes ${day(check.closes)}` }) : '',
        direct ? el('span', { textContent: 'Direct from the company' }) : '',
        partial ? el('span', { textContent: 'Short description only' }) : '',
        check.problem ? el('span', { className: 'warn', textContent: capital(check.problem) }) : '',
      ),
      check.lacks.length ? el('p', { className: 'where', textContent: `Not on your resume: ${check.lacks.join(', ')}` }) : '',
    ),
    remove,
  );
}

function jobRow(job) {
  const open = el('button', { className: 'title', textContent: job.title });
  open.onclick = () => showDone(job);
  const status = el(
    'select',
    { id: `status-${job.id}` },
    state.statuses.map((s) => el('option', { value: s, textContent: capital(s), selected: s === job.status })),
  );
  status.onchange = () => act(() => api('/api/mark', { id: job.id, status: status.value }));
  return el(
    'li',
    { className: 'job tracked' },
    el('span', { className: 'score', textContent: `${job.score}%` }),
    el(
      'div',
      {},
      open,
      el('p', { className: 'where', textContent: job.company }),
      el(
        'div',
        { className: 'facts' },
        el('span', { textContent: `Checked ${day(job.date)}` }),
        job.closes ? el('span', { className: job.status === 'ready' ? 'warn' : '', textContent: `Closes ${day(job.closes)}` }) : '',
      ),
    ),
    el('label', { htmlFor: status.id }, 'Status', status),
  );
}

const ORDER = ['interview', 'ready', 'applied', 'offer', 'skipped', 'rejected', 'closed'];

function draw() {
  const { inbox, jobs, problems, model } = state;
  const hidden = inbox.filter((i) => i.check.problem);
  const shown = $('show-hidden').checked ? inbox : inbox.filter((i) => !i.check.problem);
  const count = (...statuses) => jobs.filter((j) => statuses.includes(j.status)).length;

  $('model').textContent = model ? `Writing with ${model.replace('models/', '')}` : '';
  $('funnel').replaceChildren(
    ...[
      ['Found', inbox.length - hidden.length],
      ['Ready', count('ready')],
      ['Applied', count('applied')],
      ['Interview', count('interview')],
      ['Offer', count('offer')],
    ].map(([name, n]) => el('div', {}, el('strong', { textContent: n }), el('span', { textContent: name }))),
  );
  $('problems').replaceChildren();
  Object.values(problems).filter(Boolean).forEach(problem);

  $('tab-inbox').textContent = `Found jobs (${inbox.length - hidden.length})`;
  $('tab-jobs').textContent = `My applications (${jobs.length})`;
  for (const name of ['inbox', 'jobs']) {
    $(name).hidden = tab !== name;
    $(`tab-${name}`).toggleAttribute('aria-current', tab === name);
  }
  $('inbox-note').textContent = shown.length ? 'Best skill match first. Tick the jobs you want documents for.' : '';
  $('hidden-label').textContent = `Show ${hidden.length} unsuitable`;
  $('show-hidden').parentElement.hidden = !hidden.length;
  $('inbox-list').replaceChildren(
    ...(shown.length
      ? shown.map(inboxRow)
      : [el('li', { className: 'empty', textContent: 'No jobs are waiting. Search for a role above, or add a job you found yourself.' })]),
  );
  const sorted = [...jobs].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || b.score - a.score);
  $('jobs-list').replaceChildren(
    ...(sorted.length
      ? sorted.map(jobRow)
      : [el('li', { className: 'empty', textContent: 'Nothing here yet. Choose a found job and write its documents.' })]),
  );
  drawPick();
}

function drawPick() {
  for (const id of picked) if (!state.inbox.some((i) => i.id === id)) picked.delete(id);
  $('pick').hidden = !picked.size || tab !== 'inbox';
  $('pick-text').textContent = `${picked.size} job${picked.size === 1 ? '' : 's'} chosen. Your resume text goes to the AI model.`;
  $('pick-go').disabled = busy;
  $('search').querySelector('button').disabled = busy;
}

async function refresh() {
  state = await api('/api/state');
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

// ---------- Activity ----------

async function watch() {
  const task = await api('/api/task');
  const finished = busy && !task.running;
  busy = task.running;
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

// ---------- Details ----------

/** Show the report's simple Markdown as headings, lists and text. */
function markdown(text) {
  const inline = (line) =>
    line.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? el('strong', { textContent: part }) : part));
  return text.split('\n').flatMap((line) => {
    if (!line.trim() || /^# |^Link: /.test(line)) return [];
    if (line.startsWith('## ')) return el('h3', { textContent: line.slice(3) });
    if (line.startsWith('- ')) return el('li', {}, inline(line.slice(2)));
    return el('p', {}, inline(line));
  });
}
const plain = (text) => text.split(/\n+/).filter((l) => l.trim()).map((l) => el('p', { textContent: l }));

function showDetails({ title, company, location, url }, pages, links = []) {
  $('details-title').textContent = title;
  $('details-sub').textContent = [company, location].filter(Boolean).join(', ');
  $('details-links').replaceChildren(...[jobLink(url), ...links].filter(Boolean));
  const buttons = pages.map(([name, content]) => {
    const button = el('button', { textContent: name });
    button.onclick = () => {
      buttons.forEach((b) => b.toggleAttribute('aria-current', b === button));
      $('details-body').replaceChildren(...content);
    };
    return button;
  });
  $('details-tabs').replaceChildren(...(pages.length > 1 ? buttons : []));
  buttons[0].click();
  if (!$('details').open) $('details').showModal();
  $('details').scrollTop = 0;
}

const showFound = (job) => showDetails(job, [['Description', plain(job.description)]]);

const NAMES = { 'resume.docx': 'Resume', 'cover-letter.docx': 'Cover letter', 'cover-letter-improved.docx': 'Improved letter' };

const showDone = (job) => act(async () => {
  const { report, description, documents } = await api(`/api/jobs/${job.id}`);
  showDetails(
    job,
    [
      ['Report', markdown(report)],
      ...documents.map((d) => [NAMES[d.name], plain(d.text)]),
      ['Description', plain(description)],
    ],
    documents.map((d) =>
      el('a', { href: `/api/jobs/${job.id}/${d.name}`, download: d.name, textContent: `Download ${NAMES[d.name].toLowerCase()}` }),
    ),
  );
});

// ---------- Actions ----------

for (const name of ['inbox', 'jobs']) {
  $(`tab-${name}`).onclick = () => {
    tab = name;
    draw();
  };
}
$('show-hidden').onchange = draw;
$('details-close').onclick = () => $('details').close();
$('add-close').onclick = () => $('add').close();
$('add-open').onclick = () => {
  $('add-error').textContent = '';
  $('add').showModal();
};
$('pick-clear').onclick = () => {
  picked.clear();
  draw();
};
$('pick-go').onclick = () => act(async () => {
  const ids = [...picked];
  // Ticking a job that is marked as unsuitable is a deliberate choice.
  const force = state.inbox.some((i) => ids.includes(i.id) && i.check.problem);
  await api('/api/process', { ids, force });
  picked.clear();
  await watch();
  scrollTo({ top: 0 });
});

const FIELDS = ['role', 'location', 'skills'];
for (const id of FIELDS) $(id).value = localStorage.getItem(id) ?? '';
$('search').onsubmit = (event) => {
  event.preventDefault();
  const query = Object.fromEntries(FIELDS.map((id) => [id, $(id).value]));
  for (const id of FIELDS) localStorage.setItem(id, query[id]);
  act(async () => {
    await api('/api/search', query);
    tab = 'inbox';
    await watch();
  });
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

refresh().then(watch).catch(lost);
