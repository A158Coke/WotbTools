#!/usr/bin/env bash
set -eu

# The first start and its credential-free restart must complete the pinned
# v2.3.3 Noise login before the shared installer can move to its next stage.
# A TCP socket and a pre-installed Core trust anchor already exist mid-handshake.
[[ ! -e /etc/komodo/keys/onboarding-complete ]] || exit 0
for attempt in {1..90}; do
    if journalctl -b --quiet --no-pager --lines=1 --output=cat \
        "_SYSTEMD_INVOCATION_ID=${INVOCATION_ID:?}" "_PID=${MAINPID:?}" \
        --grep="Logged in to Komodo Core .+ websocket as Server $1" | grep -F 'Logged in to Komodo Core' >/dev/null; then
        exit 0
    fi
    sleep 1
done
echo 'Periphery did not authenticate to Core in this service invocation' >&2
exit 1
