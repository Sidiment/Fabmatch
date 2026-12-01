#!/bin/sh
# The SDK exposes a CLI path override but does not expose these exec flags.
exec "$FABMATCH_NODE" "$FABMATCH_CODEX_CLI" "$@" --ignore-user-config --ignore-rules --ephemeral --strict-config
