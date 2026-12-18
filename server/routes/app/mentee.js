// /api/app/mentee: the page of the mentees and mentors, /mentee/
// (server/resources.js), with its own session (server/mentee-auth.js).
// Under /api/app/ only because the hosting plan counts functions (api/app.js):
// it takes no session of /app/, and gives none.
//   GET                                       -> what /mentee/ shows; 401 signed out
//   GET    ?guide=<page>                      -> a page of the Compute Cluster guide
//   GET    ?polls=1                           -> my time polls (server/mentee-polls.js)
//   GET    ?poll=<id>                         -> one of them, with its answers
//   POST   ?action=poll-create { title, durationMinutes, timezone, slots, … }
//   POST   ?action=poll-change { id, status? | slotId? | unschedule? }
//   POST   ?action=poll-delete { id }
//   POST   ?action=request { matchId, title, category, amount, reason, link? }
//   POST   ?action=withdraw { id }            -> the mentee takes a request back
//   POST   ?action=decide { id, approve, note? }  -> a mentor's answer
//   POST   ?action=access { serviceId, note?, email? } -> asks for a service
//   POST   ?action=access-decide { id, approve, note? } -> a mentor's answer to it
//   POST   ?action=orfeo-token { project? }   -> a new token for the ORFEO checker; + orfeoToken
//   POST   ?action=logout                     -> signs out, on every device
//   POST   ?action=dev { name, side, email }  -> local development only
// Signing in is a trip to Discord: /api/discord?flow=mentee.
const { route, sendJson, readJson, getQuery, siteUrl, HttpError } = require('../../http');
const menteeAuth = require('../../mentee-auth');
const permissions = require('../../permissions');
const resources = require('../../resources');
const menteePolls = require('../../mentee-polls');

/** Local development: a stand-in for Discord, as /app/ has one. */
async function devSignIn(res, body) {
  if (!permissions.devLogin()) throw new HttpError(404, 'Not found');
  const name = String(body.name || '')
    .trim()
    .slice(0, 80);
  if (!name) throw new HttpError(400, 'Enter a name');
  const roles = permissions.menteeRoles();
  const role = body.side === 'mentor' ? roles.mentor : roles.mentee;
  const row = await menteeAuth.upsert({
    discordId: `dev-mentee-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    name,
    email:
      String(body.email || '')
        .trim()
        .toLowerCase() || null,
    roles: [role],
  });
  res.setHeader('Set-Cookie', menteeAuth.sessionCookie(row));
  sendJson(res, 200, { ok: true });
}

module.exports = route({
  async GET(req, res) {
    const mentee = await menteeAuth.requireMentee(req);
    res.setHeader('Cache-Control', 'no-store');
    const { guide, polls, poll } = getQuery(req);
    if (guide !== undefined)
      return sendJson(res, 200, await resources.clusterGuide(mentee, guide, siteUrl(req)));
    if (polls !== undefined) return sendJson(res, 200, await menteePolls.list(mentee));
    if (poll !== undefined) return sendJson(res, 200, await menteePolls.get(mentee, poll));
    sendJson(res, 200, await resources.menteeView(mentee));
  },
  async POST(req, res) {
    const { action } = getQuery(req);
    const body = (await readJson(req)) || {};
    if (action === 'dev') return devSignIn(res, body);
    if (action === 'logout') {
      try {
        const mentee = await menteeAuth.requireMentee(req);
        await menteeAuth.endSessions(mentee.id);
      } catch {
        /* already signed out: the cookie goes anyway */
      }
      res.setHeader('Set-Cookie', menteeAuth.signOutCookie());
      return sendJson(res, 200, { ok: true });
    }
    const mentee = await menteeAuth.requireMentee(req);
    if (action === 'request') sendJson(res, 201, await resources.createRequest(mentee, body));
    else if (action === 'withdraw')
      sendJson(res, 200, await resources.withdrawRequest(mentee, body.id));
    else if (action === 'decide')
      sendJson(res, 200, await resources.mentorDecide(mentee, body.id, body));
    else if (action === 'access') sendJson(res, 200, await resources.requestAccess(mentee, body));
    else if (action === 'orfeo-token') sendJson(res, 200, await resources.orfeoToken(mentee, body));
    else if (action === 'poll-create') sendJson(res, 201, await menteePolls.create(mentee, body));
    else if (action === 'poll-change')
      sendJson(res, 200, await menteePolls.change(mentee, body.id, body));
    else if (action === 'poll-delete')
      sendJson(res, 200, await menteePolls.remove(mentee, body.id));
    else if (action === 'access-decide')
      sendJson(res, 200, await resources.mentorAccess(mentee, body.id, body));
    else throw new HttpError(400, 'Unknown action');
  },
});
