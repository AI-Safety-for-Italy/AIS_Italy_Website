// ORFEO GPU hours for the mentorship projects (server/resources.js).
//
// ORFEO, the cluster of Area Science Park, counts the hours of our Slurm
// account as one pool. We split it: a project's mentees ask for GPU hours of
// one kind (V100, A100, H100) like any other request ('orfeo'), priced at the
// direttivo's price per GPU hour, so they count against the project's cap and
// need the mentor and then the direttivo. Approved hours are what the project
// may use; the monitor tells us what it does use.
//
//   The monitor (scripts/orfeo/monitor.sh) runs on ORFEO in a small job of a
//   direttivo member's account. Every few minutes it asks /api/app/orfeo for
//   the usernames to watch (the confirmed ones, `pool`), reads their jobs with
//   sacct, and sends them back (`ingest`, with ORFEO_MONITOR_TOKEN). No job
//   name, path or command line ever leaves ORFEO: ids, partition, GPUs,
//   times, state.
//
//   Each mentee adds their ORFEO username on /mentee/; the direttivo confirms
//   it (or removes it) on /app/resources/. With it the mentee gets a token for
//   the checker (src/orfeo/ais4i-orfeo), which shows them their hours and what
//   a job is about to cost before they submit it (`me`).
//
// ORFEO gives us no way to stop someone else's job (that takes a Slurm
// coordinator or an admin), so nothing here blocks: the checker keeps each job
// within the hours left (it shortens --time, or refuses), declares the jobs it
// submits, and a GPU job without a declaration (sbatch called directly) is
// pinged, like the levels below.
//
// After each ingest every project's GPU kinds are compared with what was
// approved; reaching a level (warn, risk, over, unapproved) pings the
// project's mentees with an account, and the direttivo members who asked to
// be told, once per level and per amount approved. The direttivo can also
// ping a project by hand.

const crypto = require('crypto');
const db = require('./db');
const { HttpError } = require('./http');
const access = require('./access');
const audit = require('./crm/audit');
const notify = require('./notify');

const GPUS = [
  { key: 'v100', label: 'V100 32 GB', partition: 'GPU', cents: 50 },
  { key: 'a100', label: 'A100 40 GB', partition: 'DGX', cents: 120 },
  { key: 'h100', label: 'H100 80 GB', partition: 'H100', cents: 250 },
];
const GPU_KEYS = GPUS.map((g) => g.key);
const PARTITION_GPU = Object.fromEntries(GPUS.map((g) => [g.partition, g.key]));
const SETTINGS_KEY = 'orfeo';
// The direttivo's test project: their own checker, a pretend budget, pings to
// them only. Never a project of the board, never in the money or the pool.
const SANDBOX = 'sandbox';
const SANDBOX_USER = 'sandbox:'; // + app_users.id: the resource_users row of its checker
// Where the mentees open a ticket: #technical-support on our Discord.
const SUPPORT_URL = 'https://discord.com/channels/1430987459432284305/1559211139253018634';
const DISCORD_LINK = /^https:\/\/(discord\.com|discord\.gg)\/[A-Za-z0-9/_-]{1,200}$/;
const MAX_JOBS = 5000; // jobs in one ingest
const USERNAME = /^[a-z_][a-z0-9_.-]{1,31}$/;
// sacct's JobID with -X: 123, 123_4 (an array task), 123_[1-10%2] (pending tasks).
const JOB_ID = /^\d{1,12}(_(\d{1,7}|\[[0-9,\-%:]{1,200}\]))?$/;
const STATES = new Set([
  'PENDING',
  'RUNNING',
  'SUSPENDED',
  'COMPLETED',
  'CANCELLED',
  'FAILED',
  'TIMEOUT',
  'NODE_FAIL',
  'PREEMPTED',
  'OUT_OF_MEMORY',
  'BOOT_FAIL',
  'DEADLINE',
  'REQUEUED',
  'RESIZING',
  'REVOKED',
]);
const LIVE = ['PENDING', 'RUNNING', 'SUSPENDED', 'REQUEUED'];
// Worst first: a project shows its worst kind.
const ALERT_LEVELS = ['unapproved', 'over', 'risk', 'warn'];

// ── Settings ─────────────────────────────────────────────────────────────────

/** The prices (cents per GPU hour), the Slurm account, the warning level. */
async function settings() {
  const { rows } = await db.query('select value from app_settings where key = $1', [SETTINGS_KEY]);
  const v = (rows[0] && rows[0].value) || {};
  const prices = {};
  GPUS.forEach((g) => {
    const p = v.prices && v.prices[g.key];
    prices[g.key] = Number.isInteger(p) && p >= 0 ? p : g.cents;
  });
  return {
    // Shown on /mentee/: off until the direttivo turns it on.
    visible: v.visible === true,
    prices,
    // Cents per CPU core-hour of a CPU-only job: 0 = shown, not counted.
    cpuPrice: Number.isInteger(v.cpuPrice) && v.cpuPrice >= 0 ? v.cpuPrice : 0,
    account: typeof v.account === 'string' ? v.account : '',
    // Whom the mentees write to about ORFEO: never the ORFEO helpdesk.
    contactEmail: typeof v.contactEmail === 'string' ? v.contactEmail : '',
    contactDiscord: typeof v.contactDiscord === 'string' ? v.contactDiscord : '',
    supportUrl: typeof v.supportUrl === 'string' ? v.supportUrl : SUPPORT_URL,
    warnPct: Number.isInteger(v.warnPct) ? v.warnPct : 80,
    watchers: Array.isArray(v.watchers) ? v.watchers.filter((x) => typeof x === 'string') : [],
    lastSync: v.lastSync || null,
    lastSyncJobs: Number.isInteger(v.lastSyncJobs) ? v.lastSyncJobs : null,
    // The test project's pretend budget.
    sandboxCents: Number.isInteger(v.sandboxCents) ? v.sandboxCents : 2000,
  };
}

