// Tests for the ORFEO GPU hours (server/orfeo.js): requests for hours, the
// mentees' usernames, the monitor's reports, the levels and their pings, the
// checker's view. Same invented board as server/resources.test.js: mentor Ada
// and mentee Gino make one project, mentor Bruno another. Run with `npm run test:meet`.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

process.env.SESSION_SECRET = 'x'.repeat(40);

const db = require('./db');
const testDb = require('./test-db');
const auth = require('./auth');
const permissions = require('./permissions');
const sheets = require('./sheets');
const crm = require('./crm/crypto');
const sources = require('./crm/sources');
const records = require('./crm/records');
const menteeAuth = require('./mentee-auth');
const resources = require('./resources');
const orfeo = require('./orfeo');
const orfeoApi = require('./routes/app/orfeo');

const MONITOR = 'm'.repeat(40);
const ADA = () => crm.personKey('ada@example.org');
const GINO = () => crm.personKey('gino@example.org');
const BRUNO = () => crm.personKey('bruno@example.org');
const OTHER_MENTEE = () => crm.personKey('someone@example.org');

beforeEach(async () => {
  await testDb.fresh();
  process.env.CRM_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString('base64');
  process.env.CRM_KEY_SECRET = 'a-crm-secret-of-at-least-thirty-two-characters';
  process.env.CRM_SHEETS_FAKE = '1';
  process.env.DISCORD_ROLE_MENTEE = 'r-mentee';
  process.env.DISCORD_ROLE_MENTOR = 'r-mentor';
  delete process.env.MEET_DEV_LOGIN;
  delete process.env.DISCORD_BOT_TOKEN_AIS_TEAM_AREA;
  delete process.env.DISCORD_GUILD_ID;
  process.env.ORFEO_MONITOR_TOKEN = MONITOR;
  sheets.setForTests();
  permissions.setFetch(() => {
    throw new Error('no network in tests');
  });
  const { rows } = await db.query(
    `update app_users set last_login_at = now() where kind = 'admin' returning *`
  );
  const admin = { id: rows[0].id, kind: 'admin', name: rows[0].name };
  for (const id of sources.SHEET_SOURCES) await records.importSource(admin, id);
  await db.query(
    `insert into crm_matches (mentor_key, mentee_key, track) values ($1, $2, 'projects')`,
    [ADA(), GINO()]
  );
  await db.query(
    `insert into crm_matches (mentor_key, mentee_key, track) values ($1, $2, 'projects')`,
    [BRUNO(), OTHER_MENTEE()]
  );
  // On for these tests: off by default (see the test on hiding it).
  await db.query(
    `insert into app_settings (key, value) values ('orfeo', '{"visible": true}'::jsonb)
     on conflict (key) do update set value = app_settings.value || excluded.value`
  );
  // A GPU pool to approve GPU budgets from (none by default: see its own test).
  await db.query(
    `insert into app_settings (key, value) values ('resources', '{"gpuPoolCents": 500000}'::jsonb)
     on conflict (key) do update set value = app_settings.value || excluded.value`
  );
});

/** Someone signed in on /mentee/, as requireMentee gives them. */
async function signIn(name, email, roles) {
  const row = await menteeAuth.upsert({ discordId: `d-${name}`, name, email, roles });
  return menteeAuth.requireMentee({
    headers: { cookie: `${menteeAuth.COOKIE}=${menteeAuth.makeSession(row.id, 0)}` },
  });
}
const gino = () => signIn('Gino', 'gino@example.org', ['r-mentee']);
const ada = () => signIn('Ada', 'ada@example.org', ['r-mentor']);

async function direttivo(name = 'Dora') {
  await permissions.saveRolePermissions([
    { roleId: 'r-dir', roleName: 'Direttivo', permissions: ['resources_admin'] },
  ]);
  return auth.upsertDiscordUser({ discordId: `app-${name}`, name, roles: ['r-dir'] });
}

async function rejects(promise, status) {
  await assert.rejects(promise, (err) => err.status === status);
}

async function call(api, { method = 'GET', url, cookie, token, body } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  if (token) headers.authorization = `Bearer ${token}`;
  const res = {
    statusCode: 200,
    headers: {},
    setHeader(k, v) {
      this.headers[k] = v;
    },
    end(text) {
      try {
        this.body = text ? JSON.parse(text) : null;
      } catch {
        this.body = text;
      }
    },
  };
  await api({ method, url, headers, body, socket: {} }, res);
  return res;
}

function job(extra = {}) {
  return {
    jobId: '1001',
    user: 'gino_o',
    partition: 'H100',
    allocTres: 'billing=16,cpu=16,gres/gpu:h100=2,gres/gpu=2,mem=120G,node=1',
    reqTres: 'billing=16,cpu=16,gres/gpu:h100=2,gres/gpu=2,mem=120G,node=1',
    elapsed: '3600',
    timelimit: '120',
    state: 'RUNNING',
    submit: '2026-12-18T09:00:00',
    start: '2026-12-18T09:00:00',
    end: 'Unknown',
    qos: 'normal',
    ...extra,
  };
}

/** Gino installs the checker on ORFEO as gino_o. Returns the checker's token. */
async function ginoOnOrfeo() {
  const g = await gino();
  const token = (await resources.orfeoToken(g, {})).orfeoToken;
  const res = await call(orfeoApi, {
    method: 'POST',
    url: '/api/app/orfeo?action=hello',
    token,
    body: { username: 'gino_o', version: '1' },
  });
  assert.equal(res.statusCode, 200);
  return token;
}

/** Budget for this many H100 hours (€2.50 each) for Ada's project, approved by Ada and the direttivo. */
async function grantHours(dora, hours) {
  const g = await gino();
  const a = await ada();
  const view = await resources.createRequest(g, {
    project: ADA(),
    category: 'orfeo',
    amount: String(hours * 2.5),
    reason: 'Fine-tuning runs',
  });
  const id = view.projects[0].requests[0].id;
  await resources.mentorDecide(a, id, { approve: true });
  await resources.boardDecide(dora, id, { approve: true });
  return id;
}

