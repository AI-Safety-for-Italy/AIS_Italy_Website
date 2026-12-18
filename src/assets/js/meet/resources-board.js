/* /app/resources/: the mentee resources for the direttivo
 * (server/resources.js): the programme's budget, what waits for them (to
 * approve, to pay), and every project with its cap and "See as the mentee". */
(function () {
  'use strict';
  var M = window.Meet;
  var h = M.h;
  var R = M.resources;
  var API = '/api/app/resources';
  var board = document.getElementById('rsBoard');
  var csv = document.getElementById('rsCsv');
  var data = null;

  function post(action, body, done) {
    return M.api('POST', API + '?action=' + action, body).then(
      function (d) {
        data = d;
        render();
        if (done) M.toast(done);
      },
      function (err) {
        M.appError(err);
        throw err;
      }
    );
  }

  /** The programme's money in one band: a bar of where it went, then the figures. */
  function summary() {
    var b = data.budget;
    var pool = Math.max(b.gpuPool, b.gpu);
    var scale = Math.max(b.total, b.paid + b.approved + pool + b.waiting, 1);
    var parts = [
      { n: b.paid, cls: 'is-paid', label: 'paid' },
      { n: b.approved, cls: 'is-approved', label: 'approved, to pay' },
      { n: pool, cls: 'is-gpu', label: 'GPU pool for the Compute Cluster' },
      { n: b.waiting, cls: 'is-wait', label: 'waiting' },
    ];
    var figure = function (label, value, sub, cls) {
      return h(
        'div',
        { class: cls || null },
        h('dt', null, label),
        h('dd', null, value),
        sub ? h('dd', { class: 'rb-sub' }, sub) : null
      );
    };
    return h(
      'section',
      { class: 'rb-summary', 'aria-label': 'The programme’s budget' },
      h(
        'div',
        { class: 'rb-summary-head' },
        h('h2', null, 'Programme budget'),
        h('p', null, R.money(b.total) + ' in all · ', h('a', { href: '#settings' }, 'Change'))
      ),
      h(
        'div',
        {
          class: 'rs-bar rb-bar',
          role: 'img',
          'aria-label': R.money(b.total - b.left) + ' of ' + R.money(b.total) + ' given out',
        },
        parts.map(function (p) {
          return p.n
            ? h('span', {
                class: 'rs-bar-part ' + p.cls,
                style: 'width:' + Math.min(100, (p.n / scale) * 100).toFixed(1) + '%',
                title: R.money(p.n) + ' ' + p.label,
              })
            : null;
        })
      ),
      h(
        'dl',
        { class: 'rb-figures' },
        figure('Paid', R.money(b.paid), 'bought or reimbursed', 'is-paid'),
        figure('Approved, to pay', R.money(b.approved), null, 'is-approved'),
        figure(
          'GPU pool',
          R.money(b.gpuPool),
          R.money(b.gpu) +
            ' given · ' +
            (b.gpuLeft < 0
              ? R.money(-b.gpuLeft) + ' over the pool'
              : R.money(b.gpuLeft) + ' to give') +
            (b.gpuWaitingBoard ? ' · ' + R.money(b.gpuWaitingBoard) + ' asked of you' : ''),
          'is-gpu' + (b.gpuLeft < 0 ? ' is-over' : '')
        ),
        figure('Waiting', R.money(b.waiting), R.money(b.waitingBoard) + ' for you', 'is-wait'),
        figure(
          'Left',
          R.money(b.left),
          'caps given: ' + R.money(b.capsGiven),
          'is-left' + (b.left < 0 ? ' is-over' : '')
        )
      )
    );
  }

  function queueItems() {
    var items = [];
    data.projects.forEach(function (p) {
      p.requests.forEach(function (r) {
        if (r.status === 'board' || (r.status === 'approved' && r.category !== 'orfeo'))
          items.push({ p: p, r: r });
      });
    });
    return items;
  }

  /** What waits for the direttivo: approvals, then payments. */
  function queue() {
    var items = [];
    data.projects.forEach(function (p) {
      p.requests.forEach(function (r) {
        if (r.status === 'board' || (r.status === 'approved' && r.category !== 'orfeo'))
          items.push({ p: p, r: r });
      });
    });
    items.sort(function (a, b) {
      return (a.r.status === 'board' ? 0 : 1) - (b.r.status === 'board' ? 0 : 1);
    });
    if (!items.length) return null;
    var list = h('ul', { class: 'rs-requests' });
    items.forEach(function (it) {
      var r = it.r;
      var row = R.request(
        Object.assign({}, r, { canDecide: r.status === 'board' }),
        data.categories,
        {
          decide: function (id, approve, note) {
            return post(
              'decide',
              { id: id, approve: approve, note: note },
              approve ? 'Approved' : 'Declined'
            );
          },
        },
        { orfeo: data.orfeo }
      );
      var meta = row.querySelector('.mp-request-meta');
      if (meta) meta.textContent = it.p.title + ', ' + meta.textContent;
      if (r.status === 'approved') {
        var paid = h('button', { type: 'button', class: 'btn btn-primary btn-sm' }, 'Mark as paid');
        paid.addEventListener('click', function () {
          paid.disabled = true;
          post('paid', { id: r.id }, 'Marked as paid').catch(function () {
            paid.disabled = false;
          });
        });
        var cancel = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, 'Take back');
        cancel.addEventListener('click', function () {
          cancel.disabled = true;
          post('decide', { id: r.id, approve: false, note: '' }, 'Taken back').catch(function () {
            cancel.disabled = false;
          });
        });
        row
          .querySelector('.rs-request-main')
          .appendChild(h('div', { class: 'rs-actions' }, paid, cancel));
      }
      list.appendChild(row);
    });
    return h(
      'section',
      { class: 'rb-group' },
      h('h3', null, 'Requests'),
      h(
        'p',
        { class: 'rb-note' },
        'Approved by the mentor and waiting for you, then those approved and still to pay. A GPU budget is never paid: once approved, the mentees spend it.'
      ),
      list
    );
  }

  /** A project, one line; opened: who used what, its cap, its requests, "View as". */
  /** Requests a line each; an approved GPU budget can be taken back. */
  function requestLines(p, list) {
    return h(
      'ul',
      { class: 'rb-reqs' },
      list.map(function (r) {
        var back = null;
        if (r.category === 'orfeo' && r.status === 'approved') {
          back = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, 'Take back');
          back.addEventListener('click', function () {
            var used = p.orfeo ? p.orfeo.usedCents : 0;
            var after = p.orfeo ? p.orfeo.approvedCents - r.amount : 0;
            var warn =
              used > after
                ? '\n\nThe project has already used ' +
                  R.money(used) +
                  ': without this it goes over its GPU budget.'
                : '';
            var note = window.prompt(
              'Take back ' +
                R.money(r.amount) +
                ' of GPU budget from ' +
                p.title +
                '? It goes back to the GPU pool.' +
                warn +
                '\n\nA note for the mentees (optional):',
              ''
            );
            if (note === null) return;
            back.disabled = true;
            post('decide', { id: r.id, approve: false, note: note }, 'Taken back').catch(
              function () {
                back.disabled = false;
              }
            );
          });
        }
        return h(
          'li',
          null,
          h('span', { class: 'rb-req-title' }, r.title),
          h('span', { class: 'rb-req-by' }, (r.by ? r.by + ', ' : '') + R.day(r.createdAt)),
          h('span', { class: 'rb-req-amount' }, R.money(r.amount)),
          R.pill(r.status, r.category),
          back || h('span')
        );
      })
    );
  }

  function projectRow(p) {
    var t = p.totals;
    var used = t.paid + t.approved + t.waiting;
    var pct = Math.min(100, Math.round((used / Math.max(t.cap, 1)) * 100));
    var waiting = p.requests.filter(function (r) {
      return r.status === 'mentor' || r.status === 'board';
    }).length;
    var u = p.orfeo;
    var cap = h('input', {
      class: 'form-input is-compact rs-cap-input',
      inputmode: 'decimal',
      value: String(t.cap / 100),
      'aria-label': 'Cap for ' + p.title,
    });
    var save = h('button', { type: 'submit', class: 'btn btn-outline btn-sm' }, 'Save');
    var capForm = h('form', { class: 'rb-cap' }, h('label', null, 'Cap in €', cap), save);
    capForm.addEventListener('submit', function (e) {
      e.preventDefault();
      save.disabled = true;
      post('cap', { project: p.id, cap: cap.value }, 'Cap saved').catch(function () {
        save.disabled = false;
      });
    });
    var view = function (side, label) {
      return h(
        'a',
        {
          class: 'btn btn-outline btn-sm',
          href: '/mentee/?preview=' + encodeURIComponent(p.id) + '&side=' + side,
          target: '_blank',
          rel: 'noopener',
        },
        label
      );
    };
    function testAs(side, label) {
      var b = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, label);
      b.addEventListener('click', function () {
        // Opened now, while the click counts: a window opened later is blocked.
        var tab = window.open('about:blank', '_blank');
        b.disabled = true;
        M.api('POST', API + '?action=test', { project: p.id, side: side }).then(
          function () {
            b.disabled = false;
            if (tab) tab.location.href = '/mentee/';
            else location.href = '/mentee/';
          },
          function (err) {
            b.disabled = false;
            if (tab) tab.close();
            M.appError(err);
          }
        );
      });
      return b;
    }
    // One line a request: the cards with their stops are on To do and /mentee/.
    var requests = p.requests.length
      ? requestLines(p, p.requests)
      : h('p', { class: 'rb-note' }, 'No requests yet.');
    return h(
      'li',
      { class: 'rb-project' + (p.active ? '' : ' is-ended') },
      h(
        'details',
        { 'data-key': 'p-' + p.id },
        h(
          'summary',
          { class: 'rb-project-row' },
          h(
            'span',
            { class: 'rb-project-name' },
            h('strong', null, p.title),
            h(
              'span',
              null,
              p.mentees.join(', ') +
                ' · ' +
                p.mentors.join(', ') +
                (p.active ? '' : ' · pairs ended')
            )
          ),
          h(
            'span',
            { class: 'rb-project-money' },
            h(
              'span',
              {
                class: 'rs-mini-bar',
                role: 'img',
                'aria-label': R.money(used) + ' of ' + R.money(t.cap),
              },
              h('span', { class: used > t.cap ? 'is-over' : '', style: 'width:' + pct + '%' })
            ),
            h('span', null, R.money(used) + ' of ' + R.money(t.cap))
          ),
          h(
            'span',
            { class: 'rb-project-gpu' },
            u && (u.approvedCents || u.usedCents)
              ? [
                  h('span', null, R.money(u.usedCents) + ' of ' + R.money(u.approvedCents)),
                  M.orfeo.levelPill(u.level),
                ]
              : h('span', { class: 'rs-muted' }, data.orfeo.visible || u ? 'No GPU budget' : '')
          ),
          h(
            'span',
            { class: 'rb-project-wait' },
            waiting ? h('span', { class: 'mp-tab-count' }, String(waiting)) : null
          )
        ),
        h(
          'div',
          { class: 'rb-project-body' },
          R.split(p, Boolean(u)),
          h(
            'div',
            { class: 'rb-project-acts' },
            capForm,
            h(
              'span',
              { class: 'rb-view' },
              'See as',
              view('mentee', 'Mentee'),
              view('mentor', 'Mentor')
            ),
            data.testing
              ? h(
                  'span',
                  { class: 'rb-view', title: 'Dev only: sign in on /mentee/ as this person' },
                  'Test as',
                  testAs('mentee', 'Mentee'),
                  testAs('mentor', 'Mentor')
                )
              : null
          ),
          h('h4', null, 'Requests'),
          requests
        )
      )
    );
  }

  function projects() {
    var box = h(
      'section',
      { class: 'panel rb-panel' },
      h(
        'div',
        { class: 'panel-head' },
        h('h2', null, 'Projects'),
        h(
          'p',
          { class: 'panel-note' },
          'A mentor’s project on the board’s projects track, its mentees sharing one budget for everything, GPU time included; each has ' +
            R.money(data.defaultCap) +
            ' unless you set another (default in Settings). Open one for who used what, its budget and its requests.'
        )
      )
    );
    if (!data.projects.length) {
      box.appendChild(h('p', { class: 'mp-empty' }, 'No projects on the mentorship board yet.'));
      return box;
    }
    box.appendChild(
      h(
        'div',
        { class: 'rb-project-cols', 'aria-hidden': 'true' },
        h('span', null, 'Project'),
        h('span', null, 'Budget used'),
        h('span', null, 'Compute Cluster'),
        h('span', null, 'Waiting')
      )
    );
    box.appendChild(h('ul', { class: 'rb-projects' }, data.projects.map(projectRow)));
    return box;
  }

  /** Who asked for a service (Claude…): give the access, or not. */
  function accessQueue() {
    var items = data.access || [];
    if (!items.length) return null;
    var box = h('section', { class: 'rb-group' }, h('h3', null, 'Access to tools'));
    box.appendChild(
      h(
        'ul',
        { class: 'rs-requests' },
        items.map(function (a) {
          var note = h('input', {
            class: 'form-input is-compact',
            maxlength: '1000',
            placeholder: 'Note for them (optional)',
            'aria-label': 'Note for ' + a.who,
          });
          var answer = function (done, button) {
            button.disabled = true;
            post(
              'access',
              { id: a.id, done: done, note: note.value },
              done ? 'Access given' : 'Declined'
            ).catch(function () {
              button.disabled = false;
            });
          };
          var give = h(
            'button',
            { type: 'button', class: 'btn btn-primary btn-sm' },
            'Access given'
          );
          give.addEventListener('click', function () {
            answer(true, give);
          });
          var no = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, 'Decline');
          no.addEventListener('click', function () {
            answer(false, no);
          });
          return h(
            'li',
            { class: 'rs-request' },
            h(
              'div',
              { class: 'rs-request-main' },
              h('div', { class: 'rs-request-title' }, a.service + ' — ' + a.who),
              h('div', { class: 'rs-muted' }, 'Asked on ' + R.day(a.createdAt)),
              a.email
                ? h('p', { class: 'rs-reason' }, 'Account to add: ', h('strong', null, a.email))
                : null,
              a.mentor ? h('p', { class: 'rs-muted' }, 'Approved by ' + a.mentor) : null,
              a.note ? h('p', { class: 'rs-reason' }, a.note) : null,
              note,
              h('div', { class: 'rs-actions' }, give, no)
            )
          );
        })
      )
    );
    return box;
  }

  var serviceDialog = document.getElementById('rsServiceDialog');
  var serviceForm = document.getElementById('rsServiceForm');
  var editing = null;
  function editService(sv) {
    editing = sv;
    var f = serviceForm.elements;
    document.getElementById('rsServiceTitle').textContent = sv ? 'Edit ' + sv.name : 'New tool';
    f.name.value = sv ? sv.name : '';
    f.description.value = sv ? sv.description : '';
    f.how.value = sv ? sv.how : '';
    f.link.value = (sv && sv.link) || '';
    f.position.value = sv ? String(sv.position) : '';
    f.access.checked = Boolean(sv && sv.access);
    f.askEmail.checked = Boolean(sv && sv.askEmail);
    f.menteesOnly.checked = Boolean(sv && sv.menteesOnly);
    f.hidden.checked = Boolean(sv && sv.hidden);
    serviceDialog.showModal();
  }
  serviceForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var f = serviceForm.elements;
    var position = parseInt(f.position.value, 10);
    post(
      'service',
      {
        id: editing ? editing.id : undefined,
        name: f.name.value,
        description: f.description.value,
        how: f.how.value,
        link: f.link.value,
        position: isNaN(position) ? 0 : position,
        access: f.access.checked,
        askEmail: f.askEmail.checked,
        menteesOnly: f.menteesOnly.checked,
        hidden: f.hidden.checked,
      },
      'Tool saved'
    ).then(
      function () {
        serviceDialog.close();
      },
      function () {}
    );
  });
  document.getElementById('rsServiceCancel').addEventListener('click', function () {
    serviceDialog.close();
  });

  /** The tools /mentee/ shows: time polls (always there), then the services. */
  function toolsPanel() {
    var add = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, '+ New tool');
    add.addEventListener('click', function () {
      editService(null);
    });
    var row = function (name, text, state, action, off) {
      return h(
        'li',
        { class: 'rb-tool' + (off ? ' is-off' : '') },
        h('span', { class: 'rb-tool-name' }, h('strong', null, name), h('span', null, text)),
        h('span', { class: 'rb-tool-state' }, state),
        action || h('span')
      );
    };
    return h(
      'section',
      { class: 'panel rb-panel' },
      h(
        'div',
        { class: 'panel-head' },
        h('h2', null, 'Tools on /mentee/'),
        h(
          'p',
          { class: 'panel-note' },
          'What mentees and mentors find under Tools, in this order. Each opens on its own page there.'
        ),
        add
      ),
      h(
        'ul',
        { class: 'rb-tools' },
        row(
          'Time polls',
          'Meeting polls of their own, with the voting page of /app/polls/.',
          'Always shown',
          null
        ),
        (data.services || []).map(function (sv) {
          var edit = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, 'Edit');
          edit.addEventListener('click', function () {
            editService(sv);
          });
          var cluster = sv.key === 'ais4i_email';
          return row(
            sv.name,
            (sv.access ? 'Request access' : 'Instructions only') +
              (sv.menteesOnly ? ' · mentees only, their mentor first' : '') +
              (cluster ? ' · on the Compute Cluster page' : ''),
            sv.hidden
              ? 'Hidden'
              : cluster && !data.orfeo.visible
              ? 'Hidden with the cluster'
              : 'Shown · ' + (sv.position || 0),
            edit,
            sv.hidden || (cluster && !data.orfeo.visible)
          );
        })
      )
    );
  }

  /** The programme's total, then the Compute Cluster's prices and contacts. */
  function settingsPanel() {
    var b = data.budget;
    var total = h('input', {
      class: 'form-input is-compact rs-cap-input',
      inputmode: 'decimal',
      value: String(b.total / 100),
      'aria-label': 'Total budget in euros',
    });
    var gpuPool = h('input', {
      class: 'form-input is-compact rs-cap-input',
      inputmode: 'decimal',
      value: String(b.gpuPool / 100),
      'aria-label': 'GPU pool in euros',
    });
    var defaultCap = h('input', {
      class: 'form-input is-compact rs-cap-input',
      inputmode: 'decimal',
      value: String(data.defaultCap / 100),
      'aria-label': 'Default budget of a project in euros',
    });
    var save = h('button', { type: 'submit', class: 'btn btn-outline btn-sm' }, 'Save');
    var form = h(
      'form',
      { class: 'rb-cap' },
      h('label', null, 'Total in €', total),
      h('label', null, 'of which GPU pool in €', gpuPool),
      h('label', null, 'Each project’s budget in €', defaultCap),
      save
    );
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      save.disabled = true;
      post(
        'total',
        { total: total.value, gpuPool: gpuPool.value, defaultCap: defaultCap.value },
        'Budget saved'
      ).catch(function () {
        save.disabled = false;
      });
    });
    return [
      h(
        'section',
        { class: 'panel rb-panel' },
        h(
          'div',
          { class: 'panel-head' },
          h('h2', null, 'Programme budget'),
          h(
            'p',
            { class: 'panel-note' },
            'All the money of the mentorship. The GPU pool is the part of it we spend on the Compute Cluster: the GPU time projects get (asked, or given under Compute Cluster) comes out of it, the rest pays for what mentees buy. For the mentees it is one budget a project, for GPU time or anything else, always asked first. Each project’s budget is the default here unless you set another under Projects.'
          )
        ),
        form
      ),
      h(
        'section',
        { class: 'panel rb-panel' },
        h(
          'div',
          { class: 'panel-head' },
          h('h2', null, 'Compute Cluster'),
          h(
            'p',
            { class: 'panel-note' },
            'The price of an hour on each GPU, the Slurm account, when to warn, and whom mentees ask for help. ',
            h('a', { href: '#guide' }, 'Edit the guide')
          )
        ),
        orfeoSettings(data.orfeo)
      ),
    ];
  }

  function render() {
    // What was open stays open: a project, after saving its cap or taking back.
    var open = Array.prototype.map.call(
      board.querySelectorAll('details[open][data-key]'),
      function (d) {
        return d.dataset.key;
      }
    );
    M.clear(board);
    board.appendChild(summary());
    var todo = queueItems().filter(function (it) {
      return it.r.status === 'board';
    }).length;
    var o = data.orfeo;
    var alarms = data.projects.filter(function (p) {
      return p.orfeo && ['over', 'unapproved', 'risk'].indexOf(p.orfeo.level) >= 0;
    }).length;
    var groups = [queue(), accessQueue()].filter(Boolean);
    board.appendChild(
      R.tabs([
        {
          id: 'todo',
          label: 'To do',
          count: todo + (data.access || []).length || null,
          body: h(
            'section',
            { class: 'panel rb-panel' },
            h('div', { class: 'panel-head' }, h('h2', null, 'Waiting for you')),
            groups.length ? groups : h('p', { class: 'rb-done' }, 'Nothing to do.')
          ),
        },
        { id: 'projects', label: 'Projects', body: projects() },
        {
          id: 'cluster',
          label: o.visible ? 'Compute Cluster' : 'Compute Cluster (hidden)',
          count: alarms || null,
          body: orfeoPanel(o),
        },
        { id: 'tools', label: 'Tools', body: toolsPanel() },
        { id: 'guide', label: 'Guide', body: M.guideEditor.element() },
        { id: 'test', label: 'Checker test', body: sandboxPanel(o) },
        { id: 'settings', label: 'Settings', body: settingsPanel() },
      ])
    );
    open.forEach(function (k) {
      var d = board.querySelector('details[data-key="' + k + '"]');
      if (d) d.open = true;
    });
  }

  // ── ORFEO GPU hours (server/orfeo.js) ─────────────────────────────────────

  function titleOf(id) {
    var p = data.projects.filter(function (x) {
      return x.id === id;
    })[0];
    if (id === 'sandbox') return 'the test project';
    return p ? p.title : 'a project no longer on the board';
  }

  // The test project: the direttivo's own checker on the cluster, a pretend
  // budget, pings to them only (server/orfeo.js, sandbox*).
  var sandboxToken = null;

  function sandboxPanel(o) {
    var sb = o.sandbox;
    if (data.sandboxToken) sandboxToken = data.sandboxToken;
    var u = sb.usage;
    var act = function (action, body, done, button) {
      if (button) button.disabled = true;
      return post(action, body || {}, done).catch(function () {
        if (button) button.disabled = false;
      });
    };

    var getToken = h(
      'button',
      { type: 'button', class: 'btn btn-primary btn-sm' },
      sb.hasToken ? 'New install command' : 'Get the install command'
    );
    getToken.addEventListener('click', function () {
      if (sb.hasToken && !window.confirm('A new command stops the one you have. Go on?')) return;
      act('orfeo-sandbox-token', {}, 'Install command ready', getToken);
    });
    var install = h(
      'div',
      { class: 'rb-test-step' },
      h('h3', null, '1. Install the checker on the cluster'),
      h(
        'p',
        { class: 'rb-note' },
        'With your own cluster account, as a mentee does: run the command on the login node. It links your username to this project only.'
      ),
      sandboxToken
        ? [
            M.orfeo.code(M.orfeo.installCommand(sandboxToken), 'the install command'),
            h(
              'p',
              { class: 'rb-note' },
              'Shown once: copy it now. It stops working when you ask for a new one.'
            ),
          ]
        : null,
      getToken
    );

    var status = h(
      'div',
      { class: 'rb-test-step' },
      h('h3', null, '2. Is it linked?'),
      sb.account
        ? h(
            'p',
            null,
            h('span', { class: 'rs-pill is-ok' }, 'Linked'),
            ' ',
            h('code', null, sb.account.username),
            ' · installed ' +
              R.day(sb.account.installedAt) +
              (sb.account.lastSeenAt
                ? ' · checker last heard ' + new Date(sb.account.lastSeenAt).toLocaleString('en-GB')
                : '')
          )
        : h(
            'p',
            { class: 'rb-note' },
            sb.hasToken
              ? 'Not yet: after the install, the checker says hello and your username shows here. Try ais4i-orfeo hello on the cluster.'
              : 'Get the install command first.'
          )
    );

    var budget = h('input', {
      class: 'form-input is-compact rs-cap-input',
      inputmode: 'decimal',
      value: String(sb.budgetCents / 100),
      'aria-label': 'Pretend budget in euros',
    });
    var saveBudget = h('button', { type: 'submit', class: 'btn btn-outline btn-sm' }, 'Save');
    var budgetForm = h(
      'form',
      { class: 'rb-cap' },
      h('label', null, 'Pretend budget, €', budget),
      saveBudget
    );
    budgetForm.addEventListener('submit', function (e) {
      e.preventDefault();
      act('orfeo-sandbox-budget', { budget: budget.value }, 'Pretend budget saved', saveBudget);
    });
    var ping = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, 'Ping me');
    ping.addEventListener('click', function () {
      act('orfeo-sandbox-ping', {}, 'Ping sent', ping);
    });
    var reset = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, 'Start over');
    reset.addEventListener('click', function () {
      if (window.confirm('Forget the test project’s jobs and pings? Your checker stays linked.'))
        act('orfeo-sandbox-reset', {}, 'Test project cleared', reset);
    });
    var usage = h(
      'div',
      { class: 'rb-test-step' },
      h('h3', null, '3. Run jobs and watch'),
      h(
        'p',
        { class: 'rb-note' },
        'Submit a small GPU job through the checker (ais4i-orfeo sbatch job.sh), and one with plain sbatch to see the “without the checker” ping. After the monitor’s next report, the jobs and the money show here, the levels and pings as a mentee gets them: they come to you on Discord. Lower the pretend budget to see the warnings.'
      ),
      budgetForm,
      M.orfeo.usage(o, u),
      h('div', { class: 'rb-project-acts' }, ping, reset),
      sb.alerts.length
        ? h(
            'ul',
            { class: 'or-alerts' },
            sb.alerts.map(function (a) {
              return h(
                'li',
                null,
                h('span', { class: 'rs-muted' }, new Date(a.at).toLocaleString('en-GB') + ' · '),
                (ALERT[a.kind] || a.kind) + (a.sentTo ? '' : ' · nobody told')
              );
            })
          )
        : h('p', { class: 'rb-note' }, 'No pings yet.')
    );

    return h(
      'section',
      { class: 'panel rb-panel rb-test' },
      h(
        'div',
        { class: 'panel-head' },
        h('h2', null, 'Checker test'),
        h(
          'p',
          { class: 'panel-note' },
          'A project for you alone, to try the checker and the monitor on the real cluster, in production too. Its budget is pretend: it is not a project of the board and touches neither the programme’s money nor the GPU pool. Mentees never see it.'
        )
      ),
      install,
      status,
      usage
    );
  }

  function orfeoSettings(o) {
    var price = function (k) {
      return h('input', {
        class: 'form-input is-compact rs-cap-input',
        inputmode: 'decimal',
        name: k,
        value: String(o.prices[k] / 100),
        'aria-label': k.toUpperCase() + ' price in euros per GPU hour',
      });
    };
    var inputs = { v100: price('v100'), a100: price('a100'), h100: price('h100') };
    // CPU-only jobs, per core-hour: 0 = shown, not counted.
    var cpuPrice = h('input', {
      class: 'form-input is-compact rs-cap-input',
      inputmode: 'decimal',
      name: 'cpu',
      value: String((o.cpuPrice || 0) / 100),
      title: '0 = CPU time is shown but not counted against the budget',
      'aria-label': 'CPU core price in euros per core-hour, 0 for not counted',
    });
    var account = h('input', {
      class: 'form-input is-compact or-account-input',
      value: o.account,
      placeholder: 'e.g. ais4i',
      'aria-label': 'Slurm account',
    });
    var email = h('input', {
      class: 'form-input is-compact',
      type: 'email',
      value: o.contactEmail || '',
      placeholder: 'who the mentees write to',
      'aria-label': 'Contact email for the Compute Cluster',
    });
    var discord = h('input', {
      class: 'form-input is-compact or-account-input',
      value: o.contactDiscord || '',
      placeholder: 'Discord username',
      'aria-label': 'Contact on Discord for the Compute Cluster',
    });
    var support = h('input', {
      class: 'form-input is-compact',
      type: 'url',
      value: o.supportUrl || '',
      placeholder: 'https://discord.com/channels/…',
      'aria-label': 'Discord channel for Compute Cluster tickets',
    });
    var warn = h('input', {
      class: 'form-input is-compact rs-cap-input',
      inputmode: 'numeric',
      value: String(o.warnPct),
      'aria-label': 'Warn at percent',
    });
    var save = h('button', { type: 'submit', class: 'btn btn-outline btn-sm' }, 'Save');
    var form = h(
      'form',
      { class: 'or-settings' },
      h('label', { class: 'rs-inline' }, 'V100 €/h', inputs.v100),
      h('label', { class: 'rs-inline' }, 'A100 €/h', inputs.a100),
      h('label', { class: 'rs-inline' }, 'H100 €/h', inputs.h100),
      h('label', { class: 'rs-inline' }, 'CPU core €/h', cpuPrice),
      h('label', { class: 'rs-inline' }, 'Slurm account', account),
      h('label', { class: 'rs-inline' }, 'Warn at %', warn),
      h('label', { class: 'rs-inline' }, 'Contact email', email),
      h('label', { class: 'rs-inline' }, 'Discord', discord),
      h('label', { class: 'rs-inline' }, 'Ticket channel', support),
      save
    );
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      save.disabled = true;
      post(
        'orfeo-settings',
        {
          prices: { v100: inputs.v100.value, a100: inputs.a100.value, h100: inputs.h100.value },
          cpuPrice: cpuPrice.value.trim() || '0',
          account: account.value,
          warnPct: Number(warn.value),
          contactEmail: email.value,
          contactDiscord: discord.value,
          supportUrl: support.value,
        },
        'Compute Cluster settings saved'
      ).catch(function () {
        save.disabled = false;
      });
    });
    return form;
  }

  function orfeoAccounts(o) {
    if (!o.accounts.length)
      return h(
        'p',
        { class: 'mp-empty' },
        'No mentee has installed the checker yet: it tells us their cluster username when they do.'
      );
    return h(
      'ul',
      { class: 'or-accounts' },
      o.accounts.map(function (a) {
        var rm = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, 'Stop counting');
        rm.addEventListener('click', function () {
          if (!window.confirm('Stop counting the jobs of ' + a.username + '?')) return;
          rm.disabled = true;
          post('orfeo-account', { username: a.username, status: 'removed' }, 'Stopped').catch(
            function () {
              rm.disabled = false;
            }
          );
        });
        return h(
          'li',
          { class: 'or-account' },
          h('code', null, a.username),
          h('span', null, a.name),
          h('span', { class: 'rs-muted' }, titleOf(a.project)),
          h(
            'span',
            { class: 'rs-muted' },
            'installed ' +
              R.day(a.installedAt || a.createdAt) +
              (a.lastSeenAt ? ', last used ' + R.day(a.lastSeenAt) : '')
          ),
          rm
        );
      })
    );
  }

  function orfeoProjects(o) {
    var rank = ['unapproved', 'over', 'risk', 'warn', 'ok', 'idle'];
    var list = data.projects
      .filter(function (p) {
        return p.orfeo && (p.active || p.orfeo.level !== 'idle' || p.orfeo.accounts.length);
      })
      .sort(function (a, b) {
        return rank.indexOf(a.orfeo.level) - rank.indexOf(b.orfeo.level);
      });
    if (!list.length) return h('p', { class: 'mp-empty' }, 'No project on the board yet.');
    return h(
      'ul',
      { class: 'rb-projects' },
      list.map(function (p) {
        var note = h('input', {
          class: 'form-input is-compact',
          maxlength: '1000',
          placeholder: 'Note for the mentees (optional)',
          'aria-label': 'Note for ' + p.title,
        });
        var send = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, 'Ping');
        send.addEventListener('click', function () {
          send.disabled = true;
          post('orfeo-ping', { project: p.id, note: note.value }, 'Pinged').catch(function () {
            send.disabled = false;
          });
        });
        var u = p.orfeo;
        var given = h('input', {
          class: 'form-input is-compact rs-cap-input',
          inputmode: 'decimal',
          value: String((u.givenCents || 0) / 100),
          'aria-label': 'GPU budget given to ' + p.title + ' in euros',
        });
        var give = h('button', { type: 'submit', class: 'btn btn-outline btn-sm' }, 'Save');
        var giveForm = h(
          'form',
          { class: 'rb-cap' },
          h('label', null, 'GPU given without a request, €', given),
          give,
          h(
            'span',
            { class: 'rs-muted' },
            'Out of its budget (' +
              R.money(Math.max(0, p.totals.left)) +
              ' free) and the GPU pool (' +
              (data.budget.gpuLeft < 0
                ? R.money(-data.budget.gpuLeft) + ' short'
                : R.money(data.budget.gpuLeft) + ' left') +
              ')' +
              (u.approvedCents > (u.givenCents || 0)
                ? ' · ' + R.money(u.approvedCents - (u.givenCents || 0)) + ' from approved requests'
                : '')
          )
        );
        giveForm.addEventListener('submit', function (e) {
          e.preventDefault();
          give.disabled = true;
          post('gpu', { project: p.id, gpu: given.value }, 'GPU budget saved').catch(function () {
            give.disabled = false;
          });
        });
        var pct = Math.min(100, (u.usedCents / Math.max(u.approvedCents, u.usedCents, 1)) * 100);
        return h(
          'li',
          { class: 'rb-project' },
          h(
            'details',
            { 'data-key': 'c-' + p.id },
            h(
              'summary',
              { class: 'rb-cluster-row' },
              h(
                'span',
                { class: 'rb-project-name' },
                h('strong', null, p.title),
                h(
                  'span',
                  null,
                  u.accounts
                    .map(function (a) {
                      return a.username;
                    })
                    .join(', ') || 'checker not installed yet'
                )
              ),
              h(
                'span',
                { class: 'rb-project-money' },
                h(
                  'span',
                  {
                    class: 'rs-mini-bar',
                    role: 'img',
                    'aria-label': R.money(u.usedCents) + ' used',
                  },
                  h('span', {
                    class: u.usedCents > u.approvedCents ? 'is-over' : '',
                    style: 'width:' + pct.toFixed(1) + '%',
                  })
                ),
                h('span', null, R.money(u.usedCents) + ' of ' + R.money(u.approvedCents))
              ),
              M.orfeo.levelPill(u.level)
            ),
            h(
              'div',
              { class: 'rb-project-body' },
              giveForm,
              (function () {
                var gpu = p.requests.filter(function (r) {
                  return r.category === 'orfeo' && r.status === 'approved';
                });
                return gpu.length
                  ? h('div', null, h('h4', null, 'Approved GPU requests'), requestLines(p, gpu))
                  : null;
              })(),
              M.orfeo.usage(o, u),
              h('div', { class: 'or-ping' }, note, send)
            )
          )
        );
      })
    );
  }

  var ALERT = {
    warn: 'close to its budget',
    risk: 'jobs may go over',
    over: 'over its budget',
    unapproved: 'no budget approved',
    undeclared: 'job without the checker',
    manual: 'pinged by hand',
  };

  function orfeoAlerts(o) {
    if (!o.alerts.length) return h('p', { class: 'mp-empty' }, 'No pings yet.');
    return h(
      'ul',
      { class: 'or-alerts' },
      o.alerts.map(function (a) {
        return h(
          'li',
          null,
          h('span', { class: 'rs-muted' }, new Date(a.at).toLocaleString('en-GB') + ' · '),
          h('strong', null, titleOf(a.project)),
          ' — ' +
            (ALERT[a.kind] || a.kind) +
            (a.kind === 'undeclared' ? ', a job of ' + (a.detail.username || '') : '') +
            (a.by ? ', by ' + a.by : '') +
            ' · told ' +
            a.sentTo +
            (a.sentTo === 1 ? ' mentee' : ' mentees')
        );
      })
    );
  }

  function orfeoPanel(o) {
    var shown = h('input', { type: 'checkbox', checked: o.visible ? true : null });
    shown.addEventListener('change', function () {
      shown.disabled = true;
      post(
        'orfeo-visible',
        { on: shown.checked },
        shown.checked
          ? 'The Compute Cluster is on /mentee/'
          : 'The Compute Cluster is hidden from /mentee/'
      ).catch(function () {
        shown.checked = !shown.checked;
        shown.disabled = false;
      });
    });
    var visibility = h(
      'section',
      { class: 'panel or-visibility' + (o.visible ? ' is-on' : '') },
      h(
        'label',
        { class: 'check-row' },
        shown,
        h('strong', null, ' Show the Compute Cluster to mentees and mentors')
      ),
      h(
        'p',
        { class: 'panel-note' },
        o.visible
          ? 'On /mentee/: the Compute Cluster tab, the guide, GPU budget requests and the association email to ask for an account with.'
          : 'Hidden: mentees and mentors see none of it, and cannot ask for a GPU budget. Everything below still works for you, and “See as” shows the page as they see it.'
      )
    );
    var watch = h('input', { type: 'checkbox', checked: o.watching ? true : null });
    watch.addEventListener('change', function () {
      post('orfeo-watch', { on: watch.checked }, watch.checked ? 'You will be told' : 'Stopped');
    });
    var status = !o.monitorReady
      ? h(
          'p',
          { class: 'or-status is-bad' },
          'The monitor is not set up on this deployment (ORFEO_MONITOR_TOKEN): nothing is read from the cluster.'
        )
      : o.lastSync
      ? h(
          'p',
          { class: 'or-status' },
          'Read from the cluster ' +
            new Date(o.lastSync).toLocaleString('en-GB') +
            ' (' +
            o.lastSyncJobs +
            ' jobs)'
        )
      : h('p', { class: 'or-status is-bad' }, 'The monitor on the cluster has not reported yet.');
    visibility.appendChild(status);
    return [
      visibility,
      h(
        'section',
        { class: 'panel rb-panel' },
        h(
          'div',
          { class: 'panel-head' },
          h('h2', null, 'Projects on the cluster'),
          h(
            'p',
            { class: 'panel-note' },
            'Each project’s budget in euros, spent by any GPU at its price an hour; those in trouble first. Nothing here can stop a job: open one to see its jobs and ping its mentees.'
          )
        ),
        orfeoProjects(o)
      ),
      h(
        'div',
        { class: 'rb-two' },
        h(
          'section',
          { class: 'panel rb-panel' },
          h('div', { class: 'panel-head' }, h('h2', null, 'Checker installed by')),
          orfeoAccounts(o)
        ),
        h(
          'section',
          { class: 'panel rb-panel' },
          h('div', { class: 'panel-head' }, h('h2', null, 'Pings')),
          h(
            'label',
            { class: 'check-row' },
            watch,
            ' Message me about every ping, and each new checker'
          ),
          orfeoAlerts(o)
        )
      ),
    ];
  }

  board.appendChild(M.loading());
  M.api('GET', API).then(
    function (d) {
      data = d;
      csv.hidden = false;
      render();
    },
    function (err) {
      M.clear(board);
      if (err.status === 403) {
        board.appendChild(
          h('div', { class: 'empty-state' }, h('h3', null, 'No access'), h('p', null, err.message))
        );
        return;
      }
      M.appError(err);
    }
  );
})();
