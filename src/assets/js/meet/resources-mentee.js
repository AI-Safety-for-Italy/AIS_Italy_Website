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
    var tools = M.resources.services(
      data.services,
      function (id, extra) {
        return call('access', { serviceId: id, email: extra.email }).then(function () {
          M.toast('Asked');
        });
      },
      data.me.email
    );
    var asked = M.resources.accessToDecide(data.accessToDecide, act.accessDecide);
    if (asked) view.appendChild(asked);
    if (tools) view.appendChild(tools);
    if (!data.projects.length && data.paired) return;
    if (!data.projects.length) {
      view.appendChild(
        h(
          'div',
          { class: 'panel empty-state' },
          h('h3', null, 'We could not find your project'),
          h(
            'p',
            null,
            'Your Discord account is not linked to a mentorship pair yet, so the budget is not shown. Write to the direttivo: they will link it.'
          )
        )
      );
      return;
    }
    data.projects.forEach(function (p) {
      view.appendChild(M.resources.project(p, { categories: data.categories, act: act }));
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
        h('a', { href: '/app/resources/' }, 'Back to Resources')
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
    var body = h('div', { class: 'rs-page' });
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
    function show(id) {
      M.clear(body);
      body.appendChild(M.loading());
      M.api(
        'GET',
        '/api/app/resources?preview=' + encodeURIComponent(id) + '&side=' + side.value
      ).then(
        function (d) {
          M.clear(body);
          var tools = M.resources.services(d.services, null);
          if (tools) body.appendChild(tools);
          d.projects.forEach(function (p) {
            body.appendChild(M.resources.project(p, { categories: d.categories, readOnly: true }));
          });
        },
        function (err) {
          M.clear(body);
          body.appendChild(h('p', { class: 'rs-error' }, err.message));
        }
      );
    }
    pick.addEventListener('change', function () {
      show(pick.value);
    });
    side.addEventListener('change', function () {
      show(pick.value);
    });
    if (board.projects.length) show(board.projects[0].id);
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
