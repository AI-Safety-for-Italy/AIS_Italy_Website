// Who is signed in on /mentee/: the mentees and mentors of the mentorship
// programme, asking for and approving the resources of their projects
// (server/resources.js).
//
// Apart from /app/ on purpose. A mentee or a mentor signs in with Discord, by
// the Mentee or Mentor role (permissions.menteeRoles), and gets:
//   - a row of resource_users, never of app_users;
//   - the cookie `ais_mentee`, never `ais_session`, signed with a label of its
//     own ("mentee|…"), so its value is no session of /app/ even pasted into
//     that cookie, and a session of /app/ is none here.
// So this sign-in opens /mentee/ and nothing else. Their other Discord roles
// let them into /app/ as they would anyone (the Mentee role itself takes no
// keys: permissions.savePermissions).
//
// The roles are read again from Discord when the last read is older than
// five minutes, as for /app/ (permissions.refreshIfStale): only when the
// person does something, one call to Discord for them alone. Without the
// Mentee and Mentor roles, or no longer on the server, the session ends.

const crypto = require('crypto');
const db = require('./db');
const { HttpError, getCookie } = require('./http');
const auth = require('./auth');
const permissions = require('./permissions');

const COOKIE = 'ais_mentee';
const SESSION_DAYS = 30;
const ROLES_MAX_AGE_MS = 5 * 60 * 1000;
const LABEL = 'mentee|';

function sign(payload) {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('SESSION_SECRET must be set to at least 32 characters');
  }
  return crypto
    .createHmac('sha256', secret)
    .update(LABEL + payload)
    .digest('base64url');
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** "<resource_users id>.<expiry>.<version>.<signature>" */
function makeSession(userId, version = 0, now = Date.now()) {
  const payload = `${userId}.${now + SESSION_DAYS * 86400 * 1000}.${version}`;
  return `${payload}.${sign(payload)}`;
}

/** { userId, version } the cookie vouches for, or null. */
function parseSession(value, now = Date.now()) {
  const parts = String(value || '').split('.');
  if (parts.length !== 4) return null;
  const signature = parts.pop();
  if (!safeEqual(sign(parts.join('.')), signature)) return null;
  const [userId, expires, version] = parts;
  if (!/^[0-9a-f-]{36}$/i.test(userId) || !(Number(expires) > now)) return null;
  return { userId, version: Number(version) };
}

function cookie(value, maxAge) {
  return auth.cookieHeader(COOKIE, value, maxAge);
}

/**
 * Test sessions of the direttivo: on the dev deploy (Vercel's preview) and in
 * local development, never in production, where they are refused even when
 * made before.
 */
function testingAllowed() {
  return process.env.VERCEL_ENV === 'preview' || permissions.devLogin();
}

/**
 * Signs someone of the direttivo (an /app/ user) in on /mentee/ as a person of
 * the board: `key` is that person's key, `side` 'mentee' or 'mentor'. One row
 * per direttivo member and side, taken again at each test.
 */
async function startTest(appUser, key, side, label) {
  if (!testingAllowed()) throw new HttpError(404, 'Not found');
  const { rows } = await db.query(
    `insert into resource_users (discord_id, name, roles, roles_checked_at, last_login_at, test_key, test_side)
     values ($1, $2, '{}', now(), now(), $3, $4)
     on conflict (discord_id) do update set
       name = excluded.name, test_key = excluded.test_key, test_side = excluded.test_side,
       last_login_at = now(), session_version = resource_users.session_version + 1
     returning *`,
    [`test:${appUser.id}:${side}`, `${appUser.name || 'Direttivo'} (test as ${label})`, key, side]
  );
  return rows[0];
}

/** Which of the two roles these Discord roles hold: { mentee, mentor }. */
function sides(roles) {
  const ids = permissions.menteeRoles();
  const held = roles || [];
  return {
    mentee: Boolean(ids.mentee && held.includes(ids.mentee)),
    mentor: Boolean(ids.mentor && held.includes(ids.mentor)),
  };
}

