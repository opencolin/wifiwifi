# WifiWifi — MVP Architecture Plan

**Goal:** Zero-friction network monitoring that definitively separates **Local Wi-Fi / LAN** issues from **Modem / Router-Link** and **ISP (e.g., Comcast) / WAN** issues — and produces undeniable, shareable evidence (live dashboard, PDF report, and escalation copy).

---

## 1. System Overview

```text
┌─────────────────────────────────────────────┐
│  User's Home (Mac / Linux / Pi / OpenClaw)  │
│                                             │
│  [Lightweight Local Agent]                  │
│   ├─ Auto-detects: Router, Modem, ISP hop   │
│   ├─ Pings all hops every 5s (+ Wi-Fi info) │
│   ├─ Runs traceroute/mtr on loss spikes     │
│   └─ Buffers locally in SQLite/JSONL        │
└──────────────────────┬──────────────────────┘
                       │ HTTPS POST /api/ingest
                       │ (every 60s, or on reconnect)
                       ▼
┌─────────────────────────────────────────────┐
│  Web App + API (Next.js / FastAPI)          │
│                                             │
│   ├─ Ingest API (auth via probe token)      │
│   ├─ Heartbeat Watchdog (flags silent dead) │
│   ├─ Fault Attribution Engine (rules)       │
│   ├─ Digest / Alert Worker (email/SMS)      │
│   └─ AI Report Generator (optional layer)   │
└──────────────────────┬──────────────────────┘
                       ▼
┌─────────────────────────────────────────────┐
│  Database (Postgres / Supabase / SQLite)    │
│   probes · rollups · incidents · traces     │
└──────────────────────┬──────────────────────┘
                       ▼
┌─────────────────────────────────────────────┐
│  Website (Public Share Link + Dashboard)    │
│   ├─ Live verdict: Wi-Fi vs. Modem vs. ISP  │
│   ├─ Synchronized multi-hop latency chart   │
│   ├─ Incident timeline + mtr evidence       │
│   └─ 1-click "ISP Evidence PDF / FCC Draft" │
└─────────────────────────────────────────────┘
```

---

## 2. Local Agent (The Collector)

A single lightweight script or binary (Python stdlib for v1, or compiled Go binary) distributed via:
- **1-line CLI:** `curl -sSL https://yoursite.com/install.sh | sh` (macOS, Linux, Raspberry Pi)
- **OpenClaw Skill:** Same collector wrapped so OpenClaw users can launch and link monitoring conversationally
- **v2:** macOS/Windows menu bar app

### Responsibilities
1. **Auto-discover targets on startup** (zero manual IP config):
   - Default gateway / router (e.g., `192.168.86.1`)
   - Cable modem IP (`192.168.100.1` or `10.0.0.1`, if reachable)
   - First ISP hop (hop 2–3 from `traceroute -n -m 4 1.1.1.1`, re-checked periodically)
   - Public targets (`1.1.1.1`, `8.8.8.8`)
   - Connection metadata: `ethernet` vs. `wifi` (+ RSSI, noise, BSSID on Wi-Fi), public IP/ASN (e.g., `AS7922 Comcast`)
2. **Continuous collection & batching:**
   - Synchronized pings across all targets every 5 seconds (catches 5–15s micro-dropouts)
   - Aggregates into **1-minute rollups** + logs discrete **incidents** (3+ consecutive drops or >2% loss)
   - On `ISP_WAN` or `MODEM_OR_WAN_CABLE` incidents, runs a one-shot `mtr` (or `traceroute`) to `1.1.1.1`
3. **Offline-first buffering:**
   - Stores unsent batches in a local queue (`queue.jsonl` / SQLite)
   - Flushes automatically when connectivity returns so outage windows have zero data gaps

---

## 3. Ingest Payload & Fault Attribution

### `POST /api/ingest`
Authenticated with a per-probe bearer token:

```json
{
  "probe_id": "prb_9x8k2",
  "connection_type": "ethernet",
  "isp_asn": "AS7922",
  "isp_name": "Comcast",
  "rollups": [
    {
      "minute_utc": "2026-12-22T19:00:00Z",
      "targets": {
        "router":  { "ip": "192.168.86.1",  "sent": 12, "lost": 0, "p50_ms": 1.1, "max_ms": 2.4 },
        "modem":   { "ip": "192.168.100.1", "sent": 12, "lost": 0, "p50_ms": 2.3, "max_ms": 4.1 },
        "isp_hop": { "ip": "96.120.x.x",    "sent": 12, "lost": 4, "p50_ms": 14.2, "max_ms": 88.0 },
        "cf":      { "ip": "1.1.1.1",       "sent": 12, "lost": 4, "p50_ms": 15.0, "max_ms": 91.2 },
        "google":  { "ip": "8.8.8.8",       "sent": 12, "lost": 4, "p50_ms": 16.4, "max_ms": 95.1 }
      }
    }
  ],
  "incidents": [
    {
      "start_utc": "2026-12-22T19:00:15Z",
      "end_utc": "2026-12-22T19:00:35Z",
      "cause": "ISP_WAN",
      "trace_snapshot": "..."
    }
  ]
}
```

