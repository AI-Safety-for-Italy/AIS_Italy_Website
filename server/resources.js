// The mentee resources ("rapid grants"): what the mentorship projects ask to
// spend, who approved it, and what was paid.
//
// Nothing is handed to the projects. A project is the pairs of the board's
// projects track (crm_matches) with the same lead mentor: its mentees share
// one cap, €500 unless the direttivo sets another (resource_caps). A mentee
// asks, one of its mentors decides, and the direttivo buys or reimburses
// centrally. Career orientation pairs have no budget. Two sides:
//
//   /mentee/ (api/app/mentee, server/mentee-auth.js): the mentees and mentors,
//     signed in with their Discord roles, see their own projects only. Which
//     projects are theirs comes from the board: their Discord account linked
//     to a person key (their card on the mentorship board, or
//     community_members), or their verified Discord email.
//   /app/resources/ (api/app/resources): the direttivo, holding
//     `resources_admin`, sees every project, approves what needs it, marks
//     what was paid and sets the caps.
//
// The rules, all checked here and never only on the page:
//   - a mentee asks for their own project only, and sees what the project's
//     other mentees asked; a mentor decides on their own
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
// use each, and for some a "Request access", no amount (resource_access).
// It goes to the direttivo; for a service for mentees only (Claude), to the
// mentee's mentor first.

const db = require('./db');
const { HttpError } = require('./http');
const access = require('./access');
const audit = require('./crm/audit');
const crm = require('./crm/crypto');
const mentorship = require('./crm/mentorship');
const menteeAuth = require('./mentee-auth');
const orfeo = require('./orfeo');
const guideLib = require('./cluster-guide');

