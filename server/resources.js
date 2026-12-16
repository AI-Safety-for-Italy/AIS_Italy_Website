// The mentee resources ("rapid grants"): what the mentorship projects ask to
// spend, who approved it, and what was paid.
//
// Nothing is handed to the projects. Each project (an active pair of the
// mentorship board, crm_matches) has a cap, $500 unless the direttivo sets
// another; its mentee asks, one of its mentors decides, and the direttivo
// buys or reimburses centrally. Two sides:
//
//   /mentee/ (api/app/mentee, server/mentee-auth.js): the mentees and mentors,
//     signed in with their Discord roles, see their own projects only. Which
//     projects are theirs comes from the board: their Discord account linked
//     to a person key (community_members), or their verified Discord email.
//   /app/resources/ (api/app/resources): the direttivo, holding
//     `resources_admin`, sees every project, approves what needs it, marks
//     what was paid and sets the caps.
//
// The rules, all checked here and never only on the page:
//   - a mentee asks for their own project only; a mentor decides on their own
//     projects only, never on a request they made themselves;
//   - compute and AI API credits need the direttivo after the mentor, and so
//     does anything that takes a project over its cap (checked when the mentor
//     approves, with the project's row locked, so two approvals at once cannot
//     both pass under the cap);
//   - once decided, a request is not changed: a new one is made instead;
//   - every decision and payment is on the audit trail (server/crm/audit.js).
//
// Besides the budget, the services every mentee and mentor may use (Zoom,
// Claude…, resource_services), kept by the direttivo: a card saying how to
// use each, and for some a "Request access" that goes straight to the
// direttivo, no mentor and no amount (resource_access).

const db = require('./db');
const { HttpError } = require('./http');
const access = require('./access');
const audit = require('./crm/audit');
const crm = require('./crm/crypto');
const mentorship = require('./crm/mentorship');
const menteeAuth = require('./mentee-auth');

const CATEGORIES = [
  { key: 'compute', label: 'Compute (GPU, cloud)', board: true },
  { key: 'ai_api', label: 'Claude / AI API credits', board: true },
  { key: 'software', label: 'Software and subscriptions' },
  { key: 'data', label: 'Data and datasets' },
  { key: 'travel', label: 'Travel and events' },
  { key: 'other', label: 'Other' },
];
const CATEGORY_KEYS = CATEGORIES.map((c) => c.key);
const BOARD_CATEGORIES = CATEGORIES.filter((c) => c.board).map((c) => c.key);

const DEFAULT_CAP_CENTS = 50000;
const DEFAULT_TOTAL_CENTS = 750000;
const MAX_AMOUNT_CENTS = 1000000; // $10,000 for one request
const MAX_CAP_CENTS = 10000000;
const MAX_PER_DAY = 20; // requests one person may make in 24 hours
const LIMITS = { title: 200, reason: 4000, link: 500, note: 1000 };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SERVICE_LIMITS = { name: 80, description: 500, how: 2000 };
const ID = /^[0-9a-f-]{36}$/i;
const OPEN = ['mentor', 'board'];
const SETTINGS_KEY = 'resources';

// ── Small helpers ────────────────────────────────────────────────────────────

function text(value, label, max, required) {
  const s = String(value == null ? '' : value).trim();
  if (required && !s) throw new HttpError(400, `${label} is required`, { field: label });
  if (s.length > max) throw new HttpError(400, `${label} is too long`, { field: label });
  return s;
}

/** Dollars (a number or "12.50") to cents, within 1 cent and `max`. */
function cents(value, label, max, { zero = false } = {}) {
  const s = String(value == null ? '' : value)
    .trim()
    .replace(/^\$/, '')
    .replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s))
    throw new HttpError(400, `${label}: enter an amount in dollars`);
  const n = Math.round(Number(s) * 100);
  if ((!zero && n < 1) || n > max) throw new HttpError(400, `${label} is out of range`);
  return n;
}

