#!/usr/bin/env python3
import argparse
import hashlib
import ipaddress
import json
import os
import platform
import re
import shutil
import statistics
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


DARWIN = platform.system() == "Darwin"
EXTERNAL = {"cf": "1.1.1.1", "google": "8.8.8.8"}
MODEMS = ("192.168.100.1", "10.0.0.1")
INTERVAL = 5
MAX_QUEUE = 8 * 1024 * 1024
AIRPORT = "/System/Library/PrivateFrameworks/Apple80211.framework/Versions/Current/Resources/airport"


def command(args, timeout):
    try:
        proc = subprocess.run(args, capture_output=True, text=True, errors="replace", timeout=timeout,
                              env={**os.environ, "LC_ALL": "C"})
        return proc.stdout
    except subprocess.TimeoutExpired as error:
        return (error.stdout or b"").decode(errors="replace")
    except OSError:
        return ""


def address(raw):
    try:
        result = ipaddress.ip_address(raw)
        return str(result) if result.version == 4 and not result.is_loopback else None
    except ValueError:
        return None


def route():
    if DARWIN:
        output = command(["/sbin/route", "-n", "get", "default"], 2)
        gateway = re.search(r"gateway:\s+(\S+)", output)
        interface = re.search(r"interface:\s+(\S+)", output)
    else:
        output = command(["ip", "-4", "route", "get", EXTERNAL["cf"]], 2)
        gateway = re.search(r"\bvia\s+(\S+)", output)
        interface = re.search(r"\bdev\s+(\S+)", output)
        if not output:
            try:
                for line in Path("/proc/net/route").read_text().splitlines()[1:]:
                    name, target, hop, flags, *_ = line.split()
                    if target == "00000000" and int(flags, 16) & 2:
                        return address(str(ipaddress.IPv4Address(bytes.fromhex(hop)[::-1]))), name
            except (OSError, ValueError):
                pass
    return address(gateway[1]) if gateway else None, interface[1] if interface else None


def link_type(interface):
    if not interface:
        return None
    if DARWIN:
        output = command(["/usr/sbin/networksetup", "-listallhardwareports"], 3)
        hardware = re.findall(r"Hardware Port: ([^\n]+)\nDevice: (\S+)", output)
        port = next((label.lower() for label, name in hardware if name == interface), "")
        if "wi-fi" in port or "airport" in port:
            return "wifi"
        if "ethernet" in port or "lan" in port:
            return "ethernet"
        return None
    device = Path("/sys/class/net") / interface
    if (device / "wireless").exists() or (device / "phy80211").exists() or interface.startswith(("wl", "wlan")):
        return "wifi"
    if (device / "device").exists() or interface.startswith(("eth", "en")):
        return "ethernet"
    return None


def wifi_rssi(interface):
    if not interface:
        return None
    if DARWIN:
        output = command([AIRPORT, "-I"], 2)
        signal = re.search(r"agrCtlRSSI:\s*(-?\d+)", output)
        if not signal:
            output = command(["/usr/bin/wdutil", "info"], 2)
            signal = re.search(r"RSSI\s*:\s*(-?\d+)\s*dBm", output)
    else:
        output = command(["iw", "dev", interface, "link"], 2)
        signal = re.search(r"signal:\s*(-?\d+)\s*dBm", output)
        if not signal:
            try:
                output = Path("/proc/net/wireless").read_text()
                signal = re.search(rf"^\s*{re.escape(interface)}:\s+\S+\s+\S+\s+(-?\d+)", output, re.M)
            except OSError:
                pass
    value = int(signal[1]) if signal else None
    return value if value is not None and -120 <= value < 0 else None


def ping(host):
    # macOS takes just over 2 s to report an unanswered ping; cutting it off sooner hides the loss.
    output = command(["ping", "-n", "-c", "1", "-W", "1000" if DARWIN else "1", host], 4)
    latency = re.search(r"time[=<]([0-9.]+)\s*ms", output)
    if latency:
        return True, float(latency[1])
    sent = re.search(r"\b1 packets? transmitted\b", output)
    return bool(sent), None


def first_hop(gateway):
    """Time the router with a one-hop trace toward the internet."""
    output = command(["traceroute", "-n", "-m", "1", "-q", "1", "-w", "1", EXTERNAL["cf"]], 3)
    hop = re.search(r"^\s*1\s+(\S+)(?:\s+([0-9.]+)\s*ms)?", output, re.M)
    if not hop:
        return False, None
    return True, float(hop[2]) if hop[1] == gateway and hop[2] else None


