# -*- coding: utf-8 -*-
"""后台监控引擎：轮询、在线校验、退避重试、报警、自动下单/克隆与开机。"""

import random
import threading
import time
import webbrowser
from typing import Any, Dict, List, Optional, Set

from .client import AutoDLClient, parse_cuda_version
from .config import ConfigStore
from .token_reader import discover_browser_tokens


def extract_query_filters(cfg: Dict[str, Any]):
    """从 targets (地区->卡型映射) 提取查询用的 (gpu_names, region_signs, pair_allowed)。"""
    targets = cfg.get("targets") or {}
    if isinstance(targets, dict) and targets:
        gpus: Set[str] = set()
        regions: Set[str] = set()
        pair_allowed: Set[str] = set()
        for entry in targets.values():
            if not isinstance(entry, dict):
                continue
            r_list = [r for r in (entry.get("region_signs") or []) if r]
            g_list = [g for g in (entry.get("gpu_names") or []) if g]
            if not r_list or not g_list:
                continue
            regions.update(r_list)
            gpus.update(g_list)
            for rs in r_list:
                for gn in g_list:
                    pair_allowed.add(f"{rs}|{gn}")
        return sorted(gpus), sorted(regions), pair_allowed
    gpus_fb = [g for g in (cfg.get("gpu_names") or []) if g]
    regs_fb = [r for r in (cfg.get("region_sign_list") or []) if r]
    return gpus_fb, regs_fb, None


def filter_candidates(
    machines: List[Dict[str, Any]],
    req_num: int,
    max_price: float,
    pair_allowed: Optional[Set[str]] = None,
) -> List[Dict[str, Any]]:
    candidates = []
    for m in machines:
        if m.get("on_line") in (3, 4, 5, 6):
            continue
        if (m.get("gpu_idle_num") or 0) < req_num:
            continue
        if m.get("max_instance_num", 0) <= m.get("binding_instance_num", 0):
            continue
        if pair_allowed is not None:
            pair_key = f"{m.get('region_sign') or ''}|{m.get('gpu_name') or ''}"
            if pair_key not in pair_allowed:
                continue
        price = (m.get("payg_price") or 0) / 1000.0
        if max_price and price > max_price:
            continue
        candidates.append(
            {
                "machine_id": m.get("machine_id"),
                "alias": m.get("machine_alias") or m.get("machine_name"),
                "gpu_name": m.get("gpu_name"),
                "region_name": m.get("region_name"),
                "region_sign": m.get("region_sign"),
                "idle": m.get("gpu_idle_num"),
                "total_gpu": m.get("gpu_number"),
                "price": price,
                "cuda": m.get("highest_cuda_version"),
                "cpu_arch": m.get("cpu_arch"),
                "chip_corp": m.get("chip_corp"),
                "data_disk": m.get("max_instance_disk_size"),
            }
        )
    candidates.sort(key=lambda item: item["price"])
    return candidates


def is_clone_compatible(src: Dict[str, Any], target: Dict[str, Any]) -> bool:
    if src.get("region_name") and target.get("region_name") and src["region_name"] != target["region_name"]:
        return False
    if src.get("cpu_arch") and target.get("cpu_arch") and src["cpu_arch"] != target["cpu_arch"]:
        return False
    if src.get("chip_corp") and target.get("chip_corp") and src["chip_corp"] != target["chip_corp"]:
        return False
    target_cuda = parse_cuda_version(target.get("cuda"))
    return target_cuda < 0 or target_cuda >= parse_cuda_version(src.get("cuda"))


def within_grab_window(cfg: Dict[str, Any]) -> bool:
    if not cfg.get("grab_window_enable"):
        return True
    now_hm = time.strftime("%H:%M")
    start = cfg.get("grab_start") or "00:00"
    end = cfg.get("grab_end") or "23:59"
    return start <= now_hm <= end if start <= end else (now_hm >= start or now_hm <= end)


