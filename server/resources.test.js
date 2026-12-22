// Tests for the mentee resources (server/resources.js), their page's own
// sign-in (server/mentee-auth.js) and both APIs, on the invented sheets of
// server/crm/fixtures.js: mentor Ada and mentee Gino make one project, mentor
// Bruno another. A project is known by its lead mentor's key. Run with `npm run test:meet`.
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
const mentorship = require('./crm/mentorship');
const menteeApi = require('./routes/app/mentee');
const boardApi = require('./routes/app/resources');

const ADA = () => crm.personKey('ada@example.org');
const GINO = () => crm.personKey('gino@example.org');
const BRUNO = () => crm.personKey('bruno@example.org');
const OTHER_MENTEE = () => crm.personKey('someone@example.org');

let adaGino;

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
  sheets.setForTests();
  permissions.setFetch(() => {
    throw new Error('no network in tests');
  });
  const { rows } = await db.query(
    `update app_users set last_login_at = now() where kind = 'admin' returning *`
  );
  const admin = { id: rows[0].id, kind: 'admin', name: rows[0].name };
  for (const id of sources.SHEET_SOURCES) await records.importSource(admin, id);
  adaGino = (
    await db.query(
      `insert into crm_matches (mentor_key, mentee_key, track) values ($1, $2, 'projects')
       returning id`,
      [ADA(), GINO()]
    )
  ).rows[0].id;
  await db.query(
    `insert into crm_matches (mentor_key, mentee_key, track) values ($1, $2, 'projects')`,
    [BRUNO(), OTHER_MENTEE()]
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
const bruno = () => signIn('Bruno', 'bruno@example.org', ['r-mentor']);

async function direttivo(name = 'Dora') {
  await permissions.saveRolePermissions([
    { roleId: 'r-dir', roleName: 'Direttivo', permissions: ['resources_admin'] },
  ]);
  return auth.upsertDiscordUser({ discordId: `app-${name}`, name, roles: ['r-dir'] });
}

async function rejects(promise, status) {
  await assert.rejects(promise, (err) => err.status === status);
}

function ask(mentee, extra = {}) {
  return resources.createRequest(mentee, {
    project: ADA(),
    title: 'Dataset licence',
    category: 'data',
    amount: '120',
    reason: 'The eval needs it.',
    ...extra,
  });
}

const requestsOf = (view) => view.projects[0].requests;

async function call(api, { method = 'GET', url, cookie, body } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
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

// ── The two sessions never stand in for each other ──────────────────────────

test('a session of /mentee/ is no session of /app/, and the other way round', async () => {
  const row = await menteeAuth.upsert({ discordId: 'd-g', name: 'Gino', roles: ['r-mentee'] });
  const menteeValue = menteeAuth.makeSession(row.id, 0);
  // Pasted into the cookie of /app/: nobody.
  assert.equal(
    await auth.currentUser({ headers: { cookie: `${auth.COOKIE}=${menteeValue}` } }),
    null
  );
  // A session of /app/, even of the same id, is none on /mentee/.
  const member = await auth.upsertDiscordUser({ discordId: 'd-x', name: 'X', roles: [] });
  for (const value of [auth.makeSession(member.id), auth.makeSession(row.id)]) {
    await rejects(
      menteeAuth.requireMentee({ headers: { cookie: `${menteeAuth.COOKIE}=${value}` } }),
      401
    );
  }
  const res = await call(menteeApi, {
    url: '/api/app/mentee',
    cookie: `${auth.COOKIE}=${auth.makeSession(member.id)}`,
  });
  assert.equal(res.statusCode, 401);
});

test('signing in there makes no account of /app/', async () => {
  const before = (await db.query('select count(*)::int as n from app_users')).rows[0].n;
  await gino();
  const after = (await db.query('select count(*)::int as n from app_users')).rows[0].n;
  assert.equal(after, before);
});

test('only the Mentee and Mentor roles open /mentee/; losing them ends the session', async () => {
  assert.deepEqual(menteeAuth.allowedRoles(), ['r-mentee', 'r-mentor']);
  await rejects(signIn('Pia', 'pia@example.org', ['r-other']), 401);
  const g = await gino();
  await db.query(`update resource_users set roles = '{}' where id = $1`, [g.id]);
  await rejects(
    menteeAuth.requireMentee({
      headers: { cookie: `${menteeAuth.COOKIE}=${menteeAuth.makeSession(g.id, 0)}` },
    }),
    401
  );
});

test('the Mentee role takes no keys of /app/', async () => {
  await rejects(
    permissions.saveRolePermissions([
      { roleId: 'r-mentee', roleName: 'Mentee', permissions: ['forms'] },
    ]),
    400
  );
  // The Mentor role is any other role.
  await permissions.saveRolePermissions([
    { roleId: 'r-mentor', roleName: 'Mentor', permissions: ['forms'] },
  ]);
});

test('the sign-in of /mentee/ lets in its two roles and no other', async () => {
  const discord = require('./discord');
  const profile = (roles) => async (url) => ({
    ok: true,
    status: 200,
    json: async () =>
      url.endsWith('/oauth2/token')
        ? { access_token: 't' }
        : url.endsWith('/users/@me')
        ? { id: '1', username: 'g', verified: true, email: 'gino@example.org' }
        : { roles },
  });
  process.env.DISCORD_ROLES_IDS = 'r-app';
  const args = { code: 'c', redirectUri: 'x', onlyRoles: menteeAuth.allowedRoles() };
  await assert.rejects(discord.verify(args, profile(['r-app'])), (e) => e.code === 'missing_role');
  const ok = await discord.verify(args, profile(['r-mentee']));
  assert.equal(ok.email, 'gino@example.org');
  delete process.env.DISCORD_ROLES_IDS;
});

// ── What each sees ──────────────────────────────────────────────────────────

test('the mentee sees their project, the mentor theirs, nobody another', async () => {
  const g = await resources.menteeView(await gino());
  assert.equal(g.projects.length, 1);
  assert.equal(g.projects[0].id, ADA());
  assert.equal(g.projects[0].role, 'mentee');
  assert.deepEqual(g.projects[0].mentees, ['Gino Mentee']);
  assert.deepEqual(g.projects[0].mentors, ['Ada Esempio']);
  assert.equal(g.projects[0].title, 'Sonde lineari sui modelli piccoli');
  assert.equal(g.projects[0].totals.cap, 50000);

  const a = await resources.menteeView(await ada());
  assert.deepEqual(
    a.projects.map((p) => [p.id, p.role]),
    [[ADA(), 'mentor']]
  );
  // A mentor's email with the Mentee role only: the mentor side stays shut.
  const adaAsMentee = await signIn('Ada2', 'ada@example.org', ['r-mentee']);
  assert.equal((await resources.menteeView(adaAsMentee)).projects.length, 0);
  // Unknown to the board.
  const nobody = await resources.menteeView(await signIn('Pia', 'pia@example.org', ['r-mentee']));
  assert.equal(nobody.projects.length, 0);
});

test('a Discord account linked on the members board finds its project without the email', async () => {
  await db.query(
    `insert into community_members (id, person_key, discord_id, details_encrypted, source)
     values (gen_random_uuid(), $1, 'd-Gino', 'x', 'board')`,
    [GINO()]
  );
  const g = await signIn('Gino', null, ['r-mentee']);
  assert.equal((await resources.menteeView(g)).projects[0].id, ADA());
});

test('an account linked on the board card finds the project, until unlinked', async () => {
  const d = await direttivo();
  process.env.DISCORD_BOT_TOKEN_AIS_TEAM_AREA = 't';
  process.env.DISCORD_GUILD_ID = 'g';
  permissions.setFetch(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ user: { id: '123456', username: 'gino' } }),
  }));
  const link = (discordId) => mentorship.setDiscord(d, GINO(), 'mentee', discordId);
  assert.equal((await link('123456')).discord.name, 'gino (@gino)');
  await rejects(mentorship.setDiscord(d, ADA(), 'mentor', '123456'), 409);
  delete process.env.DISCORD_BOT_TOKEN_AIS_TEAM_AREA;
  const row = await menteeAuth.upsert({ discordId: '123456', name: 'G', roles: ['r-mentee'] });
  const g = { id: row.id, discordId: '123456', email: null, sides: { mentee: true } };
  assert.equal((await resources.menteeView(g)).projects[0].id, ADA());
  await link(null);
  assert.equal((await resources.menteeView(g)).projects.length, 0);
});

