# shellcheck shell=bash
# BUILD-FLOFI-SECURITY-HARDENING-001: synthetic, per-run sentinel values for server-only secrets, sourced by the production-build step of every
# CI provider right before `pnpm build`. scripts/client_artifact_scan.py then fails the build if any of these values reaches a client-delivered
# file (static chunk, prerendered HTML, RSC payload, public/) in the encodings that the scanner checks. Values are random synthetic strings.
# Feature switches, public provider IDs, database URLs and provider endpoints are excluded. Existing values are preserved.
flofi_ci_sentinel_names="FLOFI_SESSION_SECRET API_AUTH_TOKEN OPENAI_API_KEY ANTHROPIC_API_KEY PRIVY_APP_SECRET RESEND_API_KEY TELEGRAM_BOT_TOKEN FLOFI_MCP_OAUTH_SECRET FLOFI_DEVELOPER_SECRET FLOFI_READINESS_TOKEN FLOFI_ADMIN_SESSION_SECRET FLOFI_CHANNEL_SECRET FLOFI_AUTOMATION_SECRET FLOFI_FLIGHT_ACCESS_SECRET FLOFI_LEARNING_SECRET FLOFI_CONVERSATION_SECRET FLOFI_TRANSFER_MESSAGE_SECRET"
FLOFI_CLIENT_SCAN_SENTINELS=""
for flofi_ci_sentinel_name in $flofi_ci_sentinel_names; do
  if [ -z "${!flofi_ci_sentinel_name:-}" ]; then
    export "$flofi_ci_sentinel_name=flofi-ci-sentinel-$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
  fi
  FLOFI_CLIENT_SCAN_SENTINELS="${FLOFI_CLIENT_SCAN_SENTINELS:+$FLOFI_CLIENT_SCAN_SENTINELS,}$flofi_ci_sentinel_name"
done
export FLOFI_CLIENT_SCAN_SENTINELS
unset flofi_ci_sentinel_names flofi_ci_sentinel_name
