// The Compute Cluster guide, a small wiki for the mentees on /mentee/. Its
// pages start as Markdown files in data/cluster-guide/, outside src/ so the
// site never publishes them; once the direttivo edits it on /app/resources/
// (Guide), every page lives in cluster_guide_pages and the files are only
// the originals to restore. Served by /api/app/mentee?guide=…, to the
// mentees and mentors signed in there (and the direttivo's preview), only
// while the Compute Cluster is shown (server/orfeo.js, `visible`).
//
// The Markdown is ours, and small: # title (the first line), ## and ###
// headings, paragraphs, "- " and "1. " lists, ``` code blocks, "> " notes,
// **bold**, *italic*, `code` and [links](https://…, mailto:, /…, #page).
// Everything else is escaped. Lines {{prices}} and words {{contactEmail}},
// {{supportUrl}}, {{site}}, {{account}} are filled in from the settings.
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'data', 'cluster-guide');
// The pages, in their order. A new page: its file here, and in this list.
const PAGES = [
  'what-it-is',
  'account',
  'checker',
  'first-job',
  'rules',
  'gpus-and-prices',
  'budget',
  'ai-agents',
  'help',
];

const cache = new Map();

function source(slug) {
  if (!cache.has(slug)) cache.set(slug, fs.readFileSync(path.join(DIR, `${slug}.md`), 'utf8'));
  return cache.get(slug);
}

function escapeHtml(s) {
  return String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}

const SAFE_URL = /^(https:\/\/|mailto:|\/(?!\/)|#[a-z0-9-]+$)/i;

function slugOf(text) {
  return String(text)
    .toLowerCase()
    .replace(/[`*]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
}

/** Inline marks on one line: `code` first (left as it is), then links, bold, italic. */
function inline(text, vars) {
  const parts = String(text).split(/(`[^`]+`)/);
  return parts
    .map((part, k) => {
      if (k % 2) return `<code>${escapeHtml(fill(part.slice(1, -1), vars))}</code>`;
      let out = escapeHtml(fill(part, vars));
      out = out.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (all, label, url) => {
        const href = url.replace(/&amp;/g, '&');
        if (!SAFE_URL.test(href)) return label;
        const outside = /^https:/.test(href);
        // #page: another page of the guide, inside /mentee/.
        const to = href.startsWith('#') ? `#guide/${href.slice(1)}` : href;
        return `<a href="${escapeHtml(to)}"${
          outside ? ' target="_blank" rel="noopener"' : ''
        }>${label}</a>`;
      });
      out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
      out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
      return out;
    })
    .join('');
}

/** {{word}}: a setting, as text. Unknown words stay as they are. */
function fill(text, vars) {
  return String(text).replace(/\{\{(\w+)\}\}/g, (all, k) =>
    typeof vars[k] === 'string' ? vars[k] : all
  );
}

function pricesTable(vars) {
  const rows = vars.gpus
    .map((g) => {
      const c = vars.prices[g.key];
      const eur = `€${(c / 100).toFixed(2)}`;
      const hundred = c ? `${Math.round((10000 / c) * 10) / 10} h` : '—';
      return `<tr><th scope="row">${escapeHtml(g.label)}</th><td><code>-p ${escapeHtml(
        g.partition
      )}</code></td><td>${eur}</td><td>${hundred}</td></tr>`;
    })
    .join('');
  // CPU-only jobs: a price per core-hour, or not counted at all (cpuPrice 0).
  const cpu = Number.isInteger(vars.cpuPrice) && vars.cpuPrice > 0 ? vars.cpuPrice : 0;
  const cpuRow = cpu
    ? `<tr><th scope="row">CPU core</th><td>any CPU partition</td><td>€${(cpu / 100).toFixed(
        2
      )}</td><td>${Math.round((10000 / cpu) * 10) / 10} core-hours</td></tr>`
    : '';
  const cpuNote = cpu
    ? '<p>A job without GPUs costs its CPU cores × its hours, at the CPU core price.</p>'
    : '<p>CPU time (jobs without GPUs) is not counted against the budget.</p>';
  return (
    `<table class="cg-table"><thead><tr><th scope="col">${cpu ? 'Resource' : 'GPU'}</th>` +
    '<th scope="col">Partition</th>' +
    '<th scope="col">Price an hour</th><th scope="col">€100 buys</th></tr></thead>' +
    `<tbody>${rows}${cpuRow}</tbody></table>${cpuNote}`
  );
}

/** One page's Markdown → { title, html, outline: [{ id, text }] }. */
function render(md, vars) {
  const lines = String(md).replace(/\r/g, '').split('\n');
  const out = [];
  const outline = [];
  let title = '';
  let para = [];
  let list = null; // { tag, items }
  let note = null;
  const flushPara = () => {
    if (para.length) out.push(`<p>${inline(para.join(' '), vars)}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list)
      out.push(
        `<${list.tag}>${list.items.map((i) => `<li>${inline(i, vars)}</li>`).join('')}</${
          list.tag
        }>`
      );
    list = null;
  };
  const flushNote = () => {
    if (note) out.push(`<aside class="cg-note"><p>${inline(note.join(' '), vars)}</p></aside>`);
    note = null;
  };
  const flush = () => {
    flushPara();
    flushList();
    flushNote();
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line)) {
      flush();
      const code = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) code.push(lines[i]);
      out.push(
        `<pre class="cg-code"><code>${escapeHtml(fill(code.join('\n'), vars))}</code></pre>`
      );
      continue;
    }
    let m;
    if (!line.trim()) {
      flush();
    } else if (line.trim() === '{{prices}}') {
      flush();
      out.push(pricesTable(vars));
    } else if ((m = /^(#{1,3})\s+(.+)$/.exec(line))) {
      flush();
      const level = m[1].length;
      if (level === 1) {
        title = m[2].trim();
        continue;
      }
      const id = slugOf(m[2]);
      if (level === 2) outline.push({ id, text: m[2].replace(/[`*]/g, '') });
      out.push(`<h${level} id="${id}">${inline(m[2], vars)}</h${level}>`);
    } else if ((m = /^>\s?(.*)$/.exec(line))) {
      flushPara();
      flushList();
      (note = note || []).push(m[1]);
    } else if ((m = /^(-|\d+\.)\s+(.+)$/.exec(line))) {
      flushPara();
      flushNote();
      const tag = m[1] === '-' ? 'ul' : 'ol';
      if (!list || list.tag !== tag) {
        flushList();
        list = { tag, items: [] };
      }
      list.items.push(m[2]);
    } else if (list && /^\s{2,}\S/.test(line)) {
      list.items[list.items.length - 1] += ' ' + line.trim();
    } else {
      flushList();
      flushNote();
      para.push(line.trim());
    }
  }
  flush();
  return { title, html: out.join('\n'), outline };
}