// ── Asking ──────────────────────────────────────────────────────────────────

test('a request is checked: own project, a kind, a sum, a web link', async () => {
  const g = await gino();
  const view = await ask(g, { link: 'https://example.org/licence' });
  const r = requestsOf(view)[0];
  assert.equal(r.amount, 12000);
  assert.equal(r.status, 'mentor');
  assert.equal(r.canWithdraw, true);
  assert.equal(r.canDecide, false);
  assert.equal(view.projects[0].totals.waiting, 12000);
  assert.equal(view.projects[0].totals.left, 38000);

  await rejects(ask(g, { project: BRUNO() }), 403);
  await rejects(ask(g, { project: 'not a key!' }), 400);
  await rejects(ask(g, { category: 'yacht' }), 400);
  await rejects(ask(g, { amount: '-5' }), 400);
  await rejects(ask(g, { amount: '1.234' }), 400);
  await rejects(ask(g, { amount: '20000' }), 400);
  await rejects(ask(g, { link: 'javascript:alert(1)' }), 400);
  await rejects(ask(g, { title: '' }), 400);
  // A mentor asks for nothing.
  await rejects(ask(await ada()), 403);
});

test('no more than a day’s worth of requests', async () => {
  const g = await gino();
  for (let i = 0; i < resources.MAX_PER_DAY; i++) await ask(g, { amount: '1' });
  await rejects(ask(g, { amount: '1' }), 429);
});

