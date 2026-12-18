#!/usr/bin/env bash
# Use a private socket and a fixed local command. Never target a user's tmux server.
set -euo pipefail
command -v tmux >/dev/null || { echo "tmux is required" >&2; exit 1; }
dir=$(mktemp -d /tmp/bridgecli-check.XXXXXXXX)
unset TMUX TMUX_PANE
check_tmux() { tmux -f /dev/null -S "$dir/socket" "$@"; }
cleanup() {
  check_tmux kill-server 2>/dev/null || true
  rm -f "$dir/socket"
  rmdir "$dir"
}
trap cleanup EXIT
check_tmux new-session -d -s smoke 'exec /bin/sh -c "read word; echo reply-\$word; sleep 10"'
check_tmux send-keys -t smoke 'bridgecli' Enter
for ((i=0; i<50; i++)); do
  if check_tmux capture-pane -pt smoke | grep -Fx 'reply-bridgecli'; then
    echo 'tmux input and output OK'
    exit 0
  fi
  sleep 0.1
done
echo 'Timed out waiting for the test pane' >&2
exit 1
