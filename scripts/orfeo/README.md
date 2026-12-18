# ORFEO GPU budget: the monitor

How the mentees' GPU time on ORFEO is counted against each project's budget in euros (server/orfeo.js).

ORFEO gives us no way to stop another user's job without a Slurm coordinator
or an admin, so nothing blocks: the mentees' checker (`src/orfeo/ais4i-orfeo`,
served at /orfeo/) keeps each job within the budget left and declares it; this
monitor reads what really runs and the site pings who goes near, past, or
around the checker.

## Setup, once

1. A random token of at least 32 characters (`openssl rand -hex 32`), set as
   `ORFEO_MONITOR_TOKEN` on Vercel (production) and redeployed.
2. On ORFEO, on the account that runs the monitor:

   ```bash
   mkdir -p ~/.config/ais4i-orfeo && chmod 700 ~/.config/ais4i-orfeo
   (umask 077; cat > ~/.config/ais4i-orfeo/monitor-token)   # paste the token, Ctrl-D
   bash scripts/orfeo/monitor.sh once     # one report: check /app/resources/
   bash scripts/orfeo/monitor.sh start    # the job, renewing itself every 72 h
   ```

   It runs in a 1-CPU, 1 GB job on EPYC (`AIS4I_PARTITION`, `AIS4I_SLURM_ACCOUNT`
   to change them) under a random job name, reporting every 5 minutes
   (`AIS4I_INTERVAL`). `status` and `stop` do what they say.

## What leaves ORFEO

Per job: id, username, partition, CPUs/GPUs (AllocTRES/ReqTRES), elapsed and
limit, state, submit/start/end times, QoS. Never names, paths, command lines.
Only for the usernames the checkers reported when installed (ais4i-orfeo hello), and not stopped on /app/resources/.
