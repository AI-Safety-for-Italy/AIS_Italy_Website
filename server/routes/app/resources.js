// /api/app/resources: the mentee resources, for the direttivo
// (server/resources.js), who holds `resources_admin`.
//   GET                                   -> { budget, projects, categories }
//   GET    ?view=export                   -> every request as a CSV file (audited)
//   GET    ?preview=<project id>&side=mentee|mentor -> that project as /mentee/ shows it
//   GET    ?guide=<page>                  -> a page of the Compute Cluster guide, hidden or not
//   GET    ?guide=<page>&source=1         -> its Markdown, for the editor
//   POST   ?action=decide { id, approve, note? }  -> approve or decline a request
//   POST   ?action=paid { id }            -> bought or reimbursed
//   POST   ?action=cap { project, cap }   -> a project's cap, in euros
//   POST   ?action=total { total }        -> the programme's budget, in euros
//   POST   ?action=service { id?, name, description, how, link, access, hidden, position }
//   POST   ?action=access { id, done, note? }  -> a service's access given or not
//   POST   ?action=test { project, side }  -> dev only: signs in on /mentee/ as that person
//   POST   ?action=orfeo-settings { prices: { v100, a100, h100 }, account, warnPct,
//                                           contactEmail, contactDiscord }
//   POST   ?action=orfeo-account { username, status: active|removed } -> confirm or remove
//   POST   ?action=orfeo-ping { project, note? }  -> pings the project's mentees
//   POST   ?action=orfeo-watch { on }         -> tell me of the ORFEO pings, or stop
//   POST   ?action=orfeo-visible { on }       -> show ORFEO on /mentee/, or hide it
//   POST   ?action=gpu { project, gpu }       -> a project's GPU budget from the GPU pool
//   POST   ?action=guide-save|new|move|delete|restore|preview -> edit the guide
//                                               (server/resources.js, guideEdit)
// Mentees and mentors use /api/app/mentee instead, with a session of their own.
const { route, sendJson, readJson, getQuery, siteUrl, HttpError } = require('../../http');
const { requireUser } = require('../../auth');
const resources = require('../../resources');
const menteeAuth = require('../../mentee-auth');

module.exports = route({
  async GET(req, res) {
    const user = await requireUser(req);
    const { view, preview, side, guide, source } = getQuery(req);
    if (guide !== undefined && source !== undefined)
      return sendJson(res, 200, await resources.guideSource(user, guide));
    if (guide !== undefined)
      return sendJson(res, 200, await resources.clusterGuideBoard(user, guide, siteUrl(req)));
    if (view === 'export') {
      const { filename, csv } = await resources.exportCsv(user);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.end(csv);
    } else if (preview !== undefined)
      sendJson(res, 200, await resources.preview(user, preview, side));
    else if (view === undefined) sendJson(res, 200, await resources.boardView(user));
    else throw new HttpError(400, 'Unknown view');
  },
  async POST(req, res) {
    const user = await requireUser(req);
    const { action } = getQuery(req);
    const body = (await readJson(req)) || {};
    if (action === 'decide') sendJson(res, 200, await resources.boardDecide(user, body.id, body));
    else if (action === 'paid') sendJson(res, 200, await resources.markPaid(user, body.id));
    else if (action === 'cap') sendJson(res, 200, await resources.setCap(user, body.project, body));
    else if (action === 'total') sendJson(res, 200, await resources.setTotal(user, body));
    else if (action === 'gpu') sendJson(res, 200, await resources.setGpu(user, body.project, body));
    else if (action === 'service') sendJson(res, 200, await resources.saveService(user, body));
    else if (action === 'access')
      sendJson(res, 200, await resources.decideAccess(user, body.id, body));
    else if (/^guide-/.test(action || ''))
      sendJson(res, 200, await resources.guideEdit(user, action, body, { origin: siteUrl(req) }));
    else if (/^orfeo-/.test(action || ''))
      sendJson(res, 200, await resources.orfeoBoard(user, action, body, { origin: siteUrl(req) }));
    else if (action === 'test') {
      const row = await resources.startTest(user, body.project, body.side);
      res.setHeader('Set-Cookie', menteeAuth.sessionCookie(row));
      sendJson(res, 200, { ok: true });
    } else throw new HttpError(400, 'Unknown action');
  },
});