test('the mentee withdraws only their own open requests', async () => {
  const g = await gino();
  const id = requestsOf(await ask(g))[0].id;
  const a = await ada();
  await rejects(resources.withdrawRequest(a, id), 409);
  const view = await resources.withdrawRequest(g, id);
  assert.equal(requestsOf(view)[0].status, 'withdrawn');
  await rejects(resources.withdrawRequest(g, id), 409);
});

// ── Deciding ────────────────────────────────────────────────────────────────

test('the mentor approves; compute and AI credits go on to the direttivo', async () => {
  const g = await gino();
  const a = await ada();
  const data = requestsOf(await ask(g, { amount: '100' }))[0].id;
  const credits = requestsOf(await ask(g, { category: 'ai_api', amount: '50' }))[0].id;
  const gpu = requestsOf(await ask(g, { category: 'compute', amount: '50' }))[0].id;

  const view = await resources.menteeView(a);
  assert.equal(
    requestsOf(view).every((r) => r.canDecide),
    true
  );

  await resources.mentorDecide(a, data, { approve: true });
  await resources.mentorDecide(a, credits, { approve: true });
  const after = await resources.mentorDecide(a, gpu, { approve: false, note: 'Use Colab' });
  const byId = new Map(requestsOf(after).map((r) => [r.id, r]));
  assert.equal(byId.get(data).status, 'approved');
  assert.equal(byId.get(credits).status, 'board');
  assert.equal(byId.get(gpu).status, 'rejected');
  assert.equal(byId.get(gpu).mentor.note, 'Use Colab');
  // Decided once: not again.
  await rejects(resources.mentorDecide(a, data, { approve: false }), 409);
});

test('over the cap, even a small kind needs the direttivo', async () => {
  const g = await gino();
  const a = await ada();
  const first = requestsOf(await ask(g, { amount: '450' }))[0].id;
  await resources.mentorDecide(a, first, { approve: true });
  const second = requestsOf(await ask(g, { amount: '100' }))[0].id;
  const view = await resources.mentorDecide(a, second, { approve: true });
  assert.equal(requestsOf(view).find((r) => r.id === second).status, 'board');
});

test('only the project’s mentors decide, never on their own request', async () => {
  const g = await gino();
  const id = requestsOf(await ask(g))[0].id;
  await rejects(resources.mentorDecide(await bruno(), id, { approve: true }), 404);
  await rejects(resources.mentorDecide(g, id, { approve: true }), 404);
  // Gino, mentor of his own project too, still cannot approve himself.
  const both = await signIn('Gino', 'gino@example.org', ['r-mentee', 'r-mentor']);
  await db.query('update crm_matches set co_mentors = $2 where id = $1', [adaGino, [GINO()]]);
  await rejects(resources.mentorDecide(both, id, { approve: true }), 403);
});

