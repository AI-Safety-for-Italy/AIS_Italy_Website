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
      (cents < 0 ? '−€' : '€') +
      (Math.abs(cents) / 100).toLocaleString('en-US', {
        minimumFractionDigits: whole ? 0 : 2,
        maximumFractionDigits: 2,
      })
    );
  }

  function day(iso) {
    return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }

  function pill(status, category) {
    // ORFEO hours are not bought: approved, they are the project's to use.
    if (category === 'orfeo' && status === 'approved')
      return h('span', { class: 'rs-pill is-ok' }, 'Approved');
    var s = STATUS[status] || { label: status, cls: '' };
    return h('span', { class: 'rs-pill ' + s.cls }, s.label);
  }

  /** The project's money: one bar, and what each colour is. */
  function budget(t, gpuCents) {
    var used = t.paid + t.approved + t.waiting;
    var scale = Math.max(t.cap, used, 1);
    var pct = function (n) {
      return (Math.round((n / scale) * 1000) / 10).toFixed(1) + '%';
    };
    var parts = [
      { n: t.paid, cls: 'is-paid', label: 'paid' },
      { n: t.approved, cls: 'is-ok', label: 'approved' },
      { n: t.waiting, cls: 'is-wait', label: 'waiting' },
    ];
    return h(
      'div',
      { class: 'mp-balance' },
      h('h3', null, 'Budget'),
      h(
        'p',
        { class: 'mp-balance-main' + (t.left < 0 ? ' is-over' : '') },
        h('strong', null, money(Math.abs(t.left))),
        t.left < 0 ? ' over the ' + money(t.cap) : ' left of ' + money(t.cap)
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
            money(t.waiting),
        },
        parts.map(function (p) {
          return p.n
            ? h('span', { class: 'rs-bar-part ' + p.cls, style: 'width:' + pct(p.n) })
            : null;
        })
      ),
      h(
        'p',
        { class: 'mp-legend' },
        parts
          .filter(function (p) {
            return p.n;
          })
          .map(function (p) {
            return h('span', null, h('i', { class: p.cls }), money(p.n) + ' ' + p.label);
          })
      ),
      gpuCents
        ? h(
            'p',
            { class: 'mp-hint' },
            'Includes ' +
              money(gpuCents) +
              ' for GPU time on the Compute Cluster, shown on the right.'
          )
        : null
    );
  }

  /** The project's ORFEO budget, beside the money: left, the bar, what it buys. */
  function gpuBalance(p, conf) {
    var u = p.orfeo;
    var box = h('div', { class: 'mp-balance is-gpu' }, h('h3', null, 'Compute Cluster'));
    if (!u || !conf || (!u.approvedCents && !u.usedCents)) {
      box.appendChild(
        h(
          'p',
          { class: 'mp-balance-empty' },
          u && u.askedCents
            ? money(u.askedCents) + ' asked, waiting for approval.'
            : 'No budget yet. Ask for one under Requests: in euros, spent on any GPU.'
        )
      );
      return box;
    }
    var scale = Math.max(u.approvedCents, u.usedCents + u.reservedCents, 1);
    var pct = function (n) {
      return Math.min(100, (n / scale) * 100).toFixed(1) + '%';
    };
    var left = u.approvedCents - u.usedCents;
    box.appendChild(
      h(
        'p',
        { class: 'mp-balance-main' + (left < 0 ? ' is-over' : '') },
        h('strong', null, money(Math.abs(left))),
        (left < 0 ? ' over the ' : ' left of ') + money(u.approvedCents)
      )
    );
    box.appendChild(
      h(
        'div',
        { class: 'rs-bar', role: 'img', 'aria-label': money(u.usedCents) + ' used' },
        u.usedCents
          ? h('span', {
              class: 'rs-bar-part ' + (left < 0 ? 'or-over' : 'is-paid'),
              style: 'width:' + pct(u.usedCents),
            })
          : null,
        u.reservedCents
          ? h('span', { class: 'rs-bar-part is-wait', style: 'width:' + pct(u.reservedCents) })
          : null
      )
    );
    box.appendChild(
      h(
        'p',
        { class: 'mp-legend' },
        u.usedCents
          ? h('span', null, h('i', { class: 'is-paid' }), money(u.usedCents) + ' used')
          : null,
        u.reservedCents
          ? h(
              'span',
              null,
              h('i', { class: 'is-wait' }),
              money(u.reservedCents) + ' booked by jobs'
            )
          : null,
        u.askedCents ? h('span', null, money(u.askedCents) + ' asked') : null
      )
    );
    if (M.orfeo && u.freeCents > 0) {
      box.appendChild(h('p', { class: 'mp-buys-label' }, 'The rest buys about'));
      box.appendChild(M.orfeo.forecast(conf, u.freeCents, { compact: true }));
    }
    return box;
  }

  /**
   * Where a request is: asked, the mentor, the direttivo (when it needs them),
   * the end. Each stop done, now, or still to come.
   */
  function track(r) {
    var stops = [{ label: 'Asked', state: 'done', when: r.createdAt }];
    var declined = r.status === 'rejected';
    var mentorNo = declined && r.mentor && !r.board;
    if (r.mentor)
      stops.push({
        label: 'Mentor',
        state: mentorNo ? 'no' : 'done',
        who: r.mentor.name,
        when: r.mentor.at,
      });
    else stops.push({ label: 'Mentor', state: r.status === 'mentor' ? 'now' : 'skip' });
    if (r.needsBoard || r.board || r.status === 'board') {
      if (r.board)
        stops.push({
          label: 'Direttivo',
          state: declined ? 'no' : 'done',
          who: r.board.name,
          when: r.board.at,
        });
      else if (!mentorNo && r.status !== 'withdrawn')
        stops.push({ label: 'Direttivo', state: r.status === 'board' ? 'now' : 'later' });
    }
    var end;
    if (r.status === 'paid') end = { label: 'Paid', state: 'done', when: r.paid && r.paid.at };
    else if (r.status === 'approved')
      end =
        r.category === 'orfeo'
          ? { label: 'Yours to use', state: 'done' }
          : { label: 'To pay', state: 'now' };
    else if (declined) end = { label: 'Declined', state: 'no' };
    else if (r.status === 'withdrawn') end = { label: 'Withdrawn', state: 'off' };
    else end = { label: r.category === 'orfeo' ? 'Approved' : 'Paid', state: 'later' };
    stops.push(end);
    return h(
      'ol',
      { class: 'mp-track', 'aria-label': 'Where this request is' },
      stops
        .filter(function (s) {
          return s.state !== 'skip';
        })
        .map(function (s) {
          return h(
            'li',
            { class: 'is-' + s.state },
            h('span', { class: 'mp-track-label' }, s.label),
            s.who || s.when
              ? h(
                  'span',
                  { class: 'mp-track-meta' },
                  [s.who, s.when ? day(s.when) : null].filter(Boolean).join(', ')
                )
              : s.state === 'now'
              ? h('span', { class: 'mp-track-meta' }, 'waiting')
              : null
          );
        })
    );
  }

  /** Who decided what, in a line (the direttivo's queue). */
  function trail(r) {
    var bits = [];
    if (r.mentor) bits.push('Mentor ' + r.mentor.name + ' (' + day(r.mentor.at) + ')');
    if (r.board) bits.push('Direttivo ' + r.board.name + ' (' + day(r.board.at) + ')');
    if (r.paid) bits.push('paid on ' + day(r.paid.at));
    return bits.join(', ');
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

  function kindOf(r, categories) {
    return (
      categories.filter(function (c) {
        return c.key === r.category;
      })[0] || { label: r.category }
    ).label;
  }

  /**
   * One request. `act`: { decide(id, approve, note), withdraw(id) }, each
   * returning a promise; without it, read-only.
   */
  function request(r, categories, act, opts) {
    var actions = h('div', { class: 'rs-actions' });
    var decline = null;
    if (act && r.canDecide) {
      var ok = h('button', { type: 'button', class: 'btn btn-primary btn-sm' }, 'Approve');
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
    var gpu = r.category === 'orfeo';
    return h(
      'li',
      { class: 'rs-request mp-request' + (gpu ? ' is-gpu' : '') },
      h(
        'div',
        { class: 'rs-request-main' },
        h(
          'div',
          { class: 'mp-request-head' },
          h('div', { class: 'rs-request-title' }, r.title),
          h('div', { class: 'mp-request-amount' }, h('strong', null, money(r.amount)))
        ),
        h(
          'p',
          { class: 'mp-request-meta' },
          [r.by, kindOf(r, categories)].filter(Boolean).join(', ')
        ),
        r.reason ? h('p', { class: 'rs-reason' }, r.reason) : null,
        gpu && M.orfeo && opts && opts.orfeo
          ? h(
              'div',
              { class: 'mp-request-buys' },
              h('span', null, 'Buys about'),
              M.orfeo.forecast(opts.orfeo, r.amount, { compact: true })
            )
          : null,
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
        track(r),
        notes,
        actions.childNodes.length ? actions : null,
        decline
      )
    );
  }

  /**
   * Asking for something: a button that opens the form, with the two kinds
   * apart (money, GPU hours). `onSend(data)` returns a promise.
   */
  function composer(project, categories, onSend, orfeo) {
    var kind = 'money';
    var field = function (label, input, hint) {
      return h(
        'label',
        { class: 'rs-field' },
        h('span', { class: 'form-label' }, label),
        input,
        hint || null
      );
    };
    var input = function (attrs) {
      return h('input', Object.assign({ class: 'form-input is-compact' }, attrs));
    };
    var title = input({ maxlength: '200', placeholder: 'e.g. Dataset licence, OpenAI credits' });
    var category = h(
      'select',
      { class: 'form-input is-compact' },
      h('option', { value: '' }, 'Choose…'),
      categories
        .filter(function (c) {
          return c.key !== 'orfeo';
        })
        .map(function (c) {
          return h('option', { value: c.key }, c.label);
        })
    );
    var amount = input({ inputmode: 'decimal', placeholder: '0' });
    var gpuAmount = input({ inputmode: 'decimal', placeholder: '0' });
    var buys = h('div', { class: 'mp-buys', 'aria-live': 'polite' });
    var reason = h('textarea', { class: 'form-input is-compact is-short', maxlength: '4000' });
    var link = input({ type: 'url', placeholder: 'https://…', maxlength: '500' });
    var note = h('p', { class: 'mp-hint', 'aria-live': 'polite' });
    var send = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Send to my mentor');
    var cancel = h('button', { type: 'button', class: 'btn btn-outline' }, 'Cancel');

    var moneyFields = h(
      'div',
      { class: 'mp-fields' },
      field('What do you need?', title),
      h('div', { class: 'rs-form-row' }, field('Kind', category), field('Amount (EUR)', amount)),
      field('Link (product, quote, pricing)', link)
    );
    var gpuFields = h(
      'div',
      { class: 'mp-fields', hidden: true },
      h(
        'p',
        { class: 'mp-fields-note' },
        'One budget for your project on the Compute Cluster, in euros: each GPU spends it at its price an hour, so you choose the GPUs as you go.'
      ),
      field('Budget (EUR)', gpuAmount),
      buys
    );

    function cents() {
      var el = kind === 'gpu' ? gpuAmount : amount;
      return Math.round(Number(String(el.value).replace(/[€$,\s]/g, '')) * 100) || 0;
    }
    function hint() {
      var lines = [];
      if (kind === 'gpu') {
        M.clear(buys);
        if (orfeo && M.orfeo && cents() > 0) {
          buys.appendChild(h('p', { class: 'mp-buys-label' }, money(cents()) + ' buys about'));
          buys.appendChild(M.orfeo.forecast(orfeo, cents()));
          buys.appendChild(
            h(
              'p',
              { class: 'mp-hint' },
              'Or any mix: 10 h of H100 and the rest on V100, for example. 2 GPUs for 10 hours are 20 GPU hours.'
            )
          );
        }
      } else {
        lines.push(
          'Most grants are €50 to €100 for first experiments, up to €500 once you have promising results: ask separately for each stage.'
        );
      }
      var c = categories.filter(function (x) {
        return x.key === (kind === 'gpu' ? 'orfeo' : category.value);
      })[0];
      if (c && c.board) lines.push('Your mentor approves it, then the direttivo.');
      if (cents() > project.totals.left)
        lines.push('This is more than your budget has left: the direttivo will look at it too.');
      note.textContent = lines.join(' ');
    }
    [category, amount, gpuAmount].forEach(function (el) {
      el.addEventListener('input', hint);
      el.addEventListener('change', hint);
    });

    var choices = h('div', {
      class: 'mp-choice',
      role: 'radiogroup',
      'aria-label': 'What you ask for',
    });
    if (!orfeo) choices.hidden = true;
    [
      { key: 'money', label: 'An expense', sub: 'buy or get reimbursed' },
      {
        key: 'gpu',
        label: 'GPU time on the Compute Cluster',
        sub: 'a budget for V100, A100, H100',
      },
    ].forEach(function (c) {
      var b = h(
        'button',
        {
          type: 'button',
          role: 'radio',
          'aria-checked': c.key === kind ? 'true' : 'false',
          class: 'mp-choice-item',
        },
        h('strong', null, c.label),
        h('span', null, c.sub)
      );
      b.addEventListener('click', function () {
        kind = c.key;
        choices.querySelectorAll('[role=radio]').forEach(function (x) {
          x.setAttribute('aria-checked', x === b ? 'true' : 'false');
        });
        moneyFields.hidden = kind !== 'money';
        gpuFields.hidden = kind !== 'gpu';
        hint();
      });
      choices.appendChild(b);
    });

    var form = h(
      'form',
      { class: 'mp-composer', novalidate: true, hidden: true },
      h('h3', null, 'New request'),
      choices,
      moneyFields,
      gpuFields,
      field('Why, and what it unblocks', reason),
      note,
      h('div', { class: 'rs-actions' }, send, cancel)
    );
    var open = h('button', { type: 'button', class: 'btn btn-primary' }, 'Ask for something');
    open.addEventListener('click', function () {
      form.hidden = false;
      open.hidden = true;
      hint();
      form.querySelector('[role=radio]').focus();
    });
    cancel.addEventListener('click', function () {
      form.hidden = true;
      open.hidden = false;
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var data = { project: project.id, reason: reason.value };
      if (kind === 'gpu') {
        if (!gpuAmount.value.trim() || !reason.value.trim())
          return M.toast('Fill in the budget and why', true);
        data.category = 'orfeo';
        data.amount = gpuAmount.value;
      } else {
        if (!title.value.trim() || !category.value || !amount.value.trim() || !reason.value.trim())
          return M.toast('Fill in what, kind, amount and why', true);
        data.category = category.value;
        data.title = title.value;
        data.amount = amount.value;
        data.link = link.value;
      }
      busy(send, function () {
        return onSend(data);
      }).catch(function () {});
    });
    return h('div', { class: 'mp-ask' }, open, form);
  }

  /** Requests in progress first, then those decided. */
  function requestLists(p, categories, act, mine, orfeo) {
    var open = ['mentor', 'board'];
    var live = p.requests.filter(function (r) {
      return open.indexOf(r.status) >= 0 || (r.status === 'approved' && r.category !== 'orfeo');
    });
    var done = p.requests.filter(function (r) {
      return live.indexOf(r) < 0;
    });
    var list = function (items) {
      return h(
        'ul',
        { class: 'rs-requests mp-requests' },
        items.map(function (r) {
          return request(r, categories, act, { orfeo: orfeo });
        })
      );
    };
    var out = [];
    var toDecide = live.filter(function (r) {
      return r.canDecide;
    });
    if (toDecide.length) {
      out.push(h('h3', { class: 'mp-list-head' }, 'For you to approve'));
      out.push(list(toDecide));
    }
    var rest = live.filter(function (r) {
      return !r.canDecide;
    });
    if (rest.length) {
      out.push(h('h3', { class: 'mp-list-head' }, 'In progress'));
      out.push(list(rest));
    }
    if (done.length) {
      out.push(h('h3', { class: 'mp-list-head' }, 'Decided'));
      out.push(list(done));
    }
    if (!p.requests.length) {
      out.push(
        h(
          'p',
          { class: 'mp-empty' },
          mine
            ? 'Nothing asked yet. Ask for what your next experiments need: an expense or GPU hours.'
            : 'Nothing asked yet.'
        )
      );
    }
    return out;
  }

  /** Tabs: [{ id, label, count, body }], the open one in the address (#id). */
  function tabs(items, prefix) {
    prefix = prefix || '';
    var current = (location.hash || '').slice(1).replace(prefix, '');
    if (
      !items.some(function (t) {
        return t.id === current;
      })
    )
      current = items[0].id;
    var bar = h('div', { class: 'mp-tabs', role: 'tablist' });
    var panels = h('div', { class: 'mp-tab-panels' });
    var buttons = [];
    function show(id, focus) {
      buttons.forEach(function (b) {
        var on = b.dataset.tab === id;
        b.setAttribute('aria-selected', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
        if (on && focus) b.focus();
      });
      Array.prototype.forEach.call(panels.children, function (pnl) {
        pnl.hidden = pnl.dataset.tab !== id;
      });
    }
    items.forEach(function (t) {
      var b = h(
        'button',
        {
          type: 'button',
          role: 'tab',
          class: 'mp-tab',
          id: 'tab-' + t.id,
          'aria-controls': 'panel-' + t.id,
        },
        t.label,
        t.count ? h('span', { class: 'mp-tab-count' }, String(t.count)) : null
      );
      b.dataset.tab = t.id;
      b.addEventListener('click', function () {
        show(t.id);
        history.replaceState(null, '', '#' + prefix + t.id);
      });
      b.addEventListener('keydown', function (e) {
        var k = buttons.indexOf(b);
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          var n = buttons[(k + (e.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length];
          show(n.dataset.tab, true);
          history.replaceState(null, '', '#' + prefix + n.dataset.tab);
        }
      });
      buttons.push(b);
      bar.appendChild(b);
      var pnl = h(
        'div',
        {
          class: 'mp-tab-panel',
          role: 'tabpanel',
          id: 'panel-' + t.id,
          'aria-labelledby': 'tab-' + t.id,
        },
        t.body
      );
      pnl.dataset.tab = t.id;
      panels.appendChild(pnl);
    });
    show(current);
    // A link to #orfeo (from the GPU balance, a ping) opens its tab.
    window.addEventListener('hashchange', function () {
      var id = location.hash.slice(1).replace(prefix, '');
      if (
        items.some(function (t) {
          return t.id === id;
        })
      )
        show(id);
    });
    return h('div', { class: 'mp-tabbed' }, bar, panels);
  }

  /**
   * Who of the project used what of its one budget, when more than one
   * person shares it: expenses approved or paid, those waiting, and on the
   * Compute Cluster the euros their jobs spent and the hours on each GPU.
   */
  function split(p, withCluster) {
    var order = p.byPerson || [];
    if (order.length < 2) return null;
    var hoursOf = function (c) {
      var list = Object.keys(c.hours)
        .filter(function (k) {
          return c.hours[k] > 0;
        })
        .map(function (k) {
          return c.hours[k] + ' h ' + k.toUpperCase();
        });
      return list.length ? list.join(', ') : '';
    };
    return h(
      'section',
      { class: 'mp-split', 'aria-label': 'Who used what' },
      h('h3', null, 'Who used what'),
      h(
        'p',
        { class: 'mp-hint' },
        'One budget for the whole project: this is only the count, nobody has a share of their own.'
      ),
      h(
        'table',
        { class: 'mp-split-table' },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            h('th', { scope: 'col' }, 'Person'),
            h('th', { scope: 'col' }, 'Expenses'),
            withCluster ? h('th', { scope: 'col' }, 'Compute Cluster') : null
          )
        ),
        h(
          'tbody',
          null,
          order.map(function (r) {
            var c = withCluster ? r.cluster : null;
            return h(
              'tr',
              null,
              h('th', { scope: 'row' }, r.name),
              h(
                'td',
                null,
                money(r.spent),
                r.waiting
                  ? h('span', { class: 'mp-split-sub' }, money(r.waiting) + ' waiting')
                  : null
              ),
              withCluster
                ? h(
                    'td',
                    null,
                    c ? money(c.usedCents) : '—',
                    c && hoursOf(c) ? h('span', { class: 'mp-split-sub' }, hoursOf(c)) : null,
                    c && c.running
                      ? h('span', { class: 'mp-split-sub' }, c.running + ' running now')
                      : null,
                    r.gpu
                      ? h('span', { class: 'mp-split-sub' }, money(r.gpu) + ' of budget asked for')
                      : null
                  )
                : null
            );
          })
        )
      )
    );
  }

  /**
   * One project, whole: its people, its money and GPU hours, then the tabs.
   * opts: { categories, act ({ decide, withdraw, request }), readOnly, orfeo,
   * orfeoPanel (the ORFEO tab's content), tools (the Tools tab's), toolsAsked
   * (the mentor's mentees asking for tools) }.
   */
  function project(p, opts) {
    var act = opts.readOnly ? null : opts.act;
    var mentee = p.role === 'mentee';
    var people = function (word, list) {
      return list.length ? word + (list.length > 1 ? 's ' : ' ') + list.join(', ') : null;
    };
    var waiting = p.requests.filter(function (r) {
      return r.canDecide;
    }).length;
    var requestsBody = [];
    if (opts.toolsAsked) requestsBody.push(opts.toolsAsked);
    if (p.canRequest && act)
      requestsBody.push(composer(p, opts.categories, act.request, opts.orfeo));
    requestsBody.push(requestLists(p, opts.categories, act, mentee, opts.orfeo));
    var items = [
      {
        id: 'requests',
        label: mentee ? 'Requests' : 'Requests to approve',
        count: waiting || null,
        body: requestsBody,
      },
    ];
    if (opts.orfeoPanel)
      items.push({ id: 'orfeo', label: 'Compute Cluster', body: opts.orfeoPanel });
    if (opts.tools) items.push({ id: 'tools', label: 'Tools', body: opts.tools });
    return h(
      'section',
      { class: 'mp-project' },
      h(
        'header',
        { class: 'mp-project-head' },
        h('p', { class: 'mp-role' }, mentee ? 'Your project' : 'You mentor'),
        h('h2', null, p.title),
        h(
          'p',
          { class: 'mp-people' },
          [people('Mentee', p.mentees), people('Mentor', p.mentors)].filter(Boolean).join('. ')
        )
      ),
      h(
        'div',
        { class: 'mp-balances' },
        budget(p.totals, opts.orfeo && p.orfeo ? p.orfeo.approvedCents + p.orfeo.askedCents : 0),
        opts.orfeo ? gpuBalance(p, opts.orfeo) : null
      ),
      split(p, Boolean(opts.orfeo)),
      tabs(items, opts.idPrefix)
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
  /**
   * One service of the association (Zoom, Claude…), as a card: what it is,
   * how to get it, where its access stands, and the button to ask for it.
   */
  function serviceCard(s, onAccess, emailHint) {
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
          var cancel = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, 'Cancel');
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
  }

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
          return serviceCard(s, onAccess, emailHint);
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
    track: track,
    trail: trail,
    tabs: tabs,
    request: request,
    split: split,
    project: project,
    services: services,
    serviceCard: serviceCard,
    accessLabel: function (status) {
      return ACCESS[status] || status;
    },
    accessToDecide: accessToDecide,
  };
})();
