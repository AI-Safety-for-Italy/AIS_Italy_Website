// Time polls for the mentees and mentors, on /mentee/: the same polls as
// /app/polls/ (server/polls.js), and the same voting page (/meet/?p=…), with
// a smaller set of tools: make a poll, share its link, read the answers,
// choose the time, close, reopen, delete. No calendars, no emailed invites,
// no sharing with Discord roles: those are /app/'s.
//
// A poll belongs to a row of app_users (the owner its answers are told to,
// on Discord). A mentee signed in only on /mentee/ gets theirs by their
// Discord id: the row of whoever has it already (signed in on /app/ too,
// left as it is), or a new one with no roles, that opens nothing of /app/.
const db = require('./db');
const polls = require('./polls');
const { HttpError } = require('./http');

/** The app_users row this mentee owns polls as; made the first time. */
async function ownerOf(mentee) {
  if (!mentee.discordId) throw new HttpError(403, 'Polls need a Discord account');
  const found = await db.query('select id from app_users where discord_id = $1', [
    String(mentee.discordId),
  ]);
  if (found.rows[0]) return found.rows[0].id;
  // No roles and no sign-in: a name to own polls by, nothing more.
  const { rows } = await db.query(
    // Told on Discord (no email: they stay out of every list made by email).
    `insert into app_users (kind, discord_id, name, avatar_url, roles, notify_channel)
     values ('discord', $1, $2, $3, '{}', 'discord')
     on conflict (discord_id) do update set discord_id = excluded.discord_id
     returning id`,
    [String(mentee.discordId), mentee.name, mentee.avatarUrl || null]
  );
  return rows[0].id;
}

/**
 * The polls /mentee/ may show and change: the owner's, with no calendar and
 * no emailed invites (those made on /app/ with them stay there, where their
 * calendar copy and cancellations are kept in step).
 */
async function simpleIds(owner) {
  const { rows } = await db.query(
    `select id from polls where owner_id = $1 and calendar_id is null
       and invited_to_meeting is null`,
    [owner]
  );
  return new Set(rows.map((r) => r.id));
}

async function checkSimple(owner, id) {
  if (!(await simpleIds(owner)).has(String(id))) throw new HttpError(404, 'No such poll');
}

/** Only the owner's own polls: those shared through /app/ stay there. */
async function list(mentee) {
  const owner = await ownerOf(mentee);
  const [all, simple] = await Promise.all([polls.listPolls(owner), simpleIds(owner)]);
  return {
    polls: all
      .filter((p) => p.canManage && simple.has(p.id))
      .map((p) => ({
        id: p.id,
        token: p.token,
        title: p.title,
        status: p.status,
        open: p.open,
        durationMinutes: p.durationMinutes,
        responseCount: p.responseCount,
        slotCount: p.slotCount,
        firstSlot: p.firstSlot,
        lastSlot: p.lastSlot,
        finalStart: p.finalStart,
        deadline: p.deadline,
        createdAt: p.createdAt,
      })),
  };
}

/** One poll, whole, without the voters' emails: /mentee/ never shows them. */
function shape(p) {
  return {
    id: p.id,
    token: p.token,
    title: p.title,
    description: p.description,
    location: p.location,
    durationMinutes: p.durationMinutes,
    timezone: p.timezone,
    deadline: p.deadline,
    status: p.status,
    open: p.open,
    notify: p.notify,
    finalSlotId: p.finalSlotId,
    slots: p.slots,
    responses: p.responses.map((r) => ({ id: r.id, name: r.name, votes: r.votes })),
  };
}

async function get(mentee, id) {
  const owner = await ownerOf(mentee);
  await checkSimple(owner, id);
  return shape(await polls.getPollAdmin(id, owner));
}

async function create(mentee, body = {}) {
  const owner = await ownerOf(mentee);
  const created = await polls.createPoll(
    {
      title: body.title,
      description: body.description,
      location: body.location,
      durationMinutes: body.durationMinutes,
      timezone: body.timezone,
      deadline: body.deadline || null,
      hideResponses: Boolean(body.hideResponses),
      notify: body.notify === undefined ? true : Boolean(body.notify),
      slots: body.slots,
      inviteOnly: false,
    },
    owner
  );
  return get(mentee, created.id);
}

/**
 * The owner's changes: { status: open|closed } to close or reopen, { slotId }
 * to choose the time (and close it), { unschedule: true } to undo the choice.
 */
async function change(mentee, id, body = {}) {
  const owner = await ownerOf(mentee);
  await checkSimple(owner, id);
  if (body.slotId) return shape(await polls.finalizePoll(id, { slotId: body.slotId }, owner));
  if (body.unschedule) return shape(await polls.unschedulePoll(id, owner));
  if (body.status === 'open' || body.status === 'closed')
    return shape(await polls.updatePoll(id, { status: body.status }, owner));
  throw new HttpError(400, 'Nothing to change');
}

async function remove(mentee, id) {
  const owner = await ownerOf(mentee);
  await checkSimple(owner, id);
  await polls.deletePoll(id, owner);
  return list(mentee);
}

module.exports = { ownerOf, list, get, create, change, remove };
