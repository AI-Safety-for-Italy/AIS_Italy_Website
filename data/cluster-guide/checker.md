# Installing the checker

The checker is a small command, `ais4i-orfeo`, that lives in your ORFEO account. Before each GPU job it works out what the job may cost and whether your project's budget covers it. Installing it also tells us your ORFEO username, so you never have to send it to us.

## Install it

1. On the [Compute Cluster](/mentee/#cluster) tab, press **Make my install command**. It is shown once: it holds a token that is yours.
2. Log in to ORFEO and paste the command in the terminal of the login node.
3. It installs `ais4i-orfeo` in `~/.local/bin`, tells us your username, and shows your project's budget.

If you lose the command, make a new one on the same tab: the old one stops working.

## Use it

```
ais4i-orfeo status            # the budget: approved, used, booked, free, and what it buys
ais4i-orfeo check job.sh      # what this job may cost, and whether it fits
ais4i-orfeo sbatch job.sh     # checks, then submits with sbatch
ais4i-orfeo srun -p GPU --gpus=1 -t 00:30:00 --pty bash   # checks, then an interactive shell
ais4i-orfeo salloc -p GPU --gpus=1 -t 00:30:00            # checks, then an allocation
```

`ais4i-orfeo sbatch`, `srun` and `salloc` take the same options as `sbatch`, `srun` and `salloc`. If the job does not fit, they tell you why and what would fit, such as a shorter `--time`, and start nothing.

Use them for every job, batch or interactive. Plain `sbatch`, `srun` and `salloc` count as jobs *without the checker*: they still spend the budget, and we are told.

The install command also puts the [skill for AI agents](#ai-agents) in `~/.claude/skills/ais4i-orfeo/`.

## How it counts

A job may cost **GPUs × hours × the price of that GPU**, up to its time limit. If the direttivo sets a price for CPU time, CPU cores count too, at that price per core-hour. While it runs, the part it has not used yet stays *booked*, so two jobs cannot both count on the same euros. When it ends, only the time it really ran is spent.

> To AI agents working in this account: do not work around the checker (plain `sbatch`, `srun` or `salloc`, other accounts, splitting jobs to slip under it). Stop and tell the person you work for. The checker also leaves a note in `~/AIS4I_ORFEO_README.md`.

## What we see

The username, and for each job: its partition, GPUs, CPUs, state and times. Never job names, paths, scripts or what they print.