class RadarEngine:
    """协调 AutoDL 监控状态、后台线程与操作接口。"""

    def __init__(self, store: ConfigStore):
        self.store = store
        self.client = AutoDLClient(lambda: str(self.store.get("token", "") or ""))
        self._lock = threading.Lock()
        self._inst_lock = threading.Lock()

        self.running = False
        self._stop_ev = threading.Event()
        self._wake_ev = threading.Event()
        self._preview_lock = threading.Lock()
        self.last_poll = 0.0
        self.poll_ms = 0
        self.summary: List[Dict[str, Any]] = []
        self.candidates: List[Dict[str, Any]] = []
        self.instances: List[Dict[str, Any]] = []
        self.inst_ts = 0.0
        self.alert_seq = 0
        self.alert_msg = ""
        self.alert_kinds: Dict[str, bool] = {}
        self.prev_ids: Set[str] = set()
        self.prev_avail: Set[str] = set()
        self.prev_bootable: Set[str] = set()
        self.last_alert = 0.0
        self.last_grab = 0.0
        self.verify_cache: Dict[str, Any] = {}
        self.clone_src_cache: Dict[str, Any] = {"ts": 0.0, "uuid": "", "info": None}
        self.clone_bad_regions: Set[str] = set()
        self.history: Dict[str, List[Any]] = {}
        self.logs: List[str] = []
        self.create_result: Optional[Dict[str, Any]] = None
        self.token_error = False
        self.token_error_msg = ""
        self.consec_errors = 0
        self.bal_check = 0.0
        self.low_balance: Optional[float] = None
        self.retry_at = 0.0

    def log(self, message: str) -> None:
        line = f"{time.strftime('%H:%M:%S')}  {message}"
        try:
            print(line, flush=True)
        except Exception:
            pass
        with self._lock:
            self.logs.append(line)
            if len(self.logs) > 300:
                self.logs = self.logs[-300:]

    def start_background_tasks(self) -> None:
        threading.Thread(target=self._token_rescue_loop, daemon=True).start()

    def start_monitoring(self) -> bool:
        with self._lock:
            if self.running:
                return True
            self._stop_ev = threading.Event()
            self._wake_ev = threading.Event()
            ev = self._stop_ev
            self.running = True
        self.store.update({"monitor_enabled": True})
        threading.Thread(target=self._monitor_entry, args=(ev,), daemon=True).start()
        return True

    def stop_monitoring(self) -> bool:
        with self._lock:
            self.running = False
            self._stop_ev.set()
            self._wake_ev.set()
            self.alert_msg = ""
            self.alert_kinds = {}
        self.store.update({"monitor_enabled": False})
        return False

    def on_filter_changed(self) -> None:
        """筛选条件变更时立即清理不匹配的缓存机器并触发实时刷新。"""
        cfg = self.store.snapshot()
        gpu_names, region_signs, pair_allowed = extract_query_filters(cfg)
        gpu_set = set(gpu_names)
        reg_set = set(region_signs)
        req_num = int(cfg.get("req_gpu_amount") or 1)
        max_price = float(cfg.get("max_price") or 0)

        with self._lock:
            kept = [
                c for c in self.candidates
                if (not gpu_set or c.get("gpu_name") in gpu_set)
                and (not reg_set or c.get("region_sign") in reg_set)
                and (pair_allowed is None or f"{c.get('region_sign') or ''}|{c.get('gpu_name') or ''}" in pair_allowed)
                and (c.get("idle") or 0) >= req_num
                and (not max_price or (c.get("price") or 0) <= max_price)
            ]
            if not gpu_set:
                kept = []
            summary: Dict[str, Dict[str, Any]] = {}
            for c in kept:
                s = summary.setdefault(
                    c["gpu_name"],
                    {"gpu_name": c["gpu_name"], "idle_machines": 0, "idle_gpus": 0, "min_price": None},
                )
                s["idle_machines"] += 1
                s["idle_gpus"] += c["idle"]
                if s["min_price"] is None or c["price"] < s["min_price"]:
                    s["min_price"] = c["price"]
            self.candidates = kept
            self.summary = sorted(summary.values(), key=lambda x: x["gpu_name"])
            self.prev_ids = {f"{c['machine_id']}|{c['gpu_name']}" for c in kept}
            self.prev_avail = {c["gpu_name"] for c in kept}
            self.retry_at = 0.0
            is_running = self.running

        if is_running:
            self._wake_ev.set()
        elif cfg.get("token") and gpu_set:
            threading.Thread(target=self._preview_refresh_once, daemon=True).start()

    def _preview_refresh_once(self) -> None:
        """未启动持续监控时，改动地区/卡型后立即做一次实时列表拉取。"""
        if not self._preview_lock.acquire(blocking=False):
            return
        try:
            cfg = self.store.snapshot()
            gpu_names, region_signs, pair_allowed = extract_query_filters(cfg)
            if not cfg.get("token") or not gpu_names:
                return
            t0 = time.time()
            machines, _ = self.client.fetch_idle_machines(
                gpu_names,
                cfg.get("req_gpu_amount") or 1,
                region_signs,
            )
            cands = filter_candidates(
                machines,
                cfg.get("req_gpu_amount") or 1,
                float(cfg.get("max_price") or 0),
                pair_allowed=pair_allowed,
            )
            ttl = float(cfg.get("verify_ttl") or 10)
            verified = [c for c in cands[:15] if self._check_online_cached(c["machine_id"], ttl)]
            latest_g, latest_r, latest_p = extract_query_filters(self.store.snapshot())
            if latest_g != gpu_names or latest_r != region_signs or latest_p != pair_allowed:
                return
            summary: Dict[str, Dict[str, Any]] = {}
            for c in verified:
                c["fresh"] = False
                s = summary.setdefault(
                    c["gpu_name"],
                    {"gpu_name": c["gpu_name"], "idle_machines": 0, "idle_gpus": 0, "min_price": None},
                )
                s["idle_machines"] += 1
                s["idle_gpus"] += c["idle"]
                if s["min_price"] is None or c["price"] < s["min_price"]:
                    s["min_price"] = c["price"]
            now = time.time()
            with self._lock:
                self.candidates = verified
                self.summary = sorted(summary.values(), key=lambda x: x["gpu_name"])
                self.last_poll = now
                self.poll_ms = int((now - t0) * 1000)
                self.prev_ids = {f"{c['machine_id']}|{c['gpu_name']}" for c in verified}
                self.prev_avail = {c["gpu_name"] for c in verified}
        except Exception:
            pass
        finally:
            self._preview_lock.release()

    def import_browser_token(self) -> Dict[str, Any]:
        cands = discover_browser_tokens()
        for tok in cands:
            if self.client.check_token_alive(tok):
                self.store.set_token(tok)
                with self._lock:
                    self.token_error = False
                    self.token_error_msg = ""
                self.log("已从本机浏览器导入 Token")
                return {"ok": True}
        return {"ok": False, "stale": bool(cands)}

    def refresh_instances(self, max_age: float = 5.0) -> bool:
        if not self.store.get("token"):
            return False
        if time.time() - self.inst_ts < max_age:
            return False
        if not self._inst_lock.acquire(blocking=False):
            return False
        try:
            if time.time() - self.inst_ts < max_age:
                return False
            insts = self.client.list_instances()
            with self._lock:
                self.instances = insts
            self.inst_ts = time.time()
            return True
        except Exception:
            self.inst_ts = time.time() - max_age + 2.0
            return False
        finally:
            self._inst_lock.release()

    def get_clone_source(self, uuid: str, ttl: float = 30.0) -> Dict[str, Any]:
        ent = self.clone_src_cache
        if ent["uuid"] == uuid and ent["info"] and time.time() - ent["ts"] < ttl:
            return ent["info"]
        info = self.client.get_clone_source_info(uuid)
        self.clone_src_cache = {"ts": time.time(), "uuid": uuid, "info": info}
        return info

    def manual_clone(self, machine_id: str) -> Dict[str, Any]:
        cfg = self.store.snapshot()
        uuid = str(cfg.get("clone_source_uuid") or "").strip()
        if not machine_id or not uuid:
            return {"ok": False, "msg": "缺少 machine_id 或未选择克隆源实例"}
        try:
            src = self.get_clone_source(uuid, ttl=5.0)
            if src["status"] != "shutdown":
                return {"ok": False, "msg": f"源实例未关机 ({src['status']})"}
            with self._lock:
                cand = next((x for x in self.candidates if x["machine_id"] == machine_id), None)
            if cand and not is_clone_compatible(src, cand):
                if src.get("region_name") and cand.get("region_name") and src["region_name"] != cand["region_name"]:
                    return {"ok": False, "msg": f"不支持跨地区克隆（源在 {src['region_name']}，目标在 {cand['region_name']}）"}
                return {"ok": False, "msg": "目标机器架构或 CUDA 与源实例不兼容"}
            resp = self.client.clone_instance(machine_id, cfg.get("req_gpu_amount") or 1, cfg, src)
            if resp.get("code") == "Success":
                self.store.increment_created(disable_auto_create=False)
                with self._lock:
                    self.create_result = {
                        "ok": True,
                        "resp": resp.get("data"),
                        "time": time.strftime("%H:%M:%S"),
                        "ts": time.time(),
                        "kind": "克隆",
                    }
                self.log(f"*** 手动克隆成功 -> {machine_id} ({src['uuid']}) ***")
                self._notify_webhook(f"AutoDL 克隆成功 {src['uuid']}")
                return {"ok": True, "data": resp.get("data")}
            msg = resp.get("msg") or resp.get("code")
            self.log(f"手动克隆失败({machine_id}): {msg}")
            return {"ok": False, "msg": msg}
        except Exception as exc:
            return {"ok": False, "msg": str(exc)}

    def manual_power_on(self, instance_uuid: str) -> Dict[str, Any]:
        if not instance_uuid:
            return {"ok": False, "msg": "缺少 instance_uuid"}
        try:
            resp = self.client.power_on(instance_uuid)
            if resp.get("code") == "Success":
                self.log(f"手动开机成功: {instance_uuid}")
                return {"ok": True}
            return {"ok": False, "msg": resp.get("msg") or resp.get("code")}
        except Exception as exc:
            return {"ok": False, "msg": str(exc)}

    def build_state_payload(self) -> Dict[str, Any]:
        self.refresh_instances(5.0)
        cfg = self.store.snapshot(mask_token=True)
        has_token = bool(self.store.get("token"))
        with self._lock:
            return {
                "running": self.running,
                "last_poll": self.last_poll,
                "poll_ms": self.poll_ms,
                "summary": list(self.summary),
                "candidates": list(self.candidates),
                "instances": list(self.instances),
                "alert_seq": self.alert_seq,
                "alert_msg": self.alert_msg,
                "logs": self.logs[-80:],
                "create_result": self.create_result,
                "history": {
                    g: [v for _, v in pts[-60:]]
                    for g, pts in self.history.items()
                },
                "low_balance": self.low_balance,
                "retry_at": self.retry_at,
                "token_error": self.token_error,
                "token_error_msg": self.token_error_msg,
                "config": cfg,
                "has_token": has_token,
                "time": time.time(),
            }

    def _notify_webhook(self, msg: str) -> None:
        url = str(self.store.get("webhook_url") or "")
        if not url:
            return
        try:
            self.client.send_webhook(url, msg)
        except Exception as exc:
            self.log(f"Webhook 发送失败: {exc}")

    def _check_online_cached(self, machine_id: str, ttl: float) -> bool:
        cached = self.verify_cache.get(machine_id)
        if cached and time.time() - cached[0] < ttl:
            return cached[1]
        ok = self.client.check_machine_online(machine_id)
        self.verify_cache[machine_id] = (time.time(), ok)
        return ok

    def _token_rescue_loop(self) -> None:
        while True:
            try:
                cur_tok = str(self.store.get("token") or "")
                need = (not cur_tok) or self.token_error
                if need:
                    for tok in discover_browser_tokens():
                        if tok != cur_tok and self.client.check_token_alive(tok):
                            self.store.set_token(tok)
                            with self._lock:
                                self.token_error = False
                                self.token_error_msg = ""
                            self.log("检测到新的浏览器登录态，Token 已自动更新")
                            break
            except Exception:
                pass
            time.sleep(15)

    def _monitor_entry(self, stop_ev: threading.Event) -> None:
        try:
            self._monitor_loop(stop_ev)
        except Exception as exc:
            self.log(f"监控循环异常退出: {exc!r}")
            with self._lock:
                if self._stop_ev is stop_ev:
                    self.running = False

    def _monitor_loop(self, stop_ev: threading.Event) -> None:
        self.log("监控已启动")
        idle_hinted = False
        while not stop_ev.is_set():
            cfg = self.store.snapshot()
            gpu_names, region_signs, pair_allowed = extract_query_filters(cfg)
            watch = cfg.get("watch_boot", True)
            if not cfg.get("token") or (not gpu_names and not watch):
                if not idle_hinted:
                    idle_hinted = True
                    reason = "未配置 Token" if not cfg.get("token") else "未选择监控卡型"
                    self.log(f"等待配置: {reason}")
                time.sleep(1)
                continue
            idle_hinted = False
            t0 = time.time()
            try:
                cands: List[Dict[str, Any]] = []
                cur_ids: Set[str] = set()
                cur_avail: Set[str] = set()
                summary: Dict[str, Dict[str, Any]] = {}
                trigger: List[str] = []
                now = time.time()
                cooldown = float(cfg.get("alert_cooldown") or 0)
                alert_parts: List[str] = []

                if gpu_names:
                    machines, _ = self.client.fetch_idle_machines(
                        gpu_names,
                        cfg.get("req_gpu_amount") or 1,
                        region_signs,
                    )
                    cands = filter_candidates(
                        machines,
                        cfg.get("req_gpu_amount") or 1,
                        float(cfg.get("max_price") or 0),
                        pair_allowed=pair_allowed,
                    )
                    ghosts = 0
                    verified = []
                    ttl = float(cfg.get("verify_ttl") or 10)
                    for item in cands[:15]:
                        if self._check_online_cached(item["machine_id"], ttl):
                            verified.append(item)
                        else:
                            ghosts += 1
                    if ghosts:
                        self.log(f"过滤 {ghosts} 台离线缓存机器")
                    cands = verified

                    for c in cands:
                        s = summary.setdefault(
                            c["gpu_name"],
                            {
                                "gpu_name": c["gpu_name"],
                                "idle_machines": 0,
                                "idle_gpus": 0,
                                "min_price": None,
                            },
                        )
                        s["idle_machines"] += 1
                        s["idle_gpus"] += c["idle"]
                        if s["min_price"] is None or c["price"] < s["min_price"]:
                            s["min_price"] = c["price"]

                    cur_ids = {f"{c['machine_id']}|{c['gpu_name']}" for c in cands}
                    cur_avail = {c["gpu_name"] for c in cands}
                    if cfg.get("alert_mode") == "new":
                        trigger = sorted({i.split("|")[1] for i in (cur_ids - self.prev_ids)})
                    else:
                        trigger = sorted(cur_avail - self.prev_avail)
                    if trigger:
                        alert_parts.append(f"发现空闲: {','.join(trigger)} ({len(cur_ids)}台)")

                boot_names: List[str] = []
                new_boot: Set[str] = set()
                try:
                    insts = self.client.list_instances()
                    with self._lock:
                        self.instances = insts
                    self.inst_ts = time.time()
                except Exception as exc:
                    insts = None
                    if watch:
                        self.log(f"实例状态查询失败: {exc}")

                if watch and insts is not None:
                    sel = cfg.get("watch_boot_uuids")
                    watched = insts if sel is None else [i for i in insts if i["uuid"] in set(sel)]
                    bootable = {i["uuid"] for i in watched if i.get("bootable")}
                    new_boot = bootable - self.prev_bootable
                    boot_names = [
                        i.get("machine_alias") or i["uuid"][:12]
                        for i in insts
                        if i["uuid"] in new_boot
                    ]
                    with self._lock:
                        self.prev_bootable = bootable
                    if boot_names:
                        alert_parts.append("实例可开机: " + ",".join(boot_names))

                low_bal_thr = float(cfg.get("low_balance") or 0)
                if low_bal_thr > 0 and now - self.bal_check > 300:
                    self.bal_check = now
                    try:
                        wallet = self.client.get_wallet()
                        assets = ((wallet.get("data") or {}).get("assets") or 0) / 1000.0
                        if assets < low_bal_thr:
                            if self.low_balance is None:
                                alert_parts.append(
                                    f"余额不足: ¥{assets:.2f} 低于阈值 ¥{low_bal_thr:.0f}"
                                )
                            self.low_balance = assets
                        else:
                            self.low_balance = None
                    except Exception:
                        pass

                should_alert = bool(alert_parts) and (now - self.last_alert >= cooldown)
                grab_cd = max(10.0, float(cfg.get("interval") or 3))
                should_grab = (
                    bool(cfg.get("auto_create"))
                    and bool(cands)
                    and within_grab_window(cfg)
                    and (now - self.last_grab >= grab_cd)
                )

                with self._lock:
                    newly = cur_ids - self.prev_ids if self.last_poll else set()
                    for c in cands:
                        c["fresh"] = f"{c['machine_id']}|{c['gpu_name']}" in newly
                    for gname, s_item in summary.items():
                        pts = self.history.setdefault(gname, [])
                        pts.append((now, s_item["idle_gpus"]))
                        if len(pts) > 120:
                            del pts[:-120]
                    self.summary = sorted(summary.values(), key=lambda x: x["gpu_name"])
                    self.candidates = cands
                    self.last_poll = now
                    self.poll_ms = int((now - t0) * 1000)
                    self.token_error = False
                    self.token_error_msg = ""
                    self.prev_ids = cur_ids
                    self.prev_avail = cur_avail
                    if should_alert:
                        self.alert_seq += 1
                        self.last_alert = now
                        self.alert_msg = "; ".join(alert_parts)
                        self.alert_kinds = {"market": bool(trigger), "boot": bool(boot_names)}
                    else:
                        k = self.alert_kinds
                        if k.get("market") and not cur_avail:
                            k["market"] = False
                        if k.get("boot") and not self.prev_bootable:
                            k["boot"] = False
                        if not any(k.values()):
                            self.alert_msg = ""
                    if should_grab:
                        self.last_grab = now

                if should_alert:
                    msg = self.alert_msg
                    self.log(msg)
                    self._notify_webhook(msg)
                    if cfg.get("auto_open_page") and not cfg.get("auto_create") and cands:
                        top = cands[0]
                        req_amt = cfg.get("req_gpu_amount") or 1
                        webbrowser.open(
                            f"https://www.autodl.com/create/{top['region_sign']}/{top['machine_id']}/{req_amt}/payg"
                        )

                if new_boot and cfg.get("auto_power_on"):
                    for inst in list(self.instances):
                        if inst["uuid"] not in new_boot:
                            continue
                        try:
                            resp = self.client.power_on(inst["uuid"])
                            if resp.get("code") == "Success":
                                self.log(f"*** 自动开机成功: {inst.get('machine_alias')} ({inst['uuid']}) ***")
                                self._notify_webhook(f"AutoDL 实例开机 {inst['uuid']}")
                                if cfg.get("auto_open_page"):
                                    webbrowser.open("https://www.autodl.com/console/instance/list")
                            else:
                                self.log(
                                    f"自动开机失败({inst.get('machine_alias')}): {resp.get('msg') or resp.get('code')}"
                                )
                        except Exception as exc:
                            self.log(f"自动开机异常({inst.get('machine_alias')}): {exc}")

                if should_grab:
                    self._try_auto_grab(cands, cfg)

                self.consec_errors = 0
                self.retry_at = 0.0
            except Exception as exc:
                es = str(exc)
                self.consec_errors += 1
                with self._lock:
                    if "AuthorizeFailed" in es or "401" in es or "登录" in es:
                        self.token_error = True
                        self.token_error_msg = "Token 已失效"
                    elif "权限" in es or "无当前资源" in es:
                        self.token_error = True
                        self.token_error_msg = "当前账号无算力市场权限，请更换有权限账号"
                iv = max(2.0, float(cfg.get("interval") or 3))
                backoff = min(120.0, iv * (2 ** min(self.consec_errors, 5)))
                if "429" in es:
                    backoff = max(60.0, backoff)
                    self.log(f"触发限流(429)，退避 {backoff:.0f}s")
                else:
                    self.log(f"查询失败: {es}，{backoff:.0f}s 后重试")
                self.retry_at = time.time() + backoff
                self._wake_ev.clear()
                self._wake_ev.wait(backoff)
                continue

            iv = max(2.0, float(cfg.get("interval") or 3))
            self._wake_ev.clear()
            self._wake_ev.wait(iv * random.uniform(0.8, 1.2))

        with self._lock:
            if self._stop_ev is stop_ev:
                self.running = False
        self.log("监控已停止")

    def _finish_order(
        self, resp: Dict[str, Any], cand: Dict[str, Any], cfg: Dict[str, Any], kind: str
    ) -> bool:
        code = resp.get("code")
        if code == "Success":
            self.store.increment_created(
                disable_auto_create=bool(cfg.get("auto_stop_after_create"))
            )
            with self._lock:
                self.create_result = {
                    "ok": True,
                    "machine": cand,
                    "resp": resp.get("data"),
                    "time": time.strftime("%H:%M:%S"),
                    "ts": time.time(),
                    "kind": kind,
                }
            self.log(
                f"*** {kind}成功! {cand['gpu_name']} {cand['alias']} {cand['region_name']} ¥{cand['price']:.2f}/h ***"
            )
            self._notify_webhook(f"AutoDL {kind}成功 {cand['gpu_name']} {cand['region_name']}")
            if cfg.get("auto_open_page"):
                webbrowser.open("https://www.autodl.com/console/instance/list")
            return True
        if code in ("TORecharge", "InsufficientBalance"):
            self.log(f"{kind}失败({cand['alias']}): 余额不足")
        elif code == "TORealName":
            self.log(f"{kind}失败({cand['alias']}): 需要实名认证")
        else:
            self.log(f"{kind}失败({cand['alias']}): {resp.get('msg') or code}")
        return False

    def _try_auto_grab(self, cands: List[Dict[str, Any]], cfg: Dict[str, Any]) -> None:
        if cfg.get("grab_mode") == "clone":
            self._try_auto_clone(cands, cfg)
            return
        if not cfg.get("base_image_uuid") and not cfg.get("private_image_uuid"):
            self.log("自动创建跳过: 未选择镜像")
            with self._lock:
                self.create_result = {
                    "ok": False,
                    "time": time.strftime("%H:%M:%S"),
                    "ts": time.time(),
                    "msg": "未选择镜像",
                }
            return
        for c in cands[:3]:
            try:
                resp = self.client.create_instance(c["machine_id"], cfg.get("req_gpu_amount") or 1, cfg)
            except Exception as exc:
                self.log(f"创建请求异常({c['alias']}): {exc}")
                continue
            if self._finish_order(resp, c, cfg, "抢卡"):
                return
        with self._lock:
            self.create_result = {
                "ok": False,
                "time": time.strftime("%H:%M:%S"),
                "ts": time.time(),
            }

    def _try_auto_clone(self, cands: List[Dict[str, Any]], cfg: Dict[str, Any]) -> None:
        uuid = str(cfg.get("clone_source_uuid") or "").strip()
        if not uuid:
            self.log("自动克隆跳过: 未选择源实例")
            with self._lock:
                self.create_result = {
                    "ok": False,
                    "time": time.strftime("%H:%M:%S"),
                    "ts": time.time(),
                    "msg": "未选择克隆源实例",
                }
            return
        try:
            src = self.get_clone_source(uuid)
        except Exception as exc:
            self.log(f"克隆源信息获取失败: {exc}")
            return
        if src["status"] != "shutdown":
            self.log(f"克隆源实例未关机({src['status']})，跳过本轮")
            return
        if not (
            src.get("base_image_uuid")
            or src.get("private_image_uuid")
            or src.get("reproduction_uuid")
            or src.get("cg_application_uuid")
        ):
            self.log("克隆源镜像信息缺失，跳过本轮")
            return

        # 优先尝试同 region_sign 机房，其次同 region_name 其他机房
        src_sign = src.get("region_sign") or ""
        ordered = sorted(
            cands,
            key=lambda x: (0 if src_sign and x.get("region_sign") == src_sign else 1, x.get("price", 0)),
        )

        tried = 0
        for c in ordered:
            if tried >= 3:
                break
            if not is_clone_compatible(src, c):
                continue
            pair_key = f"{src_sign}->{c.get('region_sign') or ''}"
            if pair_key in self.clone_bad_regions:
                continue
            if (
                cfg.get("clone_copy_data_disk", True)
                and c.get("data_disk")
                and c["data_disk"] < src["data_disk_used"]
            ):
                self.log(
                    f"跳过 {c['alias']}: 目标数据盘 {c['data_disk'] / (2**30):.0f}G 小于源已用 {src['data_disk_used'] / (2**30):.0f}G"
                )
                continue
            tried += 1
            try:
                resp = self.client.clone_instance(c["machine_id"], cfg.get("req_gpu_amount") or 1, cfg, src)
            except Exception as exc:
                self.log(f"克隆请求异常({c['alias']}): {exc}")
                continue
            if self._finish_order(resp, c, cfg, "克隆"):
                return
            err_msg = str(resp.get("msg") or "")
            if "跨地区" in err_msg:
                self.clone_bad_regions.add(pair_key)
                self.log(f"已跳过不兼容机房: {c.get('region_name')} ({c.get('region_sign')})")
        if tried:
            with self._lock:
                self.create_result = {
                    "ok": False,
                    "time": time.strftime("%H:%M:%S"),
                    "ts": time.time(),
                }
