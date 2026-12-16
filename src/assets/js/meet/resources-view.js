/* The mentee resources, drawn: one project with its budget, its requests and,
 * for its mentee, the form to ask for something (server/resources.js).
 * Shared by /mentee/ (resources-mentee.js) and the direttivo's "See as the
 * mentee" on /app/resources/ (resources-board.js), so both show the same.
 * Exposed as Meet.resources. Everything typed by people goes in as text. */
(function () {
  'use strict';
  var M = window.Meet;
  var h = M.h;

  var STATUS = {
    mentor: { label: 'Waiting for the mentor', cls: 'is-wait' },
    board: { label: 'Waiting for the direttivo', cls: 'is-board' },
    approved: { label: 'Approved, to pay', cls: 'is-ok' },
    paid: { label: 'Paid', cls: 'is-paid' },
    rejected: { label: 'Declined', cls: 'is-no' },
    withdrawn: { label: 'Withdrawn', cls: 'is-off' },
  };

  function money(cents) {
    var whole = cents % 100 === 0;
    return (
      (cents < 0 ? '−$' : '$') +
      (Math.abs(cents) / 100).toLocaleString('en-US', {
        minimumFractionDigits: whole ? 0 : 2,
        maximumFractionDigits: 2,
      })
    );
  }

  function day(iso) {
    return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }

  function pill(status) {
    var s = STATUS[status] || { label: status, cls: '' };
    return h('span', { class: 'rs-pill ' + s.cls }, s.label);
  }

  /** Paid, approved, waiting and left, as one bar and its legend. */
  function budget(t) {
    var used = t.paid + t.approved + t.waiting;
    var scale = Math.max(t.cap, used, 1);
    var pct = function (n) {
      return (Math.round((n / scale) * 1000) / 10).toFixed(1) + '%';
    };
    var parts = [
      { n: t.paid, cls: 'is-paid', label: 'Paid' },
      { n: t.approved, cls: 'is-ok', label: 'Approved, to pay' },
      { n: t.waiting, cls: 'is-wait', label: 'Waiting for approval' },
    ];
    return h(
      'div',
      { class: 'rs-budget' },
      h(
        'div',
        { class: 'rs-budget-head' },
        h('span', { class: 'rs-budget-title' }, 'Rapid grant budget'),
        h(
          'span',
          { class: 'rs-budget-left' + (t.left < 0 ? ' is-over' : '') },
          h('strong', null, money(t.left)),
          t.left < 0 ? ' over the cap of ' + money(t.cap) : ' left of ' + money(t.cap)
        )
      ),
      h(
        'div',
        {
          class: 'rs-bar',
          role: 'img',
          'aria-label':
            'Paid ' +
            money(t.paid) +
            ', approved ' +
            money(t.approved) +
            ', waiting ' +
            money(t.waiting) +
            ', left ' +
            money(t.left),
        },
        parts.map(function (p) {
          return p.n
            ? h('span', { class: 'rs-bar-part ' + p.cls, style: 'width:' + pct(p.n) })
            : null;
        })
      ),
      h(
        'div',
        { class: 'rs-legend' },
        parts.map(function (p) {
          return h('span', null, h('i', { class: p.cls }), p.label + ' ' + money(p.n));
        })
      )
    );
  }

  /** Who decided what, in a line. */
  function trail(r) {
    var bits = [];
    if (r.mentor) {
      bits.push(
        'Mentor ' +
          (r.status === 'rejected' && !r.board ? '✗ ' : '✓ ') +
          r.mentor.name +
          ' (' +
          day(r.mentor.at) +
          ')'
      );
    } else if (r.status === 'mentor') bits.push('Waiting for a mentor');
    if (r.board) {
      bits.push(
        'Direttivo ' +
          (r.status === 'rejected' ? '✗ ' : '✓ ') +
          r.board.name +
          ' (' +
          day(r.board.at) +
          ')'
      );
    } else if (r.status === 'board') bits.push('waiting for the direttivo');
    if (r.paid) bits.push('paid on ' + day(r.paid.at));
    return bits.join(' · ');
  }

  /** The Decline button opens a short note before it is sent. */
  function declineForm(onSend) {
    var note = h('textarea', {
      class: 'form-input is-compact rs-note-input',
      rows: '2',
      maxlength: '1000',
      'aria-label': 'Why (shown to the mentee)',
      placeholder: 'Why (shown to the mentee)',
    });
    var send = h('button', { type: 'button', class: 'btn btn-danger-outline btn-sm' }, 'Decline');
    var box = h('div', { class: 'rs-decline', hidden: true }, note, send);
    send.addEventListener('click', function () {
      send.disabled = true;
      onSend(note.value).catch(function () {
        send.disabled = false;
      });
    });
    return box;
  }

  function busy(button, run) {
    button.disabled = true;
    return run().catch(function (err) {
      button.disabled = false;
      throw err;
    });
  }

  /**
   * One request. `act`: { decide(id, approve, note), withdraw(id) }, each
   * returning a promise; without it, read-only.
   */
  function request(r, categories, act, labels) {
    var kind = (
      categories.filter(function (c) {
        return c.key === r.category;
      })[0] || { label: r.category }
    ).label;
    var actions = h('div', { class: 'rs-actions' });
    var decline = null;
    if (act && r.canDecide) {
      var ok = h(
        'button',
        { type: 'button', class: 'btn btn-primary btn-sm' },
        labels.approve || 'Approve'
      );
      ok.addEventListener('click', function () {
        busy(ok, function () {
          return act.decide(r.id, true, '');
        });
      });
      decline = declineForm(function (note) {
        return act.decide(r.id, false, note);
      });
      var no = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, 'Decline…');
      no.addEventListener('click', function () {
        decline.hidden = !decline.hidden;
        if (!decline.hidden) decline.querySelector('textarea').focus();
      });
      actions.appendChild(ok);
      actions.appendChild(no);
    }
    if (act && r.canWithdraw) {
      var back = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, 'Withdraw');
      back.addEventListener('click', function () {
        busy(back, function () {
          return act.withdraw(r.id);
        });
      });
      actions.appendChild(back);
    }
    var notes = [];
    if (r.mentor && r.mentor.note)
      notes.push(h('p', { class: 'rs-said' }, r.mentor.name + ': “' + r.mentor.note + '”'));
    if (r.board && r.board.note)
      notes.push(h('p', { class: 'rs-said' }, r.board.name + ': “' + r.board.note + '”'));
    return h(
      'li',
      { class: 'rs-request' },
      h(
        'div',
        { class: 'rs-request-main' },
        h('div', { class: 'rs-request-title' }, r.title),
        h(
          'div',
          { class: 'rs-muted' },
          (r.by ? r.by + ' · ' : '') + kind + ' · ' + day(r.createdAt),
          r.needsBoard ? ' · needs the direttivo too' : ''
        ),
        r.reason ? h('p', { class: 'rs-reason' }, r.reason) : null,
        r.link
          ? h(
              'a',
              {
                href: r.link,
                target: '_blank',
                rel: 'noopener noreferrer nofollow',
                class: 'rs-link',
              },
              'Open link'
            )
          : null,
        h('div', { class: 'rs-trail' }, trail(r)),
        notes,
        actions.childNodes.length ? actions : null,
        decline
      ),
      h('div', { class: 'rs-amount' }, money(r.amount)),
      pill(r.status)
    );
  }

  /** The mentee's form. `onSend(data)` returns a promise. */
  function requestForm(project, categories, onSend) {
    var field = function (label, input, hint) {
      return h(
        'label',
        { class: 'rs-field' },
        h('span', { class: 'form-label' }, label),
        input,
        hint || null
      );
    };
    var title = h('input', { class: 'form-input is-compact', maxlength: '200', required: true });
    var kind = h(
      'select',
      { class: 'form-input is-compact', required: true },
      h('option', { value: '' }, 'Choose…'),
      categories.map(function (c) {
        return h('option', { value: c.key }, c.label);
      })
    );
    var amount = h('input', {
      class: 'form-input is-compact',
      inputmode: 'decimal',
      placeholder: '0',
      required: true,
    });
    var reason = h('textarea', {
      class: 'form-input is-compact is-short',
      maxlength: '4000',
      required: true,
    });
    var link = h('input', {
      class: 'form-input is-compact',
      type: 'url',
      placeholder: 'https://…',
      maxlength: '500',
    });
    var note = h('p', { class: 'rs-hint', hidden: true });
    var send = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Send to my mentor');

    function hint() {
      var c = categories.filter(function (x) {
        return x.key === kind.value;
      })[0];
      var cents = Math.round(Number(String(amount.value).replace(/[$,]/g, '')) * 100) || 0;
      var lines = [];
      if (c && c.board)
        lines.push('This kind needs two approvals: your mentor, then the direttivo.');
      if (cents > project.totals.left)
        lines.push('This goes over what is left of the budget: the direttivo will look at it too.');
      note.textContent = lines.join(' ');
      note.hidden = !lines.length;
    }
    kind.addEventListener('change', hint);
    amount.addEventListener('input', hint);

    var form = h(
      'form',
      { class: 'rs-form', novalidate: true },
      h('h3', null, 'New request'),
      field('What do you need?', title),
      h('div', { class: 'rs-form-row' }, field('Kind', kind), field('Amount (USD)', amount)),
      field('Why, and what it unblocks', reason),
      field('Link (product, quote, pricing)', link),
      note,
      send
    );
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!title.value.trim() || !kind.value || !amount.value.trim() || !reason.value.trim()) {
        M.toast('Fill in what, kind, amount and why', true);
        return;
      }
      busy(send, function () {
        return onSend({
          project: project.id,
          title: title.value,
          category: kind.value,
          amount: amount.value,
          reason: reason.value,
          link: link.value,
        });
      }).catch(function () {});
    });
    return form;
  }

  /**
   * One project. opts: { categories, act ({ decide, withdraw, request }),
   * readOnly }. A mentor sees "Approve"; the mentee sees the form.
   */
  function project(p, opts) {
    var act = opts.readOnly ? null : opts.act;
    var plural = function (word, list) {
      return word + (list.length > 1 ? 's' : '') + ': ' + list.join(', ');
    };
    var who = plural('Mentee', p.mentees) + ' · ' + plural('Mentor', p.mentors);
    var list = p.requests.length
      ? h(
          'ul',
          { class: 'rs-requests' },
          p.requests.map(function (r) {
            return request(r, opts.categories, act, {});
          })
        )
      : h(
          'p',
          { class: 'rs-muted' },
          p.mentees.length > 1 ? 'Nobody has asked for anything yet.' : 'No requests yet.'
        );
    var waiting = p.requests.filter(function (r) {
      return r.canDecide;
    }).length;
    return h(
      'section',
      { class: 'panel rs-project' },
      h(
        'div',
        { class: 'rs-project-head' },
        h('span', { class: 'rs-eyebrow' }, p.role === 'mentor' ? 'You mentor' : 'Your project'),
        h('h2', null, p.title),
        h('div', { class: 'rs-muted' }, who)
      ),
      budget(p.totals),
      h(
        'div',
        { class: 'rs-columns' },
        p.canRequest && act ? requestForm(p, opts.categories, act.request) : null,
        h(
          'div',
          { class: 'rs-list' },
          h(
            'div',
            { class: 'rs-guide' },
            h('h3', null, 'How much to ask for'),
            h(
              'p',
              null,
              'We expect most grants to fall between $50 and $100 for initial experiments to develop your proof of concept, then up to $500 once you have evidence of initial traction (a strong proof of concept or promising preliminary results). We encourage you to submit a separate request for each of these stages.'
            )
          ),
          h(
            'h3',
            null,
            p.role === 'mentor'
              ? waiting
                ? 'To approve · ' + waiting
                : 'Requests'
              : p.mentees.length > 1
              ? 'The project’s requests'
              : 'Your requests'
          ),
          list
        )
      )
    );
  }

  var ACCESS = {
    mentor: 'Asked: waiting for your mentor',
    pending: 'Asked: waiting for the direttivo',
    done: 'Access given',
    declined: 'Not given',
  };

  /**
   * The services of the association (Zoom, Claude…), as cards.
   * `onAccess(serviceId)` returns a promise; without it, read-only.
   */
  function services(list, onAccess, emailHint) {
    if (!list || !list.length) return null;
    return h(
      'section',
      { class: 'panel rs-services' },
      h(
        'div',
        { class: 'panel-head' },
        h('h2', null, 'Tools you can use'),
        h(
          'p',
          { class: 'panel-note' },
          'Offered by the association, outside your project’s budget. Compute and other research costs: ask below, with your mentor.'
        )
      ),
      h(
        'div',
        { class: 'rs-service-grid' },
        list.map(function (s) {
          var foot = h('div', { class: 'rs-service-foot' });
          if (s.link) {
            foot.appendChild(
              h(
                'a',
                {
                  class: 'btn btn-outline btn-sm',
                  href: s.link,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                },
                'Open'
              )
            );
          }
          if (s.access) {
            var mine = s.mine;
            if (mine) {
              foot.appendChild(
                h(
                  'span',
                  {
                    class:
                      'rs-pill ' +
                      (mine.status === 'done'
                        ? 'is-ok'
                        : mine.status === 'declined'
                        ? 'is-no'
                        : mine.status === 'mentor'
                        ? 'is-wait'
                        : 'is-board'),
                  },
                  ACCESS[mine.status] || mine.status
                )
              );
            }
            if ((!mine || ['pending', 'mentor'].indexOf(mine.status) < 0) && onAccess) {
              var ask = h(
                'button',
                { type: 'button', class: 'btn btn-primary btn-sm' },
                mine ? 'Ask again' : 'Request access'
              );
              ask.addEventListener('click', function () {
                if (!s.askEmail) {
                  busy(ask, function () {
                    return onAccess(s.id, {});
                  }).catch(function () {});
                  return;
                }
                // The account to add: theirs to choose, the Discord one offered.
                var email = h('input', {
                  class: 'form-input is-compact',
                  type: 'email',
                  autocomplete: 'email',
                  placeholder: 'you@example.org',
                  value: emailHint || '',
                  'aria-label': 'Email for ' + s.name,
                });
                var send = h('button', { type: 'submit', class: 'btn btn-primary btn-sm' }, 'Send');
                var cancel = h(
                  'button',
                  { type: 'button', class: 'btn btn-outline btn-sm' },
                  'Cancel'
                );
                var form = h(
                  'form',
                  { class: 'rs-access-form', novalidate: true },
                  h(
                    'label',
                    { class: 'rs-muted' },
                    'The email of the ' + s.name + ' account to add',
                    email
                  ),
                  h('div', { class: 'rs-actions' }, send, cancel)
                );
                form.addEventListener('submit', function (e) {
                  e.preventDefault();
                  if (!email.value.trim()) {
                    email.focus();
                    return;
                  }
                  busy(send, function () {
                    return onAccess(s.id, { email: email.value.trim() });
                  }).catch(function () {});
                });
                cancel.addEventListener('click', function () {
                  form.replaceWith(ask);
                });
                ask.replaceWith(form);
                email.focus();
              });
              foot.appendChild(ask);
            }
          }
          return h(
            'article',
            { class: 'rs-service' },
            h('h3', null, s.name),
            s.description ? h('p', { class: 'rs-service-text' }, s.description) : null,
            s.how ? h('p', { class: 'rs-service-how' }, s.how) : null,
            s.mine && s.mine.note
              ? h('p', { class: 'rs-said' }, (s.mine.by || 'Direttivo') + ': “' + s.mine.note + '”')
              : null,
            foot.childNodes.length ? foot : null
          );
        })
      )
    );
  }

  /**
   * For a mentor: their mentees' requests for a service (Claude), to approve
   * before the direttivo. `onDecide(id, approve, note)` returns a promise.
   */
  function accessToDecide(list, onDecide) {
    if (!list || !list.length) return null;
    return h(
      'section',
      { class: 'panel rs-services' },
      h(
        'div',
        { class: 'panel-head' },
        h('h2', null, 'Tools your mentees asked for · ' + list.length),
        h(
          'p',
          { class: 'panel-note' },
          'Approved, the request goes on to the direttivo, who gives the access.'
        )
      ),
      h(
        'ul',
        { class: 'rs-requests' },
        list.map(function (a) {
          var ok = h('button', { type: 'button', class: 'btn btn-primary btn-sm' }, 'Approve');
          ok.addEventListener('click', function () {
            busy(ok, function () {
              return onDecide(a.id, true, '');
            }).catch(function () {});
          });
          var decline = declineForm(function (note) {
            return onDecide(a.id, false, note);
          });
          var no = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, 'Decline…');
          no.addEventListener('click', function () {
            decline.hidden = !decline.hidden;
            if (!decline.hidden) decline.querySelector('textarea').focus();
          });
          return h(
            'li',
            { class: 'rs-request' },
            h(
              'div',
              { class: 'rs-request-main' },
              h('div', { class: 'rs-request-title' }, a.who + ' asks for ' + a.service),
              h('div', { class: 'rs-muted' }, day(a.createdAt)),
              a.note ? h('p', { class: 'rs-reason' }, a.note) : null,
              h('div', { class: 'rs-actions' }, ok, no),
              decline
            )
          );
        })
      )
    );
  }

  M.resources = {
    STATUS: STATUS,
    money: money,
    day: day,
    pill: pill,
    budget: budget,
    trail: trail,
    request: request,
    project: project,
    services: services,
    accessToDecide: accessToDecide,
  };
})();
