# Your first job

A job is a shell script with `#SBATCH` lines at the top: they tell Slurm what you need.

## A GPU job

Save this as `job.sh` in your home directory on ORFEO:

```
#!/bin/bash
#SBATCH --job-name=train
#SBATCH --account={{account}}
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

Then:

```
ais4i-orfeo check job.sh
ais4i-orfeo sbatch job.sh
```

- `--partition` picks the GPU: `GPU` for V100, `DGX` for A100, `H100` for H100. See [GPUs and prices](#gpus-and-prices).
- `--time` is the most the job may run, and what the checker books: ask for what you need, not the maximum.
- `--mem`: always set it. Without it you get 1 GB for each CPU.

## Follow it

```
squeue --me                 # your jobs: PD waiting, R running
tail -f train_123456.out    # what it prints (123456 is the job id)
scancel 123456              # stop it
```

## Try small first

Run a short version before the real one: a few minutes, one GPU, a small slice of the data. The `debug` QoS starts sooner and is for exactly this:

```
ais4i-orfeo sbatch -q debug -t 00:10:00 job.sh
```

`debug` jobs last at most 15 minutes, with at most 2 GPUs, one at a time.

## Python environments

Install Miniconda in your home directory and create environments **inside a job**, not on the login node: the login node is shared, and nothing heavy runs there (see [Rules and good practices](#rules)). An environment built on one kind of node may not work on another.

## Interactive work

For a shell on a GPU node, for a short while, go through the checker with `ais4i-orfeo srun`:

```
ais4i-orfeo srun -p GPU --gpus=1 -t 00:30:00 --pty bash
```

It takes the same options as `srun`: add `-A {{account}}`, `-c 8` or `--mem=32G` as you need. The checker first works out what the shell may cost, like for a batch job.

`ais4i-orfeo salloc` does the same for `salloc`. On ORFEO, `salloc` gives you a shell back on the login node: the resources are used only by the `srun` commands you run inside it.

```
ais4i-orfeo salloc -p GPU --gpus=1 -t 00:30:00
srun python test.py
exit
```

An interactive job spends the budget like any job, for as long as it stays open, even if you do nothing: close it (`exit`) when you are done.

> Plain `srun` and `salloc`, like plain `sbatch`, count as jobs without the checker: we are told, and they still spend the budget.
