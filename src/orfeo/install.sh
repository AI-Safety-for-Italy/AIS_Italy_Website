#!/usr/bin/env bash
# Installs ais4i-orfeo, the GPU budget checker of the AI Safety for Italy
# mentorship, on ORFEO. Run the command shown on https://www.ais4i.it/mentee/:
#
#   curl -fsSL https://www.ais4i.it/orfeo/install.sh | AIS4I_ORFEO_TOKEN=… bash
#
# The token is passed in the environment, never as an argument: command lines
# are visible to every ORFEO user. It is kept in ~/.config/ais4i-orfeo/token,
# readable by you only.
set -euo pipefail

SITE="${AIS4I_ORFEO_SITE:-https://www.ais4i.it}"
TOKEN="${AIS4I_ORFEO_TOKEN:-}"
CONF_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/ais4i-orfeo"
BIN="$HOME/.local/bin"

[ -n "$TOKEN" ] || { echo "No token: copy the whole command from $SITE/mentee/" >&2; exit 1; }
command -v jq >/dev/null || { echo "jq is needed and was not found" >&2; exit 1; }

umask 077
mkdir -p "$CONF_DIR" "$BIN"
printf '%s' "$TOKEN" >"$CONF_DIR/token"
printf '%s' "$SITE" >"$CONF_DIR/site"
chmod 600 "$CONF_DIR/token"

curl -fsSL "$SITE/orfeo/ais4i-orfeo" -o "$BIN/ais4i-orfeo.new"
chmod 755 "$BIN/ais4i-orfeo.new"
mv "$BIN/ais4i-orfeo.new" "$BIN/ais4i-orfeo"

# The ais4i-orfeo skill for Claude Code: teaches AI agents working in this
# account how to use ORFEO and the mentorship's rules. Optional: a failure here
# does not undo the checker.
SKILL_DIR="$HOME/.claude/skills/ais4i-orfeo"
if mkdir -p "$SKILL_DIR" &&
   curl -fsSL "$SITE/orfeo/skill/SKILL.md" -o "$SKILL_DIR/SKILL.md.new" &&
   mv "$SKILL_DIR/SKILL.md.new" "$SKILL_DIR/SKILL.md"; then
  echo "Installed the skill for AI agents: $SKILL_DIR/SKILL.md"
else
  rm -f "$SKILL_DIR/SKILL.md.new" 2>/dev/null || true
  echo "Could not install the skill for AI agents (the checker is installed). To retry:" >&2
  echo "  mkdir -p ~/.claude/skills/ais4i-orfeo && curl -fsSL $SITE/orfeo/skill/SKILL.md -o ~/.claude/skills/ais4i-orfeo/SKILL.md" >&2
fi

case ":$PATH:" in
  *":$BIN:"*) ;;
  *) echo 'export PATH="$HOME/.local/bin:$PATH"' >>"$HOME/.bashrc"
     echo "Added ~/.local/bin to your PATH in ~/.bashrc (open a new shell)." ;;
esac

# A note for AI agents working in this account, where they look first.
NOTE="$HOME/AIS4I_ORFEO_README.md"
cat >"$NOTE" <<'NOTE_EOF'
# GPU jobs on ORFEO — AI Safety for Italy mentorship

ORFEO counts the GPU time of the whole mentorship as one pool. This account
may use only the budget approved for its project, in euros, at each GPU's price.

- Submit every job with `ais4i-orfeo sbatch job.sh`, and interactive work with
  `ais4i-orfeo srun ...` or `ais4i-orfeo salloc ...`: never plain
  `sbatch`/`srun`/`salloc`. `ais4i-orfeo check job.sh` shows the cost first;
  `ais4i-orfeo status` shows the budget left and what it buys.
- Nothing heavy on the login node: no training, no conda environments, no big
  compiles, no AI agents. Run them inside jobs.
- AI agents: do not work around a refusal (plain sbatch, other accounts,
  shrinking or splitting jobs to slip past the check). Stop and tell the
  person you work for; more budget is asked for on https://www.ais4i.it/mentee/.
- GPU jobs submitted without the checker are reported within minutes.
- The full rules for agents: ~/.claude/skills/ais4i-orfeo/SKILL.md
NOTE_EOF

echo "Installed: $BIN/ais4i-orfeo"
# Tells us who you are on ORFEO: your username, nothing else.
"$BIN/ais4i-orfeo" hello
"$BIN/ais4i-orfeo" status || true
