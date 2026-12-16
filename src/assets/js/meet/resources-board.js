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
  var dialog = document.getElementById('rsPreview');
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

  function tile(label, value, sub) {
    return h(
      'div',
      { class: 'panel rs-tile' },
      h('div', { class: 'rs-muted' }, label),
      h('div', { class: 'rs-tile-value' }, value),
      sub ? h('div', { class: 'rs-muted' }, sub) : null
    );
  }

  function totals() {
    var b = data.budget;
    var total = h('input', {
      class: 'form-input is-compact rs-cap-input',
      inputmode: 'decimal',
      value: String(b.total / 100),
      'aria-label': 'Total budget in dollars',
    });
    var save = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, 'Save');
    save.addEventListener('click', function () {
      post('total', { total: total.value }, 'Budget saved').catch(function () {});
    });
    return h(
      'div',
      { class: 'rs-tiles' },
      tile('Paid', R.money(b.paid), 'bought or reimbursed'),
      tile('Approved, to pay', R.money(b.approved)),
      tile('Waiting', R.money(b.waiting), R.money(b.waitingBoard) + ' for the direttivo'),
      h(
        'div',
        { class: 'panel rs-tile' },
        h('div', { class: 'rs-muted' }, 'Left of the total'),
        h('div', { class: 'rs-tile-value' + (b.left < 0 ? ' is-over' : '') }, R.money(b.left)),
        h('div', { class: 'rs-muted' }, 'Caps given: ' + R.money(b.capsGiven)),
        h('label', { class: 'rs-inline' }, 'Total $', total, save)
      )
    );
  }

  /** What waits for the direttivo: approvals, then payments. */
  function queue() {
    var items = [];
    data.projects.forEach(function (p) {
      p.requests.forEach(function (r) {
        if (r.status === 'board' || r.status === 'approved') items.push({ p: p, r: r });
      });
    });
    items.sort(function (a, b) {
      return (a.r.status === 'board' ? 0 : 1) - (b.r.status === 'board' ? 0 : 1);
    });
    var box = h(
      'section',
      { class: 'panel' },
      h(
        'div',
        { class: 'panel-head' },
        h('h2', null, 'Waiting for the direttivo · ' + items.length)
      )
    );
    if (!items.length) {
      box.appendChild(h('p', { class: 'rs-muted' }, 'Nothing to approve or pay.'));
      return box;
    }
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
        {}
      );
      row
        .querySelector('.rs-request-title')
        .appendChild(
          h(
            'span',
            { class: 'rs-muted' },
            ' — ' + (r.by || it.p.mentees.join(', ')) + ', ' + it.p.title
          )
        );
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
    box.appendChild(list);
    return box;
  }

  function projectRow(p) {
    var t = p.totals;
    var used = t.paid + t.approved + t.waiting;
    var cap = h('input', {
      class: 'form-input is-compact rs-cap-input',
      inputmode: 'decimal',
      value: String(t.cap / 100),
      'aria-label': 'Cap for ' + p.title,
    });
    var save = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, 'Save');
    save.addEventListener('click', function () {
      save.disabled = true;
      post('cap', { project: p.id, cap: cap.value }, 'Cap saved').catch(function () {
        save.disabled = false;
      });
    });
    function seeAs(side, label) {
      var b = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, label);
      b.addEventListener('click', function () {
        preview(p.id, side);
      });
      return b;
    }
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
    var see = h(
      'div',
      { class: 'rs-project-acts' },
      h(
        'span',
        { class: 'rs-acts-row' },
        'See as',
        seeAs('mentee', 'Mentee'),
        seeAs('mentor', 'Mentor')
      ),
      data.testing
        ? h(
            'span',
            { class: 'rs-acts-row', title: 'Dev only: sign in on /mentee/ as this person' },
            'Test as',
            testAs('mentee', 'Mentee'),
            testAs('mentor', 'Mentor')
          )
        : null
    );
    var pct = Math.min(100, Math.round((used / Math.max(t.cap, 1)) * 100));
    return h(
      'li',
      { class: 'rs-project-row' + (p.active ? '' : ' is-ended') },
      h(
        'div',
        { class: 'rs-project-name' },
        h('strong', null, p.title),
        h(
          'div',
          { class: 'rs-muted' },
          p.mentees.join(', ') + ' · ' + p.mentors.join(', ') + (p.active ? '' : ' · pairs ended')
        )
      ),
      h(
        'div',
        {
          class: 'rs-mini-bar',
          role: 'img',
          'aria-label': R.money(used) + ' of ' + R.money(t.cap),
        },
        h('span', { class: used > t.cap ? 'is-over' : '', style: 'width:' + pct + '%' })
      ),
      h('div', { class: 'rs-used' }, R.money(used) + ' of ' + R.money(t.cap)),
      h('label', { class: 'rs-inline' }, 'Cap $', cap, save),
      see
    );
  }

  function projects() {
    var box = h(
      'section',
      { class: 'panel' },
      h(
        'div',
        { class: 'panel-head' },
        h('h2', null, 'Projects · ' + data.projects.length),
        h(
          'p',
          { class: 'panel-note' },
          'A project is a mentor’s project on the board’s projects track, its mentees sharing one budget. Each starts with ' +
            R.money(data.defaultCap) +
            '. Career orientation pairs have no budget.'
        )
      )
    );
    if (!data.projects.length) {
      box.appendChild(h('p', { class: 'rs-muted' }, 'No projects on the mentorship board yet.'));
      return box;
    }
    box.appendChild(h('ul', { class: 'rs-project-rows' }, data.projects.map(projectRow)));
    return box;
  }

  /** Who asked for a service (Claude…): give the access, or not. */
  function accessQueue() {
    var items = data.access || [];
    var box = h(
      'section',
      { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', null, 'Access to services · ' + items.length))
    );
    if (!items.length) {
      box.appendChild(h('p', { class: 'rs-muted' }, 'Nobody is waiting for a service.'));
      return box;
    }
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
    document.getElementById('rsServiceTitle').textContent = sv ? 'Edit ' + sv.name : 'New service';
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
      'Service saved'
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

  /** The services /mentee/ shows: Zoom, Claude… */
  function servicesPanel() {
    var add = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, '+ New service');
    add.addEventListener('click', function () {
      editService(null);
    });
    return h(
      'section',
      { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', null, 'Services on /mentee/'), add),
      h(
        'ul',
        { class: 'rs-project-rows' },
        (data.services || []).map(function (sv) {
          var edit = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, 'Edit');
          edit.addEventListener('click', function () {
            editService(sv);
          });
          return h(
            'li',
            { class: 'rs-project-row' + (sv.hidden ? ' is-ended' : '') },
            h(
              'div',
              { class: 'rs-project-name' },
              h('strong', null, sv.name),
              h(
                'div',
                { class: 'rs-muted' },
                (sv.access ? 'Request access' : 'Instructions only') +
                  (sv.menteesOnly ? ' · mentees only, their mentor first' : '') +
                  (sv.hidden ? ' · hidden' : '')
              )
            ),
            edit
          );
        })
      )
    );
  }

  function preview(id, side) {
    var body = document.getElementById('rsPreviewBody');
    M.clear(body);
    body.appendChild(M.loading());
    if (!dialog.open) dialog.showModal();
    M.api('GET', API + '?preview=' + encodeURIComponent(id) + '&side=' + (side || 'mentee')).then(
      function (d) {
        M.clear(body);
        d.projects.forEach(function (p) {
          body.appendChild(R.project(p, { categories: d.categories, readOnly: true }));
        });
      },
      function (err) {
        dialog.close();
        M.appError(err);
      }
    );
  }
  document.getElementById('rsPreviewClose').addEventListener('click', function () {
    dialog.close();
  });

  function render() {
    M.clear(board);
    board.appendChild(totals());
    board.appendChild(queue());
    board.appendChild(accessQueue());
    board.appendChild(projects());
    board.appendChild(servicesPanel());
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
