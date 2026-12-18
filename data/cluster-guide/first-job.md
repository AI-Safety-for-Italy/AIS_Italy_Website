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

Install Miniconda in your home directory and create environments **inside a job**, not on the login node: the login node is shared and slow for this. An environment built on one kind of node may not work on another.

## Interactive work

For a shell on a GPU node, for a short while:

```
srun -p GPU -A {{account}} --gpus=1 -c 8 --mem=32G -t 01:00:00 --pty bash
```

It spends the budget like any job, for as long as the shell stays open: close it when you are done.
