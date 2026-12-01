// PROOF OF CONCEPT: video answers, on a local machine only.
//
// A `video` question has a public title (label) and a prompt the page does not
// get with the form: forms.startVideo() hands it out when the person begins,
// with a signed ticket to upload one recording. The files go to
// .meet-dev-videos/, IN THE CLEAR. It stays off on Vercel (enabled()):
// production needs a private object store the browser uploads to directly (a
// function takes 4.5 MB at most), encryption, retention and deletion with the
// answer.
//
// Not enforced here: one attempt per person. Reloading the page lets someone
// read the prompt and start again.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { HttpError } = require('../http');

const MAX_BYTES = 60 * 1000 * 1000;
const TICKET_MS = 30 * 60 * 1000;
const EXTENSIONS = { 'video/webm': 'webm', 'video/mp4': 'mp4' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SAFE = /^[\w-]{1,60}$/;

function enabled() {
  return !process.env.VERCEL;
}

function root() {
  return process.env.MEET_DEV_VIDEOS || path.join(__dirname, '..', '..', '.meet-dev-videos');
}

/** Where a question's recordings go. The ids are checked: they become folders. */
function folder(formId, itemId) {
  if (!SAFE.test(formId) || !SAFE.test(itemId)) throw new HttpError(404, 'No such video');
  return path.join(root(), formId, itemId);
}

/** The stored recording { file, type }, or null. */
function find(formId, itemId, videoId) {
  if (!UUID.test(String(videoId || ''))) return null;
  for (const [type, ext] of Object.entries(EXTENSIONS)) {
    const file = path.join(folder(formId, itemId), `${videoId}.${ext}`);
    if (fs.existsSync(file)) return { file, type };
  }
  return null;
}

function sign(text) {
  return crypto
    .createHmac('sha256', `video-poc:${process.env.SESSION_SECRET}`)
    .update(text)
    .digest('base64url');
}

function issueTicket(formId, itemId) {
  const body = `${formId}.${itemId}.${crypto.randomUUID()}.${Date.now()}`;
  return `${body}.${sign(body)}`;
}

function readTicket(ticket) {
  const parts = String(ticket || '').split('.');
  const signature = Buffer.from(parts.pop() || '');
  const expected = Buffer.from(sign(parts.join('.')));
  const [formId, itemId, videoId, at] = parts;
  if (
    signature.length !== expected.length ||
    !crypto.timingSafeEqual(signature, expected) ||
    !(Date.now() - Number(at) <= TICKET_MS)
  ) {
    throw new HttpError(400, 'This recording has expired: reload the page');
  }
  return { formId, itemId, videoId };
}

/** Writes the request's body as the ticket's recording; once only. */
async function save(ticket, req) {
  const { formId, itemId, videoId } = readTicket(ticket);
  const ext = EXTENSIONS[String(req.headers['content-type'] || '').split(';')[0]];
  if (!ext) throw new HttpError(415, 'Expected a webm or mp4 video');
  if (find(formId, itemId, videoId)) throw new HttpError(409, 'Already uploaded');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new HttpError(413, 'The video is too large');
    chunks.push(chunk);
  }
  if (!size) throw new HttpError(400, 'The video is empty');
  fs.mkdirSync(folder(formId, itemId), { recursive: true });
  fs.writeFileSync(path.join(folder(formId, itemId), `${videoId}.${ext}`), Buffer.concat(chunks), {
    flag: 'wx',
  });
  return { videoId };
}

module.exports = { enabled, find, issueTicket, save };
