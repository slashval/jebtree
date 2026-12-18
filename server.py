#!/usr/bin/env python3
"""JebTree Web Server — Chrome Tools Add-on Dialog Editor (Desktop & Mobile).

Serves the unified web application and provides a local API for opening .clproj
projects (read-only discovery), reading/writing binary .dlg + dialog.tlk + .d +
sceneplt.2da files, and creating new .dlg scenes.
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import socket
import sys
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, urlparse

from dlg_codec import (
    compile_d_source_to_dialog,
    create_new_dialog,
    list_project_dialogs,
    load_rich_dialog,
    resolve_case_insensitive,
    resolve_clproj_paths,
    save_rich_dialog,
)

APP_DIR = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = APP_DIR
DEFAULT_CL_ROOT = os.environ.get("CL_ROOT", "/home/mem/Desktop/cl")


def detect_lan_ips() -> list[str]:
    ips: list[str] = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(0.2)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        if ip and not ip.startswith("127."):
            ips.append(ip)
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith("127.") and ip not in ips:
                ips.append(ip)
    except Exception:
        pass
    return ips


def discover_projects(cl_root: str) -> list[dict[str, Any]]:
    projects_dir = os.path.join(cl_root, "projects") if cl_root else ""
    if not projects_dir or not os.path.isdir(projects_dir):
        return []

    active_path = ""
    active_file = os.path.join(projects_dir, ".active_project")
    if os.path.isfile(active_file):
        try:
            with open(active_file, "r", encoding="utf-8") as f:
                raw = f.read().strip()
            if raw:
                cand = raw if os.path.isabs(raw) else os.path.abspath(os.path.join(cl_root, raw))
                if os.path.isfile(cand):
                    active_path = cand
                else:
                    alt = os.path.join(projects_dir, os.path.basename(raw))
                    if os.path.isfile(alt):
                        active_path = os.path.abspath(alt)
        except Exception:
            pass

    items = []
    for fn in sorted(os.listdir(projects_dir)):
        if not fn.endswith(".clproj"):
            continue
        p = os.path.abspath(os.path.join(projects_dir, fn))
        try:
            info = resolve_clproj_paths(p)
            dlgs = list_project_dialogs(info["override_dir"])
            items.append(
                {
                    "id": info["id"],
                    "file": fn,
                    "path": p,
                    "title": info["meta"].get("title", fn),
                    "subtitle": info["meta"].get("subtitle", ""),
                    "author": info["meta"].get("author", ""),
                    "dialog_count": len(dlgs),
                    "active": (p == active_path) or info["is_active"],
                    "has_tlk": os.path.isfile(info["tlk_path"]),
                }
            )
        except Exception as exc:
            items.append({"id": os.path.splitext(fn)[0], "file": fn, "path": p, "title": fn, "error": str(exc)})
    return items


def collect_project_payload(clproj_path: str) -> dict[str, Any]:
    info = resolve_clproj_paths(clproj_path)
    meta = info["meta"]
    ovr = info["override_dir"]
    dialogs = list_project_dialogs(ovr)

    png_assets = []
    audio_assets = []
    if os.path.isdir(ovr):
        for fn in sorted(os.listdir(ovr)):
            low = fn.lower()
            stem = os.path.splitext(fn)[0]
            if low.endswith(".png") and not low.startswith("cursor"):
                png_assets.append(stem)
            elif low.endswith((".wav", ".ogg")):
                audio_assets.append(stem.upper())

    return {
        "ok": True,
        "clproj_path": info["clproj_path"],
        "id": info["id"],
        "title": meta.get("title", info["id"]),
        "subtitle": meta.get("subtitle", ""),
        "author": meta.get("author", ""),
        "is_active": info["is_active"],
        "override_dir": ovr,
        "tlk_path": info["tlk_path"],
        "has_tlk": os.path.isfile(info["tlk_path"]),
        "party": meta.get("party", []),
        "variables": meta.get("variables", []),
        "dialog_view": meta.get("dialog_view", {}),
        "dialogs": dialogs,
        "scene_plates": sorted(set(png_assets)),
        "sounds": sorted(set(audio_assets)),
    }


def _sync_game_dir_for_project(info: dict[str, Any]) -> str | None:
    if info.get("is_active") and info.get("cl_root"):
        game_dir = os.path.join(info["cl_root"], "game")
        if os.path.isdir(game_dir):
            return game_dir
    return None


class JebTreeHandler(BaseHTTPRequestHandler):
    cl_root: str = DEFAULT_CL_ROOT
    server_port: int = 8080

    def log_message(self, fmt: str, *args: Any) -> None:
        # Compact console logging
        sys.stderr.write(f"[jebtree] {self.address_string()} {fmt % args}\n")

    def _send_json(self, payload: dict[str, Any], status: int = HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        try:
            if path == "/api/status":
                projects = discover_projects(self.cl_root)
                lan_urls = [f"http://{ip}:{self.server_port}" for ip in detect_lan_ips()]
                self._send_json(
                    {
                        "ok": True,
                        "cl_root": self.cl_root,
                        "cl_root_exists": os.path.isdir(self.cl_root),
                        "projects": projects,
                        "lan_urls": lan_urls,
                    }
                )
                return

            if path == "/api/projects":
                root = (qs.get("cl_root", [self.cl_root])[0] or self.cl_root).strip()
                self._send_json({"ok": True, "cl_root": root, "projects": discover_projects(root)})
                return

            if path == "/api/dialog/load":
                proj_path = (qs.get("project", [""])[0] or "").strip()
                dlg_name = (qs.get("name", [""])[0] or "").strip()
                direct_path = (qs.get("path", [""])[0] or "").strip()

                if proj_path:
                    info = resolve_clproj_paths(proj_path)
                    dlg_file = resolve_case_insensitive(info["override_dir"], dlg_name, exts=["dlg"])
                    if not dlg_file:
                        self._send_json({"error": f"Dialog '{dlg_name}' not found in project."}, HTTPStatus.NOT_FOUND)
                        return
                    res = load_rich_dialog(dlg_file, tlk_path=info["tlk_path"], override_dir=info["override_dir"])
                    self._send_json({"ok": True, **res})
                    return

                if direct_path:
                    dlg_abs = os.path.abspath(os.path.expanduser(direct_path))
                    if not os.path.isfile(dlg_abs):
                        self._send_json({"error": f"DLG file not found: {dlg_abs}"}, HTTPStatus.NOT_FOUND)
                        return
                    tlk_override = (qs.get("tlk", [""])[0] or "").strip() or None
                    res = load_rich_dialog(dlg_abs, tlk_path=tlk_override)
                    self._send_json({"ok": True, **res})
                    return

                self._send_json({"error": "Specify either project+name or path."}, HTTPStatus.BAD_REQUEST)
                return

            if path == "/api/asset":
                proj_path = (qs.get("project", [""])[0] or "").strip()
                asset_name = (qs.get("name", [""])[0] or "").strip()
                if not proj_path or not asset_name:
                    self.send_error(HTTPStatus.BAD_REQUEST, "Missing project or name")
                    return
                info = resolve_clproj_paths(proj_path)
                found = resolve_case_insensitive(info["override_dir"], asset_name, exts=["png", "bmp"])
                if not found or not os.path.isfile(found):
                    self.send_error(HTTPStatus.NOT_FOUND, "Asset not found")
                    return
                ctype, _ = mimetypes.guess_type(found)
                with open(found, "rb") as f:
                    data = f.read()
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", ctype or "application/octet-stream")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "public, max-age=300")
                self.end_headers()
                self.wfile.write(data)
                return

            # Static files from web/
            self._serve_static(path)
        except FileNotFoundError as exc:
            self._send_json({"error": str(exc)}, HTTPStatus.NOT_FOUND)
        except Exception as exc:
            self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        try:
            body = self._read_json_body()

            if path == "/api/project/open":
                proj_path = (body.get("path") or "").strip()
                if not proj_path:
                    self._send_json({"error": "Missing .clproj path."}, HTTPStatus.BAD_REQUEST)
                    return
                self._send_json(collect_project_payload(proj_path))
                return

            if path == "/api/dialog/save":
                proj_path = (body.get("project") or "").strip()
                direct_path = (body.get("path") or "").strip()
                dlg = body.get("dlg")
                if not isinstance(dlg, dict):
                    self._send_json({"error": "Missing dlg object."}, HTTPStatus.BAD_REQUEST)
                    return

                if proj_path:
                    info = resolve_clproj_paths(proj_path)
                    name = (body.get("name") or "").strip()
                    res = save_rich_dialog(
                        name=name,
                        dlg=dlg,
                        override_dir=info["override_dir"],
                        tlk_path=info["tlk_path"],
                        sync_game_dir=_sync_game_dir_for_project(info),
                    )
                    reloaded = load_rich_dialog(res["dlg_path"], tlk_path=info["tlk_path"], override_dir=info["override_dir"])
                    self._send_json({**res, "loaded": reloaded})
                    return

                if direct_path:
                    dlg_abs = os.path.abspath(os.path.expanduser(direct_path))
                    ovr = os.path.dirname(dlg_abs)
                    tlk_path = (body.get("tlk_path") or "").strip()
                    if not tlk_path:
                        cand1 = os.path.join(os.path.dirname(ovr), "dialog.tlk")
                        tlk_path = cand1 if os.path.isfile(cand1) else os.path.join(ovr, "dialog.tlk")
                    stem = os.path.splitext(os.path.basename(dlg_abs))[0]
                    res = save_rich_dialog(name=stem, dlg=dlg, override_dir=ovr, tlk_path=tlk_path)
                    reloaded = load_rich_dialog(res["dlg_path"], tlk_path=tlk_path, override_dir=ovr)
                    self._send_json({**res, "loaded": reloaded})
                    return

                self._send_json({"error": "Specify either project+name or path."}, HTTPStatus.BAD_REQUEST)
                return

            if path == "/api/dialog/new":
                proj_path = (body.get("project") or "").strip()
                target_dir = (body.get("dir") or "").strip()
                name = (body.get("name") or "").strip()
                template = (body.get("template") or "npc").strip().lower()

                if proj_path:
                    info = resolve_clproj_paths(proj_path)
                    res = create_new_dialog(
                        name=name,
                        override_dir=info["override_dir"],
                        tlk_path=info["tlk_path"],
                        template=template,
                        sync_game_dir=_sync_game_dir_for_project(info),
                    )
                    reloaded = load_rich_dialog(res["path"], tlk_path=info["tlk_path"], override_dir=info["override_dir"])
                    self._send_json({**res, "loaded": reloaded, "dialogs": list_project_dialogs(info["override_dir"])})
                    return

                if target_dir:
                    ovr = os.path.abspath(os.path.expanduser(target_dir))
                    cand1 = os.path.join(os.path.dirname(ovr), "dialog.tlk")
                    tlk_path = cand1 if os.path.isfile(cand1) else os.path.join(ovr, "dialog.tlk")
                    res = create_new_dialog(name=name, override_dir=ovr, tlk_path=tlk_path, template=template)
                    reloaded = load_rich_dialog(res["path"], tlk_path=tlk_path, override_dir=ovr)
                    self._send_json({**res, "loaded": reloaded})
                    return

                self._send_json({"error": "Open a .clproj or provide a target directory to create a .dlg on disk."}, HTTPStatus.BAD_REQUEST)
                return

            if path == "/api/dialog/compile-d":
                proj_path = (body.get("project") or "").strip()
                direct_path = (body.get("path") or "").strip()
                d_text = body.get("text") or ""
                name = (body.get("name") or "").strip()

                if proj_path:
                    info = resolve_clproj_paths(proj_path)
                    res = compile_d_source_to_dialog(
                        name=name,
                        d_text=d_text,
                        override_dir=info["override_dir"],
                        tlk_path=info["tlk_path"],
                        sync_game_dir=_sync_game_dir_for_project(info),
                    )
                    dlg_file = resolve_case_insensitive(info["override_dir"], res["name"], exts=["dlg"])
                    reloaded = load_rich_dialog(dlg_file, tlk_path=info["tlk_path"], override_dir=info["override_dir"])
                    self._send_json({**res, "loaded": reloaded})
                    return

                if direct_path:
                    dlg_abs = os.path.abspath(os.path.expanduser(direct_path))
                    ovr = os.path.dirname(dlg_abs)
                    tlk_path = (body.get("tlk_path") or "").strip() or os.path.join(os.path.dirname(ovr), "dialog.tlk")
                    if not os.path.isfile(tlk_path):
                        tlk_path = os.path.join(ovr, "dialog.tlk")
                    stem = os.path.splitext(os.path.basename(dlg_abs))[0]
                    res = compile_d_source_to_dialog(name=stem, d_text=d_text, override_dir=ovr, tlk_path=tlk_path)
                    reloaded = load_rich_dialog(dlg_abs, tlk_path=tlk_path, override_dir=ovr)
                    self._send_json({**res, "loaded": reloaded})
                    return

                self._send_json({"error": "Specify project or path."}, HTTPStatus.BAD_REQUEST)
                return

            if path == "/api/browse":
                raw_dir = (body.get("dir") or "").strip()
                if not raw_dir:
                    raw_dir = os.path.join(self.cl_root, "projects") if os.path.isdir(os.path.join(self.cl_root, "projects")) else os.path.expanduser("~")
                cur = os.path.abspath(os.path.expanduser(raw_dir))
                if not os.path.isdir(cur):
                    self._send_json({"error": f"Directory not found: {cur}"}, HTTPStatus.NOT_FOUND)
                    return
                dirs = []
                files = []
                for fn in sorted(os.listdir(cur)):
                    if fn.startswith("."):
                        continue
                    fp = os.path.join(cur, fn)
                    if os.path.isdir(fp):
                        dirs.append({"name": fn, "path": fp})
                    elif fn.lower().endswith((".clproj", ".dlg", ".d")):
                        ext = os.path.splitext(fn)[1].lower().lstrip(".")
                        files.append({"name": fn, "path": fp, "ext": ext})
                parent = os.path.dirname(cur) if cur != os.path.dirname(cur) else ""
                self._send_json({"ok": True, "dir": cur, "parent": parent, "dirs": dirs, "files": files})
                return

            self._send_json({"error": f"Unknown API endpoint: {path}"}, HTTPStatus.NOT_FOUND)
        except FileExistsError as exc:
            self._send_json({"error": str(exc)}, HTTPStatus.CONFLICT)
        except FileNotFoundError as exc:
            self._send_json({"error": str(exc)}, HTTPStatus.NOT_FOUND)
        except Exception as exc:
            self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)

    def _serve_static(self, req_path: str) -> None:
        rel = req_path.lstrip("/")
        if not rel or rel.endswith("/"):
            rel = "index.html"
        # Only serve safe frontend assets (index.html, css/*, js/*, assets/*)
        allowed = rel == "index.html" or rel.startswith(("css/", "js/", "assets/"))
        if not allowed:
            self.send_error(HTTPStatus.NOT_FOUND, "Not Found")
            return
        full = os.path.abspath(os.path.join(WEB_DIR, rel))
        if not full.startswith(os.path.abspath(WEB_DIR)):
            self.send_error(HTTPStatus.FORBIDDEN, "Forbidden")
            return
        if not os.path.isfile(full):
            self.send_error(HTTPStatus.NOT_FOUND, "Not Found")
            return

        ctype, _ = mimetypes.guess_type(full)
        if full.endswith(".js"):
            ctype = "application/javascript; charset=utf-8"
        elif full.endswith(".css"):
            ctype = "text/css; charset=utf-8"
        elif full.endswith(".html"):
            ctype = "text/html; charset=utf-8"
        elif full.endswith(".svg"):
            ctype = "image/svg+xml"

        with open(full, "rb") as f:
            data = f.read()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)


def run_server(host: str, port: int, cl_root: str) -> None:
    JebTreeHandler.cl_root = os.path.abspath(os.path.expanduser(cl_root))
    JebTreeHandler.server_port = port

    httpd = ThreadingHTTPServer((host, port), JebTreeHandler)
    print("=" * 62)
    print("  JEBTREE — Chrome Tools Web Dialog Editor")
    print("=" * 62)
    print(f"  CL Root : {JebTreeHandler.cl_root}")
    print(f"  Desktop : http://localhost:{port}")
    for ip in detect_lan_ips():
        print(f"  Mobile  : http://{ip}:{port}")
    print("=" * 62)
    print("  Press Ctrl+C to stop.")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down JebTree server.")
    finally:
        httpd.server_close()


def main() -> None:
    parser = argparse.ArgumentParser(description="JebTree Web Dialog Editor for Chrome Tools (.clproj / .dlg)")
    parser.add_argument("--host", default="0.0.0.0", help="Host interface to bind (default: 0.0.0.0 for LAN mobile access)")
    parser.add_argument("--port", type=int, default=8080, help="HTTP port (default: 8080)")
    parser.add_argument("--cl-root", default=DEFAULT_CL_ROOT, help="Path to /home/mem/Desktop/cl root directory")
    args = parser.parse_args()
    run_server(args.host, args.port, args.cl_root)


if __name__ == "__main__":
    main()
