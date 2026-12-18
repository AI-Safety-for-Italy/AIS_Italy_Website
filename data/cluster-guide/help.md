# Getting help

## Ask us

For anything about the Compute Cluster (a job that does not start, a module that is missing, the budget, the checker), ask us, not the ORFEO helpdesk.

- Open a ticket in [#technical-support on our Discord]({{supportUrl}}).
- Or write to {{contactEmail}}.

Tell us your ORFEO username, the job id if there is one, and what you expected to happen.

## The ORFEO helpdesk

Only to ask for your account: `orfeo.helpdesk@areasciencepark.it`, from your AI Safety for Italy address. See [Getting an account](#account).

## Common problems

- **My job stays PD (pending).** The GPUs are busy. `squeue --me` shows the reason in the last column. A shorter `--time` or fewer GPUs often starts sooner.
- **Permission denied (publickey).** Your SSH command is not using your key: add `-i ~/.ssh/orfeo_ed25519`, or the `~/.ssh/config` lines from [Getting an account](#account).
- **The checker says the budget does not cover the job.** Shorten `--time`, use fewer GPUs or a cheaper one, or ask for more budget on the [Resources](/mentee/#resources) tab.
- **Disk quota exceeded in my home.** `myquota` shows it. The usual culprits are `~/.cache`, `~/.conda` and model weights: move them to scratch.
- **CUDA out of memory.** A smaller batch, or a GPU with more memory (A100 40 GB, H100 80 GB).

## More

ORFEO's own documentation: [orfeo-doc.areasciencepark.it](https://orfeo-doc.areasciencepark.it/HPC/).
