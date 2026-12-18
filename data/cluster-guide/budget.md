# Budget and limits

## One budget a project

A project's budget is shared by all its mentees. On the [Resources](/mentee/#resources) tab everyone in the project sees the same totals, and *Who used what* counts who spent what. That table is only a count: nobody has a share of their own. Agree within the project on how to use it.

## Asking for budget

Ask on the [Resources](/mentee/#resources) tab, under Requests: choose *GPU time on the Compute Cluster* and write the amount in euros. The form shows what that amount buys on each GPU. Your mentor approves it, then the direttivo does. You can ask again whenever you need more.

The GPU budget counts against your project's overall budget, together with the other expenses.

## CPU time

Jobs without GPUs may count too. If the direttivo sets a price per CPU core-hour, a CPU job costs **cores × hours × that price**, and the checker counts it like a GPU job. The price table in [GPUs and prices](#gpus-and-prices) shows it when there is one.

## How we keep count

A monitor reads the mentorship's jobs on ORFEO every few minutes and sends them to this site. Your project then has one of these states:

- **On track**: within the budget.
- **Close to the budget**: most of it is used. Ask for more before it runs out.
- **At risk**: the running and waiting jobs could take the project past its budget.
- **Over budget**: more was used than approved.
- **Not approved**: jobs ran with no budget approved.

At the last three we write to the project's mentees on Discord, and the direttivo sees it. Nothing is cancelled automatically. If you go over, stop and talk to your mentor and to us.

## Jobs without the checker

A job submitted with plain `sbatch`, `srun` or `salloc` still counts, and we are told. Use `ais4i-orfeo sbatch`, `ais4i-orfeo srun` and `ais4i-orfeo salloc`: they are how you know a job fits before it starts.