/** The role ids that let someone in, for discord.verify (`onlyRoles`). */
function allowedRoles() {
  const ids = permissions.menteeRoles();
  return [ids.mentee, ids.mentor].filter(Boolean);
}

/** After the Discord sign-in: the row, created or refreshed. */
async function upsert({ discordId, name, avatarUrl, email, roles }) {
  const { rows } = await db.query(
    `insert into resource_users (discord_id, name, avatar_url, email, roles, roles_checked_at, last_login_at)
     values ($1, $2, $3, $4, $5, now(), now())
     on conflict (discord_id) do update set
       name = excluded.name, avatar_url = excluded.avatar_url, email = excluded.email,
       roles = excluded.roles, roles_checked_at = now(), last_login_at = now()
     returning *`,
    [String(discordId), name, avatarUrl || null, email || null, roles || []]
  );
  return rows[0];
}

/** The Set-Cookie value that signs this row in. */
function sessionCookie(row) {
  return cookie(makeSession(row.id, row.session_version), SESSION_DAYS * 86400);
}

function signOutCookie() {
  return cookie('', 0);
}

/** Ends every session of this person, on every device. */
async function endSessions(userId) {
  await db.query('update resource_users set session_version = session_version + 1 where id = $1', [
    userId,
  ]);
}

/** Reads the roles again from Discord when the last read is old. */
async function refreshRoles(row) {
  const checked = row.roles_checked_at && new Date(row.roles_checked_at).getTime();
  if (checked && Date.now() - checked <= ROLES_MAX_AGE_MS) return row;
  if (!permissions.botConfigured() || row.discord_id.startsWith('dev-')) return row;
  let res;
  try {
    res = await permissions.bot(
      `/guilds/${process.env.DISCORD_GUILD_ID}/members/${row.discord_id}`
    );
  } catch (err) {
    // Discord slow or down: the roles read last stand.
    console.error('Reading Discord roles failed', err.message);
    return row;
  }
  let roles;
  if (res.status === 404) roles = [];
  else if (res.ok) roles = res.body.roles || [];
  else {
    console.error('Reading Discord roles failed', res.status);
    return row;
  }
  const { rows } = await db.query(
    `update resource_users set roles = $2, roles_checked_at = now() where id = $1 returning *`,
    [row.id, roles]
  );
  return rows[0];
}

function publicUser(row) {
  return { id: row.id, name: row.name, avatarUrl: row.avatar_url };
}

/**
 * The person signed in on /mentee/, with their roles as Discord has them now:
 * { id, name, avatarUrl, discordId, email, sides: { mentee, mentor } }.
 * Throws 401 when nobody is, or when they no longer hold either role.
 */
async function requireMentee(req) {
  const session = parseSession(getCookie(req, COOKIE));
  if (!session) throw new HttpError(401, 'Not signed in', { code: 'signin' });
  const { rows } = await db.query('select * from resource_users where id = $1', [session.userId]);
  if (!rows.length || rows[0].session_version !== session.version) {
    throw new HttpError(401, 'Not signed in', { code: 'signin' });
  }
  if (rows[0].test_key) {
    if (!testingAllowed()) throw new HttpError(401, 'Not signed in', { code: 'signin' });
    const row = rows[0];
    return {
      ...publicUser(row),
      discordId: row.discord_id,
      email: null,
      testKey: row.test_key,
      sides: { mentee: row.test_side === 'mentee', mentor: row.test_side === 'mentor' },
    };
  }
  const row = await refreshRoles(rows[0]);
  const held = sides(row.roles);
  if (!held.mentee && !held.mentor) {
    await endSessions(row.id);
    throw new HttpError(401, 'Your Discord roles no longer open this page', { code: 'roles' });
  }
  return {
    ...publicUser(row),
    discordId: row.discord_id,
    email: row.email,
    sides: held,
  };
}

module.exports = {
  COOKIE,
  makeSession,
  parseSession,
  sides,
  allowedRoles,
  upsert,
  testingAllowed,
  startTest,
  sessionCookie,
  signOutCookie,
  endSessions,
  requireMentee,
};
