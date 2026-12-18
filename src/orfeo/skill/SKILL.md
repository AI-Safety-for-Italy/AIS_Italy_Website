---
name: ais4i-orfeo
description: How to work on ORFEO, the HPC cluster of Area Science Park (Trieste), for a project of the AI Safety for Italy mentorship, and the rules that come with it. Use whenever the work touches ORFEO, Slurm or the cluster - sbatch, srun, salloc, squeue, scancel, a GPU or CPU job, a job script, partitions (GPU, DGX, H100, EPYC, GENOA, THIN), QoS (normal, debug, best_effort), /orfeo paths, the login node, modules, conda environments on the cluster, the ais4i-orfeo checker, or the project's GPU budget.
---

# ORFEO for the AI Safety for Italy mentorship

This skill is in English. It is installed by the AI Safety for Italy mentorship
for the mentees who use ORFEO, and it binds you, the agent, as much as the
person you work for.

Every job on ORFEO spends money from the project's budget, in euros. All the
mentorship's projects draw on one shared pool: a job past this project's budget
spends time that another project was promised. Nothing on the cluster stops such
a job; the person you work for answers for it. So: **check the budget, keep jobs
small, go through the checker, and ask the human before anything costly.**

## The rules

These are not suggestions. If a rule stops you, stop and tell the human.

1. **Submit every job through the checker**: `ais4i-orfeo sbatch`,
   `ais4i-orfeo srun`, `ais4i-orfeo salloc`. Never plain `sbatch`, `srun` or
   `salloc`: they count as jobs "without the checker", are detected within
   minutes and reported to the mentee and to the association.
2. **Never bypass, disable, edit, copy or uninstall the checker** or anything in
   `~/.config/ais4i-orfeo/`. Do not lower `--time` or `--gpus` only to slip past
   it and raise them later, do not split a job to hide it, do not use another
   account, and do not use `best_effort` to dodge the count. If the checker
   refuses or shortens a job, **stop and tell the human**: more budget is asked
   for on the mentorship site, by the human, with their mentor.
3. **Run `ais4i-orfeo status` before submitting**, and keep within what it says
   is free. `ais4i-orfeo check job.sh` shows what a job may cost without
   submitting it.
4. **Nothing heavy on the login node.** The login node is for editing files,
   moving files and submitting jobs. Never run there: training, inference,
   evaluations, notebooks, GPU code, `conda create` / `pip install` of large
   environments, big compilations, long scripts, or Claude and other AI agents.
   An agent session on ORFEO, if there is one at all, must itself run inside a
   small CPU job.
5. **Smallest resources that work.** One GPU unless the code really uses more;
   the cheapest GPU that fits (V100 before A100 before H100); a short debug run
   before the real one.
6. **Always set `--time` and `--mem`.** `--time` is what the checker books
   against the budget: ask for what the job needs, not the maximum. Without
   `--mem` you get 1 GB per CPU.
7. **Release what you do not use.** `scancel` jobs you no longer need, including
   pending ones. Never leave an interactive allocation idle: it spends the
   budget for as long as it is open.
8. **Ask the human first** before anything costly: more than one GPU, A100 or
   H100, a walltime over a few hours, many jobs or job arrays, `best_effort`
   runs, or anything that would use a large part of the free budget.
9. **Throttle big downloads** (datasets, model weights): they are monitored.
   Keep them modest and prefer 18:00–06:00 UTC.
10. **Never change file dates** (`touch`, `cp -p` tricks, etc.) to dodge the
    scratch clean-up. It ends the account.
11. **Never contact the ORFEO helpdesk.** It is only for the human's account
    request. For any problem (a job that does not start, a missing module, the
    budget, the checker) the human asks their mentor or AI Safety for Italy.
12. **Keep secrets out of job names and command lines**: every user of ORFEO can
    see them. API keys go in files readable only by the owner (`chmod 600`).

## The checker

```
ais4i-orfeo status                         # budget: approved, used, booked, free, and what it buys
ais4i-orfeo check  [sbatch options] job.sh # what the job may cost; submits nothing
ais4i-orfeo sbatch [sbatch options] job.sh # checks, then submits with sbatch
ais4i-orfeo srun   [srun options] command  # checks, then runs with srun (interactive)
ais4i-orfeo salloc [salloc options]        # checks, then allocates with salloc
```

A job may cost **GPUs × hours × the price of that GPU**, up to its time limit;
CPU time may also be counted, at a price per core-hour, if the association sets
one. While a job runs, its unused part stays _booked_. When it ends, only the
time it really ran is spent. A note for agents is also in
`~/AIS4I_ORFEO_README.md`.

