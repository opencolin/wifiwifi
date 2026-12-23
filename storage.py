import hashlib
import hmac
import json
import os
import secrets
import sqlite3
from contextlib import contextmanager
from pathlib import Path


SEEDS = {
    "1218-fulton": ("1218 Fulton (Sander Schulhoff)", "1218 Fulton", "Sander Schulhoff"),
    "299-fremont": ("299 Fremont", "299 Fremont", "Colin"),
}
RETENTION = 8 * 86400


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def seed_token(slug, directory):
    override = os.environ.get("PROBE_TOKEN_" + slug.upper().replace("-", "_"))
    if override:
        return override
    secret = os.environ.get("APP_SECRET")
    if not secret:
        if os.environ.get("RENDER"):
            raise RuntimeError("Set APP_SECRET or configure both seeded probe tokens on Render.")
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / "app-secret"
        if not path.exists():
            try:
                with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as handle:
                    handle.write(secrets.token_hex(32))
            except FileExistsError:
                pass
        secret = path.read_text().strip()
    if not secret:
        raise RuntimeError("The application secret is empty.")
    return "ww_" + hmac.new(secret.encode(), f"wifiwifi/probe/v1/{slug}".encode(), "sha256").hexdigest()


class Store:
    def __init__(self, directory, database_url):
        self.directory = Path(directory)
        self.database_url = database_url
        self.integrity_errors = (sqlite3.IntegrityError,)
        if database_url:
            import psycopg
            from psycopg.rows import dict_row

            self.connect_pg = lambda: psycopg.connect(database_url, row_factory=dict_row, connect_timeout=5)
            self.integrity_errors += (psycopg.errors.UniqueViolation,)
        else:
            self.directory.mkdir(parents=True, exist_ok=True)
        with self.transaction() as sql:
            if database_url:
                sql("SELECT pg_advisory_xact_lock(2139912664)")
            sql("""CREATE TABLE IF NOT EXISTS probes (
                slug TEXT PRIMARY KEY, label TEXT NOT NULL, location TEXT NOT NULL, owner TEXT NOT NULL,
                token_hash TEXT NOT NULL UNIQUE, last_seen BIGINT, metadata TEXT NOT NULL DEFAULT '{}'
            )""")
            sql("""CREATE TABLE IF NOT EXISTS rollups (
                slug TEXT NOT NULL REFERENCES probes(slug), start_at BIGINT NOT NULL, stop_at BIGINT NOT NULL,
                payload TEXT NOT NULL, PRIMARY KEY (slug, start_at)
            )""")
            sql("""CREATE TABLE IF NOT EXISTS incidents (
                slug TEXT NOT NULL REFERENCES probes(slug), start_at BIGINT NOT NULL, stop_at BIGINT NOT NULL,
                payload TEXT NOT NULL, PRIMARY KEY (slug, start_at)
            )""")
            for slug, fields in SEEDS.items():
                sql("""INSERT INTO probes (slug, label, location, owner, token_hash) VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT (slug) DO UPDATE SET token_hash = excluded.token_hash""",
                    (slug, *fields, digest(seed_token(slug, self.directory))))

    @contextmanager
    def transaction(self):
        if self.database_url:
            connection = self.connect_pg()
        else:
            connection = sqlite3.connect(self.directory / "wifiwifi.db", timeout=10)
            connection.row_factory = sqlite3.Row
            connection.execute("PRAGMA foreign_keys = ON")
        try:
            with connection:
                yield lambda statement, params=(): connection.execute(
                    statement.replace("?", "%s") if self.database_url else statement, params
                )
        finally:
            connection.close()

    def probes(self):
        with self.transaction() as sql:
            return sql("SELECT * FROM probes ORDER BY slug").fetchall()

    def create(self, slug, label, location, owner, token):
        with self.transaction() as sql:
            if self.database_url:
                sql("SELECT pg_advisory_xact_lock(2139912664)")
            if sql("SELECT COUNT(*) AS n FROM probes").fetchone()["n"] >= 100:
                raise ValueError("This instance has reached its 100-probe limit.")
            sql("INSERT INTO probes (slug, label, location, owner, token_hash) VALUES (?, ?, ?, ?, ?)",
                (slug, label, location, owner, digest(token)))

    def identify(self, token):
        with self.transaction() as sql:
            row = sql("SELECT slug FROM probes WHERE token_hash = ?", (digest(token),)).fetchone()
            return row["slug"] if row else None

    def ingest(self, slug, now, metadata, rollups, incidents):
        with self.transaction() as sql:
            sql("UPDATE probes SET last_seen = CASE WHEN last_seen > ? THEN last_seen ELSE ? END WHERE slug = ?",
                (now, now, slug))
            row = sql("SELECT metadata FROM probes WHERE slug = ?", (slug,)).fetchone()
            meta = {**json.loads(row["metadata"]), **metadata}
            sql("UPDATE probes SET metadata = ? WHERE slug = ?", (json.dumps(meta), slug))
            for table, records in (("rollups", rollups), ("incidents", incidents)):
                for record in records:
                    sql(f"""INSERT INTO {table} (slug, start_at, stop_at, payload) VALUES (?, ?, ?, ?)
                        ON CONFLICT (slug, start_at) DO UPDATE SET stop_at = excluded.stop_at, payload = excluded.payload""",
                        (slug, record["start"], record["stop"], json.dumps(record)))
                sql(f"DELETE FROM {table} WHERE slug = ? AND start_at < ?", (slug, now - RETENTION - 86400))

    def dashboard(self, slug, since):
        with self.transaction() as sql:
            row = sql("SELECT * FROM probes WHERE slug = ?", (slug,)).fetchone()
            if row is None:
                return None
            channels = [
                [json.loads(item["payload"]) for item in sql(
                    f"SELECT payload FROM {table} WHERE slug = ? AND start_at >= ? AND stop_at > ? ORDER BY start_at",
                    (slug, since - 86400, since),
                )]
                for table in ("rollups", "incidents")
            ]
        return row, *channels
