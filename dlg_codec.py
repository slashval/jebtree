"""Infinity Engine DLG V1.0, TLK V1, WeiDU .D, sceneplt.2da, chitin.key, and .clproj utilities.

Byte-for-byte compatible with /home/mem/Desktop/cl/tools/cl_toolkit while remaining
zero-dependency (Python 3 standard library only) so JebTree runs anywhere.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import struct
from glob import glob
from typing import Any

DLG_FLAG_TEXT = 1 << 0
DLG_FLAG_TRIGGER = 1 << 1
DLG_FLAG_ACTION = 1 << 2
DLG_FLAG_EXIT = 1 << 3
DLG_FLAG_JOURNAL = 1 << 4

FILE_EXT_MAPPING = {
    "2da": 0x3F4,
    "acm": 0xFFF,
    "are": 0x3F2,
    "bam": 0x3E8,
    "bcs": 0x3EF,
    "bs": 0x3E9,
    "bmp": 0x1,
    "chr": 0x3FA,
    "chu": 0x3EA,
    "cre": 0x3F1,
    "dlg": 0x3F3,
    "eff": 0x3F8,
    "fnt": 0x400,
    "gam": 0x3F5,
    "glsl": 0x3F5,
    "gui": 0x402,
    "ids": 0x3F0,
    "ini": 0x802,
    "itm": 0x3ED,
    "mos": 0x3EC,
    "mus": 0xFFE,
    "mve": 0x2,
    "ogg": 0x7,
    "plt": 0x6,
    "pro": 0x3FD,
    "pvrz": 0x404,
    "png": 0x40B,
    "res": 0x3FE,
    "spl": 0x3EE,
    "sto": 0x3F6,
    "tis": 0x3EB,
    "toh": 0x407,
    "tot": 0x406,
    "vef": 0x3FC,
    "vvc": 0x3FB,
    "wav": 0x4,
    "wbm": 0x3FF,
    "wed": 0x3E9,
    "wfx": 0x5,
    "wmp": 0x3F7,
}

D_TEMPLATES = {
    "blank": """BEGIN ~{OWNER}~ 7

IF ~True()~ THEN BEGIN 0
  SAY ~...~
  IF ~~ THEN REPLY ~Continue.~ EXIT
END
""",
    "npc": """BEGIN ~{OWNER}~ 7

IF ~True()~ THEN BEGIN 0
  SAY ~Greetings, traveler. What brings you to this place?~
  IF ~~ THEN REPLY ~Just passing through.~ GOTO 1
  IF ~~ THEN REPLY ~Farewell.~ EXIT
END

IF ~~ THEN BEGIN 1
  SAY ~Keep your wits sharp and watch the roads ahead.~
  IF ~~ THEN REPLY ~Thank you.~ EXIT
END
""",
    "merchant": """BEGIN ~{OWNER}~ 7

IF ~True()~ THEN BEGIN 0
  SAY ~Welcome! Browse my supplies whenever you need provisions.~
  IF ~~ THEN REPLY ~Show me what you have for sale.~ DO ~StartStore("{stem}",LastTalkedToBy)~ EXIT
  IF ~~ THEN REPLY ~Maybe later.~ EXIT
END
""",
    "quest": """BEGIN ~{OWNER}~ 7

IF ~Global("{stem}_quest","GLOBAL",0)~ THEN BEGIN 0
  SAY ~I have an urgent task for someone capable.~
  IF ~~ THEN REPLY ~Tell me what needs to be done.~ DO ~SetGlobal("{stem}_quest","GLOBAL",1)~ GOTO 1
  IF ~~ THEN REPLY ~Not right now.~ EXIT
END

IF ~Global("{stem}_quest","GLOBAL",1)~ THEN BEGIN 1
  SAY ~Recover the lost emblem and return to me.~
  IF ~~ THEN REPLY ~Consider it done.~ EXIT
END
""",
    "branching": """BEGIN ~{OWNER}~ 7

IF ~Global("{stem}_met","GLOBAL",0)~ THEN BEGIN 0
  SAY ~You seem new around here.~
  IF ~~ THEN REPLY ~Who are you?~ DO ~SetGlobal("{stem}_met","GLOBAL",1)~ GOTO 1
  IF ~~ THEN REPLY ~Excuse me.~ EXIT
END

IF ~Global("{stem}_met","GLOBAL",1)~ THEN BEGIN 1
  SAY ~Someone watching over this district.~
  IF ~~ THEN REPLY ~Understood.~ EXIT