// ── The direttivo ───────────────────────────────────────────────────────────

test('the direttivo needs its key, approves, pays, and sets the caps', async () => {
  const outsider = await auth.upsertDiscordUser({ discordId: 'app-o', name: 'O', roles: [] });
  await rejects(resources.boardView(outsider), 403);

  const dora = await direttivo();
  const g = await gino();
  const a = await ada();
  const credits = requestsOf(await ask(g, { category: 'ai_api', amount: '80' }))[0].id;
  await rejects(resources.markPaid(dora, credits), 409); // the mentor first
  await resources.mentorDecide(a, credits, { approve: true });

  let view = await resources.boardView(dora);
  assert.equal(view.budget.total, 750000);
  assert.equal(view.budget.waitingBoard, 8000);
  assert.equal(view.budget.capsGiven, 100000);

  await rejects(resources.markPaid(dora, credits), 409); // not approved yet
  await resources.boardDecide(dora, credits, { approve: true });
  view = await resources.markPaid(dora, credits);
  const project = view.projects.find((p) => p.id === ADA());
  assert.equal(project.requests[0].status, 'paid');
  assert.equal(project.requests[0].paid.name, 'Dora');
  assert.equal(view.budget.paid, 8000);
  assert.equal(view.budget.left, 742000);

  view = await resources.setCap(dora, ADA(), { cap: '1200' });
  assert.equal(view.projects.find((p) => p.id === ADA()).totals.cap, 120000);
  await rejects(resources.setCap(dora, GINO(), { cap: '10' }), 404); // no such project
  view = await resources.setTotal(dora, { total: '8000' });
  assert.equal(view.budget.total, 800000);

  const audit = await db.query(
    `select action from crm_audit where action like 'resources-%' order by id`
  );
  assert.ok(audit.rows.some((r) => r.action === 'resources-paid'));
  assert.ok(audit.rows.some((r) => r.action === 'resources-decide'));
});

test('a direttivo member who is also the mentee cannot approve their own request', async () => {
  const dora = await direttivo('Gino');
  // The same Discord account on both sides.
  const g = await signIn('Gino', 'gino@example.org', ['r-mentee']);
  await db.query(`update resource_users set discord_id = 'app-Gino' where id = $1`, [g.id]);
  const id = requestsOf(await ask(g, { category: 'compute' }))[0].id;
  await resources.mentorDecide(await ada(), id, { approve: true });
  await rejects(resources.boardDecide(dora, id, { approve: true }), 403);
});

test('"see as the mentee" shows the project read-only', async () => {
  const dora = await direttivo();
  await ask(await gino());
  const view = await resources.preview(dora, ADA());
  assert.equal(view.preview, true);
  assert.equal(view.projects[0].canRequest, false);
  assert.equal(view.projects[0].requests[0].canDecide, false);
  assert.equal(view.projects[0].requests[0].canWithdraw, false);
  assert.deepEqual(
    view.services.map((sv) => [sv.name, sv.mine]),
    [
      ['Zoom', null],
      ['Claude', null],
    ]
  );
});

test('the CSV defuses spreadsheet formulas', async () => {
  const dora = await direttivo();
  await ask(await gino(), { title: '=HYPERLINK("x")' });
  const { csv } = await resources.exportCsv(dora);
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
});

// ── Through the APIs ────────────────────────────────────────────────────────

test('the mentee API: sign-in cookie, a request, signing out', async () => {
  const row = await menteeAuth.upsert({
    discordId: 'd-api',
    name: 'Gino',
    email: 'gino@example.org',
    roles: ['r-mentee'],
  });
  const cookie = `${menteeAuth.COOKIE}=${menteeAuth.makeSession(row.id, 0)}`;
  let res = await call(menteeApi, { url: '/api/app/mentee', cookie });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.projects[0].id, ADA());
  res = await call(menteeApi, {
    method: 'POST',
    url: '/api/app/mentee?action=request',
    cookie,
    body: { project: ADA(), title: 'GPU', category: 'compute', amount: 30, reason: 'Runs' },
  });
  assert.equal(res.statusCode, 201);
  res = await call(menteeApi, {
    method: 'POST',
    url: '/api/app/mentee?action=logout',
    cookie,
    body: {},
  });
  assert.match(String(res.headers['Set-Cookie']), /Max-Age=0/);
  res = await call(menteeApi, { url: '/api/app/mentee', cookie });
  assert.equal(res.statusCode, 401);
});

