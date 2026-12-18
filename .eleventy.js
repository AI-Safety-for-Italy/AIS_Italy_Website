const yaml = require("js-yaml");
const fs = require("fs");
const path = require("path");
const locales = require("./src/data/locales.js");
const contentBuild = require("./server/content-build");
const communityBuild = require('./server/community-build');
const mentorsBuild = require('./server/mentors-build');
const highlightsBuild = require('./server/highlights-build');
const localGroupsBuild = require('./server/local-groups-build');

const DEFAULT_LOCALE = locales[0];
const PREFIXED_LOCALES = locales.filter(l => l.prefix);

/**
 * Which locale an output URL belongs to, derived from the prefixes in
 * src/data/locales.js so adding a language needs no change here.
 * @param {string} url - Output URL, e.g. "/it/about/"
 * @returns {object} The matching locale, or the default locale
 */
function resolveLocale(url) {
  return PREFIXED_LOCALES.find(l => (url || "").startsWith(l.prefix + "/")) || DEFAULT_LOCALE;
}

// Matches a single opening tag, stepping over quoted attribute values so a ">"
// inside an attribute cannot end the match early.
const OPEN_TAG = /<([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;

const I18N_ATTRS = [
  "data-en",
  "data-it",
  "data-placeholder-en",
  "data-placeholder-it",
];

/**
 * Reads a double-quoted attribute out of a raw attribute string
 * @param {string} attrs - Raw attribute text from an opening tag
 * @param {string} name - Attribute name
 * @returns {string|null} The attribute value, or null when absent
 */
function getAttr(attrs, name) {
  const match = attrs.match(new RegExp('\\s' + name + '="([^"]*)"'));
  return match ? match[1] : null;
}

/**
 * Removes the given attributes from a raw attribute string
 * @param {string} attrs - Raw attribute text from an opening tag
 * @param {string[]} names - Attribute names to drop
 * @returns {string} The attribute text without those attributes
 */
function dropAttrs(attrs, names) {
  return names.reduce(
    (acc, name) => acc.replace(new RegExp('\\s' + name + '="[^"]*"', "g"), ""),
    attrs
  );
}

/**
 * Rewrites a site-relative link to its equivalent inside a locale prefix.
 * Asset paths, files with an extension, anchors, mailto: and absolute URLs are
 * left alone, as are links already inside the prefix.
 * @param {string} href - The original href
 * @param {string} prefix - Locale prefix, e.g. "/it"
 * @returns {string|null} The rewritten href, or null to leave it unchanged
 */
function prefixHref(href, prefix) {
  if (!href || !href.startsWith("/")) return null;
  if (href.startsWith(prefix + "/")) return null;
  if (href.startsWith("/assets/")) return null;
  // Pages that exist once, not per language: /it/form/ would be a 404. A form
  // is told the language instead, so it opens in the one the visitor came from.
  if (/^\/form\/\?/.test(href) && !/[?&]lang=/.test(href)) {
    return href + "&amp;lang=" + prefix.slice(1);
  }
  if (/^\/(form|join|app|api)(\/|\?|#|$)/.test(href)) return null;
  if (/\.[a-z0-9]+(\?|#|$)/i.test(href)) return null;
  return prefix + href;
}

/**
 * Resolves the inline bilingual markup into single-language HTML.
 *
 * Templates author both languages at once — `data-en` / `data-it` on text-only
 * elements, `data-placeholder-en` / `-it` on form fields — because that is how
 * contributors already write content. This turns each rendered page into one
 * language's static HTML: the active language's text replaces the element body,
 * placeholders are set, internal links are moved under the locale prefix, and
 * the now-redundant attributes are dropped so pages do not ship both languages.
 *
 * A bilingual element is a whole-content replacement, so it must contain text
 * only. One wrapping other markup is left untouched and reported rather than
 * mangled. An empty `data-it` (a translation that has not been written yet)
 * also falls back to the English body.
 *
 * @param {string} html - Rendered page HTML
 * @param {object} locale - The locale from src/data/locales.js
 * @param {string} outputPath - Output path, used only in warnings
 * @returns {string} HTML for that one language
 */
function localizeHtml(html, locale, outputPath) {
  const textAttr = "data-" + locale.code;
  const placeholderAttr = "data-placeholder-" + locale.code;

  let out = "";
  let cursor = 0;
  let match;

  OPEN_TAG.lastIndex = 0;
  while ((match = OPEN_TAG.exec(html)) !== null) {
    const [full, tag, rawAttrs, selfClose] = match;

    // A pair, not a lone attribute: a single data-en with no data-it is not
    // bilingual markup and is left alone.
    const bilingual =
      getAttr(rawAttrs, "data-en") !== null && getAttr(rawAttrs, "data-it") !== null;
    const placeholder = getAttr(rawAttrs, placeholderAttr);
    // The language switch already points at the other locale; prefixing it
    // would send it back to the page it is on.
    const isLink =
      tag.toLowerCase() === "a" && !rawAttrs.includes(" data-lang-switch");
    const newHref = locale.prefix && isLink
      ? prefixHref(getAttr(rawAttrs, "href"), locale.prefix)
      : null;

    if (!bilingual && placeholder === null && newHref === null) continue;

    let attrs = rawAttrs;
    if (placeholder !== null) {
      attrs = attrs.replace(/\splaceholder="[^"]*"/, ' placeholder="' + placeholder + '"');
    }
    if (newHref !== null) {
      attrs = attrs.replace(/\shref="[^"]*"/, ' href="' + newHref + '"');
    }
    attrs = dropAttrs(attrs, I18N_ATTRS);

    out += html.slice(cursor, match.index) + "<" + tag + attrs + selfClose + ">";
    cursor = match.index + full.length;

    if (bilingual) {
      const closeTag = "</" + tag + ">";
      const end = html.indexOf(closeTag, cursor);
      const body = end === -1 ? null : html.slice(cursor, end);

      if (body === null || body.includes("<")) {
        console.warn(
          `Warning: ${outputPath} has a <${tag}> with data-en/data-it that is ` +
          `not text-only; its content was left in English. Move the ` +
          `data-en/data-it pair onto an element that wraps text only.`
        );
      } else {
        // An attribute value and text content use the same entity escaping, so
        // the translation can be copied across verbatim.
        const translated = getAttr(rawAttrs, textAttr);
        if (translated && translated.trim()) {
          out += translated;
          cursor = end;
        }
      }
    }

    OPEN_TAG.lastIndex = cursor;
  }

  return out + html.slice(cursor);
}

/**
 * Loads a YAML file from the specified directory
 * @param {string} directory - Directory path
 * @param {string} filename - Filename to load
 * @returns {object} Parsed YAML content or empty object if file doesn't exist
 * @private
 */
function loadYamlFile(directory, filename) {
  try {
    const filePath = path.join(directory, filename);
    if (fs.existsSync(filePath)) {
      const fileContents = fs.readFileSync(filePath, 'utf8');
      return yaml.load(fileContents) || {};
    }
  } catch (error) {
    console.error(`Error loading ${filename} from ${directory}:`, error.message);
  }
  return {};
}

module.exports = function(eleventyConfig) {
  // Pass through copy
  eleventyConfig.addPassthroughCopy("src/assets/img");
  eleventyConfig.addPassthroughCopy("src/assets/js");
  // style.css and meet.css are built and minified by `npm run build:css`.
  eleventyConfig.addPassthroughCopy({ "src/assets/fonts": "assets/fonts" });
  // Copy favicons to root
  eleventyConfig.addPassthroughCopy({ "src/assets/img/favicon.svg": "favicon.svg" });
  eleventyConfig.addPassthroughCopy({ "src/assets/img/favicon.ico": "favicon.ico" });
  eleventyConfig.addPassthroughCopy({ "src/assets/img/apple-touch-icon.png": "apple-touch-icon.png" });

  eleventyConfig.addPassthroughCopy("src/llms.txt");
  // The ORFEO checker and its installer, fetched with curl on the cluster
  // (server/orfeo.js, /mentee/).
  eleventyConfig.addPassthroughCopy("src/orfeo");

  // Watch targets for live reload
  eleventyConfig.addWatchTarget("src/assets/css/");
  eleventyConfig.addWatchTarget("src/design/");
  eleventyConfig.addWatchTarget("data/");

  // Filters
  /**
   * Converts date to readable format
   */
  eleventyConfig.addFilter("readableDate", dateObj => {
    return new Date(dateObj).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  });

  /**
   * Converts date to readable Italian format
   */
  eleventyConfig.addFilter("readableDateIt", dateObj => {
    return new Date(dateObj).toLocaleDateString('it-IT', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  });

  eleventyConfig.addFilter("date", (dateObj, format) => {
    const date = new Date(dateObj);
    if (Number.isNaN(date.getTime())) return "";
    if (format === "Y-m-d") {
      return date.toISOString().slice(0, 10);
    }
    return date.toLocaleDateString('en-US');
  });

  /**
   * Splits string by delimiter
   */
  eleventyConfig.addFilter("split", (str, delimiter) => {
    if (typeof str !== 'string') return [];
    return str.split(delimiter);
  });

  /**
   * Concatenates one array-valued key across a list of objects.
   * Used to flatten faq.categories[].questions into a single list.
   */
  // Items whose `key` equals (or, with whereNot, differs from) `value`.
  // Nunjucks' selectattr only tests truthiness, so it can't pick team members
  // by tier.
  eleventyConfig.addFilter("where", (list, key, value) =>
    (list || []).filter(item => item && item[key] === value)
  );
  eleventyConfig.addFilter("whereNot", (list, key, value) =>
    (list || []).filter(item => item && item[key] !== value)
  );

  // Community members (data/members.yaml) who declared stable participation in
  // any of `keys` on the registration form, minus anyone already listed on the
  // team, so nobody appears twice under the same group.
  eleventyConfig.addFilter("participants", (list, keys, team) => {
    const onTeam = new Set((team || []).map(t => t.name.trim().toLowerCase()));
    return (list || []).filter(m =>
      Array.isArray(m.groups) &&
      m.groups.some(g => (keys || []).includes(g)) &&
      !onTeam.has(String(m.name).trim().toLowerCase())
    );
  });

  // Team members (src/data/team.js) who work in the working group `id`.
  eleventyConfig.addFilter("inGroup", (list, id) =>
    (list || []).filter(m => Array.isArray(m.groups) && m.groups.includes(id))
  );

  /**
   * Month grids for the seminar calendar: every month from the first to the
   * last entry with a `day` ('YYYY-MM-DD'), weeks starting on Monday. Each cell
   * is null (padding) or { day, iso, events }.
   * @param {object[]} list - Entries of data/events.yaml
   * @param {string} lang - Locale code, for the month names
   * @returns {object[]} [{ key: 'YYYY-MM', label, weeks: [[cell x7]] }]
   */
  eleventyConfig.addFilter("calendarMonths", (list, lang) => {
    const dated = (list || []).filter(e => e && e.day).sort((a, b) => (a.day < b.day ? -1 : 1));
    if (!dated.length) return [];
    const pad = n => String(n).padStart(2, "0");
    const [y0, m0] = dated[0].day.split("-").map(Number);
    const [y1, m1] = dated[dated.length - 1].day.split("-").map(Number);
    const months = [];
    for (let y = y0, m = m0; y < y1 || (y === y1 && m <= m1); m === 12 ? (y++, m = 1) : m++) {
      const key = y + "-" + pad(m);
      const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(lang === "it" ? "it-IT" : "en-GB", {
        month: "long", year: "numeric", timeZone: "UTC",
      });
      const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
      const length = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const cells = Array(lead).fill(null);
      for (let d = 1; d <= length; d++) {
        const iso = key + "-" + pad(d);
        cells.push({ day: d, iso, events: dated.filter(e => e.day === iso) });
      }
      while (cells.length % 7) cells.push(null);
      const weeks = [];
      for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
      months.push({ key, label: label.charAt(0).toUpperCase() + label.slice(1), weeks });
    }
    return months;
  });

  // Entries sorted by their `day` ('YYYY-MM-DD'), earliest first.
  eleventyConfig.addFilter("byDay", list =>
    (list || []).filter(e => e && e.day).sort((a, b) => (a.day < b.day ? -1 : 1))
  );

  // A mentor's project (data/mentors.yaml): their own, or else the first one
  // written by one of their `co_mentors`, so a shared project is written once.
  eleventyConfig.addFilter("projectOf", (list, mentor) => {
    if (!mentor) return undefined;
    if (mentor.project) return mentor.project;
    const co = (list || []).find(m => (mentor.co_mentors || []).includes(m.id) && m.project);
    return co ? co.project : undefined;
  });

  eleventyConfig.addFilter("pluckFlat", (list, key) => {
    return (list || []).reduce((acc, item) => acc.concat((item && item[key]) || []), []);
  });

  /**
   * Serialises a value as a JSON literal for embedding in a JSON-LD block.
   * "<" is escaped so content can never break out of the <script> element.
   */
  eleventyConfig.addFilter("jsonld", value => {
    return JSON.stringify(value === undefined ? null : value).replace(/</g, "\\u003c");
  });

  // Resolve the inline data-en/data-it markup down to one language per page.
  // Runs on every HTML output; see localizeHtml() above for the rules.
  eleventyConfig.addTransform("localize", function (content) {
    const outputPath = this.page.outputPath || "";
    if (!outputPath.endsWith(".html")) return content;
    return localizeHtml(content, resolveLocale(this.page.url), outputPath);
  });

  // Collections
  eleventyConfig.addCollection("events", function(collection) {
    return collection.getFilteredByGlob("src/content/initiatives.njk");
  });

  // Add data extensions for YAML files
  eleventyConfig.addDataExtension("yaml", contents => yaml.load(contents));
  eleventyConfig.addDataExtension("yml", contents => yaml.load(contents));

  // Setup directories for data loading
  const rootDataDir = path.join(__dirname, 'data');
  const designDir = path.join(__dirname, 'src', 'design');

  /**
   * Create global data loader for root data directory files
   */
  const dataFileNames = [
    'home.yaml',
    'mentorship.yaml',
    'mentors.yaml',
    'about.yaml',
    'events.yaml',
    'activities.yaml',
    'community.yaml',
    'faq.yaml',
    'contact.yaml',
    'global.yaml',
    'translations.yaml',
    'news.yaml',
    'members.yaml',
    'media.yaml',
    'podcast.yaml',
    'resources.yaml'
  ];

  // The mentors published from the board (server/mentors-build.js), read once
  // per build. Their photos are written before the build starts: the
  // passthrough copy runs alongside the data, so it could miss them otherwise.
  let mentorsPublished;
  // Likewise the seminars and events published from the dashboard, read once
  // per build, with their recordings' thumbnails saved up front.
  let contentPublished;
  eleventyConfig.on('eleventy.before', async () => {
    mentorsPublished = mentorsBuild.load();
    contentPublished = contentBuild.load();
    mentorsBuild.writePhotos(await mentorsPublished);
    await contentBuild.saveRecordingThumbnails(await contentPublished);
  });

  // Load and expose each data file as global data
  dataFileNames.forEach(filename => {
    const dataKey = filename.replace('.yaml', '');
    eleventyConfig.addGlobalData(dataKey, async () => {
      const data = loadYamlFile(rootDataDir, filename);
      if (Object.keys(data).length === 0) {
        console.warn(`Warning: ${filename} is empty or missing`);
      }
      // Seminars and events published from the dashboard (/app/content/)
      // join the YAML's; see server/content-build.js.
      if (filename === 'events.yaml') return contentBuild.merge(data, await (contentPublished || contentBuild.load()));
      // The recordings (a YouTube link on a seminar or event) join media.yaml's.
      if (filename === 'media.yaml') return contentBuild.media(data, await (contentPublished || contentBuild.load()));
      // The directory and the working groups, once published from the
      // dashboard (Member applications); see server/community-build.js.
      // The banners, once saved from the dashboard (Site content → Homepage);
      // see server/highlights-build.js.
      if (filename === 'global.yaml') return highlightsBuild.global(data, await highlightsBuild.load());
      if (filename === 'members.yaml') return communityBuild.members(data, await communityBuild.load());
      if (filename === 'community.yaml') {
        // Its local groups' cities from Site content → Local groups; see
        // server/local-groups-build.js.
        const withGroups = communityBuild.community(data, await communityBuild.load());
        return localGroupsBuild.community(withGroups, await localGroupsBuild.load());
      }
      if (filename === 'mentors.yaml') {
        const published = await (mentorsPublished || mentorsBuild.load());
        const merged = mentorsBuild.merge(data, published);
        return { ...merged, mentors: mentorsBuild.arrange(merged.mentors, published.order) };
      }
      return data;
    });
  });
  // The local server rewrites this on every publish, so `npm run dev:meet`
  // shows the change at once.
  eleventyConfig.addWatchTarget(contentBuild.SNAPSHOT);
  eleventyConfig.addWatchTarget(communityBuild.SNAPSHOT);
  eleventyConfig.addWatchTarget(highlightsBuild.SNAPSHOT);
  // The boxes beside the home page hero (src/content/index.njk).
  eleventyConfig.addGlobalData('highlights', async () =>
    highlightsBuild.spotlights(await highlightsBuild.load())
  );
  eleventyConfig.addWatchTarget(mentorsBuild.SNAPSHOT);
  eleventyConfig.addWatchTarget(localGroupsBuild.SNAPSHOT);

  /**
   * Load all design tokens and make them globally available
   */
  eleventyConfig.addGlobalData("design", () => {
    return {
      colors: loadYamlFile(designDir, 'colors.yaml'),
      themes: loadYamlFile(designDir, 'themes.yaml'),
      typography: loadYamlFile(designDir, 'typography.yaml'),
      spacing: loadYamlFile(designDir, 'spacing.yaml'),
      components: loadYamlFile(designDir, 'components.yaml'),
      layout: loadYamlFile(designDir, 'layout.yaml'),
      settings: loadYamlFile(designDir, 'design.yaml')
    };
  });

  // Exclude README files from processing
  eleventyConfig.ignores.add("src/README.md");
  eleventyConfig.ignores.add("src/assets/img/README.md");
  eleventyConfig.ignores.add("src/design/README.md");

  return {
    dir: {
      input: "src",
      output: "_site",
      // Page shells live in components/ alongside the partials because they are
      // pulled in with Nunjucks `{% extends %}`, not Eleventy's `layout:` front
      // matter — see the comment at the top of components/base.njk for why.
      includes: "components",
      data: "data" // Point to src/data directory to maintain compatibility with existing site data
    },
    templateFormats: ["md", "njk", "html"], // Include md for content files
    markdownTemplateEngine: "njk",
    htmlTemplateEngine: "njk",
    passthroughFileCopy: true
  };
};
