# deploy — what actually runs

These are the files that are installed on the hosts, committed so a rebuild is a copy and not a memory.
The unit is the installed record on agent-host; the aerie YAML is the record for aerie-host. The old SSH
tunnel unit is retired: a runtime dials the bridge now, never the other way round.

For a public DigitalOcean host (Caddy + a persistent data volume + manual GitHub deploy), see
[`infra/terraform/README.md`](../infra/terraform/README.md).

## agent-host

```bash
sudo install -m 644 -o root -g root fleet.json /etc/aviary/fleet.json   # the deployment's own roster
sudo cp deploy/aviary.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now aviary.service
```

- **`aviary.service`** — the bridge: serves `dist/` and `/api` on one origin, `0.0.0.0:4173`,
  `User=aviary`, `Restart=always`. It accepts the runtimes' outbound channels, answers their HTTP contract
  through adapters, and keeps no harness storage: it does not read `~/.dsh`, the session logs, or mint an
  RPC grant. The fleet roster is `server/fleet.json` in this checkout (add or retire an agent there; the
  bridge re-reads it, no restart); set `Environment=AVIARY_FLEET=/etc/aviary/fleet.json` in the unit to
  keep the roster outside the repo. Portraits an agent declares are copied into `data/avatars/` beside
  the checkout (gitignored; set `Environment=AVIARY_AVATARS=/var/lib/aviary/avatars` to keep them
  elsewhere) — the service user needs to be able to create that directory.
- **The runtime channel** — each plugin opens one outbound WebSocket to `/api/runtimes/channel` with a
  per-agent token, and the bridge answers that plugin's ordinary HTTP contract on it. Mint a token per
  agent on the host (the plaintext is printed once; `data/runtime-tokens.json` keeps only its SHA-256):

  ```bash
  cd ~/repos/aviary
  AVIARY_FLEET=/etc/aviary/fleet.json node server/admin-cli.mjs runtime-token --agent fennel
  ```

  Put `bridge`, that `token`, and `rpc` (the harness's own `session/list` port, 9201–9207) in the agent's
  profile patch (`cordis.patch.yml`), and `bridge` + `token` in
  `/etc/aerie/agents/coral/plugins/aviary.yaml` for Coral (use an address this host can reach —
  `http://127.0.0.1:4173` on agent-host, the LAN/tailnet URL from another machine). Do not set `port`
  unless you want the debug HTTP listener; production is channel-only. Restart the bridge first, then
  each `dsh-<agent>` (a restart ends its running turn), then Coral (`aerie agent restart coral` after
  checking her tasks). Until a plugin reconnects, its agent reads `down`.
- **Finishing the migration** — this deployment has already done it; for a new one, once every runtime
  shows `endpoint: "channel"` on `/api/agents`, drop `plugin`, `endpoint`, `sshHost` and the roster's
  `rpc` (the plugin config owns that port now) and set `Environment=AVIARY_LEGACY_PLUGINS=0` in
  `aviary.service`. Then retire the old tunnel:

  ```bash
  sudo systemctl disable --now aviary-aerie-tunnel.service
  sudo rm /etc/systemd/system/aviary-aerie-tunnel.service
  sudo systemctl daemon-reload
  ```

- **HTTPS for the microphone** — `getUserMedia` exists only in a secure context, so voice input needs
  the tailnet door. The tailnet owner enables Serve once in the admin console; on agent-host:
  `sudo tailscale serve --bg --yes 4173`, then check `tailscale serve status` and open the
  `https://<host>.<tailnet>.ts.net/` URL it prints (here `https://agent-host.example.ts.net/`).
  The plain `http://192.0.2.20:4173` door remains for text/media/stop; the mic feature-detects itself
  off there.

Verify:

```bash
systemctl is-active aviary.service
curl -s localhost:4173/healthz
curl -s localhost:4173/health | jq '{ok}'
curl -s localhost:4173/api/agents | jq -r '.[] | "\(.id) \(.runtimes[0].implementation) \(.runtimes[0].endpoint // "-")"'
```

`/healthz` is liveness. `/health` is the **public** readiness check: `200` only when every rostered
runtime answers and can be read, but it carries **no agent list**. The detailed `GET /api/health`
requires a signed-in principal and only lists agents that principal can read — an administrator sees
the whole fleet, a member sees their grants. `read: plugin` (and `endpoint: "channel"`) for every
agent is the proof that the runtimes dialled in; `down` means one has not reconnected, and `file`/`cli`
means a legacy path is serving and the debt is real again.

### Updating the checkout

The deployed checkout is a **mirror**, not a second workspace: it pulls; it does not push by habit.
`origin` is HTTPS (`https://github.com/example/aviary.git`) and the host's `gh` is authenticated at
the default `~/.config/gh` (user `aviary-deploy`). `gh auth setup-git` installed the standard credential
helper in `~/.gitconfig`; no token is written into the remote or the repo. The old remote failed because
git had no helper, even though `gh` was logged in — its config had been living in a migration overlay at
`~/mconfig/.config/gh`, which non-interactive sessions never saw. It was moved to the default on
2026-12-08. To check the login: `gh auth status`; to reinstall the helper: `gh auth setup-git`. A
read-only deploy key is the fallback if the host's `gh` auth is ever unavailable. A deploy is:

```bash
cd ~/repos/aviary
git pull --ff-only
npm ci --no-audit --no-fund      # only when package-lock.json changed
npm run build                    # dist/ is served per request; no restart for dist alone
sudo systemctl restart aviary.service   # only when server/ changed
# only when harness-plugin/ changed and the fleet is quiet:
sudo systemctl restart dsh-fennel dsh-willow dsh-hazel dsh-grove dsh-juniper dsh-maple
```

A pull that is not fast-forwardable is a mistake to inspect, not to force. `host-backup-2026-12-08`
keeps the old host-only commits. The profiles' `dsh-aviary` links point into this checkout, so a plugin
change is live only after the `dsh-*` restart above.

### DSH plugin (`harness-plugin/`)

The profiles install the checkout by link (`"dsh-aviary": "link:/home/aviary/repos/aviary/harness-plugin"`),
so a `git pull` is the deployment; each instance loads the new code on restart:

```bash
sudo systemctl restart dsh-fennel dsh-willow dsh-grove dsh-juniper dsh-maple dsh-hazel
curl -s 127.0.0.1:9211/describe | jq '{capabilities}'   # attachments, files, artifacts, media, theme (no voice)
```

**These restarts end live turns.** Do it when the fleet is quiet, and only after the window has the
matching client. The bridge reads `voice` only when a harness advertises it; DSH deliberately does not
(its providers cannot represent audio, and the part would poison later turns).

## aerie-host (coral)

```bash
sudo install -d -m 755 /opt/aerie/plugin/aviary
scp aerie-plugin/plugin.py aerie-plugin/plugin.yaml coral:/tmp/
ssh coral 'sudo install -m 644 /tmp/plugin.py /tmp/plugin.yaml /opt/aerie/plugin/aviary/'
scp deploy/aerie-aviary.yaml coral:/etc/aerie/agents/coral/plugins/aviary.yaml
ssh coral '... agents.restart coral ...'   # see aerie-plugin/README.md
curl -s coral:9218/describe                  # over the tunnel, from the bridge host
```

`/opt/aerie` is a deploy target, not a git checkout (`no .git`), so this directory is the only record of
the plugin's installed shape besides the aviary repo itself.
