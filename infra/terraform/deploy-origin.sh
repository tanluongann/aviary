#!/usr/bin/env bash
# Deploy an app bundle to the AWS origin VM through S3 + SSM Run Command (no SSH needed).
# Usage: deploy-origin.sh <instance-id> <files-bucket> <app-tar.gz> [aws-region] [service-accounts] \
#   [email-from] [email-region] [signin-ttl-minutes] [agent-onboarding-ttl-minutes] [build-ref]
#
# `service-accounts` is the deployment's list of `<id>=<sha256 of its token>,…` (hashes only, never a
# token). The value given here is the whole truth on every deploy: an empty value names none.
# The email settings are deployment config (SES sender identity, region and link lifetimes), written
# into /etc/aviary/aviary.env on every deploy.
# `build-ref` is the commit sha or tag this bundle came from, recorded with the deploy time as
# AVIARY_BUILD_REF / AVIARY_BUILT_AT so /healthz can report which commit the origin runs. An empty
# value clears any previous ref rather than leaving a stale one behind.
set -euo pipefail
instance="${1:?instance id}"
bucket="${2:?files bucket}"
tarball="${3:?app tar.gz}"
region="${4:-ap-southeast-1}"
service_accounts="${5:-}"
email_from="${6:-Aviary <no-reply@aviary.example.com>}"
email_region="${7:-ap-northeast-1}"
signin_ttl="${8:-30}"
agent_onboarding_ttl="${9:-60}"
build_ref="${10:-}"
if [ -n "$service_accounts" ] && ! printf '%s' "$service_accounts" | grep -Eq \
  '^[a-z0-9][a-z0-9._-]{0,63}=[0-9a-f]{64}(,[a-z0-9][a-z0-9._-]{0,63}=[0-9a-f]{64})*$'; then
  echo "service accounts must be <id>=<sha256>,... (lowercase ids, 64-hex token hashes)" >&2
  exit 1
fi
for value in "$email_from" "$email_region"; do
  case "$value" in *$'\n'*) echo "email settings must be single-line values" >&2; exit 1 ;; esac
done
printf '%s' "$signin_ttl" | grep -Eq '^[0-9]{1,4}$' || { echo "signin-ttl-minutes must be an integer" >&2; exit 1; }
printf '%s' "$agent_onboarding_ttl" | grep -Eq '^[0-9]{1,4}$' || { echo "agent-onboarding-ttl-minutes must be an integer" >&2; exit 1; }
if [ -n "$build_ref" ] && ! printf '%s' "$build_ref" | grep -Eq '^[A-Za-z0-9._-]{1,80}$'; then
  echo "build ref must be a commit sha or tag (letters, digits, . _ -)" >&2
  exit 1