test('"see as the mentor" shows the mentor’s side, read-only', async () => {
  const dora = await direttivo();
  await ask(await gino());
  const view = await resources.preview(dora, ADA(), 'mentor');
  assert.equal(view.projects[0].role, 'mentor');
  assert.equal(view.projects[0].requests[0].canDecide, false);
  // Claude is for mentees only: not on the mentor's side.
  assert.deepEqual(
    view.services.map((sv) => sv.name),
    ['Zoom']
  );
});

test('test sessions of the direttivo: on dev only, as that one person', async () => {
  const dora = await direttivo();
  const asSession = (row) =>
    menteeAuth.requireMentee({
      headers: {
        cookie: `${menteeAuth.COOKIE}=${menteeAuth.makeSession(row.id, row.session_version)}`,
      },
    });
  // Production (and anywhere not dev): refused.
  process.env.VERCEL_ENV = 'production';
  try {
    await rejects(resources.startTest(dora, ADA(), 'mentee'), 404);
    process.env.VERCEL_ENV = 'preview';
    const asGino = await asSession(await resources.startTest(dora, ADA(), 'mentee'));
    const asAda = await asSession(await resources.startTest(dora, ADA(), 'mentor'));
    const seen = await resources.menteeView(asGino);
    assert.equal(seen.me.test, true);
    assert.deepEqual(
      seen.projects.map((p) => [p.id, p.role]),
      [[ADA(), 'mentee']]
    );
    await ask(asGino);
    const mentor = await resources.menteeView(asAda);
    assert.deepEqual(
      mentor.projects.map((p) => [p.id, p.role]),
      [[ADA(), 'mentor']]
    );
    assert.equal(requestsOf(mentor)[0].canDecide, true);
    // Back in production, a test session made before opens nothing.
    const row = await resources.startTest(dora, ADA(), 'mentee');
    process.env.VERCEL_ENV = 'production';
    await rejects(asSession(row), 401);
    // Not for those without the key.
    process.env.VERCEL_ENV = 'preview';
    const nobody = await auth.upsertDiscordUser({ discordId: 'app-x', name: 'X', roles: [] });
    await rejects(resources.startTest(nobody, ADA(), 'mentee'), 403);
  } finally {
    delete process.env.VERCEL_ENV;
  }
});

test('the dev sign-in is off unless MEET_DEV_LOGIN', async () => {
  const res = await call(menteeApi, {
    method: 'POST',
    url: '/api/app/mentee?action=dev',
    body: { name: 'X' },
  });
  assert.equal(res.statusCode, 404);
});

test('the direttivo API answers only to its key', async () => {
  const outsider = await auth.upsertDiscordUser({ discordId: 'app-o', name: 'O', roles: [] });
  let res = await call(boardApi, {
    url: '/api/app/resources',
    cookie: `${auth.COOKIE}=${auth.makeSession(outsider.id)}`,
  });
  assert.equal(res.statusCode, 403);
  const dora = await direttivo();
  res = await call(boardApi, {
    url: '/api/app/resources?view=export',
    cookie: `${auth.COOKIE}=${auth.makeSession(dora.id)}`,
  });
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['Content-Type'], /text\/csv/);
});

// ── Services: Zoom, Claude… ─────────────────────────────────────────────────

test('Zoom and Claude are there from the start; Claude, for mentees, asks for access', async () => {
  const view = await resources.menteeView(await gino());
  assert.deepEqual(
    view.services.map((s) => [s.name, s.access, s.menteesOnly]),
    [
      ['Zoom', false, false],
      ['Claude', true, true],
    ]
  );
  // A mentor sees Zoom only, and so does someone with no mentor yet.
  const names = async (who) => (await resources.menteeView(who)).services.map((s) => s.name);
  assert.deepEqual(await names(await ada()), ['Zoom']);
  assert.deepEqual(await names(await signIn('Pia', 'pia@example.org', ['r-mentee'])), ['Zoom']);
});

