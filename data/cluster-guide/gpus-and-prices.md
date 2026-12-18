# GPUs and prices

Your project has one budget in euros. Each GPU spends it at its own price an hour, so you choose the GPU job by job: many cheap V100 hours for small experiments, a few H100 hours for the big run.

{{prices}}

A job costs **number of GPUs × hours × price**. Two H100 for three hours at the price above is six H100 hours.

CPU time may count too: if the direttivo sets a price per CPU core-hour, the table shows it, and a job without GPUs costs **cores × hours × that price**. Either way, CPU jobs go through the checker like GPU jobs.

## Which GPU

- **V100** (32 GB): small models, debugging, most evaluations. The cheapest; jobs on this partition last at most 18 hours.
- **A100** (40 GB): fine-tuning models of a few billion parameters, training that needs more speed.
- **H100** (80 GB): large models and the runs where memory or speed matter most. The most expensive: use it when the others are not enough.

A job on the DGX or H100 partitions may ask for up to 8 GPUs on one node. Ask for more than one GPU only if your code uses them all.

## Time limits

- `normal` (the default): up to 3 days a job.
- `debug`: up to 15 minutes, for trying things.
- `best_effort`: no limit, but the job is **cancelled** when someone else needs the GPUs. Only for work that saves checkpoints and can restart.

## Storage

- Home, `~`: 200 GB, not backed up. Code and small files. `myquota` shows how full it is.
- Scratch and fast (SSD): large data and checkpoints, no quota, deleted after 30 days without use when space runs out.

Ask us which group directory to use.