/** The settings the pages are filled with. */
function varsOf(conf, site) {
  return {
    gpus: conf.gpus,
    prices: conf.prices,
    cpuPrice: conf.cpuPrice || 0,
    account: conf.account || 'the account we give you',
    contactEmail: conf.contactEmail || 'the direttivo',
    supportUrl: conf.supportUrl || '',
    site: site || 'https://www.ais4i.it',
  };
}

/** The pages as the files have them, in their order: [{ slug, body }]. */
function originals() {
  return PAGES.map((slug) => ({ slug, body: source(slug) }));
}

/** A page's original, from its file; null for a page made in the editor. */
function original(slug) {
  return PAGES.includes(slug) ? source(slug) : null;
}

/**
 * The guide: every page's title (for the sidebar) and one page whole, with
 * the previous and the next. An unknown slug is the first page. `stored`:
 * the pages as edited on /app/resources/ ([{ slug, body }], in their order),
 * or nothing for the files.
 */
function guide(slug, conf, site, stored) {
  const vars = varsOf(conf, site);
  const list = stored && stored.length ? stored : originals();
  const pages = list.map((p) => ({ slug: p.slug, title: render(p.body, vars).title || p.slug }));
  const at = Math.max(
    0,
    list.findIndex((p) => p.slug === slug)
  );
  const page = render(list[at].body, vars);
  return {
    pages,
    page: { slug: list[at].slug, ...page, title: page.title || list[at].slug },
    prev: at > 0 ? pages[at - 1] : null,
    next: at < pages.length - 1 ? pages[at + 1] : null,
  };
}

/** One page's Markdown as the guide shows it, for the editor's preview. */
function preview(md, conf, site) {
  return render(md, varsOf(conf, site));
}

module.exports = { guide, render, preview, original, originals, slugOf, PAGES };