/** Only web links: a `javascript:` one must never reach a page as a link. */
function cleanLink(value) {
  const s = text(value, 'Link', LIMITS.link, false);
  if (!s) return null;
  if (!/^https?:\/\/[^\s<>"]+$/i.test(s))
    throw new HttpError(400, 'The link must start with https://');
  return s;
}

function checkId(id, what = 'request') {
  if (!ID.test(String(id || ''))) throw new HttpError(400, `Which ${what}?`);
  return String(id);
}

/** The audit trail names someone of /mentee/ as such. */
function actorOf(mentee) {
  return { id: mentee.id, name: `${mentee.name} (mentee page)` };
}

async function settings() {
  const { rows } = await db.query('select value from app_settings where key = $1', [SETTINGS_KEY]);
  const value = (rows[0] && rows[0].value) || {};
  return {
    totalCents: Number.isInteger(value.totalCents) ? value.totalCents : DEFAULT_TOTAL_CENTS,
  };
}

/** The sums of a project's requests, in cents. */
function totals(requests, capCents) {
  const sum = (statuses) =>
    requests.filter((r) => statuses.includes(r.status)).reduce((n, r) => n + r.amount_cents, 0);
  const paid = sum(['paid']);
  const approved = sum(['approved']);
  const waiting = sum(OPEN);
  return { cap: capCents, paid, approved, waiting, left: capCents - paid - approved - waiting };
}

function decision(by, at, note) {
  return at ? { name: by, at, note: note || '' } : null;
}

function shapeRequest(r, can = {}) {
  return {
    id: r.id,
    title: r.title,
    category: r.category,
    amount: r.amount_cents,
    reason: r.reason,
    link: r.link,
    status: r.status,
    createdAt: r.created_at,
    needsBoard: BOARD_CATEGORIES.includes(r.category),
    mentor: decision(r.mentor_name, r.mentor_at, r.mentor_note),
    board: decision(r.board_name, r.board_at, r.board_note),
    paid: r.paid_at ? { name: r.paid_name, at: r.paid_at } : null,
    canDecide: Boolean(can.decide),
    canWithdraw: Boolean(can.withdraw),
  };
}

function nameOf(people, kind, key) {
  const p = people.get(`${kind}:${key}`);
  return p ? p.name : '(no longer on the board)';
}

/** A project as both pages show it, `requests` already shaped. */
function shapeProject(match, people, requestsRaw, requests, extra = {}) {
  const cap = match.cap_cents == null ? DEFAULT_CAP_CENTS : match.cap_cents;
  const lead = people.get(`mentor:${match.mentor_key}`);
  const mentee = nameOf(people, 'mentee', match.mentee_key);
  const mentors = [match.mentor_key, ...(match.co_mentors || [])].map((k) =>
    nameOf(people, 'mentor', k)
  );
  return {
    id: match.id,
    title: (lead && lead.project) || `${mentee} · ${mentors[0]}`,
    active: match.status === 'active',
    mentee,
    mentors,
    totals: totals(requestsRaw, cap),
    requests,
    ...extra,
  };
}

async function requestsOf(matchIds) {
  if (!matchIds.length) return [];
  const { rows } = await db.query(
    `select r.*, u.discord_id as requester_discord from resource_requests r
     join resource_users u on u.id = r.requested_by
     where r.match_id = any($1::uuid[]) order by r.created_at desc`,
    [matchIds]
  );
  return rows;
}

// ── Who someone of /mentee/ is ───────────────────────────────────────────────

/** The board's person keys of a person signed in on /mentee/. */
async function keysOf(mentee) {
  // A test session of the direttivo stands for that one person.
  if (mentee.testKey) return [mentee.testKey];
  const keys = new Set();
  const { rows } = await db.query(
    `select person_key from community_members
     where discord_id = $1 and person_key is not null`,
    [mentee.discordId]
  );
  rows.forEach((r) => keys.add(r.person_key));
  // The email Discord vouches for (discord.verify keeps verified ones only).
  if (mentee.email) {
    const key = crm.personKey(mentee.email);
    if (key) keys.add(key);
  }
  return [...keys];
}

/**
 * Their active projects, each with how they take part: asMentee (with the
 * Mentee role, the project's mentee) and asMentor (with the Mentor role, one
 * of its mentors).
 */
async function projectsOf(mentee) {
  const keys = await keysOf(mentee);
  if (!keys.length) return { keys, projects: [] };
  const { rows } = await db.query(
    `select m.*, p.cap_cents from crm_matches m
     left join resource_projects p on p.match_id = m.id
     where m.status = 'active'
       and (m.mentee_key = any($1::text[]) or m.mentor_key = any($1::text[])
            or m.co_mentors && $1::text[])
     order by m.created_at`,
    [keys]
  );
  const projects = rows
    .map((m) => ({
      ...m,
      asMentee: mentee.sides.mentee && keys.includes(m.mentee_key),
      asMentor:
        mentee.sides.mentor &&
        [m.mentor_key, ...(m.co_mentors || [])].some((k) => keys.includes(k)),
    }))
    .filter((m) => m.asMentee || m.asMentor);
  return { keys, projects };
}

function peopleKeys(matches) {
  return matches.flatMap((m) => [m.mentee_key, m.mentor_key, ...(m.co_mentors || [])]);
}

// ── /mentee/ ─────────────────────────────────────────────────────────────────

/** Everything /mentee/ shows the person signed in. */
async function menteeView(mentee) {
  const { keys, projects } = await projectsOf(mentee);
  const [people, raw, services] = await Promise.all([
    mentorship.peopleOf(peopleKeys(projects)),
    requestsOf(projects.map((p) => p.id)),
    servicesFor(mentee),
  ]);
  return {
    me: {
      name: mentee.name,
      avatarUrl: mentee.avatarUrl,
      sides: mentee.sides,
      email: mentee.email || '',
      test: Boolean(mentee.testKey),
    },
    categories: CATEGORIES,
    services,
    projects: projects.map((m) => {
      const mine = raw.filter((r) => r.match_id === m.id);
      const requests = mine.map((r) =>
        shapeRequest(r, {
          decide: m.asMentor && r.status === 'mentor' && !keys.includes(r.requester_key),
          withdraw: r.requested_by === mentee.id && OPEN.includes(r.status),
        })
      );
      return shapeProject(m, people, mine, requests, {
        role: m.asMentee ? 'mentee' : 'mentor',
        canRequest: m.asMentee,
      });
    }),
  };
}

/** A new request, by the project's mentee. */
async function createRequest(mentee, body = {}) {
  const matchId = checkId(body.matchId, 'project');
  const { projects } = await projectsOf(mentee);
  const project = projects.find((p) => p.id === matchId);
  if (!project || !project.asMentee) throw new HttpError(403, 'This is not your project');
  const title = text(body.title, 'What you need', LIMITS.title, true);
  const category = String(body.category || '');
  if (!CATEGORY_KEYS.includes(category)) throw new HttpError(400, 'Pick a kind of expense');
  const amount = cents(body.amount, 'Amount', MAX_AMOUNT_CENTS);
  const reason = text(body.reason, 'Why', LIMITS.reason, true);
  const link = cleanLink(body.link);

  const { rows: recent } = await db.query(
    `select count(*)::int as n from resource_requests
     where requested_by = $1 and created_at > now() - interval '1 day'`,
    [mentee.id]
  );
  if (recent[0].n >= MAX_PER_DAY) {
    throw new HttpError(429, 'That is a lot of requests for one day: try again tomorrow');
  }
  const { rows } = await db.query(
    `insert into resource_requests
       (match_id, requested_by, requester_key, title, category, amount_cents, reason, link)
     values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
    [matchId, mentee.id, project.mentee_key, title, category, amount, reason, link]
  );
  await audit.record(actorOf(mentee), 'resources-request', rows[0].id, {
    project: matchId,
    category,
    amountCents: amount,
  });
  return menteeView(mentee);
}

/** The mentee takes back a request nobody has approved yet. */
async function withdrawRequest(mentee, id) {
  checkId(id);
  const { rows } = await db.query(
    `update resource_requests set status = 'withdrawn', updated_at = now()
     where id = $1 and requested_by = $2 and status = any($3::text[]) returning id`,
    [id, mentee.id, OPEN]
  );
  if (!rows.length) throw new HttpError(409, 'This request can no longer be withdrawn');
  await audit.record(actorOf(mentee), 'resources-withdraw', id, null);
  return menteeView(mentee);
}

/**
 * A mentor's answer. Approved, it goes to the direttivo when its category
 * needs them or when it takes the project over its cap; else it is approved.
 */
async function mentorDecide(mentee, id, body = {}) {
  checkId(id);
  const approve = body.approve === true;
  const note = text(body.note, 'Note', LIMITS.note, false);
  const { keys, projects } = await projectsOf(mentee);
  const mentorOf = new Set(projects.filter((p) => p.asMentor).map((p) => p.id));

  const outcome = await db.transaction(async (tx) => {
    const { rows } = await tx.query('select * from resource_requests where id = $1 for update', [
      id,
    ]);
    const r = rows[0];
    if (!r || !mentorOf.has(r.match_id)) throw new HttpError(404, 'No such request');
    if (keys.includes(r.requester_key)) {
      throw new HttpError(403, 'You cannot decide on your own request');
    }
    if (r.status !== 'mentor') throw new HttpError(409, 'Someone has already decided on this');
    let status = 'rejected';
    if (approve) {
      // The project's row first, then its sums: approvals of the same project
      // wait for each other here.
      await tx.query('select id from crm_matches where id = $1 for update', [r.match_id]);
      const { rows: sums } = await tx.query(
        `select coalesce(sum(amount_cents), 0)::int as committed from resource_requests
         where match_id = $1 and status in ('board', 'approved', 'paid')`,
        [r.match_id]
      );
      const { rows: caps } = await tx.query(
        'select cap_cents from resource_projects where match_id = $1',
        [r.match_id]
      );
      const cap = caps.length ? caps[0].cap_cents : DEFAULT_CAP_CENTS;
      const over = sums[0].committed + r.amount_cents > cap;
      status = BOARD_CATEGORIES.includes(r.category) || over ? 'board' : 'approved';
    }
    await tx.query(
      `update resource_requests set status = $2, mentor_by = $3, mentor_name = $4,
         mentor_at = now(), mentor_note = $5, updated_at = now() where id = $1`,
      [id, status, mentee.id, mentee.name, note || null]
    );
    return { status, project: r.match_id };
  });
  await audit.record(actorOf(mentee), 'resources-decide', id, {
    by: 'mentor',
    project: outcome.project,
    result: outcome.status,
  });
  return menteeView(mentee);
}

// ── /app/resources/: the direttivo ──────────────────────────────────────────

/** Every project with requests or active, and the totals over the budget. */
async function boardView(user) {
  await access.authorize(user, 'resources_admin');
  const { rows: matches } = await db.query(
    `select m.*, p.cap_cents from crm_matches m
     left join resource_projects p on p.match_id = m.id
     where m.status = 'active'
        or exists (select 1 from resource_requests r where r.match_id = m.id)
     order by m.created_at`
  );
  const [people, raw, conf, services, accessQueue] = await Promise.all([
    mentorship.peopleOf(peopleKeys(matches)),
    requestsOf(matches.map((m) => m.id)),
    settings(),
    allServices(),
    accessRequests(),
  ]);
  const projects = matches.map((m) => {
    const mine = raw.filter((r) => r.match_id === m.id);
    return shapeProject(
      m,
      people,
      mine,
      mine.map((r) => shapeRequest(r))
    );
  });
  const sum = (statuses) =>
    raw.filter((r) => statuses.includes(r.status)).reduce((n, r) => n + r.amount_cents, 0);
  const paid = sum(['paid']);
  const approved = sum(['approved']);
  const waiting = sum(OPEN);
  await audit.record(user, 'resources-list', null, { projects: projects.length });
  return {
    categories: CATEGORIES,
    budget: {
      total: conf.totalCents,
      paid,
      approved,
      waiting,
      waitingBoard: sum(['board']),
      left: conf.totalCents - paid - approved - waiting,
      capsGiven: projects.filter((p) => p.active).reduce((n, p) => n + p.totals.cap, 0),
    },
    defaultCap: DEFAULT_CAP_CENTS,
    testing: menteeAuth.testingAllowed(),
    projects,
    services,
    access: accessQueue,
  };
}

/**
 * The direttivo's answer to a request waiting for them; or, for one already
 * approved and not yet paid, taking it back (approve false).
 */
async function boardDecide(user, id, body = {}) {
  await access.authorize(user, 'resources_admin', { fresh: true });
  checkId(id);
  const approve = body.approve === true;
  const note = text(body.note, 'Note', LIMITS.note, false);
  const me =
    user.row ||
    (await db.query('select discord_id from app_users where id = $1', [user.id])).rows[0] ||
    {};
  const result = await db.transaction(async (tx) => {
    const { rows } = await tx.query(
      `select r.*, u.discord_id as requester_discord from resource_requests r
       join resource_users u on u.id = r.requested_by where r.id = $1 for update of r`,
      [id]
    );
    const r = rows[0];
    if (!r) throw new HttpError(404, 'No such request');
    if (me.discord_id && me.discord_id === r.requester_discord) {
      throw new HttpError(403, 'You cannot decide on your own request');
    }
    const allowed = approve ? r.status === 'board' : ['board', 'approved'].includes(r.status);
    if (!allowed) throw new HttpError(409, 'This request is not waiting for the direttivo');
    const status = approve ? 'approved' : 'rejected';
    await tx.query(
      `update resource_requests set status = $2, board_by = $3, board_name = $4,
         board_at = now(), board_note = $5, updated_at = now() where id = $1`,
      [id, status, user.id, user.name, note || null]
    );
    return { status, project: r.match_id };
  });
  await audit.record(user, 'resources-decide', id, {
    by: 'board',
    project: result.project,
    result: result.status,
  });
  return boardView(user);
}

/** Bought or reimbursed. */
async function markPaid(user, id) {
  await access.authorize(user, 'resources_admin', { fresh: true });
  checkId(id);
  const { rows } = await db.query(
    `update resource_requests set status = 'paid', paid_by = $2, paid_name = $3,
       paid_at = now(), updated_at = now()
     where id = $1 and status = 'approved' returning match_id, amount_cents`,
    [id, user.id, user.name]
  );
  if (!rows.length) throw new HttpError(409, 'Only an approved request can be marked as paid');
  await audit.record(user, 'resources-paid', id, {
    project: rows[0].match_id,
    amountCents: rows[0].amount_cents,
  });
  return boardView(user);
}

/** A project's cap, in dollars. */
async function setCap(user, matchId, body = {}) {
  await access.authorize(user, 'resources_admin', { fresh: true });
  checkId(matchId, 'project');
  const cap = cents(body.cap, 'Cap', MAX_CAP_CENTS, { zero: true });
  const { rows } = await db.query('select 1 from crm_matches where id = $1', [matchId]);
  if (!rows.length) throw new HttpError(404, 'No such project');
  await db.query(
    `insert into resource_projects (match_id, cap_cents, updated_by, updated_by_name)
     values ($1, $2, $3, $4)
     on conflict (match_id) do update set cap_cents = excluded.cap_cents,
       updated_by = excluded.updated_by, updated_by_name = excluded.updated_by_name,
       updated_at = now()`,
    [matchId, cap, user.id, user.name]
  );
  await audit.record(user, 'resources-cap', matchId, { capCents: cap });
  return boardView(user);
}

/** The budget of the whole programme, in dollars. */
async function setTotal(user, body = {}) {
  await access.authorize(user, 'resources_admin', { fresh: true });
  const total = cents(body.total, 'Total budget', 100000000, { zero: true });
  await db.query(
    `insert into app_settings (key, value) values ($1, $2)
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [SETTINGS_KEY, { totalCents: total }]
  );
  await audit.record(user, 'resources-settings', null, { totalCents: total });
  return boardView(user);
}

/** "See as the mentee": one project as /mentee/ shows it, read-only. */
async function preview(user, matchId, side) {
  const role = side === 'mentor' ? 'mentor' : 'mentee';
  await access.authorize(user, 'resources_admin');
  checkId(matchId, 'project');
  const { rows } = await db.query(
    `select m.*, p.cap_cents from crm_matches m
     left join resource_projects p on p.match_id = m.id where m.id = $1`,
    [matchId]
  );
  if (!rows.length) throw new HttpError(404, 'No such project');
  const [people, raw, services] = await Promise.all([
    mentorship.peopleOf(peopleKeys(rows)),
    requestsOf([matchId]),
    allServices(),
  ]);
  await audit.record(user, 'resources-view', matchId, null);
  return {
    preview: true,
    categories: CATEGORIES,
    // As /mentee/ shows them: the visible ones, nobody's request on them.
    services: services.filter((sv) => !sv.hidden).map((sv) => ({ ...sv, mine: null })),
    projects: [
      shapeProject(
        rows[0],
        people,
        raw,
        raw.map((r) => shapeRequest(r)),
        { role, canRequest: false }
      ),
    ],
  };
}

/**
 * On dev only: signs this direttivo member in on /mentee/ as the mentee or the
 * (lead) mentor of a project, to try the page for real. The row of
 * resource_users to sign in (mentee-auth.startTest).
 */
async function startTest(user, matchId, side) {
  await access.authorize(user, 'resources_admin');
  if (!menteeAuth.testingAllowed()) throw new HttpError(404, 'Not found');
  checkId(matchId, 'project');
  if (side !== 'mentee' && side !== 'mentor') throw new HttpError(400, 'Choose mentee or mentor');
  const { rows } = await db.query('select * from crm_matches where id = $1', [matchId]);
  if (!rows.length) throw new HttpError(404, 'No such project');
  const key = side === 'mentor' ? rows[0].mentor_key : rows[0].mentee_key;
  const people = await mentorship.peopleOf([key]);
  const label = nameOf(people, side, key);
  await audit.record(user, 'resources-test', matchId, { side });
  return menteeAuth.startTest(user, key, side, label);
}

function csvCell(value) {
  const s = String(value == null ? '' : value);
  // A leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Every request, for the treasurer's spreadsheet. */
async function exportCsv(user) {
  const view = await boardView(user);
  const head = [
    'Project',
    'Mentee',
    'Request',
    'Kind',
    'Amount (USD)',
    'Status',
    'Asked on',
    'Mentor',
    'Direttivo',
    'Paid on',
    'Link',
  ];
  const lines = [head];
  const label = new Map(CATEGORIES.map((c) => [c.key, c.label]));
  const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
  view.projects.forEach((p) =>
    p.requests.forEach((r) =>
      lines.push([
        p.title,
        p.mentee,
        r.title,
        label.get(r.category) || r.category,
        (r.amount / 100).toFixed(2),
        r.status,
        day(r.createdAt),
        r.mentor ? r.mentor.name : '',
        r.board ? r.board.name : '',
        r.paid ? day(r.paid.at) : '',
        r.link || '',
      ])
    )
  );
  await audit.record(user, 'resources-export', null, { rows: lines.length - 1 });
  return {
    filename: `mentee-resources-${new Date().toISOString().slice(0, 10)}.csv`,
    csv: lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n',
  };
}

// ── Services: Zoom, Claude… ──────────────────────────────────────────────────

function shapeService(s) {
  return {
    id: s.id,
    name: s.name,
    description: s.description,
    how: s.how,
    link: s.link,
    access: s.access,
    askEmail: s.ask_email,
    hidden: s.hidden,
    position: s.position,
  };
}

async function allServices() {
  const { rows } = await db.query(
    'select * from resource_services order by hidden, position, name'
  );
  return rows.map(shapeService);
}

/** The visible services, each with this person's latest request for it. */
async function servicesFor(mentee) {
  const { rows } = await db.query(
    `select s.*, a.status as my_status, a.created_at as my_at, a.decided_note as my_note
     from resource_services s
     left join lateral (
       select status, created_at, decided_note from resource_access
       where service_id = s.id and requested_by = $1 order by created_at desc limit 1
     ) a on true
     where not s.hidden order by s.position, s.name`,
    [mentee.id]
  );
  return rows.map((s) => ({
    ...shapeService(s),
    mine: s.my_status ? { status: s.my_status, at: s.my_at, note: s.my_note || '' } : null,
  }));
}

/** The direttivo's queue: who asked for which service, newest last. */
async function accessRequests() {
  const { rows } = await db.query(
    `select a.id, a.note, a.email, a.status, a.created_at, s.name as service, u.name as who
     from resource_access a
     join resource_services s on s.id = a.service_id
     join resource_users u on u.id = a.requested_by
     where a.status = 'pending' order by a.created_at`
  );
  return rows.map((r) => ({
    id: r.id,
    service: r.service,
    who: r.who,
    email: r.email,
    note: r.note,
    createdAt: r.created_at,
  }));
}

/** Asking for a service with "Request access": once at a time per service. */
async function requestAccess(mentee, body = {}) {
  const serviceId = checkId(body.serviceId, 'service');
  const note = text(body.note, 'Note', LIMITS.note, false);
  const { rows } = await db.query(
    'select id, ask_email from resource_services where id = $1 and access and not hidden',
    [serviceId]
  );
  if (!rows.length) throw new HttpError(404, 'No such service');
  let email = null;
  if (rows[0].ask_email) {
    email = text(body.email, 'Email', 254, true).toLowerCase();
    if (!EMAIL.test(email)) throw new HttpError(400, 'Enter a valid email', { field: 'Email' });
  }
  try {
    await db.query(
      'insert into resource_access (service_id, requested_by, note, email) values ($1, $2, $3, $4)',
      [serviceId, mentee.id, note, email]
    );
  } catch (err) {
    if (err && (err.code === '23505' || /unique/i.test(err.message || ''))) {
      throw new HttpError(409, 'You have already asked: the direttivo will get back to you');
    }
    throw err;
  }
  await audit.record(actorOf(mentee), 'resources-access', serviceId, { asked: true });
  return menteeView(mentee);
}

/** The direttivo gives the access (done) or not (declined), with a note. */
async function decideAccess(user, id, body = {}) {
  await access.authorize(user, 'resources_admin', { fresh: true });
  checkId(id);
  const done = body.done === true;
  const note = text(body.note, 'Note', LIMITS.note, false);
  const { rows } = await db.query(
    `update resource_access set status = $2, decided_by = $3, decided_name = $4,
       decided_at = now(), decided_note = $5
     where id = $1 and status = 'pending' returning service_id`,
    [id, done ? 'done' : 'declined', user.id, user.name, note || null]
  );
  if (!rows.length) throw new HttpError(409, 'Someone has already answered this');
  await audit.record(user, 'resources-access', id, {
    service: rows[0].service_id,
    result: done ? 'done' : 'declined',
  });
  return boardView(user);
}

/** A service added (no id) or changed by the direttivo. */
async function saveService(user, body = {}) {
  await access.authorize(user, 'resources_admin', { fresh: true });
  const name = text(body.name, 'Name', SERVICE_LIMITS.name, true);
  const description = text(body.description, 'What it is for', SERVICE_LIMITS.description, false);
  const how = text(body.how, 'How to get it', SERVICE_LIMITS.how, false);
  const link = cleanLink(body.link);
  const accessible = body.access === true;
  const askEmail = accessible && body.askEmail === true;
  const hidden = body.hidden === true;
  const position = Number.isInteger(body.position) ? Math.max(0, Math.min(body.position, 999)) : 0;
  let id = body.id;
  if (id) {
    checkId(id, 'service');
    const { rows } = await db.query(
      `update resource_services set name = $2, description = $3, how = $4, link = $5,
         access = $6, hidden = $7, position = $8, updated_by = $9, updated_by_name = $10,
         ask_email = $11, updated_at = now()
       where id = $1 returning id`,
      [id, name, description, how, link, accessible, hidden, position, user.id, user.name, askEmail]
    );
    if (!rows.length) throw new HttpError(404, 'No such service');
  } else {
    const { rows } = await db.query(
      `insert into resource_services
         (name, description, how, link, access, hidden, position, updated_by, updated_by_name, ask_email)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
      [name, description, how, link, accessible, hidden, position, user.id, user.name, askEmail]
    );
    id = rows[0].id;
  }
  await audit.record(user, 'resources-service', id, { access: accessible, hidden });
  return boardView(user);
}

/** For the sidebar's count: requests the direttivo has to act on. */
async function boardTodo() {
  const { rows } = await db.query(
    `select (select count(*) from resource_requests where status in ('board', 'approved'))
          + (select count(*) from resource_access where status = 'pending') as n`
  );
  return Number(rows[0].n);
}

module.exports = {
  CATEGORIES,
  DEFAULT_CAP_CENTS,
  MAX_PER_DAY,
  menteeView,
  createRequest,
  withdrawRequest,
  mentorDecide,
  boardView,
  boardDecide,
  markPaid,
  setCap,
  setTotal,
  preview,
  startTest,
  exportCsv,
  requestAccess,
  decideAccess,
  saveService,
  boardTodo,
};
