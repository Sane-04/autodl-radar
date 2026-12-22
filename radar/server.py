# -*- coding: utf-8 -*-
"""本地 HTTP 服务与静态资源托管。"""

import json
import os
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Dict

from .engine import RadarEngine
from . import gpuhome as gp

STATIC_MIME: Dict[str, str] = {
    "/": ("index.html", "text/html"),
    "/index.html": ("index.html", "text/html"),
    "/gpuhome": ("index.html", "text/html"),
    "/gpuhome.html": ("index.html", "text/html"),
    "/tokens.css": ("tokens.css", "text/css"),
    "/styles.css": ("styles.css", "text/css"),
    "/app.js": ("app.js", "application/javascript"),
}


def make_handler(engine: RadarEngine, web_dir: str, port: int):
    allowed_hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
    allowed_origins = {
        "https://www.autodl.com",
        f"http://127.0.0.1:{port}",
        f"http://localhost:{port}",
    }

    class RadarHandler(BaseHTTPRequestHandler):
        def _host_ok(self) -> bool:
            return self.headers.get("Host", "") in allowed_hosts

        def _cors_origin(self):
            origin = self.headers.get("Origin")
            return origin if origin in allowed_origins else None

        def _origin_ok(self) -> bool:
            origin = self.headers.get("Origin")
            return origin is None or origin in allowed_origins

        def _send_bytes(self, status: int, data: bytes, ctype: str) -> None:
            self.send_response(status)
            self.send_header("Content-Type", f"{ctype}; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            origin = self._cors_origin()
            if origin:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            self.end_headers()
            self.wfile.write(data)

        def _send_json(self, obj, status: int = 200) -> None:
            raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self._send_bytes(status, raw, "application/json")

        def _read_json(self) -> Dict:
            length = int(self.headers.get("Content-Length") or 0)
            if length > (1 << 20):
                raise ValueError("body too large")
            return json.loads(self.rfile.read(length) or b"{}")

        def log_message(self, *args) -> None:
            pass

        def do_OPTIONS(self) -> None:
            self.send_response(204)
            origin = self._cors_origin()
            if origin:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type,Authorization")
                self.send_header("Access-Control-Allow-Private-Network", "true")
            self.end_headers()

        def do_GET(self) -> None:
            if not self._host_ok():
                self._send_bytes(403, b"forbidden host", "text/plain")
                return
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path

            if path in ("/", "/index.html"):
                tok = (urllib.parse.parse_qs(parsed.query).get("token") or [""])[0].strip()
                if tok:
                    engine.store.set_token(tok)
                    engine.log("已从浏览器导入 Token")
                    self.send_response(302)
                    self.send_header("Location", "/")
                    self.end_headers()
                    return

            if path in STATIC_MIME:
                filename, ctype = STATIC_MIME[path]
                file_path = os.path.join(web_dir, filename)
                if not os.path.isfile(file_path):
                    self._send_bytes(404, b"asset missing", "text/plain")
                    return
                with open(file_path, "rb") as f:
                    self._send_bytes(200, f.read(), ctype)
                return

            if path == "/api/state":
                self._send_json(engine.build_state_payload())
            elif path == "/api/gpu_types":
                try:
                    raw_regs = (urllib.parse.parse_qs(parsed.query).get("regions") or [""])[0]
                    regs = [x.strip() for x in raw_regs.split(",") if x.strip()] if raw_regs else []
                    self._send_json(engine.client.list_gpu_types(regs))
                except Exception as exc:
                    self._send_json({"code": "Error", "msg": str(exc)})
            elif path == "/api/regions":
                try:
                    self._send_json(engine.client.list_public_regions())
                except Exception as exc:
                    self._send_json({"code": "Error", "msg": str(exc)})
            elif path == "/api/images":
                try:
                    self._send_json(engine.client.list_images())
                except Exception as exc:
                    self._send_json({"code": "Error", "msg": str(exc)})
            elif path == "/api/balance":
                try:
                    self._send_json(engine.client.get_wallet())
                except Exception as exc:
                    self._send_json({"code": "Error", "msg": str(exc)})
            elif path == "/api/instances":
                try:
                    engine.refresh_instances(0.0)
                    self._send_json({"code": "Success", "data": list(engine.instances)})
                except Exception as exc:
                    self._send_json({"code": "Error", "msg": str(exc)})
            elif path == "/api/clone_source":
                u = (urllib.parse.parse_qs(parsed.query).get("uuid") or [""])[0].strip()
                try:
                    if not u:
                        raise RuntimeError("missing uuid")
                    self._send_json({"code": "Success", "data": engine.get_clone_source(u, ttl=5.0)})
                except Exception as exc:
                    self._send_json({"code": "Error", "msg": str(exc)})
            elif path == "/api/auto_token":
                self._send_json(engine.import_browser_token())
            elif path == "/api/gp/state":
                try:
                    self._send_json(gp.get_state())
                except Exception as exc:
                    self._send_json({"error": str(exc)})
            elif path == "/api/gp/meta":
                try:
                    force = (urllib.parse.parse_qs(parsed.query).get("force") or [""])[0] == "1"
                    self._send_json(gp.get_meta(force=force))
                except Exception as exc:
                    self._send_json({"gpu_names": [], "datacenters": [], "dc_gpu_map": {}, "error": str(exc)})
            elif path == "/api/gp/images":
                try:
                    self._send_json({"ok": True, "data": gp.get_images()})
                except Exception as exc:
                    self._send_json({"ok": False, "msg": str(exc), "data": []})
            elif path == "/api/gp/instances":
                try:
                    self._send_json({"ok": True, "data": gp.refresh_instances(0.0)})
                except Exception as exc:
                    self._send_json({"ok": False, "msg": str(exc), "data": []})
            elif path == "/api/gp/auto_token":
                try:
                    self._send_json(gp.auto_import_token())
                except Exception as exc:
                    self._send_json({"ok": False, "msg": str(exc)})
            else:
                self._send_bytes(404, b"not found", "text/plain")

        def do_POST(self) -> None:
            path = self.path.split("?")[0]
            if not self._host_ok():
                self._send_bytes(403, b"forbidden host", "text/plain")
                return
            if not self._origin_ok():
                self._send_bytes(403, b"forbidden origin", "text/plain")
                return
            try:
                body = self._read_json()
            except Exception:
                body = {}

            if path == "/api/config":
                engine.store.update(body)
                if "token" in body:
                    tok = str(body.get("token") or "").strip()
                    alive = bool(tok) and engine.client.check_token_alive(tok)
                    with engine._lock:
                        engine.token_error = not alive if tok else False
                        engine.token_error_msg = "" if alive or not tok else "Token 无效或已过期"
                    if alive:
                        engine.log("已手动导入有效 Token")
                    self._send_json({"ok": True, "token_valid": alive})
                    return
                filter_keys = {"targets", "region_sign_list", "gpu_names", "req_gpu_amount", "max_price"}
                if any(k in body for k in filter_keys):
                    engine.on_filter_changed()
                self._send_json({"ok": True})
            elif path == "/api/control":
                act = body.get("action")
                if act == "start":
                    engine.start_monitoring()
                elif act == "stop":
                    engine.stop_monitoring()
                self._send_json({"ok": True, "running": engine.running})
            elif path == "/api/clone":
                mid = str(body.get("machine_id") or "").strip()
                self._send_json(engine.manual_clone(mid))
            elif path == "/api/power_on":
                u = str(body.get("instance_uuid") or "").strip()
                self._send_json(engine.manual_power_on(u))
            elif path == "/api/gp/config":
                try:
                    gp.public_config_update(body)
                    self._send_json({"ok": True})
                except Exception as exc:
                    self._send_json({"ok": False, "msg": str(exc)})
            elif path == "/api/gp/token":
                tok = str(body.get("token") or "").strip()
                try:
                    if not tok or not gp.verify_token(tok):
                        self._send_json({"ok": False, "msg": "Token 无效或已过期"})
                    else:
                        gp.STATE["config"]["token"] = tok
                        gp.STATE["token_error"] = False
                        gp.STATE["token_error_msg"] = ""
                        gp.STATE["balance_ts"] = 0.0
                        gp.STATE["meta_cache"] = None
                        gp.save_config()
                        gp.log("已手动导入智川云 Token")
                        self._send_json({"ok": True})
                except Exception as exc:
                    self._send_json({"ok": False, "msg": str(exc)})
            elif path == "/api/gp/control":
                act = body.get("action")
                try:
                    if act == "start":
                        gp.start_monitor()
                    elif act == "stop":
                        gp.stop_monitor()
                    self._send_json({"ok": True, "running": gp.STATE["running"]})
                except Exception as exc:
                    self._send_json({"ok": False, "msg": str(exc), "running": gp.STATE["running"]})
            elif path == "/api/gp/instance_action":
                try:
                    gp.instance_action(body.get("uuid"), body.get("action"))
                    self._send_json({"ok": True})
                except Exception as exc:
                    self._send_json({"ok": False, "msg": str(exc)})
            elif path == "/api/gp/create":
                try:
                    res = gp.manual_create(body.get("key"), image_id=body.get("image_id"))
                    self._send_json({"ok": True, "data": res})
                except Exception as exc:
                    gp._record_create(False, str(exc))
                    self._send_json({"ok": False, "msg": str(exc)})
            else:
                self._send_bytes(404, b"not found", "text/plain")

    return RadarHandler


def create_http_server(engine: RadarEngine, web_dir: str, port: int) -> ThreadingHTTPServer:
    handler = make_handler(engine, web_dir, port)
    return ThreadingHTTPServer(("127.0.0.1", port), handler)
