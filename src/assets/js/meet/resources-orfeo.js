/* ORFEO, drawn (server/orfeo.js): a project's GPU budget in euros, what it
 * buys on each GPU, and the guide from no account to the first job. Used by
 * resources-view.js (/mentee/ and the direttivo's preview) and by
 * resources-board.js. Exposed as Meet.orfeo. */
(function () {
  'use strict';
  var M = window.Meet;
  var h = M.h;

  var LOGIN = '195.14.102.215';
  var HELPDESK = 'orfeo.helpdesk@areasciencepark.it';
  var LEVELS = {
    idle: { label: 'Not used', cls: 'is-off' },
    ok: { label: 'Within budget', cls: 'is-ok' },
    warn: { label: 'Close to the budget', cls: 'is-wait' },
    risk: { label: 'Jobs may go over', cls: 'is-board' },
    over: { label: 'Over the budget', cls: 'is-no' },
    unapproved: { label: 'No budget approved', cls: 'is-no' },
  };

  function money(c) {
    return M.resources.money(c);
  }

  function hours(n) {
    var r = n >= 100 ? Math.round(n) : Math.round(n * 10) / 10;
    return r.toLocaleString('en-GB') + ' h';
  }

  function levelPill(level) {
    var l = LEVELS[level] || { label: level, cls: '' };
    return h('span', { class: 'rs-pill ' + l.cls }, l.label);
  }

  function short(label) {
    return String(label).replace(/ \d+ GB$/, '');
  }

  /**
   * What `cents` buys on each GPU, as a row of figures: one pool, spent on
   * any of them or a mix.
   */
  function forecast(conf, cents, opts) {
    opts = opts || {};
    return h(
      'div',
      { class: 'or-buys' + (opts.compact ? ' is-compact' : '') },
      (conf.gpus || []).map(function (g) {
        var price = conf.prices[g.key] || 0;
        return h(
          'div',
          { class: 'or-buys-item' },
          h('strong', null, price ? hours(cents / price) : '—'),
          h('span', null, short(g.label))
        );
      })
    );
  }

  /** A project's budget, for the direttivo: the bar, the GPUs used, the jobs. */
  function usage(conf, u) {
    var box = h('div', { class: 'or-usage' });
    if (!u || (!u.approvedCents && !u.usedCents && !u.askedCents)) {
      box.appendChild(
        h('p', { class: 'rs-muted' }, 'No Compute Cluster budget asked for or used yet.')
      );
      return box;
    }
    var scale = Math.max(u.approvedCents, u.usedCents + u.reservedCents, 1);
    var pct = function (n) {
      return Math.min(100, (n / scale) * 100).toFixed(1) + '%';
    };
    var spent = (conf.gpus || [])
      .filter(function (g) {
        return u.kinds[g.key] && u.kinds[g.key].used > 0;
      })
      .map(function (g) {
        return hours(u.kinds[g.key].used) + ' ' + short(g.label);
      });
    // CPU-only jobs, while CPU time is counted: their core-hours and their cost.
    if (conf.cpuPrice > 0 && u.cpu && u.cpu.used > 0)
      spent.push(hours(u.cpu.used) + ' CPU core (' + money(u.cpu.usedCents) + ')');
    box.appendChild(
      h(
        'div',
        { class: 'or-kind-head' },
        h('strong', null, money(u.usedCents) + ' of ' + money(u.approvedCents)),
        h(
          'span',
          { class: 'rs-muted' },
          [
            spent.length ? spent.join(', ') : null,
            u.reservedCents ? money(u.reservedCents) + ' booked by jobs' : null,
            u.askedCents ? money(u.askedCents) + ' asked' : null,
          ]
            .filter(Boolean)
            .join(' · ')
        ),
        levelPill(u.level)
      )
    );
    box.appendChild(
      h(
        'div',
        { class: 'rs-bar', role: 'img', 'aria-label': money(u.usedCents) + ' used' },
        u.usedCents
          ? h('span', {
              class: 'rs-bar-part ' + (u.usedCents > u.approvedCents ? 'or-over' : 'is-paid'),
              style: 'width:' + pct(u.usedCents),
            })
          : null,
        u.reservedCents
          ? h('span', { class: 'rs-bar-part is-wait', style: 'width:' + pct(u.reservedCents) })
          : null
      )
    );
    if (u.running || u.pending || u.undeclared) {
      var bits = [];
      if (u.running) bits.push(u.running + ' running');
      if (u.pending) bits.push(u.pending + ' waiting');
      box.appendChild(
        h(
          'p',
          { class: 'rs-muted' },
          bits.length ? 'Jobs now: ' + bits.join(', ') + '. ' : '',
          u.undeclared
            ? h(
                'span',
                { class: 'or-warn' },
                u.undeclared +
                  (conf.cpuPrice > 0 ? ' job' : ' GPU job') +
                  (u.undeclared > 1 ? 's' : '') +
                  ' without the checker.'
              )
            : null
        )
      );
    }
    return box;
  }

  /**
   * A block to paste. Shell commands get a prompt in the margin (not copied);
   * a file (opts.file) is shown as it is.
   */
  function code(text, label, opts) {
    var file = opts && opts.file;
    var lines = text.split('\n').map(function (line) {
      var command = !file && line && !/^\s*#/.test(line);
      var comment = line.match(/(\s+#.*)$/);
      return h(
        'span',
        { class: 'or-line' + (command ? ' is-cmd' : '') },
        comment && !file
          ? [line.slice(0, comment.index), h('span', { class: 'or-comment' }, comment[1])]
          : line
      );
    });
    var pre = h('pre', { class: 'or-code' + (file ? ' is-file' : '') }, h('code', null, lines));
    var copy = h(
      'button',
      { type: 'button', class: 'or-copy', 'aria-label': 'Copy' + (label ? ' ' + label : '') },
      'Copy'
    );
    copy.addEventListener('click', function () {
      navigator.clipboard.writeText(text).then(function () {
        copy.textContent = 'Copied';
        setTimeout(function () {
          copy.textContent = 'Copy';
        }, 1500);
      });
    });
    return h('div', { class: 'or-code-wrap' }, pre, copy);
  }

  function installCommand(token) {
    return (
      'curl -fsSL ' +
      location.origin +
      '/orfeo/install.sh | AIS4I_ORFEO_TOKEN=' +
      token +
      ' AIS4I_ORFEO_SITE=' +
      location.origin +
      ' bash'
    );
  }

  function ticketLink(conf) {
    return h(
      'a',
      { href: conf.supportUrl, target: '_blank', rel: 'noopener noreferrer' },
      '#technical-support'
    );
  }

  /** "write to … or open a ticket in …", as links and text. */
  function contactLinks(conf) {
    var bits = [];
    if (conf.contactEmail) {
      bits.push(
        h(
          'a',
          { href: 'mailto:' + conf.contactEmail + '?subject=Compute%20Cluster' },
          conf.contactEmail
        )
      );
    }
    if (conf.contactDiscord) {
      if (bits.length) bits.push(conf.supportUrl ? ', ' : ' or ');
      bits.push(h('strong', null, '@' + conf.contactDiscord), ' on Discord');
    }
    if (conf.supportUrl) {
      bits.push(bits.length ? ', or open a ticket in ' : 'open a ticket in ');
      bits.push(ticketLink(conf), ' on our Discord');
    }
    if (!bits.length) bits.push('the direttivo on Discord');
    return bits;
  }

  /** Who to ask: ORFEO for the account only, us for everything else. */
  function contact(conf) {
    return h(
      'aside',
      { class: 'or-contact', role: 'note' },
      h('h4', null, 'Stuck?'),
      h(
        'p',
        null,
        'Errors, quotas, a job that will not start, a question about your budget: ',
        contactLinks(conf),
        '.'
      ),
      h(
        'p',
        { class: 'or-contact-rule' },
        'Write to the ORFEO helpdesk only to ask for your account. For anything else ask us: we speak to them for the whole programme.'
      )
    );
  }

  /** A link to a page of the guide, on /mentee/ (#guide/<page>). */
  function guideLink(slug, text) {
    return h('a', { href: '/mentee/#guide/' + slug }, text);
  }

  /**
   * One step. state: done, now (open), later (closed to its title and `hint`;
   * a click opens it).
   */
  function step(n, state, title, hint, body, page) {
    var item = h('li', { class: 'or-step is-' + state + (state === 'now' ? ' is-open' : '') });
    var id = 'or-step-' + n + '-' + Math.random().toString(36).slice(2, 7);
    var panel = h(
      'div',
      { class: 'or-step-panel', id: id },
      body,
      page ? h('p', { class: 'or-step-more' }, guideLink(page.slug, page.text)) : null
    );
    var head = h(
      'button',
      {
        type: 'button',
        class: 'or-step-head',
        'aria-expanded': state === 'now' ? 'true' : 'false',
        'aria-controls': id,
      },
      h(
        'span',
        { class: 'or-step-dot', 'aria-hidden': 'true' },
        state === 'done' ? '✓' : String(n)
      ),
      h('span', { class: 'or-step-title' }, title),
      hint ? h('span', { class: 'or-step-hint' }, hint) : null
    );
    head.addEventListener('click', function () {
      var open = !item.classList.contains('is-open');
      item.classList.toggle('is-open', open);
      head.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    item.appendChild(head);
    item.appendChild(panel);
    return item;
  }

  function accountMail(conf, project) {
    return (
      'Dear ORFEO helpdesk,\n\n' +
      'I am a mentee of the AI Safety for Italy mentorship programme' +
      (project ? ', project “' + project + '”' : '') +
      ', and I would like an ORFEO account' +
      (conf.account ? ' in the Slurm account “' + conf.account + '”' : '') +
      '.\n\n' +
      'Name and surname: \n' +
      'University or institution: \n\n' +
      'My public SSH key:\n<paste here the line printed by cat ~/.ssh/id_ed25519.pub>\n\n' +
      'Thank you,\n'
    );
  }

  /**
   * From no account to the first job. ctx: { mine (server: account,
   * hasToken), email (the association email service, with mine), token (just
   * made), act ({ token(), askEmail(serviceId) }, mentees only), project }.
   */
  function steps(conf, ctx) {
    ctx = ctx || {};
    var act = ctx.act || null;
    var linked = Boolean(ctx.mine && ctx.mine.account);
    var email = ctx.email;
    var emailState = email && email.mine ? email.mine.status : null;
    var hasEmail = emailState === 'done' || linked;

    // 1. The association's address.
    var first = [
      h(
        'p',
        null,
        'ORFEO, the cluster behind it, gives accounts to people writing from an institution’s address. Yours is an AI Safety for Italy one: we create it for you.'
      ),
    ];
    if (emailState === 'done') {
      first.push(
        h(
          'p',
          { class: 'or-ok' },
          'Ready. ',
          email.mine.note
            ? h('span', null, email.mine.note)
            : 'We wrote you the address and how to sign in.'
        )
      );
    } else if (emailState === 'pending' || emailState === 'mentor') {
      first.push(
        h(
          'p',
          null,
          h('span', { class: 'rs-pill is-wait' }, 'Asked'),
          ' We write to you on Discord when it is ready.'
        )
      );
    } else if (act && email && act.askEmail) {
      var ask = h(
        'button',
        { type: 'button', class: 'btn btn-primary btn-sm' },
        'Request my address'
      );
      ask.addEventListener('click', function () {
        ask.disabled = true;
        act.askEmail(email.id).catch(function () {
          ask.disabled = false;
        });
      });
      first.push(h('div', { class: 'or-step-acts' }, ask));
      if (emailState === 'declined')
        first.push(h('p', { class: 'rs-muted' }, 'Your last request was declined: ask us why.'));
    } else {
      first.push(h('p', { class: 'rs-muted' }, 'The mentee asks for it here, with one click.'));
    }

    // 2. ORFEO, directly.
    var mail = accountMail(conf, ctx.project);
    var second = [
      h(
        'p',
        null,
        'You need an SSH key: it is how you log in. Make one on your computer if you have none, and print the public half:'
      ),
      code('ssh-keygen -t ed25519\ncat ~/.ssh/id_ed25519.pub', 'the key commands'),
      h(
        'p',
        null,
        'Then, from your AI Safety for Italy address, write to ',
        h('a', { href: 'mailto:' + HELPDESK }, HELPDESK),
        ' with the subject ',
        h('em', null, 'user creation'),
        ' followed by your name. Paste the key into the message:'
      ),
      code(mail, 'the message', { file: true }),
      h(
        'div',
        { class: 'or-step-acts' },
        h(
          'a',
          {
            class: 'btn btn-outline btn-sm',
            href:
              'mailto:' +
              HELPDESK +
              '?subject=' +
              encodeURIComponent('user creation <Name Surname>') +
              '&body=' +
              encodeURIComponent(mail),
          },
          'Open it in my mail app'
        )
      ),
      h(
        'p',
        { class: 'rs-muted' },
        'The helpdesk answers with your username, usually within a few days. Never send the private key (the file without .pub).'
      ),
    ];

    // 3. The checker, which tells us who you are.
    var third = [
      h(
        'p',
        null,
        'Log in with ',
        h('code', null, 'ssh <username>@' + LOGIN),
        ' and paste one command. It installs ',
        h('code', null, 'ais4i-orfeo'),
        ', which tells you before each GPU job what it costs and whether your budget covers it, and tells us your cluster username: nothing to send us.'
      ),
    ];
    if (ctx.token) {
      third.push(code(installCommand(ctx.token), 'the install command'));
      third.push(
        h(
          'p',
          { class: 'rs-muted' },
          'Shown only now: it holds your personal token. Lost it? Make a new one here; the old one stops working.'
        )
      );
    } else if (act && act.token) {
      var get = h(
        'button',
        { type: 'button', class: 'btn btn-primary btn-sm' },
        linked || (ctx.mine && ctx.mine.hasToken)
          ? 'Make a new install command'
          : 'Show the install command'
      );
      get.addEventListener('click', function () {
        get.disabled = true;
        act.token().catch(function () {
          get.disabled = false;
        });
      });
      third.push(h('div', { class: 'or-step-acts' }, get));
    }
    if (linked) {
      third.push(
        h(
          'p',
          { class: 'or-ok' },
          'Installed: we count the jobs of ',
          h('code', null, ctx.mine.account.username),
          ' (ids, GPUs and times only, never names or files).'
        )
      );
    }

    // 4. Jobs.
    var fourth = [
      h('p', null, 'Submit GPU jobs through the checker instead of plain sbatch:'),
      code(
        'ais4i-orfeo status          # budget left, and what it buys\n' +
          'ais4i-orfeo check job.sh    # what this job would cost\n' +
          'ais4i-orfeo sbatch job.sh   # check, then submit',
        'the commands'
      ),
      h(
        'details',
        { class: 'or-more' },
        h('summary', null, 'An example job script'),
        code(
          '#!/bin/bash\n' +
            '#SBATCH -A ' +
            (conf.account || 'ais4i') +
            '\n' +
            '#SBATCH -p H100          # GPU = V100, DGX = A100, H100 = H100\n' +
            '#SBATCH --gpus=1\n' +
            '#SBATCH -c 8\n' +
            '#SBATCH --mem=64G\n' +
            '#SBATCH -t 04:00:00      # what you need, not the maximum\n' +
            '#SBATCH -o logs/%j.out\n\n' +
            'source ~/.bashrc\n' +
            'conda activate myenv\n' +
            'python train.py',
          'the example',
          { file: true }
        ),
        h(
          'p',
          { class: 'rs-muted' },
          'Try it first for 10 minutes with -q debug -t 00:10:00. squeue --me lists your jobs, scancel <id> stops one.'
        )
      ),
    ];

    return h(
      'ol',
      { class: 'or-steps' },
      step(
        1,
        hasEmail ? 'done' : 'now',
        'Get an AI Safety for Italy address',
        hasEmail
          ? 'You have it'
          : emailState === 'pending' || emailState === 'mentor'
          ? 'Asked'
          : 'We create it',
        first,
        { slug: 'account', text: 'Why an association address' }
      ),
      step(
        2,
        linked ? 'done' : hasEmail ? 'now' : 'later',
        'Ask ORFEO for your account',
        linked ? 'You have it' : 'An email from that address',
        second,
        { slug: 'account', text: 'Getting an account, step by step' }
      ),
      step(
        3,
        linked ? 'done' : hasEmail ? 'next' : 'later',
        'Install the checker',
        linked ? 'As ' + ctx.mine.account.username : 'One command on ORFEO',
        third,
        { slug: 'checker', text: 'What the checker does, and what we see' }
      ),
      step(4, linked ? 'now' : 'later', 'Run your jobs', 'ais4i-orfeo sbatch, not sbatch', fourth, {
        slug: 'first-job',
        text: 'Your first job, with an example script',
      })
    );
  }

  /** The guide's pages worth a look from the tab. */
  function guideIndex() {
    var pages = [
      ['what-it-is', 'What the Compute Cluster is'],
      ['gpus-and-prices', 'GPUs and prices'],
      ['budget', 'Budget and limits'],
      ['rules', 'Rules on the cluster'],
      ['help', 'Getting help'],
    ];
    return h(
      'nav',
      { class: 'or-ref', 'aria-label': 'The guide' },
      h('h4', null, 'In the guide'),
      h(
        'ul',
        { class: 'or-guide-links' },
        pages.map(function (p) {
          return h('li', null, guideLink(p[0], p[1]));
        })
      )
    );
  }

  /**
   * The ORFEO tab of a project. opts: { usage (the project's), mine, email,
   * token, act, project (its title) }: act only for the project's mentee.
   */
  function panel(conf, opts) {
    opts = opts || {};
    var u = opts.usage;
    var free = u ? u.freeCents : 0;
    var top = h(
      'div',
      { class: 'or-intro' },
      h(
        'div',
        { class: 'or-intro-text' },
        h('h3', null, opts.project ? opts.project : 'The Compute Cluster'),
        h(
          'p',
          null,
          'GPUs for what does not fit on a laptop or in Colab: training, fine-tuning, large evaluations. It is ORFEO, the cluster of Area Science Park in Trieste: you log in over SSH and run your code as jobs. ',
          guideLink('what-it-is', 'How it works')
        )
      ),
      u && u.approvedCents
        ? h(
            'div',
            { class: 'or-intro-buys' },
            h('p', null, 'Your ', h('strong', null, money(free)), ' free buys about'),
            forecast(conf, free),
            h('p', { class: 'rs-muted' }, 'One budget: use it on any GPU, or a mix.')
          )
        : null
    );
    return h(
      'div',
      { class: 'or-tab' },
      top,
      h(
        'div',
        { class: 'or-guide-grid' },
        h(
          'div',
          { class: 'or-guide-main' },
          h('h3', null, 'From zero to your first job'),
          steps(conf, opts)
        ),
        h('div', { class: 'or-guide-side' }, guideIndex(), contact(conf))
      )
    );
  }

  /** The guide alone, as the direttivo previews it. */
  function guide(conf) {
    return h(
      'div',
      { class: 'or-guide-grid' },
      h('div', { class: 'or-guide-main' }, steps(conf, {})),
      h('div', { class: 'or-guide-side' }, guideIndex(), contact(conf))
    );
  }

  M.orfeo = {
    LEVELS: LEVELS,
    hours: hours,
    short: short,
    levelPill: levelPill,
    forecast: forecast,
    usage: usage,
    panel: panel,
    guide: guide,
    code: code,
    installCommand: installCommand,
  };
})();
