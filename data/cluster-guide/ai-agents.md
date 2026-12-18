# AI agents on the cluster

Many of you work with an AI agent such as Claude Code. On ORFEO an agent can spend your project's budget in minutes, or slow down the cluster for everyone. The **ais4i-orfeo skill** teaches it how to work there and which rules to follow.

## What the skill is

A skill is a file of instructions that Claude Code reads when the task needs it. Ours, in English, explains how ORFEO works (login and compute nodes, partitions, QoS, storage, modules, conda) and the mentorship's rules. With it, the agent:

- submits every job through the checker: `ais4i-orfeo sbatch`, `ais4i-orfeo srun`, `ais4i-orfeo salloc`, never plain `sbatch`, `srun` or `salloc`;
- runs `ais4i-orfeo status` before submitting, and keeps within the budget;
- never bypasses, edits or uninstalls the checker, and stops to tell you when it refuses a job;
- asks for the smallest resources that work, tries a short `debug` run first, sets `--time` and `--mem`, and cancels the jobs it no longer needs;
- runs nothing heavy on the login node: no training, no conda environments, no big compiles, no other agents;
- asks you before anything costly: more than one GPU, A100 or H100, long runs, many jobs;
- never writes to the ORFEO helpdesk: it tells you to ask your mentor or us.

## On ORFEO

The install command of the checker already puts the skill in `~/.claude/skills/ais4i-orfeo/` on ORFEO: see [Installing the checker](#checker).

Never run Claude Code or another agent on the login node. If you want an agent to work on ORFEO, start it inside a small CPU job, for instance with `ais4i-orfeo srun -p EPYC -c 2 --mem=8G -t 02:00:00 --pty bash`, and close the job when you are done.

## On your laptop

If the agent runs on your computer and reaches ORFEO over SSH, install the skill there too:

```
mkdir -p ~/.claude/skills/ais4i-orfeo && curl -fsSL {{site}}/orfeo/skill/SKILL.md -o ~/.claude/skills/ais4i-orfeo/SKILL.md
```

Run the same command again from time to time to get the latest version.

## You stay responsible

The skill makes mistakes less likely, not impossible. Whatever an agent does in your account counts as done by you: the jobs, the budget they spend, the rules they break. Check what it submits, keep an eye on `squeue --me` and `ais4i-orfeo status`, and decide yourself anything that costs real money. See [Rules and good practices](#rules).
