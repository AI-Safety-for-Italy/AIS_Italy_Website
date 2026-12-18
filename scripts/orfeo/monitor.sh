#!/usr/bin/env bash
# The ORFEO monitor of the mentees' GPU hours (server/orfeo.js).
#
# Runs on ORFEO in a small CPU job of a direttivo member's account (scrontab is
# disabled there). Every INTERVAL seconds it asks the site for the usernames
# to watch, reads their jobs with sacct, and sends them back. Only job ids,
# user, partition, GPUs/CPUs, times, state and QoS leave ORFEO: never job
# names, paths or command lines. Before its walltime ends, the job's successor
# (queued at start, afterany) takes over, so it runs until it is stopped.
#
#   scripts/orfeo/monitor.sh start    queue the monitor's job (and its successor)
#   scripts/orfeo/monitor.sh stop     cancel the monitor's jobs
#   scripts/orfeo/monitor.sh once     one report, here and now (a test)
#   scripts/orfeo/monitor.sh status
#
# Setup (scripts/orfeo/README.md): the token in ~/.config/ais4i-orfeo/monitor-token
# (chmod 600), the same as ORFEO_MONITOR_TOKEN on Vercel.
set -uo pipefail

SITE="${AIS4I_SITE:-https://www.ais4i.it}"
INTERVAL="${AIS4I_INTERVAL:-300}"
ACCOUNT="${AIS4I_SLURM_ACCOUNT:-lade}"
PARTITION="${AIS4I_PARTITION:-EPYC}"
STATE_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/ais4i-orfeo"
TOKEN_FILE="$STATE_DIR/monitor-token"
NAME_FILE="$STATE_DIR/monitor-job-name"
SELF="$(readlink -f "$0")"
FIELDS=JobID,User,Partition,AllocTRES,ReqTRES,ElapsedRaw,TimelimitRaw,State,Submit,Start,End,QOS

log() { echo "$(date -u +%FT%TZ) $*"; }

call() { # call GET|POST query [body-file]
  [ -r "$TOKEN_FILE" ] || { log "no token in $TOKEN_FILE"; return 1; }
  local token; token="$(cat "$TOKEN_FILE")"
  # The token goes through stdin: command lines are visible to every user.
  if [ "$1" = POST ]; then
    printf 'header = "Authorization: Bearer %s"\nheader = "Content-Type: application/json"\n' "$token" |
      curl -fsS --max-time 60 -K - -X POST --data-binary "@$3" "$SITE/api/app/orfeo$2"
  else
    printf 'header = "Authorization: Bearer %s"\n' "$token" |
      curl -fsS --max-time 30 -K - "$SITE/api/app/orfeo$2"
  fi
}

report() {
  local pool users since tmp
  pool="$(call GET '?view=pool')" || { log "pool: failed"; return 1; }
  users="$(jq -r '.usernames | join(",")' <<<"$pool")"
  since="$(jq -r '.since' <<<"$pool")"
  tmp="$(mktemp "$STATE_DIR/report.XXXXXX")"
  if [ -n "$users" ]; then
    # UTC times, one line per job (-X: no steps), | separated.
    TZ=UTC sacct -X -n -P -u "$users" -S "$since" -E now -o "$FIELDS" 2>/dev/null |
      jq -R -s -c '
        split("\n") | map(select(length > 0) | split("|")
          | {jobId: .[0], user: .[1], partition: .[2], allocTres: .[3], reqTres: .[4],
             elapsed: .[5], timelimit: .[6], state: .[7], submit: .[8], start: .[9],
             end: .[10], qos: .[11]})
        | {jobs: ., complete: true}' >"$tmp"
  else
    echo '{"jobs":[],"complete":true}' >"$tmp"
  fi
  local out
  out="$(call POST '?action=ingest' "$tmp")" && log "ingest: $out" || log "ingest: failed"
  rm -f "$tmp"
}

job_name() {
  [ -s "$NAME_FILE" ] || { umask 077; echo "r$(openssl rand -hex 3)" >"$NAME_FILE"; }
  cat "$NAME_FILE"
}

# Job names, output paths and command lines are visible to every ORFEO user:
# the job runs a copy of this script under a random name, with no project in
# sight.
run_dir() { echo "$HOME/.cache/$(job_name)"; }

submit() { # submit [dependency]
  local dir; dir="$(run_dir)"
  mkdir -p "$dir"; chmod 700 "$dir"
  [ "$SELF" != "$dir/run.sh" ] && cp "$SELF" "$dir/run.sh"
  sbatch --parsable -A "$ACCOUNT" -p "$PARTITION" -q normal -c 1 --mem=1G -t 3-00:00:00 \
    -J "$(job_name)" -o "$dir/%j.out" ${1:+--dependency=afterany:$1} \
    --wrap "exec bash $dir/run.sh loop"
}

loop() {
  # The successor, queued now: it starts when this job ends (walltime or not).
  local mine; mine="$(squeue -h -u "$USER" -n "$(job_name)" -t PENDING -o %i | head -1)"
  [ -z "$mine" ] && log "successor: $(submit "$SLURM_JOB_ID")"
  while true; do
    report
    sleep "$INTERVAL"
  done
}

case "${1:-}" in
  start)
    mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"
    [ -r "$TOKEN_FILE" ] || { echo "Put the token in $TOKEN_FILE first (chmod 600)." >&2; exit 1; }
    running="$(squeue -h -u "$USER" -n "$(job_name)" -o %i)"
    [ -n "$running" ] && { echo "Already queued or running: $running"; exit 0; }
    echo "Monitor job: $(submit)" ;;
  stop)
    ids="$(squeue -h -u "$USER" -n "$(job_name)" -o %i | tr '\n' ' ')"
    [ -n "$ids" ] && scancel $ids && echo "Cancelled: $ids" || echo "Nothing to stop." ;;
  status)
    squeue -u "$USER" -n "$(job_name)" -o '%.10i %.9T %.12M %.12l %R'
    ls -t "$(run_dir)"/*.out 2>/dev/null | head -1 | xargs -r tail -n 5 ;;
  once) mkdir -p "$STATE_DIR"; report ;;
  loop) loop ;;
  *) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
