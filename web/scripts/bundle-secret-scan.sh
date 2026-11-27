#!/usr/bin/env bash
# Fails if the built client bundle contains anything shaped like a real credential.
# (The substring "sb_secret_" alone appears in supabase-js as a key-PREFIX check, so we look for full key shapes.)
cd "$(dirname "$0")/.." || exit 2
[ -d .next/static ] || { echo "Run 'npm run build' first"; exit 2; }
PATTERN='sb_secret_[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]+@api@[A-Za-z0-9]{16,}|InJvbGUiOiJzZXJ2aWNlX3JvbGUi|CANARY[A-Z0-9]{6,}'
hits=$(grep -rlE "$PATTERN" .next/static 2>/dev/null)
if [ -n "$hits" ]; then echo "SECRET-SHAPED STRING IN CLIENT BUNDLE:"; echo "$hits"; exit 1; fi
echo "Client bundle clean (no secret-shaped strings)."
