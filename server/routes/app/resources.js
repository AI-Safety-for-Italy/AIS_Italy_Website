// /api/app/resources: the mentee resources, for the direttivo
// (server/resources.js), who holds `resources_admin`.
//   GET                                   -> { budget, projects, categories }
//   GET    ?view=export                   -> every request as a CSV file (audited)
//   GET    ?preview=<project id>&side=mentee|mentor -> that project as /mentee/ shows it
//   POST   ?action=decide { id, approve, note? }  -> approve or decline a request
//   POST   ?action=paid { id }            -> bought or reimbursed
//   POST   ?action=cap { project, cap }   -> a project's cap, in dollars
//   POST   ?action=total { total }        -> the programme's budget, in dollars
//   POST   ?action=service { id?, name, description, how, link, access, hidden, position }
//   POST   ?action=access { id, done, note? }  -> a service's access given or not
//   POST   ?action=test { project, side }  -> dev only: signs in on /mentee/ as that person
// Mentees and mentors use /api/app/mentee instead, with a session of their own.
const { route, sendJson, readJson, getQuery, HttpError } = require('../../http');
const { requireUser } = require('../../auth');
const resources = require('../../resources');
const menteeAuth = require('../../mentee-auth');

module.exports = route({
  async GET(req, res) {
    const user = await requireUser(req);
    const { view, preview, side } = getQuery(req);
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
    else if (action === 'service') sendJson(res, 200, await resources.saveService(user, body));
    else if (action === 'access')
      sendJson(res, 200, await resources.decideAccess(user, body.id, body));
    else if (action === 'test') {
      const row = await resources.startTest(user, body.project, body.side);
      res.setHeader('Set-Cookie', menteeAuth.sessionCookie(row));
      sendJson(res, 200, { ok: true });
    } else throw new HttpError(400, 'Unknown action');
  },
});
