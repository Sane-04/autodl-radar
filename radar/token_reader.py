# -*- coding: utf-8 -*-
"""从本机 Chromium 系浏览器 Local Storage (LevelDB) 快速提取 AutoDL 登录 Token。"""

import os
import re
import shutil
import tempfile
from typing import Iterator, List, Tuple

SSTABLE_MAGIC = b"\x57\xfb\x80\x8b\x24\x75\x47\xdb"

_PAT_DOMAIN_A = re.compile(rb"autodl\.com")
_PAT_DOMAIN_U = "autodl.com".encode("utf-16-le")
_PAT_KEY_A = re.compile(rb"token")
_PAT_KEY_U = "token".encode("utf-16-le")
_PAT_JWT = re.compile(rb"eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}")
_PAT_VAL_A = re.compile(rb"[\x20-\x7e]{40,700}")
_PAT_VAL_U = re.compile(rb"(?:[\x20-\x7e]\x00){40,700}")

_TARGET_LO = b"_https://www.autodl.com"
_TARGET_HI = b"_https://www.autodl.com\xff"


def _decode_varint(buf: bytes, pos: int) -> Tuple[int, int]:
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
            if base < 0:
                break
            for i in range(length):
                out.append(out[base + i])
    return bytes(out)


def _iter_block_entries(blk: bytes) -> Iterator[Tuple[bytes, bytes]]:
    """按 LevelDB SSTable 块格式还原前缀压缩键并迭代 (internal_key, value)。"""
    if len(blk) < 4:
        return
    num_restarts = int.from_bytes(blk[-4:], "little")
    limit = len(blk) - 4 - num_restarts * 4
    if limit <= 0 or limit > len(blk):
        return
    pos = 0
    key = b""
    while pos < limit:
        try:
            shared, pos = _decode_varint(blk, pos)
            non_shared, pos = _decode_varint(blk, pos)
            val_len, pos = _decode_varint(blk, pos)
        except Exception:
            break
        if pos + non_shared + val_len > limit:
            break
        key = key[:shared] + blk[pos : pos + non_shared]
        pos += non_shared
        val = blk[pos : pos + val_len]
        pos += val_len
        yield key, val


def _decode_ls_value(val: bytes) -> str:
    """解码 Chromium Local Storage 值（0x01=Latin1/UTF-8，0x00=UTF-16LE）。"""
    if not val:
        return ""
    if val[:1] == b"\x01":
        return val[1:].decode("utf-8", "ignore").strip("\x00 ")
    if val[:1] == b"\x00":
        return val[1:].decode("utf-16-le", "ignore").strip("\x00 ")
    return val.decode("utf-8", "ignore").strip("\x00 ")


def _is_plausible_token(tok: str) -> bool:
    return (
        len(tok) > 60
        and "token" not in tok[:20].lower()
        and " " not in tok
        and tok[0] not in "{[\"'"
    )


def _extract_tokens_from_ldb(raw: bytes) -> List[str]:
    """利用 SSTable 索引块精准定位 autodl.com 区间并还原键前缀，避免全量解压。"""
    if len(raw) < 48 or raw[-8:] != SSTABLE_MAGIC:
        return []
    try:
        _, p = _decode_varint(raw, len(raw) - 48)
        _, p = _decode_varint(raw, p)
        idx_off, p = _decode_varint(raw, p)
        idx_size, _ = _decode_varint(raw, p)
    except Exception:
        return []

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
    prev_sep = b""
    out: List[str] = []

    for sep_key, handle in _iter_block_entries(idx):
        user_sep = sep_key[:-8] if len(sep_key) > 8 else sep_key
        if user_sep >= _TARGET_LO and (not prev_sep or prev_sep <= _TARGET_HI):
            try:
                b_off, q = _decode_varint(handle, 0)
                b_size, _ = _decode_varint(handle, q)
            except Exception:
                prev_sep = user_sep
                continue
            dblk = read_block(b_off, b_size)
            for k, v in _iter_block_entries(dblk):
                uk = k[:-8] if len(k) > 8 else k
                if b"autodl.com" in uk and b"token" in uk.lower():
                    tok = _decode_ls_value(v)
                    if _is_plausible_token(tok):
                        out.append(tok)
        prev_sep = user_sep
    return out


def _extract_tokens_from_log(blob: bytes) -> List[str]:
    """从 LevelDB 未压缩 WAL (.log) 中提取最新写入的 autodl.com Token。"""
    if not _PAT_DOMAIN_A.search(blob) and _PAT_DOMAIN_U not in blob:
        return []
    anchors = [m.end() for m in _PAT_DOMAIN_A.finditer(blob)]
    u_pos = blob.find(_PAT_DOMAIN_U)
    if u_pos >= 0:
        anchors.append(u_pos + len(_PAT_DOMAIN_U))

    out: List[str] = []
    # 从后往前扫描，优先拿到最新写入的登录态
    for anchor in reversed(anchors):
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
            if _is_plausible_token(tok):
                out.append(tok)
    return out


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
        os.path.join(local_app, "360se6", "User Data"),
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


def _iter_leveldb_dirs() -> List[str]:
    """直接定位各浏览器 Profile 下的 Local Storage/leveldb，避免全目录 os.walk。"""
    dirs: List[str] = []
    for root in _browser_user_data_dirs():
        if not root or not os.path.isdir(root):
            continue
        direct = os.path.join(root, "Local Storage", "leveldb")
        if os.path.isdir(direct):
            dirs.append(direct)
        try:
            entries = os.listdir(root)
        except Exception:
            continue
        for sub in entries:
            cand = os.path.join(root, sub, "Local Storage", "leveldb")
            if os.path.isdir(cand):
                dirs.append(cand)
    return dirs


def discover_browser_tokens() -> List[str]:
    """扫描本机 Chromium 浏览器 Local Storage，按最新文件优先返回 AutoDL Token 候选列表。"""
    files: List[Tuple[int, float, str]] = []
    for ldb_dir in _iter_leveldb_dirs():
        try:
            names = os.listdir(ldb_dir)
        except Exception:
            continue
        for name in names:
            if not (name.endswith(".log") or name.endswith(".ldb")):
                continue
            fp = os.path.join(ldb_dir, name)
            try:
                mtime = os.path.getmtime(fp)
            except Exception:
                mtime = 0.0
            # .log (priority 1) 优先于 .ldb (priority 0)，同类型按修改时间倒序
            prio = 1 if name.endswith(".log") else 0
            files.append((prio, mtime, fp))

    files.sort(key=lambda item: (item[0], item[1]), reverse=True)

    tokens: List[str] = []
    seen = set()
    for _, _, fp in files:
        raw = _read_locked_safe(fp)
        if not raw:
            continue
        found = _extract_tokens_from_log(raw) if fp.endswith(".log") else _extract_tokens_from_ldb(raw)
        for tok in found:
            if tok not in seen:
                seen.add(tok)
                tokens.append(tok)
    return tokens
