# Public hosting on DigitalOcean

> For a manual single-server deployment (Node + systemd, TLS reverse proxy, authentication, roster
> and runtime tokens), start with [`docs/DEPLOY.md`](../../docs/DEPLOY.md). This directory is an
> optional Terraform reference for a DigitalOcean host plus an AWS delivery layer.

This provisions a single droplet that runs the Aviary bridge behind Caddy, with a persistent
DigitalOcean volume for `data/`. It is the infrastructure layer only: deploying a running instance
and mirroring releases to it is a separate private CD outside this repository. Terraform has no
apply workflow here on purpose.

```
Internet 443 ──▶ Caddy (TLS, WebSocket, SSE) ──▶ 127.0.0.1:4173 (bridge)
                                                  agents ──WSS──▶ bridge
```

## What it creates

- Ubuntu 24.04 droplet (`s-1vcpu-2gb` by default) in `sgp1`.
- A 10 GB ext4 volume mounted at `/mnt/aviary_bridge_data` (auth DB, control plane, audit log, runtime-token hashes,
  avatars, preferences, the auth signing secret).
- A cloud firewall: 22 (key-only), 80, 443. No 4173/920x/9218 is public.
- Caddy with automatic TLS; `flush_interval -1` so SSE is not buffered; WebSocket upgrades work.
- systemd `aviary.service` running as `aviary`, bound to `127.0.0.1` (`AVIARY_HOST`).
- A `deploy` user (unprivileged, scoped sudo) for GitHub Actions, plus:
  - `sudo /usr/local/sbin/aviary-set-fleet < fleet.json`
  - `sudo /usr/local/sbin/aviary-token <agent>`
- fail2ban, key-only SSH, an empty roster so the bridge can start before agents exist.

## Prerequisites

- Terraform >= 1.6.
- The legacy DigitalOcean resources remain in the same root until retired; export
  `DIGITALOCEAN_TOKEN` when planning the full root, or work from a state that already contains them.
- AWS credentials for the delivery layer for local applies (`AWS_ACCESS_KEY_ID` /
  `AWS_SECRET_ACCESS_KEY`, or an AWS profile) with permissions for S3, CloudFront, ACM, Route 53,
  IAM, SSM and TLS. CI uses GitHub OIDC (`AWS_DEPLOY_ROLE_ARN`) instead of stored AWS keys; the
  `ci` validation job needs no credentials.
- A hostname whose A record will point at the droplet.
- An SSH key already on your DigitalOcean account (`admin_ssh_key_name`) for root, and a separate
  `deploy` key pair for CI. The private half of the deploy key goes into the `DEPLOY_SSH_KEY` secret.
  Referencing the existing DO key by name avoids the 422 "SSH Key is already in use" on apply.

## Apply

```bash
cd infra/terraform
cp terraform.tfvars.example terraform.tfvars
$EDITOR terraform.tfvars          # domain, both public keys
terraform init
terraform plan
terraform apply
```

State is local and gitignored. For a team, configure a remote backend (Terraform Cloud, or S3/Spaces)
before the first apply; run `terraform plan` locally against the real state, not from an empty CI
state.

DNS: either set `manage_dns = true` with `dns_zone`/`dns_name`, or create an A record for `domain`
pointing at the output `ipv4_address`. Caddy needs DNS to resolve before it can obtain a certificate.

## GitHub configuration

Repository **variables** (non-secret):

| variable | value |
|---|---|
| `AVIARY_DOMAIN` | the public hostname, e.g. `aviary.example.com` |
| `AVIARY_ADMIN_SSH_KEY_NAME` | name of the existing DigitalOcean SSH key |
| `AVIARY_DEPLOY_SSH_PUBLIC_KEY` | the deploy public key |
| `AVIARY_ADMIN_EMAIL` | optional bootstrap admin email |
| `AVIARY_EMAIL_FROM` | optional SES sender for sign-in links; defaults to `Aviary <no-reply@aviary.example.com>` (use a sender on a verified SES domain in a real deployment) |
| `AVIARY_EMAIL_REGION` | optional SES region; defaults to `ap-northeast-1` |
| `AVIARY_SIGNIN_TTL_MINUTES` | optional human sign-in link lifetime; defaults to `30` |
| `AVIARY_AGENT_ONBOARDING_TTL_MINUTES` | optional agent onboarding link lifetime; defaults to `60` |