test('sacct lines: GPUs and their kind, array tasks, times, nothing else kept', () => {
  assert.deepEqual(orfeo.parseTres('cpu=16,gres/gpu:h100=2,gres/gpu=2,mem=120G'), {
    cpus: 16,
    gpus: 2,
    gpuType: 'h100',
  });
  assert.equal(orfeo.taskCount('123_[1-10%2]'), 10);
  assert.equal(orfeo.taskCount('123_[1,3,5-7]'), 5);
  assert.equal(orfeo.taskCount('123_4'), 1);
  const j = orfeo.parseJob(job({ jobId: '77_[1-4]', state: 'PENDING', allocTres: '' }));
  assert.equal(j.gpus, 8);
  assert.equal(j.gpuType, 'h100');
  assert.equal(j.limit, 7200);
  // The kind from the partition when the TRES do not say it.
  assert.equal(
    orfeo.parseJob(job({ partition: 'GPU', allocTres: 'cpu=4,gres/gpu=1' })).gpuType,
    'v100'
  );
  assert.equal(orfeo.parseJob(job({ state: 'CANCELLED by 123' })).state, 'CANCELLED');
  assert.equal(orfeo.parseJob(job({ jobId: '1; rm -rf' })), null);
  assert.equal(orfeo.parseJob(job({ state: 'WHATEVER' })), null);
  assert.equal(orfeo.parseJob(job({ user: 'Not A User' })), null);
});

test('levels: idle, ok, warn, risk, over, unapproved', () => {
  const L = (approved, used, reserved = 0) =>
    orfeo.levelOf({ approvedCents: approved, usedCents: used, reservedCents: reserved }, 80);
  assert.equal(L(0, 0), 'idle');
  assert.equal(L(10, 2), 'ok');
  assert.equal(L(10, 8), 'warn');
  assert.equal(L(10, 5, 6), 'risk');
  assert.equal(L(10, 11), 'over');
  assert.equal(L(0, 1), 'unapproved');
});

test('a request for ORFEO is a budget in euros that any GPU spends at its price', async () => {
  const dora = await direttivo();
  await resources.orfeoBoard(dora, 'orfeo-settings', {
    prices: { v100: '0.5', a100: '1.2', h100: '3' },
    account: 'ais4i',
    warnPct: 80,
  });
  const g = await gino();
  await rejects(
    resources.createRequest(g, { project: ADA(), category: 'orfeo', amount: '-2', reason: 'x' }),
    400
  );
  const view = await resources.createRequest(g, {
    project: ADA(),
    category: 'orfeo',
    amount: '€60',
    reason: 'Fine-tuning runs',
  });
  const r = view.projects[0].requests[0];
  assert.equal(r.amount, 6000);
  assert.equal(r.title, 'GPU budget on the Compute Cluster');
  assert.equal(r.needsBoard, true);
  assert.equal(view.orfeo.account, 'ais4i');
  assert.equal(view.orfeo.prices.h100, 300);
  const u = view.projects[0].orfeo;
  assert.equal(u.askedCents, 6000);
  assert.equal(u.approvedCents, 0);

  await resources.mentorDecide(await ada(), r.id, { approve: true });
  await resources.boardDecide(dora, r.id, { approve: true });
  const p = (await resources.menteeView(g)).projects[0].orfeo;
  // €60 buys 120 h of V100, 50 h of A100 or 20 h of H100.
  assert.equal(p.kinds.v100.hoursFree, 120);
  assert.equal(p.kinds.a100.hoursFree, 50);
  assert.equal(p.kinds.h100.hoursFree, 20);
});

test('one budget per project, and who of its mentees used what', async () => {
  const dora = await direttivo();
  await resources.orfeoBoard(dora, 'orfeo-settings', {
    prices: { v100: '0.5', a100: '1.2', h100: '2.5' },
    warnPct: 80,
  });
  // Elena joins Ada's project: one budget for Gino and her.
  await db.query(
    `insert into crm_matches (mentor_key, mentee_key, track) values ($1, $2, 'projects')`,
    [ADA(), crm.personKey('elena@example.org')]
  );
  const elena = await signIn('Elena', 'elena@example.org', ['r-mentee']);
  await grantHours(dora, 40);
  const ginoToken = await ginoOnOrfeo();
  const elenaToken = (await resources.orfeoToken(elena, {})).orfeoToken;
  await call(orfeoApi, {
    method: 'POST',
    url: '/api/app/orfeo?action=hello',
    token: elenaToken,
    body: { username: 'elena_o' },
  });
  await call(orfeoApi, {
    method: 'POST',
    url: '/api/app/orfeo?action=ingest',
    token: MONITOR,
    body: {
      jobs: [
        job(),
        job({
          jobId: '1002',
          user: 'elena_o',
          partition: 'GPU',
          state: 'COMPLETED',
          allocTres: 'cpu=4,gres/gpu:v100=1,gres/gpu=1',
          elapsed: '7200',
        }),
      ],
    },
  });
  // Both see the same project, and the same budget.
  const g = (await resources.menteeView(await gino())).projects[0];
  const e = (await resources.menteeView(elena)).projects[0];
  assert.equal(g.id, e.id);
  assert.equal(g.orfeo.approvedCents, e.orfeo.approvedCents);
  // Gino: 2 H100 for an hour, €5. Elena: one V100 for two hours, €1.
  const people = Object.fromEntries(g.orfeo.people.map((p) => [p.username, p]));
  assert.equal(people.gino_o.usedCents, 500);
  assert.equal(people.gino_o.hours.h100, 2);
  assert.equal(people.gino_o.running, 1);
  assert.equal(people.elena_o.usedCents, 100);
  assert.equal(people.elena_o.name, 'Elena');
  assert.equal(g.orfeo.usedCents, 600);
  // The GPU budget Gino asked for is his; the expenses are counted the same way.
  // On the page: one row a person, by their name on the board.
  assert.equal(g.byPerson.length, 2);
  const gb = g.byPerson.find((p) => p.name === g.mentees[0]);
  assert.equal(gb.gpu, 10000);
  assert.equal(gb.cluster.usedCents, 500);
  assert.deepEqual(gb.cluster.usernames, ['gino_o']);
  const eb = g.byPerson.find((p) => p !== gb);
  assert.equal(eb.cluster.usedCents, 100);
  assert.equal(eb.cluster.hours.v100, 2);
  // The checker shows Gino his own share.
  const res = await call(orfeoApi, { url: '/api/app/orfeo?view=me', token: ginoToken });
  assert.equal(res.body.myUsedCents, 500);
  assert.equal(res.body.usedCents, 600);
});