test('Claude: the mentee asks, their mentor approves, then the direttivo, once at a time', async () => {
  const g = await gino();
  const a = await ada();
  const services = (await resources.menteeView(g)).services;
  const zoom = services.find((s) => s.name === 'Zoom');
  const claude = services.find((s) => s.name === 'Claude');
  await rejects(resources.requestAccess(g, { serviceId: zoom.id }), 404); // nothing to ask
  // Claude asks for the email of the account to add, a valid one.
  assert.equal(claude.askEmail, true);
  await rejects(resources.requestAccess(g, { serviceId: claude.id }), 400);
  await rejects(resources.requestAccess(g, { serviceId: claude.id, email: 'nope' }), 400);
  let view = await resources.requestAccess(g, {
    serviceId: claude.id,
    note: 'For the paper',
    email: ' Gino.Work@Example.org ',
  });
  assert.equal(view.services.find((s) => s.id === claude.id).mine.status, 'mentor');
  await rejects(resources.requestAccess(g, { serviceId: claude.id, email: 'g@example.org' }), 409);
  // A mentor cannot ask for it.
  await rejects(resources.requestAccess(a, { serviceId: claude.id, email: 'a@example.org' }), 403);

  // The mentor's turn: the direttivo sees nothing yet.
  const dora = await direttivo();
  assert.equal(await resources.boardTodo(), 0);
  assert.equal((await resources.boardView(dora)).access.length, 0);
  const asked = (await resources.menteeView(a)).accessToDecide;
  assert.deepEqual(
    asked.map((x) => [x.service, x.who, x.note]),
    [['Claude', 'Gino', 'For the paper']]
  );
  assert.equal((await resources.menteeView(g)).accessToDecide.length, 0);
  // Another mentor, or the mentee, cannot answer it; the direttivo not yet.
  await rejects(resources.mentorAccess(await bruno(), asked[0].id, { approve: true }), 409);
  await rejects(resources.mentorAccess(g, asked[0].id, { approve: true }), 403);
  await rejects(resources.decideAccess(dora, asked[0].id, { done: true }), 409);
  await resources.mentorAccess(a, asked[0].id, { approve: true });
  await rejects(resources.mentorAccess(a, asked[0].id, { approve: true }), 409);
  assert.equal(
    (await resources.menteeView(g)).services.find((s) => s.id === claude.id).mine.status,
    'pending'
  );
  assert.equal(await resources.boardTodo(), 1);

  const board = await resources.boardView(dora);
  assert.deepEqual(
    board.access.map((x) => [x.service, x.who, x.note, x.email, x.mentor]),
    [['Claude', 'Gino', 'For the paper', 'gino.work@example.org', 'Ada']]
  );
  await resources.decideAccess(dora, board.access[0].id, { done: true, note: 'Invited' });
  await rejects(resources.decideAccess(dora, board.access[0].id, { done: false }), 409);
  view = await resources.menteeView(g);
  const mine = view.services.find((s) => s.id === claude.id).mine;
  assert.deepEqual([mine.status, mine.note], ['done', 'Invited']);
  // Given once, it can be asked again (say, a new account); the mentor may decline.
  await resources.requestAccess(g, { serviceId: claude.id, email: 'gino@example.org' });
  const again = (await resources.menteeView(a)).accessToDecide[0];
  await resources.mentorAccess(a, again.id, { approve: false, note: 'Use the first one' });
  const declined = (await resources.menteeView(g)).services.find((s) => s.id === claude.id).mine;
  assert.deepEqual(
    [declined.status, declined.note, declined.by],
    ['declined', 'Use the first one', 'Ada']
  );
  assert.equal(await resources.boardTodo(), 0);
  // Saved without it, Claude asks no more, and stays so.
  await resources.saveService(dora, { ...claude, askEmail: false });
  const after = (await resources.menteeView(g)).services.find((s) => s.id === claude.id);
  assert.equal(after.askEmail, false);
});