async function writeSettings(patch) {
  const current = await settings();
  const next = { ...current, ...patch };
  await db.query(
    `insert into app_settings (key, value) values ($1, $2)
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [SETTINGS_KEY, next]
  );
  return next;
}

/** What the pages show of the settings: never who is told. */
function publicSettings(s) {
  return {
    gpus: GPUS.map((g) => ({ key: g.key, label: g.label, partition: g.partition })),
    prices: s.prices,
    cpuPrice: s.cpuPrice,
    account: s.account,
    contactEmail: s.contactEmail,
    contactDiscord: s.contactDiscord,
    supportUrl: s.supportUrl,
    warnPct: s.warnPct,
    lastSync: s.lastSync,
    visible: s.visible,
  };
}

/** A price in euros ("2.5", "2,50", "€2"), as cents; null when it is not one. */
function eurosToCents(raw) {
  const s = String(raw == null ? '' : raw)
    .trim()
    .replace(/^[$€]\s*/, '')
    .replace(',', '.');
  return /^\d{1,4}(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : null;
}

/**
 * The direttivo sets prices (euros per GPU hour, and per CPU core-hour: 0 =
 * CPU time not counted), the account, the warning level.
 */
async function saveSettings(user, body = {}) {
  await access.authorize(user, 'resources_admin', { fresh: true });
  const prices = {};
  for (const g of GPUS) {
    const c = eurosToCents(body.prices && body.prices[g.key]);
    if (c == null) throw new HttpError(400, `${g.label}: enter a price in euros per GPU hour`);
    prices[g.key] = c;
  }
  // Left out (an older page): the price stays as it is.
  let cpuPrice = (await settings()).cpuPrice;
  if (body.cpuPrice != null && String(body.cpuPrice).trim() !== '') {
    cpuPrice = eurosToCents(body.cpuPrice);
    if (cpuPrice == null || cpuPrice > 1000)
      throw new HttpError(
        400,
        'CPU core: enter a price in euros per core-hour, up to €10 (0 = not counted)'
      );
  }
  const account = String(body.account || '').trim();
  if (account && !/^[A-Za-z0-9_.-]{1,40}$/.test(account))
    throw new HttpError(400, 'The Slurm account is a single word');
  const contactEmail = String(body.contactEmail || '')
    .trim()
    .toLowerCase();
  if (contactEmail && !/^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[a-z]{2,}$/i.test(contactEmail))
    throw new HttpError(400, 'The contact email is not valid');
  const contactDiscord = String(body.contactDiscord || '')
    .trim()
    .replace(/^@/, '');
  if (contactDiscord && !/^[a-z0-9_.]{2,32}$/i.test(contactDiscord))
    throw new HttpError(400, 'The Discord contact is a Discord username');
  const supportUrl = String(body.supportUrl == null ? SUPPORT_URL : body.supportUrl).trim();
  if (supportUrl && !DISCORD_LINK.test(supportUrl))
    throw new HttpError(
      400,
      'The support channel is a Discord link (https://discord.com/channels/…)'
    );
  const warnPct = Number(body.warnPct);
  if (!Number.isInteger(warnPct) || warnPct < 10 || warnPct > 100)
    throw new HttpError(400, 'The warning level is a percentage between 10 and 100');
  await writeSettings({
    prices,
    cpuPrice,
    account,
    warnPct,
    contactEmail,
    contactDiscord,
    supportUrl,
  });
  await audit.record(user, 'orfeo-settings', null, { prices, cpuPrice, account, warnPct });
}

/** A direttivo member asks to be told of the pings (or stops). */
async function setWatching(user, on) {
  await access.authorize(user, 'resources_admin');
  const s = await settings();
  const watchers = s.watchers.filter((id) => id !== user.id);
  if (on) watchers.push(user.id);
  await writeSettings({ watchers });
}

/** Shows ORFEO on /mentee/ (the tab, the GPU requests, the email service), or hides it. */
async function setVisible(user, on) {
  await access.authorize(user, 'resources_admin', { fresh: true });
  await writeSettings({ visible: on === true });
  await audit.record(user, 'orfeo-settings', null, { visible: on === true });
}

// ── Usage ────────────────────────────────────────────────────────────────────

const round = (n) => Math.round(n * 100) / 100;

/**
 * A project's level, from its ORFEO budget: approved, used so far, and what
 * the running and waiting jobs may still use (reserved), all in cents.
 */
function levelOf(t, warnPct) {
  if (t.usedCents > t.approvedCents) return t.approvedCents > 0 ? 'over' : 'unapproved';
  if (t.reservedCents > 0 && t.usedCents + t.reservedCents > t.approvedCents) return 'risk';
  if (t.approvedCents > 0 && t.usedCents >= (t.approvedCents * warnPct) / 100) return 'warn';
  if (t.approvedCents > 0 || t.usedCents > 0) return 'ok';
  return 'idle';
}

/**
 * Each project's ORFEO budget, one pool in euros that any GPU spends at its
 * price an hour: approved (approved or paid requests), asked (still waiting),
 * used (so far, running jobs included), reserved (what the running and waiting
 * jobs may still use, up to their time limit), left, free (left less
 * reserved), its level. By GPU: the hours used and reserved, and the hours
 * the free budget still buys on it. Then the jobs and the accounts.
 */
async function usageOf(projectKeys, s = null) {
  const out = new Map();
  if (!projectKeys.length) return out;
  const conf = s || (await settings());
  const [granted, used, accounts, ran, given] = await Promise.all([
    db.query(
      `select project_key,
         coalesce(sum(amount_cents) filter (where status in ('approved', 'paid')), 0)::int as approved,
         coalesce(sum(amount_cents) filter (where status in ('mentor', 'board')), 0)::int as asked
       from resource_requests
       where category = 'orfeo' and project_key = any($1::text[])
       group by project_key`,
      [projectKeys]
    ),
    db.query(
      `select project_key, coalesce(gpu_type, '') as gpu_type,
         coalesce(sum(gpus * elapsed_s), 0)::float / 3600 as used,
         coalesce(sum(gpus * greatest(coalesce(timelimit_s, 0) - elapsed_s, 0))
           filter (where state = any($2::text[])), 0)::float / 3600 as reserved,
         coalesce(sum(cpus * elapsed_s) filter (where gpus = 0), 0)::float / 3600 as cpu,
         coalesce(sum(cpus * greatest(coalesce(timelimit_s, 0) - elapsed_s, 0))
           filter (where gpus = 0 and state = any($2::text[])), 0)::float / 3600 as cpu_reserved,
         count(*) filter (where state = 'RUNNING')::int as running,
         count(*) filter (where state = 'PENDING')::int as pending,
         count(*) filter (where (gpus > 0 or ($3::int > 0 and cpus > 0)) and not exists
           (select 1 from orfeo_declared d where d.job_id = split_part(orfeo_jobs.job_id, '_', 1)
              and d.username = orfeo_jobs.username))::int
           as undeclared
       from orfeo_jobs where project_key = any($1::text[])
       group by project_key, coalesce(gpu_type, '')`,
      [projectKeys, LIVE, conf.cpuPrice]
    ),
    db.query(
      `select a.username, a.status, a.project_key, a.person_key, u.name from orfeo_accounts a
       join resource_users u on u.id = a.resource_user_id
       where a.project_key = any($1::text[]) and a.status <> 'removed'
       order by a.created_at`,
      [projectKeys]
    ),
    // Who ran what: the jobs by username, with the name of whoever it is
    // (a username taken off the count keeps its jobs, and its name).
    db.query(
      `select j.project_key, j.username, coalesce(j.gpu_type, '') as gpu_type, u.name, a.person_key,
         coalesce(sum(j.gpus * j.elapsed_s), 0)::float / 3600 as used,
         coalesce(sum(j.cpus * j.elapsed_s) filter (where j.gpus = 0), 0)::float / 3600 as cpu,
         count(*) filter (where j.state = 'RUNNING')::int as running
       from orfeo_jobs j
       left join orfeo_accounts a on a.username = j.username
       left join resource_users u on u.id = a.resource_user_id
       where j.project_key = any($1::text[]) and (j.gpus > 0 or $2::int > 0)
       group by j.project_key, j.username, coalesce(j.gpu_type, ''), u.name, a.person_key`,
      [projectKeys, conf.cpuPrice]
    ),
    // Given straight by the direttivo, from the GPU pool.
    db.query(
      `select project_key, coalesce(gpu_cents, 0)::int as given from resource_caps
       where project_key = any($1::text[])`,
      [projectKeys]
    ),
  ]);
  for (const key of projectKeys) {
    const a = granted.rows.find((r) => r.project_key === key) || {};
    const rows = used.rows.filter((r) => r.project_key === key);
    const g = given.rows.find((r) => r.project_key === key) || {};
    const t = {
      // Approved GPU requests, and what the direttivo gave straight; the
      // test project has its pretend budget.
      approvedCents: key === SANDBOX ? conf.sandboxCents : (a.approved || 0) + (g.given || 0),
      givenCents: g.given || 0,
      askedCents: a.asked || 0,
      usedCents: 0,
      reservedCents: 0,
    };
    const kinds = {};
    for (const g of GPUS) {
      const u = rows.find((r) => r.gpu_type === g.key) || {};
      const price = conf.prices[g.key];
      kinds[g.key] = {
        used: round(u.used || 0),
        reserved: round(u.reserved || 0),
        usedCents: Math.round((u.used || 0) * price),
        reservedCents: Math.round((u.reserved || 0) * price),
      };
      t.usedCents += kinds[g.key].usedCents;
      t.reservedCents += kinds[g.key].reservedCents;
    }
    // CPU-only jobs: core-hours, counted at cpuPrice (0: shown, not counted).
    const cpuUsed = rows.reduce((n, r) => n + r.cpu, 0);
    const cpuReserved = rows.reduce((n, r) => n + r.cpu_reserved, 0);
    const cpu = {
      price: conf.cpuPrice,
      used: round(cpuUsed),
      reserved: round(cpuReserved),
      usedCents: Math.round(cpuUsed * conf.cpuPrice),
      reservedCents: Math.round(cpuReserved * conf.cpuPrice),
    };
    t.usedCents += cpu.usedCents;
    t.reservedCents += cpu.reservedCents;
    t.leftCents = t.approvedCents - t.usedCents;
    t.freeCents = Math.max(0, t.leftCents - t.reservedCents);
    for (const g of GPUS) {
      const price = conf.prices[g.key];
      kinds[g.key].hoursFree = price ? round(t.freeCents / price) : 0;
      kinds[g.key].hoursApproved = price ? round(t.approvedCents / price) : 0;
    }
    cpu.hoursFree = conf.cpuPrice ? round(t.freeCents / conf.cpuPrice) : 0;
    out.set(key, {
      ...t,
      level: levelOf(t, conf.warnPct),
      kinds,
      cpu,
      cpuHours: cpu.used,
      running: rows.reduce((n, r) => n + r.running, 0),
      pending: rows.reduce((n, r) => n + r.pending, 0),
      undeclared: rows.reduce((n, r) => n + r.undeclared, 0),
      accounts: accounts.rows
        .filter((r) => r.project_key === key)
        .map((r) => ({ username: r.username, status: r.status, name: r.name })),
      people: peopleOf(
        ran.rows.filter((r) => r.project_key === key),
        accounts.rows.filter((r) => r.project_key === key),
        conf
      ),
    });
  }
  return out;
}

/**
 * A project's GPU time by person, most spent first: their username, name, the
 * euros spent and the hours on each GPU. Everyone with a username shows, at
 * zero if they have not run anything.
 */
function peopleOf(rows, accounts, conf) {
  const by = new Map();
  const get = (username, name, personKey) => {
    if (!by.has(username)) {
      const hours = {};
      for (const g of GPUS) hours[g.key] = 0;
      by.set(username, {
        username,
        name: name || null,
        personKey,
        usedCents: 0,
        hours,
        cpuHours: 0,
        running: 0,
      });
    }
    return by.get(username);
  };
  for (const a of accounts) get(a.username, a.name, a.person_key);
  for (const r of rows) {
    const p = get(r.username, r.name, r.person_key || null);
    if (!p.name && r.name) p.name = r.name;
    p.running += r.running;
    if (r.cpu > 0) {
      p.cpuHours = round(p.cpuHours + r.cpu);
      p.usedCents += Math.round(r.cpu * conf.cpuPrice);
    }
    if (!(r.gpu_type in p.hours)) continue;
    p.hours[r.gpu_type] = round(p.hours[r.gpu_type] + r.used);
    p.usedCents += Math.round(r.used * conf.prices[r.gpu_type]);
  }
  return [...by.values()].sort((x, y) => y.usedCents - x.usedCents);
}

// ── /mentee/: the account, the checker's token ──────────────────────────────

function newToken() {
  const token = crypto.randomBytes(24).toString('base64url');
  return { token, hash: hashOf(token) };
}

function hashOf(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/** The mentee's ORFEO username, once the checker told us (not removed). */
async function accountOf(mentee) {
  const { rows } = await db.query(
    `select username, status, project_key, installed_at, last_seen_at from orfeo_accounts
     where resource_user_id = $1 and status <> 'removed' order by created_at desc limit 1`,
    [mentee.id]
  );
  return rows[0] || null;
}

/** What /mentee/ shows of ORFEO for this person. */
async function mineOf(mentee) {
  const [account, token] = await Promise.all([accountOf(mentee), hasToken(mentee)]);
  return {
    account: account
      ? {
          username: account.username,
          status: account.status,
          project: account.project_key,
          installedAt: account.installed_at,
          lastSeenAt: account.last_seen_at,
        }
      : null,
    hasToken: token,
  };
}

/** Whether they have a token for the checker (never the token). */
async function hasToken(mentee) {
  const { rows } = await db.query('select 1 from orfeo_tokens where resource_user_id = $1', [
    mentee.id,
  ]);
  return rows.length > 0;
}

/**
 * A token for the checker, for one of their projects as mentee (checked by
 * the caller): a new one each time, the old one stops working.
 */
async function issueToken(mentee, { projectKey, personKey }) {
  const { token, hash } = newToken();
  await db.query(
    `insert into orfeo_tokens (resource_user_id, project_key, person_key, token_hash)
     values ($1, $2, $3, $4)
     on conflict (resource_user_id) do update set project_key = excluded.project_key,
       person_key = excluded.person_key, token_hash = excluded.token_hash, created_at = now()`,
    [mentee.id, projectKey, personKey, hash]
  );
  return token;
}

// ── /app/resources/: the direttivo ──────────────────────────────────────────

/** Every username the checkers told us, with whose it is. */
async function accountsList() {
  const { rows } = await db.query(
    `select a.username, a.status, a.project_key, a.created_at, a.decided_name, a.installed_at,
       a.last_seen_at, a.checker_version, u.name
     from orfeo_accounts a join resource_users u on u.id = a.resource_user_id
     where a.status <> 'removed' order by a.status = 'pending' desc, a.created_at`
  );
  return rows.map((r) => ({
    username: r.username,
    status: r.status,
    project: r.project_key,
    name: r.name,
    createdAt: r.created_at,
    installedAt: r.installed_at,
    lastSeenAt: r.last_seen_at,
    version: r.checker_version,
    decidedBy: r.decided_name || null,
  }));
}

/** Stops watching a username (or watches it again). */
async function decideAccount(user, username, body = {}) {
  await access.authorize(user, 'resources_admin', { fresh: true });
  const name = String(username || '');
  if (!USERNAME.test(name)) throw new HttpError(400, 'Which username?');
  const status = body.status === 'active' ? 'active' : 'removed';
  const { rows } = await db.query(
    `update orfeo_accounts set status = $2, decided_name = $3, decided_at = now()
     where username = $1 and status <> 'removed' returning project_key`,
    [name, status, user.name]
  );
  if (!rows.length) throw new HttpError(404, 'No such username');
  await audit.record(user, 'orfeo-account', name, { project: rows[0].project_key, status });
}

/** Recent pings, newest first. */
async function recentAlerts(limit = 30) {
  const { rows } = await db.query(
    `select project_key, gpu_type, kind, detail, sent_to, created_by_name, created_at
     from orfeo_alerts order by created_at desc limit $1`,
    [limit]
  );
  return rows.map((r) => ({
    project: r.project_key,
    gpu: r.gpu_type || null,
    kind: r.kind,
    detail: r.detail || {},
    sentTo: r.sent_to,
    by: r.created_by_name || null,
    at: r.created_at,
  }));
}

/** What the direttivo's page needs beyond each project's usage. */
async function boardExtras(user) {
  const s = await settings();
  const [accounts, alerts, sandbox] = await Promise.all([
    accountsList(),
    recentAlerts(),
    sandboxView(user),
  ]);
  return {
    sandbox,
    ...publicSettings(s),
    lastSyncJobs: s.lastSyncJobs,
    watching: s.watchers.includes(user.id),
    monitorReady: monitorToken().length >= 32,
    accounts,
    alerts,
  };
}

// ── The test project (/app/resources/, Checker test) ───────────────────────

/** Their resource_users row for the test project's checker, made the first time. */
async function sandboxUser(user) {
  const { rows } = await db.query(
    `insert into resource_users (discord_id, name) values ($1, $2)
     on conflict (discord_id) do update set name = excluded.name returning id, name`,
    [SANDBOX_USER + user.id, `${user.name} (test)`]
  );
  return rows[0];
}

/** What the test project shows: its pretend budget, its usage, their checker. */
async function sandboxView(user) {
  const s = await settings();
  // Read only: their row is made with the first install command.
  const { rows } = await db.query('select id from resource_users where discord_id = $1', [
    SANDBOX_USER + user.id,
  ]);
  const me = rows[0];
  const [usage, account, token, alerts] = await Promise.all([
    usageOf([SANDBOX], s),
    me ? accountOf(me) : null,
    me ? hasToken(me) : false,
    db.query(
      `select kind, gpu_type, detail, sent_to, created_at from orfeo_alerts
       where project_key = $1 order by created_at desc limit 10`,
      [SANDBOX]
    ),
  ]);
  return {
    budgetCents: s.sandboxCents,
    usage: usage.get(SANDBOX),
    account: account
      ? {
          username: account.username,
          installedAt: account.installed_at,
          lastSeenAt: account.last_seen_at,
        }
      : null,
    hasToken: token,
    alerts: alerts.rows.map((a) => ({
      kind: a.kind,
      gpuType: a.gpu_type,
      sentTo: a.sent_to,
      at: a.created_at,
    })),
  };
}

/**
 * The direttivo's actions on the test project:
 *   orfeo-sandbox-token            -> a new install command (the old one stops)
 *   orfeo-sandbox-budget { budget } -> its pretend budget, in euros
 *   orfeo-sandbox-reset            -> forget its jobs and pings, to start over
 *   orfeo-sandbox-ping             -> a ping as the mentees would get it
 * Returns { token } for the first, else nothing.
 */
async function sandboxAction(user, action, body = {}, { origin } = {}) {
  await access.authorize(user, 'resources_admin', { fresh: true });
  if (action === 'orfeo-sandbox-token') {
    const me = await sandboxUser(user);
    const token = await issueToken(me, { projectKey: SANDBOX, personKey: SANDBOX_USER + user.id });
    await audit.record(user, 'orfeo-sandbox', SANDBOX, { action: 'token' });
    return { token };
  }
  if (action === 'orfeo-sandbox-budget') {
    const n = Number(String(body.budget == null ? '' : body.budget).replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > 100000) throw new HttpError(400, 'Pretend budget?');
    await writeSettings({ sandboxCents: Math.round(n * 100) });
  } else if (action === 'orfeo-sandbox-reset') {
    await db.transaction(async (tx) => {
      await tx.query(
        `delete from orfeo_declared where username in
           (select username from orfeo_accounts where project_key = $1)`,
        [SANDBOX]
      );
      await tx.query('delete from orfeo_jobs where project_key = $1', [SANDBOX]);
      await tx.query('delete from orfeo_alerts where project_key = $1', [SANDBOX]);
    });
  } else if (action === 'orfeo-sandbox-ping') {
    await ping(user, SANDBOX, { note: 'A test ping from the test project.' }, { origin });
  } else throw new HttpError(400, 'Unknown action');
  await audit.record(user, 'orfeo-sandbox', SANDBOX, { action: action.slice(14) });
  return null;
}

// ── Pings ────────────────────────────────────────────────────────────────────

const GPU_LABEL = Object.fromEntries(GPUS.map((g) => [g.key, g.label]));
const usd = (c) => `€${(c / 100).toFixed(2)}`;

/** The project's budget in a line, with what its GPUs used. */
function alertText(kind, u) {
  const bits = GPUS.filter((g) => u.kinds[g.key].used > 0).map(
    (g) => `${round(u.kinds[g.key].used)} h ${g.label}`
  );
  if (u.cpu && u.cpu.usedCents > 0) bits.push(`${u.cpu.used} CPU core-hours`);
  const spent = bits.join(', ');
  const on = spent ? ` (${spent})` : '';
  if (kind === 'unapproved')
    return `${usd(
      u.usedCents
    )} of GPU time used${on}, and no Compute Cluster budget is approved for the project.`;
  if (kind === 'risk')
    return `${usd(u.usedCents)} used of the ${usd(
      u.approvedCents
    )} approved${on}, and the jobs running or waiting may use up to ${usd(u.reservedCents)} more.`;
  return `${usd(u.usedCents)} used of the ${usd(u.approvedCents)} approved${on}.`;
}

function alertMessage(kind, lines, origin, note) {
  const subject =
    kind === 'manual'
      ? 'About your GPU time on the Compute Cluster'
      : kind === 'warn'
      ? 'Compute Cluster: your project is close to its GPU budget'
      : 'Compute Cluster: your project is using GPU time that was not approved';
  const body = [];
  if (note) body.push(note, '');
  body.push(...lines, '');
  if (kind === 'warn') {
    body.push('If you need more, ask for it on the mentee page before you run out.');
  } else if (kind !== 'manual') {
    body.push(
      'Please stop or shorten the jobs that go beyond the approved budget, and ask for more on the mentee page, with your mentor. GPU time nobody approved comes out of the other mentees’ share.'
    );
  }
  if (origin) body.push({ label: 'Mentee page', link: `${origin}/mentee/` });
  return { subject, lines: body };
}

/** The Discord ids of a project's mentees with an ORFEO username. */
async function menteesToTell(projectKey) {
  const { rows } = await db.query(
    `select distinct u.discord_id from orfeo_accounts a
     join resource_users u on u.id = a.resource_user_id
     where a.project_key = $1 and a.status = 'active' and u.test_key is null
       and u.discord_id not like 'sandbox:%'`,
    [projectKey]
  );
  return rows.map((r) => r.discord_id);
}

/** Who tests the checker: the direttivo members with a username on the test project. */
async function sandboxOwners() {
  const { rows } = await db.query(
    `select distinct substr(u.discord_id, ${SANDBOX_USER.length + 1}) as id
     from orfeo_accounts a join resource_users u on u.id = a.resource_user_id
     where a.project_key = $1 and a.status = 'active' and u.discord_id like 'sandbox:%'`,
    [SANDBOX]
  );
  return rows.map((r) => r.id);
}

async function tell(projectKey, message, watchers, watcherMessage) {
  let sent = 0;
  if (projectKey === SANDBOX) {
    // The test project's pings go to whoever tests it, as a mentee would get them.
    for (const id of await sandboxOwners()) {
      await notify.notifyUser(id, message);
      sent += 1;
    }
    return sent;
  }
  for (const discordId of await menteesToTell(projectKey)) {
    if ((await notify.notifyMember(discordId, message)).length) sent += 1;
  }
  for (const id of watchers) {
    await notify.notifyUser(id, watcherMessage || message);
  }
  return sent;
}

/**
 * Pings for the levels reached since the last time: one per project, kind of
 * GPU and level, for the hours approved then (a new approval starts over).
 * `titles`: project key → its title, for the direttivo's message.
 */
async function checkAlerts({ origin, titles = new Map() } = {}) {
  const s = await settings();
  const { rows } = await db.query(
    `select distinct project_key from orfeo_jobs
     union select distinct project_key from orfeo_accounts where status = 'active'`
  );
  const usage = await usageOf(
    rows.map((r) => r.project_key),
    s
  );
  let sent = 0;
  for (const [projectKey, u] of usage) {
    if (!ALERT_LEVELS.includes(u.level)) continue;
    const { kinds, accounts, ...detail } = u;
    const { rows: fresh } = await db.query(
      `insert into orfeo_alerts (project_key, gpu_type, kind, mark, detail)
       values ($1, '', $2, $3, $4)
       on conflict (project_key, gpu_type, kind, mark) where kind <> 'manual' do nothing
       returning id`,
      [projectKey, u.level, String(u.approvedCents), { ...detail, kinds }]
    );
    if (!fresh.length) continue;
    void accounts;
    const line = alertText(u.level, u);
    const title = titles.get(projectKey) || 'A mentorship project';
    const n = await tell(projectKey, alertMessage(u.level, [line], origin), s.watchers, {
      subject: `Compute Cluster: ${title} — ${u.level}`,
      lines: origin ? [line, { label: 'Resources', link: `${origin}/app/resources/` }] : [line],
    });
    await db.query('update orfeo_alerts set sent_to = $2 where id = $1', [fresh[0].id, n]);
    sent += 1;
  }
  sent += await checkUndeclared({ origin, titles, watchers: s.watchers, cpuPrice: s.cpuPrice });
  return sent;
}

/**
 * GPU jobs submitted around the checker: seen for 10 minutes and more (the
 * checker declares a job right after sbatch answers) without a declaration.
 * CPU-only jobs too while CPU time costs something (cpuPrice). One ping per job.
 */
async function checkUndeclared({ origin, titles = new Map(), watchers = [], cpuPrice = 0 }) {
  const { rows } = await db.query(
    `select j.job_id, j.username, j.project_key, j.gpu_type, j.gpus, j.cpus, j.state,
       j.timelimit_s
     from orfeo_jobs j
     where (j.gpus > 0 or ($1::int > 0 and j.cpus > 0))
       -- From its start: srun/salloc declare once the allocation is granted.
       and j.start_at is not null and j.start_at < now() - interval '10 minutes'
       and not exists (select 1 from orfeo_declared d
                       where d.job_id = split_part(j.job_id, '_', 1) and d.username = j.username)
       and not exists (select 1 from orfeo_alerts a where a.kind = 'undeclared'
                       and a.mark = split_part(j.job_id, '_', 1))`,
    [cpuPrice]
  );
  let sent = 0;
  const seen = new Set();
  for (const j of rows) {
    const base = j.job_id.split('_')[0];
    if (seen.has(base)) continue;
    seen.add(base);
    const { rows: fresh } = await db.query(
      `insert into orfeo_alerts (project_key, gpu_type, kind, mark, detail)
       values ($1, $2, 'undeclared', $3, $4)
       on conflict (project_key, gpu_type, kind, mark) where kind <> 'manual' do nothing
       returning id`,
      [
        j.project_key,
        j.gpu_type || '',
        base,
        { username: j.username, gpus: j.gpus, cpus: j.cpus, state: j.state },
      ]
    );
    if (!fresh.length) continue;
    const what =
      j.gpus > 0 ? `${j.gpus} × ${GPU_LABEL[j.gpu_type] || 'GPU'}` : `${j.cpus} CPU cores`;
    const line = `Job ${base} of ${
      j.username
    } (${what}, ${j.state.toLowerCase()}) was submitted without the AIS4i checker, so nobody checked it against the budget approved.`;
    const n = await tell(
      j.project_key,
      {
        subject: `Compute Cluster: a ${j.gpus > 0 ? 'GPU' : 'CPU'} job went round the checker`,
        lines: [
          line,
          '',
          'Submit jobs with `ais4i-orfeo sbatch` (the guide is on the mentee page). If this job does not fit your approved budget, cancel it with `scancel ' +
            base +
            '`.',
          ...(origin ? [{ label: 'Mentee page', link: `${origin}/mentee/` }] : []),
        ],
      },
      watchers,
      {
        subject: `Compute Cluster: ${
          titles.get(j.project_key) || 'a project'
        } — job without the checker`,
        lines: [line],
      }
    );
    await db.query('update orfeo_alerts set sent_to = $2 where id = $1', [fresh[0].id, n]);
    sent += 1;
  }
  return sent;
}

