/* Time polls on /mentee/ (server/mentee-polls.js): a mentee or a mentor
 * proposes some times, shares the link of the voting page (/meet/?p=…), reads
 * the answers and chooses the time. The polls are /app/'s own, with fewer
 * tools: no calendars, no emailed invites.
 *
 *   M.menteePolls.render(box, { api, readOnly })
 *     api(method, query, body) -> promise; query like '?polls=1' or 'poll-create'
 */
(function () {
  'use strict';
  var M = window.Meet;
  var h = M.h;

  var DURATIONS = [15, 30, 45, 60, 90, 120];

  function voteLink(p) {
    return location.origin + '/meet/?p=' + encodeURIComponent(p.token);
  }

  function state(p) {
    if (p.status === 'scheduled') return h('span', { class: 'rs-pill is-ok' }, 'Time chosen');
    if (!p.open) return h('span', { class: 'rs-pill' }, 'Closed');
    return h('span', { class: 'rs-pill is-wait' }, 'Open');
  }

  function render(box, opts) {
    var api = opts.api;
    var tz = M.browserTz();

    function fail(err) {
      M.toast(err.message, true);
    }

    function list() {
      M.clear(box);
      box.appendChild(M.loading());
      api('GET', '?polls=1').then(function (data) {
        M.clear(box);
        var head = h(
          'div',
          { class: 'mh-section-head' },
          h(
            'div',
            null,
            h('h2', null, 'Time polls'),
            h(
              'p',
              { class: 'mh-lede' },
              'Find a time for a meeting with your mentor or your project: propose some times, send the link, and everyone marks when they can.'
            )
          ),
          opts.readOnly
            ? null
            : h(
                'button',
                { type: 'button', class: 'btn btn-primary btn-sm', onclick: form },
                'New poll'
              )
        );
        box.appendChild(head);
        if (!data.polls.length) {
          box.appendChild(
            h(
              'div',
              { class: 'mh-empty' },
              h('p', null, 'No polls yet.'),
              opts.readOnly
                ? null
                : h(
                    'button',
                    { type: 'button', class: 'btn btn-outline btn-sm', onclick: form },
                    'Make your first poll'
                  )
            )
          );
          return;
        }
        box.appendChild(
          h(
            'ul',
            { class: 'mh-polls' },
            data.polls.map(function (p) {
              return h(
                'li',
                { class: 'mh-poll' },
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'mh-poll-open',
                    onclick: function () {
                      show(p.id);
                    },
                  },
                  h('strong', null, p.title),
                  h(
                    'span',
                    { class: 'mh-poll-meta' },
                    p.finalStart
                      ? M.fmtDateTime(p.finalStart, tz)
                      : p.slotCount +
                          (p.slotCount === 1 ? ' time' : ' times') +
                          (p.firstSlot ? ', from ' + M.fmtShortDay(p.firstSlot, tz) : ''),
                    ' · ',
                    p.responseCount + (p.responseCount === 1 ? ' answer' : ' answers')
                  )
                ),
                state(p)
              );
            })
          )
        );
      }, showError);
    }

    function showError(err) {
      M.clear(box);
      box.appendChild(h('p', { class: 'rs-error' }, err.message));
    }

    /** One time on the form: a day and an hour. */
    function slotRow(date, time) {
      var row = h(
        'div',
        { class: 'mh-slot' },
        h('input', {
          type: 'date',
          class: 'form-input is-compact',
          value: date,
          'aria-label': 'Day',
          required: true,
        }),
        h('input', {
          type: 'time',
          class: 'form-input is-compact',
          value: time,
          step: 900,
          'aria-label': 'Start',
          required: true,
        })
      );
      row.appendChild(
        h(
          'button',
          {
            type: 'button',
            class: 'rs-linklike',
            'aria-label': 'Remove this time',
            onclick: function () {
              if (row.parentNode.children.length > 1) row.remove();
            },
          },
          'Remove'
        )
      );
      return row;
    }

    function form() {
      M.clear(box);
      var day = M.today(tz);
      var title = h('input', {
        class: 'form-input',
        name: 'title',
        maxlength: 200,
        required: true,
        placeholder: 'Weekly check-in',
      });
      var duration = h(
        'select',
        { class: 'form-input is-compact', name: 'duration' },
        DURATIONS.map(function (m) {
          return h('option', { value: m, selected: m === 60 }, M.fmtDuration(m));
        })
      );
      var description = h('textarea', {
        class: 'form-input',
        rows: 3,
        maxlength: 5000,
        placeholder: 'What the meeting is for (optional)',
      });
      var location_ = h('input', {
        class: 'form-input',
        maxlength: 500,
        placeholder: 'Zoom, Discord, a place (optional)',
      });
      var slots = h(
        'div',
        { class: 'mh-slots' },
        slotRow(M.addDays(day, 1), '10:00'),
        slotRow(M.addDays(day, 1), '15:00'),
        slotRow(M.addDays(day, 2), '10:00')
      );
      var add = h(
        'button',
        {
          type: 'button',
          class: 'btn btn-outline btn-sm',
          onclick: function () {
            var last = slots.lastElementChild.querySelectorAll('input');
            slots.appendChild(slotRow(last[0].value || day, last[1].value || '10:00'));
            slots.lastElementChild.querySelector('input').focus();
          },
        },
        'Add a time'
      );
      var go = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Create the poll');
      var f = h(
        'form',
        { class: 'mh-poll-form panel' },
        h('h2', null, 'New poll'),
        h('label', { class: 'mh-field' }, h('span', null, 'Title'), title),
        h('label', { class: 'mh-field' }, h('span', null, 'How long'), duration),
        h(
          'fieldset',
          { class: 'mh-field' },
          h('legend', null, 'Times to propose'),
          h('p', { class: 'mh-hint' }, 'In your time zone, ' + M.tzLabel(tz) + '.'),
          slots,
          add
        ),
        h('label', { class: 'mh-field' }, h('span', null, 'Where'), location_),
        h('label', { class: 'mh-field' }, h('span', null, 'Note'), description),
        h(
          'div',
          { class: 'rs-acts-row' },
          go,
          h('button', { type: 'button', class: 'btn btn-outline', onclick: list }, 'Cancel')
        )
      );
      f.addEventListener('submit', function (e) {
        e.preventDefault();
        var times = Array.prototype.map.call(slots.children, function (row) {
          var i = row.querySelectorAll('input');
          var hm = i[1].value.split(':').map(Number);
          return new Date(M.zonedToUtc(i[0].value, hm[0] * 60 + hm[1], tz)).toISOString();
        });
        go.disabled = true;
        api('POST', 'poll-create', {
          title: title.value,
          durationMinutes: Number(duration.value),
          timezone: tz,
          description: description.value,
          location: location_.value,
          slots: times,
        }).then(
          function (p) {
            M.toast('Poll created: send its link');
            poll(p);
          },
          function (err) {
            go.disabled = false;
            fail(err);
          }
        );
      });
      box.appendChild(f);
      title.focus();
    }

    function show(id) {
      M.clear(box);
      box.appendChild(M.loading());
      api('GET', '?poll=' + encodeURIComponent(id)).then(poll, showError);
    }

    function change(p, body, done) {
      return api('POST', 'poll-change', Object.assign({ id: p.id }, body)).then(function (next) {
        if (done) M.toast(done);
        poll(next);
      }, fail);
    }

    function poll(p) {
      M.clear(box);
      var link = voteLink(p);
      var chosen = p.slots.filter(function (s) {
        return s.id === p.finalSlotId;
      })[0];
      var acts = h('div', { class: 'rs-acts-row' });
      if (!opts.readOnly) {
        if (p.status === 'scheduled') {
          acts.appendChild(
            h(
              'button',
              {
                type: 'button',
                class: 'btn btn-outline btn-sm',
                onclick: function () {
                  change(p, { unschedule: true }, 'The time is no longer chosen');
                },
              },
              'Undo the choice'
            )
          );
        } else {
          acts.appendChild(
            h(
              'button',
              {
                type: 'button',
                class: 'btn btn-outline btn-sm',
                onclick: function () {
                  change(
                    p,
                    { status: p.status === 'open' ? 'closed' : 'open' },
                    p.status === 'open' ? 'Closed' : 'Open again'
                  );
                },
              },
              p.status === 'open' ? 'Close' : 'Open again'
            )
          );
        }
        acts.appendChild(
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-outline btn-sm is-danger',
              onclick: function () {
                if (!window.confirm('Delete “' + p.title + '” and its answers?')) return;
                api('POST', 'poll-delete', { id: p.id }).then(function () {
                  M.toast('Deleted');
                  list();
                }, fail);
              },
            },
            'Delete'
          )
        );
      }
      box.appendChild(
        h(
          'div',
          { class: 'mh-poll-view' },
          h(
            'button',
            { type: 'button', class: 'rs-linklike mh-back', onclick: list },
            '← All polls'
          ),
          h(
            'div',
            { class: 'mh-section-head' },
            h(
              'div',
              null,
              h('h2', null, p.title),
              h(
                'p',
                { class: 'mh-lede' },
                M.fmtDuration(p.durationMinutes),
                p.location ? ' · ' + p.location : '',
                ' · ',
                state(p)
              ),
              p.description ? h('p', null, p.description) : null
            ),
            acts
          ),
          chosen
            ? h(
                'p',
                { class: 'mh-chosen' },
                'The meeting is on ',
                h('strong', null, M.fmtDay(chosen.start, tz) + ', ' + M.fmtTime(chosen.start, tz)),
                '.'
              )
            : null,
          h(
            'div',
            { class: 'mh-share' },
            h('label', { for: 'mh-link' }, 'Link to send'),
            h(
              'div',
              { class: 'mh-share-row' },
              h('input', {
                id: 'mh-link',
                class: 'form-input is-compact',
                readonly: true,
                value: link,
                onfocus: function (e) {
                  e.target.select();
                },
              }),
              h(
                'button',
                {
                  type: 'button',
                  class: 'btn btn-primary btn-sm',
                  onclick: function () {
                    M.copy(link, 'Link copied');
                  },
                },
                'Copy'
              )
            ),
            h(
              'p',
              { class: 'mh-hint' },
              'Anyone with the link can answer, without signing in. We tell you on Discord when someone does.'
            )
          ),
          p.responses.length
            ? M.resultsTable(p, {
                tz: tz,
                labels: { name: 'Name', total: 'Available', maybe: 'if needed' },
                finalSlotId: p.finalSlotId,
                footerExtra:
                  opts.readOnly || p.status === 'scheduled'
                    ? null
                    : function (slot) {
                        return h(
                          'button',
                          {
                            type: 'button',
                            class: 'btn btn-outline btn-sm',
                            onclick: function () {
                              change(p, { slotId: slot.id }, 'Time chosen: tell everyone');
                            },
                          },
                          'Choose'
                        );
                      },
              })
            : h('p', { class: 'mh-empty' }, 'No answers yet: send the link.')
        )
      );
    }

    list();
  }

  M.menteePolls = { render: render };
})();