Repository **secrets**:

| secret | value |
|---|---|
| `DIGITALOCEAN_TOKEN` | for a manual `terraform plan` with the DigitalOcean provider |
| `DEPLOY_HOST` | droplet IP or hostname |
| `DEPLOY_USER` | `deploy` (or omit; defaults to `deploy`) |
| `DEPLOY_SSH_KEY` | private key matching `AVIARY_DEPLOY_SSH_PUBLIC_KEY` |
| `DEPLOY_KNOWN_HOSTS` | `ssh-keyscan -H <ip>` output |
| `AVIARY_FLEET_JSON` | optional deployment roster, installed by the private deployment CD |
| `AVIARY_SERVICE_ACCOUNTS` | repository **variable**, not a secret: deployment service accounts as `<id>=<sha256 of the token>,…`. A hash cannot authenticate anyone; the plaintext stays with the automation that uses it. The value deployed is the whole list — clearing it revokes every account. A service account administers configuration through `/api/admin/*`; people, sign-in links and trust stay with a human administrator (`docs/MULTI-USER.md` §2.1) |

Create a `production` environment with required reviewers so the private deployment CD cannot run
unapproved.

## First deploy

The private deployment CD (outside this repository) runs the equivalent of:

1. runs the JS/Python gate and builds `dist/`;
2. rsyncs `server/`, `dist/`, `package*.json` to `/opt/aviary/app`;
3. writes the roster from `AVIARY_FLEET_JSON` if present;
4. runs `npm ci --omit=dev` on the droplet (native `better-sqlite3` builds there);
5. restarts `aviary.service`, polls `/healthz`, then checks `https://<domain>/healthz`.

The bridge has no agents until the roster exists. `/healthz` is liveness; `/api/health` is readiness
and stays 503 until every rostered agent answers.

## Runtime tokens and cutover

On the droplet, one token per agent:

```bash
ssh deploy@<ip> 'sudo /usr/local/sbin/aviary-token fennel'
```

The token is printed once; only its SHA-256 is stored. Put it in the agent's plugin config together
with `bridge: https://<domain>` (the plugin converts `http` to `ws`/`wss`). Restart the plugin; a
`dsh-*` restart ends its running turn. Verify the bridge log's `runtime <id> connected` and
`/api/health`.

Cutover from the `.20` bridge:

- Keep `.20` running until every adapter on the new bridge lists its sessions.
- Copy `data/` if preserving people/grants (`auth.db`, `control-plane.json`, `runtime-tokens.json`,
  `avatars`, `preferences.json`). Passkeys are bound to the WebAuthn RP ID — the new domain means
  everyone re-registers; the admin can issue passkey links from the People page. The PWA re-installs
  at the new origin; the Mac client's `AVIARY_URL` changes.
- The runtime token store is per bridge; mint new tokens for the new host.

## Operations

- `systemctl status aviary`, `journalctl -u aviary`, `journalctl -u caddy`.
- `curl https://<domain>/healthz` (liveness), `/health` (public fleet readiness), and `/api/health` (signed-in fleet detail).
- The auth secret is on the data volume (`/mnt/aviary_bridge_data/auth.secret`, 0600). Back up the volume;
  a rebuilt droplet with the same volume keeps sessions and passes.
- Droplet backups are enabled by default (`enable_backups`); volume snapshots are not automated.
- SSH is key-only with fail2ban. `ssh_cidrs` defaults to the world because GitHub-hosted runners have
  dynamic addresses; restrict it if you use a fixed-egress runner. The deploy user can write the app
  and restart the service, nothing else.
- `terraform destroy` destroys the droplet and the volume. Snapshot the volume first if the data
  matters.


## Full AWS delivery + origin stack

The same Terraform root provisions the delivery layer and the AWS origin VM:

- Route 53: `origin.<domain>` aliases the ALB, `next.<domain>` aliases CloudFront, `files.<domain>` aliases
  the private-files CloudFront distribution; production alias records exist only with `cutover = true`
  (default `false`).