fi
built_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
key="uploads/migration/app-$(date -u +%Y%m%dT%H%M%SZ).tgz"
aws s3 cp "$tarball" "s3://$bucket/$key" --region "$region"
script=$(cat <<'SCRIPT'
set -eu
mkdir -p /opt/aviary/app
aws s3 cp s3://__BUCKET__/__KEY__ /tmp/aviary-app.tgz --region __REGION__
tar -xzf /tmp/aviary-app.tgz -C /opt/aviary/app
chown -R aviary:aviary /opt/aviary/app
cd /opt/aviary/app
runuser -u aviary -- env HOME=/opt/aviary PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin npm ci --omit=dev
# Notes, the A2A hub log, its policy and the roster live beside the preferences on the data volume;
# older hosts get the variables on deploy.
if [ -f /etc/aviary/aviary.env ]; then
  data_dir=$(dirname "$(sed -n 's/^AVIARY_PREFS=//p' /etc/aviary/aviary.env | tail -n 1)")
  [ -n "$data_dir" ] || data_dir=/mnt/aviary_bridge_data
  if ! grep -q '^AVIARY_NOTES=' /etc/aviary/aviary.env; then
    echo "AVIARY_NOTES=$data_dir/notes.json" >> /etc/aviary/aviary.env
  fi
  if ! grep -q '^AVIARY_SESSION_TITLES=' /etc/aviary/aviary.env; then
    echo "AVIARY_SESSION_TITLES=$data_dir/session-titles.json" >> /etc/aviary/aviary.env
  fi
  if ! grep -q '^AVIARY_A2A_DB=' /etc/aviary/aviary.env; then
    echo "AVIARY_A2A_DB=$data_dir/a2a.db" >> /etc/aviary/aviary.env
  fi
  if ! grep -q '^AVIARY_A2A_POLICY=' /etc/aviary/aviary.env; then
    echo "AVIARY_A2A_POLICY=$data_dir/a2a-policy.json" >> /etc/aviary/aviary.env
  fi
  if ! grep -q '^AVIARY_ROSTER=' /etc/aviary/aviary.env; then
    echo "AVIARY_ROSTER=$data_dir/roster.json" >> /etc/aviary/aviary.env
  fi
  if ! grep -q '^AVIARY_OPERATORS=' /etc/aviary/aviary.env; then
    echo "AVIARY_OPERATORS=$data_dir/operators.json" >> /etc/aviary/aviary.env
  fi
  # Deployment service accounts, by token hash. The value deployed here replaces the previous one, so
  # an empty list revokes every account the deployment had named.
  sed -i '/^AVIARY_SERVICE_ACCOUNTS=/d' /etc/aviary/aviary.env
  if [ -n "__SERVICE_ACCOUNTS__" ]; then
    echo "AVIARY_SERVICE_ACCOUNTS=__SERVICE_ACCOUNTS__" >> /etc/aviary/aviary.env
  fi
  # Which commit this origin runs: replaced on every deploy from the value above, so an empty ref
  # clears the old one instead of reporting a stale commit.
  sed -i '/^AVIARY_BUILD_REF=/d;/^AVIARY_BUILT_AT=/d' /etc/aviary/aviary.env
  if [ -n "__BUILD_REF__" ]; then
    echo "AVIARY_BUILD_REF=__BUILD_REF__" >> /etc/aviary/aviary.env
    echo "AVIARY_BUILT_AT=__BUILT_AT__" >> /etc/aviary/aviary.env
  fi
  # Sign-in email (SES) and onboarding link lifetimes: replaced on every deploy from the values above.
  sed -i '/^AVIARY_EMAIL_BACKEND=/d;/^AVIARY_EMAIL_FROM=/d;/^AVIARY_EMAIL_REGION=/d;/^AVIARY_SIGNIN_TTL_MINUTES=/d;/^AVIARY_AGENT_ONBOARDING_TTL_MINUTES=/d' /etc/aviary/aviary.env
  cat >> /etc/aviary/aviary.env <<'MAILCONF'
AVIARY_EMAIL_BACKEND=ses
AVIARY_EMAIL_FROM="__EMAIL_FROM__"
AVIARY_EMAIL_REGION=__EMAIL_REGION__
AVIARY_SIGNIN_TTL_MINUTES=__SIGNIN_TTL__
AVIARY_AGENT_ONBOARDING_TTL_MINUTES=__AGENT_TTL__
MAILCONF
  chown root:aviary /etc/aviary/aviary.env
  chmod 0640 /etc/aviary/aviary.env
fi
systemctl restart aviary.service
i=0
while [ "$i" -lt 20 ]; do i=$((i + 1)); curl -fsS http://127.0.0.1:4173/healthz >/dev/null && exit 0; sleep 2; done
exit 1
SCRIPT
)
script="${script//__BUCKET__/$bucket}"
script="${script//__KEY__/$key}"
script="${script//__REGION__/$region}"
script="${script//__SERVICE_ACCOUNTS__/$service_accounts}"
script="${script//__EMAIL_FROM__/$email_from}"
script="${script//__EMAIL_REGION__/$email_region}"
script="${script//__SIGNIN_TTL__/$signin_ttl}"
script="${script//__AGENT_TTL__/$agent_onboarding_ttl}"
script="${script//__BUILD_REF__/$build_ref}"
script="${script//__BUILT_AT__/$built_at}"
encoded=$(printf '%s' "$script" | base64 | tr -d '\n')
cmd_id=$(aws ssm send-command --region "$region" --instance-ids "$instance" \
  --document-name "AWS-RunShellScript" \
  --timeout-seconds 300 \
  --comment "Deploy Aviary bridge" \
  --parameters "{\"commands\":[\"echo $encoded | base64 -d > /tmp/aviary-deploy.sh && bash /tmp/aviary-deploy.sh\"]}" \
  --query "Command.CommandId" --output text)
echo "ssm command $cmd_id"
for _ in $(seq 1 60); do
  status=$(aws ssm get-command-invocation --region "$region" --command-id "$cmd_id" --instance-id "$instance" --query Status --output text 2>/dev/null || true)
  case "$status" in
    Success) echo "deployed"; exit 0 ;;
    Failed|TimedOut|Cancelled) echo "deploy failed: $status" >&2; aws ssm get-command-invocation --region "$region" --command-id "$cmd_id" --instance-id "$instance" --query StandardErrorContent --output text >&2; exit 1 ;;
  esac
  sleep 3
done
echo "timed out waiting for SSM command $cmd_id" >&2
exit 1