test('installing the checker tells us the username: watched from then, one per mentee', async () => {
  const dora = await direttivo();
  const g = await gino();
  let view = await resources.menteeView(g);
  assert.equal(view.orfeo.mine.account, null);
  assert.equal(view.orfeo.mine.hasToken, false);
  // A mentor of no project as mentee gets no token.
  await rejects(resources.orfeoToken(await ada(), {}), 403);

  view = await resources.orfeoToken(g, {});
  const token = view.orfeoToken;
  assert.ok(token.length > 20);
  assert.equal(view.orfeo.mine.hasToken, true);
  assert.deepEqual((await orfeo.pool()).usernames, []);

  // Before hello the checker knows the project, not the username.
  let res = await call(orfeoApi, { url: '/api/app/orfeo?view=me', token });
  assert.equal(res.body.confirmed, false);
  res = await call(orfeoApi, {
    method: 'POST',
    url: '/api/app/orfeo?action=hello',
    token,
    body: { username: 'Bad Name!' },
  });
  assert.equal(res.statusCode, 400);
  res = await call(orfeoApi, {
    method: 'POST',
    url: '/api/app/orfeo?action=hello',
    token,
    body: { username: 'gino_o', version: '1' },
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual((await orfeo.pool()).usernames, ['gino_o']);
  view = await resources.menteeView(g);
  assert.equal(view.orfeo.mine.account.username, 'gino_o');
  assert.ok(view.orfeo.mine.account.installedAt);
  const board = await resources.boardView(dora);
  assert.equal(board.orfeo.accounts[0].username, 'gino_o');
  assert.equal(board.orfeo.accounts[0].version, '1');

  // Another username replaces it; someone else's is refused.
  res = await call(orfeoApi, {
    method: 'POST',
    url: '/api/app/orfeo?action=hello',
    token,
    body: { username: 'gino_new' },
  });
  assert.deepEqual((await orfeo.pool()).usernames, ['gino_new']);
  const other = await signIn('Ugo', 'someone@example.org', ['r-mentee']);
  const otherToken = (await resources.orfeoToken(other, {})).orfeoToken;
  res = await call(orfeoApi, {
    method: 'POST',
    url: '/api/app/orfeo?action=hello',
    token: otherToken,
    body: { username: 'gino_new' },
  });
  assert.equal(res.statusCode, 409);

  // The direttivo stops watching it.
  await resources.orfeoBoard(dora, 'orfeo-account', { username: 'gino_new', status: 'removed' });
  assert.deepEqual((await orfeo.pool()).usernames, []);
});

test('hidden, ORFEO is nowhere on /mentee/; the direttivo turns it on', async () => {
  const dora = await direttivo();
  await resources.orfeoBoard(dora, 'orfeo-visible', { on: false });
  const g = await gino();
  let view = await resources.menteeView(g);
  assert.equal(view.orfeo, null);
  assert.equal(view.projects[0].orfeo, null);
  assert.ok(!view.categories.some((c) => c.key === 'orfeo'));
  assert.ok(!view.services.some((sv) => sv.key === 'ais4i_email'));
  await rejects(
    resources.createRequest(g, { project: ADA(), category: 'orfeo', amount: '10', reason: 'x' }),
    400
  );
  assert.equal((await resources.preview(dora, ADA())).orfeo, null);
  // The direttivo still sees it all.
  assert.equal((await resources.boardView(dora)).orfeo.visible, false);
  await resources.orfeoBoard(dora, 'orfeo-visible', { on: true });
  view = await resources.menteeView(g);
  assert.ok(view.orfeo && view.orfeo.visible);
  assert.ok(view.services.some((sv) => sv.key === 'ais4i_email'));
});

test('the association’s email is a service mentees ask for', async () => {
  const g = await gino();
  const view = await resources.menteeView(g);
  const email = view.services.find((sv) => sv.key === 'ais4i_email');
  assert.ok(email && email.access);
});

test('the monitor’s report: stored for watched usernames only, then the levels', async () => {
  const dora = await direttivo();
  await ginoOnOrfeo();
  await grantHours(dora, 10);
  let out = await resources.orfeoIngest({
    jobs: [job(), job({ jobId: '1002', user: 'stranger' })],
  });
  assert.deepEqual([out.stored, out.ignored], [1, 1]);
  let p = (await resources.boardView(dora)).projects.find((x) => x.id === ADA());
  // 2 GPUs × 1 h used; 2 × (2 h − 1 h) still reserved.
  assert.equal(p.orfeo.approvedCents, 2500);
  assert.equal(p.orfeo.kinds.h100.used, 2);
  assert.equal(p.orfeo.usedCents, 500);
  assert.equal(p.orfeo.kinds.h100.hoursFree, 6);
  assert.equal(p.orfeo.kinds.h100.reserved, 2);
  assert.equal(p.orfeo.level, 'ok');
  assert.equal(p.orfeo.running, 1);

  // A second report updates the job: 6 h on 2 GPUs is over the 10 approved.
  out = await resources.orfeoIngest({
    jobs: [job({ elapsed: String(6 * 3600), timelimit: '600' })],
  });
  assert.equal(out.stored, 1);
  p = (await resources.boardView(dora)).projects.find((x) => x.id === ADA());
  assert.equal(p.orfeo.kinds.h100.used, 12);
  assert.equal(p.orfeo.level, 'over');
  const board = await resources.boardView(dora);
  assert.ok(board.orfeo.alerts.some((a) => a.kind === 'over'));
  assert.ok(board.orfeo.lastSync);
});

test('each level pings once per amount approved', async () => {
  const dora = await direttivo();
  await ginoOnOrfeo();
  await grantHours(dora, 10);
  const report = {
    jobs: [job({ elapsed: String(5 * 3600), state: 'COMPLETED', timelimit: '600' })],
  };
  await resources.orfeoIngest(report);
  await resources.orfeoIngest(report);
  const count = async (kind) =>
    Number(
      (await db.query(`select count(*) from orfeo_alerts where kind = $1`, [kind])).rows[0].count
    );
  assert.equal(await count('over'), 0);
  assert.equal(await count('warn'), 1); // 10 of 10
  // More hours approved: a new mark, so the next level pings again.
  await grantHours(dora, 2);
  await resources.orfeoIngest({
    jobs: [job({ elapsed: String(7 * 3600), state: 'COMPLETED', timelimit: '600' })],
  });
  assert.equal(await count('over'), 1);
});

test('a GPU job the checker did not declare is pinged once; a declared one is not', async () => {
  const dora = await direttivo();
  const token = await ginoOnOrfeo();
  await grantHours(dora, 100);
  let res = await call(orfeoApi, {
    method: 'POST',
    url: '/api/app/orfeo?action=declare',
    token,
    body: { jobId: '2001', gpuType: 'h100', gpus: 1, minutes: 60 },
  });
  assert.equal(res.statusCode, 200);
  const old = '2026-12-01T09:00:00';
  const report = {
    jobs: [
      job({ jobId: '2001', submit: old, allocTres: 'cpu=8,gres/gpu:h100=1,gres/gpu=1' }),
      job({ jobId: '2002', submit: old, allocTres: 'cpu=8,gres/gpu:h100=1,gres/gpu=1' }),
      job({ jobId: '2003', submit: old, partition: 'EPYC', allocTres: 'cpu=8,mem=8G' }),
    ],
  };
  await resources.orfeoIngest(report);
  await resources.orfeoIngest(report);
  const { rows } = await db.query(`select mark from orfeo_alerts where kind = 'undeclared'`);
  assert.deepEqual(
    rows.map((r) => r.mark),
    ['2002']
  );
  const p = (await resources.boardView(dora)).projects.find((x) => x.id === ADA());
  assert.equal(p.orfeo.undeclared, 1);
});

test('CPU-only jobs: shown but free at cpuPrice 0, counted and pinged once it is set', async () => {
  const dora = await direttivo();
  const token = await ginoOnOrfeo();
  await grantHours(dora, 10); // €25
  const settingsBody = (cpuPrice) => ({
    prices: { v100: '0.5', a100: '1.2', h100: '2.5' },
    cpuPrice,
    warnPct: 80,
  });
  assert.equal((await orfeo.settings()).cpuPrice, 0);
  const res = await call(orfeoApi, {
    method: 'POST',
    url: '/api/app/orfeo?action=declare',
    token,
    body: { jobId: '3001', gpus: 0, cpus: 8, minutes: 120 },
  });
  assert.equal(res.statusCode, 200);
  const declared = await db.query(`select cpus from orfeo_declared where job_id = '3001'`);
  assert.equal(declared.rows[0].cpus, 8);
  const old = '2026-12-01T09:00:00';
  // 8 cores, 1 h of 2 h: 8 core-hours used, 8 more booked, each.
  const cpuJob = (jobId) =>
    job({ jobId, submit: old, partition: 'EPYC', allocTres: 'cpu=8,mem=8G' });
  const report = { jobs: [cpuJob('3001'), cpuJob('3002')] };
  await resources.orfeoIngest(report);
  const board = async () => (await resources.boardView(dora)).projects.find((x) => x.id === ADA());
  let p = (await board()).orfeo;
  assert.equal(p.cpuHours, 16);
  assert.deepEqual(
    [p.cpu.used, p.cpu.reserved, p.cpu.usedCents, p.cpu.reservedCents],
    [16, 16, 0, 0]
  );
  assert.deepEqual([p.usedCents, p.reservedCents, p.level, p.undeclared], [0, 0, 'ok', 0]);
  const undeclared = async () =>
    (await db.query(`select mark from orfeo_alerts where kind = 'undeclared'`)).rows.map(
      (r) => r.mark
    );
  assert.deepEqual(await undeclared(), []);

  // The price: checked, and an older page that leaves it out keeps it.
  await rejects(resources.orfeoBoard(dora, 'orfeo-settings', settingsBody('x')), 400);
  await rejects(resources.orfeoBoard(dora, 'orfeo-settings', settingsBody('11')), 400);
  await rejects(resources.orfeoBoard(dora, 'orfeo-settings', settingsBody('-1')), 400);
  await resources.orfeoBoard(dora, 'orfeo-settings', settingsBody('0,5'));
  assert.equal((await orfeo.settings()).cpuPrice, 50);
  await resources.orfeoBoard(dora, 'orfeo-settings', settingsBody(undefined));
  assert.equal((await orfeo.settings()).cpuPrice, 50);
  await resources.orfeoBoard(dora, 'orfeo-settings', settingsBody('1'));
  assert.equal((await orfeo.settings()).cpuPrice, 100);

  // At €1 a core-hour: €16 used, €16 booked, of €25: the jobs may go over.
  await resources.orfeoIngest(report);
  p = (await board()).orfeo;
  assert.deepEqual([p.cpu.usedCents, p.cpu.reservedCents], [1600, 1600]);
  assert.deepEqual([p.usedCents, p.reservedCents, p.level], [1600, 1600, 'risk']);
  assert.equal(p.undeclared, 1);
  assert.equal(p.people.find((x) => x.username === 'gino_o').usedCents, 1600);
  // The undeclared CPU job is pinged; the declared one is not.
  assert.deepEqual(await undeclared(), ['3002']);
  const me = await call(orfeoApi, { url: '/api/app/orfeo?view=me', token });
  assert.equal(me.body.cpuPrice, 100);
  assert.equal(me.body.cpu.usedCents, 1600);
  assert.equal(me.body.myUsedCents, 1600);
  // The guide's price table has the CPU core.
  const g = await gino();
  const page = (await resources.clusterGuide(g, 'gpus-and-prices', '')).page.html;
  assert.match(page, /CPU core<\/th>.*€1\.00/);

  // Back to 0: CPU time is not counted again.
  await resources.orfeoBoard(dora, 'orfeo-settings', settingsBody('0'));
  p = (await board()).orfeo;
  assert.deepEqual([p.usedCents, p.level, p.undeclared], [0, 'ok', 0]);
  assert.match(
    (await resources.clusterGuide(g, 'gpus-and-prices', '')).page.html,
    /CPU time .* is not counted/
  );
});

test('the monitor’s door needs its token; the checker’s needs the mentee’s', async () => {
  const token = await ginoOnOrfeo();
  let res = await call(orfeoApi, { url: '/api/app/orfeo?view=pool' });
  assert.equal(res.statusCode, 401);
  res = await call(orfeoApi, { url: '/api/app/orfeo?view=pool', token: 'x'.repeat(40) });
  assert.equal(res.statusCode, 401);
  res = await call(orfeoApi, { url: '/api/app/orfeo?view=pool', token: MONITOR });
  assert.deepEqual(res.body.usernames, ['gino_o']);
  res = await call(orfeoApi, {
    method: 'POST',
    url: '/api/app/orfeo?action=ingest',
    token,
    body: { jobs: [] },
  });
  assert.equal(res.statusCode, 401); // a mentee's token is not the monitor's
  res = await call(orfeoApi, {
    method: 'POST',
    url: '/api/app/orfeo?action=ingest',
    token: MONITOR,
    body: { jobs: [job()] },
  });
  assert.equal(res.body.stored, 1);

  res = await call(orfeoApi, { url: '/api/app/orfeo?view=me', token });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.username, 'gino_o');
  assert.equal(res.body.confirmed, true);
  assert.equal(res.body.kinds.h100.used, 2);
  res = await call(orfeoApi, { url: '/api/app/orfeo?view=me', token: MONITOR });
  assert.equal(res.statusCode, 401);

  // A new token: the old one stops working.
  const g = await gino();
  const fresh = (await resources.orfeoToken(g, {})).orfeoToken;
  res = await call(orfeoApi, { url: '/api/app/orfeo?view=me', token });
  assert.equal(res.statusCode, 401);
  res = await call(orfeoApi, { url: '/api/app/orfeo?view=me', token: fresh });
  assert.equal(res.statusCode, 200);

  delete process.env.ORFEO_MONITOR_TOKEN;
  res = await call(orfeoApi, { url: '/api/app/orfeo?view=pool', token: MONITOR });
  assert.equal(res.statusCode, 503);
});

test('the direttivo’s ORFEO actions need its key; a ping needs someone to tell', async () => {
  const outsider = await auth.upsertDiscordUser({ discordId: 'app-o', name: 'O', roles: [] });
  await rejects(
    resources.orfeoBoard(outsider, 'orfeo-settings', {
      prices: { v100: 1, a100: 1, h100: 1 },
      warnPct: 80,
    }),
    403
  );
  const dora = await direttivo();
  await rejects(
    resources.orfeoBoard(dora, 'orfeo-settings', {
      prices: { v100: 'x', a100: 1, h100: 1 },
      warnPct: 80,
    }),
    400
  );
  await rejects(resources.orfeoBoard(dora, 'orfeo-ping', { project: ADA() }), 409);
  let board = await resources.orfeoBoard(dora, 'orfeo-watch', { on: true });
  assert.equal(board.orfeo.watching, true);
  board = await resources.orfeoBoard(dora, 'orfeo-watch', { on: false });
  assert.equal(board.orfeo.watching, false);
});

test('the Compute Cluster guide: for /mentee/ while shown, always for the direttivo', async () => {
  const dora = await direttivo();
  const g = await gino();
  const page = await resources.clusterGuide(g, 'gpus-and-prices', 'https://www.ais4i.it');
  assert.equal(page.page.slug, 'gpus-and-prices');
  // The pages and their order are cluster-guide.js's (PAGES).
  const { PAGES } = require('./cluster-guide');
  assert.equal(page.pages.length, PAGES.length);
  assert.equal(page.prev.slug, PAGES[PAGES.indexOf('gpus-and-prices') - 1]);
  // The prices come from the settings, the table from the server.
  assert.match(page.page.html, /<table class="cg-table">/);
  assert.match(page.page.html, /€2\.50/);
  // An unknown page is the first one; nothing outside the list is read.
  assert.equal((await resources.clusterGuide(g, '../schema', '')).page.slug, 'what-it-is');
  // Links to other pages stay inside /mentee/; nothing else is let through.
  const help = (await resources.clusterGuide(g, 'help', '')).page.html;
  assert.match(help, /href="#guide\/account"/);
  assert.doesNotMatch(help, /<script/);

  await resources.orfeoBoard(dora, 'orfeo-visible', { on: false });
  await rejects(resources.clusterGuide(g, '', ''), 404);
  assert.equal((await resources.clusterGuideBoard(dora, '', '')).page.slug, 'what-it-is');
});

test('the guide escapes what it does not know', () => {
  const guideLib = require('./cluster-guide');
  const out = guideLib.render(
    '# T\n\n<b>x</b> [a](javascript:alert(1)) [b](https://x.org) `<i>`\n\n> note **bold**',
    { gpus: [], prices: {} }
  );
  assert.equal(out.title, 'T');
  assert.doesNotMatch(out.html, /<b>|javascript:|<i>/);
  assert.match(out.html, /<a href="https:\/\/x\.org" target="_blank" rel="noopener">b<\/a>/);
  assert.match(out.html, /<aside class="cg-note"><p>note <strong>bold<\/strong><\/p><\/aside>/);
});

test('time polls on /mentee/: a mentee makes one, reads the answers, chooses the time', async () => {
  const menteePolls = require('./mentee-polls');
  const polls = require('./polls');
  const g = await gino();
  assert.deepEqual((await menteePolls.list(g)).polls, []);
  const slots = ['2027-01-11T09:00:00.000Z', '2027-01-11T14:00:00.000Z'];
  const p = await menteePolls.create(g, {
    title: 'Check-in',
    durationMinutes: 30,
    timezone: 'Europe/Rome',
    slots,
    inviteOnly: true,
  });
  assert.equal(p.title, 'Check-in');
  assert.equal(p.slots.length, 2);
  // Never invite-only from here: no emails go out from /mentee/.
  const { rows } = await db.query('select invite_only, owner_id from polls where id = $1', [p.id]);
  assert.equal(rows[0].invite_only, false);
  // The owner is an app user with no roles, made for Gino.
  const owner = await db.query('select kind, roles from app_users where id = $1', [
    rows[0].owner_id,
  ]);
  assert.equal(owner.rows[0].kind, 'discord');
  assert.deepEqual(owner.rows[0].roles, []);

  await polls.submitResponse(p.token, {
    name: 'Ada',
    email: 'ada@example.org',
    votes: { [p.slots[1].id]: 2 },
  });
  let seen = await menteePolls.get(g, p.id);
  assert.equal(seen.responses.length, 1);
  assert.equal(seen.responses[0].email, undefined);
  assert.equal(seen.slots[1].yes, 1);

  seen = await menteePolls.change(g, p.id, { slotId: p.slots[1].id });
  assert.equal(seen.status, 'scheduled');
  assert.equal(seen.finalSlotId, p.slots[1].id);
  // Someone else's poll is not found.
  await rejects(menteePolls.get(await ada(), p.id), 404);
  assert.equal((await menteePolls.list(g)).polls.length, 1);
  assert.deepEqual((await menteePolls.remove(g, p.id)).polls, []);
});

test('the GPU pool: set apart from the total, given to projects straight or by requests', async () => {
  const dora = await direttivo();
  // Nothing in the pool: a GPU request cannot be approved.
  await resources.setTotal(dora, { total: '7500', gpuPool: '0' });
  const g = await gino();
  const a = await ada();
  const view = await resources.createRequest(g, {
    project: ADA(),
    category: 'orfeo',
    amount: '100',
    reason: 'Runs',
  });
  const id = view.projects[0].requests[0].id;
  await resources.mentorDecide(a, id, { approve: true });
  await rejects(resources.boardDecide(dora, id, { approve: true }), 409);
  // The pool is part of the total.
  await rejects(resources.setTotal(dora, { total: '1000', gpuPool: '2000' }), 400);
  await resources.setTotal(dora, { gpuPool: '300' });
  await resources.boardDecide(dora, id, { approve: true });
  // Given straight: no more than what is left (€200).
  await rejects(resources.setGpu(dora, ADA(), { gpu: '250' }), 409);
  let board = await resources.setGpu(dora, ADA(), { gpu: '150' });
  assert.equal(board.budget.gpuPool, 30000);
  assert.equal(board.budget.gpu, 25000);
  assert.equal(board.budget.gpuLeft, 5000);
  // Total 7500 minus the pool: the GPU budgets never touch the rest.
  assert.equal(board.budget.left, 750000 - 30000);
  const p = board.projects.find((x) => x.id === ADA());
  assert.equal(p.orfeo.approvedCents, 25000);
  assert.equal(p.orfeo.givenCents, 15000);
  // One account for the mentees: GPU time, asked or given, is part of the project's budget.
  assert.equal(p.totals.approved, 25000);
  assert.equal(p.totals.left, 50000 - 25000);
  // Given beyond what the project's budget has free: refused.
  await rejects(resources.setGpu(dora, ADA(), { gpu: '400' }), 409);
  // The default budget of every project, from Settings; a cap set apart stays.
  await resources.setCap(dora, BRUNO(), { cap: '50' });
  board = await resources.setTotal(dora, { defaultCap: '800' });
  assert.equal(board.defaultCap, 80000);
  assert.equal(board.projects.find((x) => x.id === ADA()).totals.cap, 80000);
  assert.equal(board.projects.find((x) => x.id === BRUNO()).totals.cap, 5000);
  // The pool cannot go under what the projects have.
  await rejects(resources.setTotal(dora, { gpuPool: '200' }), 409);
  // Taken back: zero.
  board = await resources.setGpu(dora, ADA(), { gpu: '0' });
  assert.equal(board.budget.gpu, 10000);
  await rejects(
    resources.setGpu(
      dora,
      BRUNO().replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')),
      { gpu: '1' }
    ),
    404
  );
});

test('the guide editor: the files until the first edit, then the pages edited here', async () => {
  const dora = await direttivo();
  const g = await gino();
  const files = require('./cluster-guide').originals();
  // Before any edit: the files, and nothing in the table.
  let src = await resources.guideSource(dora, 'budget');
  assert.equal(src.slug, 'budget');
  assert.equal(src.body, files.find((p) => p.slug === 'budget').body);
  assert.equal(src.updatedAt, null);
  assert.equal(src.edited, false);
  assert.equal(src.hasOriginal, true);
  let seen = await resources.clusterGuide(g, 'budget', '');
  assert.deepEqual(
    seen.pages.map((p) => p.slug),
    files.map((p) => p.slug)
  );

  // Saved: /mentee/ shows the edit, the other pages are the files.
  src = await resources.guideEdit(dora, 'guide-save', {
    slug: 'budget',
    body: '# Money\n\nSpend **wisely**.',
    base: src.updatedAt,
  });
  assert.equal(src.edited, true);
  assert.equal(src.updatedBy, 'Dora');
  assert.ok(src.updatedAt);
  seen = await resources.clusterGuide(g, 'budget', '');
  assert.equal(seen.page.title, 'Money');
  assert.match(seen.page.html, /Spend <strong>wisely<\/strong>\./);
  assert.equal(seen.pages.length, files.length);
  assert.equal(
    (await resources.guideSource(dora, 'rules')).body,
    files.find((p) => p.slug === 'rules').body
  );

  // Someone saved it since: 409, nothing changed.
  await rejects(
    resources.guideEdit(dora, 'guide-save', {
      slug: 'budget',
      body: '# Other\n',
      base: '2020-01-01T00:00:00.000Z',
    }),
    409
  );
  // A page needs its title; an unknown page is not found.
  await rejects(
    resources.guideEdit(dora, 'guide-save', { slug: 'budget', body: 'No title here' }),
    400
  );
  await rejects(resources.guideEdit(dora, 'guide-save', { slug: 'nope', body: '# T' }), 404);
  assert.equal((await resources.guideSource(dora, 'budget')).body, '# Money\n\nSpend **wisely**.');

  // Restored: the file again.
  src = await resources.guideEdit(dora, 'guide-restore', { slug: 'budget' });
  assert.equal(src.body, files.find((p) => p.slug === 'budget').body);
  assert.equal((await resources.clusterGuide(g, 'budget', '')).page.title, 'Budget and limits');
});

test('the guide editor: new pages, their order, deleting, restoring', async () => {
  const dora = await direttivo();
  const g = await gino();
  // A new page goes at the end, its slug from the title, never twice the same.
  let src = await resources.guideEdit(dora, 'guide-new', { title: 'Job Arrays!' });
  assert.equal(src.slug, 'job-arrays');
  assert.equal(src.body, '# Job Arrays!\n\n');
  assert.equal(src.hasOriginal, false);
  src = await resources.guideEdit(dora, 'guide-new', { title: 'Job arrays' });
  assert.equal(src.slug, 'job-arrays-2');
  await rejects(resources.guideEdit(dora, 'guide-new', { title: '  ' }), 400);
  let slugs = (await resources.clusterGuide(g, '', '')).pages.map((p) => p.slug);
  assert.equal(slugs.length, require('./cluster-guide').PAGES.length + 2);
  assert.deepEqual(slugs.slice(-3), ['help', 'job-arrays', 'job-arrays-2']);

  // Moved: swapped with the one before or after; nothing past the ends.
  await resources.guideEdit(dora, 'guide-move', { slug: 'job-arrays', by: -1 });
  await resources.guideEdit(dora, 'guide-move', { slug: 'what-it-is', by: 1 });
  await resources.guideEdit(dora, 'guide-move', { slug: 'job-arrays-2', by: 1 });
  slugs = (await resources.clusterGuide(g, '', '')).pages.map((p) => p.slug);
  assert.deepEqual(slugs.slice(0, 2), ['account', 'what-it-is']);
  assert.deepEqual(slugs.slice(-3), ['job-arrays', 'help', 'job-arrays-2']);

  // A page made here has no original to go back to.
  await rejects(resources.guideEdit(dora, 'guide-restore', { slug: 'job-arrays' }), 400);

  // Deleted: gone from /mentee/; the editor goes to the page before it.
  src = await resources.guideEdit(dora, 'guide-delete', { slug: 'job-arrays' });
  assert.equal(src.slug, slugs[slugs.indexOf('job-arrays') - 1]);
  slugs = (await resources.clusterGuide(g, '', '')).pages.map((p) => p.slug);
  assert.ok(!slugs.includes('job-arrays'));
  await rejects(resources.guideEdit(dora, 'guide-delete', { slug: 'job-arrays' }), 404);
  // A page with a file deleted: the file is only the original to restore.
  await resources.guideEdit(dora, 'guide-delete', { slug: 'rules' });
  await rejects(resources.guideEdit(dora, 'guide-restore', { slug: 'rules' }), 404);
  // Never the last page.
  for (const slug of slugs.filter((s) => s !== 'rules').slice(1))
    await resources.guideEdit(dora, 'guide-delete', { slug });
  slugs = (await resources.clusterGuide(g, '', '')).pages.map((p) => p.slug);
  assert.equal(slugs.length, 1);
  await rejects(resources.guideEdit(dora, 'guide-delete', { slug: slugs[0] }), 400);
});

test('the guide editor: its preview escapes; only the direttivo edits', async () => {
  const dora = await direttivo();
  const out = await resources.guideEdit(dora, 'guide-preview', {
    body: '# Hi\n\n<script>alert(1)</script> **ok** [x](javascript:alert(1))',
  });
  assert.equal(out.title, 'Hi');
  assert.match(out.html, /<strong>ok<\/strong>/);
  assert.doesNotMatch(out.html, /<script|javascript:/);
  assert.match(out.html, /&lt;script&gt;/);
  // Nothing saved by a preview.
  assert.equal((await resources.guideSource(dora, '')).edited, false);
  await rejects(resources.guideEdit(dora, 'guide-preview', { body: 'x'.repeat(60001) }), 400);
  await rejects(resources.guideEdit(dora, 'guide-nope', { slug: 'budget' }), 400);

  // Someone on the app without resources_admin, and a mentee from /mentee/.
  const nobody = await auth.upsertDiscordUser({
    discordId: 'app-nobody',
    name: 'Nobody',
    roles: [],
  });
  // A mentee is no app user at all: asked to sign in on the app.
  const g = await gino();
  for (const [who, status] of [
    [nobody, 403],
    [g, 401],
  ]) {
    const calls = [
      () => resources.guideSource(who, 'budget'),
      () => resources.guideEdit(who, 'guide-save', { slug: 'budget', body: '# Mine\n' }),
      () => resources.guideEdit(who, 'guide-preview', { body: '# Mine\n' }),
      () => resources.guideEdit(who, 'guide-new', { title: 'Mine' }),
    ];
    for (const c of calls) await rejects(c(), status);
  }
  assert.equal((await resources.guideSource(dora, '')).edited, false);
});

test('two people on the same unedited page, and GPU budgets are never paid', async () => {
  const dora = await direttivo();
  const enzo = await direttivo('Enzo');
  // Both loaded "account" before anyone edited the guide (no base).
  await resources.guideEdit(dora, 'guide-save', { slug: 'account', body: '# Dora’s\n\nA' });
  await rejects(
    resources.guideEdit(enzo, 'guide-save', { slug: 'account', body: '# Enzo’s\n\nB' }),
    409
  );
  // Another page, still as the files have it: saving it without a base is fine.
  await resources.guideEdit(enzo, 'guide-save', { slug: 'rules', body: '# Rules\n\nC' });

  const id = await grantHours(dora, 10);
  await rejects(resources.markPaid(dora, id), 409);
});

test('an approved GPU budget taken back goes back to the pool', async () => {
  const dora = await direttivo();
  await resources.setTotal(dora, { gpuPool: '100' });
  const id = await grantHours(dora, 20); // €50
  let board = await resources.boardView(dora);
  assert.equal(board.budget.gpuLeft, 5000);
  board = await resources.boardDecide(dora, id, { approve: false, note: 'Not needed' });
  assert.equal(board.budget.gpu, 0);
  assert.equal(board.budget.gpuLeft, 10000);
  const p = board.projects.find((x) => x.id === ADA());
  assert.equal(p.orfeo.approvedCents, 0);
  assert.equal(p.requests.find((r) => r.id === id).status, 'rejected');
});

test('the direttivo’s test project: their own checker, a pretend budget, nothing in the money', async () => {
  const dora = await direttivo();
  let board = await resources.boardView(dora);
  assert.equal(board.orfeo.sandbox.hasToken, false);
  assert.equal(board.orfeo.sandbox.account, null);
  board = await resources.orfeoBoard(dora, 'orfeo-sandbox-budget', { budget: '5' });
  board = await resources.orfeoBoard(dora, 'orfeo-sandbox-token');
  const token = board.sandboxToken;
  assert.ok(token.length >= 20);
  let res = await call(orfeoApi, {
    method: 'POST',
    url: '/api/app/orfeo?action=hello',
    token,
    body: { username: 'dora_o', version: '1' },
  });
  assert.equal(res.statusCode, 200);
  await call(orfeoApi, {
    method: 'POST',
    url: '/api/app/orfeo?action=ingest',
    token: MONITOR,
    body: {
      jobs: [
        job({
          jobId: '9001',
          user: 'dora_o',
          partition: 'GPU',
          state: 'COMPLETED',
          allocTres: 'cpu=4,gres/gpu:v100=1,gres/gpu=1',
          elapsed: '72000',
        }),
      ],
    },
  });
  board = await resources.boardView(dora);
  const sb = board.orfeo.sandbox;
  assert.equal(sb.account.username, 'dora_o');
  assert.equal(sb.budgetCents, 500);
  assert.ok(sb.usage.usedCents > 500);
  assert.equal(sb.usage.level, 'over');
  // The checker sees the pretend budget too.
  res = await call(orfeoApi, { url: '/api/app/orfeo?view=me', token });
  assert.equal(res.body.approvedCents, 500);
  // Never a project of the board, never in the money or the pool.
  assert.ok(!board.projects.some((p) => p.id === 'sandbox'));
  assert.equal(board.budget.gpu, 0);
  // Its pings go to its tester, never to a mentee.
  assert.ok(sb.alerts.some((a) => a.kind === 'over'));
  // Start over: the jobs and the pings go, the username stays.
  board = await resources.orfeoBoard(dora, 'orfeo-sandbox-reset');
  assert.equal(board.orfeo.sandbox.usage.usedCents, 0);
  assert.equal(board.orfeo.sandbox.alerts.length, 0);
  assert.equal(board.orfeo.sandbox.account.username, 'dora_o');
  // Only the direttivo.
  const g = await gino();
  await rejects(resources.orfeoBoard(g, 'orfeo-sandbox-token'), 401);
});

test('before deploy: hidden means no checker, removed stays removed, mentee polls go on Discord', async () => {
  const dora = await direttivo();
  const g = await gino();
  // Hidden: no token, no association email.
  await resources.orfeoBoard(dora, 'orfeo-visible', { on: false });
  await rejects(resources.orfeoToken(g, {}), 404);
  const { rows: email } = await db.query(
    `select id from resource_services where key = 'ais4i_email'`
  );
  await rejects(resources.requestAccess(g, { serviceId: email[0].id }), 404);
  await resources.orfeoBoard(dora, 'orfeo-visible', { on: true });
  // A username the direttivo removed cannot come back through the checker.
  const token = await ginoOnOrfeo();
  await resources.orfeoBoard(dora, 'orfeo-account', { username: 'gino_o', status: 'removed' });
  const res = await call(orfeoApi, {
    method: 'POST',
    url: '/api/app/orfeo?action=hello',
    token,
    body: { username: 'gino_o', version: '1' },
  });
  assert.equal(res.statusCode, 409);
  // A mentee's first poll: an app_users row told on Discord, with no email.
  await require('./mentee-polls').ownerOf(g);
  const { rows } = await db.query(
    `select notify_channel, email, roles from app_users where discord_id = $1`,
    [g.discordId]
  );
  assert.equal(rows[0].notify_channel, 'discord');
  assert.equal(rows[0].email, null);
  assert.deepEqual(rows[0].roles, []);
});
