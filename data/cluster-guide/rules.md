# Rules on the cluster

ORFEO is shared by researchers of Area Science Park and the projects it hosts. These are its rules, and ours.

## ORFEO's rules

- **Nothing heavy on the login node.** No training, no conda installs, no compiling. Do it inside a job.
- **Never change file dates to dodge the scratch clean-up.** It ends the account.
- **Large downloads** (datasets, model weights) are monitored. Keep them modest, and prefer the evening and night, 18:00–06:00 UTC.
- The helpdesk never asks for your password or private key. Never send them to anyone.

## The mentorship's rules

- Run GPU jobs with `ais4i-orfeo sbatch`, within your project's budget.
- Ask the ORFEO helpdesk only for your account. For anything else, ask us: see [Getting help](#help).
- Everyone on the cluster can see job names and commands: keep them neutral, and keep secrets (API keys, tokens) out of them. Put keys in files only you can read: `chmod 600`.
- Your account is yours alone: do not share it, nor run other people's work on it.
- When the mentorship ends, copy what you want to keep: the account may be closed.