- A dedicated VPC in `ap-southeast-1` with two public subnets, an internet gateway and route tables.
- An EC2 instance (`t4g.small` by default) with an encrypted 20 GB root disk and a separate encrypted
  EBS data volume mounted at `/mnt/aviary_bridge_data`. The instance role grants the S3 files bucket and
  SSM parameter access; SSM Session Manager is the admin path. No SSH/HTTP port is open on the VM.
- An internet-facing ALB with a regional ACM certificate for `origin.<domain>`, health checking
  `/healthz` and forwarding port 443 to the VM's bridge on 4173. The ALB security group accepts HTTPS only
  from CloudFront's origin-facing prefix list; the VM security group accepts 4173 only from the ALB.
- CloudFront connects to `https://origin.<domain>` (the ALB) with caching disabled for `/api/*` and
  `/healthz`, all viewer headers except Host forwarded (cookies, Authorization, Origin, query string),
  60 s origin timeouts and compression off for streams. WebSockets work through the ALB origin
  (CloudFront VPC origins do not support WebSockets).
- Private S3 app and files buckets with OAC, versioning, SSE, CORS and quarantine lifecycle rules;
  CloudFront serves `/assets/*` from S3 and signed private files from `files.<domain>`.
- ACM certificate in `us-east-1` for `<domain>`, `next.<domain>` and `files.<domain>` with Route 53 DNS
  validation; CloudFront signed-URL key pair in SSM (`/aviary-bridge/delivery/*`).
- EC2 cloud-init (`origin-cloud-init.yaml.tftpl`) installs Node 24, formats/mounts the data volume,
  writes `/etc/aviary/aviary.env` with the S3/CloudFront settings fetched from SSM, and enables the
  `aviary.service` systemd unit. The application itself is deployed separately over SSM (no Caddy, no
  public SSH).

### Staged rollout

1. Apply with the default `cutover = false` (this creates the VPC/ALB/EC2/EBS/CloudFront/S3 resources
   without changing `aviary.<domain>`'s production DNS record).
2. Migrate `/mnt/aviary_bridge_data` from the old origin (auth DB, `auth.secret`, `control-plane.json`,
   `preferences.json`, `runtime-tokens.json`, avatars, audit log, plus `events.db`/`objects.db` when
   present), deploy `server/`, `dist/` and `package*.json` to `/opt/aviary/app`, run
   `npm ci --omit=dev`, and start `aviary.service` over SSM.
3. Test `https://next.<domain>`: `/healthz`, static assets, auth/cookies, uploads/signed files, SSE
   replay and a WebSocket runtime-channel reconnect.
4. Apply with `-var cutover=true` to point the production Route 53 alias at CloudFront. Existing plugins
   dial `https://<domain>` and reconnect through CloudFront -> ALB -> VM without reconfiguration.
5. Rollback is restoring the production A/AAAA record to the old origin (TTL 300).

The legacy DO resources and their variables remain in the root/state until retired; the AWS origin
uses the `origin_domain`, `origin_instance_type` and `origin_volume_size_gb` variables. The manual
`deploy` workflow now expects repository vars `AVIARY_DOMAIN`, `AVIARY_APP_BUCKET`,
`AVIARY_FILES_BUCKET`, `AVIARY_CLOUDFRONT_DISTRIBUTION_ID`, `AVIARY_ORIGIN_INSTANCE_ID`,
`AWS_REGION` and `AWS_DEPLOY_ROLE_ARN`; it assumes the role through GitHub OIDC (no long-lived AWS
keys in GitHub) and deploys via S3 + SSM Run Command. The role is `aviary-deploy` (trust:
GitHub OIDC, subject limited to this repo's `production` environment / `master`). Sign-in links are
emailed through SES in `ses_region` (Terraform variable; default `ap-northeast-1`); apply the
`bridge_vm` IAM policy so the EC2 role has `ses:SendEmail` before relying on delivery — without it the
console still returns the link to copy.

Production cutover is complete (`cutover = true` in the local tfvars/state): `aviary.example.com`
aliases CloudFront. Keep `cutover = true` on future applies so the production records are not
destroyed.

## Not covered here

- Public self-service sign-up (humans are added by an admin with their name and email; the magic
  link is emailed through SES when configured, otherwise returned for the admin to copy).
- DNS when the zone is not at DigitalOcean.
- Agent enrollment; runtime tokens are minted by the operator for now.
- App tokens for a system-browser desktop sign-in; the desktop client currently loads the same origin.
