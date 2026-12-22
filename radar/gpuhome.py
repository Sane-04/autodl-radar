# -*- coding: utf-8 -*-
"""智川云 (gpuhome.cc / RiverMind) 空卡监控与抢卡后端。"""

import base64
import hashlib
import json
import os
import shutil
import ssl
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GP_CONFIG_PATH = os.path.join(ROOT_DIR, "gpuhome_config.json")
API_ORIGIN = "https://gpuhome.cc"
WEB_ORIGIN = "https://gpuhome.cc"
SSL_CTX = ssl.create_default_context()
TOKEN_ENC_PREFIX = "dpapi:"

DEFAULT_GP_CONFIG = {
    "token": "",
    "token_enc": "",
    "targets": {},                # { "<dc_id>": { "dc_id": 12, "dc_name": "...", "gpu_names": [...] } }
    "gpu_names": [],
    "datacenters": [],            # 机房 id 列表, 空=全部
    "interval": 5,                # 轮询间隔(秒)
    "req_gpu_amount": 1,          # 每个 SKU 至少 GPU 数
    "max_price": 0,               # 最高单卡单价(元/时), 0=不限
    "auto_open_page": False,      # 发现空闲自动打开创建页
    "auto_create": False,         # 自动下单
    "auto_stop_after_create": True,
    "charge_type": "payg",        # payg/daily/weekly/monthly
    "prepay_duration": 1,
    "expand_disk_gb": 0,
    "image_id": 11,               # 默认 PyTorch 2.8.0 CUDA12.8
    "self_image_id": 0,
    "notify_sound": True,
    "alarm_duration": 8,
    "webhook_url": "",
    "created_count": 0,
    "monitor_enabled": False,
}

PAY_TYPE_MAP = {"payg": "usetime", "daily": "day", "weekly": "week", "monthly": "month"}

STATUS_TEXT = {
    0: "启动中", 1: "排队中", 2: "启动中", 3: "运行中", 4: "关机中", 5: "已关机",
    7: "异常", 8: "已删除", 9: "重置中", 10: "重置完成", 11: "克隆锁定", 12: "克隆中",
    14: "拉取镜像", 15: "远程拉取镜像", 16: "克隆排队", 17: "克隆可取消锁定",
    18: "私有镜像拉取失败",
}