test('the direttivo adds, changes and hides services; links are web links only', async () => {
  const outsider = await auth.upsertDiscordUser({ discordId: 'app-o', name: 'O', roles: [] });
  await rejects(resources.saveService(outsider, { name: 'X' }), 403);
  const dora = await direttivo();
  let board = await resources.saveService(dora, {
    name: 'Overleaf',
    description: 'Shared papers',
    how: 'Use the team link',
    link: 'https://www.overleaf.com/',
    position: 3,
  });
  const overleaf = board.services.find((s) => s.name === 'Overleaf');
  assert.equal(overleaf.access, false);
  await rejects(resources.saveService(dora, { name: 'Bad', link: 'javascript:alert(1)' }), 400);
  await rejects(resources.saveService(dora, { name: '' }), 400);
  board = await resources.saveService(dora, { ...overleaf, hidden: true });
  assert.equal(board.services.find((s) => s.id === overleaf.id).hidden, true);
  const names = (await resources.menteeView(await gino())).services.map((s) => s.name);
  assert.deepEqual(names, ['Zoom', 'Claude']);
});

// ── A project, several mentees ──────────────────────────────────────────────

test('the mentees of one mentor are one project: one budget, every request seen', async () => {
  const LIA = crm.personKey('lia@example.org');
  await db.query(
    `insert into crm_matches (mentor_key, mentee_key, track) values ($1, $2, 'projects')`,
    [ADA(), LIA]
  );
  const g = await gino();
  const lia = await signIn('Lia', 'lia@example.org', ['r-mentee']);
  await ask(g, { amount: '300' });
  const view = await ask(lia, { amount: '150', title: 'Cloud credits' });
  assert.equal(view.projects.length, 1);
  const p = view.projects[0];
  assert.equal(p.id, ADA());
  assert.equal(p.mentees.length, 2);
  assert.equal(p.totals.waiting, 45000);
  assert.equal(p.totals.left, 5000);
  // Each sees both, and withdraws only their own.
  assert.deepEqual(
    p.requests.map((r) => [r.title, r.canWithdraw]),
    [
      ['Cloud credits', true],
      ['Dataset licence', false],
    ]
  );
  assert.equal(p.requests[1].by, 'Gino Mentee');
  // The mentor sees one project; past the cap together, the direttivo too.
  const a = await ada();
  const mentor = await resources.menteeView(a);
  assert.equal(mentor.projects.length, 1);
  const [cloud, data] = mentor.projects[0].requests.map((r) => r.id);
  await resources.mentorDecide(a, data, { approve: true });
  const after = await resources.mentorDecide(a, cloud, { approve: true });
  assert.equal(requestsOf(after).find((r) => r.id === cloud).status, 'approved');
  await ask(g, { amount: '60' });
  const third = requestsOf(await resources.menteeView(a))[0].id;
  const over = await resources.mentorDecide(a, third, { approve: true });
  assert.equal(requestsOf(over).find((r) => r.id === third).status, 'board');
  // The direttivo: one project, its cap given once.
  const board = await resources.boardView(await direttivo());
  assert.equal(board.projects.filter((x) => x.id === ADA()).length, 1);
  assert.equal(board.budget.capsGiven, 100000);
});

test('career orientation pairs have no budget, and still ask for Claude', async () => {
  const ORI = crm.personKey('ori@example.org');
  await db.query(
    `insert into crm_matches (mentor_key, mentee_key, track) values ($1, $2, 'orientation')`,
    [BRUNO(), ORI]
  );
  const ori = await signIn('Ori', 'ori@example.org', ['r-mentee']);
  const view = await resources.menteeView(ori);
  assert.equal(view.projects.length, 0);
  assert.equal(view.paired, true);
  const claude = view.services.find((s) => s.name === 'Claude');
  await resources.requestAccess(ori, { serviceId: claude.id, email: 'ori@example.org' });
  await rejects(ask(ori, { project: BRUNO() }), 403);
  const b = await bruno();
  const asked = (await resources.menteeView(b)).accessToDecide;
  assert.equal(asked.length, 1);
  await resources.mentorAccess(b, asked[0].id, { approve: true });
  assert.equal(await resources.boardTodo(), 1);
  // Not a project of the direttivo's page.
  const board = await resources.boardView(await direttivo());
  assert.equal(board.projects.length, 2);
});