/** The direttivo pings a project's mentees by hand, with a note. */
async function ping(user, projectKey, body = {}, { origin } = {}) {
  await access.authorize(user, 'resources_admin', { fresh: true });
  const note = String(body.note || '')
    .trim()
    .slice(0, 1000);
  const usage = (await usageOf([projectKey])).get(projectKey);
  if (!usage) throw new HttpError(400, 'Which project?');
  const lines = [usage.level === 'idle' ? 'No GPU time used yet.' : alertText('ok', usage)];
  const n = await tell(
    projectKey,
    alertMessage('manual', lines, origin, note || 'A message from the direttivo.'),
    []
  );
  if (!n) throw new HttpError(409, 'Nobody to tell: the project has no confirmed cluster username');
  await db.query(
    `insert into orfeo_alerts (project_key, kind, detail, sent_to, created_by_name)
     values ($1, 'manual', $2, $3, $4)`,
    [projectKey, { note }, n, user.name]
  );
  await audit.record(user, 'orfeo-ping', projectKey, { sentTo: n });
  return n;
}

// ── The monitor and the checker (/api/app/orfeo) ────────────────────────────

function monitorToken() {
  return String(process.env.ORFEO_MONITOR_TOKEN || '');
}

function bearer(req) {
  return String((req.headers && req.headers.authorization) || '').replace(/^Bearer\s+/i, '');
}