def router_timer(gateway):
    """Some routers and guest networks ignore pings but still answer a trace. Pick what gets a reply."""
    if (not gateway or any(ping(gateway)[1] is not None for _ in range(3))
            or not any(first_hop(gateway)[1] is not None for _ in range(3))):
        return ping
    print("The router ignores pings; timing it with a one-hop trace.", flush=True)
    return first_hop


def traceroute(hops, timeout):
    return command(["traceroute", "-n", "-m", str(hops), "-q", "1", "-w", "1", EXTERNAL["cf"]], timeout).strip()


def discover_extras(gateway):
    modem = next((host for host in MODEMS if host != gateway and ping(host)[1] is not None), None)
    for line in traceroute(8, 8).splitlines():
        match = re.match(r"\s*(\d+)\s+((?:\d{1,3}\.){3}\d{1,3})\b", line)
        if not match or int(match[1]) < 2:
            continue
        host = address(match[2])
        # Skip hops that never answer pings, which would otherwise read as 100% ISP loss.
        if host and host not in (gateway, *MODEMS, *EXTERNAL.values()) and any(
                ping(host)[1] is not None for _ in range(3)):
            return modem, host
    return modem, None


def trace_snapshot():
    output = ""
    if shutil.which("mtr"):
        output = command(["mtr", "-n", "-r", "-c", "3", "-m", "8", EXTERNAL["cf"]], 5).strip()
    if not output:
        output = traceroute(6, 5)
    return output[:8000]


def stamp(timestamp):
    return datetime.fromtimestamp(timestamp, timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def summarize(samples, rssi):
    targets = {}
    for key, (host, readings) in samples.items():
        if not readings:
            continue
        received = [value for value in readings if value is not None]
        jitter = statistics.mean(abs(b - a) for a, b in zip(received, received[1:])) if len(received) > 1 else None
        targets[key] = {
            "ip": host, "sent": len(readings), "lost": len(readings) - len(received),
            "p50_ms": round(statistics.median(received), 2) if received else None,
            "max_ms": round(max(received), 2) if received else None,
            "jitter_ms": round(jitter, 2) if jitter is not None else None,
        }
        if key == "router" and rssi is not None:
            targets[key]["wifi_rssi"] = rssi
    return targets


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Outbox:
    def __init__(self, path, url, token):
        self.path = path
        self.url = url + "/api/ingest"
        self.token = token
        self.opener = build_opener(NoRedirect())

    def append(self, payload):
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with os.fdopen(os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600), "ab") as handle:
            handle.write(json.dumps(payload, separators=(",", ":")).encode() + b"\n")
        if self.path.stat().st_size > MAX_QUEUE:
            with self.path.open("rb") as handle:
                handle.seek(-MAX_QUEUE, os.SEEK_END)
                handle.readline()
                remaining = handle.read()
            self.replace(remaining)
            print("Offline queue is full; discarded the oldest buffered data.", file=sys.stderr)

    def replace(self, contents):
        temporary = self.path.with_suffix(".tmp")
        with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb") as handle:
            handle.write(contents)
        temporary.replace(self.path)

    def flush(self, timeout=8):
        lines = self.path.read_bytes().splitlines(keepends=True)
        if not lines:
            return True
        combined = {"rollups": []}
        consumed = 0
        body_bytes = 0
        for line in lines:
            if consumed >= 120 or (consumed and body_bytes + len(line) > 850_000):
                break
            body_bytes += len(line)
            data = json.loads(line)
            combined.update(data.get("metadata", {}))
            combined["rollups"].extend(data["rollups"])
            consumed += 1
        body = json.dumps(combined, separators=(",", ":")).encode()
        req = Request(self.url, data=body, headers={
            "Content-Type": "application/json", "Authorization": "Bearer " + self.token,
        })
        try:
            with self.opener.open(req, timeout=timeout) as response:
                response.read(4096)
        except HTTPError as error:
            print(f"Ingest returned HTTP {error.code}; buffered locally.", file=sys.stderr, flush=True)
            return False
        except (OSError, URLError):
            print("Ingest is unreachable; buffered locally.", file=sys.stderr, flush=True)
            return False
        self.replace(b"".join(lines[consumed:]))
        print(f"Heartbeat accepted ({len(combined['rollups'])} rollup(s)).", flush=True)
        return True


