import argparse
import hmac
import os
import re
import secrets
import shlex
import time
from pathlib import Path

from flask import Flask, abort, jsonify, request, send_from_directory
from werkzeug.exceptions import HTTPException
from werkzeug.middleware.proxy_fix import ProxyFix

from storage import SEEDS, Store, seed_token
from telemetry import dashboard, object_value, parse_ingest, public_probe, text


ROOT = Path(__file__).resolve().parent
SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
ASSETS = {"styles.css", "app.mjs", "demo-data.mjs", "live.mjs", "favicon.svg"}


def data_dir():
    return Path(os.environ.get("DATA_DIR", ROOT / "data"))


def create_app():
    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = 1024 * 1024
    if os.environ.get("RENDER"):
        app.wsgi_app = ProxyFix(app.wsgi_app, x_proto=1)
    store = Store(data_dir(), os.environ.get("DATABASE_URL"))

    def origin():
        return (os.environ.get("PUBLIC_BASE_URL") or request.url_root).rstrip("/")

    def installation(slug, token):
        url = origin()
        command = (f"curl -fsSL {shlex.quote(url + '/agent.py')} -o wifiwifi-agent.py && "
                   f"python3 wifiwifi-agent.py --url {shlex.quote(url)} --token {shlex.quote(token)}")
        prompt = (
            f"Set up WifiWifi for probe {slug} from a Mac or Linux host on that network. "
            "Keep the probe token private. Download and review the collector, then run this command and keep the agent running:\n\n"
            f"{command}\n\n"
            f"The collector sends an initial heartbeat and then POSTs measured rollups to {url}/api/ingest. "
            f"Confirm measurements appear at {url}/p/{slug}. Do not send synthetic data or publish the token."
        )
        return {
            "slug": slug, "dashboard_url": url + "/p/" + slug, "token": token,
            "openclaw_prompt": prompt, "cli_command": command,
        }

    @app.errorhandler(HTTPException)
    def http_error(error):
        if request.path.startswith("/api/"):
            return jsonify(error=error.description), error.code
        return error

    @app.after_request
    def headers(response):
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        if request.path in ("/", "/demo") or request.path.startswith("/p/"):
            frame_ancestors = "frame-ancestors 'self' https://ixio.com https://*.ixio.com"
        else:
            response.headers["X-Frame-Options"] = "DENY"
            frame_ancestors = "frame-ancestors 'none'"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            f"img-src 'self' data:; base-uri 'none'; form-action 'self'; {frame_ancestors}"
        )
        return response

    @app.get("/healthz")
    def health():
        return {"ok": True}

    @app.get("/")
    @app.get("/demo")
    @app.get("/p/<slug>")
    def dashboard_page(slug=None):
        if slug is not None and (len(slug) > 48 or not SLUG.fullmatch(slug)):
            abort(404)
        return send_from_directory(ROOT, "index.html")

    @app.get("/<asset>")
    def assets(asset):
        if asset not in ASSETS:
            abort(404)
        mimetype = "text/javascript" if asset.endswith(".mjs") else None
        return send_from_directory(ROOT, asset, mimetype=mimetype)

    @app.get("/agent.py")
    def agent():
        return send_from_directory(ROOT, "agent.py", mimetype="text/x-python")

    @app.get("/api/probes")
    def probes():
        now = int(time.time())
        return jsonify([public_probe(row, now) for row in store.probes()])

    @app.post("/api/probes")
    def create_probe():
        key = os.environ.get("PROBE_CREATE_KEY")
        if key and not hmac.compare_digest(request.headers.get("X-Probe-Create-Key", "").encode(), key.encode()):
            abort(401, description="A valid probe creation key is required.")
        payload = request.get_json()
        try:
            object_value(payload)
            label = text(payload.get("label"), 100)
            location = text(payload.get("location", ""), 100)
            owner = text(payload.get("owner", ""), 100)
            slug = text(payload["slug"], 48) if "slug" in payload else re.sub(r"[^a-z0-9]+", "-", label.lower()).strip("-")[:48].rstrip("-")
            if not label or not SLUG.fullmatch(slug):
                raise ValueError("Provide a label and a slug using lowercase letters, numbers, and single dashes.")
            token = "ww_" + secrets.token_urlsafe(32)
            store.create(slug, label, location, owner, token)
        except ValueError as exc:
            abort(400, description=str(exc))
        except store.integrity_errors:
            abort(409, description="That probe slug already exists.")
        return installation(slug, token), 201

    @app.get("/api/probes/<slug>/dashboard")
    def probe_dashboard(slug):
        selection = request.args.get("range", "24h")
        if selection not in ("24h", "7d"):
            abort(400, description="range must be 24h or 7d.")
        now = int(time.time())
        hours = 24 if selection == "24h" else 168
        result = store.dashboard(slug, now - hours * 3600)
        if result is None:
            abort(404, description="Probe not found.")
        return dashboard(*result, now, hours)

    @app.post("/api/ingest")
    def ingest():
        authorization = request.headers.get("Authorization", "")
        scheme, _, value = authorization.partition(" ")
        token = value if scheme.lower() == "bearer" else request.headers.get("X-Probe-Token", "")
        slug = store.identify(token) if 0 < len(token) <= 256 else None
        if slug is None:
            abort(401, description="Invalid or missing probe token.")
        payload = request.get_json()
        if isinstance(payload, dict) and payload.get("slug", slug) != slug:
            abort(403, description="This token belongs to another probe.")
        now = int(time.time())
        try:
            metadata, rollups, incidents = parse_ingest(payload, now)
        except (ValueError, OverflowError) as exc:
            abort(400, description=str(exc))
        store.ingest(slug, now, metadata, rollups, incidents)
        return {"ok": True, "rollups": len(rollups), "incidents": len(incidents)}

    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run the WifiWifi server or print a seeded probe token.")
    commands = parser.add_subparsers(dest="command")
    token_command = commands.add_parser("token")
    token_command.add_argument("slug", choices=SEEDS)
    args = parser.parse_args()
    if args.command == "token":
        print(seed_token(args.slug, data_dir()))
    else:
        create_app().run(host="0.0.0.0", port=int(os.environ.get("PORT", "8000")), threaded=True)