## How ORFEO works

- **Login nodes**: where you land over SSH. Shared by everyone. Edit, move
  files, submit. Nothing else.
- **Compute nodes**: where jobs run, through Slurm. A job waits in the queue
  until what it asked for is free, then runs until it ends or hits `--time`.
- Every job has an account (`-A`, the project's account, usually already set in
  the human's scripts), a partition (`-p`) and a QoS (`-q`).

### Partitions

| Partition | What            | Per node                 | Partition limit |
| --------- | --------------- | ------------------------ | --------------- |
| `GPU`     | 2× V100 32 GB   | 24 cores, 256 GB         | 18 h            |
| `DGX`     | 8× A100 40 GB   | 128 cores, 1 TB          | 72 h (QoS)      |
| `H100`    | 8× H100 80 GB   | 112 cores, 1 TB          | 72 h (QoS)      |
| `EPYC`    | CPU only, AMD   | 128 cores, 512 GB        | 72 h (QoS)      |
| `GENOA`   | CPU only, AMD   | 64 cores, 512 GB         | 72 h (QoS)      |
| `THIN`    | CPU only, Intel | 24–36 cores, 768–1536 GB | 72 h (QoS)      |

GPU jobs spend the budget at the price of their GPU. `ais4i-orfeo status` shows
the prices and what the free budget buys on each.

### QoS

- `normal` (default): up to 72 hours a job.
- `debug`: up to 15 minutes, at most 2 GPUs, one running job at a time. Starts
  sooner. Use it for every first test: `ais4i-orfeo sbatch -q debug -t 00:10:00 job.sh`.
- `best_effort`: no time limit, but the job is **cancelled** when others need
  the resources. Only for checkpointed, restartable work, and only if the human
  agrees.

### Storage

- `$HOME` (`~`): 200 GB quota, not expandable, no backup. Code and small files.
  `myquota` shows usage; `~/.cache`, `~/.conda` and model weights fill it fast.
- `/orfeo/scratch/<group>` and `/orfeo/fast/<group>` (SSD): no quota, no backup;
  files unused for 30 days are deleted when space runs out. Large data and
  checkpoints go here. Ask the human which group directory to use.
- Node-local `/local_scratch` is temporary: copy results out before the job ends.

### Software

- Modules: `module avail`, `module load cuda/12.1`, `module list`, `module purge`.
  No `apt`/`dnf`.
- Python: Miniconda in the user's space. **Create and update environments inside
  a job**, never on the login node. An environment built on one kind of node may
  not work on another (Intel THIN vs AMD EPYC).

## Example job scripts

A GPU job (`job.sh`), checked and submitted:

```bash
#!/bin/bash
#SBATCH --job-name=train
#SBATCH --partition=GPU
#SBATCH --gpus=1
#SBATCH --cpus-per-task=8
#SBATCH --mem=32G
#SBATCH --time=02:00:00
#SBATCH --output=%x_%j.out

source ~/.bashrc
conda activate myenv
python train.py
```

```
ais4i-orfeo status
ais4i-orfeo sbatch -q debug -t 00:10:00 job.sh   # quick test first
ais4i-orfeo check job.sh                         # then the cost of the real run
ais4i-orfeo sbatch job.sh
```

Building a conda environment, in a CPU job, not on the login node:

```bash
#!/bin/bash
#SBATCH --job-name=env
#SBATCH --partition=EPYC
#SBATCH --cpus-per-task=4
#SBATCH --mem=16G
#SBATCH --time=00:45:00
#SBATCH --output=%x_%j.out

source ~/.bashrc
conda env create -f environment.yml
```

```
ais4i-orfeo sbatch env.sh
```

An interactive shell on a GPU, for a short while (close it when done):

```
ais4i-orfeo srun -p GPU --gpus=1 -c 8 --mem=32G -t 00:30:00 --pty bash
```

`salloc` on ORFEO gives a shell back on the **login node**; the allocated
resources are used only by `srun` inside it. Use it for multi-step or MPI work,
and `exit` as soon as you are done.

## Following jobs

```
squeue --me                  # your jobs: PD pending, R running (reason in the last column)
tail -f train_123456.out     # output (123456 is the job id)
scontrol show job 123456     # details
sacct -j 123456              # after it ends: state, elapsed time
scancel 123456               # stop it
```

A job stuck in `PD` usually waits for GPUs; a shorter `--time` or fewer GPUs
often starts sooner. Do not resubmit duplicates.

## When in doubt

Stop and ask the human. Budget, access, refusals by the checker and cluster
problems are for the human, their mentor and AI Safety for Italy to decide, not
for you.