/** The monitor's door: ORFEO_MONITOR_TOKEN, compared in constant time. */
function authorizeMonitor(req) {
  const secret = monitorToken();
  if (secret.length < 32)
    throw new HttpError(503, 'The Compute Cluster monitor is not set up here');
  const a = crypto.createHash('sha256').update(bearer(req)).digest();
  const b = crypto.createHash('sha256').update(secret).digest();
  if (!crypto.timingSafeEqual(a, b)) throw new HttpError(401, 'Not allowed');
}

/** The usernames to watch, and from when (the oldest still useful job). */
async function pool() {
  const { rows } = await db.query(
    `select username, created_at from orfeo_accounts where status = 'active' order by username`
  );
  const since = rows.length
    ? new Date(Math.min(...rows.map((r) => new Date(r.created_at).getTime())) - 86400000)
    : new Date();
  return { usernames: rows.map((r) => r.username), since: since.toISOString().slice(0, 10) };
}

/** "1-10%2" or "1,3,5-7": how many tasks. */
function taskCount(id) {
  const m = /_\[([^\]]+)\]$/.exec(id);
  if (!m) return 1;
  let n = 0;
  m[1]
    .split('%')[0]
    .split(',')
    .forEach((part) => {
      const [range] = part.split(':');
      const [a, b] = range.split('-').map(Number);
      if (Number.isInteger(a)) n += Number.isInteger(b) && b >= a ? b - a + 1 : 1;
    });
  return Math.max(1, Math.min(n, 100000));
}

