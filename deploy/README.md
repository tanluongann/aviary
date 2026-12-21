# deploy — example server files

For the full server deployment guide — Node service, systemd, HTTPS reverse proxy, authentication,
fleet roster, runtime tokens, backups and upgrades — see [`docs/DEPLOY.md`](../docs/DEPLOY.md).

- **`aviary.service`** — a sample systemd unit. It expects the built application at `/opt/aviary/app`,
  the roster at `/etc/aviary/fleet.json`, and deployment configuration (including auth secrets and
  optional SES mail settings) in `/etc/aviary/aviary.env`; see `docs/DEPLOY.md`.
- **`aerie-aviary.yaml`** — an example aerie plugin configuration for the outbound runtime channel.
  Copy it to the agent's plugin directory and fill `bridge`, `token` and `runtime`; the token is
  minted on the bridge host with `node server/admin-cli.mjs runtime-token --agent <id>`.

Instance-specific values (domains, buckets, credentials, rosters, service accounts) are deployment
configuration and never belong in this repository.
