// Member applications: the registration form's submissions, approved or
// rejected on the board (/app/members/) by those whose Discord roles hold the
// `members` permission (server/permissions.js).
//
// Approving sends the person a personal link (/api/join?t=…). Following it
// signs them in with Discord (scope guilds.join), and the bot adds them to the
// server with the role chosen on the board. So the board knows who actually
// joined, by their Discord account rather than their nickname.
//
// The form itself is not here: whatever builds and publishes the forms hands
// each submission of the registration form to createApplication().
//
// Env, besides the Discord sign-in and bot settings /app/ already uses:
//   DISCORD_ROLE_PARTICIPANT, DISCORD_ROLE_ORGANIZER   the role ids to give

const crypto = require('crypto');
const db = require('./db');
const { isEmail } = require('./email');
const mail = require('./mail');
const permissions = require('./permissions');
const discord = require('./discord');
const crm = require('./crm/crypto');
const access = require('./access');
const audit = require('./crm/audit');
const { HttpError } = require('./http');
const follows = require('./follows');
const community = require('./community');
const notify = require('./notify');
const localGroups = require('./local-groups');

const ROLES = [
  {
    key: 'participant',
    label: 'Participant',
    labelIt: 'Partecipante',
    env: 'DISCORD_ROLE_PARTICIPANT',
    dev: 'dev-partecipanti',
  },
  {
    key: 'organizer',
    label: 'Organizer',
    labelIt: 'Organizzatore',
    env: 'DISCORD_ROLE_ORGANIZER',
    dev: 'dev-organizzatori',
  },
];
const JOIN_DAYS = 30;
// Where the replies to the board's emails go (and a copy of each email), so
// the conversation with the applicant lives in the team's inbox.
function contactAddress() {
  return String(process.env.MEMBERS_CONTACT_EMAIL || 'info@ais4i.it').trim();
}
// An email the board writes to an applicant: a subject line and plain text.
const CONTACT_LIMITS = { subject: 200, text: 8000 };
// What a submission may hold: at least as much as a form lets through
// (server/forms/schema.js: 300-character short answers, so a name and a
// surname; 254-character emails; 150 questions; 8000-character texts, and
// choices of up to 60 options of 200 characters).
const LIMITS = { name: 700, email: 254, answers: 200, label: 500, value: 20000 };

function devMode() {
  return permissions.devLogin() && !permissions.botConfigured();
}

function roleId(key) {
  const role = ROLES.find((r) => r.key === key);
  if (!role) return null;
  return devMode() ? role.dev : String(process.env[role.env] || '').trim() || null;
}

/** The roles the board can give: [{ key, label, ready }] (ready: id set). */
function boardRoles() {
  return ROLES.map((r) => ({ key: r.key, label: r.label, ready: Boolean(roleId(r.key)) }));
}

function text(value, label, max, required) {
  const s = String(value == null ? '' : value).trim();
  if (required && !s) throw new HttpError(400, `${label} is required`);
  if (s.length > max) throw new HttpError(400, `${label} is too long`);
  return s;
}

/**
 * Stores one submission of the registration form. `fields`:
 *   name, email          required
 *   requestedRole        'participant' | 'organizer' (optional)
 *   answers              [{ label, value }]: every question and answer, as
 *                        the board should show them (value: text or list)
 *   tags                 [{ group, level }]: the working groups asked for,
 *                        which whoever approves can change (optional)
 *   localGroups          the ids of the local groups chosen, whose WhatsApp
 *                        links the welcome email carries (optional)
 *   profile, location, areas, publish   what the community directory takes
 *                        once the person is in (optional; server/community.js)
 * `source` names the form it came from. Returns { id }.
 */
