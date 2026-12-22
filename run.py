# -*- coding: utf-8 -*-
"""GPU Radar 启动入口（支持 AutoDL / 智川云）。"""

import argparse
import os
import threading
import urllib.request
import webbrowser

from radar import gpuhome
from radar.config import ConfigStore
from radar.engine import RadarEngine
from radar.server import create_http_server

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))


def parse_args():
    default_port = int(os.environ.get("GPU_RADAR_PORT") or os.environ.get("AUTODL_PORT") or 8920)
    parser = argparse.ArgumentParser(description="GPU Radar - 本地多平台 GPU 空闲监控与抢卡工具")
    parser.add_argument("--port", type=int, default=default_port, help="本地监听端口 (默认 8920)")
    parser.add_argument("--no-browser", action="store_true", help="启动时不自动打开浏览器")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    port = args.port
    url = f"http://127.0.0.1:{port}"

    try:
        urllib.request.urlopen(f"{url}/api/state", timeout=2)
        print(f"GPU Radar 已在运行: {url}")
        raise SystemExit(1)
    except SystemExit:
        raise
    except Exception:
        pass

    store = ConfigStore(os.path.join(ROOT_DIR, "config.json"))
    engine = RadarEngine(store)
    server = create_http_server(engine, os.path.join(ROOT_DIR, "web"), port)

    print(f"GPU Radar: {url}", flush=True)
    engine.start_background_tasks()
    gpuhome.start_background_tasks()

    no_browser = (
        args.no_browser
        or os.environ.get("GPU_RADAR_NO_BROWSER") == "1"
        or os.environ.get("AUTODL_NO_BROWSER") == "1"
    )
    if not no_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
