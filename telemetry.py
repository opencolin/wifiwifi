import ipaddress
import json
import math
from collections import Counter
from datetime import datetime, timezone

from storage import RETENTION


TARGETS = ("router", "modem", "isp_hop", "cf", "google")
CAUSES = {
    "wan": "ISP / WAN", "wifi": "Local Wi-Fi / LAN", "modem": "Modem / link",
    "upstream": "Upstream / unconfirmed",
}
ALIASES = {
    "ISP_WAN": "wan", "TOTAL_ISP_OUTAGE": "wan", "LOCAL_WIFI_LAN": "wifi",
    "MODEM_OR_WAN_CABLE": "modem", "UPSTREAM_TARGET": "upstream",
}


def stamp(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def text(value, limit):
    if not isinstance(value, str) or len(value) > limit:
        raise ValueError(f"Expected text of at most {limit} characters.")
    return value.strip()


def number(value, maximum, minimum=0):
    if type(value) not in (int, float) or not math.isfinite(value) or not minimum <= value <= maximum:
        raise ValueError(f"Expected a number between {minimum} and {maximum}.")
    return value


def integer(value, maximum, minimum=0):
    if type(value) is not int:
        raise ValueError("Expected an integer.")
    return number(value, maximum, minimum)


def epoch(value, now):
    raw = text(value, 40)
    try:
        dt = datetime.fromisoformat(raw.removesuffix("Z") + ("+00:00" if raw.endswith("Z") else ""))
    except ValueError as exc:
        raise ValueError("Use an ISO 8601 timestamp with a timezone.") from exc
    if dt.tzinfo is None:
        raise ValueError("Use an ISO 8601 timestamp with a timezone.")
    timestamp = int(dt.timestamp())
    if timestamp > now + 120:
        raise ValueError("Timestamp is too far in the future. Check the monitor clock.")
    return timestamp


def object_value(value):
    if not isinstance(value, dict):
        raise ValueError("Expected a JSON object.")
    return value


def items(payload, key, limit):
    data = payload.get(key, [])
    if not isinstance(data, list) or len(data) > limit:
        raise ValueError(f"{key} must be an array with at most {limit} records.")
    return map(object_value, data)


def optional_number(obj, key, maximum, minimum=0):
    value = obj.get(key)
    return number(value, maximum, minimum) if value is not None else None


def target_data(raw):
    ip = str(ipaddress.ip_address(text(raw["ip"], 45))) if raw.get("ip") else None
    sent = integer(raw.get("sent"), 100000, 1)
    lost = integer(raw.get("lost"), sent)
    latency = raw.get("p50_ms")
    if latency is None:
        latency = raw.get("avg_ms")
    return {
        "ip": ip, "sent": sent, "lost": lost,
        "latency": number(latency, 120000) if latency is not None else None,
        "peak": optional_number(raw, "max_ms", 120000),
        "jitter": optional_number(raw, "jitter_ms", 120000),
        "rssi": optional_number(raw, "wifi_rssi", 0, -120),
    }


def parse_ingest(payload, now):
    object_value(payload)
    nested = object_value(payload.get("metadata", {}))
    source = {**nested, **payload}
    meta = {}
    for key, limit in (("connection_type", 12), ("isp_name", 100), ("isp_asn", 20), ("public_ip", 45)):
        if source.get(key) is not None:
            meta[key] = text(source[key], limit) or None
    if meta.get("connection_type") not in (None, "ethernet", "wifi"):
        raise ValueError("connection_type must be ethernet or wifi.")
    if meta.get("public_ip"):
        meta["public_ip"] = str(ipaddress.ip_address(meta["public_ip"]))
    if source.get("host_info") is not None:
        host = source["host_info"]
        if not isinstance(host, (dict, str)) or len(json.dumps(host, allow_nan=False)) > 2048:
            raise ValueError("host_info must be a small object or string.")
        meta["host_info"] = host

    rollups = []
    for raw in items(payload, "rollups", 720):
        start = epoch(raw.get("start_utc", raw.get("minute_utc", raw.get("timestamp_utc"))), now)
        duration = integer(raw.get("duration_sec", raw.get("interval_sec", 60)), 3600, 1)
        stop = epoch(raw["end_utc"], now) if raw.get("end_utc") else start + duration
        if not start < stop <= start + 3600:
            raise ValueError("Rollup duration must be between 1 second and 1 hour.")
        targets = object_value(raw.get("targets"))
        parsed = {key: target_data(object_value(targets[key])) for key in TARGETS if targets.get(key) is not None}
        if not parsed:
            raise ValueError("Each rollup must contain at least one measured target.")
        if stop >= now - RETENTION:
            rollups.append({"start": start, "stop": stop, "targets": parsed, "trace": text(raw.get("trace_snapshot") or "", 8000)})

    incidents = []
    for raw in items(payload, "incidents", 200):
        start = epoch(raw.get("start_utc"), now)
        stop = epoch(raw["end_utc"], now) if raw.get("end_utc") else start + integer(raw.get("duration_sec"), 86400, 1)
        if not start < stop <= start + 86400 or stop > now + 120:
            raise ValueError("Incident end must be after its start and not in the future.")
        label = text(raw.get("cause"), 40)
        cause = ALIASES.get(label.upper(), label.lower())
        if cause not in CAUSES:
            raise ValueError("Unknown incident cause.")
        if stop >= now - RETENTION:
            incidents.append({
                "start": start, "stop": stop, "cause": cause, "source": "agent",
                "router_loss": optional_number(raw, "router_loss_pct", 100),
                "isp_loss": optional_number(raw, "isp_loss_pct", 100),
                "peak": optional_number(raw, "peak_latency_ms", 120000),
                "trace": text(raw.get("trace_snapshot") or "", 8000),
            })
    return meta, rollups, incidents


def loss(target):
    return round(100 * target["lost"] / target["sent"], 2) if target else None


def maximum(values):
    return max((value for value in values if value is not None), default=None)


def classification(targets):
    router, modem, isp, cf, google = (targets.get(key) for key in TARGETS)
    if router and (loss(router) > 2 or (router["peak"] or router["latency"] or 0) > 50):
        return "wifi"
    router_clean = router is not None and loss(router) == 0
    if router_clean and modem and loss(modem) > 2:
        return "modem"
    if router_clean and (modem is None or loss(modem) == 0) and all(target and target["lost"] for target in (isp, cf, google)):
        return "wan"
    if any(target and target["lost"] for target in (cf, google)):
        return "upstream"
    return None


def collect_incidents(rollups, explicit):
    inferred = []
    cursor = 0
    previous = None
    for row in rollups:
        while cursor < len(explicit) and explicit[cursor]["start"] < row["stop"]:
            previous = max(previous or 0, explicit[cursor]["stop"])
            cursor += 1
        if previous and previous > row["start"]:
            continue
        targets = row["targets"]
        cause = classification(targets)
        if not cause:
            continue
        event = {
            "start": row["start"], "stop": row["stop"], "cause": cause, "source": "inferred",
            "router_loss": loss(targets.get("router")), "isp_loss": loss(targets.get("isp_hop")),
            "peak": maximum(target["peak"] if target["peak"] is not None else target["latency"] for target in targets.values()),
            "trace": row["trace"], "rssi": targets.get("router", {}).get("rssi"),
        }
        if inferred and inferred[-1]["cause"] == cause and event["start"] <= inferred[-1]["stop"]:
            prior = inferred[-1]
            prior["stop"] = max(event["stop"], prior["stop"])
            prior["trace"] = prior["trace"] or event["trace"]
            for key in ("router_loss", "isp_loss", "peak"):
                prior[key] = maximum((prior[key], event[key]))
        else:
            inferred.append(event)
    return sorted(explicit + inferred, key=lambda event: event["start"], reverse=True)


def public_probe(row, now):
    meta = json.loads(row["metadata"])
    seen = row["last_seen"]
    return {
        **{key: row[key] for key in ("slug", "label", "location")},
        "last_seen_at": stamp(seen) if seen is not None else None,
        "connection_type": meta.get("connection_type"),
        "isp_name": meta.get("isp_name"),
        "isp_asn": meta.get("isp_asn"),
        "online": seen is not None and now - seen < 150,
    }


def samples_for(rollups, start, end):
    step = max(1, math.ceil((end - start) / 2016))
    samples = {}
    covered = start
    for row in rollups:
        time = max(start, min(end, row["start"]))
        if time > covered + 120:
            samples[(covered, "gap")] = {}
        covered = max(covered, row["stop"])
        slot = start + (time - start) // step * step
        targets = samples.setdefault((slot, "sample"), {})
        for key, target in row["targets"].items():
            values = targets.setdefault(key, [0, 0, 0, 0])
            values[0] += target["sent"]
            values[1] += target["lost"]
            if target["latency"] is not None and target["sent"] > target["lost"]:
                weight = target["sent"] - target["lost"]
                values[2] += target["latency"] * weight
                values[3] += weight
    if covered < end - 120:
        samples[(covered, "gap")] = {}
    return [
        {"time": slot * 1000, "values": [
            {"loss": round(100 * values[1] / values[0], 2), "latency": round(values[2] / values[3], 2) if values[3] else None}
            if (values := targets.get(key)) else None for key in TARGETS
        ]}
        for (slot, _), targets in sorted(samples.items())
    ]


def gaps_for(rollups, start, end):
    if not rollups:
        return []
    cursor = max(start, rollups[0]["start"])
    gaps = []
    for row in [*rollups, {"start": end, "stop": end}]:
        left = min(end, row["start"])
        if left - cursor > 120:
            gaps.append(event_view({"start": cursor, "stop": left, "cause": "sleep"}, start, end))
        cursor = max(cursor, row["stop"])
    return gaps


def event_view(event, start, end):
    left, right = max(start, event["start"]), min(end, event["stop"])
    cause = event["cause"]
    notes = {
        "wan": "The router stayed reachable while loss appeared at the ISP hop and both public targets.",
        "wifi": "The router showed loss or elevated latency; the fault may be on the local network.",
        "modem": "The router stayed reachable while the monitored modem showed loss. Check the modem and its link.",
        "upstream": "A public target showed loss, but the available hops do not establish which provider or link caused it.",
        "sleep": "The monitor did not report during this interval.",
    }
    return {
        "id": f"{cause}-{event['start']}", "cause": cause, "start": event["start"] * 1000,
        "stop": event["stop"] * 1000, "band_start": left * 1000, "band_stop": right * 1000,
        "duration": event["stop"] - event["start"], "covered_duration": right - left,
        "losses": [event.get("router_loss"), None, event.get("isp_loss"), None, None],
        "peak": event.get("peak"), "trace": event.get("trace", ""),
        "rssi": event.get("rssi"), "note": notes[cause] if event.get("source") != "agent"
        else f"The collector attributed this event to {CAUSES[cause]}. Review the measurements and trace below.",
    }


def path_nodes(rows, now, cause, isp_name):
    daily = [row for row in rows if row["stop"] > now - 86400]
    output = []
    groups = [("router", "Router", ("router",)), ("modem", "Modem", ("modem",)),
              ("isp", f"{isp_name} First Hop" if isp_name else "ISP First Hop", ("isp_hop",)),
              ("internet", "Internet", ("cf", "google"))]
    fault = {"wifi": 0, "modem": 1, "wan": 2, "upstream": 3}.get(cause)
    for i, (identifier, name, keys) in enumerate(groups):
        latest = [row["targets"][key] for key in keys for row in reversed(rows[-1:]) if key in row["targets"]]
        daily_targets = [row["targets"][key] for row in daily for key in keys if key in row["targets"]]
        sent = sum(target["sent"] for target in daily_targets)
        lost = sum(target["lost"] for target in daily_targets)
        avg = lambda field: (round(sum(values) / len(values), 2) if (values := [
            target[field] for target in latest if target[field] is not None]) else None)
        status, kind = ("Not monitored", "sleep")
        if latest:
            if i == fault:
                status, kind = ("Suspected fault", cause)
            elif any(target["lost"] for target in latest):
                status, kind = ("Loss detected", "affected")
            else:
                status, kind = ("Responding", "healthy")
        output.append({
            "id": identifier, "name": name, "address": " · ".join(target["ip"] for target in latest if target["ip"]),
            "latency": avg("latency"), "jitter": avg("jitter"), "rssi": avg("rssi"),
            "loss": round(100 * lost / sent, 2) if sent else None,
            "status": status, "statusClass": kind,
        })
    return output


def duration_text(seconds):
    hours, rest = divmod(seconds, 3600)
    minutes, seconds = divmod(rest, 60)
    return " ".join(f"{value}{unit}" for value, unit in ((hours, "h"), (minutes, "m"), (seconds, "s")) if value) or "0s"


def dashboard(row, rollups, supplied, now, hours):
    start = now - hours * 3600
    probe = public_probe(row, now)
    waiting = probe["last_seen_at"] is None
    rows = [row for row in rollups if row["stop"] > start and row["start"] < now]
    events = [event_view(event, start, now) for event in collect_incidents(rows, supplied)
              if event["start"] < now and event["stop"] > start]
    provider = probe["isp_name"] or "your ISP"
    counts = Counter(event["cause"] for event in events)
    cause = counts.most_common(1)[0][0] if counts else "healthy"
    period = "24 hours" if hours == 24 else "7 days"
    titles = {"wan": f"The evidence points to {provider}.", "wifi": "The evidence points to your local network.",
              "modem": "The modem link may be unstable.", "upstream": "Upstream loss needs investigation.", "healthy": "No dropouts detected."}
    next_steps = {
        "wan": f"Ask {provider} to investigate loss at the first measured ISP hop and both public destinations.",
        "wifi": "Check the router and try comparing Wi-Fi with a wired connection.",
        "modem": "Check the modem and its connection to the router before escalating.",
        "upstream": "Compare both public targets and inspect supporting traces before assigning fault.",
        "healthy": "Keep monitoring to capture evidence if a slowdown returns.",
    }
    total = 0
    cursor = start
    for event in sorted(events, key=lambda entry: entry["start"]):
        left, right = event["band_start"] // 1000, event["band_stop"] // 1000
        total += max(0, right - max(left, cursor))
        cursor = max(cursor, right)
    if waiting:
        title, diagnosis, action = ("Waiting for first heartbeat", "Install the collector on a Mac or Linux machine on this network to start recording measurements.", "Connect the collector to see real measurements.")
    elif events:
        title = titles[cause]
        diagnosis = f"{len(events)} recorded incident{'s' if len(events) != 1 else ''} in the last {period}; the most common cause was {CAUSES[cause]}."
        action = next_steps[cause]
    else:
        title = titles[cause] if rows else "No samples in this window."
        diagnosis = f"No incidents were detected in the recorded samples from the last {period}." if rows else f"The monitor sent a heartbeat, but there are no measured samples from the last {period}."
        action = next_steps[cause]
    if not probe["online"] and not waiting:
        diagnosis += " The monitor is currently offline."
    public = [row["targets"][key] for row in rows if row["stop"] >= now - 900 for key in ("cf", "google") if key in row["targets"]]
    grade, quality = "Unknown", "No recent public-target samples."
    if public:
        ratio = sum(target["lost"] for target in public) / sum(target["sent"] for target in public)
        jitter = maximum(target["jitter"] for target in public) or 0
        latency = maximum(target["latency"] for target in public) or 0
        if ratio >= .05 or jitter >= 40 or latency >= 250:
            grade, quality = "Poor", "Recent loss or delay can interrupt calls."
        elif ratio or jitter >= 20 or latency >= 120:
            grade, quality = "Degraded", "Recent loss or delay can cause brief freezes."
        else:
            grade, quality = "Good", "Recent loss and latency are low."
    wan_events = [event for event in events if event["cause"] == "wan"]
    detail_events = wan_events or events
    line_items = "\n".join(f"- {stamp(event['start'] / 1000)} · {duration_text(event['duration'])} · "
                           + (f"router loss {event['losses'][0]:g}%" if event["losses"][0] is not None else "router loss not measured")
                           for event in detail_events[:50])
    if len(detail_events) > 50:
        line_items += f"\nSee the evidence report for the remaining {len(detail_events) - 50} incidents."
    detail = "\n\nRecorded incident starts (UTC):\n" + line_items if line_items else ""
    if wan_events:
        evidence = f"My monitor recorded {len(wan_events)} incident(s) consistent with an ISP-side interruption from {stamp(start)} to {stamp(now)}."
        chat = f"Hi {probe['isp_name'] or 'support'}, {evidence} Please check the affected line and share a ticket number."
        fcc = f"I am reporting recurring broadband interruptions with {provider}. {evidence} I am requesting an investigation and a response with corrective steps."
    else:
        evidence = "These measurements do not establish an ISP-side fault."
        chat = f"Hi support, {diagnosis} {evidence} {action}"
        fcc = f"{evidence} Do not file an ISP complaint on this evidence alone."
    return {
        "probe": probe, "status": "waiting" if waiting else "ready", "start": start * 1000, "end": now * 1000,
        "hours": hours, "period": period, "totalDuration": total, "incidents": events,
        "gaps": gaps_for(rows, start, now), "samples": samples_for(rows, start, now) if rows else [],
        "nodes": path_nodes(rollups, now, cause, probe["isp_name"]),
        "verdict": {"cause": cause, "title": title, "description": diagnosis, "next": action},
        "call_quality": {"grade": grade, "explanation": quality},
        "drafts": {"chat": chat + detail, "fcc": fcc + detail,
                   "report": f"WifiWifi / ISP Evidence Report\n{stamp(start)} to {stamp(now)}\n{diagnosis}" + detail,
                   "can_escalate": bool(wan_events)},
    }