def collect(args, outbox):
    gateway, interface = route()
    connection = link_type(interface)
    time_router, timer_job = router_timer(gateway), None  # decided before the first poll
    batch_start = int(time.time())
    batch_clock = time.monotonic()
    due = batch_clock + 10
    poll = batch_clock
    sample_map = {}
    modem = isp = trace_job = trace_origin = upload_job = None
    last_trace = -float("inf")
    metadata = {"host_info": {"os": platform.system(), "release": platform.release(), "agent": "1.0"}}
    metadata.update({key: value for key, value in (
        ("connection_type", connection), ("isp_name", args.isp_name), ("isp_asn", args.isp_asn), ("public_ip", args.public_ip)
    ) if value})

    with ThreadPoolExecutor(max_workers=10) as pool:
        discovery = pool.submit(discover_extras, gateway)
        discover_at = batch_clock + 300
        while True:
            time.sleep(max(0, min(poll, due) - time.monotonic()))
            clock = time.monotonic()
            if discovery and discovery.done():
                modem, isp = discovery.result()
                discovery = None
            if timer_job and timer_job.done():
                time_router, timer_job = timer_job.result(), None
            if clock >= discover_at and not discovery:
                gateway, interface = route()
                metadata["connection_type"] = connection = link_type(interface)
                discovery = pool.submit(discover_extras, gateway)
                timer_job = pool.submit(router_timer, gateway)
                discover_at = clock + 300
            if clock >= due:
                targets = summarize(sample_map, wifi_rssi(interface) if connection == "wifi" else None)
                stop = max(batch_start + 1, int(time.time()))
                row = {"start_utc": stamp(batch_start), "end_utc": stamp(stop), "targets": targets}
                records = []
                if trace_job and trace_job.done():
                    snapshot = trace_job.result()
                    if snapshot:
                        if trace_origin:
                            records.append({**trace_origin, "trace_snapshot": snapshot})
                        else:
                            row["trace_snapshot"] = snapshot
                    trace_job = trace_origin = None
                elif trace_job and trace_origin is None and targets:
                    trace_origin = row
                if targets:
                    records.append(row)
                if upload_job:
                    upload_job.result()
                outbox.append({"metadata": metadata.copy(), "rollups": records})
                if args.once:
                    return 0 if outbox.flush() else 1
                upload_job = pool.submit(outbox.flush)
                batch_clock, due = clock, clock + 60
                batch_start = stop
                sample_map = {}
            if clock >= poll:
                targets = {"router": gateway, "modem": modem, "isp_hop": isp, **EXTERNAL}
                actions = [(key, host, pool.submit(time_router if key == "router" else ping, host))
                           for key, host in targets.items() if host]
                lost = False
                for key, host, job in actions:
                    sent, latency = job.result()
                    if sent:
                        stored = sample_map.get(key)
                        if not stored or stored[0] != host:
                            sample_map[key] = (host, [])
                        sample_map[key][1].append(latency)
                        lost = lost or (latency is None and key in ("router", "cf", "google"))
                if lost and not trace_job and clock - last_trace >= 60:
                    trace_job = pool.submit(trace_snapshot)
                    last_trace = clock
                poll = max(poll + INTERVAL, time.monotonic())


def main():
    parser = argparse.ArgumentParser(description="Collect WifiWifi network measurements (Mac or Linux).")
    parser.add_argument("--url", required=True, help="WifiWifi site origin, e.g. https://wifiwifi.onrender.com")
    parser.add_argument("--token", default=os.environ.get("WIFIWIFI_PROBE_TOKEN"), help="Probe token; alternatively set WIFIWIFI_PROBE_TOKEN")
    parser.add_argument("--once", action="store_true", help="Send one ten-second burst, then exit")
    parser.add_argument("--queue", type=Path, help="Override the local JSONL buffer path")
    parser.add_argument("--isp-name", help="Optional provider label")
    parser.add_argument("--isp-asn", help="Optional provider ASN, e.g. AS7922")
    parser.add_argument("--public-ip", help="Optional public IP metadata (not displayed publicly)")
    args = parser.parse_args()
    site = urlsplit(args.url)
    if (site.scheme not in ("http", "https") or not site.hostname or site.username or site.password
            or site.query or site.fragment or site.path not in ("", "/")
            or (site.scheme == "http" and site.hostname not in ("localhost", "127.0.0.1", "::1"))):
        parser.error("--url must be an HTTPS origin (HTTP is allowed on loopback for testing)")
    if not args.token or len(args.token) > 256 or re.search(r"\s", args.token):
        parser.error("Provide a valid --token or WIFIWIFI_PROBE_TOKEN.")
    if not shutil.which("ping"):
        parser.error("Install the OS ping utility before running the collector.")
    if args.public_ip:
        try:
            args.public_ip = str(ipaddress.ip_address(args.public_ip))
        except ValueError:
            parser.error("--public-ip must be a valid IP address.")
    origin = args.url.rstrip("/")
    scope = hashlib.sha256(f"{origin}\n{args.token}".encode()).hexdigest()[:16]
    state_dir = Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local" / "state")) / "wifiwifi"
    outbox = Outbox(args.queue or state_dir / f"{scope}.jsonl", origin, args.token)
    try:
        return collect(args, outbox)
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
