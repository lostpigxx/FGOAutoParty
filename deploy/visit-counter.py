#!/usr/bin/env python3
"""FGO 每日匿名访客计数：只保存 {date, count}，不记录 IP/UA/配置。"""
import argparse
import json
import os
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import ThreadingMixIn
from urllib.parse import urlparse

LOCK = threading.Lock()
DATA_PATH = "/var/lib/fgo-visit-counter/stats.json"


def today():
    return time.strftime("%Y-%m-%d")


def read_state():
    state = None
    try:
        with open(DATA_PATH, "r", encoding="utf-8") as f:
            state = json.load(f)
    except (OSError, ValueError):
        state = None
    if not isinstance(state, dict) or state.get("date") != today():
        return {"date": today(), "count": 0}
    try:
        count = int(state.get("count", 0))
    except (TypeError, ValueError):
        count = 0
    return {"date": today(), "count": max(0, count)}


def write_state(state):
    folder = os.path.dirname(DATA_PATH)
    os.makedirs(folder, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".stats-", dir=folder)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(state, f, separators=(",", ":"))
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, 0o644)
        os.replace(tmp, DATA_PATH)
    finally:
        try:
            os.unlink(tmp)
        except OSError:
            pass


class Handler(BaseHTTPRequestHandler):
    server_version = "fgo-visit-counter/1"

    def log_message(self, fmt, *args):
        return

    def _send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/visits":
            with LOCK:
                state = read_state()
            self._send(200, state)
            return
        if path == "/health":
            self._send(200, {"ok": True})
            return
        self._send(404, {"error": "not found"})

    def do_HEAD(self):
        self.do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        if path != "/api/visit":
            self._send(404, {"error": "not found"})
            return
        length = int(self.headers.get("Content-Length") or 0)
        if length > 0:
            self.rfile.read(min(length, 4096))
        with LOCK:
            state = read_state()
            state["count"] += 1
            write_state(state)
        self._send(200, state)


class ThreadedServer(ThreadingMixIn, HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main():
    global DATA_PATH
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--data", default=DATA_PATH)
    args = parser.parse_args()
    DATA_PATH = args.data
    os.environ["TZ"] = "Asia/Shanghai"
    time.tzset()
    server = ThreadedServer((args.host, args.port), Handler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