### Deterministic Attribution Rules (Server-Side)
- `router` loss > 2% or latency spike > 50ms → **`LOCAL_WIFI_LAN`**
- `router` clean, `modem` loss > 2% → **`MODEM_OR_WAN_CABLE`**
- `router` & `modem` clean, `isp_hop` + (`cf` & `google`) loss > 2% → **`ISP_WAN`**
- `router`, `modem`, `isp_hop` clean, only 1 external target drops → **`UPSTREAM_TARGET`**
- Heartbeat watchdog: server misses heartbeats for > 2 min, then receives buffered `ISP_WAN` logs → confirms **Total ISP Outage**

---

## 4. Database Schema (4 Tables)

1-minute rollups keep storage tiny (~1,440 rows/day per probe):

1. **`probes`**
   `id`, `token_hash`, `user_email`, `share_slug`, `isp_name`, `isp_asn`, `zip_prefix` (optional, for future neighborhood correlation), `connection_type`, `last_seen_at`, `created_at`
2. **`rollups`**
   `probe_id`, `minute_utc`, `router_loss`, `router_p50`, `modem_loss`, `modem_p50`, `isp_loss`, `isp_p50`, `ext_loss`, `ext_p50`, `ext_max`
3. **`incidents`**
   `id`, `probe_id`, `start_utc`, `end_utc`, `duration_sec`, `cause` (`LOCAL_WIFI_LAN` | `MODEM_OR_WAN_CABLE` | `ISP_WAN` | `UPSTREAM_TARGET`), `peak_loss_pct`, `summary`
4. **`traces`**
   `id`, `incident_id`, `captured_at`, `raw_output`

---

## 5. Website UX (3 Core Screens for MVP)

1. **Zero-Friction Start Page (`/`)**
   - Enter email (or start anonymously) → immediately generates a 1-line install command with probe token baked in + live dashboard URL (`/p/<share_slug>`).
2. **Live Diagnostic Dashboard (`/p/<share_slug>`)**
   - **Verdict Banner:** *"Last 24h: Your Wi-Fi was 100% healthy. Comcast dropped 6 times (24m total)."*
   - **Multi-Hop Timeline Chart:** Router vs. Modem vs. Internet on the same time axis.
   - **Incident Table:** Exact local + UTC timestamps, duration, attributed cause badge, expandable `mtr`/`traceroute` proof.
3. **Shareable Evidence Report (`/p/<share_slug>/report` + PDF export)**
   - Clean, printable report formatted for **ISP Tier-2 support** or an **FCC Broadband Consumer Complaint**.
   - **Optional AI Layer (OpenClaw / LLM):** Generates a ready-to-paste support chat script or FCC complaint narrative grounded strictly in the `incidents` table.

---

## 6. Role Split: Agent vs. Website vs. OpenClaw

| Layer | Owner | Responsibility |
|---|---|---|
| **Collector** | Local script / daemon (also packaged as an OpenClaw skill) | Deterministic pinging, auto-discovery, offline queue, JSON ingest |
| **Website** | Web app + Postgres | Storage, fault attribution, charts, heartbeat watchdog, email digests, shareable PDF report |
| **AI / OpenClaw** | Narrative & action layer | Plain-English incident summaries, support chat scripts, FCC complaint drafts, ad-hoc Q&A |

---

## 7. Recommended MVP Stack & Build Order

- **Web + API:** Next.js (App Router) or FastAPI + lightweight frontend
- **Database:** Postgres (Supabase or Neon)
- **Email alerts / hourly digests:** Resend or Postmark
- **Agent:** Single-file Python script (stdlib only, zero `pip install`)

### 3-Day Build Plan
1. **Day 1:** Local Python collector (auto-discovery, synchronized ping loop, offline JSONL buffer) + `POST /api/ingest` + Postgres schema.
2. **Day 2:** Dashboard (`/p/<share_slug>`) with Verdict Banner, 24h multi-hop latency/loss chart, and Incident Table.
3. **Day 3:** Hourly/incident email digests + printable ISP Evidence Report (`/p/<share_slug>/report`) + 1-line installer + OpenClaw skill wrapper.

### Post-MVP Ideas
- **Neighborhood / Node Correlation:** Group anonymized drops by ISP ASN + ZIP prefix to prove neighborhood-wide Comcast node outages.
- **Modem Signal Scraping:** Optionally read DOCSIS SNR, upstream power, and T3/T4 timeouts from `192.168.100.1`.
- **Desktop Menu Bar App:** Native macOS/Windows wrapper for non-technical users.
