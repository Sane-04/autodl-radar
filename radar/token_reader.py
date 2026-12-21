# -*- coding: utf-8 -*-
"""从本机 Chromium 系浏览器 Local Storage (LevelDB) 提取 AutoDL 登录 Token。"""

import os
import re
import shutil
import tempfile
from typing import List

SSTABLE_MAGIC = b"\x57\xfb\x80\x8b\x24\x75\x47\xdb"

_PAT_DOMAIN_A = re.compile(rb"autodl\.com")
_PAT_DOMAIN_U = "autodl.com".encode("utf-16-le")
_PAT_KEY_A = re.compile(rb"token")
_PAT_KEY_U = "token".encode("utf-16-le")
_PAT_JWT = re.compile(rb"eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}")
_PAT_VAL_A = re.compile(rb"[\x20-\x7e]{40,700}")
_PAT_VAL_U = re.compile(rb"(?:[\x20-\x7e]\x00){40,700}")


def _decode_varint(buf: bytes, pos: int):
    value = 0
    shift = 0
    n = len(buf)
    while pos < n:
        byte = buf[pos]
        pos += 1
        value |= (byte & 0x7F) << shift
        if not (byte & 0x80):
            return value, pos
        shift += 7
    return value, pos


def _decompress_snappy(data: bytes) -> bytes:
    """解压 LevelDB 使用的 raw Snappy 块。"""
    _, pos = _decode_varint(data, 0)
    out = bytearray()
    n = len(data)
    while pos < n:
        tag = data[pos] & 0x03
        if tag == 0:
            length = data[pos] >> 2
            pos += 1
            if length < 60:
                length += 1
            else:
                extra = length - 59
                length = int.from_bytes(data[pos : pos + extra], "little") + 1
                pos += extra
            out += data[pos : pos + length]
            pos += length
        else:
            if tag == 1:
                length = 4 + ((data[pos] >> 2) & 0x07)
                offset = ((data[pos] & 0xE0) << 3) | data[pos + 1]
                pos += 2
            elif tag == 2:
                length = 1 + (data[pos] >> 2)
                offset = int.from_bytes(data[pos + 1 : pos + 3], "little")
                pos += 3
            else:
                length = 1 + (data[pos] >> 2)
                offset = int.from_bytes(data[pos + 1 : pos + 5], "little")
                pos += 5
            base = len(out) - offset
            for i in range(length):
                out.append(out[base + i])
    return bytes(out)


def _extract_ldb_blocks(raw: bytes) -> bytes:
    if len(raw) < 48 or raw[-8:] != SSTABLE_MAGIC:
        return b""
    try:
        _, p = _decode_varint(raw, len(raw) - 48)
        _, p = _decode_varint(raw, p)
        idx_off, p = _decode_varint(raw, p)
        idx_size, _ = _decode_varint(raw, p)
    except Exception:
        return b""

    def read_block(off: int, size: int) -> bytes:
        if off + size + 5 > len(raw):
            return b""
        chunk = raw[off : off + size]
        if raw[off + size] == 1:
            try:
                return _decompress_snappy(chunk)
            except Exception:
                return b""
        return chunk

    idx = read_block(idx_off, idx_size)
    parts = []
    pos = 0
    while pos < len(idx):
        try:
            _, pos = _decode_varint(idx, pos)
            non_shared, pos = _decode_varint(idx, pos)
            val_len, pos = _decode_varint(idx, pos)
        except Exception:
            break
        pos += non_shared
        val = idx[pos : pos + val_len]
        pos += val_len
        try:
            b_off, q = _decode_varint(val, 0)
            b_size, _ = _decode_varint(val, q)
        except Exception:
            continue
        parts.append(read_block(b_off, b_size))
    return b"".join(parts)


def _read_locked_safe(path: str) -> bytes:
    try:
        with open(path, "rb") as f:
            return f.read()
    except Exception:
        tmp = os.path.join(
            tempfile.gettempdir(),
            f"radar_ls_{os.getpid()}_{os.path.basename(path)}",
        )
        try:
            shutil.copyfile(path, tmp)
            with open(tmp, "rb") as f:
                return f.read()
        except Exception:
            return b""
        finally:
            try:
                if os.path.exists(tmp):
                    os.remove(tmp)
            except Exception:
                pass


def _browser_user_data_dirs() -> List[str]:
    local_app = os.environ.get("LOCALAPPDATA", "")
    roaming = os.environ.get("APPDATA", "")
    home = os.path.expanduser
    return [
        os.path.join(local_app, "Google", "Chrome", "User Data"),
        os.path.join(local_app, "Microsoft", "Edge", "User Data"),
        os.path.join(local_app, "BraveSoftware", "Brave-Browser", "User Data"),
        os.path.join(local_app, "Quark", "User Data"),
        os.path.join(local_app, "360Chrome", "Chrome", "User Data"),
        os.path.join(local_app, "QQBrowser", "User Data"),
        os.path.join(local_app, "SogouExplorer"),
        os.path.join(roaming, "SogouExplorer"),
        home("~/Library/Application Support/Google/Chrome"),
        home("~/Library/Application Support/Microsoft Edge"),
        home("~/Library/Application Support/BraveSoftware/Brave-Browser"),
        home("~/Library/Application Support/Chromium"),
        home("~/.config/google-chrome"),
        home("~/.config/microsoft-edge"),
        home("~/.config/chromium"),
        home("~/.config/BraveSoftware/Brave-Browser"),
    ]


def discover_browser_tokens() -> List[str]:
    """扫描本机 Chromium 浏览器 Local Storage，返回去重后的 AutoDL Token 候选列表。"""
    tokens: List[str] = []
    seen = set()

    for root in _browser_user_data_dirs():
        if not root or not os.path.isdir(root):
            continue
        for dirpath, _, files in os.walk(root):
            if "Local Storage" not in dirpath:
                continue
            for name in files:
                if not (name.endswith(".log") or name.endswith(".ldb")):
                    continue
                raw = _read_locked_safe(os.path.join(dirpath, name))
                if not raw:
                    continue
                blob = raw + (_extract_ldb_blocks(raw) if name.endswith(".ldb") else b"")
                if not _PAT_DOMAIN_A.search(blob) and _PAT_DOMAIN_U not in blob:
                    continue

                anchors = [m.end() for m in _PAT_DOMAIN_A.finditer(blob)]
                u_pos = blob.find(_PAT_DOMAIN_U)
                if u_pos >= 0:
                    anchors.append(u_pos + len(_PAT_DOMAIN_U))

                for anchor in anchors:
                    window = blob[anchor : anchor + 4000]
                    raw_cands = list(_PAT_JWT.findall(window))
                    for m in _PAT_KEY_A.finditer(window):
                        sub = window[m.end() : m.end() + 1500]
                        raw_cands.extend(_PAT_JWT.findall(sub))
                        raw_cands.extend(_PAT_VAL_A.findall(sub))
                    for m in re.finditer(_PAT_KEY_U, window):
                        sub = window[m.end() : m.end() + 3000]
                        for hit in _PAT_VAL_U.findall(sub):
                            raw_cands.append(hit.decode("utf-16-le", "ignore").encode("utf-8"))

                    for item in raw_cands:
                        tok = item.decode("utf-8", "ignore").strip("\x00 ")
                        if (
                            len(tok) > 60
                            and "token" not in tok[:20].lower()
                            and " " not in tok
                            and tok[0] not in "{[\"'"
                            and tok not in seen
                        ):
                            seen.add(tok)
                            tokens.append(tok)
    return tokens
