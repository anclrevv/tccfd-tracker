#!/bin/sh
# Aggregate-only evidence handoff for the isolated TPE/PIF Pi observers.
# It reads no environment file, secret, raw row or production database.
set -eu

TPE_UNIT="tccfd-tpe-diagnostic"
PIF_UNIT="tccfd-pif-diagnostic"
COLLECTOR_UNIT="tccfd-collector"
TPE_REPORT="/home/andrew/tccfd-tpe-diagnostic/pi-observer.bundle.mjs"
PIF_REPORT="/home/andrew/tccfd-pif-diagnostic/pif-diagnostic/pi-observer.mjs"

unit_summary() {
  unit="$1"
  systemctl --user show "${unit}.timer" "${unit}.service" \
    -p Id -p FragmentPath -p ActiveState -p SubState -p Result \
    -p ExecMainStatus -p ExecMainStartTimestamp -p ExecMainExitTimestamp \
    -p NextElapseUSecRealtime -p ExecStart
}

printf '%s\n' '== user session =='
loginctl show-user "$(id -un)" -p Linger

printf '%s\n' '== TPE observer service =='
unit_summary "$TPE_UNIT"
test -r "$TPE_REPORT"
/usr/bin/node "$TPE_REPORT" report
du -sh "$HOME/.local/state/tccfd-tpe-diagnostic"

printf '%s\n' '== PIF observer service =='
unit_summary "$PIF_UNIT"
test -r "$PIF_REPORT"
/usr/bin/node "$PIF_REPORT" report
du -sh "$HOME/.local/state/tccfd-pif-diagnostic"

printf '%s\n' '== production collector service =='
unit_summary "$COLLECTOR_UNIT"
