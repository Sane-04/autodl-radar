# -*- coding: utf-8 -*-
"""AutoDL 官网 HTTP 接口封装（纯标准库）。"""

import base64
import json
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, List, Optional, Tuple

API_ORIGIN = "https://www.autodl.com/"
SUB_USER_SKIP_PREFIXES = (
    "api/v1/file_storage/",
    "api/v1/machine_pro/",
    "api/v1/wx/",
    "api/v1/net_disk",
)


def is_sub_account_token(token: str) -> bool:
    try:
        part = token.split(".")[1]
        part += "=" * (-len(part) % 4)
        payload = json.loads(base64.urlsafe_b64decode(part))
        return bool(payload.get("sub_name"))
    except Exception:
        return False


def parse_cuda_version(val: Any) -> float:
    try:
        return float(str(val).strip().lower().replace("cuda", "").strip())
    except Exception:
        return -1.0


class AutoDLClient:
    """封装 AutoDL 市场查询、实例管理、创建/克隆与钱包接口。"""

    def __init__(self, token_provider: Callable[[], str]):
        self._get_token = token_provider
        self._ssl = ssl.create_default_context()
        self._region_cache: Dict[str, Any] = {"ts": 0.0, "signs": []}
        self._gpu_type_cache: Dict[str, Any] = {"ts": 0.0, "data": []}
        self._region_gpu_cache: Dict[Tuple[str, ...], Tuple[float, List[str]]] = {}

    def request(
        self,
        path: str,
        method: str = "GET",
        body: Optional[Dict[str, Any]] = None,
        auth: bool = True,
        timeout: int = 15,
        token: Optional[str] = None,
    ) -> Dict[str, Any]:
        tok = token if token is not None else (self._get_token() or "")
        if auth and tok and is_sub_account_token(tok) and path.startswith("api/v1/"):
            if not any(path.startswith(p) for p in SUB_USER_SKIP_PREFIXES):
                path = "api/v1/sub_user/" + path[len("api/v1/"):]

        payload = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(API_ORIGIN + path, data=payload, method=method)
        req.add_header("Content-Type", "application/json")
        req.add_header("User-Agent", "Mozilla/5.0")
        req.add_header("AppVersion", "0.0.0")
        if auth and tok:
            req.add_header("Authorization", tok)

        try:
            with urllib.request.urlopen(req, timeout=timeout, context=self._ssl) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                detail = exc.read().decode("utf-8", "ignore")[:200]
            except Exception:
                pass
            raise RuntimeError(f"HTTP {exc.code} {detail}".strip())

    def check_token_alive(self, token: str) -> bool:
        try:
            resp = self.request("api/v1/machine/search", "POST", {}, token=token)
            return resp.get("code") != "AuthorizeFailed"
        except Exception:
            return False

    def list_gpu_types(self, regions: Optional[List[str]] = None) -> Dict[str, Any]:
        now = time.time()
        if self._gpu_type_cache["data"] and now - self._gpu_type_cache["ts"] < 600:
            all_types = list(self._gpu_type_cache["data"])
        else:
            resp = self.request("api/v1/machine/gpu_type", auth=False)
            all_types = list(resp.get("data") or [])
            if all_types:
                self._gpu_type_cache = {"ts": now, "data": all_types}
            elif resp.get("code") != "Success":
                return resp

        clean_regions = sorted({r.strip() for r in (regions or []) if r and r.strip()})
        if not clean_regions or not self._get_token():
            return {"code": "Success", "data": all_types}

        cache_key = tuple(clean_regions)
        cached = self._region_gpu_cache.get(cache_key)
        if cached and now - cached[0] < 300:
            present = set(cached[1])
        else:
            present = set()
            try:
                seen_total = 0
                for page in range(1, 7):
                    r = self.query_market_page([], 0, clean_regions, page_index=page, page_size=500)
                    if r.get("code") != "Success":
                        return {"code": "Success", "data": all_types}
                    data = r.get("data") or {}
                    lst = data.get("list") or []
                    for m in lst:
                        gn = m.get("gpu_name")
                        if gn:
                            present.add(gn)
                    seen_total += len(lst)
                    total = data.get("result_total") or 0
                    if not lst or seen_total >= total:
                        break
                self._region_gpu_cache[cache_key] = (now, sorted(present))
            except Exception:
                return {"code": "Success", "data": all_types}

        by_name = {item.get("gpu_name"): item for item in all_types if item.get("gpu_name")}
        filtered = [item for item in all_types if item.get("gpu_name") in present]
        for gn in sorted(present):
            if gn not in by_name:
                filtered.append({"gpu_name": gn, "gpu_rank": 0})
        return {"code": "Success", "data": filtered}

    def list_public_regions(self) -> Dict[str, Any]:
        resp = self.request("api/v1/region/list")
        resp["data"] = [
            item
            for item in (resp.get("data") or [])
            if (item.get("visible") or "all") == "all"
        ]
        return resp

    def default_region_signs(self, ttl: float = 1800.0) -> List[str]:
        now = time.time()
        if self._region_cache["signs"] and now - self._region_cache["ts"] < ttl:
            return list(self._region_cache["signs"])
        try:
            resp = self.list_public_regions()
            signs = [x["region_sign"] for x in (resp.get("data") or []) if x.get("region_sign")]
            if signs:
                self._region_cache = {"ts": now, "signs": signs}
        except Exception:
            pass
        return list(self._region_cache["signs"])

    def query_market_page(
        self,
        gpu_names: List[str],
        req_num: int,
        regions: List[str],
        page_index: int = 1,
        page_size: int = 500,
    ) -> Dict[str, Any]:
        effective_regions = regions or self.default_region_signs()
        if not effective_regions:
            raise RuntimeError("获取区域列表失败: region_sign_list 为空")
        body = {
            "charge_type": "payg",
            "region_sign": "",
            "gpu_type_name": gpu_names,
            "machine_tag_name": [],
            "gpu_idle_num": req_num,
            "mount_net_disk": False,
            "instance_disk_size_order": "",
            "date_range": "",
            "date_from": "",
            "date_to": "",
            "page_index": page_index,
            "page_size": page_size,
            "pay_price_order": "",
            "gpu_idle_type": "",
            "default_order": True,
            "region_sign_list": effective_regions,
        }
        return self.request("api/v1/user/machine/list", "POST", body)

    def fetch_idle_machines(
        self, gpu_names: List[str], req_num: int, regions: List[str]
    ) -> Tuple[List[Dict[str, Any]], int]:
        machines: List[Dict[str, Any]] = []
        total = 0
        for page in range(1, 11):
            resp = self.query_market_page(gpu_names, req_num, regions, page_index=page)
            if resp.get("code") != "Success":
                raise RuntimeError(resp.get("msg") or resp.get("code") or "市场查询失败")
            data = resp.get("data") or {}
            machines.extend(data.get("list") or [])
            total = data.get("result_total") or 0
            if len(machines) >= total:
                break
        return machines, total

    def check_machine_online(self, machine_id: str) -> bool:
        try:
            resp = self.request(
                "api/v1/machine/check_machine_online",
                "POST",
                {"machine_id": machine_id},
            )
            return resp.get("data") == 2
        except Exception:
            return True

    def list_images(self) -> Dict[str, Any]:
        base = self.request(
            "api/v1/image/get",
            "POST",
            {"image_type": "base", "page_index": 1, "page_size": 200},
        )
        private: List[Any] = []
        try:
            pr = self.request("api/v1/image/private/get", "POST", {})
            if pr.get("code") == "Success" and pr.get("data"):
                private = pr["data"]
        except Exception:
            pass
        return {"code": "Success", "data": {"base": base.get("data") or [], "private": private}}

    def get_wallet(self) -> Dict[str, Any]:
        return self.request("api/v1/wallet")

    def list_instances(self) -> List[Dict[str, Any]]:
        resp = self.request(
            "api/v1/instance",
            "POST",
            {"page_index": 1, "page_size": 100, "status": [], "charge_type": []},
        )
        if resp.get("code") != "Success":
            raise RuntimeError(resp.get("msg") or resp.get("code") or "实例查询失败")
        items = []
        for item in (resp.get("data") or {}).get("list") or []:
            req_amt = item.get("req_gpu_amount") or 1
            idle_amt = item.get("gpu_idle_num")
            items.append(
                {
                    "uuid": item.get("uuid"),
                    "name": item.get("name") or "",
                    "status": item.get("status") or "",
                    "gpu": item.get("snapshot_gpu_alias_name") or "",
                    "region_name": item.get("region_name") or "",
                    "region_sign": item.get("region_sign") or "",
                    "machine_id": item.get("machine_id") or "",
                    "machine_alias": item.get("machine_alias") or "",
                    "charge_type": item.get("charge_type") or "",
                    "req_gpu_amount": req_amt,
                    "gpu_idle_num": idle_amt,
                    "gpu_all_num": item.get("gpu_all_num"),
                    "start_mode": item.get("start_mode") or "",
                    "bootable": item.get("status") == "shutdown" and (idle_amt or 0) >= req_amt,
                    "data_disk_used": (item.get("usage_info") or {}).get("data_disk_used_size") or 0,
                    "private_image_uuid": item.get("private_image_uuid") or "",
                    "reproduction_uuid": item.get("reproduction_uuid") or "",
                    "reproduction_id": item.get("reproduction_id") or 0,
                    "cg_application_uuid": item.get("cg_application_uuid") or "",
                    "cg_application_info": item.get("cg_application_info") or {},
                }
            )
        return items

    def get_clone_source_info(self, uuid: str) -> Dict[str, Any]:
        q = urllib.parse.quote(uuid)
        detail = (self.request(f"api/v1/instance/detail?instance_uuid={q}").get("data") or {})
        snap = (self.request(f"api/v1/instance/snapshot?instance_uuid={q}").get("data") or {})
        img = snap.get("image") or {}
        used = (detail.get("usage_info") or {}).get("data_disk_used_size") or 0
        priv_uuid = img.get("private_image_uuid") or ""
        repro_uuid = img.get("reproduction_uuid") or ""
        repro_id = img.get("reproduction_id") or 0
        cg_uuid = snap.get("cg_application_uuid") or ""
        cg_info = snap.get("cg_application_info") or {}
        d_mach = detail.get("machine") or {}
        s_mach = snap.get("machine_info_snapshot") or {}
        region_sign = d_mach.get("region_sign") or s_mach.get("region_sign") or ""
        region_name = d_mach.get("region_name") or s_mach.get("region_name") or ""
        try:
            for inst in self.list_instances():
                if inst["uuid"] == uuid:
                    used = max(used, inst.get("data_disk_used") or 0)
                    priv_uuid = priv_uuid or inst.get("private_image_uuid") or ""
                    repro_uuid = repro_uuid or inst.get("reproduction_uuid") or ""
                    repro_id = repro_id or inst.get("reproduction_id") or 0
                    cg_uuid = cg_uuid or inst.get("cg_application_uuid") or ""
                    region_sign = region_sign or inst.get("region_sign") or ""
                    region_name = region_name or inst.get("region_name") or ""
                    if not cg_info and inst.get("cg_application_info"):
                        cg_info = inst["cg_application_info"]
        except Exception:
            pass
        fw = f"{img.get('framework_name') or ''} {img.get('framework_version') or ''}".strip()
        if not fw:
            fw = img.get("image_name") or ""
        return {
            "uuid": detail.get("instance_uuid") or uuid,
            "name": detail.get("instance_name") or "",
            "status": detail.get("status") or "",
            "region_sign": region_sign,
            "region_name": region_name,
            "base_image_uuid": img.get("base_image_uuid") or "",
            "private_image_uuid": priv_uuid,
            "reproduction_uuid": repro_uuid,
            "reproduction_id": repro_id,
            "cg_application_uuid": cg_uuid,
            "cg_application_info": cg_info,
            "cuda": str(img.get("cuda_version") or ""),
            "cpu_arch": img.get("cpu_arch") or snap.get("cpu_arch") or "",
            "chip_corp": img.get("chip_corp") or snap.get("chip_corp") or "",
            "data_disk_used": used,
            "expand_data_disk_size": detail.get("data_disk_expand_size") or 0,
            "framework": fw,
            "image_type": img.get("image_type") or snap.get("image_type") or "",
        }

    def create_instance(self, machine_id: str, gpu_num: int, cfg: Dict[str, Any]) -> Dict[str, Any]:
        charge_type = cfg.get("charge_type") or "payg"
        disk_bytes = int(cfg.get("expand_data_disk_gb") or 0) * (1024 ** 3)
        duration = 1 if charge_type == "payg" else int(cfg.get("prepay_duration") or 1)
        body = {
            "instance_info": {
                "machine_id": machine_id,
                "charge_type": charge_type,
                "req_gpu_amount": gpu_num,
                "base_image_uuid": cfg.get("base_image_uuid") or "",
                "private_image_uuid": cfg.get("private_image_uuid") or "",
                "reproduction_uuid": "",
                "reproduction_id": 0,
                "cg_application_uuid": "",
                "cg_application_info": {
                    "image_name": "",
                    "current_version_id": 0,
                    "current_version": "",
                    "image_id": 0,
                },
                "instance_name": cfg.get("instance_name") or "",
                "expand_data_disk": disk_bytes,
            },
            "price_info": {
                "coupon_id_list": [],
                "machine_id": machine_id,
                "charge_type": charge_type,
                "duration": duration,
                "num": gpu_num,
                "expand_data_disk": disk_bytes,
            },
        }
        ep = (
            "api/v1/order/instance/create/payg"
            if charge_type == "payg"
            else "api/v1/order/instance/create/prepay"
        )
        return self.request(ep, "POST", body)

    def clone_instance(
        self, machine_id: str, gpu_num: int, cfg: Dict[str, Any], src: Dict[str, Any]
    ) -> Dict[str, Any]:
        charge_type = cfg.get("charge_type") or "payg"
        disk_bytes = max(
            int(cfg.get("expand_data_disk_gb") or 0) * (1024 ** 3),
            int(src.get("expand_data_disk_size") or 0),
        )
        duration = 1 if charge_type == "payg" else int(cfg.get("prepay_duration") or 1)
        body = {
            "instance_uuid": src["uuid"],
            "instance_info": {
                "machine_id": machine_id,
                "charge_type": charge_type,
                "req_gpu_amount": gpu_num,
                "base_image_uuid": src.get("base_image_uuid") or "",
                "private_image_uuid": src.get("private_image_uuid") or "",
                "reproduction_uuid": src.get("reproduction_uuid") or "",
                "reproduction_id": src.get("reproduction_id") or 0,
                "cg_application_uuid": src.get("cg_application_uuid") or "",
                "cg_application_info": src.get("cg_application_info") or {},
                "instance_name": cfg.get("instance_name") or "",
                "expand_data_disk": disk_bytes,
                "copy_data_disk_after_clone": bool(cfg.get("clone_copy_data_disk", True)),
                "keep_src_user_service_address_after_clone": False,
                "ft_sparse": bool(cfg.get("clone_ft_sparse", True)),
            },
            "price_info": {
                "coupon_id_list": [],
                "machine_id": machine_id,
                "charge_type": charge_type,
                "duration": duration,
                "num": gpu_num,
                "expand_data_disk": disk_bytes,
            },
        }
        ep = (
            "api/v1/order/instance/clone/payg"
            if charge_type == "payg"
            else "api/v1/order/instance/clone/prepay"
        )
        return self.request(ep, "POST", body)

    def power_on(self, instance_uuid: str) -> Dict[str, Any]:
        return self.request("api/v1/instance/power_on", "POST", {"instance_uuid": instance_uuid})

    def send_webhook(self, template_url: str, message: str) -> None:
        if not template_url:
            return
        url = template_url.replace("{msg}", urllib.parse.quote(message))
        urllib.request.urlopen(url, timeout=8, context=self._ssl).close()
