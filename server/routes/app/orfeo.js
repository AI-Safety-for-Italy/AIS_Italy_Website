// /api/app/orfeo: the ORFEO side of the mentees' GPU hours (server/orfeo.js).
// No session: each caller brings a token.
//   The monitor (scripts/orfeo/monitor.sh), header "Authorization: Bearer
//   <ORFEO_MONITOR_TOKEN>":
//     GET  ?view=pool                         -> { usernames, since }
//     POST ?action=ingest { jobs, complete }  -> { stored, ignored, alerts }
//   The mentee's checker (src/orfeo/ais4i-orfeo), header "Authorization:
//   Bearer <their token from /mentee/>":
//     GET  ?view=me                           -> their project's GPU hours
//     POST ?action=hello { username, version } -> installed: links the ORFEO username
//     POST ?action=declare { jobId, gpuType, gpus, minutes } -> a job it submitted
// Under /api/app/ only because the hosting plan counts functions (api/app.js).
const { route, sendJson, readJson, getQuery, siteUrl, HttpError } = require('../../http');
const orfeo = require('../../orfeo');
const resources = require('../../resources');

module.exports = route({
  async GET(req, res) {
    const { view } = getQuery(req);
    res.setHeader('Cache-Control', 'no-store');
    if (view === 'me') return sendJson(res, 200, await orfeo.me(req));
    if (view === 'pool') {
      orfeo.authorizeMonitor(req);
      return sendJson(res, 200, await orfeo.pool());
    }
    throw new HttpError(400, 'Unknown view');
  },
  async POST(req, res) {
    const { action } = getQuery(req);
    if (action === 'hello') return sendJson(res, 200, await orfeo.hello(req, await readJson(req)));
    if (action === 'declare')
      return sendJson(res, 200, await orfeo.declare(req, await readJson(req)));
    if (action !== 'ingest') throw new HttpError(400, 'Unknown action');
    orfeo.authorizeMonitor(req);
    // Up to 5000 jobs of ~300 bytes each.
    const body = (await readJson(req, { max: 2_000_000 })) || {};
    sendJson(res, 200, await resources.orfeoIngest(body, { origin: siteUrl(req) }));
  },
});
