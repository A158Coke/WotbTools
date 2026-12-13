#!/usr/bin/env bash
# Refuse to stage before the trusted SSH host identities are configured.
# A usable private login key alone does not identify either server.
set -euo pipefail
for item in TX1 TX2; do
  field="${item}_SSH_HOST_KEY"
  if [[ ! ${!field:-} =~ ^ssh-ed25519\ [A-Za-z0-9+/]+=*$ ]]; then
    echo "::error::Configure the verified ${item}_SSH_HOST_PUBLIC_KEY release variable before staging." >&2
    exit 1
  fi
done