/** "cpu=16,gres/gpu:h100=1,gres/gpu=1,mem=120G" → { cpus, gpus, gpuType }. */
function parseTres(tres) {
  const out = { cpus: 0, gpus: 0, gpuType: null };
  String(tres || '')
    .split(',')
    .forEach((pair) => {
      const [k, v] = pair.split('=');
      const n = parseInt(v, 10);
      if (!Number.isFinite(n)) return;
      if (k === 'cpu') out.cpus = n;
      else if (k === 'gres/gpu') out.gpus = n;
      else if (/^gres\/gpu:[a-z0-9]+$/.test(k) && n > 0) {
        const type = k.slice(9);
        if (GPU_KEYS.includes(type)) out.gpuType = type;
      }
    });
  return out;
}

function time(value) {
  if (!value || /^(Unknown|None)$/i.test(value)) return null;
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * One line of the monitor (sacct -X -P: JobID, User, Partition, AllocTRES,
 * ReqTRES, ElapsedRaw, TimelimitRaw in minutes, State, Submit, Start, End,
 * QOS), or null when it is not one to keep. Times are the cluster's, UTC.
 */
function parseJob(j) {
  const id = String(j.jobId || '');
  const username = String(j.user || '');
  if (!JOB_ID.test(id) || !USERNAME.test(username)) return null;
  const state = String(j.state || '')
    .split(' ')[0]
    .toUpperCase();
  if (!STATES.has(state)) return null;
  const partition = String(j.partition || '').split(',')[0];
  const tres = parseTres(j.allocTres && state !== 'PENDING' ? j.allocTres : j.reqTres);
  const tasks = taskCount(id);
  const gpus = tres.gpus * tasks;
  const elapsed = Math.max(0, parseInt(j.elapsed, 10) || 0);
  const limit = parseInt(j.timelimit, 10);
  return {
    id,
    username,
    partition: /^[A-Za-z0-9_-]{1,40}$/.test(partition) ? partition : null,
    gpuType: gpus ? tres.gpuType || PARTITION_GPU[partition] || null : null,
    gpus,
    cpus: tres.cpus * tasks,
    state,
    qos: /^[A-Za-z0-9_-]{1,40}$/.test(String(j.qos || '')) ? j.qos : null,
    submit: time(j.submit),
    start: time(j.start),
    end: time(j.end),
    elapsed: Math.min(elapsed, 400 * 86400),
    limit: Number.isFinite(limit) && limit >= 0 ? Math.min(limit, 400 * 1440) * 60 : null,
  };
}

/**
 * The monitor's report: the jobs of the watched usernames, stored (others
 * are ignored), then the pings. Returns what it did.
 */
async function ingest(body = {}, { origin, titles } = {}) {
  const list = Array.isArray(body.jobs) ? body.jobs : null;
  if (!list) throw new HttpError(400, 'Send { jobs: [...] }');
  if (list.length > MAX_JOBS) throw new HttpError(413, 'Too many jobs in one report');
  const { rows } = await db.query(
    `select username, project_key from orfeo_accounts where status = 'active'`
  );
  const projectOf = new Map(rows.map((r) => [r.username, r.project_key]));
  let stored = 0;
  let ignored = 0;
  const seenPending = new Set();
  for (const raw of list) {
    const j = parseJob(raw || {});
    if (!j || !projectOf.has(j.username)) {
      ignored += 1;
      continue;
    }
    if (j.state === 'PENDING') seenPending.add(j.id);
    await db.query(
      `insert into orfeo_jobs (job_id, username, project_key, partition, gpu_type, gpus, cpus,
         state, qos, submit_at, start_at, end_at, elapsed_s, timelimit_s)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       on conflict (job_id) do update set partition = excluded.partition,
         gpu_type = excluded.gpu_type, gpus = excluded.gpus, cpus = excluded.cpus,
         state = excluded.state, qos = excluded.qos, start_at = excluded.start_at,
         end_at = excluded.end_at, elapsed_s = excluded.elapsed_s,
         timelimit_s = excluded.timelimit_s, updated_at = now()`,
      [
        j.id,
        j.username,
        projectOf.get(j.username),
        j.partition,
        j.gpuType,
        j.gpus,
        j.cpus,
        j.state,
        j.qos,
        j.submit,
        j.start,
        j.end,
        j.elapsed,
        j.limit,
      ]
    );
    stored += 1;
  }
  // A pending array line ("123_[1-10]") becomes its tasks once they start:
  // one that the report no longer has is gone from the queue.
  if (body.complete === true) {
    await db.query(
      `delete from orfeo_jobs where state = 'PENDING' and job_id like '%\\_[%' escape '\\'
         and not (job_id = any($1::text[]))`,
      [[...seenPending]]
    );
  }
  await writeSettings({ lastSync: new Date().toISOString(), lastSyncJobs: stored });
  const alerts = await checkAlerts({ origin, titles });
  return { stored, ignored, alerts };
}

/** The mentee a checker's token stands for, with their ORFEO username if known. */
async function byToken(req) {
  const token = bearer(req);
  if (token.length < 20) throw new HttpError(401, 'No token: run the install command again');
  const { rows } = await db.query(
    `select t.resource_user_id, t.project_key, t.person_key, u.name,
       a.username, a.status
     from orfeo_tokens t join resource_users u on u.id = t.resource_user_id
     left join orfeo_accounts a on a.resource_user_id = t.resource_user_id
       and a.status <> 'removed'
     where t.token_hash = $1
     order by a.created_at desc nulls last limit 1`,
    [hashOf(token)]
  );
  if (!rows.length)
    throw new HttpError(401, 'This token no longer works: get a new install command on /mentee/');
  return rows[0];
}

function linked(t) {
  if (!t.username) {
    throw new HttpError(
      409,
      'The checker has not told us your cluster username: run ais4i-orfeo hello'
    );
  }
  return t;
}

/**
 * The checker, just installed (or `ais4i-orfeo hello`), tells us who runs it:
 * the ORFEO username is linked to the mentee and project of the token, and the
 * direttivo members who asked are told. A username already someone else's is
 * refused.
 */
async function hello(req, body = {}) {
  const t = await byToken(req);
  const username = String(body.username || '')
    .trim()
    .toLowerCase();
  if (!USERNAME.test(username)) throw new HttpError(400, 'That is not a cluster username');
  const version = String(body.version || '').slice(0, 20);
  const { rows: taken } = await db.query(
    `select resource_user_id from orfeo_accounts where username = $1 and status <> 'removed'`,
    [username]
  );
  if (taken.length && taken[0].resource_user_id !== t.resource_user_id) {
    throw new HttpError(409, 'This cluster username belongs to another mentee: write to us');
  }
  const { rows: removed } = await db.query(
    `select 1 from orfeo_accounts where username = $1 and status = 'removed'
       and coalesce(decided_name, '') <> 'checker'`,
    [username]
  );
  if (removed.length)
    throw new HttpError(409, 'The direttivo removed this cluster username: write to us');
  const fresh = !taken.length;
  await db.transaction(async (tx) => {
    // One username per mentee: a new one replaces the old.
    await tx.query(
      `update orfeo_accounts set status = 'removed', decided_name = 'checker', decided_at = now()
       where resource_user_id = $1 and username <> $2 and status <> 'removed'`,
      [t.resource_user_id, username]
    );
    await tx.query(
      `insert into orfeo_accounts (username, resource_user_id, person_key, project_key, status,
         installed_at, last_seen_at, checker_version)
       values ($1, $2, $3, $4, 'active', now(), now(), $5)
       on conflict (username) do update set resource_user_id = excluded.resource_user_id,
         person_key = excluded.person_key, project_key = excluded.project_key, status = 'active',
         installed_at = coalesce(orfeo_accounts.installed_at, now()), last_seen_at = now(),
         checker_version = excluded.checker_version`,
      [username, t.resource_user_id, t.person_key, t.project_key, version]
    );
  });
  await audit.record(
    { id: t.resource_user_id, name: `${t.name} (checker)` },
    'orfeo-account',
    username,
    {
      project: t.project_key,
      installed: true,
    }
  );
  if (fresh) {
    const s = await settings();
    for (const id of s.watchers) {
      await notify.notifyUser(id, {
        subject: `Compute Cluster: ${t.name} installed the checker`,
        lines: [`${t.name} is ${username} on the Compute Cluster: we now count their jobs.`],
      });
    }
  }
  return { ok: true, username };
}

/** The checker declares a job it has just submitted (cpus: optional, its CPU cores). */
async function declare(req, body = {}) {
  const t = linked(await byToken(req));
  const id = String(body.jobId || '');
  if (!/^\d{1,12}$/.test(id)) throw new HttpError(400, 'Which job?');
  const gpuType = GPU_KEYS.includes(body.gpuType) ? body.gpuType : null;
  const gpus = Math.max(0, Math.min(parseInt(body.gpus, 10) || 0, 10000));
  const minutes = Math.max(0, Math.min(parseInt(body.minutes, 10) || 0, 1000000));
  const n = parseInt(body.cpus, 10);
  const cpus = Number.isInteger(n) ? Math.max(0, Math.min(n, 100000)) : null;
  await db.query(
    `insert into orfeo_declared (job_id, username, gpu_type, gpus, minutes, cpus)
     values ($1, $2, $3, $4, $5, $6) on conflict (job_id) do nothing`,
    [id, t.username, gpuType, gpus, minutes, cpus]
  );
  return { ok: true };
}

/** The checker's view: the hours of the token's project. */
async function me(req) {
  const t = await byToken(req);
  if (t.username) {
    await db.query('update orfeo_accounts set last_seen_at = now() where username = $1', [
      t.username,
    ]);
  }
  const s = await settings();
  const u = (await usageOf([t.project_key], s)).get(t.project_key);
  return {
    username: t.username || null,
    confirmed: Boolean(t.username),
    ...publicSettings(s),
    level: u.level,
    approvedCents: u.approvedCents,
    askedCents: u.askedCents,
    usedCents: u.usedCents,
    reservedCents: u.reservedCents,
    leftCents: u.leftCents,
    freeCents: u.freeCents,
    kinds: u.kinds,
    // CPU-only jobs: core-hours and their cost (0 cents while cpuPrice is 0).
    cpu: u.cpu,
    running: u.running,
    pending: u.pending,
    // Their own share of what the project used.
    myUsedCents: (u.people.find((p) => p.username === t.username) || { usedCents: 0 }).usedCents,
  };
}

module.exports = {
  GPUS,
  SANDBOX,
  sandboxView,
  sandboxAction,
  GPU_KEYS,
  settings,
  publicSettings,
  saveSettings,
  setWatching,
  setVisible,
  usageOf,
  levelOf,
  accountOf,
  mineOf,
  issueToken,
  hello,
  accountsList,
  decideAccount,
  boardExtras,
  checkAlerts,
  ping,
  authorizeMonitor,
  pool,
  parseTres,
  parseJob,
  taskCount,
  ingest,
  declare,
  me,
};
