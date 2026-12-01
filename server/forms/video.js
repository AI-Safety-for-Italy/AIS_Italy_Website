// PROOF OF CONCEPT: video answers.
//
// A `video` question has a public title (label) and a prompt the page does not
// get with the form: forms.startVideo() hands it out when the person begins,
// with what is needed to upload one recording. Two stores:
//
//   - Vercel Blob, when BLOB_READ_WRITE_TOKEN is set (a private store, so far
//     connected to the previews only): the browser uploads straight to it with
//     a presigned URL for that one file (a function takes 4.5 MB at most), and
//     a reader is sent on to a presigned URL valid a few minutes.
//   - Otherwise, off Vercel, .meet-dev-videos/ on this machine, IN THE CLEAR,
//     through /api/form-video with a signed ticket.
//
// Not done yet, needed before real candidates: one attempt per person
// (reloading the page lets someone read the prompt and start again),
// retention and deletion with the answer, the privacy notice.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { HttpError } = require('../http');

const MAX_BYTES = 60 * 1000 * 1000;
const TICKET_MS = 30 * 60 * 1000;
const READ_MS = 10 * 60 * 1000;
const EXTENSIONS = { 'video/webm': 'webm', 'video/mp4': 'mp4' };
const TYPES = Object.keys(EXTENSIONS);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SAFE = /^[\w-]{1,60}$/;
// The Blob API version the browser's upload speaks (@vercel/blob's own).
const BLOB_API_VERSION = '13';

function inBlob() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

function enabled() {
  return inBlob() || !process.env.VERCEL;
}

function checkIds(formId, itemId) {
  if (!SAFE.test(formId) || !SAFE.test(itemId)) throw new HttpError(404, 'No such video');
}

function root() {
  return process.env.MEET_DEV_VIDEOS || path.join(__dirname, '..', '..', '.meet-dev-videos');
}

/** Where a question's recordings go on this machine. */
function folder(formId, itemId) {
  checkIds(formId, itemId);
  return path.join(root(), formId, itemId);
}

/** A recording's name in the Blob store. */
function blobPath(formId, itemId, videoId) {
  checkIds(formId, itemId);
  return `form-videos/${formId}/${itemId}/${videoId}`;
}

/** The stored recording, { file, type } or { pathname, type }, or null. */
async function find(formId, itemId, videoId) {
  if (!UUID.test(String(videoId || ''))) return null;
  if (inBlob()) {
    const blob = require('@vercel/blob');
    try {
      const found = await blob.head(blobPath(formId, itemId, videoId));
      return { pathname: found.pathname, type: found.contentType };
    } catch (err) {
      if (err instanceof blob.BlobNotFoundError) return null;
      throw err;
    }
  }
  for (const [type, ext] of Object.entries(EXTENSIONS)) {
    const file = path.join(folder(formId, itemId), `${videoId}.${ext}`);
    if (fs.existsSync(file)) return { file, type };
  }
  return null;
}

/** A short-lived address to watch a recording kept in Blob. */
async function link(found) {
  const blob = require('@vercel/blob');
  const validUntil = Date.now() + READ_MS;
  const token = await blob.issueSignedToken({
    pathname: found.pathname,
    operations: ['get'],
    validUntil,
  });
  const { presignedUrl } = await blob.presignUrl(token, {
    operation: 'get',
    pathname: found.pathname,
    access: 'private',
    validUntil,
  });
  return presignedUrl;
}

function sign(text) {
  return crypto
    .createHmac('sha256', `video-poc:${process.env.SESSION_SECRET}`)
    .update(text)
    .digest('base64url');
}

/**
 * What the browser needs to upload one recording: in Blob, the video's id and
 * a presigned URL for that one file (it cannot be overwritten); here, a ticket
 * for /api/form-video.
 */
async function issue(formId, itemId) {
  checkIds(formId, itemId);
  const videoId = crypto.randomUUID();
  if (!inBlob()) {
    const body = `${formId}.${itemId}.${videoId}.${Date.now()}`;
    return { ticket: `${body}.${sign(body)}` };
  }
  const blob = require('@vercel/blob');
  const pathname = blobPath(formId, itemId, videoId);
  const limits = {
    validUntil: Date.now() + TICKET_MS,
    allowedContentTypes: TYPES,
    maximumSizeInBytes: MAX_BYTES,
  };
  const token = await blob.issueSignedToken({ pathname, operations: ['put'], ...limits });
  const { presignedUrl } = await blob.presignUrl(token, {
    operation: 'put',
    pathname,
    access: 'private',
    ...limits,
  });
  return {
    videoId,
    upload: {
      url: presignedUrl,
      headers: {
        'x-api-version': BLOB_API_VERSION,
        'x-vercel-blob-store-id': blob.parseStoreIdFromDelegationToken(token.delegationToken),
        'x-vercel-blob-access': 'private',
      },
    },
  };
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

/** On this machine: writes the request's body as the ticket's recording; once only. */
async function save(ticket, req) {
  if (inBlob()) throw new HttpError(404, 'Upload to the store directly');
  const { formId, itemId, videoId } = readTicket(ticket);
  const ext = EXTENSIONS[String(req.headers['content-type'] || '').split(';')[0]];
  if (!ext) throw new HttpError(415, 'Expected a webm or mp4 video');
  if (await find(formId, itemId, videoId)) throw new HttpError(409, 'Already uploaded');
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

module.exports = { enabled, find, link, issue, save };
