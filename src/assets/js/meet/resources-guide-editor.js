/* /app/resources/, Guide: the direttivo edits the Compute Cluster guide of
 * /mentee/ (server/resources.js, guideEdit) as Markdown, with the page as
 * mentees see it beside the text. One element, kept across the board's
 * renders so that unsaved text survives them. */
(function () {
  'use strict';
  var M = window.Meet;
  var h = M.h;
  var API = '/api/app/resources';

  var HELP = [
    ['# Title', 'the page’s title, on its first line'],
    ['## Section', ['a section, listed under “On this page”; ', '###', ' a smaller one']],
    ['- item', ['a list; ', '1. item', ' for a numbered one']],
    ['> text', 'a note in a box'],
    ['```', 'on a line of its own, before and after: a block of code to copy'],
    ['**bold** *italic* `code`', 'inside a line'],
    ['[text](https://…)', ['a link; ', '[text](#account)', ' links another page of the guide']],
    ['{{prices}}', 'on its own line: the table of the GPUs and their prices'],
    [
      '{{contactEmail}} {{supportUrl}} {{account}} {{site}}',
      'filled in from Settings: whom to write to, the ticket channel, the Slurm account, the site',
    ],
  ];

  function mount() {
    var state = { slug: null, page: null, pages: [], dirty: false, busy: false };
    var list = h('ol', { class: 'ge-pages' });
    var addPage = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, '+ New page');
    var text = h('textarea', {
      class: 'form-input ge-text',
      spellcheck: 'true',
      'aria-label': 'The page, in Markdown',
    });
    var preview = h('div', { class: 'ge-preview cg-article', 'aria-live': 'polite' });
    var status = h('p', { class: 'ge-status' });
    var save = h('button', { type: 'button', class: 'btn btn-primary btn-sm' }, 'Save');
    var restore = h(
      'button',
      { type: 'button', class: 'btn btn-outline btn-sm' },
      'Restore the original'
    );
    var remove = h(
      'button',
      { type: 'button', class: 'btn btn-outline btn-sm ge-delete' },
      'Delete page'
    );
    var view = h('a', { target: '_blank', rel: 'noopener', class: 'ge-view' }, 'Open on /mentee/');
    var root = h(
      'section',
      { class: 'panel rb-panel ge' },
      h(
        'div',
        { class: 'panel-head' },
        h('h2', null, 'Compute Cluster guide'),
        h(
          'p',
          { class: 'panel-note' },
          'The guide mentees and mentors read on /mentee/, a page at a time. Write the page in Markdown; beside it (below, on a small screen) is the page as they will see it. Saved, it is live at once.'
        )
      ),
      h(
        'div',
        { class: 'ge-layout' },
        h(
          'nav',
          { class: 'ge-nav', 'aria-label': 'Pages of the guide' },
          h('p', { class: 'cg-nav-title' }, 'Pages'),
          list,
          addPage
        ),
        h(
          'div',
          { class: 'ge-main' },
          h(
            'div',
            { class: 'ge-bar' },
            status,
            h('span', { class: 'ge-acts' }, view, restore, remove, save)
          ),
          h(
            'div',
            { class: 'ge-panes' },
            h('div', { class: 'ge-pane' }, h('p', { class: 'ge-pane-title' }, 'Markdown'), text),
            h(
              'div',
              { class: 'ge-pane' },
              h('p', { class: 'ge-pane-title' }, 'As mentees see it'),
              preview
            )
          ),
          h(
            'details',
            { class: 'ge-help' },
            h('summary', null, 'How to write a page'),
            h(
              'dl',
              null,
              HELP.map(function (x) {
                // A description is a string, or pieces where every other one is code.
                var dd = [].concat(x[1]).map(function (part, i) {
                  return i % 2 ? h('code', null, part) : part;
                });
                return h('div', null, h('dt', null, h('code', null, x[0])), h('dd', null, dd));
              })
            )
          )
        )
      )
    );

    function setStatus() {
      var p = state.page;
      M.clear(status);
      if (!p) {
        save.disabled = restore.disabled = remove.disabled = true;
        return;
      }
      restore.disabled = state.busy;
      if (state.dirty) {
        status.appendChild(h('strong', null, 'Unsaved changes'));
        status.appendChild(document.createTextNode(' · Ctrl+S saves'));
      } else if (p.updatedBy) {
        status.appendChild(
          document.createTextNode(
            'Saved by ' + p.updatedBy + ', ' + new Date(p.updatedAt).toLocaleString('en-GB')
          )
        );
      } else status.appendChild(document.createTextNode('The original page, never edited'));
      save.disabled = !state.dirty || state.busy;
      restore.hidden = !p.hasOriginal;
      remove.disabled = state.pages.length < 2 || state.busy;
    }

    function drawList() {
      M.clear(list);
      state.pages.forEach(function (p, i) {
        var go = h(
          'button',
          { type: 'button', class: 'ge-page' + (p.slug === state.slug ? ' is-here' : '') },
          p.title
        );
        go.addEventListener('click', function () {
          if (p.slug !== state.slug) open(p.slug);
        });
        var move = function (by, label, off) {
          var b = h(
            'button',
            {
              type: 'button',
              class: 'ge-move',
              'aria-label': label + ': ' + p.title,
              title: label,
            },
            by < 0 ? '↑' : '↓'
          );
          b.disabled = off;
          b.addEventListener('click', function () {
            act('guide-move', { slug: p.slug, by: by }, state.slug, null, true);
          });
          return b;
        };
        list.appendChild(
          h(
            'li',
            null,
            go,
            move(-1, 'Move up', i === 0),
            move(1, 'Move down', i === state.pages.length - 1)
          )
        );
      });
    }

    var timer = null;
    var asked = 0;
    function refreshPreview() {
      clearTimeout(timer);
      timer = setTimeout(function () {
        var n = ++asked;
        M.api('POST', API + '?action=guide-preview', { body: text.value }).then(
          function (r) {
            if (n !== asked) return;
            M.clear(preview);
            preview.appendChild(h('h2', { class: 'cg-title' }, r.title || 'Untitled'));
            preview.appendChild(h('div', { class: 'cg-body', html: r.html }));
          },
          function () {}
        );
      }, 300);
    }

    function leaveOk() {
      return !state.dirty || window.confirm('This page has unsaved changes. Leave them?');
    }

    /** The page list and one page's source, then the editor shows them. */
    function load(slug) {
      return Promise.all([
        M.api('GET', API + '?guide=' + encodeURIComponent(slug || '')),
        M.api('GET', API + '?guide=' + encodeURIComponent(slug || '') + '&source=1'),
      ]).then(function (r) {
        state.pages = r[0].pages;
        state.page = r[1];
        state.slug = r[1].slug;
        state.dirty = false;
        text.value = r[1].body;
        view.href = '/mentee/#guide/' + r[1].slug;
        drawList();
        setStatus();
        refreshPreview();
      }, M.appError);
    }

    function open(slug) {
      if (leaveOk()) load(slug);
    }

    /**
     * An edit on the server, then the guide again. `keepText`: only the order
     * changed, so what is being typed stays. A save keeps what was typed
     * while it was on its way, unsaved.
     */
    function act(action, body, then, done, keepText) {
      if (state.busy) return Promise.resolve();
      state.busy = true;
      setStatus();
      var sent = action === 'guide-save' ? body.body : null;
      return M.api('POST', API + '?action=' + action, body)
        .then(function (p) {
          if (done) M.toast(done);
          var typed = text.value;
          var keep = keepText ? state.dirty : sent !== null && typed !== sent;
          if (!keep) state.dirty = false;
          return load(then === undefined ? p.slug : then).then(function () {
            if (keep) {
              text.value = typed;
              state.dirty = true;
              refreshPreview();
            }
          });
        }, M.appError)
        .then(function () {
          state.busy = false;
          setStatus();
        });
    }

    text.addEventListener('input', function () {
      if (!state.dirty) {
        state.dirty = true;
        setStatus();
      }
      refreshPreview();
    });
    text.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        if (state.dirty) save.click();
      }
    });
    save.addEventListener('click', function () {
      act(
        'guide-save',
        { slug: state.slug, body: text.value, base: state.page.updatedAt },
        state.slug,
        'Page saved'
      );
    });
    restore.addEventListener('click', function () {
      if (window.confirm('Put this page back as it first was? Your edits to it are lost.'))
        act('guide-restore', { slug: state.slug }, state.slug, 'Page restored');
    });
    remove.addEventListener('click', function () {
      if (window.confirm('Delete “' + (state.page && titleOf(state.slug)) + '” from the guide?'))
        act('guide-delete', { slug: state.slug }, undefined, 'Page deleted');
    });
    addPage.addEventListener('click', function () {
      if (!leaveOk()) return;
      var title = window.prompt('The new page’s title');
      if (title && title.trim()) act('guide-new', { title: title.trim() }, undefined, 'Page added');
    });
    window.addEventListener('beforeunload', function (e) {
      if (state.dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    });

    function titleOf(slug) {
      var p = state.pages.filter(function (x) {
        return x.slug === slug;
      })[0];
      return p ? p.title : slug;
    }

    load('');
    return root;
  }

  var element = null;
  M.guideEditor = {
    /** The editor, made the first time and the same element after. */
    element: function () {
      if (!element) element = mount();
      return element;
    },
  };
})();