END
""",
}


# ---------------------------------------------------------------------------
# TLK V1 codec
# ---------------------------------------------------------------------------

def read_tlk(tlk_path: str) -> tuple[int, list[dict[str, Any]]]:
    """Return (lang_id, list of entry dicts) from a TLK V1 file."""
    if not tlk_path or not os.path.exists(tlk_path):
        return 0, []
    with open(tlk_path, "rb") as f:
        header = f.read(18)
        if len(header) < 18:
            return 0, []
        sig, ver, lang, count, str_offset = struct.unpack("<4s4sHII", header)
        if sig != b"TLK " or ver != b"V1  ":
            raise ValueError(f"Unsupported TLK header in {tlk_path}: {sig!r} {ver!r}")
        entries = []
        for idx in range(count):
            f.seek(18 + idx * 26)
            flags, sound, vol, pitch, soff, slen = struct.unpack("<H8sIIII", f.read(26))
            f.seek(str_offset + soff)
            text = f.read(slen).decode("utf-8", errors="replace")
            entries.append(
                {
                    "flags": flags,
                    "sound": sound.split(b"\x00", 1)[0].decode("ascii", errors="replace"),
                    "volume": vol,
                    "pitch": pitch,
                    "text": text,
                }
            )
    return lang, entries


def write_tlk(lang: int, entries: list[dict[str, Any]], tlk_path: str) -> None:
    """Write (lang_id, entries) to a TLK V1 file."""
    os.makedirs(os.path.dirname(os.path.abspath(tlk_path)), exist_ok=True)
    count = len(entries)
    str_offset = 18 + count * 26
    blob = bytearray()
    table = bytearray()
    for entry in entries:
        encoded = entry["text"].encode("utf-8")
        soff = len(blob)
        slen = len(encoded)
        blob.extend(encoded)
        sound_raw = (entry.get("sound") or "").encode("ascii", errors="ignore")[:8]
        sound_padded = sound_raw + b"\x00" * (8 - len(sound_raw))
        table.extend(
            struct.pack(
                "<H8sIIII",
                int(entry.get("flags", 1)),
                sound_padded,
                int(entry.get("volume", 0)),
                int(entry.get("pitch", 0)),
                soff,
                slen,
            )
        )
    with open(tlk_path, "wb") as f:
        f.write(struct.pack("<4s4sHII", b"TLK ", b"V1  ", int(lang), count, str_offset))
        f.write(table)
        f.write(blob)


def add_string_to_entries(
    entries: list[dict[str, Any]],
    text: str,
    sound: str = "",
    reuse_existing: bool = False,
) -> int:
    """Append or reuse a TLK entry in memory and return its StrRef."""
    sound_clean = (sound or "").strip()[:8]
    if reuse_existing:
        for idx, entry in enumerate(entries):
            if entry["text"] == text and (entry.get("sound") or "") == sound_clean:
                return idx
    new_idx = len(entries)
    entries.append(
        {
            "flags": 1 | (2 if sound_clean else 0),
            "sound": sound_clean,
            "volume": 0,
            "pitch": 0,
            "text": text,
        }
    )
    return new_idx


# ---------------------------------------------------------------------------
# DLG V1.0 codec
# ---------------------------------------------------------------------------

def _read_str_table(data: bytes, table_off: int, count: int) -> list[str]:
    items = []
    for i in range(count):
        off, length = struct.unpack("<II", data[table_off + i * 8 : table_off + (i + 1) * 8])
        raw = data[off : off + length].decode("utf-8", errors="replace")
        items.append(raw)
    return items


def read_dlg_bytes(data: bytes, label: str = "<bytes>") -> dict[str, Any]:
    """Parse binary DLG V1.0 bytes into a structured dictionary."""
    if len(data) < 52:
        raise ValueError(f"DLG data too short in {label}")
    sig, sc, so, tc, to, sto, stc, tto, ttc, ao, ac, flags = struct.unpack("<8sIIIIIIIIIII", data[:52])
    if sig != b"DLG V1.0":
        raise ValueError(f"Unsupported DLG signature in {label}: {sig!r}")

    state_triggers = _read_str_table(data, sto, stc)
    trans_triggers = _read_str_table(data, tto, ttc)
    actions = _read_str_table(data, ao, ac)

    transitions = []
    for i in range(tc):
        base = to + i * 32
        t_flags, txt_ref, jrn_ref, trg_idx, act_idx, next_dlg_raw, next_state = struct.unpack(
            "<IIIII8sI", data[base : base + 32]
        )
        next_dlg = next_dlg_raw.split(b"\x00", 1)[0].decode("ascii", errors="replace")
        transitions.append(
            {
                "flags": t_flags,
                "text_ref": txt_ref if (t_flags & DLG_FLAG_TEXT) else None,
                "journal_ref": jrn_ref if (t_flags & DLG_FLAG_JOURNAL) else None,
                "condition": trans_triggers[trg_idx] if (t_flags & DLG_FLAG_TRIGGER) and trg_idx < len(trans_triggers) else "",
                "action": actions[act_idx] if (t_flags & DLG_FLAG_ACTION) and act_idx < len(actions) else "",
                "exit": bool(t_flags & DLG_FLAG_EXIT),
                "next_dlg": next_dlg,
                "next_state": next_state,
            }
        )

    states = []
    for i in range(sc):
        base = so + i * 16
        strref, first_tr, tr_cnt, trg_idx = struct.unpack("<IIII", data[base : base + 16])
        cond = ""
        if trg_idx != 0xFFFFFFFF and trg_idx < len(state_triggers):
            cond = state_triggers[trg_idx]
        states.append(
            {
                "index": i,
                "strref": strref,
                "condition": cond,
                "transitions": transitions[first_tr : first_tr + tr_cnt],
            }
        )

    return {"flags": flags, "states": states}


def read_dlg(dlg_path: str) -> dict[str, Any]:
    with open(dlg_path, "rb") as f:
        return read_dlg_bytes(f.read(), label=dlg_path)


def serialize_dlg_bytes(dlg_data: dict[str, Any]) -> bytes:
    """Serialize structured dialog states/transitions to binary DLG V1.0 bytes."""
    states = dlg_data["states"]
    flags = int(dlg_data.get("flags", 7))

    flat_transitions = []
    state_triggers = []
    trans_triggers = []
    actions = []
    state_records = []

    for st in states:
        cond = (st.get("condition") or "").strip()
        if cond:
            trg_idx = len(state_triggers)
            state_triggers.append(cond)
        else:
            trg_idx = 0xFFFFFFFF

        first_tr = len(flat_transitions)
        st_trans = st.get("transitions", [])
        for tr in st_trans:
            t_flags = 0
            txt_ref = 0xFFFFFFFF
            jrn_ref = 0xFFFFFFFF
            t_trg_idx = 0
            t_act_idx = 0

            if tr.get("text_ref") is not None:
                t_flags |= DLG_FLAG_TEXT
                txt_ref = int(tr["text_ref"])
            if tr.get("journal_ref") is not None:
                t_flags |= DLG_FLAG_JOURNAL
                jrn_ref = int(tr["journal_ref"])
            t_cond = (tr.get("condition") or "").strip()
            if t_cond:
                t_flags |= DLG_FLAG_TRIGGER
                t_trg_idx = len(trans_triggers)
                trans_triggers.append(t_cond)
            t_act = (tr.get("action") or "").strip()
            if t_act:
                t_flags |= DLG_FLAG_ACTION
                t_act_idx = len(actions)
                actions.append(t_act)
            if tr.get("exit", False):
                t_flags |= DLG_FLAG_EXIT
                next_dlg = b"\x00" * 8
                next_state = 0
            else:
                nd = (tr.get("next_dlg") or "").encode("ascii", errors="ignore")[:8]
                next_dlg = nd + b"\x00" * (8 - len(nd))
                next_state = int(tr.get("next_state", 0))

            flat_transitions.append((t_flags, txt_ref, jrn_ref, t_trg_idx, t_act_idx, next_dlg, next_state))

        state_records.append((int(st["strref"]), first_tr, len(st_trans), trg_idx))

    so = 52
    to = so + len(state_records) * 16
    sto = to + len(flat_transitions) * 32
    tto = sto + len(state_triggers) * 8
    ao = tto + len(trans_triggers) * 8
    blob_start = ao + len(actions) * 8

    blob = bytearray()

    def _pack_table(items: list[str]) -> bytearray:
        tbl = bytearray()
        for item in items:
            enc = item.encode("utf-8")
            off = blob_start + len(blob)
            blob.extend(enc)
            tbl.extend(struct.pack("<II", off, len(enc)))
        return tbl

    st_tbl = _pack_table(state_triggers)
    tt_tbl = _pack_table(trans_triggers)
    act_tbl = _pack_table(actions)

    header = struct.pack(
        "<8sIIIIIIIIIII",
        b"DLG V1.0",
        len(state_records),
        so,
        len(flat_transitions),
        to,
        sto,
        len(state_triggers),
        tto,
        len(trans_triggers),
        ao,
        len(actions),
        flags,
    )

    out = bytearray(header)
    for rec in state_records:
        out.extend(struct.pack("<IIII", *rec))
    for tr in flat_transitions:
        out.extend(struct.pack("<IIIII8sI", *tr))
    out.extend(st_tbl)
    out.extend(tt_tbl)
    out.extend(act_tbl)
    out.extend(blob)
    return bytes(out)


def write_dlg(dlg_data: dict[str, Any], dlg_path: str) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(dlg_path)), exist_ok=True)
    with open(dlg_path, "wb") as f:
        f.write(serialize_dlg_bytes(dlg_data))


# ---------------------------------------------------------------------------
# WeiDU .D compiler / decompiler
# ---------------------------------------------------------------------------

def _strip_d_comments(text: str) -> str:
    text = re.sub(r"//[^\n]*", "", text)
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.DOTALL)
    return text


def _resolve_d_token(token: str, tlk_entries: list[dict[str, Any]]) -> int:
    token = token.strip()
    if token.startswith("#"):
        return int(token[1:].strip())
    if len(token) >= 2 and token[0] == "~" and token[-1] == "~":
        text = token[1:-1]
    elif len(token) >= 2 and token[0] == '"' and token[-1] == '"':
        text = token[1:-1]
    else:
        text = token
    return add_string_to_entries(tlk_entries, text, reuse_existing=True)


def compile_d_text(d_text: str, tlk_entries: list[dict[str, Any]], default_owner: str = "DIALOG") -> dict[str, Any]:
    """Parse WeiDU-style .D text into a structured DLG dict, appending inline strings to tlk_entries."""
    cleaned = _strip_d_comments(d_text)
    begin_m = re.search(r"\bBEGIN\s+~([^~]+)~(?:\s+(\d+))?", cleaned, re.IGNORECASE)
    owner = begin_m.group(1).strip() if begin_m else default_owner
    flags = int(begin_m.group(2)) if (begin_m and begin_m.group(2)) else 7

    state_pattern = re.compile(
        r"\bIF\s+~([^~]*)~\s+THEN\s+BEGIN\s+(\w+)(.*?)\bEND\b",
        re.DOTALL | re.IGNORECASE,
    )

    raw_states = []
    label_to_idx: dict[str, int] = {}
    for m in state_pattern.finditer(cleaned):
        cond = m.group(1).strip()
        label = m.group(2).strip()
        body = m.group(3)
        idx = len(raw_states)
        label_to_idx[label] = idx
        raw_states.append((cond, label, body))

    if not raw_states:
        raise ValueError("No valid IF ~...~ THEN BEGIN <id> ... END states found in .D source.")

    tr_pattern = re.compile(
        r"\bIF\s+~([^~]*)~\s+THEN\s+(?:REPLY\s+(#\d+|~[^~]*~|\"[^\"]*\")\s+)?(?:DO\s+~([^~]*)~\s+)?(?:JOURNAL\s+(#\d+|~[^~]*~)\s+)?(EXIT|GOTO\s+(\w+)|EXTERN\s+~([^~]+)~\s+(\w+))",
        re.DOTALL | re.IGNORECASE,
    )

    states = []
    for idx, (cond, _label, body) in enumerate(raw_states):
        say_m = re.search(r"\bSAY\s+(#\d+|~[^~]*~|\"[^\"]*\")", body, re.DOTALL | re.IGNORECASE)
        if not say_m:
            raise ValueError(f"State #{idx} is missing SAY clause.")
        strref = _resolve_d_token(say_m.group(1), tlk_entries)

        transitions = []
        for tm in tr_pattern.finditer(body):
            t_cond = tm.group(1).strip()
            reply_tok = tm.group(2)
            t_act = (tm.group(3) or "").strip()
            jrn_tok = tm.group(4)
            target_clause = tm.group(5).strip()
            goto_lbl = tm.group(6)
            ext_dlg = tm.group(7)
            ext_state = tm.group(8)

            text_ref = _resolve_d_token(reply_tok, tlk_entries) if reply_tok else None
            journal_ref = _resolve_d_token(jrn_tok, tlk_entries) if jrn_tok else None

            if target_clause.upper() == "EXIT":
                transitions.append(
                    {
                        "text_ref": text_ref,
                        "journal_ref": journal_ref,
                        "condition": t_cond,
                        "action": t_act,
                        "exit": True,
                        "next_dlg": "",
                        "next_state": 0,
                    }
                )
            elif ext_dlg:
                transitions.append(
                    {
                        "text_ref": text_ref,
                        "journal_ref": journal_ref,
                        "condition": t_cond,
                        "action": t_act,
                        "exit": False,
                        "next_dlg": ext_dlg.strip(),
                        "next_state": int(ext_state),
                    }
                )
            else:
                target_idx = label_to_idx[goto_lbl] if goto_lbl in label_to_idx else int(goto_lbl)
                transitions.append(
                    {
                        "text_ref": text_ref,
                        "journal_ref": journal_ref,
                        "condition": t_cond,
                        "action": t_act,
                        "exit": False,
                        "next_dlg": owner,
                        "next_state": target_idx,
                    }
                )

        states.append({"index": idx, "strref": strref, "condition": cond, "transitions": transitions})

    return {"owner": owner, "flags": flags, "states": states}


def decompile_dlg_to_d_text(dlg_data: dict[str, Any], owner_name: str, tlk_entries: list[dict[str, Any]]) -> str:
    """Render a DLG dict into clean, commented WeiDU-style .D source."""
    def _tlk(ref: int | None) -> str:
        if ref is None:
            return ""
        if 0 <= ref < len(tlk_entries):
            return tlk_entries[ref]["text"].replace("\r", "").replace("\n", " ")
        return f"<MISSING #{ref}>"

    lines = [f"BEGIN ~{owner_name.upper()}~ {dlg_data.get('flags', 7)}", ""]
    for idx, st in enumerate(dlg_data["states"]):
        lines.append(f"IF ~{st.get('condition', '')}~ THEN BEGIN {idx}")
        lines.append(f"  SAY #{st['strref']} /* ~{_tlk(st['strref'])}~ */")
        for tr in st.get("transitions", []):
            parts = [f"  IF ~{tr.get('condition', '')}~ THEN"]
            if tr.get("text_ref") is not None:
                parts.append(f"REPLY #{tr['text_ref']} /* ~{_tlk(tr['text_ref'])}~ */")
            if tr.get("action"):
                parts.append(f"DO ~{tr['action']}~")
            if tr.get("journal_ref") is not None:
                parts.append(f"JOURNAL #{tr['journal_ref']}")
            if tr.get("exit"):
                parts.append("EXIT")
            elif tr.get("next_dlg") and tr["next_dlg"].lower() != owner_name.lower():
                parts.append(f"EXTERN ~{tr['next_dlg']}~ {tr['next_state']}")
            else:
                parts.append(f"GOTO {tr['next_state']}")
            lines.append(" ".join(parts))
        lines.append("END")
        lines.append("")
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# sceneplt.2da + chitin.key helpers
# ---------------------------------------------------------------------------

def resolve_case_insensitive(directory: str, stem_or_name: str, exts: list[str] | None = None) -> str | None:
    if not directory or not os.path.isdir(directory):
        return None
    target_lower = stem_or_name.lower()
    candidates = sorted(os.listdir(directory))
    for fn in candidates:
        full = os.path.join(directory, fn)
        if not os.path.isdir(full) and fn.lower() == target_lower:
            return full
    if exts:
        for ext in exts:
            want = f"{target_lower}.{ext.lower().lstrip('.')}"
            for fn in candidates:
                full = os.path.join(directory, fn)
                if not os.path.isdir(full) and fn.lower() == want:
                    return full
    return None


def read_sceneplt(override_dir: str) -> list[dict[str, str]]:
    p = resolve_case_insensitive(override_dir, "sceneplt", exts=["2da"])
    if not p or not os.path.exists(p):
        return []
    rules = []
    with open(p, "r", encoding="utf-8", errors="replace") as f:
        lines = [ln.strip() for ln in f if ln.strip() and not ln.strip().startswith("#")]
    for ln in lines[3:]:
        parts = ln.split()
        if len(parts) >= 5:
            rules.append(
                {
                    "id": parts[0],
                    "type": parts[1].upper(),
                    "key": parts[2],
                    "state": parts[3],
                    "plate": parts[4],
                }
            )
    return rules


def write_sceneplt(override_dir: str, rules: list[dict[str, str]]) -> None:
    p = resolve_case_insensitive(override_dir, "sceneplt", exts=["2da"]) or os.path.join(override_dir, "sceneplt.2da")
    os.makedirs(os.path.dirname(os.path.abspath(p)), exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        f.write("2DA V1.0\n*\n")
        f.write(f"{'':10s}{'TYPE':12s}{'KEY':12s}{'STATE':8s}{'PLATE'}\n")
        for idx, r in enumerate(rules, 1):
            rtype = (r.get("type") or "DIALOG").strip().upper()
            rkey = (r.get("key") or "*").strip()
            rstate = (r.get("state") or "*").strip()
            plate = (r.get("plate") or "dlgscene").strip()
            if not rkey or not plate:
                continue
            f.write(f"{str(idx):10s}{rtype:12s}{rkey:12s}{rstate:8s}{plate}\n")


def rebuild_chitin_key(override_dir: str, key_path: str) -> int:
    """Scan override_dir and rebuild chitin.key (exact match with key_mgr.rebuild_key)."""
    index = []
    for file_path in sorted(glob(os.path.join(override_dir, "*"))):
        if os.path.isdir(file_path):
            continue
        file_name = os.path.basename(file_path)
        stem, ext = os.path.splitext(file_name)
        if not ext or len(stem.encode("ascii", errors="replace")) > 8:
            continue
        type_id = FILE_EXT_MAPPING.get(ext.lower()[1:])
        if type_id is None:
            continue
        index.append((stem, type_id))

    with open(key_path, "wb") as f:
        f.write(b"KEY V1  ")
        f.write(struct.pack("<II", 0, len(index)))
        f.write(struct.pack("<II", 0, 24))
        for stem, type_id in index:
            raw_name = stem.encode("ascii")
            f.write(raw_name + b"\x00" * (8 - len(raw_name)))
            f.write(struct.pack("<HI", type_id, 0))
    return len(index)


# ---------------------------------------------------------------------------
# .clproj resolution (read-only project discovery)
# ---------------------------------------------------------------------------

def resolve_clproj_paths(clproj_path: str) -> dict[str, Any]:
    """Read a .clproj JSON file (read-only) and resolve its override/, source/, and dialog.tlk paths."""
    p = os.path.abspath(os.path.expanduser(clproj_path))
    if not os.path.isfile(p):
        raise FileNotFoundError(f".clproj file not found: {p}")
    with open(p, "r", encoding="utf-8") as f:
        meta = json.load(f)

    proj_id = (meta.get("id") or os.path.splitext(os.path.basename(p))[0]).strip()
    projects_dir = os.path.dirname(p)
    proj_dir = os.path.join(projects_dir, proj_id)
    override_dir = os.path.join(proj_dir, "override")
    source_dir = os.path.join(override_dir, "source")
    tlk_path = os.path.join(proj_dir, "dialog.tlk")

    # Detect parent cl root (to check if this project is currently active in game/)
    cl_root = os.path.dirname(projects_dir) if os.path.basename(projects_dir) == "projects" else None
    is_active = False
    if cl_root:
        active_file = os.path.join(projects_dir, ".active_project")
        if os.path.isfile(active_file):
            with open(active_file, "r", encoding="utf-8") as af:
                raw = af.read().strip()
            if raw:
                cand = raw if os.path.isabs(raw) else os.path.abspath(os.path.join(cl_root, raw))
                if os.path.abspath(cand) == p or os.path.basename(cand) == os.path.basename(p):
                    is_active = True

    return {
        "clproj_path": p,
        "id": proj_id,
        "meta": meta,
        "proj_dir": proj_dir,
        "override_dir": override_dir,
        "source_dir": source_dir,
        "tlk_path": tlk_path,
        "cl_root": cl_root,
        "is_active": is_active,
    }


def list_project_dialogs(override_dir: str) -> list[dict[str, Any]]:
    if not override_dir or not os.path.isdir(override_dir):
        return []
    rows = []
    for fn in sorted(os.listdir(override_dir)):
        if fn.lower().endswith(".dlg"):
            fp = os.path.join(override_dir, fn)
            if not os.path.isfile(fp):
                continue
            try:
                data = read_dlg(fp)
                tr_cnt = sum(len(s["transitions"]) for s in data["states"])
                rows.append(
                    {
                        "file": fn,
                        "name": os.path.splitext(fn)[0].lower(),
                        "path": fp,
                        "states": len(data["states"]),
                        "transitions": tr_cnt,
                    }
                )
            except Exception as exc:
                rows.append(
                    {
                        "file": fn,
                        "name": os.path.splitext(fn)[0].lower(),
                        "path": fp,
                        "states": 0,
                        "transitions": 0,
                        "error": str(exc),
                    }
                )
    return rows


def load_rich_dialog(dlg_path: str, tlk_path: str | None = None, override_dir: str | None = None) -> dict[str, Any]:
    """Load a binary .dlg enriched with dialog.tlk text/sounds, sceneplt.2da plates, and .D source."""
    dlg_abs = os.path.abspath(dlg_path)
    ovr = override_dir or os.path.dirname(dlg_abs)
    if not tlk_path:
        # Look in sibling parent (standard project layout: <proj>/override/foo.dlg -> <proj>/dialog.tlk)
        cand1 = os.path.join(os.path.dirname(ovr), "dialog.tlk")
        cand2 = os.path.join(ovr, "dialog.tlk")
        tlk_path = cand1 if os.path.isfile(cand1) else (cand2 if os.path.isfile(cand2) else None)

    data = read_dlg(dlg_abs)
    _, tlk = read_tlk(tlk_path) if tlk_path else (0, [])

    def _txt(ref: int | None) -> str:
        if ref is None:
            return ""
        return tlk[ref]["text"].replace("\r", "") if 0 <= ref < len(tlk) else f"<MISSING #{ref}>"

    def _snd(ref: int | None) -> str:
        if ref is None or not (0 <= ref < len(tlk)):
            return ""
        return tlk[ref].get("sound", "")

    stem = os.path.splitext(os.path.basename(dlg_abs))[0].lower()
    rules = read_sceneplt(ovr)
    dlg_plate = ""
    state_plates: dict[str, str] = {}
    for r in rules:
        if r["type"] == "DIALOG" and r["key"].lower() == stem:
            dlg_plate = r["plate"]
        elif r["type"] == "STATE" and r["key"].lower() == stem:
            state_plates[str(r["state"])] = r["plate"]

    data["scene_plate"] = dlg_plate
    for idx, st in enumerate(data["states"]):
        st["index"] = idx
        st["text"] = _txt(st["strref"])
        st["sound"] = _snd(st["strref"])
        st["scene_plate"] = state_plates.get(str(idx), "")
        for tr in st["transitions"]:
            tr["text"] = "" if tr["text_ref"] is None else _txt(tr["text_ref"])
            tr["journal_text"] = "" if tr["journal_ref"] is None else _txt(tr["journal_ref"])

    return {
        "name": stem,
        "file": os.path.basename(dlg_abs),
        "path": dlg_abs,
        "tlk_path": tlk_path or "",
        "tlk_found": bool(tlk_path and os.path.isfile(tlk_path)),
        "dlg": data,
        "d_source": decompile_dlg_to_d_text(data, stem, tlk),
    }


def save_rich_dialog(
    name: str,
    dlg: dict[str, Any],
    override_dir: str,
    tlk_path: str,
    sync_game_dir: str | None = None,
) -> dict[str, Any]:
    """Compile and save rich dialog JSON -> binary .dlg + dialog.tlk + source/<stem>.d + sceneplt.2da."""
    stem = os.path.splitext(os.path.basename(name))[0].strip().lower()
    if not stem or len(stem.encode("ascii", errors="ignore")) != len(stem) or len(stem) > 8:
        raise ValueError(f"Dialog ResRef '{stem}' must be 1..8 ASCII characters.")

    os.makedirs(override_dir, exist_ok=True)
    source_dir = os.path.join(override_dir, "source")
    os.makedirs(source_dir, exist_ok=True)

    lang, tlk_entries = read_tlk(tlk_path) if os.path.isfile(tlk_path) else (0, [])

    states_out = []
    for idx, st in enumerate(dlg.get("states", [])):
        snd = (st.get("sound") or "").strip().upper()[:8]
        strref = add_string_to_entries(tlk_entries, st.get("text", ""), sound=snd, reuse_existing=(not snd))
        trans_out = []
        for tr in st.get("transitions", []):
            txt = tr.get("text", "")
            text_ref = add_string_to_entries(tlk_entries, txt, reuse_existing=True) if txt.strip() else None
            jt = tr.get("journal_text", "")
            journal_ref = add_string_to_entries(tlk_entries, jt, reuse_existing=True) if jt.strip() else None
            is_exit = bool(tr.get("exit", False))
            next_dlg = "" if is_exit else (tr.get("next_dlg") or "").strip().upper()[:8]
            next_state = 0 if is_exit else int(tr.get("next_state", 0))
            trans_out.append(
                {
                    "text_ref": text_ref,
                    "journal_ref": journal_ref,
                    "condition": (tr.get("condition") or "").strip(),
                    "action": (tr.get("action") or "").strip(),
                    "exit": is_exit,
                    "next_dlg": next_dlg,
                    "next_state": next_state,
                }
            )
        states_out.append(
            {
                "index": idx,
                "strref": strref,
                "condition": (st.get("condition") or "").strip(),
                "transitions": trans_out,
                "scene_plate": (st.get("scene_plate") or "").strip(),
            }
        )

    write_tlk(lang, tlk_entries, tlk_path)

    compiled_dlg = {"flags": int(dlg.get("flags", 7)), "states": states_out}
    dlg_path = os.path.join(override_dir, f"{stem}.dlg")
    write_dlg(compiled_dlg, dlg_path)

    d_text = decompile_dlg_to_d_text(compiled_dlg, stem, tlk_entries)
    d_path = os.path.join(source_dir, f"{stem}.d")
    with open(d_path, "w", encoding="utf-8") as f:
        f.write(d_text)

    # Sync sceneplt.2da
    existing_rules = [
        r for r in read_sceneplt(override_dir)
        if not (r["type"] in ("DIALOG", "STATE") and r["key"].lower() == stem)
    ]
    dlg_plate = (dlg.get("scene_plate") or "").strip()
    if dlg_plate:
        existing_rules.append({"type": "DIALOG", "key": stem.upper(), "state": "*", "plate": dlg_plate})
    for idx, st in enumerate(states_out):
        if st.get("scene_plate"):
            existing_rules.append({"type": "STATE", "key": stem.upper(), "state": str(idx), "plate": st["scene_plate"]})
    if existing_rules or resolve_case_insensitive(override_dir, "sceneplt", exts=["2da"]):
        write_sceneplt(override_dir, existing_rules)

    synced_runtime = False
    key_count = None
    if sync_game_dir and os.path.isdir(sync_game_dir):
        game_ovr = os.path.join(sync_game_dir, "override")
        game_src = os.path.join(game_ovr, "source")
        if os.path.isdir(game_ovr):
            os.makedirs(game_src, exist_ok=True)
            shutil.copy2(dlg_path, os.path.join(game_ovr, f"{stem}.dlg"))
            shutil.copy2(d_path, os.path.join(game_src, f"{stem}.d"))
            shutil.copy2(tlk_path, os.path.join(sync_game_dir, "dialog.tlk"))
            sp = resolve_case_insensitive(override_dir, "sceneplt", exts=["2da"])
            if sp and os.path.isfile(sp):
                shutil.copy2(sp, os.path.join(game_ovr, "sceneplt.2da"))
            key_count = rebuild_chitin_key(game_ovr, os.path.join(sync_game_dir, "chitin.key"))
            synced_runtime = True

    return {
        "ok": True,
        "name": stem,
        "dlg_path": dlg_path,
        "d_path": d_path,
        "tlk_path": tlk_path,
        "states": len(states_out),
        "synced_runtime": synced_runtime,
        "key_count": key_count,
    }


def create_new_dialog(
    name: str,
    override_dir: str,
    tlk_path: str,
    template: str = "npc",
    sync_game_dir: str | None = None,
) -> dict[str, Any]:
    """Create a brand new .dlg file (never touches .clproj) from a template."""
    stem = os.path.splitext(os.path.basename(name))[0].strip().lower()
    if not re.match(r"^[a-z0-9_]{1,8}$", stem):
        raise ValueError("Dialog ResRef must be 1..8 lowercase letters, digits, or underscores.")
    os.makedirs(override_dir, exist_ok=True)
    source_dir = os.path.join(override_dir, "source")
    os.makedirs(source_dir, exist_ok=True)

    dlg_path = os.path.join(override_dir, f"{stem}.dlg")
    if os.path.exists(dlg_path):
        raise FileExistsError(f"Dialog '{stem}.dlg' already exists in this project.")

    tpl = D_TEMPLATES.get(template, D_TEMPLATES["npc"])
    d_text = tpl.format(OWNER=stem.upper(), stem=stem)

    lang, tlk_entries = read_tlk(tlk_path) if os.path.isfile(tlk_path) else (0, [])
    compiled = compile_d_text(d_text, tlk_entries, default_owner=stem.upper())
    write_tlk(lang, tlk_entries, tlk_path)
    write_dlg(compiled, dlg_path)

    decompiled = decompile_dlg_to_d_text(compiled, stem, tlk_entries)
    d_path = os.path.join(source_dir, f"{stem}.d")
    with open(d_path, "w", encoding="utf-8") as f:
        f.write(decompiled)

    synced_runtime = False
    key_count = None
    if sync_game_dir and os.path.isdir(sync_game_dir):
        game_ovr = os.path.join(sync_game_dir, "override")
        game_src = os.path.join(game_ovr, "source")
        if os.path.isdir(game_ovr):
            os.makedirs(game_src, exist_ok=True)
            shutil.copy2(dlg_path, os.path.join(game_ovr, f"{stem}.dlg"))
            shutil.copy2(d_path, os.path.join(game_src, f"{stem}.d"))
            shutil.copy2(tlk_path, os.path.join(sync_game_dir, "dialog.tlk"))
            key_count = rebuild_chitin_key(game_ovr, os.path.join(sync_game_dir, "chitin.key"))
            synced_runtime = True

    return {
        "ok": True,
        "name": stem,
        "file": f"{stem}.dlg",
        "path": dlg_path,
        "states": len(compiled["states"]),
        "synced_runtime": synced_runtime,
        "key_count": key_count,
    }


def compile_d_source_to_dialog(
    name: str,
    d_text: str,
    override_dir: str,
    tlk_path: str,
    sync_game_dir: str | None = None,
) -> dict[str, Any]:
    """Compile WeiDU .D source text directly into binary .dlg + dialog.tlk + source/<stem>.d."""
    stem = os.path.splitext(os.path.basename(name))[0].strip().lower()
    if not stem or len(stem) > 8:
        raise ValueError(f"Dialog ResRef '{stem}' must be 1..8 ASCII characters.")

    os.makedirs(override_dir, exist_ok=True)
    source_dir = os.path.join(override_dir, "source")
    os.makedirs(source_dir, exist_ok=True)

    lang, tlk_entries = read_tlk(tlk_path) if os.path.isfile(tlk_path) else (0, [])
    compiled = compile_d_text(d_text, tlk_entries, default_owner=stem.upper())
    write_tlk(lang, tlk_entries, tlk_path)

    dlg_path = os.path.join(override_dir, f"{stem}.dlg")
    write_dlg(compiled, dlg_path)

    d_path = os.path.join(source_dir, f"{stem}.d")
    with open(d_path, "w", encoding="utf-8") as f:
        f.write(decompile_dlg_to_d_text(compiled, stem, tlk_entries))

    synced_runtime = False
    key_count = None
    if sync_game_dir and os.path.isdir(sync_game_dir):
        game_ovr = os.path.join(sync_game_dir, "override")
        game_src = os.path.join(game_ovr, "source")
        if os.path.isdir(game_ovr):
            os.makedirs(game_src, exist_ok=True)
            shutil.copy2(dlg_path, os.path.join(game_ovr, f"{stem}.dlg"))
            shutil.copy2(d_path, os.path.join(game_src, f"{stem}.d"))
            shutil.copy2(tlk_path, os.path.join(sync_game_dir, "dialog.tlk"))
            key_count = rebuild_chitin_key(game_ovr, os.path.join(sync_game_dir, "chitin.key"))
            synced_runtime = True

    return {
        "ok": True,
        "name": stem,
        "states": len(compiled["states"]),
        "synced_runtime": synced_runtime,
        "key_count": key_count,
    }
