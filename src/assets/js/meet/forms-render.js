/* Draws a form (a schema from server/forms/schema.js) and collects its answers.
 * The same code draws the public page (/form/) and the editor's preview, so
 * what the editor shows is what people get.
 *
 *   Meet.formPage(root, schema, {      the whole page: the green panel with
 *     lang,                             the title and the parts, the form
 *     preview,                          beside it
 *     closesAt,                         ISO date shown under the title
 *     onLang(code),                     after the reader switches language
 *     …and everything formRender takes
 *   })
 *
 *   Meet.formRender(root, schema, {    the questions alone
 *     lang,                 'it' | 'en'
 *     preview,              true: no honeypot, sending only shows the end screen
 *     draftKey,             keep answers in this browser while filling in
 *     onSubmit(answers),    -> Promise of { confirmation }; a rejection with
 *                              err.errors ({ id: message }) marks the questions
 *     onPage(index), onDone()
 *   })
 *
 *   Meet.formNotice(root, title, text, lang, rich)  the page's frame around a
 *                                       message; `rich` (Markdown) in place of text
 *
 * Checks here are only to help people: the server checks everything again.
 * Labels go on the page as text; descriptions and help are markdown-lite,
 * which escapes everything but its own few tags. */
(function () {
  'use strict';
  var M = window.Meet;
  var h = M.h;

  var STRINGS = {
    en: {
      required: 'This question is required',
      email: 'Enter a valid email',
      url: 'Enter a link starting with https://',
      number: 'Enter a number',
      atLeast: function (n) {
        return 'At least ' + n;
      },
      atMost: function (n) {
        return 'At most ' + n;
      },
      chars: function (n, max) {
        return n + ' / ' + max;
      },
      words: function (n, max) {
        return n + ' / ' + max + ' words';
      },
      tooManyWords: function (n) {
        return 'At most ' + n + ' words';
      },
      tooLong: function (n) {
        return 'At most ' + n + ' characters';
      },
      tooShort: function (n) {
        return 'At least ' + n + ' characters';
      },
      chooseAtMost: function (n) {
        return 'Choose at most ' + n;
      },
      consent: 'Please accept to continue',
      other: 'Other',
      otherPlaceholder: 'Write here…',
      rankHint:
        'Drag the options, or use the arrows, to put them in order: the first is your top choice. Leave out with ×, put back with +.',
      leftOut: 'Left out',
      leaveOut: 'Leave out',
      rankIt: 'Rank',
      ranked: function (n, count, mode) {
        if (!count) return n + ' ranked';
        return n + ' ranked: ' + (mode === 'atLeast' ? 'rank at least ' : 'rank ') + count;
      },
      rankExactly: function (n) {
        return 'Rank exactly ' + n;
      },
      rankAtLeast: function (n) {
        return 'Rank at least ' + n;
      },
      moveUp: 'Move up',
      moveDown: 'Move down',
      position: function (n, of) {
        return n + ' of ' + of;
      },
      yes: 'Yes',
      no: 'No',
      choose: 'Choose…',
      back: 'Back',
      next: 'Next',
      nextTo: function (part) {
        return 'Next: ' + part;
      },
      send: 'Send',
      sending: 'Sending…',
      step: function (i, n) {
        return 'Part ' + i + ' of ' + n;
      },
      fix: 'Some answers need a look.',
      thanks: 'Thank you!',
      sentTitle: 'Sent',
      sent: 'Your answers have been sent.',
      previewSent: 'Preview: nothing was sent.',
      previewNote: 'Preview: nothing is sent, and no answer is needed to go on',
      again: 'Fill in again',
      requiredMark: 'Required',
      allQuestions: 'See all the questions',
      listTitle: 'All the questions',
      listNote:
        'Read them all now and prepare your answers at your own pace. Some questions appear only after certain answers.',
      onlyIf: 'Only after certain answers',
      optionsLabel: 'Options',
      print: 'Print',
      close: 'Close',
      follow: 'Follow us',
      followText: 'News on seminars, the mentorship and what comes next.',
      draftKept: 'Draft kept in this browser',
      firstPart: 'To begin',
      parts: 'Parts of the form',
      current: 'now',
      questions: function (n) {
        return n === 1 ? '1 question' : n + ' questions';
      },
      closesOn: 'Open until ',
      language: 'Language',
      goBack: function (part) {
        return 'Back to ' + part;
      },
    },
    it: {
      required: 'Questa domanda è obbligatoria',
      email: 'Inserisci un’email valida',
      url: 'Inserisci un link che inizi con https://',
      number: 'Inserisci un numero',
      atLeast: function (n) {
        return 'Almeno ' + n;
      },
      atMost: function (n) {
        return 'Al massimo ' + n;
      },
      chars: function (n, max) {
        return n + ' / ' + max;
      },
      words: function (n, max) {
        return n + ' / ' + max + ' parole';
      },
      tooManyWords: function (n) {
        return 'Al massimo ' + n + ' parole';
      },
      tooLong: function (n) {
        return 'Al massimo ' + n + ' caratteri';
      },
      tooShort: function (n) {
        return 'Almeno ' + n + ' caratteri';
      },
      chooseAtMost: function (n) {
        return 'Scegline al massimo ' + n;
      },
      consent: 'Per continuare devi accettare',
      other: 'Altro',
      otherPlaceholder: 'Scrivi qui…',
      rankHint:
        'Trascina le opzioni, o usa le frecce, per metterle in ordine: la prima è quella che preferisci. Scarta con ×, rimetti con +.',
      leftOut: 'Scartate',
      leaveOut: 'Scarta',
      rankIt: 'Metti in classifica',
      ranked: function (n, count, mode) {
        if (!count) return n + ' in classifica';
        return (
          n + ' in classifica: ' + (mode === 'atLeast' ? 'mettine almeno ' : 'mettine ') + count
        );
      },
      rankExactly: function (n) {
        return 'Mettine in classifica esattamente ' + n;
      },
      rankAtLeast: function (n) {
        return 'Mettine in classifica almeno ' + n;
      },
      moveUp: 'Sposta su',
      moveDown: 'Sposta giù',
      position: function (n, of) {
        return n + ' di ' + of;
      },
      yes: 'Sì',
      no: 'No',
      choose: 'Scegli…',
      back: 'Indietro',
      next: 'Avanti',
      nextTo: function (part) {
        return 'Continua: ' + part;
      },
      send: 'Invia',
      sending: 'Invio…',
      step: function (i, n) {
        return 'Parte ' + i + ' di ' + n;
      },
      fix: 'Alcune risposte vanno controllate.',
      thanks: 'Grazie!',
      sentTitle: 'Inviato',
      sent: 'Le tue risposte sono state inviate.',
      previewSent: 'Anteprima: non è stato inviato nulla.',
      previewNote: 'Anteprima: non si invia nulla, e si va avanti senza rispondere',
      again: 'Compila di nuovo',
      requiredMark: 'Obbligatoria',
      allQuestions: 'Vedi tutte le domande',
      listTitle: 'Tutte le domande',
      listNote:
        'Leggile tutte ora e prepara le risposte con calma. Alcune domande compaiono solo dopo certe risposte.',
      onlyIf: 'Solo dopo certe risposte',
      optionsLabel: 'Opzioni',
      print: 'Stampa',
      close: 'Chiudi',
      follow: 'Seguici',
      followText: 'Novità su seminari, mentorship e prossime iniziative.',
      draftKept: 'Bozza salvata in questo browser',
      firstPart: 'Per iniziare',
      parts: 'Parti del modulo',
      current: 'in corso',
      questions: function (n) {
        return n === 1 ? '1 domanda' : n + ' domande';
      },
      closesOn: 'Aperto fino al ',
      language: 'Lingua',
      goBack: function (part) {
        return 'Torna a ' + part;
      },
    },
  };

  // Static markup only: icons drawn with strokes, no text from anywhere else.
  var SVG = {
    arrowRight:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
    arrowLeft:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>',
    check:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    alert:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5h.01"/></svg>',
    clock:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/></svg>',
    instagram:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="20" x="2" y="2" rx="5" ry="5"/><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"/><path d="M17.5 6.5h.01"/></svg>',
    linkedin:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6z"/><rect width="4" height="12" x="2" y="9"/><circle cx="4" cy="4" r="2"/></svg>',
  };

  function icon(name, cls) {
    return h('span', {
      class: 'fm-icon' + (cls ? ' ' + cls : ''),
      'aria-hidden': 'true',
      html: SVG[name],
    });
  }

  var ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
  function roman(n) {
    return ROMAN[n - 1] || String(n);
  }

  var HTTPS = /^https:\/\/[^\s<>"]{3,}$/i;

  function md(text, cls) {
    var el = h('div', { class: 'fm-md' + (cls ? ' ' + cls : '') });
    // markdown-lite escapes everything except its own tags.
    el.innerHTML = M.md.toHtml(text || '');
    return el;
  }

  function store(key, value) {
    if (!key) return;
    try {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
      /* no storage: the draft is simply not kept */
    }
  }

  function restore(key) {
    if (!key) return {};
    try {
      return JSON.parse(window.localStorage.getItem(key) || '{}') || {};
    } catch (e) {
      return {};
    }
  }

  function pickLang(schema, wanted) {
    return schema.languages.indexOf(wanted) !== -1 ? wanted : schema.languages[0];
  }

  function texter(schema, lang) {
    return function (value) {
      return (value && (value[lang] || value[schema.languages[0]])) || '';
    };
  }

  // Pages: a new one at each section; the first holds what comes before.
  function pagesOf(schema) {
    var pages = [{ section: null, items: [] }];
    schema.items.forEach(function (item) {
      if (item.type === 'section') pages.push({ section: item, items: [] });
      else pages[pages.length - 1].items.push(item);
    });
    if (!pages[0].items.length && pages.length > 1) pages.shift();
    return pages;
  }

  function isQuestion(item) {
    return item.type !== 'info' && item.type !== 'section';
  }

  // "Show only if", the same rules as visibleIds() in server/forms/schema.js
  // (which is what counts): a section's condition covers the items up to the
  // next section; a condition on a hidden question does not hold. -> {id: true}
  function visibleItems(schema, values) {
    var visible = {};
    var byId = {};
    schema.items.forEach(function (i) {
      byId[i.id] = i;
    });
    function holds(c) {
      if (!c) return true;
      var target = byId[c.item];
      var v = values[c.item];
      if (!visible[c.item] || !target || v === undefined || v === null) return false;
      if (target.type === 'yes_no') return c.values.indexOf(v) !== -1;
      return (v.selected || []).some(function (id) {
        return c.values.indexOf(id) !== -1;
      });
    }
    var sectionOk = true;
    schema.items.forEach(function (item) {
      if (item.type === 'section') {
        sectionOk = holds(item.showIf);
        if (sectionOk) visible[item.id] = true;
      } else if (sectionOk && holds(item.showIf)) visible[item.id] = true;
    });
    return visible;
  }

  M.formRender = function (root, schema, opts) {
    opts = opts || {};
    var lang = pickLang(schema, opts.lang);
    var S = STRINGS[lang] || STRINGS.it;
    var t = texter(schema, lang);
    // Kept on opts so that drawing again (another language) keeps the answers.
    var values = opts.values || (opts.preview ? {} : restore(opts.draftKey));
    opts.values = values;
    var fields = {};
    // Video questions recording or not uploaded yet: the form waits for them.
    var pending = {};
    // Video questions whose one retake is spent.
    var retaken = {};
    // The recordings sent from this page, to watch them back.
    var recorded = {};
    var page = 0;
    var pages = pagesOf(schema);

    // Questions are numbered through the whole form; the consent box is not.
    var numbers = {};
    var count = 0;
    schema.items.forEach(function (item) {
      if (isQuestion(item) && item.type !== 'consent') {
        count++;
        numbers[item.id] = count < 10 ? '0' + count : String(count);
      }
    });

    var saveTimer = null;
    var shown = visibleItems(schema, values);
    var cards = {};
    function changed() {
      applyVisibility();
      if (opts.preview || !opts.draftKey) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(function () {
        store(opts.draftKey, values);
      }, 300);
    }

    // ── Fields ────────────────────────────────────────────────────────────

    function errorBox() {
      return h('p', { class: 'fm-error', role: 'alert', hidden: true });
    }

    // Text that may run over more than one line: the box grows with it.
    // "Other" keeps Enter for going on, as a one-line field does, and
    // Shift+Enter starts a new line; a paragraph takes Enter as a new line.
    function multiline(box, enterGoesOn) {
      function fit() {
        box.style.height = 'auto';
        box.style.height = box.scrollHeight + 2 + 'px';
      }
      box.addEventListener('input', fit);
      if (enterGoesOn) {
        box.addEventListener('keydown', function (e) {
          if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
          e.preventDefault();
          if (box.form) box.form.requestSubmit();
        });
      }
      // Once it is on the page (and when a hidden page is shown).
      requestAnimationFrame(fit);
      box.addEventListener('focus', fit);
      return box;
    }

    function textField(item, kind) {
      var tag = kind === 'long_text' ? 'textarea' : 'input';
      var attrs = { class: 'fm-input', id: 'fm-' + item.id, name: item.id };
      if (tag === 'input') {
        attrs.type = { email: 'email', url: 'url', number: 'number', date: 'date' }[kind] || 'text';
        if (kind === 'email') {
          attrs.autocomplete = 'email';
          attrs.placeholder = lang === 'it' ? 'nome@esempio.it' : 'name@example.com';
        }
        if (kind === 'url') attrs.placeholder = 'https://';
        if (kind === 'number') {
          attrs.inputmode = 'decimal';
          attrs.step = 'any';
          if (item.min !== undefined) attrs.min = String(item.min);
          if (item.max !== undefined) attrs.max = String(item.max);
        }
      } else {
        attrs.rows = '5';
      }
      if (item.maxLength) attrs.maxlength = String(item.maxLength);
      var input = h(tag, attrs);
      if (values[item.id] !== undefined) input.value = values[item.id];
      if (tag === 'textarea') multiline(input, false);
      var counter =
        kind === 'long_text' && (item.maxWords || item.maxLength)
          ? h('span', { class: 'fm-counter' })
          : null;
      // A word limit is what the person sees counted; otherwise characters.
      function count() {
        if (!counter) return;
        if (item.maxWords) {
          var n = words(input.value);
          counter.textContent = S.words(n, item.maxWords);
          counter.classList.toggle('is-over', n > item.maxWords);
        } else {
          counter.textContent = S.chars(input.value.length, item.maxLength);
        }
      }
      count();
      input.addEventListener('input', function () {
        values[item.id] = input.value;
        count();
        changed();
      });
      return { control: h('div', { class: 'fm-text' }, input, counter), focus: input };
    }

    // Many short options read best as chips; long ones as a list.
    function asChips(item) {
      return (
        item.type === 'multi' &&
        !item.other &&
        item.options.length >= 3 &&
        item.options.every(function (o) {
          return t(o.label).length <= 32;
        })
      );
    }

    function choiceField(item) {
      var multi = item.type === 'multi';
      var chips = asChips(item);
      var current = values[item.id] || { selected: [] };
      var group = h('div', {
        class: chips ? 'fm-chips' : 'fm-choices',
        role: multi ? 'group' : 'radiogroup',
      });
      var otherInput = null;
      var otherBox = null;
      var otherWrap = null;
      // An option that goes alone ("not interested"): ticking it clears the
      // others, ticking another clears it.
      function exclusive(e) {
        var box = e && e.target;
        if (!multi || !box || !box.checked) return;
        var alone = box.hasAttribute('data-exclusive');
        group.querySelectorAll('input[data-option]').forEach(function (i) {
          if (i !== box && (alone || i.hasAttribute('data-exclusive'))) i.checked = false;
        });
      }
      function sync(e) {
        exclusive(e);
        var selected = [];
        group.querySelectorAll('input[data-option]').forEach(function (i) {
          if (i.checked) selected.push(i.getAttribute('data-option'));
        });
        var value = { selected: selected };
        if (otherBox && otherBox.checked) value.other = otherInput.value;
        values[item.id] = value;
        if (otherInput) {
          // "Other" ticked: a full line to write on opens below it.
          var opening = otherWrap.hidden && otherBox.checked;
          otherWrap.hidden = !otherBox.checked;
          otherInput.disabled = !otherBox.checked;
          if (opening) otherInput.focus();
        }
        changed();
      }
      item.options.forEach(function (o) {
        var input = h('input', {
          type: multi ? 'checkbox' : 'radio',
          name: 'fm-' + item.id,
          'data-option': o.id,
          'data-exclusive': o.exclusive ? '' : null,
          onchange: sync,
        });
        input.checked = current.selected.indexOf(o.id) !== -1;
        group.appendChild(
          chips
            ? h(
                'label',
                { class: 'fm-chip' },
                input,
                icon('check', 'fm-chip-tick'),
                h('span', null, t(o.label))
              )
            : h(
                'label',
                { class: 'fm-choice' },
                input,
                h('span', { class: 'fm-choice-text' }, t(o.label))
              )
        );
      });
      if (item.other) {
        otherBox = h('input', {
          type: multi ? 'checkbox' : 'radio',
          name: 'fm-' + item.id,
          onchange: sync,
        });
        otherInput = h('textarea', {
          class: 'fm-input fm-other-input fm-short',
          rows: '1',
          maxlength: '300',
          placeholder: S.otherPlaceholder,
          'aria-label': S.other,
          oninput: sync,
        });
        otherBox.checked = Boolean(current.other);
        otherInput.value = current.other || '';
        otherInput.disabled = !otherBox.checked;
        multiline(otherInput, true);
        otherWrap = h('div', { class: 'fm-other-box' }, otherInput);
        otherWrap.hidden = !otherBox.checked;
        group.appendChild(
          h(
            'label',
            { class: 'fm-choice fm-choice-other' },
            otherBox,
            h('span', { class: 'fm-choice-text' }, S.other)
          )
        );
        group.appendChild(otherWrap);
      }
      return { control: group, focus: group.querySelector('input') };
    }

    function dropdownField(item) {
      var select = h(
        'select',
        { class: 'fm-input fm-select', id: 'fm-' + item.id },
        h('option', { value: '' }, S.choose)
      );
      item.options.forEach(function (o) {
        select.appendChild(h('option', { value: o.id }, t(o.label)));
      });
      var current = values[item.id];
      if (current && current.selected && current.selected[0]) select.value = current.selected[0];
      select.addEventListener('change', function () {
        values[item.id] = { selected: select.value ? [select.value] : [] };
        changed();
      });
      return { control: select, focus: select };
    }

    // The options in an order of the person's own: dragged (a mouse anywhere
    // on the row, a finger on its handle, so the page still scrolls) or moved
    // with the arrows. Options can be left out (x) and put back (+). The answer
    // is the ids ranked, first to last. With a number to rank the list starts
    // empty; without one, every option starts ranked in the order shown.
    function rankingField(item) {
      var ids = item.options.map(function (o) {
        return o.id;
      });
      var byId = {};
      item.options.forEach(function (o) {
        byId[o.id] = o;
      });
      var saved = values[item.id];
      var valid =
        Array.isArray(saved) &&
        saved.every(function (id, k) {
          return byId[id] && saved.indexOf(id) === k;
        });
      var order = valid ? saved.slice() : item.rankCount ? [] : ids.slice();
      values[item.id] = order.slice();
      var list = h('ol', { class: 'fm-rank', role: 'list' });
      var rest = h('ul', { class: 'fm-rank fm-rank-rest', role: 'list' });
      var restBox = h(
        'div',
        { class: 'fm-rank-restbox' },
        h('p', { class: 'fm-rank-label' }, S.leftOut),
        rest
      );
      var counter = h('p', { class: 'fm-rank-count', 'aria-live': 'polite' });

      function commit() {
        values[item.id] = order.slice();
        changed();
      }
      function button(cls, label, path, onclick) {
        return h('button', {
          type: 'button',
          class: cls,
          title: label,
          'aria-label': label,
          html:
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="' +
            path +
            '"/></svg>',
          onclick: onclick,
        });
      }
      function moveTo(id, to) {
        order.splice(order.indexOf(id), 1);
        order.splice(to, 0, id);
        commit();
      }
      // Redraws both lists from `order`; `focus` puts the keyboard back on a button.
      function draw(focus) {
        M.clear(list);
        M.clear(rest);
        order.forEach(function (id, i) {
          var text = t(byId[id].label);
          var up = button('fm-rank-move', S.moveUp + ': ' + text, 'M6 15l6-6 6 6', function () {
            moveTo(id, i - 1);
            draw({ id: id, move: 'up' });
          });
          var down = button('fm-rank-move', S.moveDown + ': ' + text, 'M6 9l6 6 6-6', function () {
            moveTo(id, i + 1);
            draw({ id: id, move: 'down' });
          });
          var drop = button(
            'fm-rank-move fm-rank-drop',
            S.leaveOut + ': ' + text,
            'M7 7l10 10M17 7L7 17',
            function () {
              order.splice(i, 1);
              commit();
              draw({ id: id, add: true });
            }
          );
          up.disabled = i === 0;
          down.disabled = i === order.length - 1;
          up.setAttribute('data-move', 'up');
          down.setAttribute('data-move', 'down');
          var row = h(
            'li',
            {
              class: 'fm-rank-row',
              'data-option': id,
              'aria-label': S.position(i + 1, order.length) + ': ' + text,
            },
            h('span', { class: 'fm-rank-grip', 'aria-hidden': 'true' }),
            h('span', { class: 'fm-rank-num', 'aria-hidden': 'true' }, String(i + 1)),
            h('span', { class: 'fm-rank-text' }, text),
            h('span', { class: 'fm-rank-moves' }, up, down, drop)
          );
          row.addEventListener('pointerdown', function (e) {
            if (e.button !== 0 || e.target.closest('button')) return;
            // A finger drags from the handle only; elsewhere it scrolls the page.
            if (e.pointerType !== 'mouse' && !e.target.closest('.fm-rank-grip')) return;
            startDrag(row, e);
          });
          row.addEventListener('pointermove', onMove);
          row.addEventListener('pointerup', endDrag);
          row.addEventListener('pointercancel', endDrag);
          list.appendChild(row);
        });
        ids.forEach(function (id) {
          if (order.indexOf(id) !== -1) return;
          var text = t(byId[id].label);
          var add = button(
            'fm-rank-move fm-rank-add',
            S.rankIt + ': ' + text,
            'M12 5v14M5 12h14',
            function () {
              order.push(id);
              commit();
              draw({ id: id, move: 'up' });
            }
          );
          rest.appendChild(
            h(
              'li',
              { class: 'fm-rank-row is-out', 'data-option': id },
              h('span', { class: 'fm-rank-text' }, text),
              add
            )
          );
        });
        list.hidden = !order.length;
        restBox.hidden = order.length === ids.length;
        counter.textContent = S.ranked(order.length, item.rankCount, item.rankMode);
        if (focus) {
          var where = focus.add ? rest : list;
          var row = where.querySelector('[data-option="' + focus.id + '"]');
          var b =
            row &&
            (focus.add
              ? row.querySelector('button')
              : row.querySelector('[data-move="' + focus.move + '"]:not([disabled])') ||
                row.querySelector('button:not([disabled])'));
          if (b) b.focus();
        }
      }

      var dragging = null;
      function startDrag(row, e) {
        e.preventDefault();
        dragging = { row: row, id: e.pointerId };
        row.classList.add('is-dragging');
        try {
          row.setPointerCapture(e.pointerId);
        } catch (err) {
          /* the drag still follows the pointer inside the list */
        }
      }
      function onMove(e) {
        if (!dragging || e.pointerId !== dragging.id) return;
        var row = dragging.row;
        var before = null;
        [].some.call(list.children, function (other) {
          if (other === row) return false;
          var box = other.getBoundingClientRect();
          if (e.clientY < box.top + box.height / 2) {
            before = other;
            return true;
          }
          return false;
        });
        if (before !== row.nextElementSibling || (!before && row !== list.lastElementChild))
          list.insertBefore(row, before);
      }
      function endDrag(e) {
        if (!dragging || e.pointerId !== dragging.id) return;
        dragging.row.classList.remove('is-dragging');
        dragging = null;
        order = [].map.call(list.children, function (row) {
          return row.getAttribute('data-option');
        });
        commit();
        draw();
      }

      draw();
      return {
        control: h(
          'div',
          null,
          h('p', { class: 'fm-rank-hint' }, S.rankHint),
          counter,
          list,
          restBox
        ),
        focus: list.querySelector('button:not([disabled])') || rest.querySelector('button'),
      };
    }

    function scaleField(item) {
      var row = h('div', { class: 'fm-scale', role: 'radiogroup' });
      for (var n = item.min; n <= item.max; n++) {
        (function (value) {
          var input = h('input', { type: 'radio', name: 'fm-' + item.id, value: String(value) });
          input.checked = values[item.id] === value;
          input.addEventListener('change', function () {
            values[item.id] = value;
            changed();
          });
          row.appendChild(
            h('label', { class: 'fm-scale-step' }, input, h('span', null, String(value)))
          );
        })(n);
      }
      var ends =
        item.minLabel || item.maxLabel
          ? h(
              'div',
              { class: 'fm-scale-ends' },
              h('span', null, t(item.minLabel)),
              h('span', null, t(item.maxLabel))
            )
          : null;
      return { control: h('div', null, row, ends), focus: row.querySelector('input') };
    }

    function yesNoField(item) {
      var row = h('div', { class: 'fm-yesno', role: 'radiogroup' });
      [
        ['yes', S.yes],
        ['no', S.no],
      ].forEach(function (pair) {
        var input = h('input', { type: 'radio', name: 'fm-' + item.id, value: pair[0] });
        input.checked = values[item.id] === pair[0];
        input.addEventListener('change', function () {
          values[item.id] = pair[0];
          changed();
        });
        row.appendChild(h('label', { class: 'fm-pill' }, input, h('span', null, pair[1])));
      });
      return { control: row, focus: row.querySelector('input') };
    }

    function consentField(item) {
      var input = h('input', { type: 'checkbox', id: 'fm-' + item.id });
      input.checked = values[item.id] === true;
      input.addEventListener('change', function () {
        values[item.id] = input.checked;
        changed();
      });
      return {
        control: h('label', { class: 'fm-consent' }, input, h('span', null, t(item.label))),
        focus: input,
        labelInside: true,
      };
    }

    // PROOF OF CONCEPT: camera check, then the question appears, a countdown
    // (item.prepare) and the recording. One take, or two with item.retake;
    // opts.video talks to the server.
    function videoField(item) {
      var it = lang === 'it';
      var seconds = item.seconds || 120;
      var prepare = item.prepare == null ? 10 : item.prepare;
      var T = {
        intro: it
          ? 'La domanda compare quando inizi. ' +
            (prepare ? 'Hai ' + prepare + ' secondi per prepararti, poi ' : 'Poi ') +
            seconds +
            ' secondi per rispondere. ' +
            (item.retake ? 'Puoi ricominciare una volta sola.' : 'Hai un solo tentativo.') +
            ' Prima controlla camera e microfono.'
          : 'The question appears when you start. ' +
            (prepare ? 'You have ' + prepare + ' seconds to get ready, then ' : 'Then ') +
            seconds +
            ' seconds to answer. ' +
            (item.retake ? 'You can start again once.' : 'You have one take.') +
            ' Check your camera and microphone first.',
        camera: it ? 'Attiva camera e microfono' : 'Turn on camera and microphone',
        start: it ? 'Mostra la domanda' : 'Show the question',
        startAgain: it ? 'Mostra la domanda e riparti' : 'Show the question and start again',
        ready: it ? 'La registrazione parte tra ' : 'Recording starts in ',
        now: it ? 'Inizia ora' : 'Start now',
        again: it ? 'Ricomincia (una volta sola)' : 'Start again (once only)',
        redo: it ? 'Rifai il video (una volta sola)' : 'Record it again (once only)',
        stop: it ? 'Ho finito' : 'I am done',
        uploading: it ? 'Carico il video…' : 'Uploading your video…',
        done: it ? 'Video caricato.' : 'Video uploaded.',
        doneWatch: it
          ? 'Video caricato. Puoi riguardarlo qui sotto per controllare che si veda e si senta bene.'
          : 'Video uploaded. You can watch it below to check it looks and sounds right.',
        retry: it ? 'Riprova a caricare' : 'Try the upload again',
        noCamera: it
          ? 'Non riesco ad accedere a camera e microfono: controlla i permessi del browser.'
          : 'The camera and microphone cannot be reached: check the browser permissions.',
        noSupport: it
          ? 'Questo browser non può registrare video.'
          : 'This browser cannot record video.',
      };
      var box = h('div', { class: 'fm-video' });
      var status = h('p', { class: 'fm-video-status', 'aria-live': 'polite' });
      var prompt = h('p', { class: 'fm-video-prompt', hidden: true });
      var clock = h('p', { class: 'fm-video-clock', hidden: true });
      var screen = h('video', { class: 'fm-video-screen', playsinline: true, hidden: true });
      screen.muted = true;
      var button = h('button', { type: 'button', class: 'btn btn-outline' }, T.camera);
      // The one retake, while getting ready or recording.
      var again = h('button', { type: 'button', class: 'btn btn-outline', hidden: true }, T.again);
      // The video sent, played back from this browser: to see it came out well.
      var review = h('video', {
        class: 'fm-video-screen fm-video-review',
        controls: true,
        playsinline: true,
        preload: 'metadata',
        hidden: true,
      });
      var stream = null;

      function showReview() {
        var blob = recorded[item.id];
        if (!blob) return;
        if (!review.src) {
          review.src = URL.createObjectURL(blob);
          // A browser's recording does not say how long it is: seeking far past
          // the end makes the player find out, then it goes back to the start.
          review.addEventListener(
            'loadedmetadata',
            function () {
              if (review.duration !== Infinity) return;
              review.addEventListener(
                'seeked',
                function () {
                  review.currentTime = 0;
                },
                { once: true }
              );
              review.currentTime = 1e7;
            },
            { once: true }
          );
        }
        review.hidden = false;
      }

      function hideReview() {
        review.pause();
        review.hidden = true;
      }

      function canRetake() {
        return Boolean(item.retake && !retaken[item.id] && opts.video);
      }

      function release() {
        if (stream)
          stream.getTracks().forEach(function (track) {
            track.stop();
          });
        stream = null;
        screen.srcObject = null;
        screen.hidden = true;
      }

      function finished() {
        release();
        prompt.hidden = true;
        clock.hidden = true;
        again.hidden = true;
        status.textContent = recorded[item.id] ? T.doneWatch : T.done;
        showReview();
        // Done, and the retake left: record again, from the camera on. The
        // video sent stays the answer until a new one is uploaded.
        button.hidden = !canRetake();
        button.disabled = false;
        button.textContent = T.redo;
        button.onclick = function () {
          retaken[item.id] = true;
          turnOn();
        };
      }

      function upload(question, blob) {
        button.hidden = true;
        again.hidden = true;
        status.textContent = T.uploading;
        opts.video
          .upload(question, blob)
          .then(function (result) {
            values[item.id] = result.videoId;
            recorded[item.id] = blob;
            if (review.src) {
              URL.revokeObjectURL(review.src);
              review.removeAttribute('src');
              review.load();
            }
            delete pending[item.id];
            show(item.id, null);
            changed();
            finished();
          })
          .catch(function (err) {
            status.textContent = err.message;
            button.textContent = T.retry;
            button.disabled = false;
            button.hidden = false;
            button.onclick = function () {
              upload(question, blob);
            };
          });
      }

      function clockText(left) {
        return Math.floor(left / 60) + ':' + (left % 60 < 10 ? '0' : '') + (left % 60);
      }

      // The question, then the countdown to get ready, then the recording.
      function begin(question) {
        var timer = null;
        var recorder = null;
        // The form was drawn again (another language): let the camera go.
        function gone() {
          if (box.isConnected) return false;
          clearInterval(timer);
          if (recorder) {
            recorder.onstop = null;
            if (recorder.state !== 'inactive') recorder.stop();
          }
          release();
          return true;
        }
        again.hidden = !canRetake();
        again.disabled = false;
        again.onclick = function () {
          retaken[item.id] = true;
          clearInterval(timer);
          if (recorder) {
            recorder.onstop = null;
            if (recorder.state !== 'inactive') recorder.stop();
          }
          begin(question);
        };
        prompt.textContent = t(question.prompt);
        prompt.hidden = false;
        clock.hidden = false;
        status.textContent = '';
        if (!prepare) return record();
        var go = Date.now() + prepare * 1000;
        function wait() {
          if (gone()) return;
          var left = Math.max(0, Math.ceil((go - Date.now()) / 1000));
          clock.textContent = T.ready + left;
          if (!left) {
            clearInterval(timer);
            record();
          }
        }
        button.textContent = T.now;
        button.disabled = false;
        button.onclick = function () {
          clearInterval(timer);
          record();
        };
        wait();
        timer = setInterval(wait, 250);

        function record() {
          var type = [
            'video/webm;codecs=vp9,opus',
            'video/webm;codecs=vp8,opus',
            'video/webm',
            'video/mp4',
          ].filter(function (m) {
            return window.MediaRecorder.isTypeSupported(m);
          })[0];
          recorder = new window.MediaRecorder(stream, {
            mimeType: type,
            videoBitsPerSecond: 600000,
            audioBitsPerSecond: 64000,
          });
          var chunks = [];
          var end = Date.now() + question.seconds * 1000;
          recorder.ondataavailable = function (e) {
            if (e.data.size) chunks.push(e.data);
          };
          recorder.onstop = function () {
            clearInterval(timer);
            var blob = new window.Blob(chunks, { type: recorder.mimeType.split(';')[0] });
            release();
            clock.hidden = true;
            upload(question, blob);
          };
          function tick() {
            if (gone()) return;
            var left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
            clock.textContent = '● ' + clockText(left);
            if (!left && recorder.state !== 'inactive') recorder.stop();
          }
          button.textContent = T.stop;
          button.disabled = false;
          button.onclick = function () {
            button.disabled = true;
            again.hidden = true;
            if (recorder.state !== 'inactive') recorder.stop();
          };
          recorder.start(1000);
          tick();
          timer = setInterval(tick, 250);
        }
      }

      // Why the camera did not open, by the name of the browser's error.
      function reason(name) {
        if (name === 'NotAllowedError')
          return it
            ? 'Accesso negato: consenti camera e microfono dall’icona accanto all’indirizzo (e nelle impostazioni di privacy del computer), poi riprova.'
            : 'Access denied: allow camera and microphone from the icon next to the address (and in your computer’s privacy settings), then try again.';
        if (name === 'NotFoundError')
          return it
            ? 'Non trovo una camera o un microfono collegati.'
            : 'No camera or microphone was found.';
        if (name === 'NotReadableError' || name === 'AbortError')
          return it
            ? 'La camera o il microfono non partono: chiudi le altre app o schede che li usano, poi riprova.'
            : 'The camera or microphone does not start: close other apps or tabs using them, then try again.';
        return T.noCamera + ' (' + name + ')';
      }

      function turnOn() {
        hideReview();
        if (!navigator.mediaDevices || !window.MediaRecorder) {
          status.textContent = T.noSupport;
          return;
        }
        button.disabled = true;
        status.textContent = it
          ? 'Aspetto camera e microfono: se il browser lo chiede, consenti l’accesso.'
          : 'Waiting for camera and microphone: if the browser asks, allow access.';
        // The browser may never answer (a prompt left unseen, a camera that
        // hangs): say so instead of waiting for ever.
        var slow = setTimeout(function () {
          status.textContent = it
            ? 'Ancora nessuna risposta. Controlla l’icona accanto all’indirizzo e chiudi le altre app che usano la camera; se non cambia nulla, ricarica la pagina.'
            : 'Still no answer. Check the icon next to the address and close other apps using the camera; if nothing changes, reload the page.';
        }, 8000);
        navigator.mediaDevices
          .getUserMedia({
            video: { width: { ideal: 640 }, height: { ideal: 480 } },
            audio: true,
          })
          .then(function (media) {
            clearTimeout(slow);
            stream = media;
            screen.srcObject = media;
            screen.hidden = false;
            screen.play();
            status.textContent = '';
            button.textContent = retaken[item.id] && values[item.id] ? T.startAgain : T.start;
            button.hidden = false;
            button.disabled = false;
            button.onclick = function () {
              button.disabled = true;
              pending[item.id] = true;
              opts.video
                .start(item.id)
                .then(begin)
                .catch(function (err) {
                  delete pending[item.id];
                  status.textContent = err.message;
                  button.disabled = false;
                });
            };
          })
          .catch(function (err) {
            clearTimeout(slow);
            status.textContent = reason(err && err.name);
            button.disabled = false;
          });
      }

      status.textContent = T.intro;
      button.onclick = turnOn;
      if (!opts.video) button.disabled = true; // the editor's preview
      if (values[item.id]) finished();
      [prompt, screen, clock, status, review, button, again].forEach(function (el) {
        box.appendChild(el);
      });
      return { control: box, focus: button };
    }

    function build(item) {
      var el = buildItem(item);
      if (el) cards[item.id] = el;
      return el;
    }

    function buildItem(item) {
      if (item.type === 'info') {
        return h(
          'div',
          { class: 'fm-info' },
          item.label ? h('h3', null, t(item.label)) : null,
          item.help ? md(t(item.help)) : null
        );
      }
      var made;
      if (['short_text', 'long_text', 'email', 'url', 'number', 'date'].indexOf(item.type) !== -1)
        made = textField(item, item.type);
      else if (item.type === 'single' || item.type === 'multi') made = choiceField(item);
      else if (item.type === 'dropdown') made = dropdownField(item);
      else if (item.type === 'ranking') made = rankingField(item);
      else if (item.type === 'scale') made = scaleField(item);
      else if (item.type === 'yes_no') made = yesNoField(item);
      else if (item.type === 'consent') made = consentField(item);
      else if (item.type === 'video') made = videoField(item);
      else return null;
      var error = errorBox();
      var labelId = 'fm-label-' + item.id;
      var isGroup =
        made.control.getAttribute &&
        (made.control.getAttribute('role') || '').indexOf('group') !== -1;
      var head = made.labelInside
        ? null
        : h(
            // A group of buttons is named by aria-labelledby, not by a <label>.
            isGroup ? 'div' : 'label',
            { class: 'fm-label', id: labelId, for: isGroup ? null : 'fm-' + item.id },
            h('span', { class: 'fm-num', 'aria-hidden': 'true' }, numbers[item.id] || ''),
            h(
              'span',
              { class: 'fm-label-text' },
              t(item.label),
              item.required
                ? h(
                    'span',
                    { class: 'fm-required', title: S.requiredMark, 'aria-label': S.requiredMark },
                    ' *'
                  )
                : null
            )
          );
      var card = h(
        'div',
        { class: 'fm-question' + (made.labelInside ? ' is-consent' : ''), 'data-id': item.id },
        head,
        h(
          'div',
          { class: 'fm-q-body' },
          item.help && !made.labelInside ? md(t(item.help), 'fm-help') : null,
          made.control,
          item.help && made.labelInside ? md(t(item.help), 'fm-help') : null,
          error
        )
      );
      if (isGroup) made.control.setAttribute('aria-labelledby', labelId);
      fields[item.id] = { item: item, card: card, error: error, focus: made.focus };
      return card;
    }

    // ── Checks (to help; the server checks again) ─────────────────────────

    function check(item) {
      if (pending[item.id])
        return lang === 'it'
          ? 'Prima di andare avanti, termina la registrazione e aspetta che il video sia caricato.'
          : 'Before going on, finish recording and wait for the video to upload.';
      var v = values[item.id];
      var empty =
        v === undefined ||
        v === null ||
        v === '' ||
        v === false ||
        (Array.isArray(v) && !v.length) ||
        (typeof v === 'object' && v.selected && !v.selected.length && !(v.other && v.other.trim()));
      if (empty) return item.required ? (item.type === 'consent' ? S.consent : S.required) : null;
      var text = typeof v === 'string' ? v.trim() : '';
      if (item.type === 'email' && !M.isEmail(text)) return S.email;
      if (item.type === 'url' && !HTTPS.test(text)) return S.url;
      if (item.type === 'number') {
        var n = Number(String(v).replace(',', '.'));
        if (!isFinite(n)) return S.number;
        if (item.min !== undefined && n < item.min) return S.atLeast(item.min);
        if (item.max !== undefined && n > item.max) return S.atMost(item.max);
      }
      if (
        (item.type === 'short_text' || item.type === 'long_text') &&
        item.minLength &&
        text.length < item.minLength
      ) {
        return S.tooShort(item.minLength);
      }
      if (item.type === 'long_text' && item.maxWords && words(text) > item.maxWords) {
        return S.tooManyWords(item.maxWords);
      }
      if (item.type === 'ranking' && item.rankCount) {
        if (item.rankMode === 'atLeast' && v.length < item.rankCount)
          return S.rankAtLeast(item.rankCount);
        if (item.rankMode !== 'atLeast' && v.length !== item.rankCount)
          return S.rankExactly(item.rankCount);
      }
      if (item.type === 'multi' && item.maxChoices) {
        var count = v.selected.length + (v.other && v.other.trim() ? 1 : 0);
        if (count > item.maxChoices) return S.chooseAtMost(item.maxChoices);
      }
      return null;
    }

    function show(id, message) {
      var f = fields[id];
      if (!f) return;
      M.clear(f.error);
      if (message) f.error.appendChild(icon('alert'));
      f.error.appendChild(document.createTextNode(message || ''));
      f.error.hidden = !message;
      f.card.classList.toggle('has-error', Boolean(message));
    }

    function checkPage(index) {
      var firstBad = null;
      pages[index].items.forEach(function (item) {
        if (!fields[item.id] || !shown[item.id]) return;
        var message = check(item);
        show(item.id, message);
        if (message && !firstBad) firstBad = item.id;
      });
      return firstBad;
    }

    function pageOf(id) {
      for (var i = 0; i < pages.length; i++) {
        if (
          pages[i].items.some(function (it) {
            return it.id === id;
          })
        ) {
          return i;
        }
      }
      return 0;
    }

    function answersOut() {
      var out = {};
      schema.items.forEach(function (item) {
        if (!fields[item.id] || !shown[item.id] || values[item.id] === undefined) return;
        var v = values[item.id];
        if (item.type === 'number' && v !== '') v = Number(String(v).replace(',', '.'));
        out[item.id] = v;
      });
      return out;
    }

    // ── Pages ─────────────────────────────────────────────────────────────

    function partName(i) {
      return pages[i].section ? t(pages[i].section.label) : S.firstPart;
    }

    var honeypot = opts.preview
      ? null
      : h('input', {
          type: 'text',
          // A name that means nothing, and the marks password managers heed:
          // filled in for a person, their answer would be dropped as a bot's.
          name: 'fm_check',
          tabindex: '-1',
          autocomplete: 'off',
          'data-1p-ignore': true,
          'data-bwignore': 'true',
          'data-lpignore': 'true',
          'aria-hidden': 'true',
        });
    var formError = h('p', { class: 'fm-form-error', role: 'alert', hidden: true }, S.fix);
    var body = h('div', { class: 'fm-pages' });
    var progress = h(
      'div',
      { class: 'fm-progress', hidden: pages.length < 2 },
      h('div', { class: 'fm-progress-bar' }),
      h('span', { class: 'fm-progress-text' })
    );
    var back = h(
      'button',
      { type: 'button', class: 'fm-back' },
      icon('arrowLeft'),
      h('span', null, S.back)
    );
    var nextText = h('span');
    var next = h(
      'button',
      { type: 'submit', class: 'btn btn-primary fm-next' },
      nextText,
      icon('arrowRight')
    );
    var note =
      opts.preview || opts.draftKey
        ? h('span', { class: 'fm-draft' }, opts.preview ? S.previewNote : S.draftKept)
        : null;
    var nav = h('div', { class: 'fm-nav' }, back, note, next);
    var form = h(
      'form',
      { class: 'fm-form', novalidate: true },
      progress,
      body,
      formError,
      honeypot ? h('div', { class: 'fm-hp', 'aria-hidden': 'true' }, honeypot) : null,
      nav
    );

    var pageEls = pages.map(function (p, i) {
      var el = h(
        'section',
        { class: 'fm-page', hidden: i !== 0 },
        p.section || pages.length > 1
          ? h(
              'header',
              { class: 'fm-section' },
              pages.length > 1 ? h('p', { class: 'fm-part' }) : null,
              p.section ? h('h2', null, t(p.section.label)) : null,
              p.section && p.section.help ? md(t(p.section.help), 'fm-section-help') : null
            )
          : null,
        p.items.map(build)
      );
      body.appendChild(el);
      return el;
    });

    // A page whose section (or every question) is hidden is skipped.
    function pageShown(i) {
      var sec = pages[i].section;
      if (sec && !shown[sec.id]) return false;
      return (
        !pages[i].items.length ||
        pages[i].items.some(function (it) {
          return shown[it.id];
        })
      );
    }

    function shownPages() {
      var out = [];
      pages.forEach(function (p, i) {
        if (pageShown(i)) out.push(i);
      });
      return out;
    }

    // The nearest shown page in a direction (-1 / 1), or -1.
    function neighbour(dir) {
      for (var i = page + dir; i >= 0 && i < pages.length; i += dir) {
        if (pageShown(i)) return i;
      }
      return -1;
    }

    // The texts that depend on which pages are shown.
    function refreshNav() {
      var list = shownPages();
      var pos = Math.max(0, list.indexOf(page));
      var after = neighbour(1);
      back.hidden = neighbour(-1) === -1;
      nextText.textContent =
        after === -1
          ? S.send
          : pages[after].section
          ? S.nextTo(t(pages[after].section.label))
          : S.next;
      next.classList.toggle('is-send', after === -1);
      progress.hidden = list.length < 2;
      progress.querySelector('.fm-progress-bar').style.width =
        ((pos + 1) / list.length) * 100 + '%';
      progress.querySelector('.fm-progress-text').textContent =
        S.step(pos + 1, list.length) + ' · ' + partName(page);
      pageEls.forEach(function (el, i) {
        var part = el.querySelector('.fm-part');
        if (part) part.textContent = S.step(Math.max(0, list.indexOf(i)) + 1, list.length);
      });
    }

    // Hides what the answers so far say to hide, and renumbers the rest.
    function applyVisibility() {
      shown = visibleItems(schema, values);
      var n = 0;
      schema.items.forEach(function (item) {
        var card = cards[item.id];
        if (card) card.hidden = !shown[item.id];
        if (card && shown[item.id] && isQuestion(item) && item.type !== 'consent') {
          n++;
          var num = card.querySelector('.fm-num');
          if (num) num.textContent = n < 10 ? '0' + n : String(n);
        }
      });
      refreshNav();
      if (opts.onPage) opts.onPage(page);
    }

    function go(index) {
      page = Math.max(0, Math.min(pages.length - 1, index));
      opts.page = page;
      pageEls.forEach(function (el, i) {
        el.hidden = i !== page;
      });
      applyVisibility();
    }

    function toTop() {
      var top = root.getBoundingClientRect().top;
      if (top < 0) root.scrollIntoView({ behavior: 'smooth' });
    }

    function focusQuestion(id) {
      var f = fields[id];
      if (!f) return;
      f.card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (f.focus && f.focus.focus) f.focus.focus({ preventScroll: true });
    }

    back.addEventListener('click', function () {
      formError.hidden = true;
      go(neighbour(-1));
      toTop();
    });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      formError.hidden = true;
      // The editor's preview moves through the pages without the required
      // answers, to see the whole form; the public page always checks.
      var bad = opts.preview ? null : checkPage(page);
      if (bad) {
        focusQuestion(bad);
        return;
      }
      if (neighbour(1) !== -1) {
        go(neighbour(1));
        toTop();
        return;
      }
      // The last page: check everything, then send.
      for (var i = 0; i < pages.length && !opts.preview; i++) {
        if (!pageShown(i)) continue;
        var wrong = checkPage(i);
        if (wrong) {
          go(i);
          focusQuestion(wrong);
          formError.hidden = false;
          return;
        }
      }
      if (opts.preview) {
        done(schema.confirmation, true);
        return;
      }
      next.disabled = true;
      nextText.textContent = S.sending;
      Promise.resolve(opts.onSubmit(answersOut(), { website: honeypot ? honeypot.value : '' }))
        .then(function (result) {
          store(opts.draftKey, null);
          done((result && result.confirmation) || schema.confirmation, false);
        })
        .catch(function (err) {
          next.disabled = false;
          nextText.textContent = S.send;
          if (err && err.errors) {
            var first = null;
            Object.keys(err.errors).forEach(function (id) {
              show(id, err.errors[id]);
              if (!first) first = id;
            });
            if (first) {
              go(pageOf(first));
              focusQuestion(first);
            }
            formError.hidden = false;
          } else {
            formError.textContent = (err && err.message) || S.fix;
            formError.hidden = false;
          }
        });
    });

    function done(confirmation, isPreview) {
      M.clear(root);
      var own = confirmation && t(confirmation);
      root.appendChild(
        h(
          'div',
          { class: 'fm-done', tabindex: '-1' },
          icon('check', 'fm-done-icon'),
          // With the form's own closing message, the heading does not repeat its thanks.
          h('h2', null, own ? S.sentTitle : S.thanks),
          own ? md(own, 'fm-done-text') : h('p', { class: 'fm-done-text' }, S.sent),
          isPreview ? h('p', { class: 'fm-note' }, S.previewSent) : null,
          isPreview ? null : followUs(S),
          isPreview
            ? h(
                'button',
                {
                  type: 'button',
                  class: 'btn btn-outline',
                  onclick: function () {
                    opts.values = null;
                    opts.page = 0;
                    if (opts.restart) opts.restart();
                    else M.formRender(root, schema, opts);
                  },
                },
                S.again
              )
            : null
        )
      );
      if (opts.onDone) opts.onDone();
      toTop();
      root.firstChild.focus({ preventScroll: true });
    }

    M.clear(root);
    root.appendChild(form);
    go(opts.page || 0);
    return {
      lang: lang,
      // The parts in play, with their place in the form (hidden ones left out).
      get pages() {
        return shownPages().map(function (i) {
          return {
            index: i,
            label: partName(i),
            count: pages[i].items.filter(function (it) {
              return isQuestion(it) && shown[it.id];
            }).length,
          };
        });
      },
      goTo: function (index) {
        // Only back: the parts ahead are reached through their checks.
        if (index < page) {
          formError.hidden = true;
          go(index);
          toTop();
        }
      },
      setLang: function (code) {
        opts.lang = code;
        M.formRender(root, schema, opts);
      },
    };
  };

  // ── The page around it ──────────────────────────────────────────────────

  // The logo on top of the green panel, leading to the homepage (not in the
  // editor's preview, where leaving would lose the edits).
  function brand(preview, lang) {
    return h(
      preview ? 'span' : 'a',
      preview
        ? { class: 'fm-brand' }
        : { class: 'fm-brand', href: home(lang), 'aria-label': 'AI Safety for Italy: homepage' },
      h('img', { src: '/assets/img/ais4i-logo.svg', alt: '', width: 40, height: 40 }),
      h('span', null, 'AI Safety ', h('span', { class: 'fm-brand-accent' }, 'for Italy'))
    );
  }

  // The community's channels, after sending: on the public page only, whose
  // #fmFooter (form.njk) carries the links from src/data/site.js.
  function followUs(S) {
    var source = document.getElementById('fmFooter');
    if (!source) return null;
    var links = [
      ['instagram', 'Instagram'],
      ['linkedin', 'LinkedIn'],
    ]
      .map(function (pair) {
        var url = source.getAttribute('data-' + pair[0]);
        if (!url || !HTTPS.test(url)) return null;
        return h(
          'a',
          { class: 'fm-follow-link', href: url, target: '_blank', rel: 'noopener noreferrer' },
          icon(pair[0]),
          h('span', null, pair[1])
        );
      })
      .filter(Boolean);
    if (!links.length) return null;
    return h(
      'div',
      { class: 'fm-follow' },
      h('p', { class: 'fm-follow-title' }, h('strong', null, S.follow), ' ', S.followText),
      h('div', { class: 'fm-follow-links' }, links)
    );
  }

  // Every question of the form, to read before starting: a dialog that can
  // be printed. Only labels, help and options: a video question's prompt
  // stays hidden until the person starts it (videoField).
  function questionList(schema, S, t) {
    var list = h('div', { class: 'fm-qlist-body' });
    var n = 0;
    var section = null;
    var ol = null;
    function part(title) {
      if (title) list.appendChild(h('h3', { class: 'fm-qlist-part' }, title));
      ol = h('ol', { class: 'fm-qlist-items', start: String(n + 1) });
      list.appendChild(ol);
    }
    schema.items.forEach(function (item) {
      if (item.type === 'section') {
        section = item;
        part(t(item.label));
        return;
      }
      if (!isQuestion(item)) return;
      if (!ol) part(null);
      n += 1;
      var conditional = item.showIf || (section && section.showIf);
      var help = t(item.help);
      var options =
        item.options && item.options.length
          ? h(
              'ul',
              { class: 'fm-qlist-options', 'aria-label': S.optionsLabel },
              item.options.map(function (o) {
                return h('li', null, t(o.label));
              })
            )
          : null;
      ol.appendChild(
        h(
          'li',
          { class: 'fm-qlist-item' },
          h(
            'p',
            { class: 'fm-qlist-label' },
            t(item.label),
            item.required
              ? h(
                  'span',
                  { class: 'fm-required', title: S.requiredMark, 'aria-label': S.requiredMark },
                  ' *'
                )
              : null
          ),
          conditional ? h('p', { class: 'fm-qlist-if' }, S.onlyIf) : null,
          help ? md(help, 'fm-qlist-help') : null,
          options
        )
      );
    });

    var dialog = h(
      'dialog',
      { class: 'fm-qlist', 'aria-labelledby': 'fmQlistTitle' },
      h(
        'div',
        { class: 'fm-qlist-head' },
        h(
          'div',
          null,
          h('p', { class: 'fm-qlist-form' }, t(schema.title)),
          h('h2', { id: 'fmQlistTitle' }, S.listTitle)
        ),
        h(
          'div',
          { class: 'fm-qlist-actions' },
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-outline',
              onclick: function () {
                window.print();
              },
            },
            S.print
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-primary',
              onclick: function () {
                dialog.close();
              },
            },
            S.close
          )
        )
      ),
      h('p', { class: 'fm-qlist-note' }, S.listNote),
      list
    );
    // A click on the backdrop closes it, as Escape does.
    dialog.addEventListener('click', function (e) {
      if (e.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', function () {
      document.body.classList.remove('fm-printing-list');
      dialog.remove();
    });
    document.body.appendChild(dialog);
    // While it is open, printing prints the list alone (meet.css, @media print).
    document.body.classList.add('fm-printing-list');
    dialog.showModal();
  }

  function home(lang) {
    return lang === 'it' ? '/it/' : '/';
  }

  // The site's footer line, at the bottom of the form's column, on the
  // public page only (form.njk's #fmFooter; the editor's preview has none).
  function footer(lang) {
    var source = document.getElementById('fmFooter');
    if (!source) return null;
    return h(
      'footer',
      { class: 'fm-foot' },
      h(
        'span',
        null,
        source.getAttribute('data-copy-' + lang) || source.getAttribute('data-copy-it')
      ),
      h(
        'span',
        { class: 'footer-flag', 'aria-hidden': 'true' },
        h('i', null),
        h('i', null),
        h('i', null)
      )
    );
  }

  /** Words in a text, as the server counts them (server/forms/schema.js). */
  function words(text) {
    return (String(text).match(/\S+/g) || []).length;
  }

  function frame(root, aside, main, lang) {
    M.clear(root);
    root.classList.add('fm-root');
    root.appendChild(
      h(
        'div',
        { class: 'fm-shell' },
        h('aside', { class: 'fm-aside' }, h('div', { class: 'fm-aside-inner' }, aside)),
        h('div', { class: 'fm-body' }, h('div', { class: 'fm-main' }, main), footer(lang))
      )
    );
  }

  M.formPage = function (root, schema, opts) {
    opts = opts || {};
    var lang = pickLang(schema, opts.lang);
    var S = STRINGS[lang] || STRINGS.it;
    var t = texter(schema, lang);
    // The questions the answers so far bring into play: drawSteps() counts
    // them again on every change, as "show only if" adds or hides some.
    var total = h('span', null, S.questions(schema.items.filter(isQuestion).length));

    var langToggle = null;
    if (schema.languages.length > 1) {
      langToggle = h('div', { class: 'lang-toggle', role: 'group', 'aria-label': S.language });
      [
        ['it', 'Italiano'],
        ['en', 'English'],
      ].forEach(function (pair) {
        if (schema.languages.indexOf(pair[0]) === -1) return;
        langToggle.appendChild(
          h(
            'button',
            {
              type: 'button',
              lang: pair[0],
              title: pair[1],
              'aria-pressed': String(pair[0] === lang),
              onclick: function () {
                if (pair[0] === lang) return;
                opts.lang = pair[0];
                if (opts.onLang) opts.onLang(pair[0]);
                M.formPage(root, schema, opts);
              },
            },
            pair[0].toUpperCase()
          )
        );
      });
    }

    var closes = null;
    if (opts.closesAt) {
      closes = h(
        'p',
        { class: 'fm-closes' },
        icon('clock'),
        h(
          'span',
          null,
          S.closesOn +
            new Date(opts.closesAt).toLocaleString(lang === 'it' ? 'it-IT' : 'en-GB', {
              day: 'numeric',
              month: 'long',
              hour: '2-digit',
              minute: '2-digit',
            })
        )
      );
    }

    var steps = h('ol', { class: 'fm-steps', 'aria-label': S.parts });
    var view = h('div', { class: 'fm-view' });
    var intro = t(schema.description);
    frame(
      root,
      [
        opts.eyebrow ? h('p', { class: 'fm-eyebrow' }, opts.eyebrow) : brand(opts.preview, lang),
        h('h1', { class: 'fm-title' }, t(schema.title)),
        intro ? md(intro, 'fm-intro') : null,
        h('p', { class: 'fm-meta' }, total, closes),
        h(
          'button',
          {
            type: 'button',
            class: 'fm-qlist-open',
            onclick: function () {
              questionList(schema, S, t);
            },
          },
          icon('list'),
          h('span', null, S.allQuestions)
        ),
        steps,
      ],
      [langToggle ? h('div', { class: 'fm-topline' }, langToggle) : null, view],
      lang
    );

    var current = opts.page || 0;
    var finished = false;
    var form = null;
    function drawSteps() {
      if (!form) return;
      total.textContent = S.questions(
        form.pages.reduce(function (n, p) {
          return n + p.count;
        }, 0)
      );
      M.clear(steps);
      steps.hidden = form.pages.length < 2;
      form.pages.forEach(function (p) {
        var i = p.index;
        var state = finished || i < current ? 'done' : i === current ? 'now' : 'next';
        var label = h(
          'span',
          { class: 'fm-step-name' },
          h('span', { class: 'fm-step-num' }, roman(i + 1)),
          h('span', null, p.label)
        );
        var end =
          state === 'done'
            ? icon('check', 'fm-step-done')
            : h(
                'span',
                { class: 'fm-step-end' },
                state === 'now' ? S.current : S.questions(p.count)
              );
        steps.appendChild(
          h(
            'li',
            { class: 'fm-step is-' + state, 'aria-current': state === 'now' ? 'step' : null },
            state === 'done' && !finished
              ? h(
                  'button',
                  {
                    type: 'button',
                    class: 'fm-step-row fm-step-link',
                    'aria-label': S.goBack(p.label),
                    onclick: function () {
                      form.goTo(i);
                    },
                  },
                  label,
                  end
                )
              : h('div', { class: 'fm-step-row' }, label, end)
          )
        );
      });
    }

    form = M.formRender(
      view,
      schema,
      Object.assign(opts, {
        lang: lang,
        onPage: function (i) {
          current = i;
          drawSteps();
        },
        onDone: function () {
          finished = true;
          drawSteps();
        },
        restart: function () {
          M.formPage(root, schema, opts);
        },
      })
    );
    drawSteps();
    return form;
  };

  M.formNotice = function (root, title, text, lang, rich) {
    frame(
      root,
      [brand(false, lang), h('h1', { class: 'fm-title' }, title)],
      h(
        'div',
        { class: 'fm-notice' },
        icon('alert', 'fm-notice-icon'),
        rich ? md(rich) : h('p', null, text),
        h(
          'a',
          { class: 'btn btn-outline', href: home(lang) },
          lang === 'en' ? 'Go to the site' : 'Vai al sito'
        )
      ),
      lang
    );
  };

  M.formStrings = STRINGS;
})();
