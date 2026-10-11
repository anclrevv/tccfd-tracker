#!/bin/sh
# Aggregate-only evidence handoff for the isolated TPE/PIF Pi observers.
# It reads no environment file, secret, raw row or production database.
set -eu

TPE_UNIT="tccfd-tpe-diagnostic"
PIF_UNIT="tccfd-pif-diagnostic"
COLLECTOR_UNIT="tccfd-collector"
TPE_REPORT="/home/andrew/tccfd-tpe-diagnostic/pi-observer.bundle.mjs"
PIF_REPORT="/home/andrew/tccfd-pif-diagnostic/pif-diagnostic/pi-observer.mjs"
TPE_STATE="$HOME/.local/state/tccfd-tpe-diagnostic"
PIF_STATE="$HOME/.local/state/tccfd-pif-diagnostic"

unit_summary() {
  unit="$1"
  systemctl --user show "${unit}.timer" "${unit}.service" \
    -p Id -p FragmentPath -p ActiveState -p SubState -p Result \
    -p ExecMainStatus -p ExecMainStartTimestamp -p ExecMainExitTimestamp \
    -p NextElapseUSecRealtime -p ExecStart -p MemoryCurrent -p CPUUsageNSec
}

storage_summary() {
  directory="$1"
  if test ! -d "$directory"; then
    printf 'state_directory=missing\n'
    return
  fi
  printf 'state_directory=%s\n' "$directory"
  du -sh "$directory"
  find "$directory" -type f -print | wc -l | awk '{ print "file_count=" $1 }'
  find "$directory" -type f -mtime +21 -print | wc -l | awk '{ print "files_older_than_21_days=" $1 }'
}

printf '%s\n' '== user session =='
loginctl show-user "$(id -un)" -p Linger

printf '%s\n' '== TPE observer service =='
unit_summary "$TPE_UNIT"
test -r "$TPE_REPORT"
/usr/bin/node "$TPE_REPORT" report
storage_summary "$TPE_STATE"

printf '%s\n' '== PIF observer service =='
unit_summary "$PIF_UNIT"
test -r "$PIF_REPORT"
/usr/bin/node "$PIF_REPORT" report
storage_summary "$PIF_STATE"

printf '%s\n' '== production collector service =='
unit_summary "$COLLECTOR_UNIT"
