# -*- coding: utf-8 -*-
"""配置存储与 Windows DPAPI Token 加密。"""

import base64
import json
import os
import threading
from typing import Any, Dict

TOKEN_PREFIX = "dpapi:"
DPAPI_ENTROPY = b"autodl-radar-v1"

DEFAULT_SETTINGS: Dict[str, Any] = {
    "token": "",
    "interval": 3,
    "gpu_names": [],
    "region_sign_list": [],
    "targets": {},
    "req_gpu_amount": 1,
    "max_price": 0,
    "auto_open_page": True,
    "auto_create": False,
    "auto_stop_after_create": True,
    "base_image_uuid": "",
    "private_image_uuid": "",
    "instance_name": "",
    "webhook_url": "",
    "notify_sound": True,
    "alert_mode": "first",
    "alert_cooldown": 30,
    "alarm_duration": 8,
    "verify_ttl": 10,
    "grab_window_enable": False,
    "grab_start": "00:00",
    "grab_end": "23:59",
    "charge_type": "payg",
    "prepay_duration": 1,
    "expand_data_disk_gb": 0,
    "grab_mode": "image",
    "clone_source_uuid": "",
    "clone_copy_data_disk": True,
    "clone_ft_sparse": True,
    "watch_boot": True,
    "watch_boot_uuids": None,
    "auto_power_on": False,
    "low_balance": 0,
    "created_count": 0,
    "monitor_enabled": True,
}


def _dpapi_transform(payload: bytes, decrypt: bool):
    if os.name != "nt":
        return None
    import ctypes
    import ctypes.wintypes as wt

    class DataBlob(ctypes.Structure):
        _fields_ = [
            ("cbData", wt.DWORD),
            ("pbData", ctypes.POINTER(ctypes.c_char)),
        ]

    fn = (
        ctypes.windll.crypt32.CryptUnprotectData
        if decrypt
        else ctypes.windll.crypt32.CryptProtectData
    )
    fn.argtypes = [
        ctypes.POINTER(DataBlob),
        wt.LPCWSTR,
        ctypes.POINTER(DataBlob),
        wt.LPVOID,
        wt.LPVOID,
        wt.DWORD,
        ctypes.POINTER(DataBlob),
    ]
    fn.restype = wt.BOOL

    in_buf = ctypes.create_string_buffer(payload, len(payload))
    in_blob = DataBlob(len(payload), in_buf)
    ent_buf = ctypes.create_string_buffer(DPAPI_ENTROPY, len(DPAPI_ENTROPY))
    ent_blob = DataBlob(len(DPAPI_ENTROPY), ent_buf)
    out_blob = DataBlob()

    if not fn(
        ctypes.byref(in_blob),
        None,
        ctypes.byref(ent_blob),
        None,
        None,
        0,
        ctypes.byref(out_blob),
    ):
        raise RuntimeError("Windows DPAPI call failed")
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(out_blob.pbData)


def encrypt_token(plain: str) -> str:
    raw = _dpapi_transform(plain.encode("utf-8"), decrypt=False)
    if raw is None:
        return plain
    return TOKEN_PREFIX + base64.b64encode(raw).decode("ascii")


def decrypt_token(stored: str) -> str:
    if not stored or not stored.startswith(TOKEN_PREFIX):
        return ""
    try:
        cipher = base64.b64decode(stored[len(TOKEN_PREFIX):])
        raw = _dpapi_transform(cipher, decrypt=True)
        return raw.decode("utf-8") if raw else ""
    except Exception:
        return ""


class ConfigStore:
    """线程安全的本地 JSON 配置读写器。"""

    def __init__(self, path: str):
        self.path = path
        self._lock = threading.RLock()
        self._data: Dict[str, Any] = self._load_from_disk()

    def _load_from_disk(self) -> Dict[str, Any]:
        cfg = dict(DEFAULT_SETTINGS)
        try:
            with open(self.path, "r", encoding="utf-8-sig") as f:
                loaded = json.load(f)
            if isinstance(loaded, dict):
                cfg.update(loaded)
        except Exception:
            pass
        if not cfg.get("token") and cfg.get("token_enc"):
            cfg["token"] = decrypt_token(str(cfg["token_enc"]))
        return cfg

    def snapshot(self, mask_token: bool = False) -> Dict[str, Any]:
        with self._lock:
            out = dict(self._data)
        if mask_token:
            out["token"] = "***" if out.get("token") else ""
            out.pop("token_enc", None)
        return out

    def get(self, key: str, default: Any = None) -> Any:
        with self._lock:
            return self._data.get(key, default)

    def update(self, patch: Dict[str, Any]) -> Dict[str, Any]:
        allowed = set(DEFAULT_SETTINGS.keys())
        with self._lock:
            for k, v in patch.items():
                if k in allowed:
                    self._data[k] = v
            self._persist_locked()
            return dict(self._data)

    def set_token(self, token: str) -> None:
        with self._lock:
            self._data["token"] = token
            self._persist_locked()

    def increment_created(self, disable_auto_create: bool = False) -> None:
        with self._lock:
            self._data["created_count"] = int(self._data.get("created_count") or 0) + 1
            if disable_auto_create:
                self._data["auto_create"] = False
            self._persist_locked()

    def _persist_locked(self) -> None:
        disk = dict(self._data)
        tok = str(disk.get("token") or "")
        if tok and os.name == "nt":
            disk["token"] = ""
            disk["token_enc"] = encrypt_token(tok)
        else:
            disk["token_enc"] = disk.get("token_enc") or ""

        tmp_path = self.path + ".tmp"
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(disk, f, ensure_ascii=False, indent=2)
        os.replace(tmp_path, self.path)
        if os.name != "nt":
            try:
                os.chmod(self.path, 0o600)
            except Exception:
                pass
