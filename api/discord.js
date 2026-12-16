// /api/discord: sign-in with Discord.
//   GET [?next=/app/…]        -> sends the browser to Discord
//   GET ?code=…&state=…       -> Discord sends it back here; signs in and
//                                goes on to `next` (or /app/)
// Failures land on /app/login/?error=<code>.
//   GET ?flow=mentee          -> the sign-in of /mentee/ (server/mentee-auth.js):
//                                only the Mentee and Mentor roles, a session of
//                                /mentee/ only, never one of /app/; back to
//                                /mentee/, failures to /mentee/?error=<code>.
// The same return address serves both, so no other one is registered on
// Discord; the state cookie says which sign-in the trip started as.
//   POST                      -> a click on a button under the bot's
//                                messages (server/discord-interactions.js),
//                                signed by Discord
//
// The state cookie ties the return trip to the browser that started it. It
// is SameSite=Lax because the return is a navigation coming from discord.com,
// which a Strict cookie would not be sent with.
const crypto = require('crypto');
const { route, redirect, origin, getQuery, getCookie } = require('../server/http');
const auth = require('../server/auth');
const discord = require('../server/discord');
const permissions = require('../server/permissions');
const interactions = require('../server/discord-interactions');
const menteeAuth = require('../server/mentee-auth');

/** The body as sent, read from the request itself: the signature is over these bytes. */
async function rawBody(req) {
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 100000) break;
  }
  return raw;
}

const STATE_COOKIE = 'ais_oauth';
const NEXT = /^\/app\/[\w/-]*(\?[\w=&%.-]*)?$/;

function fail(res, code, flow) {
  res.setHeader('Set-Cookie', auth.cookieHeader(STATE_COOKIE, '', 0, 'Lax'));
  const page = flow === 'mentee' ? '/mentee/' : '/app/login/';
  redirect(res, `${page}?error=${encodeURIComponent(code)}`);
}

/** The return trip of /mentee/'s sign-in: a session of /mentee/ and no other. */
async function menteeSignIn(res, code, redirectUri) {
  const profile = await discord.verify({
    code,
    redirectUri,
    onlyRoles: menteeAuth.allowedRoles(),
  });
  const row = await menteeAuth.upsert(profile);
  res.setHeader('Set-Cookie', [
    auth.cookieHeader(STATE_COOKIE, '', 0, 'Lax'),
    menteeAuth.sessionCookie(row),
  ]);
  redirect(res, '/mentee/');
}

module.exports = route({
  async GET(req, res) {
    const query = getQuery(req);
    const asked = query.flow === 'mentee' ? 'mentee' : 'app';
    if (!discord.isConfigured()) return fail(res, 'unavailable', asked);
    const redirectUri = `${origin(req)}/api/discord`;

    if (!query.code && !query.error) {
      const state = crypto.randomBytes(16).toString('base64url');
      const next = NEXT.test(query.next || '') ? query.next : '/app/';
      const cookie = Buffer.from(JSON.stringify({ state, next, flow: asked })).toString(
        'base64url'
      );
      res.setHeader('Set-Cookie', auth.cookieHeader(STATE_COOKIE, cookie, 600, 'Lax'));
      return redirect(res, discord.authorizeUrl({ state, redirectUri }));
    }

    let saved = {};
    try {
      saved = JSON.parse(Buffer.from(getCookie(req, STATE_COOKIE) || '', 'base64url').toString());
    } catch {
      /* missing or mangled: handled as a state mismatch below */
    }
    const flow = saved.flow === 'mentee' ? 'mentee' : 'app';
    if (!saved.state || saved.state !== query.state) return fail(res, 'expired', flow);
    if (query.error) return fail(res, 'denied', flow);

    try {
      if (flow === 'mentee') return await menteeSignIn(res, query.code, redirectUri);
      // Roles given content permissions on the dashboard get in too.
      const profile = await discord.verify({
        code: query.code,
        redirectUri,
        allowRoles: permissions.anyContentRole,
      });
      const user = await auth.upsertDiscordUser(profile);
      res.setHeader('Set-Cookie', [
        auth.cookieHeader(STATE_COOKIE, '', 0, 'Lax'),
        auth.cookieHeader(auth.COOKIE, await auth.sessionFor(user.id), 7 * 86400),
      ]);
      redirect(res, NEXT.test(saved.next || '') ? saved.next : '/app/');
    } catch (err) {
      if (!(err instanceof discord.LoginError) || err.code === 'failed') {
        console.error('Discord sign-in failed', err.message, err.body || '');
      }
      fail(res, err instanceof discord.LoginError ? err.code : 'failed', flow);
    }
  },

  async POST(req, res) {
    const raw = await rawBody(req);
    if (
      !interactions.verify(
        raw,
        req.headers['x-signature-ed25519'],
        req.headers['x-signature-timestamp']
      )
    ) {
      res.statusCode = 401;
      return res.end('invalid request signature');
    }
    let interaction;
    try {
      interaction = JSON.parse(raw);
    } catch {
      res.statusCode = 400;
      return res.end('bad request');
    }
    const reply = await interactions.handle(interaction);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(reply));
  },
});
