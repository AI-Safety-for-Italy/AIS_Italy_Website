# Rules and good practices

ORFEO is shared by researchers of Area Science Park and the projects it hosts. These are its rules, and ours. They hold for you and for any AI agent that works in your account.

## Never run anything heavy on the login node

When you log in, you are on the *login node*: one machine shared by everyone on ORFEO. It is for editing files, moving data and submitting jobs. Nothing else.

Never run on the login node:

- training, fine-tuning, inference or evaluations, even short ones;
- notebooks (Jupyter) and anything that uses a GPU;
- `conda create`, `conda install` or large `pip install`;
- big compilations;
- Claude Code, Codex or any other AI agent;
- any script that runs for more than a minute or uses many cores or much memory.

Put all of it in a job: a batch job with `ais4i-orfeo sbatch`, or an interactive one with `ais4i-orfeo srun` (see [Your first job](#first-job)). An AI agent that works on ORFEO must itself run inside a small CPU job: see [AI agents on the cluster](#ai-agents).

> A heavy process on the login node slows down every user of ORFEO, and ORFEO may close the account that runs it.

## Use jobs well

- **Go through the checker**, always: `ais4i-orfeo sbatch`, `ais4i-orfeo srun`, `ais4i-orfeo salloc`. Plain `sbatch`, `srun` and `salloc` count as jobs without the checker.
- **Test small first.** Use the `debug` QoS for quick tests: `ais4i-orfeo sbatch -q debug -t 00:10:00 job.sh`. It starts sooner and lasts at most 15 minutes.
- **Ask for what you need.** One GPU unless your code uses more, the cheapest GPU that fits, a `--time` close to what the job needs. Always set `--mem`.
- **Release what you do not use.** `scancel` the jobs you no longer need, pending ones too. Close an interactive shell as soon as you are done: it spends the budget for as long as it is open.
- **Do not flood the queue.** Many jobs at once, or job arrays, only after you have tested one, and with your mentor's agreement.

## Budget etiquette

- Run `ais4i-orfeo status` before a big run, and keep within what it says is free.
- The budget is the project's, not yours: agree within the project on how to use it.
- If the checker says a job does not fit, do not work around it. Ask for more budget on the [Resources](/mentee/#resources) tab, or make the job smaller for real.
- If you went over, stop and tell your mentor and us. See [Budget and limits](#budget).

## ORFEO's rules

- **Never change file dates to dodge the scratch clean-up.** It ends the account.
- **Large downloads** (datasets, model weights) are monitored. Keep them modest, and prefer the evening and night, 18:00–06:00 UTC.
- The helpdesk never asks for your password or private key. Never send them to anyone.

## The mentorship's rules

- Ask the ORFEO helpdesk only for your account. For anything else, ask us: see [Getting help](#help).
- Everyone on the cluster can see job names and commands: keep them neutral, and keep secrets (API keys, tokens) out of them. Put keys in files only you can read: `chmod 600`.
- Your account is yours alone: do not share it, nor run other people's work on it.
- You are responsible for what AI agents do in your account, budget included.
- When the mentorship ends, copy what you want to keep: the account may be closed.