# --------------------------------------------------------------------------
# DPAPI (仅当前 Windows 用户可解)
# --------------------------------------------------------------------------
def _dpapi(data, unprotect):
    if os.name != "nt":
        return None
    import ctypes
    import ctypes.wintypes as wt

    class _BLOB(ctypes.Structure):
        _fields_ = [("cbData", wt.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

    fun = (ctypes.windll.crypt32.CryptUnprotectData if unprotect
           else ctypes.windll.crypt32.CryptProtectData)
    fun.argtypes = [ctypes.POINTER(_BLOB), wt.LPCWSTR, ctypes.POINTER(_BLOB),
                    wt.LPVOID, wt.LPVOID, wt.DWORD, ctypes.POINTER(_BLOB)]
    fun.restype = wt.BOOL
    ibuf = ctypes.create_string_buffer(data, len(data))
    ib = _BLOB(len(data), ibuf)
    entropy = b"gpuhome-sniper-v1"
    ebuf = ctypes.create_string_buffer(entropy, len(entropy))
    ent = _BLOB(len(entropy), ebuf)
    ob = _BLOB()
    if not fun(ctypes.byref(ib), None, ctypes.byref(ent), None, None, 0,
               ctypes.byref(ob)):
        raise RuntimeError("DPAPI call failed")
    try:
        return ctypes.string_at(ob.pbData, ob.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(ob.pbData)


def token_encrypt(tok):
    enc = _dpapi(tok.encode("utf-8"), unprotect=False)
    if enc is None:
        return tok
    return TOKEN_ENC_PREFIX + base64.b64encode(enc).decode()


def token_decrypt(stored):
    if not stored or not stored.startswith(TOKEN_ENC_PREFIX):
        return ""
    try:
        raw = _dpapi(base64.b64decode(stored[len(TOKEN_ENC_PREFIX):]), unprotect=True)
        return raw.decode("utf-8") if raw else ""
    except Exception:
        return ""


def load_config():
    cfg = dict(DEFAULT_GP_CONFIG)
    try:
        with open(GP_CONFIG_PATH, "r", encoding="utf-8-sig") as f:
            cfg.update(json.load(f))
    except Exception:
        pass
    if not isinstance(cfg.get("targets"), dict):
        cfg["targets"] = {}
    if not cfg.get("token") and cfg.get("token_enc"):
        cfg["token"] = token_decrypt(cfg["token_enc"])
    return cfg


STATE = {
    "config": load_config(),
    "running": False,
    "stop": threading.Event(),
    "wake": threading.Event(),
    "logs": [],
    "last_poll": 0.0,
    "poll_ms": 0,
    "summary": [],
    "candidates": [],
    "alert_seq": 0,
    "alert_msg": "",
    "create_result": None,
    "token_error": False,
    "token_error_msg": "",
    "retry_at": 0.0,
    "consec_errors": 0,
    "balance": None,
    "balance_ts": 0.0,
    "instances": [],
    "inst_ts": 0.0,
    "history": {},
    "first_poll_done": False,
    "prev_keys": set(),
    "meta_cache": None,
}
LOCK = threading.Lock()
INST_LOCK = threading.Lock()


def log(msg):
    line = time.strftime("%H:%M:%S") + "  " + msg
    try:
        print("[GP] " + line, flush=True)
    except Exception:
        pass
    with LOCK:
        STATE["logs"].append(line)
        if len(STATE["logs"]) > 300:
            STATE["logs"] = STATE["logs"][-300:]


def save_config():
    cfg = dict(STATE["config"])
    tok = cfg.get("token") or ""
    if tok and os.name == "nt":
        cfg["token"] = ""
        cfg["token_enc"] = token_encrypt(tok)
    else:
        cfg["token_enc"] = cfg.get("token_enc") or ""
    tmp = GP_CONFIG_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
    os.replace(tmp, GP_CONFIG_PATH)


def _effective_gpu_names(cfg):
    targets = cfg.get("targets")
    if isinstance(targets, dict) and targets:
        seen = []
        for entry in targets.values():
            if not isinstance(entry, dict):
                continue
            for g in (entry.get("gpu_names") or []):
                if g and g not in seen:
                    seen.append(g)
        return seen
    return [g for g in (cfg.get("gpu_names") or []) if g]


def _allowed_dc_gpu_pairs(cfg):
    targets = cfg.get("targets")
    if not isinstance(targets, dict) or not targets:
        return None
    pairs = set()
    for key, entry in targets.items():
        if not isinstance(entry, dict):
            continue
        try:
            dc_id = int(entry.get("dc_id") if entry.get("dc_id") is not None else key)
        except Exception:
            continue
        for g in (entry.get("gpu_names") or []):
            if g:
                pairs.add((dc_id, str(g)))
    return pairs


# --------------------------------------------------------------------------
# 智川云 HTTP
# --------------------------------------------------------------------------
class GpError(Exception):
    def __init__(self, msg, code=None):
        Exception.__init__(self, msg)
        self.code = code


class GpAuthError(GpError):
    pass


def _auth_like(code, msg):
    if code in (401, 403, 10002, "401", "403", "10002", "B2006"):
        return True
    m = (msg or "").lower()
    return ("登录" in m) or ("token" in m) or ("授权" in m) or ("认证" in m)


def gp_request(path, method="GET", body=None, params=None, token=None, timeout=25):
    tok = token if token is not None else STATE["config"].get("token", "")
    url = API_ORIGIN + path
    if params:
        clean = {k: v for k, v in params.items() if v is not None and v != ""}
        if clean:
            url += "?" + urllib.parse.urlencode(clean, doseq=True)
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Accept", "application/json, text/plain, */*")
    req.add_header("Content-Type", "application/json")
    req.add_header("Origin", WEB_ORIGIN)
    req.add_header("Referer", WEB_ORIGIN + "/console/instances/list")
    req.add_header(
        "User-Agent",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36",
    )
    if tok:
        req.add_header("Authorization", "Bearer " + tok)
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as r:
            raw = r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        raw = ""
        try:
            raw = e.read().decode("utf-8", "replace")
        except Exception:
            pass
        msg = "HTTP %s" % e.code
        code = e.code
        try:
            j = json.loads(raw)
            msg = j.get("msg") or j.get("message") or msg
            code = j.get("code", code)
        except Exception:
            if raw:
                msg = "%s %s" % (msg, raw[:120])
        if e.code in (401, 403) or _auth_like(code, msg):
            raise GpAuthError(msg, code)
        raise GpError(msg, code)
    except Exception as e:
        if isinstance(e, GpError):
            raise
        raise GpError(str(e))
    try:
        j = json.loads(raw)
    except Exception:
        raise GpError("返回不是 JSON: " + raw[:120])
    code = j.get("code")
    if code not in (0, 200, "0", "Success"):
        msg = j.get("msg") or j.get("message") or ("code=%s" % code)
        if _auth_like(code, msg):
            raise GpAuthError(msg, code)
        raise GpError(msg, code)
    return j.get("data")


def user_info(token=None, timeout=15):
    return gp_request("/api/v1/user/user_info", token=token, timeout=timeout) or {}


def verify_token(tok):
    try:
        user_info(token=tok, timeout=12)
        return True
    except Exception:
        return False


# --------------------------------------------------------------------------
# 数据缓存
# --------------------------------------------------------------------------
DC_CACHE = {"ts": 0.0, "rows": []}
IMG_CACHE = {"ts": 0.0, "rows": []}


def get_datacenters(ttl=1800):
    now = time.time()
    if DC_CACHE["rows"] and now - DC_CACHE["ts"] < ttl:
        return DC_CACHE["rows"]
    try:
        data = gp_request("/api/v1/data_center/tag", params={"d_type": "all"}) or []
        rows = []
        for x in data:
            try:
                dc_id = int(x.get("data_center_id"))
            except Exception:
                continue
            rows.append({
                "id": dc_id,
                "name": (x.get("data_center_name") or ("机房 %s" % dc_id)).strip(),
                "region_id": x.get("region_id") or 0,
            })
        if rows:
            rows.sort(key=lambda r: r["id"])
            DC_CACHE.update(ts=now, rows=rows)
    except GpAuthError:
        raise
    except Exception:
        pass
    return DC_CACHE["rows"]


def list_products(gpu_names=None, timeout=25):
    params = {}
    if gpu_names:
        names = [n for n in gpu_names if n]
        if names:
            params["gpu_names"] = ",".join(names)
    data = gp_request("/api/v1/products/list", params=params, timeout=timeout) or []
    return data if isinstance(data, list) else []


def build_candidates(products, cfg, dc_by_id, prev_keys=None, mark_fresh=False):
    allowed_pairs = _allowed_dc_gpu_pairs(cfg)
    names = set(_effective_gpu_names(cfg))
    dc_filter = set()
    for x in (cfg.get("datacenters") or []):
        try:
            dc_filter.add(int(x))
        except Exception:
            pass
    req_gpu = int(cfg.get("req_gpu_amount") or 1)
    min_nodes = int(cfg.get("min_nodes") or 1)
    max_price = float(cfg.get("max_price") or 0)
    prev_set = prev_keys or set()
    out = []
    for p in products:
        gpu_name = p.get("gpu_name") or ""
        if names and gpu_name not in names:
            continue
        for s in (p.get("product_skus") or []):
            try:
                nodes = int(s.get("nodes_left") or 0)
                gpu_num = int(s.get("gpu_num") or p.get("gpu_num") or 1)
                dc_id = int(s.get("datacenter_id") or 0)
                sku_id = int(s.get("gpu_sku_id") or 0)
                price_cents = float(s.get("current_price") or 0)
            except Exception:
                continue
            if nodes < min_nodes or gpu_num < req_gpu:
                continue
            if allowed_pairs is not None:
                if (dc_id, gpu_name) not in allowed_pairs:
                    continue
            elif dc_filter and dc_id not in dc_filter:
                continue
            price_total = price_cents / 100.0
            price_per_card = price_total / max(gpu_num, 1)
            if max_price > 0 and price_per_card > max_price:
                continue
            dc = dc_by_id.get(dc_id) or {}
            key = "%d:%d" % (sku_id, dc_id)
            out.append({
                "key": key,
                "fresh": bool(mark_fresh and key not in prev_set),
                "gpu_name": gpu_name,
                "gpu_memory_gb": round((p.get("gpu_memory") or 0) / (1024 ** 3)),
                "sku_id": sku_id,
                "sku_code": s.get("gpu_sku_code") or str(sku_id),
                "gpu_num": gpu_num,
                "nodes_left": nodes,
                "dc_id": dc_id,
                "dc_name": dc.get("name") or ("机房 %d" % dc_id),
                "region_id": s.get("region_id") or dc.get("region_id") or 0,
                "price_total": round(price_total, 2),
                "price_per_card": round(price_per_card, 2),
                "disk_type": p.get("disk_type") or "",
                "max_disk_left_gb": round((s.get("max_disk_left") or 0) / (1024 ** 3)),
                "cpu_per_gpu": s.get("cpu_per_gpu") or p.get("cpu_per_gpu") or 0,
                "mem_per_gpu_gb": round((s.get("mem_per_gpu") or p.get("mem_per_gpu") or 0) / (1024 ** 3)),
            })
    out.sort(key=lambda c: (c["price_per_card"], -c["nodes_left"], c["gpu_name"]))
    return out


def summarize(candidates):
    agg = {}
    for c in candidates:
        g = agg.setdefault(c["gpu_name"], {
            "gpu_name": c["gpu_name"], "nodes": 0, "skus": 0,
            "min_price": None, "min_gpu_num": None, "max_gpu_num": None,
        })
        g["nodes"] += c["nodes_left"]
        g["skus"] += 1
        if g["min_price"] is None or c["price_per_card"] < g["min_price"]:
            g["min_price"] = c["price_per_card"]
        g["min_gpu_num"] = c["gpu_num"] if g["min_gpu_num"] is None else min(g["min_gpu_num"], c["gpu_num"])
        g["max_gpu_num"] = c["gpu_num"] if g["max_gpu_num"] is None else max(g["max_gpu_num"], c["gpu_num"])
    return sorted(agg.values(), key=lambda x: -(x["nodes"] or 0))


def create_url(c):
    q = urllib.parse.urlencode({
        "gpu_model": c["gpu_name"],
        "gpu_count": c["gpu_num"],
        "data_center_id": c["dc_id"],
        "gpu_sku_id": c["sku_id"],
    })
    return WEB_ORIGIN + "/market/create-instance?" + q


def create_order(c, cfg, image_id=None):
    img = int(image_id if image_id is not None else (cfg.get("image_id") or 0))
    if not img and not int(cfg.get("self_image_id") or 0):
        raise GpError("未选择镜像 image_id")
    pay_type = PAY_TYPE_MAP.get(cfg.get("charge_type") or "payg", "usetime")
    payload = {
        "product_sku_code": c.get("sku_code") or str(c.get("sku_id")),
        "pay_type": pay_type,
        "gpu_num": int(c.get("gpu_num") or 1),
        "image_id": 0,
        "self_image_id": 0,
    }
    if int(cfg.get("self_image_id") or 0) > 0 and image_id is None:
        payload["self_image_id"] = int(cfg["self_image_id"])
        payload["image_id"] = 0
    else:
        payload["image_id"] = img
    if pay_type != "usetime":
        payload["pay_type_num"] = int(cfg.get("prepay_duration") or 1)
    try:
        expand = float(cfg.get("expand_disk_gb") or 0)
    except Exception:
        expand = 0
    if expand > 0:
        payload["datadisk_expand_size"] = expand
    return gp_request("/api/v1/order/create", "POST", payload)


# --------------------------------------------------------------------------
# 浏览器 Local Storage token 提取
# 智川云前端用 secure-ls (AES + LZString.compressToUTF16) 持久化 pinia 状态
# --------------------------------------------------------------------------
def _snappy_decode(data):
    pos = 0
    res = 0
    shift = 0
    while pos < len(data):
        b = data[pos]
        pos += 1
        res |= (b & 0x7f) << shift
        if not b & 0x80:
            break
        shift += 7
    out = bytearray()
    n = len(data)
    while pos < n:
        tag = data[pos] & 3
        if tag == 0:
            ln = data[pos] >> 2
            pos += 1
            if ln < 60:
                ln += 1
            else:
                nb = ln - 59
                ln = int.from_bytes(data[pos:pos + nb], "little") + 1
                pos += nb
            out += data[pos:pos + ln]
            pos += ln
        else:
            if tag == 1:
                ln = 4 + ((data[pos] >> 2) & 7)
                off = ((data[pos] & 0xe0) << 3) | data[pos + 1]
                pos += 2
            elif tag == 2:
                ln = 1 + (data[pos] >> 2)
                off = int.from_bytes(data[pos + 1:pos + 3], "little")
                pos += 3
            else:
                ln = 1 + (data[pos] >> 2)
                off = int.from_bytes(data[pos + 1:pos + 5], "little")
                pos += 5
            end = len(out)
            for i in range(ln):
                out.append(out[end - off + i])
    return bytes(out)


def _varint(buf, pos):
    res = 0
    shift = 0
    while pos < len(buf):
        b = buf[pos]
        pos += 1
        res |= (b & 0x7f) << shift
        if not b & 0x80:
            return res, pos
        shift += 7
    return res, pos


def _read_maybe_locked(fp):
    try:
        with open(fp, "rb") as f:
            return f.read()
    except Exception:
        try:
            tmp = os.path.join(
                tempfile.gettempdir(),
                "gp_ls_%d_%s" % (os.getpid(), os.path.basename(fp)),
            )
            shutil.copyfile(fp, tmp)
            with open(tmp, "rb") as f:
                data = f.read()
            os.remove(tmp)
            return data
        except Exception:
            return b""


def _ls_block(buf, off, size):
    raw = buf[off:off + size]
    if len(raw) != size:
        return b""
    ctype = buf[off + size] if off + size < len(buf) else 1
    if ctype == 1:
        try:
            return _snappy_decode(raw)
        except Exception:
            return b""
    return raw


def _ls_entries(block):
    if len(block) < 4:
        return []
    nrestart = int.from_bytes(block[-4:], "little")
    limit = len(block) - 4 - 4 * nrestart
    if limit < 0:
        limit = len(block)
    out = []
    pos = 0
    prev = b""
    while pos < limit:
        shared, pos = _varint(block, pos)
        non_shared, pos = _varint(block, pos)
        vlen, pos = _varint(block, pos)
        if pos + non_shared + vlen > limit:
            break
        key = prev[:shared] + block[pos:pos + non_shared]
        pos += non_shared
        val = block[pos:pos + vlen]
        pos += vlen
        out.append((key, val))
        prev = key
    return out


def _ls_table(path):
    raw = _read_maybe_locked(path)
    if len(raw) < 48 or raw[-8:] != b"\x57\xfb\x80\x8b\x24\x75\x47\xdb":
        return []
    try:
        p = len(raw) - 48
        _, p = _varint(raw, p)
        _, p = _varint(raw, p)
        ioff, p = _varint(raw, p)
        isize, p = _varint(raw, p)
    except Exception:
        return []
    out = []
    for _, handle in _ls_entries(_ls_block(raw, ioff, isize)):
        try:
            o, q = _varint(handle, 0)
            s, q = _varint(handle, q)
        except Exception:
            continue
        out.extend(_ls_entries(_ls_block(raw, o, s)))
    return out


def _ls_log(path):
    raw = _read_maybe_locked(path)
    out = []
    pos = 0
    n = len(raw)
    scratch = b""
    while pos + 7 <= n:
        if pos % 32768 > 32768 - 7:
            pos += 32768 - (pos % 32768)
            continue
        try:
            _crc, length, rtype = (
                int.from_bytes(raw[pos:pos + 4], "little"),
                int.from_bytes(raw[pos + 4:pos + 6], "little"),
                raw[pos + 6],
            )
        except Exception:
            break
        pos += 7
        if rtype == 0 and length == 0:
            pos += 32768 - (pos % 32768)
            continue
        data = raw[pos:pos + length]
        pos += length
        if rtype == 1:
            rec = data
        elif rtype == 2:
            scratch = data
            continue
        elif rtype == 3:
            scratch += data
            continue
        elif rtype == 4:
            rec = scratch + data
            scratch = b""
        else:
            continue
        if len(rec) < 12:
            continue
        try:
            seq = int.from_bytes(rec[:8], "little")
            count = int.from_bytes(rec[8:12], "little")
            q = 12
            for i in range(count):
                if q >= len(rec):
                    break
                typ = rec[q]
                q += 1
                klen, q = _varint(rec, q)
                key = rec[q:q + klen]
                q += klen
                if typ == 1:
                    vlen, q = _varint(rec, q)
                    val = rec[q:q + vlen]
                    q += vlen
                    out.append((key, val, seq + i))
        except Exception:
            continue
    return out


def _lz_decompress_utf16(comp):
    data_val = ord(comp[0]) - 32
    data_pos = 16384
    data_index = 1

    def next_val():
        nonlocal data_val, data_pos, data_index
        resb = data_val & data_pos
        data_pos >>= 1
        if data_pos == 0:
            data_pos = 16384
            if data_index < len(comp):
                data_val = ord(comp[data_index]) - 32
                data_index += 1
            else:
                data_val = 0
        return 1 if resb > 0 else 0

    def read_bits(n):
        bits = 0
        power = 1
        for _ in range(n):
            if next_val():
                bits |= power
            power <<= 1
        return bits

    dictionary = ["", "", ""]
    enlarge_in = 4
    dict_size = 4
    num_bits = 3
    result = []
    nxt = read_bits(2)
    if nxt == 0:
        c = chr(read_bits(8))
    elif nxt == 1:
        c = chr(read_bits(16))
    else:
        return ""
    dictionary.append(c)
    w = c
    result.append(c)
    while True:
        if data_index > len(comp):
            return ""
        cbits = read_bits(num_bits)
        if cbits == 0:
            dictionary.append(chr(read_bits(8)))
            cidx = dict_size
            dict_size += 1
            enlarge_in -= 1
        elif cbits == 1:
            dictionary.append(chr(read_bits(16)))
            cidx = dict_size
            dict_size += 1
            enlarge_in -= 1
        elif cbits == 2:
            return "".join(result)
        else:
            cidx = cbits
        if enlarge_in == 0:
            enlarge_in = 1 << num_bits
            num_bits += 1
        if cidx < len(dictionary):
            entry = dictionary[cidx]
            if entry is None:
                return None
        elif cidx == dict_size:
            entry = w + w[0]
        else:
            return None
        result.append(entry)
        dictionary.append(w + entry[0])
        dict_size += 1
        enlarge_in -= 1
        w = entry
        if enlarge_in == 0:
            enlarge_in = 1 << num_bits
            num_bits += 1


def _decrypt_secure_ls(js_str):
    """secure-ls: LZString UTF16 -> AES-CBC(OpenSSL KDF, md5) -> JSON."""
    try:
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    except Exception:
        return None
    try:
        dec_json = _lz_decompress_utf16(js_str)
        if not dec_json:
            return None
        raw = base64.b64decode(dec_json)
        if raw[:8] != b"Salted__":
            return None
        salt, ct = raw[8:16], raw[16:]
        d = b""
        prev = b""
        passwd = b"rivermind-2025"
        while len(d) < 48:
            prev = hashlib.md5(prev + passwd + salt).digest()
            d += prev
        key, iv = d[:32], d[32:48]
        dec = Cipher(algorithms.AES(key), modes.CBC(iv)).decryptor()
        pt = dec.update(ct) + dec.finalize()
        pt = pt[:-pt[-1]]
        obj = json.loads(pt.decode("utf-8"))
        if isinstance(obj, str):
            obj = json.loads(obj)
        return obj
    except Exception:
        return None


def _decode_ls_value(v):
    if not v:
        return ""
    try:
        if v[0] == 0:
            return v[1:].decode("utf-16-le", "ignore")
        if v[0] == 1:
            return v[1:].decode("latin-1")
    except Exception:
        pass
    try:
        return v.decode("utf-8", "ignore")
    except Exception:
        return ""


def scan_browser_token(verbose=False):
    """扫描本机 Chromium 系浏览器 Local Storage, 返回 (token, stale)."""
    lad = os.environ.get("LOCALAPPDATA", "")
    rad = os.environ.get("APPDATA", "")
    homes = [
        os.path.join(lad, "Google", "Chrome", "User Data"),
        os.path.join(lad, "Google", "Chrome Beta", "User Data"),
        os.path.join(lad, "Microsoft", "Edge", "User Data"),
        os.path.join(lad, "BraveSoftware", "Brave-Browser", "User Data"),
        os.path.join(lad, "Chromium", "User Data"),
        os.path.join(lad, "QQBrowser", "User Data"),
        os.path.join(rad, "SogouExplorer"),
    ]
    cands = []   # (exp, seq, token)
    for home in homes:
        if not os.path.isdir(home):
            continue
        for dirpath, _dirs, files in os.walk(home):
            if "Local Storage" not in dirpath:
                continue
            for fn in files:
                if not (fn.endswith(".ldb") or fn.endswith(".log")):
                    continue
                fp = os.path.join(dirpath, fn)
                try:
                    entries = _ls_table(fp) if fn.endswith(".ldb") else [
                        (k, v, s) for k, v, s in _ls_log(fp)
                    ]
                except Exception:
                    continue
                for item in entries:
                    if len(item) == 2:
                        k, v = item
                        seq = 0
                    else:
                        k, v, seq = item
                    if b"gpuhome.cc" not in k[:120] or b"core-access" not in k[-80:]:
                        continue
                    js = _decode_ls_value(v)
                    if not js or len(js) < 20:
                        continue
                    obj = _decrypt_secure_ls(js)
                    if not obj:
                        continue
                    tok = obj.get("accessToken") if isinstance(obj, dict) else None
                    if not tok:
                        continue
                    exp = 0
                    try:
                        part = tok.split(".")[1]
                        part += "=" * (-len(part) % 4)
                        exp = int(json.loads(base64.urlsafe_b64decode(part)).get("exp") or 0)
                    except Exception:
                        pass
                    cands.append((exp, seq, tok))
    now = time.time()
    valid = [c for c in cands if c[0] > now + 60]
    if valid:
        valid.sort(key=lambda x: (x[0], x[1]))
        tok = valid[-1][2]
        if verbose:
            log("从浏览器读取到智川云 Token (剩余 %d 天)" %
                max(0, int((valid[-1][0] - now) // 86400)))
        return tok, False
    if cands:
        cands.sort(key=lambda x: x[1])
        return cands[-1][2], True
    return None, False


def auto_import_token():
    tok, stale = scan_browser_token(verbose=True)
    if not tok:
        return {"ok": False, "stale": False, "msg": "未找到智川云登录态，请先在浏览器登录 gpuhome.cc"}
    if not verify_token(tok):
        return {"ok": False, "stale": True, "msg": "找到旧 Token 但已失效，请在 gpuhome.cc 重新登录后再试"}
    STATE["config"]["token"] = tok
    STATE["token_error"] = False
    STATE["token_error_msg"] = ""
    STATE["balance_ts"] = 0.0
    STATE["meta_cache"] = None
    save_config()
    log("已从浏览器导入智川云 Token")
    return {"ok": True}


def token_rescue_loop():
    while True:
        try:
            need = (not STATE["config"].get("token")) or STATE.get("token_error")
            if need:
                tok, _stale = scan_browser_token()
                if tok and tok != STATE["config"].get("token") and verify_token(tok):
                    STATE["config"]["token"] = tok
                    STATE["token_error"] = False
                    STATE["token_error_msg"] = ""
                    STATE["balance_ts"] = 0.0
                    STATE["meta_cache"] = None
                    save_config()
                    log("检测到新的智川云浏览器登录态，Token 已自动更新")
            time.sleep(20)
        except Exception:
            time.sleep(20)


# --------------------------------------------------------------------------
# 余额 / 实例
# --------------------------------------------------------------------------
def refresh_balance(ttl=30.0):
    now = time.time()
    if STATE.get("balance") is not None and now - STATE.get("balance_ts", 0) < ttl:
        return STATE["balance"]
    if not STATE["config"].get("token"):
        return STATE.get("balance")
    try:
        u = user_info(timeout=12)
        bal = {
            "account": u.get("account_remain_amount") or 0,
            "voucher": u.get("voucher_remain_amount") or 0,
            "coupon": u.get("coupon_remain_amount") or 0,
            "total": (u.get("account_remain_amount") or 0)
                     + (u.get("voucher_remain_amount") or 0)
                     + (u.get("coupon_remain_amount") or 0),
            "user_id": u.get("user_id"),
            "phone": u.get("phone") or "",
        }
        STATE["balance"] = bal
        STATE["balance_ts"] = now
        STATE["token_error"] = False
        return bal
    except GpAuthError as e:
        STATE["token_error"] = True
        STATE["token_error_msg"] = str(e)
        return STATE.get("balance")
    except Exception:
        return STATE.get("balance")


def _norm_instance(x, dc_by_id):
    try:
        code = int(x.get("status"))
    except Exception:
        code = -1
    dc_id = x.get("datacenter_id")
    dc = dc_by_id.get(int(dc_id)) if dc_id not in (None, "") else None
    uuid = x.get("instance_uuid") or (str(x.get("instance_id")) if x.get("instance_id") else "")
    return {
        "uuid": uuid,
        "instance_id": x.get("instance_id") or 0,
        "name": (x.get("nick_name") or "").strip() or "未命名",
        "status": code,
        "status_text": STATUS_TEXT.get(code, "其他"),
        "gpu": x.get("product_name") or "",
        "gpu_count": x.get("req_gpu_count") or 0,
        "gpu_num": x.get("req_gpu_count") or 0,
        "dc_id": dc_id,
        "dc_name": x.get("datacenter_name") or (dc or {}).get("name") or "",
        "region_id": x.get("region_id") or 0,
        "image": "/".join([v for v in (x.get("image_name"), x.get("image_version")) if v]) or "",
        "charge_type": x.get("charge_type"),
        "stop_time": x.get("stop_time") or "",
        "release_time": x.get("release_time") or "",
        "ssh": x.get("ssh_command") or "",
        "jupyter": x.get("jupyter_link") or "",
        "sku_code": x.get("product_sku_code") or "",
        "can_start": code == 5,
        "can_stop": code in (0, 1, 2, 3, 14, 15, 17),
    }


def refresh_instances(max_age=5.0):
    now = time.time()
    if STATE.get("inst_ts") and now - STATE["inst_ts"] < max_age:
        return STATE["instances"]
    if not INST_LOCK.acquire(False):
        return STATE.get("instances") or []
    try:
        if not STATE["config"].get("token"):
            return []
        try:
            data = gp_request(
                "/api/v1/jupyter/list_notebook",
                params={"page_no": 1, "page_size": 100},
                timeout=20,
            ) or {}
            raw = data.get("dataList") or []
            try:
                dcs = {d["id"]: d for d in get_datacenters()}
            except Exception:
                dcs = {}
            insts = [_norm_instance(x, dcs) for x in raw]
            STATE["instances"] = insts
            STATE["inst_ts"] = time.time()
            STATE["token_error"] = False
        except GpAuthError as e:
            STATE["token_error"] = True
            STATE["token_error_msg"] = str(e)
            raise
        return STATE["instances"]
    finally:
        INST_LOCK.release()


def instance_action(uuid, action):
    uuid = (uuid or "").strip()
    if not uuid:
        raise GpError("缺少实例 uuid")
    if action == "start":
        path = "/api/v1/order/start"
    elif action == "stop":
        path = "/api/v1/order/stop"
    else:
        raise GpError("不支持的操作: %s" % action)
    r = gp_request(path, "POST", {"webide_instance_uuid": uuid})
    log("智川云实例%s成功: %s" % ("开机" if action == "start" else "关机", uuid))
    STATE["inst_ts"] = 0.0
    return r


# --------------------------------------------------------------------------
# 监控
# --------------------------------------------------------------------------
def fire_webhook(msg):
    url = STATE["config"].get("webhook_url") or ""
    if not url:
        return
    try:
        urllib.request.urlopen(
            url.replace("{msg}", urllib.parse.quote(msg)),
            timeout=8,
            context=SSL_CTX,
        )
    except Exception as e:
        log("webhook 发送失败: %s" % e)


def _sleep(stop_ev, wake_ev, secs):
    end = time.time() + max(0.0, secs)
    while time.time() < end and not stop_ev.is_set():
        if wake_ev.is_set():
            wake_ev.clear()
            return
        stop_ev.wait(min(0.25, max(0.01, end - time.time())))


def _record_create(ok, msg, c=None):
    with LOCK:
        STATE["create_result"] = {
            "ok": ok,
            "msg": msg,
            "ts": time.time(),
            "time": time.strftime("%H:%M:%S"),
            "gpu_name": (c or {}).get("gpu_name", ""),
            "dc_name": (c or {}).get("dc_name", ""),
        }


def on_filter_changed():
    with LOCK:
        STATE["first_poll_done"] = False
        if not STATE["running"]:
            STATE["candidates"] = []
            STATE["summary"] = []
    STATE["wake"].set()


def monitor_loop(stop_ev):
    log("智川云监控已启动")
    prev_keys = set()
    opened = set()
    idle_logged = False
    wake_ev = STATE["wake"]
    while not stop_ev.is_set():
        cfg = STATE["config"]
        gpu_names = _effective_gpu_names(cfg)
        if not cfg.get("token"):
            if not idle_logged:
                idle_logged = True
                log("等待配置: 未配置智川云 Token")
            _sleep(stop_ev, wake_ev, 1)
            continue
        if not gpu_names:
            if not idle_logged:
                idle_logged = True
                log("等待配置: 未选择监控卡型")
            with LOCK:
                STATE["candidates"] = []
                STATE["summary"] = []
            _sleep(stop_ev, wake_ev, 1)
            continue
        idle_logged = False
        t0 = time.time()
        try:
            products = list_products(gpu_names)
            try:
                dcs = {d["id"]: d for d in get_datacenters()}
            except Exception:
                dcs = {d["id"]: d for d in DC_CACHE.get("rows") or []}
            first = not STATE.get("first_poll_done")
            cands = build_candidates(
                products, cfg, dcs, prev_keys=prev_keys, mark_fresh=(not first)
            )
            now = time.time()
            keys = set(c["key"] for c in cands)
            new = [c for c in cands if c["key"] not in prev_keys]
            summary = summarize(cands)
            with LOCK:
                STATE["candidates"] = cands
                STATE["summary"] = summary
                STATE["last_poll"] = now
                STATE["poll_ms"] = int((now - t0) * 1000)
                STATE["retry_at"] = 0.0
                STATE["consec_errors"] = 0
                STATE["token_error"] = False
                STATE["token_error_msg"] = ""
                for g in summary:
                    hist = STATE["history"].setdefault(g["gpu_name"], [])
                    hist.append((now, g["nodes"]))
                    del hist[:-60]
                STATE["first_poll_done"] = True
                STATE["prev_keys"] = keys
            prev_keys = keys
            if first:
                log("首轮完成: 匹配 %d 个可用 SKU" % len(cands))

            if new and not stop_ev.is_set():
                show = new[:6]
                parts = []
                for c in show:
                    parts.append("%s×%d卡/%s ¥%.2f/卡" %
                                 (c["gpu_name"], c["gpu_num"], c["dc_name"], c["price_per_card"]))
                if len(new) > len(show):
                    parts.append("等%d个" % len(new))
                msg = "智川云发现空闲: " + "；".join(parts)
                with LOCK:
                    STATE["alert_seq"] += 1
                    STATE["alert_msg"] = msg
                log(msg)
                fire_webhook(msg)

                created = False
                if cfg.get("auto_create"):
                    for c in new[:4]:
                        if stop_ev.is_set():
                            break
                        try:
                            create_order(c, cfg)
                            created = True
                            with LOCK:
                                STATE["config"]["created_count"] = int(cfg.get("created_count") or 0) + 1
                            save_config()
                            _record_create(True, "自动下单成功", c)
                            log("*** 智川云自动下单成功: %s %d卡 %s ¥%.2f/卡 ***" %
                                (c["gpu_name"], c["gpu_num"], c["dc_name"], c["price_per_card"]))
                            fire_webhook("智川云抢卡成功 %s×%d %s" %
                                         (c["gpu_name"], c["gpu_num"], c["dc_name"]))
                            break
                        except Exception as e:
                            log("自动下单失败(%s %s): %s" % (c["gpu_name"], c["dc_name"], e))
                    if created and cfg.get("auto_stop_after_create", True):
                        STATE["running"] = False
                        STATE["stop"].set()
                        STATE["config"]["monitor_enabled"] = False
                        save_config()
                        log("已抢到实例，监控自动停止")
                        break
                elif cfg.get("auto_open_page"):
                    c = new[0]
                    if c["key"] not in opened:
                        opened.add(c["key"])
                        try:
                            webbrowser.open(create_url(c))
                            log("已打开创建页: %s %d卡 %s" %
                                (c["gpu_name"], c["gpu_num"], c["dc_name"]))
                        except Exception:
                            pass
            _sleep(stop_ev, wake_ev, float(cfg.get("interval") or 5))
        except GpAuthError as e:
            with LOCK:
                STATE["token_error"] = True
                STATE["token_error_msg"] = str(e)
                STATE["retry_at"] = time.time() + 15
            log("智川云 Token 失效: %s" % e)
            _sleep(stop_ev, wake_ev, 15)
        except Exception as e:
            with LOCK:
                err = int(STATE.get("consec_errors") or 0) + 1
                STATE["consec_errors"] = err
                delay = min(60, 2 ** min(err, 6))
                STATE["retry_at"] = time.time() + delay
            log("智川云查询失败: %s，%d 秒后重试" % (e, int(delay)))
            _sleep(stop_ev, wake_ev, delay)


def start_monitor():
    if STATE["running"]:
        return False
    if not STATE["config"].get("token"):
        raise GpError("未配置智川云 Token")
    STATE["stop"] = threading.Event()
    STATE["wake"].clear()
    STATE["running"] = True
    STATE["first_poll_done"] = False
    STATE["config"]["monitor_enabled"] = True
    save_config()
    threading.Thread(target=monitor_loop, args=(STATE["stop"],), daemon=True).start()
    return True


def stop_monitor():
    STATE["running"] = False
    STATE["stop"].set()
    STATE["wake"].set()
    STATE["config"]["monitor_enabled"] = False
    save_config()
    with LOCK:
        STATE["alert_msg"] = ""


def ensure_started():
    """进程启动时, 若上次是开启状态且 token 可用, 直接恢复监控."""
    if (not STATE["running"] and STATE["config"].get("monitor_enabled")
            and STATE["config"].get("token")):
        try:
            start_monitor()
        except Exception:
            pass


def start_background_tasks():
    threading.Thread(target=token_rescue_loop, daemon=True).start()
    ensure_started()


def get_state():
    refresh_balance(30.0)
    with LOCK:
        cfg = dict(STATE["config"])
        cfg["token"] = "***" if cfg.get("token") else ""
        cfg.pop("token_enc", None)
        return {
            "running": STATE["running"],
            "last_poll": STATE["last_poll"],
            "poll_ms": STATE["poll_ms"],
            "summary": STATE["summary"],
            "candidates": STATE["candidates"],
            "instances": STATE["instances"],
            "logs": STATE["logs"][-80:],
            "alert_seq": STATE["alert_seq"],
            "alert_msg": STATE["alert_msg"],
            "create_result": STATE["create_result"],
            "token_error": STATE["token_error"],
            "token_error_msg": STATE["token_error_msg"],
            "retry_at": STATE["retry_at"],
            "balance": STATE["balance"],
            "history": {
                g: [v for _, v in pts[-60:]]
                for g, pts in STATE["history"].items()
            },
            "config": cfg,
            "has_token": bool(STATE["config"].get("token")),
            "time": time.time(),
        }


def get_meta(force=False):
    now = time.time()
    cache = STATE.get("meta_cache")
    if not force and cache and now - cache["ts"] < 60:
        return cache["data"]
    products = list_products(None)
    try:
        dcs = get_datacenters()
    except Exception:
        dcs = []
    dc_by_id = {d["id"]: dict(d) for d in dcs}

    names = []
    seen_names = set()
    dc_gpus = {}
    for p in products:
        gname = (p.get("gpu_name") or "").strip()
        if not gname:
            continue
        if gname not in seen_names:
            seen_names.add(gname)
            names.append(gname)
        for s in (p.get("product_skus") or []):
            try:
                dc_id = int(s.get("datacenter_id") or 0)
            except Exception:
                continue
            if not dc_id:
                continue
            lst = dc_gpus.setdefault(dc_id, [])
            if gname not in lst:
                lst.append(gname)
            if dc_id not in dc_by_id:
                dc_by_id[dc_id] = {
                    "id": dc_id,
                    "name": "机房 %d" % dc_id,
                    "region_id": s.get("region_id") or 0,
                }

    dc_rows = []
    for dc_id in sorted(dc_by_id.keys()):
        d = dict(dc_by_id[dc_id])
        d["gpu_names"] = dc_gpus.get(dc_id, [])
        if not dc_gpus or d["gpu_names"]:
            dc_rows.append(d)

    data = {
        "gpu_names": names,
        "datacenters": dc_rows,
        "dc_gpu_map": {str(k): v for k, v in dc_gpus.items()},
    }
    STATE["meta_cache"] = {"ts": now, "data": data}
    return data


def get_images(ttl=3600):
    now = time.time()
    if IMG_CACHE["rows"] and now - IMG_CACHE["ts"] < ttl:
        return IMG_CACHE["rows"]
    rows = []
    try:
        groups = gp_request("/api/v1/images/public/display_list") or []
        for g in groups:
            gname = (g.get("display_name") or "镜像").strip()
            for v in (g.get("display_versions") or []):
                iid = v.get("image_id")
                if iid is None:
                    continue
                rows.append({
                    "image_id": int(iid),
                    "label": "PyTorch" if gname == "PyTorch" else gname,
                    "version": v.get("version") or "",
                    "kind": "base",
                    "text": "%s %s" % (gname, v.get("version") or ""),
                })
    except Exception:
        pass
    try:
        comm = gp_request("/api/v1/images/community/all") or []
        for x in comm:
            iid = x.get("image_id")
            if iid is None:
                continue
            rows.append({
                "image_id": int(iid),
                "label": "社区镜像",
                "version": x.get("image_name") or "",
                "kind": "community",
                "text": "社区: %s" % (x.get("image_name") or iid),
            })
    except Exception:
        pass
    if rows:
        IMG_CACHE.update(ts=now, rows=rows)
    return rows


def manual_create(candidate_key, image_id=None):
    with LOCK:
        cands = list(STATE["candidates"])
        last_poll = STATE["last_poll"]
    c = next((x for x in cands if x["key"] == candidate_key), None)
    if not c or time.time() - (last_poll or 0) > 10:
        cfg = STATE["config"]
        dcs = {d["id"]: d for d in get_datacenters()}
        cands = build_candidates(list_products(_effective_gpu_names(cfg)), cfg, dcs)
        c = next((x for x in cands if x["key"] == candidate_key), None)
    if not c:
        raise GpError("该配置已无空闲，请刷新")
    r = create_order(c, STATE["config"], image_id=image_id)
    with LOCK:
        STATE["config"]["created_count"] = int(STATE["config"].get("created_count") or 0) + 1
    save_config()
    _record_create(True, "手动下单成功", c)
    log("*** 智川云手动下单成功: %s %d卡 %s ¥%.2f/卡 ***" %
        (c["gpu_name"], c["gpu_num"], c["dc_name"], c["price_per_card"]))
    fire_webhook("智川云下单成功 %s×%d %s" % (c["gpu_name"], c["gpu_num"], c["dc_name"]))
    return r


def public_config_update(body):
    allowed = set(DEFAULT_GP_CONFIG.keys()) - {"token_enc", "created_count", "monitor_enabled"}
    filter_touched = False
    filter_keys = {"targets", "gpu_names", "datacenters", "req_gpu_amount", "max_price"}
    for k, v in (body or {}).items():
        if k not in allowed:
            continue
        if k == "token":
            if v:
                STATE["config"]["token"] = str(v).strip()
                STATE["token_error"] = False
                STATE["token_error_msg"] = ""
                STATE["balance_ts"] = 0.0
                STATE["meta_cache"] = None
        elif k == "targets" and isinstance(v, dict):
            cleaned = {}
            flat_dcs = []
            flat_gpus = []
            for key, ent in v.items():
                if not isinstance(ent, dict):
                    continue
                try:
                    dc_id = int(ent.get("dc_id") if ent.get("dc_id") is not None else key)
                except Exception:
                    continue
                gpus = [str(g) for g in (ent.get("gpu_names") or []) if g]
                if not gpus:
                    continue
                cleaned[str(dc_id)] = {
                    "dc_id": dc_id,
                    "dc_name": str(ent.get("dc_name") or ("机房 %d" % dc_id)),
                    "gpu_names": gpus,
                }
                if dc_id not in flat_dcs:
                    flat_dcs.append(dc_id)
                for g in gpus:
                    if g not in flat_gpus:
                        flat_gpus.append(g)
            STATE["config"]["targets"] = cleaned
            STATE["config"]["datacenters"] = flat_dcs
            STATE["config"]["gpu_names"] = flat_gpus
            filter_touched = True
        else:
            STATE["config"][k] = v
            if k in filter_keys:
                filter_touched = True
    save_config()
    if filter_touched:
        on_filter_changed()
