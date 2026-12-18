/* /mentee/: the mentees and mentors of the mentorship programme, with their
 * projects' resources (server/resources.js). Its own sign-in with Discord
 * (/api/discord?flow=mentee, server/mentee-auth.js): none of /app/'s.
 * Someone of the direttivo signed in on /app/ (`resources_admin`) and not
 * here sees the page read-only, a project at a time, through /app/'s own
 * API: no session of this page is made for them, and nothing can be sent. */
(function () {
  'use strict';
  var M = window.Meet;
  var h = M.h;
  var API = '/api/app/mentee';
  var view = document.getElementById('rsView');
  var who = document.getElementById('rsWho');
  // The project the checker counts for (the mentee's first).
  var currentProject = null;

  var ERRORS = {
    missing_role:
      'Your Discord account does not have the Mentee or Mentor role. Write to the direttivo if it should.',
    not_member: 'Your Discord account is not on the AI Safety for Italy server.',
    denied: 'Discord sign-in was cancelled.',
    expired: 'The sign-in took too long: try again.',
    unavailable: 'Discord sign-in is not set up here yet.',
    failed: 'Discord sign-in did not work: try again in a moment.',
  };

  function fail(err) {
    if (err.status === 401) return signedOut(err.code === 'roles' ? err.message : null);
    M.toast(err.message, true);
    throw err;
  }

  function call(action, body) {
    return M.api('POST', API + '?action=' + action, body).then(render, fail);
  }

  var act = {
    request: function (data) {
      return call('request', data).then(function () {
        M.toast('Sent to your mentor');
      });
    },
    withdraw: function (id) {
      return call('withdraw', { id: id });
    },
    decide: function (id, approve, note) {
      return call('decide', { id: id, approve: approve, note: note }).then(function () {
        M.toast(approve ? 'Approved' : 'Declined');
      });
    },
    orfeo: {
      token: function () {
        return call('orfeo-token', { project: currentProject });
      },
      askEmail: function (serviceId) {
        return call('access', { serviceId: serviceId }).then(function () {
          M.toast('Asked: we write to you when it is ready');
        });
      },
    },
    accessDecide: function (id, approve, note) {
      return call('access-decide', { id: id, approve: approve, note: note }).then(function () {
        M.toast(approve ? 'Approved: on to the direttivo' : 'Declined');
      });
    },
  };

  function signOut() {
    M.api('POST', API + '?action=logout', {}).then(function () {
      signedOut(null);
    }, fail);
  }

  // ── The hub: one page, its sections in the address (#overview, #resources,
  // #cluster, #guide/<page>, #polls) ─────────────────────────────────────────

  var SECTIONS = [
    { id: 'overview', label: 'Overview' },
    { id: 'resources', label: 'Resources' },
    { id: 'cluster', label: 'Compute Cluster', cluster: true },
    { id: 'guide', label: 'Guide', cluster: true },
    { id: 'tools', label: 'Tools' },
  ];
  var hub = null; // { data, opts, nav, body }

  /** The section in the address; a project tab's own (#requests…) is Resources'. */
  function where() {
    var hash = (location.hash || '').slice(1);
    if (!hash) return { id: 'overview' };
    if (hash === 'orfeo') return { id: 'cluster' };
    if (hash === 'polls') return { id: 'tools', tool: 'polls' };
    if (hash.indexOf('tools') === 0) return { id: 'tools', tool: hash.split('/')[1] || '' };
    if (hash.indexOf('guide') === 0) return { id: 'guide', page: hash.split('/')[1] || '' };
    var known = SECTIONS.filter(function (s) {
      return s.id === hash;
    })[0];
    return { id: known ? known.id : 'resources' };
  }

  function sectionsOf(data) {
    return SECTIONS.filter(function (s) {
      return !s.cluster || data.orfeo;
    });
  }

  /**
   * Draws the hub for `data` (what /api/app/mentee gives). opts: { act (null
   * read-only), guide(slug) -> promise, polls (api for M.menteePolls, or null),
   * preview (the direttivo's) }.
   */
  function drawHub(host, data, opts) {
    var nav = h('nav', { class: 'mh-nav', 'aria-label': 'Mentee area' });
    var body = h('div', { class: 'mh-body' });
    M.clear(host);
    host.appendChild(nav);
    host.appendChild(body);
    hub = { data: data, opts: opts, nav: nav, body: body, host: host };
    show();
  }

  function show() {
    if (!hub || !document.body.contains(hub.host)) return;
    var data = hub.data;
    var at = where();
    var list = sectionsOf(data);
    if (
      !list.some(function (s) {
        return s.id === at.id;
      })
    )
      at = { id: 'overview' };
    hub.shown = at.id;
    M.clear(hub.nav);
    hub.nav.appendChild(
      h(
        'ul',
        null,
        list.map(function (s) {
          var here = s.id === at.id;
          return h(
            'li',
            null,
            h(
              'a',
              {
                href: '#' + s.id,
                class: here ? 'is-here' : null,
                'aria-current': here ? 'page' : null,
              },
              s.label,
              s.id === 'resources' && waitingCount(data)
                ? h('span', { class: 'mp-tab-count' }, String(waitingCount(data)))
                : null
            )
          );
        })
      )
    );
    M.clear(hub.body);
    var drawers = {
      overview: overview,
      resources: resourcesSection,
      cluster: clusterSection,
      guide: guideSection,
      tools: toolsSection,
    };
    drawers[at.id](hub.body, data, hub.opts, at);
  }

  window.addEventListener('hashchange', function () {
    if (!hub) return;
    var at = where();
    // A project's own tab (#tools…) while on Resources: its tabs handle it.
    if (at.id === 'resources' && hub.shown === 'resources' && location.hash !== '#resources')
      return;
    show();
    window.scrollTo({
      top: Math.max(0, hub.host.getBoundingClientRect().top + window.scrollY - 16),
    });
  });

  /** What waits for this person: requests and tools to approve, as a mentor. */
  function waitingCount(data) {
    var n = (data.accessToDecide || []).length;
    (data.projects || []).forEach(function (p) {
      n += p.requests.filter(function (r) {
        return r.canDecide;
      }).length;
    });
    return n;
  }

  function emailService(data) {
    return (data.services || []).filter(function (sv) {
      return sv.key === 'ais4i_email';
    })[0];
  }

  function noProject(data) {
    return h(
      'div',
      { class: 'panel empty-state' },
      h('h3', null, data.paired ? 'No project budget' : 'We could not find your project'),
      h(
        'p',
        null,
        data.paired
          ? 'Your pair has no project budget (career orientation): the tools below are yours all the same.'
          : 'Your Discord account is not linked to a mentorship pair yet, so the budget is not shown. Write to the direttivo: they will link it.'
      )
    );
  }

  // ── Overview ──

  function overview(box, data, opts) {
    var first = (data.me.name || '').split(' ')[0];
    var waiting = waitingCount(data);
    box.appendChild(
      h(
        'div',
        { class: 'mh-hello' },
        h('h2', null, opts.preview ? 'As they see it' : 'Hello, ' + first),
        h(
          'p',
          { class: 'mh-lede' },
          waiting
            ? h(
                'a',
                { href: '#resources' },
                waiting +
                  (waiting === 1 ? ' request waits' : ' requests wait') +
                  ' for your answer.'
              )
            : 'Your project, its budget and the tools of the mentorship, in one place.'
        )
      )
    );
    if (!data.projects.length) box.appendChild(noProject(data));
    data.projects.forEach(function (p) {
      var t = p.totals;
      var left = t.cap - t.paid - t.approved - t.waiting;
      var u = p.orfeo;
      box.appendChild(
        h(
          'section',
          { class: 'mh-card' },
          h(
            'div',
            { class: 'mh-card-head' },
            h('p', { class: 'mp-role' }, p.role === 'mentee' ? 'Your project' : 'You mentor'),
            h('h3', null, p.title),
            h(
              'p',
              { class: 'mp-people' },
              [
                p.mentees.length ? 'Mentees: ' + p.mentees.join(', ') : null,
                p.mentors.length ? 'Mentors: ' + p.mentors.join(', ') : null,
              ]
                .filter(Boolean)
                .join('. ')
            )
          ),
          h(
            'dl',
            { class: 'mh-figures' },
            h(
              'div',
              null,
              h('dt', null, 'Budget left'),
              h('dd', null, M.resources.money(left)),
              h('dd', { class: 'mh-sub' }, 'of ' + M.resources.money(t.cap))
            ),
            t.waiting
              ? h(
                  'div',
                  null,
                  h('dt', null, 'Waiting for approval'),
                  h('dd', null, M.resources.money(t.waiting))
                )
              : null,
            data.orfeo && u
              ? h(
                  'div',
                  null,
                  h('dt', null, 'Compute Cluster'),
                  h('dd', null, u.approvedCents ? M.resources.money(u.freeCents) + ' free' : '—'),
                  h(
                    'dd',
                    { class: 'mh-sub' },
                    u.approvedCents
                      ? M.resources.money(u.usedCents) +
                          ' used of ' +
                          M.resources.money(u.approvedCents)
                      : 'no GPU budget yet'
                  )
                )
              : null
          ),
          h(
            'p',
            { class: 'mh-card-links' },
            h('a', { href: '#resources' }, p.canRequest ? 'Ask for something' : 'See the requests'),
            data.orfeo ? h('a', { href: '#cluster' }, 'Use the Compute Cluster') : null
          )
        )
      );
    });
  }

  // ── Resources: the projects' money, requests and tools ──

  function resourcesSection(box, data, opts) {
    var act = opts.act;
    if (!data.projects.length) {
      box.appendChild(noProject(data));
      return;
    }
    var asked = act ? M.resources.accessToDecide(data.accessToDecide, act.accessDecide) : null;
    var firstMentor = data.projects.filter(function (p) {
      return p.role !== 'mentee';
    })[0];
    data.projects.forEach(function (p, k) {
      box.appendChild(
        M.resources.project(p, {
          categories: data.categories,
          act: act,
          readOnly: !act,
          orfeo: data.orfeo,
          toolsAsked: p === firstMentor ? asked : null,
          idPrefix: k ? 'p' + (k + 1) + '-' : '',
        })
      );
    });
  }

  // ── Compute Cluster: the steps, the token, the budget ──

  function clusterSection(box, data, opts) {
    var email = emailService(data);
    var mine = data.projects.filter(function (p) {
      return p.role === 'mentee';
    });
    var shown = data.projects.length ? data.projects : [null];
    shown.forEach(function (p) {
      var mentee = p && p.role === 'mentee';
      var current = mentee && p.id === (mine[0] && mine[0].id);
      box.appendChild(
        h(
          'section',
          { class: 'mh-cluster' },
          M.orfeo.panel(data.orfeo, {
            usage: p ? p.orfeo : null,
            mine: mentee ? data.orfeo.mine : null,
            email: mentee ? email : null,
            token: current ? data.orfeoToken : null,
            act: current && opts.act ? opts.act.orfeo : null,
            project: p ? p.title : null,
          })
        )
      );
    });
  }

  // ── The guide ──

  function guideSection(box, data, opts, at) {
    M.menteeGuide.render(box, at.page || '', opts.guide).then(function (g) {
      if (!g || !at.page) return;
      var title = box.querySelector('.cg-title');
      if (title) title.focus({ preventScroll: true });
    });
  }

  // ── Tools: time polls and the association's services, each on its own page ──

  /** The tools of this page: the polls, then the services (the email is the cluster's). */
  function toolsOf(data) {
    var email = emailService(data);
    var list = [
      {
        slug: 'polls',
        name: 'Time polls',
        text: 'Find a time for a meeting: propose some times, send a link, everyone marks when they can.',
      },
    ];
    (data.services || []).forEach(function (sv) {
      if (sv === email) return;
      list.push({
        slug: sv.key || String(sv.id),
        name: sv.name,
        text: sv.description || sv.how || '',
        service: sv,
      });
    });
    return list;
  }

  function toolsSection(box, data, opts, at) {
    var list = toolsOf(data);
    var tool = list.filter(function (t) {
      return t.slug === at.tool;
    })[0];
    if (!tool) return toolsDashboard(box, list);
    box.appendChild(h('a', { class: 'rs-linklike mh-back', href: '#tools' }, '← All tools'));
    var page = h('div', { class: 'mh-tool' });
    box.appendChild(page);
    if (tool.slug === 'polls') return pollsTool(page, opts);
    page.appendChild(
      h('div', { class: 'mh-section-head' }, h('div', null, h('h2', null, tool.name)))
    );
    page.appendChild(
      M.resources.serviceCard(
        tool.service,
        opts.act
          ? function (id, extra) {
              return call('access', { serviceId: id, email: extra.email }).then(function () {
                M.toast('Asked');
              });
            }
          : null,
        data.me.email
      )
    );
  }

  function toolsDashboard(box, list) {
    box.appendChild(
      h(
        'div',
        { class: 'mh-section-head' },
        h(
          'div',
          null,
          h('h2', null, 'Tools'),
          h(
            'p',
            { class: 'mh-lede' },
            'For you and your project, outside the project’s budget. Open one to use it or to ask for access.'
          )
        )
      )
    );
    box.appendChild(
      h(
        'ul',
        { class: 'mh-tools' },
        list.map(function (t) {
          var mine = t.service && t.service.mine;
          return h(
            'li',
            null,
            h(
              'a',
              { href: '#tools/' + t.slug },
              h('strong', null, t.name),
              t.text ? h('span', null, t.text) : null,
              mine && M.resources.accessLabel
                ? h('em', { class: 'mh-tool-state' }, M.resources.accessLabel(mine.status))
                : null
            )
          );
        })
      )
    );
  }

  function pollsTool(box, opts) {
    if (!opts.polls) {
      box.appendChild(
        h(
          'div',
          { class: 'mh-empty' },
          h('h2', null, 'Time polls'),
          h(
            'p',
            null,
            'Mentees and mentors make their own polls here, with the same voting page as /app/polls/. Their polls are theirs: the preview does not show them.'
          )
        )
      );
      return;
    }
    M.menteePolls.render(box, { api: opts.polls });
  }

  function pollsApi(method, query, body) {
    if (method === 'GET') return M.api('GET', API + query);
    return M.api('POST', API + '?action=' + query, body);
  }

  function render(data) {
    M.clear(who);
    who.appendChild(
      h(
        'span',
        { class: 'rs-who' },
        (data.me.test ? 'Test session: ' : 'Signed in with Discord as ') + data.me.name + ' · ',
        h('button', { type: 'button', class: 'rs-linklike', onclick: signOut }, 'Sign out')
      )
    );
    M.clear(view);
    if (data.me.test) {
      view.appendChild(
        h(
          'div',
          { class: 'rs-preview-bar', role: 'note' },
          h(
            'p',
            null,
            'Test session of the direttivo, on dev: you act as this person, and what you do is saved in the dev database. Sign out to end it.'
          )
        )
      );
    }
    var asMentee = data.projects.filter(function (p) {
      return p.role === 'mentee';
    })[0];
    currentProject = asMentee ? asMentee.id : null;
    // Just made: the install command is on the Compute Cluster section.
    if (data.orfeoToken && where().id !== 'cluster') history.replaceState(null, '', '#cluster');
    var host = h('div', { class: 'mh' });
    view.appendChild(host);
    drawHub(host, data, {
      act: act,
      guide: function (slug) {
        return M.api('GET', API + '?guide=' + encodeURIComponent(slug));
      },
      polls: pollsApi,
    });
  }

  /** The direttivo's read-only look at the page, a project at a time. */
  function directorPreview(board) {
    M.clear(who);
    M.clear(view);
    who.appendChild(
      h(
        'span',
        { class: 'rs-who' },
        'Direttivo preview · ',
        h('a', { href: '/app/resources/' }, 'Back to the dashboard')
      )
    );
    var pick = h(
      'select',
      { class: 'form-input is-compact rs-preview-pick', 'aria-label': 'Project' },
      board.projects.map(function (p) {
        return h('option', { value: p.id }, p.title + ' — ' + p.mentees.join(', '));
      })
    );
    var side = h(
      'select',
      { class: 'form-input is-compact rs-preview-pick', 'aria-label': 'As' },
      h('option', { value: 'mentee' }, 'the mentee'),
      h('option', { value: 'mentor' }, 'the mentor')
    );
    var body = h('div', { class: 'mh' });
    view.appendChild(
      h(
        'div',
        { class: 'rs-preview-bar', role: 'note' },
        h(
          'p',
          null,
          'You are seeing this page as they would, read-only. Mentees and mentors sign in with Discord.'
        ),
        board.projects.length
          ? h(
              'div',
              { class: 'rs-acts-row' },
              h('label', { class: 'rs-inline' }, 'Project', pick),
              h('label', { class: 'rs-inline' }, 'As', side)
            )
          : null
      )
    );
    view.appendChild(body);
    var guide = function (slug) {
      return M.api('GET', '/api/app/resources?guide=' + encodeURIComponent(slug));
    };
    function showProject(id) {
      M.clear(body);
      body.appendChild(M.loading());
      M.api(
        'GET',
        '/api/app/resources?preview=' + encodeURIComponent(id) + '&side=' + side.value
      ).then(
        function (d) {
          d.me = { name: d.projects[0] ? d.projects[0].mentees[0] || '' : '' };
          drawHub(body, d, { act: null, guide: guide, polls: null, preview: true });
        },
        function (err) {
          M.clear(body);
          body.appendChild(h('p', { class: 'rs-error' }, err.message));
        }
      );
    }
    pick.addEventListener('change', function () {
      showProject(pick.value);
    });
    side.addEventListener('change', function () {
      showProject(pick.value);
    });
    // From the board's "See as": that project, from that side.
    var asked = new URLSearchParams(location.search);
    if (asked.get('side') === 'mentor') side.value = 'mentor';
    if (
      board.projects.some(function (p) {
        return p.id === asked.get('preview');
      })
    )
      pick.value = asked.get('preview');
    if (board.projects.length) showProject(pick.value);
    else
      body.appendChild(
        M.resources.services(
          board.services.filter(function (sv) {
            return !sv.hidden;
          }),
          null
        ) || h('p', { class: 'rs-muted' }, 'No projects yet.')
      );
  }

  function signedOut(message) {
    M.clear(who);
    M.clear(view);
    var error = (location.search.match(/[?&]error=([\w-]+)/) || [])[1];
    var text = message || (error && (ERRORS[error] || ERRORS.failed));
    var box = h(
      'div',
      { class: 'panel rs-signin' },
      h('h2', null, 'Sign in'),
      h(
        'p',
        null,
        'For the mentees and mentors of the AI Safety for Italy mentorship: ask for what your project needs, and approve your mentees’ requests.'
      ),
      text ? h('p', { class: 'rs-error', role: 'alert' }, text) : null,
      h(
        'a',
        { class: 'btn btn-primary', href: '/api/discord?flow=mentee' },
        'Sign in with Discord'
      ),
      h('p', { class: 'rs-muted' }, 'You need the Mentee or Mentor role on our Discord server.')
    );
    view.appendChild(box);
    // On a developer's machine, a stand-in for Discord.
    M.api('GET', '/api/auth').then(
      function (info) {
        if (info.devLogin) box.appendChild(devForm());
      },
      function () {}
    );
  }

  function devForm() {
    var name = h('input', { class: 'form-input is-compact', placeholder: 'Name' });
    var email = h('input', { class: 'form-input is-compact', placeholder: 'Email on the board' });
    var side = h(
      'select',
      { class: 'form-input is-compact' },
      h('option', { value: 'mentee' }, 'Mentee'),
      h('option', { value: 'mentor' }, 'Mentor')
    );
    var go = h('button', { type: 'submit', class: 'btn btn-outline btn-sm' }, 'Sign in (local)');
    var form = h(
      'form',
      { class: 'rs-dev' },
      h('strong', null, 'Local development'),
      name,
      email,
      side,
      go
    );
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      M.api('POST', API + '?action=dev', { name: name.value, email: email.value, side: side.value })
        .then(load)
        .catch(function (err) {
          M.toast(err.message, true);
        });
    });
    return form;
  }

  function load() {
    M.clear(view);
    view.appendChild(M.loading());
    // The board's "See as": the preview, even when also signed in here.
    if (/[?&]preview=/.test(location.search)) {
      return M.api('GET', '/api/app/resources').then(directorPreview, function () {
        history.replaceState(null, '', location.pathname + location.hash);
        return load();
      });
    }
    return M.api('GET', API).then(render, function (err) {
      if (err.status === 401) {
        var message = err.code === 'roles' ? err.message : null;
        // Not signed in here: the direttivo, signed in on /app/, gets the preview.
        M.api('GET', '/api/app/resources').then(directorPreview, function () {
          signedOut(message);
        });
      } else {
        M.clear(view);
        view.appendChild(h('p', { class: 'rs-error' }, err.message));
      }
    });
  }

  load();
})();
