// PROOF OF CONCEPT (server/forms/video.js): /api/form-video
//   POST ?f=<slug>&q=<question>  { token }
//        -> { prompt, seconds, ticket } on this machine,
//           { prompt, seconds, videoId, upload: { url, headers } } with Blob
//   PUT  ?ticket=…   the recording as the body   -> { videoId } (this machine)
//   GET  ?form=…&response=…&q=…  signed in, may read the form -> the video,
//        or a redirect to a short-lived address in Blob
const fs = require('fs');
const { route, sendJson, readJson, getQuery, HttpError } = require('../server/http');
const { requireUser } = require('../server/auth');
const forms = require('../server/forms/forms');
const video = require('../server/forms/video');

function ready() {
  if (!video.enabled()) throw new HttpError(404, 'Video answers are not available here');
}

/** The whole file, or the one range asked for: a player seeks with ranges. */
function send(req, res, { file, type }) {
  const { size } = fs.statSync(file);
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  const start = range ? Number(range[1]) : 0;
  const end = range && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'no-store');
  if (start > end) {
    res.statusCode = 416;
    res.setHeader('Content-Range', `bytes */${size}`);
    return res.end();
  }
  res.statusCode = range ? 206 : 200;
  if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Length', end - start + 1);
  fs.createReadStream(file, { start, end }).pipe(res);
}

const handler = route({
  async POST(req, res) {
    ready();
    const { f, q } = getQuery(req);
    sendJson(res, 200, await forms.startVideo(f, q, (await readJson(req)).token));
  },
  async GET(req, res) {
    ready();
    const user = await requireUser(req);
    const { form, response, q } = getQuery(req);
    const found = await forms.videoOf(user, form, response, q);
    if (found.file) return send(req, res, found);
    res.statusCode = 302;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Location', await video.link(found));
    res.end();
  },
});

// The upload's body is the video itself, which route() (JSON only) refuses. A
// video content type still needs a CORS preflight from another site, and the
// signed ticket is what allows the write.
async function upload(req, res) {
  try {
    ready();
    sendJson(res, 201, await video.save(getQuery(req).ticket, req));
  } catch (err) {
    if (!(err instanceof HttpError)) console.error(err);
    sendJson(res, err.status || 500, {
      error: err.status ? err.message : 'Something went wrong',
    });
  }
}

module.exports = (req, res) => (req.method === 'PUT' ? upload(req, res) : handler(req, res));