const CATEGORIES = [
  { key: 'orfeo', label: 'GPU budget on the Compute Cluster', board: true },
  { key: 'compute', label: 'Other compute (cloud GPU)', board: true },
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
const MAX_AMOUNT_CENTS = 1000000; // €10,000 for one request
const MAX_CAP_CENTS = 10000000;
const MAX_PER_DAY = 20; // requests one person may make in 24 hours
const LIMITS = { title: 200, reason: 4000, link: 500, note: 1000 };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// A request for a service the direttivo answers: pending, and past the
// mentor when it had to go to one (resource_access, alias a).
const PAST_MENTOR = "status = 'pending' and (match_id is null or mentor_at is not null)";
const SERVICE_LIMITS = { name: 80, description: 500, how: 2000 };
const ID = /^[0-9a-f-]{36}$/i;
// A project is known by its lead mentor's person key (crm/crypto.personKey).
const PROJECT_KEY = /^[A-Za-z0-9_-]{8,64}$/;
const OPEN = ['mentor', 'board'];
const SETTINGS_KEY = 'resources';

// ── Small helpers ────────────────────────────────────────────────────────────

function text(value, label, max, required) {
  const s = String(value == null ? '' : value).trim();
  if (required && !s) throw new HttpError(400, `${label} is required`, { field: label });
  if (s.length > max) throw new HttpError(400, `${label} is too long`, { field: label });
  return s;
}

/** Euros (a number or "12.50") to cents, within 1 cent and `max`. */
function cents(value, label, max, { zero = false } = {}) {
  const s = String(value == null ? '' : value)
    .trim()
    .replace(/^[€$]\s*|\s*€$/g, '')
    .replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new HttpError(400, `${label}: enter an amount in euros`);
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

/** Cents as euros, for the messages: €12, €12.50. */
function eur(c) {
  return `€${c % 100 ? (c / 100).toFixed(2) : c / 100}`;
}

/** The audit trail names someone of /mentee/ as such. */
function actorOf(mentee) {
  return { id: mentee.id, name: `${mentee.name} (mentee page)` };
}

async function settings(conn = db) {
  const { rows } = await conn.query('select value from app_settings where key = $1', [
    SETTINGS_KEY,
  ]);
  const value = (rows[0] && rows[0].value) || {};
  return {
    totalCents: Number.isInteger(value.totalCents) ? value.totalCents : DEFAULT_TOTAL_CENTS,
    // The part of the total kept for the Compute Cluster: the GPU budgets of
    // the projects come out of it, not out of their caps.
    gpuPoolCents: Number.isInteger(value.gpuPoolCents) ? value.gpuPoolCents : 0,
    // Every project's budget unless the direttivo sets it apart (resource_caps).
    defaultCapCents: Number.isInteger(value.defaultCapCents)
      ? value.defaultCapCents
      : DEFAULT_CAP_CENTS,
  };
}

/** What a project's requests hold of its budget: waiting for the direttivo, approved, paid. */
async function committedOf(conn, projectKey) {
  const { rows } = await conn.query(
    `select coalesce(sum(amount_cents), 0)::int as n from resource_requests
     where project_key = $1 and status in ('board', 'approved', 'paid')`,
    [projectKey]
  );
  return rows[0].n;
}

/** Changes to the GPU pool, and what is given from it, one at a time. */
function lockPool(tx) {
  return tx.query("select pg_advisory_xact_lock(hashtext('resources-gpu-pool'))");
}

/**
 * The GPU pool given out: every project's GPU budget (given straight, plus
 * approved GPU requests), and what is left to give. `tx` to read it inside
 * a transaction that holds the settings row.
 */
async function gpuPool(conn = db) {
  const conf = await settings(conn);
  const { rows } = await conn.query(
    `select
       (select coalesce(sum(gpu_cents), 0) from resource_caps)::int as given,
       (select coalesce(sum(amount_cents), 0) from resource_requests
         where category = 'orfeo' and status in ('approved', 'paid'))::int as granted`
  );
  const allocated = rows[0].given + rows[0].granted;
  return { pool: conf.gpuPoolCents, allocated, left: conf.gpuPoolCents - allocated };
}

/**
 * The sums of a project's budget, in cents: one account for everything,
 * GPU time included (asked, or given straight by the direttivo).
 */
function totals(requests, capCents, givenCents = 0) {
  const sum = (statuses) =>
    requests.filter((r) => statuses.includes(r.status)).reduce((n, r) => n + r.amount_cents, 0);
  const paid = sum(['paid']);
  const approved = sum(['approved']) + givenCents;
  const waiting = sum(OPEN);
  return { cap: capCents, paid, approved, waiting, left: capCents - paid - approved - waiting };
}

function decision(by, at, note) {
  return at ? { name: by, at, note: note || '' } : null;
}

function shapeRequest(r, can = {}, people = null) {
  return {
    id: r.id,
    // Which of the project's mentees asked.
    by: people ? nameOf(people, 'mentee', r.requester_key) : '',
    title: r.title,
    category: r.category,
    amount: r.amount_cents,
    reason: r.reason,
    link: r.link,
    gpuType: r.gpu_type || null,
    gpuHours: r.gpu_hours == null ? null : Number(r.gpu_hours),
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
function shapeProject(project, people, requestsRaw, requests, extra = {}) {
  const cap = project.cap_cents;
  // Its pairs now; when all have ended, the last it had.
  const live = project.matches.filter((m) => m.status === 'active');
  const shown = live.length ? live : project.matches;
  const unique = (list) => [...new Set(list)];
  const mentees = unique(shown.map((m) => m.mentee_key)).map((k) => nameOf(people, 'mentee', k));
  const mentors = unique([project.key, ...shown.flatMap((m) => m.co_mentors || [])]).map((k) =>
    nameOf(people, 'mentor', k)
  );
  const lead = people.get(`mentor:${project.key}`);
  return {
    id: project.key,
    title: (lead && lead.project) || `Project of ${mentors[0]}`,
    active: live.length > 0,
    mentees,
    mentors,
    totals: totals(requestsRaw, cap, project.gpu_cents || 0),
    byPerson: byPerson(shown, people, requestsRaw, extra.orfeo),
    requests,
    ...extra,
  };
}

/**
 * Who of the project used what of its one budget: per mentee, the expenses
 * approved or paid, those still waiting, and the GPU budget they asked for on
 * the Compute Cluster (what they ran there is in `orfeo.people`). A count, not a
 * cap: the budget stays the project's.
 */
function byPerson(matches, people, requestsRaw, usage) {
  const ran = (usage && usage.people) || [];
  const keys = [
    ...new Set([
      ...matches.map((m) => m.mentee_key),
      ...requestsRaw.map((r) => r.requester_key),
      ...ran.map((c) => c.personKey).filter(Boolean),
    ]),
  ];
  const rows = keys.map((key) => {
    const mine = requestsRaw.filter((r) => r.requester_key === key);
    const sum = (test) => mine.filter(test).reduce((n, r) => n + r.amount_cents, 0);
    const done = (r) => ['approved', 'paid'].includes(r.status);
    return {
      name: nameOf(people, 'mentee', key),
      spent: sum((r) => r.category !== 'orfeo' && done(r)),
      waiting: sum((r) => r.category !== 'orfeo' && OPEN.includes(r.status)),
      gpu: sum((r) => r.category === 'orfeo' && done(r)),
      // Their usernames' jobs on the Compute Cluster, when it is shown.
      cluster: usage ? clusterOf(ran.filter((c) => c.personKey === key)) : null,
    };
  });
  // A username nobody on the board stands for: its jobs still count.
  for (const c of ran.filter((x) => !x.personKey)) {
    rows.push({ name: c.username, spent: 0, waiting: 0, gpu: 0, cluster: clusterOf([c]) });
  }
  return rows;
}

/** One person's GPU time, over their usernames (one, normally). */
function clusterOf(list) {
  if (!list.length) return null;
  const hours = {};
  for (const c of list)
    for (const [k, n] of Object.entries(c.hours)) hours[k] = (hours[k] || 0) + n;
  return {
    usernames: list.map((c) => c.username),
    usedCents: list.reduce((n, c) => n + c.usedCents, 0),
    running: list.reduce((n, c) => n + c.running, 0),
    hours,
  };
}

/** The requests of these projects, newest first. */
async function requestsOf(projectKeys) {
  if (!projectKeys.length) return [];
  const { rows } = await db.query(
    `select r.*, u.discord_id as requester_discord from resource_requests r
     join resource_users u on u.id = r.requested_by
     where r.project_key = any($1::text[]) order by r.created_at desc`,
    [projectKeys]
  );
  return rows;
}

/** The caps the direttivo set, and the GPU budget given straight, by project. */
async function capsOf(projectKeys) {
  if (!projectKeys.length) return new Map();
  const { rows } = await db.query(
    `select project_key, cap_cents, coalesce(gpu_cents, 0)::int as gpu_cents
     from resource_caps where project_key = any($1::text[])`,
    [projectKeys]
  );
  return new Map(rows.map((r) => [r.project_key, r]));
}

/**
 * Pairs of the projects track, made into projects: those with the same lead
 * mentor are one project, its mentees sharing the budget. In the pairs' order.
 */
async function groupProjects(matches) {
  const byKey = new Map();
  for (const m of matches) {
    if (m.track !== 'projects') continue;
    if (!byKey.has(m.mentor_key)) byKey.set(m.mentor_key, { key: m.mentor_key, matches: [] });
    byKey.get(m.mentor_key).matches.push(m);
  }
  const [caps, conf] = await Promise.all([capsOf([...byKey.keys()]), settings()]);
  return [...byKey.values()].map((p) => {
    const c = caps.get(p.key) || {};
    return {
      ...p,
      // Without a cap of its own, the default of Settings.
      cap_cents: c.cap_cents == null ? conf.defaultCapCents : c.cap_cents,
      custom_cap: c.cap_cents != null,
      gpu_cents: c.gpu_cents || 0,
    };
  });
}

/** Everyone a page names: the projects' people and who asked. */
function peopleKeys(projects, requestsRaw = []) {
  return [
    ...projects.flatMap((p) =>
      p.matches.flatMap((m) => [m.mentee_key, m.mentor_key, ...(m.co_mentors || [])])
    ),
    ...requestsRaw.map((r) => r.requester_key),
  ];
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
  // Or linked by hand on their card (server/crm/mentorship.js).
  const linked = await db.query('select person_key from crm_discord_links where discord_id = $1', [
    mentee.discordId,
  ]);
  linked.rows.forEach((r) => keys.add(r.person_key));
  // The email Discord vouches for (discord.verify keeps verified ones only).
  if (mentee.email) {
    const key = crm.personKey(mentee.email);
    if (key) keys.add(key);
  }
  return [...keys];
}

/**
 * Their active pairs, on any track, each with how they take part: asMentee
 * (with the Mentee role, its mentee) and asMentor (with the Mentor role, one
 * of its mentors). Then the projects these make, each with every active pair
 * of it, theirs or not, and asMentee / asMentor the same way.
 */
async function projectsOf(mentee) {
  const keys = await keysOf(mentee);
  if (!keys.length) return { keys, matches: [], projects: [] };
  const isMentor = (m) => [m.mentor_key, ...(m.co_mentors || [])].some((k) => keys.includes(k));
  const sides = (m) => ({
    asMentee: mentee.sides.mentee && keys.includes(m.mentee_key),
    asMentor: mentee.sides.mentor && isMentor(m),
  });
  const { rows } = await db.query(
    `select * from crm_matches
     where status = 'active'
       and (mentee_key = any($1::text[]) or mentor_key = any($1::text[])
            or co_mentors && $1::text[])
     order by created_at`,
    [keys]
  );
  const matches = rows.map((m) => ({ ...m, ...sides(m) })).filter((m) => m.asMentee || m.asMentor);
  const leads = [
    ...new Set(matches.filter((m) => m.track === 'projects').map((m) => m.mentor_key)),
  ];
  if (!leads.length) return { keys, matches, projects: [] };
  const { rows: all } = await db.query(
    `select * from crm_matches
     where status = 'active' and track = 'projects' and mentor_key = any($1::text[])
     order by created_at`,
    [leads]
  );
  const projects = (await groupProjects(all))
    .map((p) => {
      const mine = p.matches.map(sides);
      return {
        ...p,
        asMentee: mine.some((s) => s.asMentee),
        asMentor: mine.some((s) => s.asMentor),
      };
    })
    .filter((p) => p.asMentee || p.asMentor);
  return { keys, matches, projects };
}

function checkProject(key) {
  if (!PROJECT_KEY.test(String(key || ''))) throw new HttpError(400, 'Which project?');
  return String(key);
}

// ── /mentee/ ─────────────────────────────────────────────────────────────────

/** Everything /mentee/ shows the person signed in. */
async function menteeView(mentee) {
  const { keys, matches, projects } = await projectsOf(mentee);
  const raw = await requestsOf(projects.map((p) => p.key));
  const [people, services, accessToDecide, orfeoConf, myOrfeo] = await Promise.all([
    mentorship.peopleOf(peopleKeys(projects, raw)),
    servicesFor(mentee, matches),
    accessForMentor(mentee, matches),
    orfeo.settings(),
    orfeo.mineOf(mentee),
  ]);
  // ORFEO hidden: no tab, no GPU requests, no email to ask ORFEO with.
  const gpu = orfeoConf.visible;
  const usage = gpu
    ? await orfeo.usageOf(
        projects.map((p) => p.key),
        orfeoConf
      )
    : new Map();
  return {
    me: {
      name: mentee.name,
      avatarUrl: mentee.avatarUrl,
      sides: mentee.sides,
      email: mentee.email || '',
      test: Boolean(mentee.testKey),
    },
    categories: gpu ? CATEGORIES : CATEGORIES.filter((c) => c.key !== 'orfeo'),
    services: gpu ? services : services.filter((sv) => sv.key !== 'ais4i_email'),
    orfeo: gpu ? { ...orfeo.publicSettings(orfeoConf), mine: myOrfeo } : null,
    // Paired on the board, if on no project (career orientation).
    paired: matches.length > 0,
    accessToDecide,
    projects: projects.map((p) => {
      const mine = raw.filter((r) => r.project_key === p.key);
      const requests = mine.map((r) =>
        shapeRequest(
          r,
          {
            decide: p.asMentor && r.status === 'mentor' && !keys.includes(r.requester_key),
            withdraw: r.requested_by === mentee.id && OPEN.includes(r.status),
          },
          people
        )
      );
      return shapeProject(p, people, mine, requests, {
        role: p.asMentee ? 'mentee' : 'mentor',
        canRequest: p.asMentee,
        orfeo: usage.get(p.key) || null,
      });
    }),
  };
}

/** A new request, by one of the project's mentees. */
async function createRequest(mentee, body = {}) {
  const projectKey = checkProject(body.project);
  const { keys, projects } = await projectsOf(mentee);
  const project = projects.find((p) => p.key === projectKey);
  if (!project || !project.asMentee) throw new HttpError(403, 'This is not your project');
  // Their own pair in it: who asked, for the record.
  const pair = project.matches.find((m) => keys.includes(m.mentee_key));
  const category = String(body.category || '');
  if (!CATEGORY_KEYS.includes(category)) throw new HttpError(400, 'Pick a kind of expense');
  if (category === 'orfeo' && !(await orfeo.settings()).visible) {
    throw new HttpError(400, 'GPU time on the Compute Cluster is not open yet');
  }
  // ORFEO: a budget in euros, spent by any GPU at its price an hour.
  const gpu = category === 'orfeo';
  const title = gpu
    ? text(body.title, 'What you need', LIMITS.title, false) || 'GPU budget on the Compute Cluster'
    : text(body.title, 'What you need', LIMITS.title, true);
  const amount = cents(body.amount, 'Amount', MAX_AMOUNT_CENTS);
  if (amount > MAX_AMOUNT_CENTS) throw new HttpError(400, 'Amount is out of range');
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
       (match_id, project_key, requested_by, requester_key, title, category, amount_cents,
        reason, link)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
    [pair.id, projectKey, mentee.id, pair.mentee_key, title, category, amount, reason, link]
  );
  await audit.record(actorOf(mentee), 'resources-request', rows[0].id, {
    project: projectKey,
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
  const mentorOf = new Set(projects.filter((p) => p.asMentor).map((p) => p.key));

  const outcome = await db.transaction(async (tx) => {
    const { rows } = await tx.query('select * from resource_requests where id = $1 for update', [
      id,
    ]);
    const r = rows[0];
    if (!r || !mentorOf.has(r.project_key)) throw new HttpError(404, 'No such request');
    if (keys.includes(r.requester_key)) {
      throw new HttpError(403, 'You cannot decide on your own request');
    }
    if (r.status !== 'mentor') throw new HttpError(409, 'Someone has already decided on this');
    let status = 'rejected';
    if (approve) {
      // The project's row first, then its sums: approvals of the same project
      // wait for each other here.
      await tx.query(
        'insert into resource_caps (project_key) values ($1) on conflict (project_key) do nothing',
        [r.project_key]
      );
      const { rows: caps } = await tx.query(
        'select cap_cents, coalesce(gpu_cents, 0)::int as gpu from resource_caps where project_key = $1 for update',
        [r.project_key]
      );
      const committed = await committedOf(tx, r.project_key);
      const cap =
        caps[0].cap_cents == null ? (await settings(tx)).defaultCapCents : caps[0].cap_cents;
      // One account: GPU time too (and a GPU budget always goes to the direttivo).
      const over = committed + caps[0].gpu + r.amount_cents > cap;
      status = BOARD_CATEGORIES.includes(r.category) || over ? 'board' : 'approved';
    }
    await tx.query(
      `update resource_requests set status = $2, mentor_by = $3, mentor_name = $4,
         mentor_at = now(), mentor_note = $5, updated_at = now() where id = $1`,
      [id, status, mentee.id, mentee.name, note || null]
    );
    return { status, project: r.project_key };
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
    `select m.* from crm_matches m
     where m.track = 'projects'
       and (m.status = 'active'
            or exists (select 1 from resource_requests r where r.project_key = m.mentor_key))
     order by m.created_at`
  );
  const groups = await groupProjects(matches);
  const raw = await requestsOf(groups.map((p) => p.key));
  const [people, conf, services, accessQueue, usage, orfeoBoard] = await Promise.all([
    mentorship.peopleOf(peopleKeys(groups, raw)),
    settings(),
    allServices(),
    accessRequests(),
    orfeo.usageOf(groups.map((p) => p.key)),
    orfeo.boardExtras(user),
  ]);
  const projects = groups.map((p) => {
    const mine = raw.filter((r) => r.project_key === p.key);
    return shapeProject(
      p,
      people,
      mine,
      mine.map((r) => shapeRequest(r, {}, people)),
      { orfeo: usage.get(p.key) }
    );
  });
  const sum = (statuses, gpu = null) =>
    raw
      .filter((r) => statuses.includes(r.status))
      .filter((r) => gpu === null || (r.category === 'orfeo') === gpu)
      .reduce((n, r) => n + r.amount_cents, 0);
  const paid = sum(['paid'], false);
  // A GPU budget on ORFEO is spent, never paid: it comes out of the GPU pool,
  // set apart from the total in Settings.
  const approved = sum(['approved'], false);
  const pool = await gpuPool();
  const waiting = sum(OPEN, false);
  await audit.record(user, 'resources-list', null, { projects: projects.length });
  return {
    categories: CATEGORIES,
    budget: {
      total: conf.totalCents,
      paid,
      approved,
      // The pool, what of it the projects have and what is left to give.
      gpuPool: pool.pool,
      gpu: pool.allocated,
      gpuLeft: pool.left,
      gpuWaiting: sum(OPEN, true),
      waiting,
      waitingBoard: sum(['board'], false),
      gpuWaitingBoard: sum(['board'], true),
      left: conf.totalCents - paid - approved - Math.max(pool.pool, pool.allocated) - waiting,
      capsGiven: projects.filter((p) => p.active).reduce((n, p) => n + p.totals.cap, 0),
    },
    defaultCap: conf.defaultCapCents,
    testing: menteeAuth.testingAllowed(),
    projects,
    services,
    access: accessQueue,
    orfeo: orfeoBoard,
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
    if (approve && r.category === 'orfeo') {
      // One at a time on the pool.
      await lockPool(tx);
      const pool = await gpuPool(tx);
      if (r.amount_cents > pool.left)
        throw new HttpError(
          409,
          `The GPU pool has ${eur(Math.max(0, pool.left))} left to give: raise it in Settings first`
        );
    }
    const status = approve ? 'approved' : 'rejected';
    await tx.query(
      `update resource_requests set status = $2, board_by = $3, board_name = $4,
         board_at = now(), board_note = $5, updated_at = now() where id = $1`,
      [id, status, user.id, user.name, note || null]
    );
    return { status, project: r.project_key };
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
     where id = $1 and status = 'approved' and category <> 'orfeo'
     returning project_key, amount_cents`,
    [id, user.id, user.name]
  );
  if (!rows.length) throw new HttpError(409, 'Only an approved request can be marked as paid');
  await audit.record(user, 'resources-paid', id, {
    project: rows[0].project_key,
    amountCents: rows[0].amount_cents,
  });
  return boardView(user);
}

/** A project's cap, in euros. */
async function setCap(user, projectKey, body = {}) {
  await access.authorize(user, 'resources_admin', { fresh: true });
  checkProject(projectKey);
  const cap = cents(body.cap, 'Cap', MAX_CAP_CENTS, { zero: true });
  const { rows } = await db.query(
    `select 1 from crm_matches where mentor_key = $1 and track = 'projects' limit 1`,
    [projectKey]
  );
  if (!rows.length) throw new HttpError(404, 'No such project');
  await db.query(
    `insert into resource_caps (project_key, cap_cents, updated_by, updated_by_name)
     values ($1, $2, $3, $4)
     on conflict (project_key) do update set cap_cents = excluded.cap_cents,
       updated_by = excluded.updated_by, updated_by_name = excluded.updated_by_name,
       updated_at = now()`,
    [projectKey, cap, user.id, user.name]
  );
  await audit.record(user, 'resources-cap', projectKey, { capCents: cap });
  return boardView(user);
}

/**
 * The budget of the whole programme, in euros, and the part of it kept for
 * the Compute Cluster (the GPU pool). Either may be left out.
 */
async function setTotal(user, body = {}) {
  await access.authorize(user, 'resources_admin', { fresh: true });
  const conf = await settings();
  const total =
    body.total === undefined
      ? conf.totalCents
      : cents(body.total, 'Total budget', 100000000, { zero: true });
  const pool =
    body.gpuPool === undefined
      ? conf.gpuPoolCents
      : cents(body.gpuPool, 'GPU pool', 100000000, { zero: true });
  if (pool > total)
    throw new HttpError(400, 'The GPU pool is part of the total: it cannot be more');
  const defaultCap =
    body.defaultCap === undefined
      ? conf.defaultCapCents
      : cents(body.defaultCap, 'Default budget', MAX_CAP_CENTS, { zero: true });
  await db.transaction(async (tx) => {
    await lockPool(tx);
    const given = (await gpuPool(tx)).allocated;
    if (pool < given)
      throw new HttpError(
        409,
        `The projects already have ${eur(given)} of GPU budget: the pool cannot be less`
      );
    await tx.query(
      `insert into app_settings (key, value) values ($1, $2)
       on conflict (key) do update set value = app_settings.value || excluded.value, updated_at = now()`,
      [SETTINGS_KEY, { totalCents: total, gpuPoolCents: pool, defaultCapCents: defaultCap }]
    );
  });
  await audit.record(user, 'resources-settings', null, {
    totalCents: total,
    gpuPoolCents: pool,
    defaultCapCents: defaultCap,
  });
  return boardView(user);
}

/** A project's GPU budget given straight from the GPU pool, in euros (0 takes it back). */
async function setGpu(user, projectKey, body = {}) {
  await access.authorize(user, 'resources_admin', { fresh: true });
  checkProject(projectKey);
  const amount = cents(body.gpu, 'GPU budget', MAX_CAP_CENTS * 20, { zero: true });
  const { rows } = await db.query(
    `select 1 from crm_matches where mentor_key = $1 and track = 'projects' limit 1`,
    [projectKey]
  );
  if (!rows.length) throw new HttpError(404, 'No such project');
  await db.transaction(async (tx) => {
    await lockPool(tx);
    const { rows: had } = await tx.query(
      'select cap_cents, coalesce(gpu_cents, 0)::int as n from resource_caps where project_key = $1',
      [projectKey]
    );
    const before = had[0] ? had[0].n : 0;
    // One account: what is given comes out of the project's budget too.
    const cap =
      had[0] && had[0].cap_cents != null ? had[0].cap_cents : (await settings(tx)).defaultCapCents;
    const room = cap - (await committedOf(tx, projectKey));
    if (amount > room)
      throw new HttpError(
        409,
        `The project has ${eur(Math.max(0, room))} of its budget free: raise its budget first`
      );
    const pool = await gpuPool(tx);
    if (amount - before > pool.left)
      throw new HttpError(
        409,
        `The GPU pool has ${eur(Math.max(0, pool.left))} left to give: raise it in Settings first`
      );
    await tx.query(
      `insert into resource_caps (project_key, gpu_cents, updated_by, updated_by_name)
       values ($1, $2, $3, $4)
       on conflict (project_key) do update set gpu_cents = excluded.gpu_cents,
         updated_by = excluded.updated_by, updated_by_name = excluded.updated_by_name,
         updated_at = now()`,
      [projectKey, amount, user.id, user.name]
    );
  });
  await audit.record(user, 'resources-gpu', projectKey, { gpuCents: amount });
  return boardView(user);
}

/** A project of the board, its pairs active or, when none is, all it had. */
async function boardProject(projectKey) {
  checkProject(projectKey);
  const { rows } = await db.query(
    `select * from crm_matches where mentor_key = $1 and track = 'projects'
     order by created_at`,
    [projectKey]
  );
  if (!rows.length) throw new HttpError(404, 'No such project');
  return (await groupProjects(rows))[0];
}

/** "See as the mentee": one project as /mentee/ shows it, read-only. */
async function preview(user, projectKey, side) {
  const role = side === 'mentor' ? 'mentor' : 'mentee';
  await access.authorize(user, 'resources_admin');
  const project = await boardProject(projectKey);
  const raw = await requestsOf([project.key]);
  const [people, services, conf, usage] = await Promise.all([
    mentorship.peopleOf(peopleKeys([project], raw)),
    allServices(),
    orfeo.settings(),
    orfeo.usageOf([project.key]),
  ]);
  await audit.record(user, 'resources-view', project.key, null);
  return {
    preview: true,
    categories: conf.visible ? CATEGORIES : CATEGORIES.filter((c) => c.key !== 'orfeo'),
    orfeo: conf.visible ? { ...orfeo.publicSettings(conf), mine: null } : null,
    // As /mentee/ shows them: the visible ones, nobody's request on them.
    services: services
      .filter((sv) => !sv.hidden && (role === 'mentee' || !sv.menteesOnly))
      .filter((sv) => conf.visible || sv.key !== 'ais4i_email')
      .map((sv) => ({ ...sv, mine: null })),
    accessToDecide: [],
    projects: [
      shapeProject(
        project,
        people,
        raw,
        raw.map((r) => shapeRequest(r, {}, people)),
        { role, canRequest: false, orfeo: conf.visible ? usage.get(project.key) : null }
      ),
    ],
  };
}

/**
 * On dev only: signs this direttivo member in on /mentee/ as a mentee (the
 * first) or the lead mentor of a project, to try the page for real. The row
 * of resource_users to sign in (mentee-auth.startTest).
 */
async function startTest(user, projectKey, side) {
  await access.authorize(user, 'resources_admin');
  if (!menteeAuth.testingAllowed()) throw new HttpError(404, 'Not found');
  if (side !== 'mentee' && side !== 'mentor') throw new HttpError(400, 'Choose mentee or mentor');
  const project = await boardProject(projectKey);
  const pair = project.matches.find((m) => m.status === 'active') || project.matches[0];
  const key = side === 'mentor' ? project.key : pair.mentee_key;
  const people = await mentorship.peopleOf([key]);
  const label = nameOf(people, side, key);
  await audit.record(user, 'resources-test', project.key, { side });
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
    'Asked by',
    'Request',
    'Kind',
    'Amount (EUR)',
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
        r.by,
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
    key: s.key || null,
    name: s.name,
    description: s.description,
    how: s.how,
    link: s.link,
    access: s.access,
    askEmail: s.ask_email,
    menteesOnly: s.mentees_only,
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

/**
 * The visible services, each with this person's latest request for it. A
 * service for mentees only is shown only to the mentee of a pair.
 */
async function servicesFor(mentee, matches) {
  const { rows } = await db.query(
    `select s.*, a.status as my_status, a.created_at as my_at, a.decided_note as my_note,
       a.decided_name as my_by, a.match_id as my_match, a.mentor_at as my_mentor_at
     from resource_services s
     left join lateral (
       select status, created_at, decided_note, decided_name, match_id, mentor_at
       from resource_access
       where service_id = s.id and requested_by = $1 order by created_at desc limit 1
     ) a on true
     where not s.hidden order by s.position, s.name`,
    [mentee.id]
  );
  const asMentee = matches.some((m) => m.asMentee);
  return rows
    .filter((s) => asMentee || !s.mentees_only)
    .map((s) => ({
      ...shapeService(s),
      mine: s.my_status
        ? {
            // pending, at the mentor while no mentor has approved it
            status:
              s.my_status === 'pending' && s.my_match && !s.my_mentor_at ? 'mentor' : s.my_status,
            at: s.my_at,
            note: s.my_note || '',
            by: s.my_by || '',
          }
        : null,
    }));
}

/** The requests for a service waiting for this mentor, from their mentees. */
async function accessForMentor(mentee, matches) {
  const ids = matches.filter((m) => m.asMentor).map((m) => m.id);
  if (!ids.length) return [];
  const { rows } = await db.query(
    `select a.id, a.match_id, a.note, a.created_at, s.name as service, u.name as who
     from resource_access a
     join resource_services s on s.id = a.service_id
     join resource_users u on u.id = a.requested_by
     where a.status = 'pending' and a.mentor_at is null and a.match_id = any($1::uuid[])
       and a.requested_by <> $2
     order by a.created_at`,
    [ids, mentee.id]
  );
  return rows.map((r) => ({
    id: r.id,
    matchId: r.match_id,
    service: r.service,
    who: r.who,
    note: r.note,
    createdAt: r.created_at,
  }));
}

/** The direttivo's queue: who asked for which service, newest last. */
async function accessRequests() {
  const { rows } = await db.query(
    `select a.id, a.note, a.email, a.status, a.created_at, a.mentor_name,
       s.name as service, u.name as who
     from resource_access a
     join resource_services s on s.id = a.service_id
     join resource_users u on u.id = a.requested_by
     where ${PAST_MENTOR} order by a.created_at`
  );
  return rows.map((r) => ({
    id: r.id,
    service: r.service,
    who: r.who,
    email: r.email,
    mentor: r.mentor_name || null,
    note: r.note,
    createdAt: r.created_at,
  }));
}

/** Asking for a service with "Request access": once at a time per service. */
async function requestAccess(mentee, body = {}) {
  const serviceId = checkId(body.serviceId, 'service');
  const note = text(body.note, 'Note', LIMITS.note, false);
  const { rows } = await db.query(
    'select id, key, ask_email, mentees_only from resource_services where id = $1 and access and not hidden',
    [serviceId]
  );
  if (!rows.length) throw new HttpError(404, 'No such service');
  // The association email is asked for the Compute Cluster: only once it is shown.
  if (rows[0].key === 'ais4i_email' && !(await orfeo.settings()).visible)
    throw new HttpError(404, 'No such service');
  // For mentees only: asked as the mentee of a pair, whose mentor answers.
  let matchId = null;
  if (rows[0].mentees_only) {
    const { matches } = await projectsOf(mentee);
    const mine = matches.find((m) => m.asMentee);
    if (!mine) throw new HttpError(403, 'This is for mentees paired with a mentor');
    matchId = mine.id;
  }
  let email = null;
  if (rows[0].ask_email) {
    email = text(body.email, 'Email', 254, true).toLowerCase();
    if (!EMAIL.test(email)) throw new HttpError(400, 'Enter a valid email', { field: 'Email' });
  }
  try {
    await db.query(
      `insert into resource_access (service_id, requested_by, note, email, match_id)
       values ($1, $2, $3, $4, $5)`,
      [serviceId, mentee.id, note, email, matchId]
    );
  } catch (err) {
    if (err && (err.code === '23505' || /unique/i.test(err.message || ''))) {
      throw new HttpError(409, 'You have already asked: you will get an answer');
    }
    throw err;
  }
  await audit.record(actorOf(mentee), 'resources-access', serviceId, {
    asked: true,
    project: matchId,
  });
  return menteeView(mentee);
}

/**
 * A mentor's answer to their mentee's request for a service: approved, it
 * reaches the direttivo; declined, it is declined.
 */
async function mentorAccess(mentee, id, body = {}) {
  checkId(id);
  const approve = body.approve === true;
  const note = text(body.note, 'Note', LIMITS.note, false);
  const { matches } = await projectsOf(mentee);
  const ids = matches.filter((m) => m.asMentor).map((m) => m.id);
  if (!ids.length) throw new HttpError(403, 'This is not your mentee');
  const { rows } = approve
    ? await db.query(
        `update resource_access set mentor_by = $3, mentor_name = $4, mentor_at = now()
         where id = $1 and status = 'pending' and mentor_at is null
           and match_id = any($2::uuid[]) and requested_by <> $3
         returning id, service_id`,
        [id, ids, mentee.id, mentee.name]
      )
    : await db.query(
        `update resource_access set status = 'declined', mentor_by = $3, mentor_name = $4,
           mentor_at = now(), decided_name = $4, decided_at = now(), decided_note = $5
         where id = $1 and status = 'pending' and mentor_at is null
           and match_id = any($2::uuid[]) and requested_by <> $3
         returning id, service_id`,
        [id, ids, mentee.id, mentee.name, note || null]
      );
  if (!rows.length) throw new HttpError(409, 'Someone has already answered this');
  await audit.record(actorOf(mentee), 'resources-access', id, {
    service: rows[0].service_id,
    result: approve ? 'mentor-approved' : 'declined',
  });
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
     where id = $1 and ${PAST_MENTOR} returning service_id`,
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
  const menteesOnly = body.menteesOnly === true;
  const hidden = body.hidden === true;
  const position = Number.isInteger(body.position) ? Math.max(0, Math.min(body.position, 999)) : 0;
  let id = body.id;
  if (id) {
    checkId(id, 'service');
    const { rows } = await db.query(
      `update resource_services set name = $2, description = $3, how = $4, link = $5,
         access = $6, hidden = $7, position = $8, updated_by = $9, updated_by_name = $10,
         ask_email = $11, mentees_only = $12, updated_at = now()
       where id = $1 returning id`,
      [
        id,
        name,
        description,
        how,
        link,
        accessible,
        hidden,
        position,
        user.id,
        user.name,
        askEmail,
        menteesOnly,
      ]
    );
    if (!rows.length) throw new HttpError(404, 'No such service');
  } else {
    const { rows } = await db.query(
      `insert into resource_services
         (name, description, how, link, access, hidden, position, updated_by, updated_by_name,
          ask_email, mentees_only)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
      [
        name,
        description,
        how,
        link,
        accessible,
        hidden,
        position,
        user.id,
        user.name,
        askEmail,
        menteesOnly,
      ]
    );
    id = rows[0].id;
  }
  await audit.record(user, 'resources-service', id, { access: accessible, hidden });
  return boardView(user);
}

// ── ORFEO (server/orfeo.js) ─────────────────────────────────────────────────

/**
 * A new token for the ORFEO checker, for one of their projects as mentee (the
 * first, unless they say which). The view, with the token (shown once).
 */
/**
 * The Compute Cluster guide (server/cluster-guide.js), one page and the list
 * of them: for the mentees and mentors signed in on /mentee/, while the
 * Compute Cluster is shown to them.
 */
async function clusterGuide(mentee, slug, origin) {
  const conf = await orfeo.settings();
  if (!conf.visible) throw new HttpError(404, 'The Compute Cluster guide is not open yet');
  return clusterGuideOf(conf, slug, origin);
}

/** The same guide, for the direttivo (`resources_admin`): hidden or not. */
async function clusterGuideBoard(user, slug, origin) {
  await access.authorize(user, 'resources_admin');
  return clusterGuideOf(await orfeo.settings(), slug, origin);
}

async function clusterGuideOf(conf, slug, origin) {
  return guideLib.guide(String(slug || ''), orfeo.publicSettings(conf), origin, await guidePages());
}

/** The guide's pages as edited, in their order; [] while it is still the files. */
async function guidePages(conn = db) {
  const { rows } = await conn.query(
    'select slug, body, updated_at, updated_by, updated_by_name from cluster_guide_pages order by position, slug'
  );
  return rows;
}

const GUIDE_BODY_MAX = 60000;
const GUIDE_SLUG = /^[a-z0-9][a-z0-9-]{0,59}$/;

/**
 * The editor's view of one page: its Markdown, who saved it last (and when,
 * to catch two people saving the same page), and whether it has an original.
 */
async function guideSource(user, slug) {
  await access.authorize(user, 'resources_admin');
  const stored = await guidePages();
  const list = stored.length ? stored : guideLib.originals();
  const page = list.find((p) => p.slug === slug) || list[0];
  return {
    slug: page.slug,
    body: page.body,
    updatedAt: page.updated_at || null,
    updatedBy: page.updated_by_name || null,
    hasOriginal: guideLib.original(page.slug) !== null,
    edited: stored.length > 0,
  };
}

/**
 * The direttivo edits the guide (`resources_admin`). Actions:
 *   guide-save { slug, body, base }   base: the updatedAt it was loaded with
 *   guide-new { title }                -> a page at the end, its slug from the title
 *   guide-move { slug, by: -1|1 }
 *   guide-delete { slug }
 *   guide-restore { slug }            -> back to its file
 *   guide-preview { body }            -> { title, html, outline }, nothing saved
 * Returns the page edited (guideSource), or the preview.
 */
async function guideEdit(user, action, body = {}, { origin } = {}) {
  await access.authorize(user, 'resources_admin', { fresh: action !== 'guide-preview' });
  const md = (v) => {
    const t = String(v == null ? '' : v).replace(/\r/g, '');
    if (t.length > GUIDE_BODY_MAX) throw new HttpError(400, 'This page is too long');
    return t;
  };
  if (action === 'guide-preview') {
    const conf = await orfeo.settings();
    return guideLib.preview(md(body.body), orfeo.publicSettings(conf), origin);
  }
  const slug = String(body.slug || '');
  let target = slug;
  await db.transaction(async (tx) => {
    // One change at a time on the whole guide.
    await tx.query("select pg_advisory_xact_lock(hashtext('cluster_guide_pages'))");
    const { rows: had } = await tx.query('select count(*)::int as n from cluster_guide_pages');
    if (!had[0].n) {
      // The first edit: the files become the pages.
      let i = 0;
      for (const p of guideLib.originals()) {
        await tx.query(
          'insert into cluster_guide_pages (slug, position, body) values ($1, $2, $3)',
          [p.slug, i++, p.body]
        );
      }
    }
    const pages = await guidePages(tx);
    const page = pages.find((p) => p.slug === slug);
    if (action !== 'guide-new' && !page) throw new HttpError(404, 'No such page');
    if (action === 'guide-save') {
      const text = md(body.body);
      if (!/^#\s+\S/m.test(text))
        throw new HttpError(400, 'Start the page with its title: # Title');
      // Loaded before anyone edited it (no base): it must still be the original.
      if (!body.base && (page.updated_by || page.body !== guideLib.original(slug)))
        throw new HttpError(
          409,
          `${
            page.updated_by_name || 'Someone'
          } saved this page while you were editing it: copy your text, reload and edit again`
        );
      if (
        body.base &&
        page.updated_at &&
        new Date(body.base).getTime() !== new Date(page.updated_at).getTime()
      )
        throw new HttpError(
          409,
          `${
            page.updated_by_name || 'Someone'
          } saved this page while you were editing it: copy your text, reload and edit again`
        );
      await tx.query(
        `update cluster_guide_pages set body = $2, updated_by = $3, updated_by_name = $4,
           updated_at = now() where slug = $1`,
        [slug, text, user.id, user.name]
      );
    } else if (action === 'guide-new') {
      const title = String(body.title || '')
        .trim()
        .slice(0, 120);
      if (!title) throw new HttpError(400, 'Give the page a title');
      let base = guideLib.slugOf(title).slice(0, 50) || 'page';
      if (!GUIDE_SLUG.test(base)) base = 'page';
      target = base;
      for (let n = 2; pages.some((p) => p.slug === target); n++) target = `${base}-${n}`;
      await tx.query(
        `insert into cluster_guide_pages (slug, position, body, updated_by, updated_by_name)
         values ($1, (select coalesce(max(position), 0) + 1 from cluster_guide_pages), $2, $3, $4)`,
        [target, `# ${title}\n\n`, user.id, user.name]
      );
    } else if (action === 'guide-move') {
      const at = pages.indexOf(page);
      const to = at + (Number(body.by) < 0 ? -1 : 1);
      if (to < 0 || to >= pages.length) return;
      const order = pages.map((p) => p.slug);
      [order[at], order[to]] = [order[to], order[at]];
      for (let i = 0; i < order.length; i++)
        await tx.query('update cluster_guide_pages set position = $2 where slug = $1', [
          order[i],
          i,
        ]);
    } else if (action === 'guide-delete') {
      if (pages.length < 2) throw new HttpError(400, 'The guide needs at least one page');
      await tx.query('delete from cluster_guide_pages where slug = $1', [slug]);
      // Then the page before it, or the next for the first.
      const at = pages.indexOf(page);
      target = pages[at > 0 ? at - 1 : 1].slug;
    } else if (action === 'guide-restore') {
      const original = guideLib.original(slug);
      if (original === null)
        throw new HttpError(400, 'This page was made here: it has no original');
      await tx.query(
        `update cluster_guide_pages set body = $2, updated_by = $3, updated_by_name = $4,
           updated_at = now() where slug = $1`,
        [slug, original, user.id, user.name]
      );
    } else throw new HttpError(400, 'Unknown action');
  });
  await audit.record(user, 'resources-guide', slug || target, { action: action.slice(6) });
  return guideSource(user, target);
}

async function orfeoToken(mentee, body = {}) {
  if (!(await orfeo.settings()).visible)
    throw new HttpError(404, 'The Compute Cluster is not open yet');
  const { keys, projects } = await projectsOf(mentee);
  const mine = projects.filter((p) => p.asMentee);
  const project = body.project ? mine.find((p) => p.key === body.project) : mine[0];
  if (!project) throw new HttpError(403, 'The checker is for the mentees of a project');
  const pair = project.matches.find((m) => keys.includes(m.mentee_key));
  const token = await orfeo.issueToken(mentee, {
    projectKey: project.key,
    personKey: pair.mentee_key,
  });
  return { ...(await menteeView(mentee)), orfeoToken: token };
}

/** The titles of these projects, for the direttivo's pings. */
async function projectTitles(keys) {
  const people = await mentorship.peopleOf(keys);
  return new Map(
    keys.map((k) => {
      const lead = people.get(`mentor:${k}`);
      if (k === orfeo.SANDBOX) return [k, 'The test project'];
      return [k, (lead && lead.project) || `Project of ${lead ? lead.name : 'a mentor'}`];
    })
  );
}

/** The monitor's report, with the projects' titles for the pings. */
async function orfeoIngest(body, { origin } = {}) {
  const { rows } = await db.query(
    `select distinct project_key from orfeo_accounts where status = 'active'`
  );
  const titles = await projectTitles(rows.map((r) => r.project_key));
  return orfeo.ingest(body, { origin, titles });
}

/** The direttivo's ORFEO actions, each answered with the whole board. */
async function orfeoBoard(user, action, body = {}, { origin } = {}) {
  if (action === 'orfeo-settings') await orfeo.saveSettings(user, body);
  else if (action === 'orfeo-account') await orfeo.decideAccount(user, body.username, body);
  else if (action === 'orfeo-watch') await orfeo.setWatching(user, body.on === true);
  else if (action === 'orfeo-visible') await orfeo.setVisible(user, body.on === true);
  else if (action === 'orfeo-ping')
    await orfeo.ping(user, checkProject(body.project), body, { origin });
  else if (/^orfeo-sandbox-/.test(action)) {
    const out = await orfeo.sandboxAction(user, action, body, { origin });
    if (out) return { ...(await boardView(user)), sandboxToken: out.token };
  } else throw new HttpError(400, 'Unknown action');
  return boardView(user);
}

/** For the sidebar's count: requests the direttivo has to act on. */
async function boardTodo() {
  const { rows } = await db.query(
    `select (select count(*) from resource_requests
             where status = 'board' or (status = 'approved' and category <> 'orfeo'))
          + (select count(*) from resource_access a where ${PAST_MENTOR})
          as n`
  );
  return Number(rows[0].n);
}

module.exports = {
  guideEdit,
  guideSource,
  setGpu,
  clusterGuide,
  clusterGuideBoard,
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
  mentorAccess,
  decideAccess,
  saveService,
  orfeoToken,
  orfeoIngest,
  orfeoBoard,
  boardTodo,
};
