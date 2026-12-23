# WifiWifi

WifiWifi measures where loss first appears on your connection and packages the evidence for support. `/p/299-fremont` and `/p/1218-fulton` are seeded on first boot. `/demo` opens four simulated scenarios without touching live data.

## Run locally

Use Python 3.9+ (3.12 on Render):

```sh
python3 -m venv .venv
.venv/bin/pip install --only-binary=:all: -r requirements.txt
.venv/bin/python server.py
```

Open **http://127.0.0.1:8000/**. SQLite defaults to `./data/wifiwifi.db`. To send a real ten-second burst without printing the seed token:

```sh
WIFIWIFI_PROBE_TOKEN="$(.venv/bin/python server.py token 299-fremont)" \
  python3 agent.py --url http://127.0.0.1:8000 --once
```

View `/p/299-fremont` or fetch `/api/probes/299-fremont/dashboard?range=24h`. The monitor page refreshes every 30 seconds. Without `--once`, the agent checks targets every five seconds and sends one-minute batches after its first ten-second burst. Keep it running on a machine that stays awake. Inspect scripts before downloading or executing them via the provided command.

The collector uses Python stdlib and OS `ping`; `traceroute` and `mtr` are optional. Modem, ISP hop, and Wi-Fi RSSI are only reported when discoverable. The collector does not use a third-party ISP identity service: supply `--isp-name`, `--isp-asn`, and optionally `--public-ip` if known. Unsent batches are queued in `~/.local/state/wifiwifi/` (or `$XDG_STATE_HOME/wifiwifi/`). `--queue PATH` overrides the buffer file.

## Deploy to Render

Create a Render Blueprint from `render.yaml`. It installs binary wheels, generates a private `APP_SECRET`, and checks `/healthz`. The exact start command is:

```sh
gunicorn --preload --bind 0.0.0.0:$PORT --workers 1 --threads 4 'server:create_app()'
```

**Render Free uses an ephemeral filesystem:** SQLite telemetry, created probes, and their credentials can be lost when the service stops or redeploys. The seeded tokens remain unchanged as long as the generated `APP_SECRET` or explicit overrides stay the same. Set `DATABASE_URL` to an attached PostgreSQL service’s internal URL for durable data. Changing storage does not copy existing SQLite data.

| Environment variable | Purpose |
| --- | --- |
| `PORT` | Listener port; injected by Render. Local `server.py` defaults to `8000`. |
| `APP_SECRET` | Private stable seed for built-in probe tokens. Render Blueprint generates this; locally a private file under `DATA_DIR` is created if unset. For manual Render provisioning, set this or both explicit tokens. |
| `PROBE_TOKEN_1218_FULTON`, `PROBE_TOKEN_299_FREMONT` | Optional overrides; keep these private and distinct. |
| `DATABASE_URL` | PostgreSQL connection URL. Leave unset to use SQLite. If set, database errors fail startup instead of silently writing to SQLite. |
| `DATA_DIR` | Alternate local directory for `wifiwifi.db` and the local application secret. |
| `PROBE_CREATE_KEY` | Optional creation key. The form prompts for it when required. Set it on public deployments to restrict probe creation. |
| `PUBLIC_BASE_URL` | Optional public HTTPS origin override for install artifacts returned by the API. |

For seeded probes, set a known override in Render and share it privately with the person installing the collector. Alternatively, run `python server.py token <slug>` locally with the Render-generated `APP_SECRET` in your environment. Save new probe tokens from the creation dialog; list and dashboard endpoints never return them. Probe labels, addresses of monitored hops, and submitted traces are **public** when the app is publicly accessible. Do not put private identifying information in probe labels or trace payloads. Host info and public IP metadata are not returned.

## API

- `GET /healthz` → `{"ok":true}`.
- `GET /api/probes` → public probe summaries. Offline means no heartbeat received in the last 150 seconds.
- `POST /api/probes` accepts `{"label":"Office","location":"Office"}` and returns the one-time token, slug, dashboard URL, prompt, and CLI command. Optional fields: `slug` and `owner`. Send `X-Probe-Create-Key` if configured.
- `GET /api/probes/:slug/dashboard?range=24h|7d` → verdict, path measurements, timeline samples, incidents/traces, call quality, and drafts. No synthetic fallback.
- `POST /api/ingest` with `Authorization: Bearer …` (or `X-Probe-Token`) accepts metadata and rollups. Re-sending a rollup with the same start replaces it instead of inflating counts. Example:

  ```json
  {
    "connection_type": "ethernet",
    "isp_name": "Comcast",
    "isp_asn": "AS7922",
    "rollups": [{
      "minute_utc": "2026-12-22T18:00:00Z",
      "targets": {
        "router": {"ip": "192.168.86.1", "sent": 12, "lost": 0, "p50_ms": 1.2},
        "isp_hop": {"ip": "96.120.1.2", "sent": 12, "lost": 2, "p50_ms": 21},
        "cf": {"ip": "1.1.1.1", "sent": 12, "lost": 2, "p50_ms": 24},
        "google": {"ip": "8.8.8.8", "sent": 12, "lost": 2, "p50_ms": 26}
      }
    }]
  }
  ```

  Use a fresh UTC timestamp and optional `start_utc`, `end_utc` or `duration_sec` for intervals other than a minute. Add an `incidents` array for collector-attributed events; `trace_snapshot` text can be attached to incidents or rollups. The server groups adjacent abnormal rollups and attributes ISP-side fault only when loss is corroborated at the monitored ISP hop and both public targets. Isolated or uncorroborated public-target failures are labeled upstream / unconfirmed. Missing monitor data is not treated as an outage.
