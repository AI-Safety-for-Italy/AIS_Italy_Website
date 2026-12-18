# What the Compute Cluster is

The Compute Cluster is **ORFEO**, the high-performance computing centre of Area Science Park in Trieste. The mentorship uses it for the work that does not fit on a laptop or in Colab: training, fine-tuning, large evaluations.

## How it works

You log in over SSH to a shared machine, the *login node*. From there you never run your code directly: you describe a **job** (how many GPUs, how much memory, for how long) and hand it to the queue, Slurm. When the GPUs you asked for are free, Slurm starts your job on a *compute node* and writes what it prints to a file.

- The login node is for editing files, moving data and submitting jobs. Nothing heavy runs there.
- A job ends when your program ends, or when its time limit runs out.
- Everyone shares the same queue: a job may wait minutes or hours before it starts.

## What the mentorship gives you

- An account on ORFEO, that you ask the ORFEO helpdesk for: [Getting an account](#account).
- A **budget in euros** for your project, approved by your mentor and by us. Each GPU spends it at its price an hour: [GPUs and prices](#gpus-and-prices).
- The **checker**, a small command that tells you what a job costs before you submit it: [Installing the checker](#checker).

## The GPUs


{{prices}}

> All mentorship projects draw on one shared pool of hours. Going past your budget takes time that another project was promised: [Budget and limits](#budget) explains how we keep count.

## Where to start

1. [Get an account](#account).
2. [Install the checker](#checker).
3. [Run your first job](#first-job).
4. Read the [rules and good practices](#rules), and, if you work with an AI agent, [AI agents on the cluster](#ai-agents).