async function createApplication(fields, { source, responseId = null, q = db } = {}) {
  // Without the keys the details could not be stored protected: take none.
  if (!crm.configured()) throw new HttpError(503, 'Applications are not available right now');
  const f = fields || {};
  const name = text(f.name, 'Name', LIMITS.name, true);
  const email = text(f.email, 'Email', LIMITS.email, true).toLowerCase();
  if (!isEmail(email)) throw new HttpError(400, 'Enter a valid email');
  const requestedRole = f.requestedRole || null;
  if (requestedRole && !ROLES.some((r) => r.key === requestedRole)) {
    throw new HttpError(400, 'Unknown role');
  }
  const list = f.answers == null ? [] : f.answers;
  if (!Array.isArray(list) || list.length > LIMITS.answers)
    throw new HttpError(400, 'Invalid answers');
  const answers = list.map((a) => ({
    label: text(a && a.label, 'Question', LIMITS.label, true),
    value: text(
      Array.isArray(a.value) ? a.value.join(', ') : a.value,
      'Answer',
      LIMITS.value,
      false
    ),
  }));
  const id = crypto.randomUUID();
  const directory = {
    profile: /^https?:\/\//i.test(String(f.profile || ''))
      ? text(f.profile, 'Profile', 500, false)
      : '',
    location: text(f.location, 'Place', 200, false),
    areas: text(f.areas, 'Areas', 1000, false),
    publish: Boolean(f.publish),
    localGroups: (Array.isArray(f.localGroups) ? f.localGroups : [])
      .map(String)
      .filter((g) => /^[0-9a-f-]{36}$/i.test(g))
      .slice(0, 50),
  };
  // `q`: the caller's transaction, so the form's answer and the application
  // are kept together or not at all.
  await q.query(
    `insert into member_applications
       (id, requested_role, source, details_encrypted, email_key, response_id, tags, kind,
        discord_id, discord_name)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      id,
      requestedRole,
      source ? String(source).slice(0, 100) : null,
      crm.encrypt(JSON.stringify({ name, email, answers, ...directory }), context(id)),
      crm.personKey(email),
      responseId,
      JSON.stringify(cleanTagShape(f.tags)),
      f.kind === 'upgrade' ? 'upgrade' : 'join',
      f.discordId || null,
      f.discordName || null,
    ]
  );
  return { id };
}

function context(id) {
  return `member:${id}`;
}

/**
 * Drops the answers to the sign-up questions of approved applications older
 * than `months`: name and email stay (the record of who is a member). Returns
 * how many applications were trimmed.
 */
async function dropOldAnswers(months) {
  const { rows } = await db.query(
    `select id, details_encrypted from member_applications
     where status = 'approved' and details_encrypted is not null
       and created_at < now() - make_interval(months => $1)`,
    [months]
  );
  let trimmed = 0;
  for (const row of rows) {
    const who = details({ id: row.id, details_encrypted: row.details_encrypted });
    // Unreadable with the current key, or already without answers: leave it.
    if (!who || !who.answers || !who.answers.length) continue;
    await db.query('update member_applications set details_encrypted = $2 where id = $1', [
      row.id,
      crm.encrypt(
        JSON.stringify({ name: who.name, email: who.email, answers: [] }),
        context(row.id)
      ),
    ]);
    trimmed++;
  }
  return trimmed;
}

/**
 * Tags in their shape only ([{ group, level }]), each group once and taking
 * part: who coordinates is chosen on Working groups. Which groups exist is
 * checked on deciding.
 */
function cleanTagShape(tags) {
  const seen = new Set();
  return (Array.isArray(tags) ? tags : [])
    .filter((t) => t && /^[\w-]{1,40}$/.test(String(t.group)) && community.LEVELS.includes(t.level))
    .filter((t) => !seen.has(String(t.group)) && seen.add(String(t.group)))
    .slice(0, 50)
    .map((t) => ({ group: String(t.group), level: 'stable' }));
}

/** Who applied: { name, email, answers }, or null when it cannot be opened. */
function details(row) {
  const text = row.details_encrypted ? crm.decrypt(row.details_encrypted, context(row.id)) : null;
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function summary(r) {
  const d = details(r) || {
    name: '(cannot be opened with the current key)',
    email: '',
    answers: [],
  };
  return {
    id: r.id,
    name: d.name,
    email: d.email,
    requestedRole: r.requested_role,
    answers: d.answers,
    // The working groups: asked for on the form, then as decided.
    tags: r.tags || [],
    // 'join', or 'upgrade': a participant asking to become an organizer.
    kind: r.kind || 'join',
    source: r.source,
    status: r.status,
    role: r.role,
    note: r.note,
    decidedBy: r.decided_by_name || null,
    decidedAt: r.decided_at,
    inviteSentAt: r.invite_sent_at,
    inviteError: r.invite_error,
    joinExpiresAt: r.join_expires_at,
    discordName: r.discord_name,
    // Known also when joining failed after Discord said who they are.
    discordId: r.discord_id || null,
    joinedAt: r.joined_at,
    joinError: r.join_error,
    // false: joined with a Discord account whose email is not the application's.
    joinEmailMatch: r.join_email_match,
    // Asked for more details, waiting on their answer (pending only).
    contactedAt: r.contacted_at,
    contactedBy: r.contacted_by_name || null,
    contactEmails: Number(r.contact_emails || 0),
    createdAt: r.created_at,
    // Same email on another application, e.g. someone who registered twice.
    duplicates: Number(r.duplicates || 0),
    // Their record on the members board, once they are in.
    memberId: r.member_id || null,
  };
}

const SELECT = `
  select a.*, u.name as decided_by_name, cu.name as contacted_by_name,
    (select count(*) from member_applications b
      where b.email_key = a.email_key and b.id <> a.id) as duplicates,
    (select c.id from community_members c
      where c.person_key = a.email_key or (a.discord_id is not null and c.discord_id = a.discord_id)
      limit 1) as member_id
  from member_applications a
  left join app_users u on u.id = a.decided_by
  left join app_users cu on cu.id = a.contacted_by`;

async function listApplications(user) {
  await access.authorize(user, 'members');
  const { rows } = await db.query(`${SELECT} order by a.created_at desc`);
  await audit.record(user, 'member-list', null, { count: rows.length });
  return {
    applications: rows.map(summary),
    roles: boardRoles(),
    mailReady: await mail.isConfigured(),
    // Where the replies to an email from the board go.
    contactAddress: contactAddress(),
    // The working groups, for the tags under the role (server/community.js).
    groups: (await community.listGroups()).map((g) => ({ id: g.id, title: g.titleEn })),
    following: user.kind === 'discord' ? await follows.isFollowing(user.id, 'members') : null,
    // Whether they may open the members board too (a member's page).
    board: (await permissions.forUser(user)).includes('community'),
  };
}

/**
 * A member's applications (by their email key or Discord account), for their
 * page on the members board (server/community.js): what they answered, how
 * it was decided. No email: the board does not need it.
 */
async function applicationsOf({ personKey, discordId }) {
  if (!personKey && !discordId) return [];
  const { rows } = await db.query(
    `${SELECT} where ($1::text is not null and a.email_key = $1)
       or ($2::text is not null and a.discord_id = $2)
     order by a.created_at`,
    [personKey || null, discordId || null]
  );
  return rows.map((r) => {
    const out = summary(r);
    delete out.email;
    delete out.duplicates;
    // Approved more than a year ago: the answers were dropped (retention.js).
    out.answersRemoved = r.status === 'approved' && !(out.answers || []).length;
    return out;
  });
}

/**
 * Approved, not on Discord yet (the link not followed): for the members
 * board, which lists them apart. { id, name, role, decidedAt, inviteSentAt,
 * inviteError, joinExpiresAt }.
 */
async function invited() {
  const { rows } = await db.query(
    `select * from member_applications
     where status = 'approved' and kind = 'join' and joined_at is null order by decided_at desc`
  );
  return rows.map((r) => ({
    id: r.id,
    name: (details(r) || {}).name || '',
    role: r.role,
    decidedAt: r.decided_at,
    inviteSentAt: r.invite_sent_at,
    inviteError: r.invite_error,
    joinExpiresAt: r.join_expires_at,
  }));
}

/** Follows the board (told about new applications, counted at home) or not. */
async function setFollowing(user, on) {
  await access.authorize(user, 'members');
  if (user.kind !== 'discord')
    throw new HttpError(400, 'This account has no channel to be told on');
  return { following: await follows.setFollowing(user.id, 'members', on) };
}

/**
 * Tells whoever follows the board, and still holds `members`, that someone
 * applied: that it happened, never who. Returns how many were told.
 */
async function notifyFollowers(origin) {
  const message = {
    subject: 'New member application',
    lines: [
      'Someone asked to join AI Safety for Italy.',
      { label: 'Open the applications', link: `${origin}/app/members/` },
    ],
  };
  let told = 0;
  for (const userId of await follows.followers('members')) {
    const { rows } = await db.query('select id, kind from app_users where id = $1', [userId]);
    if (!rows[0] || !(await permissions.forUser(rows[0])).includes('members')) continue;
    try {
      if ((await notify.notifyUser(userId, message)).length) told++;
    } catch (err) {
      console.error('Notification failed', err.message);
    }
  }
  return told;
}

/**
 * The decision shows on the form answer the application came from, as its
 * tag (Approved, Rejected), the tag added to the form's if missing.
 */
async function tagAnswer(row, decision) {
  if (!row || !row.response_id) return;
  const key = decision === 'approve' ? 'approved' : 'rejected';
  const label = decision === 'approve' ? 'Approved' : 'Rejected';
  const { rows } = await db.query(
    `select f.id, f.settings from form_responses r join forms f on f.id = r.form_id
     where r.id = $1`,
    [row.response_id]
  );
  if (!rows[0]) return;
  const settings = rows[0].settings || {};
  const tags =
    Array.isArray(settings.tags) && settings.tags.length
      ? settings.tags.slice()
      : [
          { key: 'new', label: 'New' },
          { key: 'seen', label: 'Seen' },
        ];
  if (!tags.some((t) => t.key === key)) {
    tags.push({ key, label });
    await db.query('update forms set settings = $2 where id = $1', [
      rows[0].id,
      { ...settings, tags },
    ]);
  }
  await db.query('update form_responses set status = $2 where id = $1', [row.response_id, key]);
}

async function loadRow(id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ''))) throw new HttpError(404, 'Not found');
  const { rows } = await db.query(`${SELECT} where a.id = $1`, [id]);
  if (!rows.length) throw new HttpError(404, 'Not found');
  return rows[0];
}

function firstName(name) {
  return String(name).split(/\s+/)[0];
}

/** The WhatsApp links for the welcome email, never in the way of sending it. */
async function welcomeLinksOf(who) {
  try {
    return await localGroups.welcomeLinks(who.localGroups);
  } catch (err) {
    console.error('Local groups links unavailable', err.message);
    return { national: '', groups: [] };
  }
}

/**
 * The welcome email: the personal Discord link, the national WhatsApp group
 * and those of the local groups the person chose. { subject, text }.
 */
function welcomeEmail(who, role, link, until, links) {
  const it = [
    `Ciao ${firstName(who.name)},\n\n`,
    'la tua richiesta di entrare nella community di AI Safety for Italy è stata accettata: benvenuto/a!\n\n',
    'Per entrare nel nostro server Discord apri questo link. Ti chiederà di accedere con Discord ' +
      `(se non hai un account puoi crearlo lì) e ti aggiungerà al server come ${role.labelIt}.\n\n`,
    `${link}\n\n`,
    `Il link è personale, vale una volta sola e scade il ${until('it-IT')}.\n\n`,
  ];
  if (links.national)
    it.push(`Entra anche nel gruppo WhatsApp nazionale della community:\n${links.national}\n\n`);
  if (links.groups.length)
    it.push(
      (links.groups.length === 1
        ? 'E nel gruppo WhatsApp della comunità locale che hai scelto:\n'
        : 'E nei gruppi WhatsApp delle comunità locali che hai scelto:\n') +
        links.groups.map((g) => `- ${g.city}: ${g.whatsapp}`).join('\n') +
        '\n\n'
    );
  it.push('A presto,\nil team di AI Safety for Italy\n\n');
  let en =
    `Hi ${firstName(who.name)}, your request to join AI Safety for Italy has been accepted. ` +
    `Open the link above to join our Discord server as ${role.label}: ` +
    `it is personal, works once and expires on ${until('en-GB')}.`;
  const chats = [
    links.national && 'the national WhatsApp group',
    links.groups.length && 'those of the local groups you chose',
  ].filter(Boolean);
  if (chats.length) en += ` Above you will also find ${chats.join(' and ')}.`;
  return {
    subject: 'Benvenuto/a in AI Safety for Italy: entra su Discord',
    text: it.join('') + '---\n\n' + en + '\n',
  };
}

/** Emails the join link; records the outcome. Returns { sent, detail }. */
async function sendInvite(row, siteOrigin, token) {
  const who = details(row);
  if (!who) return { sent: false, detail: 'The application cannot be opened with the current key' };
  const role = ROLES.find((r) => r.key === row.role);
  const link = `${siteOrigin}/api/join?t=${token}`;
  const until = (locale) =>
    new Date(row.join_expires_at).toLocaleDateString(locale, {
      day: 'numeric',
      month: 'long',
      timeZone: 'Europe/Rome',
    });
  try {
    await mail.send({
      to: who.email,
      ...welcomeEmail(who, role, link, until, await welcomeLinksOf(who)),
    });
    await db.query(
      'update member_applications set invite_sent_at = now(), invite_error = null where id = $1',
      [row.id]
    );
    return { sent: true };
  } catch (err) {
    await db.query('update member_applications set invite_error = $2 where id = $1', [
      row.id,
      err.message.slice(0, 300),
    ]);
    return { sent: false, detail: err.message };
  }
}

function newToken() {
  return crypto.randomBytes(24).toString('base64url');
}

/** What the database keeps of a join token: its SHA-256, never the token. */
function tokenHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('base64url');
}

/**
 * Approves (`decision: 'approve'`, with `role`) or rejects a pending
 * application. Approving emails the join link. Returns { application, invite }.
 */
async function decide(user, id, body, { siteOrigin }) {
  await access.authorize(user, 'members', { fresh: true });
  const b = body || {};
  const row = await loadRow(id);
  // No note sent: the one saved already stays (saveNote).
  const note = b.note === undefined ? row.note || '' : text(b.note, 'Note', 2000, false);
  // The working groups chosen (the form's, unless changed): known ones only,
  // all as taking part. Who coordinates is set on Working groups.
  const tags = community
    .cleanTags(b.tags === undefined ? row.tags : b.tags, await community.listGroups())
    .map((t) => ({ group: t.group, level: 'stable' }));
  if (row.kind === 'upgrade') return decideUpgrade(user, row, b, { note, tags });
  let updated;
  const token = newToken();
  if (b.decision === 'approve') {
    if (!ROLES.some((r) => r.key === b.role)) throw new HttpError(400, 'Choose a role');
    if (!roleId(b.role))
      throw new HttpError(503, `The Discord id of the ${b.role} role is not set`);
    // The status check is in the update itself: a double click sends one
    // email. A rejection can still be turned into an approval.
    updated = await db.query(
      `update member_applications set status = 'approved', role = $2, note = $3,
         decided_by = $4, decided_at = now(), join_token = $5,
         join_expires_at = now() + make_interval(days => $6), tags = $7
       where id = $1 and status in ('pending', 'rejected') returning *`,
      [id, b.role, note, user.id, tokenHash(token), JOIN_DAYS, JSON.stringify(tags)]
    );
  } else if (b.decision === 'reject') {
    updated = await db.query(
      `update member_applications set status = 'rejected', note = $2,
         decided_by = $3, decided_at = now()
       where id = $1 and status = 'pending' returning *`,
      [id, note, user.id]
    );
  } else {
    throw new HttpError(400, 'Approve or reject?');
  }
  if (!updated.rows.length) throw new HttpError(409, 'Someone already decided on this application');
  // What was decided, never what the person or the note says.
  await audit.record(user, 'member-decide', id, {
    decision: b.decision,
    role: b.decision === 'approve' ? b.role : undefined,
  });
  await tagAnswer(updated.rows[0], b.decision);
  const invite =
    b.decision === 'approve' ? await sendInvite(updated.rows[0], siteOrigin, token) : undefined;
  return { application: summary(await loadRow(id)), invite };
}

/**
 * A participant asking to become an organizer: they are on Discord already,
 * so approving gives them the Organizer role and their tags at once (no join
 * link), and tells them. Rejecting changes nothing.
 */
async function decideUpgrade(user, row, b, { note, tags }) {
  let updated;
  if (b.decision === 'approve') {
    const organizer = roleId('organizer');
    if (!organizer) throw new HttpError(503, 'The Discord id of the organizer role is not set');
    updated = await db.query(
      `update member_applications set status = 'approved', role = 'organizer', note = $2,
         decided_by = $3, decided_at = now(), joined_at = now(), tags = $4
       where id = $1 and status in ('pending', 'rejected') returning *`,
      [row.id, note, user.id, JSON.stringify(tags)]
    );
    if (!updated.rows.length)
      throw new HttpError(409, 'Someone already decided on this application');
    if (permissions.botConfigured()) {
      const give = await permissions.bot(
        `/guilds/${process.env.DISCORD_GUILD_ID}/members/${row.discord_id}/roles/${organizer}`,
        { method: 'PUT' }
      );
      if (!give.ok) {
        await db.query('update member_applications set join_error = $2 where id = $1', [
          row.id,
          `Giving the organizer role failed (${give.status})`,
        ]);
      }
    }
    const who = details(row) || {};
    await community.fromApplication({
      email: who.email,
      name: who.name,
      role: 'organizer',
      tags,
      discordId: row.discord_id,
      source: 'upgrade',
      at: row.created_at,
      by: user,
      applicationId: row.id,
    });
    const { rows: users } = await db.query('select id from app_users where discord_id = $1', [
      row.discord_id,
    ]);
    if (users[0]) {
      await notify
        .notifyUser(users[0].id, {
          subject: 'You are now an organizer',
          lines: [
            'Your request to join the organizers of AI Safety for Italy was approved: you have the Organizer role on Discord, with your working groups.',
          ],
        })
        .catch((err) => console.error('Notification failed', err.message));
    }
  } else if (b.decision === 'reject') {
    updated = await db.query(
      `update member_applications set status = 'rejected', note = $2, decided_by = $3,
         decided_at = now() where id = $1 and status = 'pending' returning *`,
      [row.id, note, user.id]
    );
    if (!updated.rows.length)
      throw new HttpError(409, 'Someone already decided on this application');
  } else {
    throw new HttpError(400, 'Approve or reject?');
  }
  await audit.record(user, 'member-decide', row.id, { decision: b.decision, upgrade: true });
  return { application: summary(await loadRow(row.id)) };
}

// ── Becoming an organizer ────────────────────────────────────────────────────
// A participant fills in the organizers' part of the sign-up form from the
// dashboard (/app/organizer/); it reaches the board flagged as an upgrade.

/** The organizers' questions, the working groups as they are now. */
async function upgradeSchema() {
  const schemaLib = require('./forms/schema');
  const groups = await community.listGroups();
  const options = groups.map((g) => ({ id: g.id, label: { it: g.titleIt, en: g.titleEn } }));
  const q = (id, type, it, en, extra = {}) => ({ id, type, label: { it, en }, ...extra });
  const schema = schemaLib.cleanSchema({
    languages: ['it', 'en'],
    title: { it: 'Diventa organizzatore', en: 'Become an organizer' },
    confirmation: {
      it: 'Grazie! Il team valuterà la tua richiesta e ti avviserà.',
      en: 'Thank you! The team will review your request and let you know.',
    },
    items: [
      q(
        'groups',
        'multi',
        'In quali gruppi di lavoro vorresti partecipare stabilmente?',
        'Which working groups would you like to take part in regularly?',
        { optionsFrom: 'work_groups', required: true }
      ),
      q(
        'hours',
        'number',
        'Quante ore vuoi dedicare ad AI Safety Italy ogni mese?',
        'How many hours a month would you like to give AI Safety Italy?',
        { min: 0, max: 200, required: true }
      ),
      q(
        'experience',
        'long_text',
        'Hai esperienza pregressa rilevante che vuoi segnalare?',
        'Any relevant experience you would like to mention?'
      ),
      q(
        'initiative',
        'long_text',
        "Hai già in mente un'iniziativa specifica che vorresti proporre o supportare?",
        'Do you have a specific initiative in mind you would like to propose or support?'
      ),
    ],
  });
  return {
    ...schema,
    items: schema.items.map((i) => (i.optionsFrom === 'work_groups' ? { ...i, options } : i)),
  };
}

/**
 * Whether this member may ask to become an organizer: a participant on
 * Discord, not an organizer yet, with no request waiting. { can, pending }.
 */
async function upgradeState(user) {
  if (!user || user.kind !== 'discord') return { can: false, pending: false };
  const roles = await permissions.rolesOf(user);
  const participant = roleId('participant');
  const organizer = roleId('organizer');
  if (!participant || !roles.includes(participant) || (organizer && roles.includes(organizer)))
    return { can: false, pending: false };
  const { rows: me } = await db.query('select discord_id from app_users where id = $1', [user.id]);
  const { rows } = await db.query(
    `select 1 from member_applications where kind = 'upgrade' and discord_id = $1 and status = 'pending'`,
    [me[0] && me[0].discord_id]
  );
  return { can: !rows.length, pending: rows.length > 0 };
}

/** The organizers' part, answered: a request on the board, flagged as an upgrade. */
async function requestUpgrade(user, answersIn, { siteOrigin } = {}) {
  const state = await upgradeState(user);
  if (state.pending) throw new HttpError(409, 'Your request is already waiting for the team');
  if (!state.can) throw new HttpError(403, 'Only participants can ask to become organizers');
  const schemaLib = require('./forms/schema');
  const schema = await upgradeSchema();
  const { answers } = schemaLib.cleanAnswers(schema, answersIn);
  const { rows } = await db.query('select * from app_users where id = $1', [user.id]);
  const me = rows[0];
  // Who coordinates is chosen on Working groups, not asked here.
  const tags = ((answers.groups && answers.groups.selected) || []).map((group) => ({
    group,
    level: 'stable',
  }));
  const lang = schema.languages[0];
  const list = schemaLib
    .answerable(schema)
    .filter((it) => answers[it.id] !== undefined)
    .map((it) => ({
      label: schemaLib.textIn(schema, it.label, lang),
      value: schemaLib.answerText(schema, it, answers[it.id]),
    }));
  const created = await createApplication(
    {
      name: me.name,
      // The Discord account's email; a placeholder when Discord gave none.
      email: me.email || `${me.discord_id}@discord.invalid`,
      requestedRole: 'organizer',
      answers: list,
      tags,
      kind: 'upgrade',
      discordId: me.discord_id,
      discordName: me.name,
    },
    { source: 'upgrade' }
  );
  if (siteOrigin) await notifyFollowers(siteOrigin).catch(() => 0);
  return { id: created.id, confirmation: schema.confirmation };
}

/**
 * Someone made an organizer elsewhere (Members board: their card, several at
 * once, or a Discord difference settled): their request to become one, if
 * waiting, is approved with it, so the applications say what Discord and the
 * board say. Returns how many requests were closed.
 */
async function upgradeSettled(user, discordId) {
  if (!discordId) return 0;
  const { rows } = await db.query(
    `update member_applications set status = 'approved', role = 'organizer',
       note = coalesce(nullif(note, ''), 'Made an organizer on the members board'),
       decided_by = $2, decided_at = now(), joined_at = now()
     where kind = 'upgrade' and status = 'pending' and discord_id = $1 returning id`,
    [discordId, user.id]
  );
  for (const r of rows) {
    await audit.record(user, 'member-decide', r.id, {
      decision: 'approve',
      upgrade: true,
      from: 'members-board',
    });
  }
  return rows.length;
}

/** A fresh link for an approved person who has not joined yet. */
async function resendInvite(user, id, { siteOrigin }) {
  await access.authorize(user, 'members', { fresh: true });
  await loadRow(id);
  const token = newToken();
  const { rows } = await db.query(
    `update member_applications set join_token = $2,
       join_expires_at = now() + make_interval(days => $3), join_error = null, join_started_at = null
     where id = $1 and status = 'approved' and joined_at is null returning *`,
    [id, tokenHash(token), JOIN_DAYS]
  );
  if (!rows.length) throw new HttpError(409, 'Only approved people who have not joined yet');
  await audit.record(user, 'member-resend', id);
  const invite = await sendInvite(rows[0], siteOrigin, token);
  return { application: summary(await loadRow(id)), invite };
}

// ── Before deciding: the note, being in touch ───────────────────────────────

/** Saves the internal note alone, at any stage: no decision, no email. */
async function saveNote(user, id, body) {
  await access.authorize(user, 'members');
  const note = text((body || {}).note, 'Note', 2000, false);
  await loadRow(id);
  await db.query('update member_applications set note = $2 where id = $1', [id, note]);
  // That it changed, never what it says.
  await audit.record(user, 'member-note', id);
  return { application: summary(await loadRow(id)) };
}

/**
 * Marks a pending application as contacted (asked for more details some way
 * other than the board's email), or back to be reviewed.
 */
async function setContacted(user, id, body) {
  await access.authorize(user, 'members');
  const on = Boolean((body || {}).on);
  await loadRow(id);
  const { rows } = on
    ? await db.query(
        `update member_applications set contacted_at = coalesce(contacted_at, now()),
           contacted_by = coalesce(contacted_by, $2)
         where id = $1 and status = 'pending' returning id`,
        [id, user.id]
      )
    : await db.query(
        `update member_applications set contacted_at = null, contacted_by = null
         where id = $1 and status = 'pending' returning id`,
        [id]
      );
  if (!rows.length) throw new HttpError(409, 'Only applications still to be decided');
  await audit.record(user, 'member-contacted', id, { on });
  return { application: summary(await loadRow(id)) };
}

/**
 * Emails a pending applicant from the board, to ask for more details: from
 * the mailbox in the name of who writes, replies to (and a copy in) the
 * team's inbox. Marks the application as contacted. What it says is not
 * kept, here or on the audit trail. Returns { application }.
 */
async function contact(user, id, body) {
  await access.authorize(user, 'members', { fresh: true });
  const b = body || {};
  const subject = text(b.subject, 'Subject', CONTACT_LIMITS.subject, true);
  const message = text(b.text, 'Message', CONTACT_LIMITS.text, true);
  const row = await loadRow(id);
  if (row.status !== 'pending') throw new HttpError(409, 'Only applications still to be decided');
  const who = details(row);
  if (!who) throw new HttpError(409, 'The application cannot be opened with the current key');
  // An upgrade whose Discord account gave no email has a placeholder.
  if (!isEmail(who.email) || /\.invalid$/i.test(who.email))
    throw new HttpError(409, 'This application has no email to write to');
  const { rows: me } = await db.query('select name from app_users where id = $1', [user.id]);
  const reply = contactAddress();
  try {
    await mail.send({
      to: who.email,
      bcc: reply,
      replyTo: reply,
      senderName: (me[0] && me[0].name) || undefined,
      personal: true,
      subject,
      text: message.endsWith('\n') ? message : `${message}\n`,
    });
  } catch (err) {
    if (err.status) throw err;
    throw new HttpError(502, `The email was not sent: ${err.message}`);
  }
  await db.query(
    `update member_applications set contacted_at = now(), contacted_by = $2,
       contact_emails = contact_emails + 1
     where id = $1`,
    [id, user.id]
  );
  await audit.record(user, 'member-contact', id);
  return { application: summary(await loadRow(id)) };
}

class JoinError extends Error {
  /** `code` is shown on /join/: invalid, expired, used, failed. */
  constructor(code, detail) {
    super(detail || code);
    this.code = code;
  }
}

/** The approved application a join link belongs to; throws JoinError. */
async function checkJoinToken(token) {
  if (!/^[\w-]{20,64}$/.test(String(token || ''))) throw new JoinError('invalid');
  const { rows } = await db.query('select * from member_applications where join_token = $1', [
    tokenHash(token),
  ]);
  const row = rows[0];
  if (!row || row.status !== 'approved') throw new JoinError('invalid');
  if (row.joined_at) throw new JoinError('used');
  if (new Date(row.join_expires_at) < new Date()) throw new JoinError('expired');
  return row;
}

/** How long a click on the join link holds it: longer than a function runs. */
const JOIN_LEASE_SECONDS = 120;

/**
 * Takes the link for this join, in one statement: of two clicks at the same
 * moment, one wins and the other is asked to retry. Only a lease
 * (join_started_at): released if joining fails, and if the join is cut short
 * without a word (Discord silent, the function stopped) it runs out by
 * itself, so the link never stays taken by someone who is not in.
 */
async function claim(row) {
  const { rows } = await db.query(
    `update member_applications set join_started_at = now(), join_error = null
     where id = $1 and status = 'approved' and joined_at is null and join_expires_at > now()
       and (join_started_at is null
            or join_started_at < now() - make_interval(secs => $2))
     returning *`,
    [row.id, JOIN_LEASE_SECONDS]
  );
  if (!rows.length) {
    const { rows: now } = await db.query(
      'select joined_at from member_applications where id = $1',
      [row.id]
    );
    if (now[0] && now[0].joined_at) throw new JoinError('used');
    throw new JoinError('failed', 'Another click on this link is being handled');
  }
  return rows[0];
}

async function release(row, error) {
  await db.query(
    'update member_applications set join_started_at = null, join_error = $2 where id = $1',
    [row.id, String(error).slice(0, 300)]
  );
}

async function markJoined(row, discordId, discordName, emailMatch) {
  await db.query(
    // The token stays, so opening the link again says "already used".
    `update member_applications set discord_id = $2, discord_name = $3, join_email_match = $4,
       joined_at = now(), join_started_at = null, join_error = null
     where id = $1`,
    [row.id, discordId, discordName, emailMatch]
  );
}

/** Does the Discord account's verified email match the application's? null: unknown. */
function sameEmail(row, discordUser) {
  const who = details(row);
  if (!who || !discordUser.email || discordUser.verified === false) return null;
  return String(discordUser.email).trim().toLowerCase() === String(who.email).toLowerCase();
}

/**
 * The second half of the join link: Discord sent back `code`. Adds the person
 * to the server with their role (or gives them the role if already in), and
 * links the application to their Discord account.
 */
async function completeJoin(token, { code, redirectUri }, fetchImpl) {
  const row = await claim(await checkJoinToken(token));
  let accessToken;
  let user;
  try {
    ({ accessToken, user } = await discord.exchange({ code, redirectUri }, fetchImpl));
  } catch (err) {
    await release(row, err.message);
    throw err;
  }
  // Who they are, kept at once: if a step below fails, the board still knows
  // the account, and can finish the join from there (linkJoin).
  await db.query(
    'update member_applications set discord_id = $2, discord_name = $3 where id = $1',
    [row.id, user.id, user.global_name || user.username]
  );
  try {
    await addToServer(user.id, accessToken, roleId(row.role));
  } catch (err) {
    await release(row, err.message);
    throw new JoinError('failed', err.message);
  }
  await markJoined(row, user.id, user.global_name || user.username, sameEmail(row, user));
  await joinCommunity(row, user.id);
}

// Adding someone to the server can take Discord several seconds, and it may
// add them even when the answer does not come back in time.
const JOIN_TIMEOUT_MS = 15000;

/** Is this account on the server? null: Discord did not say. */
async function onServer(discordId) {
  try {
    const res = await permissions.bot(
      `/guilds/${process.env.DISCORD_GUILD_ID}/members/${discordId}`,
      {
        timeoutMs: JOIN_TIMEOUT_MS,
      }
    );
    if (res.ok) return res.body || {};
    return res.status === 404 ? false : null;
  } catch {
    return null;
  }
}

/** Gives the role, a second time if the first try fails. */
async function giveRole(discordId, role) {
  const path = `/guilds/${process.env.DISCORD_GUILD_ID}/members/${discordId}/roles/${role}`;
  let last;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await permissions.bot(path, { method: 'PUT', timeoutMs: JOIN_TIMEOUT_MS });
      if (res.ok) return;
      last = new Error(`Giving the role failed (${res.status})`);
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

/**
 * Adds the person to the server with the role. 201: added with it. 204: was
 * already in, and the role is not applied that way, hence giveRole (harmless
 * after a 201). When the first call fails or times out, Discord is asked
 * whether they are in after all before calling it a failure.
 */
async function addToServer(discordId, accessToken, role) {
  let failure;
  try {
    const add = await permissions.bot(
      `/guilds/${process.env.DISCORD_GUILD_ID}/members/${discordId}`,
      {
        method: 'PUT',
        json: { access_token: accessToken, roles: [role] },
        timeoutMs: JOIN_TIMEOUT_MS,
      }
    );
    if (!add.ok) failure = new Error(`Adding to the server failed (${add.status})`);
  } catch (err) {
    failure = err;
  }
  if (failure && !(await onServer(discordId))) throw failure;
  await giveRole(discordId, role);
}

/**
 * For someone whose join failed on our side but who is on the server (or
 * joined some other way): the board names their Discord account, the role is
 * given and the application counts as joined, as the link would have done.
 * body { discordId }. Returns { application }.
 */
async function linkJoin(user, id, body) {
  await access.authorize(user, 'members', { fresh: true });
  const row = await loadRow(id);
  if (row.status !== 'approved' || row.joined_at || (row.kind || 'join') !== 'join')
    throw new HttpError(409, 'Only approved people who have not joined yet');
  const discordId = String((body || {}).discordId || '');
  if (!/^[\w-]{1,40}$/.test(discordId)) throw new HttpError(400, 'Which Discord account?');
  if (!permissions.botConfigured()) throw new HttpError(409, 'The Discord bot is not set up');
  const member = await onServer(discordId);
  if (member === false) throw new HttpError(409, 'That account is not on the Discord server');
  if (member === null) throw new HttpError(502, 'Discord did not answer: try again');
  try {
    await giveRole(discordId, roleId(row.role));
  } catch (err) {
    throw new HttpError(502, err.message);
  }
  const u = member.user || {};
  await markJoined(
    row,
    discordId,
    member.nick || u.global_name || u.username || row.discord_name,
    null
  );
  await joinCommunity(row, discordId);
  await audit.record(user, 'member-link-join', id);
  return { application: summary(await loadRow(id)) };
}

/** The person who just joined, in the community directory with their tags. */
async function joinCommunity(row, discordId) {
  const who = details(row) || {};
  try {
    await community.fromApplication({
      email: who.email,
      name: who.name,
      profile: who.profile,
      location: who.location,
      areas: who.areas,
      publish: who.publish,
      role: row.role || 'participant',
      tags: row.tags || [],
      discordId,
      source: 'application',
      at: row.created_at,
      applicationId: row.id,
    });
  } catch (err) {
    // They are in: a failure here is fixed from Members, not by failing the join.
    console.error('Adding to the community failed', err.message);
  }
}

/** Local development, without Discord: the link joins at once. */
async function completeJoinDev(token) {
  const row = await claim(await checkJoinToken(token));
  await markJoined(row, `dev-${row.id.slice(0, 8)}`, (details(row) || {}).name || 'Dev', null);
  await joinCommunity(row, `dev-${row.id.slice(0, 8)}`);
}

module.exports = {
  ROLES,
  JoinError,
  boardRoles,
  roleId,
  upgradeSettled,
  applicationsOf,
  invited,
  createApplication,
  listApplications,
  upgradeSchema,
  upgradeState,
  requestUpgrade,
  setFollowing,
  notifyFollowers,
  decide,
  resendInvite,
  saveNote,
  setContacted,
  contact,
  checkJoinToken,
  completeJoin,
  linkJoin,
  completeJoinDev,
  dropOldAnswers,
  joinCommunity,
  devMode,
};
