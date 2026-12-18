/* The Compute Cluster guide on /mentee/ (#guide/<page>): a small wiki, its
 * pages written in Markdown on the server (data/cluster-guide/) and sent as
 * HTML made only of the few tags server/cluster-guide.js writes.
 *
 *   M.menteeGuide.render(box, slug, load)
 *     load(slug) -> promise of { pages, page: { slug, title, html, outline }, prev, next }
 */
(function () {
  'use strict';
  var M = window.Meet;
  var h = M.h;

  function href(slug) {
    return '#guide/' + slug;
  }

  function render(box, slug, load) {
    M.clear(box);
    box.appendChild(M.loading());
    return load(slug).then(
      function (g) {
        M.clear(box);
        var nav = h(
          'nav',
          { class: 'cg-nav', 'aria-label': 'Guide pages' },
          h('p', { class: 'cg-nav-title' }, 'The Compute Cluster guide'),
          h(
            'ol',
            null,
            g.pages.map(function (p) {
              var here = p.slug === g.page.slug;
              return h(
                'li',
                null,
                h(
                  'a',
                  {
                    href: href(p.slug),
                    'aria-current': here ? 'page' : null,
                    class: here ? 'is-here' : null,
                  },
                  p.title
                )
              );
            })
          )
        );
        var article = h(
          'article',
          { class: 'cg-article' },
          h('h2', { class: 'cg-title', tabindex: '-1' }, g.page.title),
          h('div', { class: 'cg-body', html: g.page.html }),
          h(
            'nav',
            { class: 'cg-pager', 'aria-label': 'Previous and next page' },
            g.prev
              ? h(
                  'a',
                  { class: 'cg-prev', href: href(g.prev.slug) },
                  h('span', null, 'Previous'),
                  g.prev.title
                )
              : h('span'),
            g.next
              ? h(
                  'a',
                  { class: 'cg-next', href: href(g.next.slug) },
                  h('span', null, 'Next'),
                  g.next.title
                )
              : h('span')
          )
        );
        var outline =
          g.page.outline.length > 1
            ? h(
                'nav',
                { class: 'cg-outline', 'aria-label': 'On this page' },
                h('p', { class: 'cg-nav-title' }, 'On this page'),
                h(
                  'ul',
                  null,
                  g.page.outline.map(function (o) {
                    return h(
                      'li',
                      null,
                      h(
                        'a',
                        {
                          href: '#guide/' + g.page.slug,
                          onclick: function (e) {
                            // The heading, without leaving the page's address.
                            e.preventDefault();
                            var to = document.getElementById(o.id);
                            if (to) to.scrollIntoView({ behavior: 'smooth', block: 'start' });
                          },
                        },
                        o.text
                      )
                    );
                  })
                )
              )
            : null;
        box.appendChild(h('div', { class: 'cg-layout' }, nav, article, outline));
        return g;
      },
      function (err) {
        M.clear(box);
        box.appendChild(h('p', { class: 'rs-error' }, err.message));
      }
    );
  }

  M.menteeGuide = { render: render };
})();
