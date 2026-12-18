/**
 * Client-side Infinity Engine binary DLG V1.0, TLK V1, and WeiDU .D codec.
 * 100% compatible with Chrome Tools / cl_toolkit (dlg_mgr.py & tlk_mgr.py).
 */

export const DLG_FLAG_TEXT = 1 << 0;
export const DLG_FLAG_TRIGGER = 1 << 1;
export const DLG_FLAG_ACTION = 1 << 2;
export const DLG_FLAG_EXIT = 1 << 3;
export const DLG_FLAG_JOURNAL = 1 << 4;

const utf8Decoder = new TextDecoder("utf-8");
const utf8Encoder = new TextEncoder();

function readAsciiZ(bytes, offset, length) {
  let end = offset;
  const max = Math.min(bytes.length, offset + length);
  while (end < max && bytes[end] !== 0) end++;
  let out = "";
  for (let i = offset; i < end; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function writeAsciiPadded(target, offset, str, length) {
  const s = (str || "").slice(0, length);
  for (let i = 0; i < length; i++) {
    const code = i < s.length ? s.charCodeAt(i) & 0x7f : 0;
    target[offset + i] = code;
  }
}

// ---------------------------------------------------------------------------
// TLK V1 binary codec
// ---------------------------------------------------------------------------

export function parseTlkBuffer(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length < 18) return { lang: 0, entries: [] };
  const view = new DataView(arrayBuffer);
  const sig = readAsciiZ(bytes, 0, 4);
  const ver = readAsciiZ(bytes, 4, 4);
  if (sig !== "TLK " || ver !== "V1  ") {
    throw new Error(`Unsupported TLK header: ${sig} ${ver}`);
  }
  const lang = view.getUint16(8, true);
  const count = view.getUint32(10, true);
  const strOffset = view.getUint32(14, true);

  const entries = [];
  for (let i = 0; i < count; i++) {
    const base = 18 + i * 26;
    const flags = view.getUint16(base, true);
    const sound = readAsciiZ(bytes, base + 2, 8);
    const volume = view.getUint32(base + 10, true);
    const pitch = view.getUint32(base + 14, true);
    const soff = view.getUint32(base + 18, true);
    const slen = view.getUint32(base + 22, true);
    const slice = bytes.subarray(strOffset + soff, strOffset + soff + slen);
    const text = utf8Decoder.decode(slice);
    entries.push({ flags, sound, volume, pitch, text });
  }
  return { lang, entries };
}

export function serializeTlkBuffer(lang, entries) {
  const count = entries.length;
  const strOffset = 18 + count * 26;
  const encodedTexts = entries.map((e) => utf8Encoder.encode(e.text || ""));
  let totalBlob = 0;
  for (const enc of encodedTexts) totalBlob += enc.length;

  const out = new Uint8Array(strOffset + totalBlob);
  const view = new DataView(out.buffer);
  writeAsciiPadded(out, 0, "TLK ", 4);
  writeAsciiPadded(out, 4, "V1  ", 4);
  view.setUint16(8, lang || 0, true);
  view.setUint32(10, count, true);
  view.setUint32(14, strOffset, true);

  let blobPos = 0;
  for (let i = 0; i < count; i++) {
    const e = entries[i];
    const enc = encodedTexts[i];
    const base = 18 + i * 26;
    view.setUint16(base, e.flags ?? 1, true);
    writeAsciiPadded(out, base + 2, e.sound || "", 8);
    view.setUint32(base + 10, e.volume || 0, true);
    view.setUint32(base + 14, e.pitch || 0, true);
    view.setUint32(base + 18, blobPos, true);
    view.setUint32(base + 22, enc.length, true);
    out.set(enc, strOffset + blobPos);
    blobPos += enc.length;
  }
  return out.buffer;
}

export function addTlkString(entries, text, sound = "", reuseExisting = false) {
  const cleanSound = (sound || "").trim().slice(0, 8);
  if (reuseExisting) {
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].text === text && (entries[i].sound || "") === cleanSound) {
        return i;
      }
    }
  }
  const idx = entries.length;
  entries.push({
    flags: 1 | (cleanSound ? 2 : 0),
    sound: cleanSound,
    volume: 0,
    pitch: 0,
    text: text || "",
  });
  return idx;
}

// ---------------------------------------------------------------------------
// DLG V1.0 binary codec
// ---------------------------------------------------------------------------

export function parseDlgBuffer(arrayBuffer, tlkEntries = null) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length < 52) throw new Error("Invalid DLG file: shorter than 52 bytes.");
  const view = new DataView(arrayBuffer);
  const sig = readAsciiZ(bytes, 0, 8);
  if (sig !== "DLG V1.0") {
    throw new Error(`Unsupported DLG signature: "${sig}" (expected "DLG V1.0")`);
  }

  const sc = view.getUint32(8, true);
  const so = view.getUint32(12, true);
  const tc = view.getUint32(16, true);
  const to = view.getUint32(20, true);
  const sto = view.getUint32(24, true);
  const stc = view.getUint32(28, true);
  const tto = view.getUint32(32, true);
  const ttc = view.getUint32(36, true);
  const ao = view.getUint32(40, true);
  const ac = view.getUint32(44, true);
  const flags = view.getUint32(48, true);

  const readTable = (tblOff, count) => {
    const arr = [];
    for (let i = 0; i < count; i++) {
      const off = view.getUint32(tblOff + i * 8, true);
      const len = view.getUint32(tblOff + i * 8 + 4, true);
      arr.push(utf8Decoder.decode(bytes.subarray(off, off + len)));
    }
    return arr;
  };

  const stateTriggers = readTable(sto, stc);
  const transTriggers = readTable(tto, ttc);
  const actions = readTable(ao, ac);

  const lookupText = (ref) => {
    if (ref === null || ref === undefined) return "";
    if (tlkEntries && ref >= 0 && ref < tlkEntries.length) {
      return tlkEntries[ref].text.replace(/\r/g, "");
    }
    return tlkEntries ? `<MISSING #${ref}>` : `<StrRef #${ref} — load dialog.tlk>`;
  };
  const lookupSound = (ref) => {
    if (ref === null || ref === undefined || !tlkEntries) return "";
    return ref >= 0 && ref < tlkEntries.length ? (tlkEntries[ref].sound || "") : "";
  };

  const transitions = [];
  for (let i = 0; i < tc; i++) {
    const base = to + i * 32;
    const tFlags = view.getUint32(base, true);
    const txtRef = view.getUint32(base + 4, true);
    const jrnRef = view.getUint32(base + 8, true);
    const trgIdx = view.getUint32(base + 12, true);
    const actIdx = view.getUint32(base + 16, true);
    const nextDlg = readAsciiZ(bytes, base + 20, 8);
    const nextState = view.getUint32(base + 28, true);

    const hasText = Boolean(tFlags & DLG_FLAG_TEXT);
    const hasJournal = Boolean(tFlags & DLG_FLAG_JOURNAL);
    transitions.push({
      flags: tFlags,
      text_ref: hasText ? txtRef : null,
      journal_ref: hasJournal ? jrnRef : null,
      text: hasText ? lookupText(txtRef) : "",
      journal_text: hasJournal ? lookupText(jrnRef) : "",
      condition: (tFlags & DLG_FLAG_TRIGGER) && trgIdx < transTriggers.length ? transTriggers[trgIdx] : "",
      action: (tFlags & DLG_FLAG_ACTION) && actIdx < actions.length ? actions[actIdx] : "",
      exit: Boolean(tFlags & DLG_FLAG_EXIT),
      next_dlg: nextDlg,
      next_state: nextState,
    });
  }

  const states = [];
  for (let i = 0; i < sc; i++) {
    const base = so + i * 16;
    const strref = view.getUint32(base, true);
    const firstTr = view.getUint32(base + 4, true);
    const trCnt = view.getUint32(base + 8, true);
    const trgIdx = view.getUint32(base + 12, true);
    const cond = trgIdx !== 0xffffffff && trgIdx < stateTriggers.length ? stateTriggers[trgIdx] : "";
    states.push({
      index: i,
      strref,
      text: lookupText(strref),
      sound: lookupSound(strref),
      scene_plate: "",
      condition: cond,
      transitions: transitions.slice(firstTr, firstTr + trCnt),
    });
  }

  return { flags, scene_plate: "", states };
}

export function serializeDlgWithTlk(dlgData, tlkEntries) {
  const states = dlgData.states || [];
  const flags = Number.isInteger(dlgData.flags) ? dlgData.flags : 7;

  const flatTransitions = [];
  const stateTriggers = [];
  const transTriggers = [];
  const actions = [];
  const stateRecords = [];

  for (const st of states) {
    const snd = (st.sound || "").trim().toUpperCase().slice(0, 8);
    const strref = addTlkString(tlkEntries, st.text || "", snd, !snd);
    st.strref = strref;

    const cond = (st.condition || "").trim();
    let trgIdx = 0xffffffff;
    if (cond) {
      trgIdx = stateTriggers.length;
      stateTriggers.push(cond);
    }

    const firstTr = flatTransitions.length;
    const stTrans = st.transitions || [];
    for (const tr of stTrans) {
      let tFlags = 0;
      let txtRef = 0xffffffff;
      let jrnRef = 0xffffffff;
      let tTrgIdx = 0;
      let tActIdx = 0;

      if ((tr.text || "").trim()) {
        tFlags |= DLG_FLAG_TEXT;
        txtRef = addTlkString(tlkEntries, tr.text, "", true);
        tr.text_ref = txtRef;
      } else {
        tr.text_ref = null;
      }
      if ((tr.journal_text || "").trim()) {
        tFlags |= DLG_FLAG_JOURNAL;
        jrnRef = addTlkString(tlkEntries, tr.journal_text, "", true);
        tr.journal_ref = jrnRef;
      } else {
        tr.journal_ref = null;
      }
      const tCond = (tr.condition || "").trim();
      if (tCond) {
        tFlags |= DLG_FLAG_TRIGGER;
        tTrgIdx = transTriggers.length;
        transTriggers.push(tCond);
      }
      const tAct = (tr.action || "").trim();
      if (tAct) {
        tFlags |= DLG_FLAG_ACTION;
        tActIdx = actions.length;
        actions.push(tAct);
      }
      let nextDlg = "";
      let nextState = 0;
      if (tr.exit) {
        tFlags |= DLG_FLAG_EXIT;
      } else {
        nextDlg = (tr.next_dlg || "").trim().toUpperCase().slice(0, 8);
        nextState = Number.parseInt(tr.next_state ?? 0, 10) || 0;
      }
      flatTransitions.push({ tFlags, txtRef, jrnRef, tTrgIdx, tActIdx, nextDlg, nextState });
    }
    stateRecords.push({ strref, firstTr, trCnt: stTrans.length, trgIdx });
  }

  const so = 52;
  const to = so + stateRecords.length * 16;
  const sto = to + flatTransitions.length * 32;
  const tto = sto + stateTriggers.length * 8;
  const ao = tto + transTriggers.length * 8;
  const blobStart = ao + actions.length * 8;

  const encodedST = stateTriggers.map((s) => utf8Encoder.encode(s));
  const encodedTT = transTriggers.map((s) => utf8Encoder.encode(s));
  const encodedAct = actions.map((s) => utf8Encoder.encode(s));

  let blobLen = 0;
  for (const arr of [encodedST, encodedTT, encodedAct]) {
    for (const enc of arr) blobLen += enc.length;
  }

  const out = new Uint8Array(blobStart + blobLen);
  const view = new DataView(out.buffer);
  writeAsciiPadded(out, 0, "DLG V1.0", 8);
  view.setUint32(8, stateRecords.length, true);
  view.setUint32(12, so, true);
  view.setUint32(16, flatTransitions.length, true);
  view.setUint32(20, to, true);
  view.setUint32(24, sto, true);
  view.setUint32(28, stateTriggers.length, true);
  view.setUint32(32, tto, true);
  view.setUint32(36, transTriggers.length, true);
  view.setUint32(40, ao, true);
  view.setUint32(44, actions.length, true);
  view.setUint32(48, flags, true);

  for (let i = 0; i < stateRecords.length; i++) {
    const r = stateRecords[i];
    const base = so + i * 16;
    view.setUint32(base, r.strref >>> 0, true);
    view.setUint32(base + 4, r.firstTr >>> 0, true);
    view.setUint32(base + 8, r.trCnt >>> 0, true);
    view.setUint32(base + 12, r.trgIdx >>> 0, true);
  }

  for (let i = 0; i < flatTransitions.length; i++) {
    const tr = flatTransitions[i];
    const base = to + i * 32;
    view.setUint32(base, tr.tFlags >>> 0, true);
    view.setUint32(base + 4, tr.txtRef >>> 0, true);
    view.setUint32(base + 8, tr.jrnRef >>> 0, true);
    view.setUint32(base + 12, tr.tTrgIdx >>> 0, true);
    view.setUint32(base + 16, tr.tActIdx >>> 0, true);
    writeAsciiPadded(out, base + 20, tr.nextDlg, 8);
    view.setUint32(base + 28, tr.nextState >>> 0, true);
  }

  let blobPos = 0;
  const writeStringTable = (tblOff, encodedList) => {
    for (let i = 0; i < encodedList.length; i++) {
      const enc = encodedList[i];
      view.setUint32(tblOff + i * 8, blobStart + blobPos, true);
      view.setUint32(tblOff + i * 8 + 4, enc.length, true);
      out.set(enc, blobStart + blobPos);
      blobPos += enc.length;
    }
  };
  writeStringTable(sto, encodedST);
  writeStringTable(tto, encodedTT);
  writeStringTable(ao, encodedAct);

  return out.buffer;
}

// ---------------------------------------------------------------------------
// WeiDU .D live generator & parser
// ---------------------------------------------------------------------------

export function decompileDlgToD(dlgData, ownerName = "DIALOG") {
  const owner = (ownerName || "DIALOG").replace(/\.dlg$/i, "").toUpperCase();
  const lines = [`BEGIN ~${owner}~ ${dlgData.flags ?? 7}`, ""];
  const sanitize = (s) => (s || "").replace(/\r/g, "").replace(/\n/g, " ");

  (dlgData.states || []).forEach((st, idx) => {
    lines.push(`IF ~${(st.condition || "").trim()}~ THEN BEGIN ${idx}`);
    if (Number.isInteger(st.strref)) {
      lines.push(`  SAY #${st.strref} /* ~${sanitize(st.text)}~ */`);
    } else {
      lines.push(`  SAY ~${sanitize(st.text)}~`);
    }
    for (const tr of st.transitions || []) {
      const parts = [`  IF ~${(tr.condition || "").trim()}~ THEN`];
      if ((tr.text || "").trim()) {
        if (Number.isInteger(tr.text_ref)) {
          parts.push(`REPLY #${tr.text_ref} /* ~${sanitize(tr.text)}~ */`);
        } else {
          parts.push(`REPLY ~${sanitize(tr.text)}~`);
        }
      }
      if ((tr.action || "").trim()) {
        parts.push(`DO ~${tr.action.trim()}~`);
      }
      if ((tr.journal_text || "").trim()) {
        if (Number.isInteger(tr.journal_ref)) {
          parts.push(`JOURNAL #${tr.journal_ref}`);
        } else {
          parts.push(`JOURNAL ~${sanitize(tr.journal_text)}~`);
        }
      }
      if (tr.exit) {
        parts.push("EXIT");
      } else if (tr.next_dlg && tr.next_dlg.toUpperCase() !== owner) {
        parts.push(`EXTERN ~${tr.next_dlg.toUpperCase()}~ ${tr.next_state ?? 0}`);
      } else {
        parts.push(`GOTO ${tr.next_state ?? 0}`);
      }
      lines.push(parts.join(" "));
    }
    lines.push("END");
    lines.push("");
  });
  return lines.join("\n");
}

export function decompilePortableD(dlgData, ownerName = "DIALOG") {
  const owner = (ownerName || "DIALOG").replace(/\.dlg$/i, "").toUpperCase();
  const lines = [`BEGIN ~${owner}~ ${dlgData.flags ?? 7}`, ""];
  const esc = (s) => (s || "").replace(/\r/g, "").replace(/~/g, "'");

  (dlgData.states || []).forEach((st, idx) => {
    lines.push(`IF ~${(st.condition || "").trim()}~ THEN BEGIN ${idx}`);
    lines.push(`  SAY ~${esc(st.text)}~`);
    for (const tr of st.transitions || []) {
      const parts = [`  IF ~${(tr.condition || "").trim()}~ THEN`];
      if ((tr.text || "").trim()) {
        parts.push(`REPLY ~${esc(tr.text)}~`);
      }
      if ((tr.action || "").trim()) {
        parts.push(`DO ~${tr.action.trim()}~`);
      }
      if ((tr.journal_text || "").trim()) {
        parts.push(`JOURNAL ~${esc(tr.journal_text)}~`);
      }
      if (tr.exit) {
        parts.push("EXIT");
      } else if (tr.next_dlg && tr.next_dlg.toUpperCase() !== owner) {
        parts.push(`EXTERN ~${tr.next_dlg.toUpperCase()}~ ${tr.next_state ?? 0}`);
      } else {
        parts.push(`GOTO ${tr.next_state ?? 0}`);
      }
      lines.push(parts.join(" "));
    }
    lines.push("END");
    lines.push("");
  });
  return lines.join("\n");
}

export function compileDTextClient(dText, tlkEntries = [], defaultOwner = "DIALOG") {
  const cleaned = dText
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");

  const beginM = cleaned.match(/\bBEGIN\s+~([^~]+)~(?:\s+(\d+))?/i);
  const owner = beginM ? beginM[1].trim() : defaultOwner;
  const flags = beginM && beginM[2] ? Number.parseInt(beginM[2], 10) : 7;

  const stateRegex = /\bIF\s+~([^~]*)~\s+THEN\s+BEGIN\s+(\w+)([\s\S]*?)\bEND\b/gi;
  const rawStates = [];
  const labelToIdx = new Map();
  let m;
  while ((m = stateRegex.exec(cleaned)) !== null) {
    const idx = rawStates.length;
    labelToIdx.set(m[2].trim(), idx);
    rawStates.push({ cond: m[1].trim(), label: m[2].trim(), body: m[3] });
  }
  if (!rawStates.length) {
    throw new Error("No valid IF ~...~ THEN BEGIN <id> ... END states found.");
  }

  const resolveToken = (tok) => {
    const t = tok.trim();
    if (t.startsWith("#")) {
      const ref = Number.parseInt(t.slice(1).trim(), 10);
      const text = tlkEntries[ref] ? tlkEntries[ref].text : `<#${ref}>`;
      const sound = tlkEntries[ref] ? tlkEntries[ref].sound || "" : "";
      return { ref, text, sound };
    }
    const text = (t.startsWith("~") && t.endsWith("~")) || (t.startsWith('"') && t.endsWith('"')) ? t.slice(1, -1) : t;
    return { ref: null, text, sound: "" };
  };

  const trRegex =
    /\bIF\s+~([^~]*)~\s+THEN\s+(?:REPLY\s+(#\d+|~[^~]*~|"[^"]*")\s+)?(?:DO\s+~([^~]*)~\s+)?(?:JOURNAL\s+(#\d+|~[^~]*~)\s+)?(EXIT|GOTO\s+(\w+)|EXTERN\s+~([^~]+)~\s+(\w+))/gi;

  const states = rawStates.map((rs, idx) => {
    const sayM = rs.body.match(/\bSAY\s+(#\d+|~[^~]*~|"[^"]*")/i);
    if (!sayM) throw new Error(`State #${idx} is missing a SAY clause.`);
    const say = resolveToken(sayM[1]);

    const transitions = [];
    trRegex.lastIndex = 0;
    let tm;
    while ((tm = trRegex.exec(rs.body)) !== null) {
      const tCond = tm[1].trim();
      const replyTok = tm[2];
      const tAct = (tm[3] || "").trim();
      const jrnTok = tm[4];
      const targetClause = tm[5].trim();
      const gotoLbl = tm[6];
      const extDlg = tm[7];
      const extState = tm[8];

      const rep = replyTok ? resolveToken(replyTok) : { ref: null, text: "" };
      const jrn = jrnTok ? resolveToken(jrnTok) : { ref: null, text: "" };

      if (targetClause.toUpperCase() === "EXIT") {
        transitions.push({
          text_ref: rep.ref,
          journal_ref: jrn.ref,
          text: rep.text,
          journal_text: jrn.text,
          condition: tCond,
          action: tAct,
          exit: true,
          next_dlg: "",
          next_state: 0,
        });
      } else if (extDlg) {
        transitions.push({
          text_ref: rep.ref,
          journal_ref: jrn.ref,
          text: rep.text,
          journal_text: jrn.text,
          condition: tCond,
          action: tAct,
          exit: false,
          next_dlg: extDlg.trim().toUpperCase(),
          next_state: Number.parseInt(extState, 10) || 0,
        });
      } else {
        const targetIdx = labelToIdx.has(gotoLbl) ? labelToIdx.get(gotoLbl) : Number.parseInt(gotoLbl, 10) || 0;
        transitions.push({
          text_ref: rep.ref,
          journal_ref: jrn.ref,
          text: rep.text,
          journal_text: jrn.text,
          condition: tCond,
          action: tAct,
          exit: false,
          next_dlg: owner.toUpperCase(),
          next_state: targetIdx,
        });
      }
    }

    return {
      index: idx,
      strref: say.ref,
      text: say.text,
      sound: say.sound,
      scene_plate: "",
      condition: rs.cond,
      transitions,
    };
  });

  return { flags, scene_plate: "", states };
}

export function createBlankDialogModel(ownerName = "newdlg", template = "npc") {
  const owner = ownerName.toUpperCase();
  const stem = ownerName.toLowerCase();
  if (template === "blank") {
    return {
      flags: 7,
      scene_plate: "",
      states: [
        {
          index: 0,
          strref: null,
          text: "...",
          sound: "",
          scene_plate: "",
          condition: "True()",
          transitions: [
            { text: "Continue.", text_ref: null, journal_text: "", journal_ref: null, condition: "", action: "", exit: true, next_dlg: "", next_state: 0 },
          ],
        },
      ],
    };
  }
  if (template === "quest") {
    return {
      flags: 7,
      scene_plate: "",
      states: [
        {
          index: 0,
          strref: null,
          text: "I have a lead on something strange down by the highway.",
          sound: "",
          scene_plate: "",
          condition: `Global("${stem}_quest","GLOBAL",0)`,
          transitions: [
            { text: "Tell us what you saw.", text_ref: null, journal_text: "Investigate the lead by the highway.", journal_ref: null, condition: "", action: `SetGlobal("${stem}_quest","GLOBAL",1)`, exit: false, next_dlg: owner, next_state: 1 },
            { text: "Not right now.", text_ref: null, journal_text: "", journal_ref: null, condition: "", action: "", exit: true, next_dlg: "", next_state: 0 },
          ],
        },
        {
          index: 1,
          strref: null,
          text: "Black smoke near the old motel. Watch yourselves out there.",
          sound: "",
          scene_plate: "",
          condition: `Global("${stem}_quest","GLOBAL",1)`,
          transitions: [
            { text: "We'll handle it.", text_ref: null, journal_text: "", journal_ref: null, condition: "", action: "", exit: true, next_dlg: "", next_state: 0 },
          ],
        },
      ],
    };
  }
  if (template === "branching") {
    return {
      flags: 7,
      scene_plate: "",
      states: [
        {
          index: 0,
          strref: null,
          text: "You two look like you've been driving all night.",
          sound: "",
          scene_plate: "",
          condition: `Global("${stem}_met","GLOBAL",0)`,
          transitions: [
            { text: "Who's asking?", text_ref: null, journal_text: "", journal_ref: null, condition: "", action: `SetGlobal("${stem}_met","GLOBAL",1)`, exit: false, next_dlg: owner, next_state: 1 },
            { text: "Just passing through.", text_ref: null, journal_text: "", journal_ref: null, condition: "", action: "", exit: true, next_dlg: "", next_state: 0 },
          ],
        },
        {
          index: 1,
          strref: null,
          text: "Someone who keeps an eye on this town.",
          sound: "",
          scene_plate: "",
          condition: `Global("${stem}_met","GLOBAL",1)`,
          transitions: [
            { text: "Good to know.", text_ref: null, journal_text: "", journal_ref: null, condition: "", action: "", exit: true, next_dlg: "", next_state: 0 },
          ],
        },
      ],
    };
  }
  // Default "npc"
  return {
    flags: 7,
    scene_plate: "",
    states: [
      {
        index: 0,
        strref: null,
        text: "Greetings, traveler. What brings you to this place?",
        sound: "",
        scene_plate: "",
        condition: "True()",
        transitions: [
          { text: "Just passing through.", text_ref: null, journal_text: "", journal_ref: null, condition: "", action: "", exit: false, next_dlg: owner, next_state: 1 },
          { text: "Farewell.", text_ref: null, journal_text: "", journal_ref: null, condition: "", action: "", exit: true, next_dlg: "", next_state: 0 },
        ],
      },
      {
        index: 1,
        strref: null,
        text: "Keep your wits sharp and watch the roads ahead.",
        sound: "",
        scene_plate: "",
        condition: "",
        transitions: [
          { text: "Thank you.", text_ref: null, journal_text: "", journal_ref: null, condition: "", action: "", exit: true, next_dlg: "", next_state: 0 },
        ],
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// chitin.key V1 builder, sceneplt.2da codec, and Base64 helpers
// ---------------------------------------------------------------------------

export const FILE_EXT_MAPPING = {
  "2da": 0x3f4,
  acm: 0xfff,
  are: 0x3f2,
  bam: 0x3e8,
  bcs: 0x3ef,
  bs: 0x3e9,
  bmp: 0x1,
  chr: 0x3fa,
  chu: 0x3ea,
  cre: 0x3f1,
  dlg: 0x3f3,
  eff: 0x3f8,
  fnt: 0x400,
  gam: 0x3f5,
  glsl: 0x3f5,
  gui: 0x402,
  ids: 0x3f0,
  ini: 0x802,
  itm: 0x3ed,
  mos: 0x3ec,
  mus: 0xffe,
  mve: 0x2,
  ogg: 0x7,
  plt: 0x6,
  pro: 0x3fd,
  pvrz: 0x404,
  png: 0x40b,
  res: 0x3fe,
  spl: 0x3ee,
  sto: 0x3f6,
  tis: 0x3eb,
  toh: 0x407,
  tot: 0x406,
  vef: 0x3fc,
  vvc: 0x3fb,
  wav: 0x4,
  wbm: 0x3ff,
  wed: 0x3e9,
  wfx: 0x5,
  wmp: 0x3f7,
};

/**
 * Build a binary chitin.key (KEY V1  ) matching cl_toolkit/key_mgr.py byte-for-byte.
 */
export function buildChitinKeyBuffer(filenames) {
  // Python sorted(glob(os.path.join(OVERRIDE_DIR, "*"))) sorts by ASCII/UTF-8 codepoint order
  const sorted = [...new Set(filenames)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const entries = [];
  for (const fn of sorted) {
    const dot = fn.lastIndexOf(".");
    if (dot <= 0) continue;
    const stem = fn.slice(0, dot);
    const ext = fn.slice(dot + 1).toLowerCase();
    if (stem.length > 8) continue;
    const typeId = FILE_EXT_MAPPING[ext];
    if (typeId === undefined) continue;
    entries.push({ stem, typeId });
  }

  const out = new Uint8Array(24 + entries.length * 14);
  const view = new DataView(out.buffer);
  writeAsciiPadded(out, 0, "KEY V1  ", 8);
  view.setUint32(8, 0, true);
  view.setUint32(12, entries.length, true);
  view.setUint32(16, 0, true);
  view.setUint32(20, 24, true);

  for (let i = 0; i < entries.length; i++) {
    const base = 24 + i * 14;
    writeAsciiPadded(out, base, entries[i].stem, 8);
    view.setUint16(base + 8, entries[i].typeId, true);
    view.setUint32(base + 10, 0, true);
  }
  return out.buffer;
}

export function parseScenePlt(text) {
  const lines = (text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  const rules = [];
  for (const ln of lines.slice(3)) {
    const parts = ln.split(/\s+/);
    if (parts.length >= 5) {
      rules.push({
        id: parts[0],
        type: parts[1].toUpperCase(),
        key: parts[2],
        state: parts[3],
        plate: parts[4],
      });
    }
  }
  return rules;
}

export function serializeScenePlt(rules) {
  const pad = (s, n) => String(s).padEnd(n, " ");
  const lines = [
    "2DA V1.0",
    "*",
    `${pad("", 10)}${pad("TYPE", 12)}${pad("KEY", 12)}${pad("STATE", 8)}PLATE`,
  ];
  let idx = 1;
  for (const r of rules) {
    const rtype = (r.type || "DIALOG").trim().toUpperCase();
    const rkey = (r.key || "*").trim();
    const rstate = (r.state || "*").trim();
    const plate = (r.plate || "dlgscene").trim();
    if (!rkey || !plate) continue;
    lines.push(`${pad(idx, 10)}${pad(rtype, 12)}${pad(rkey, 12)}${pad(rstate, 8)}${plate}`);
    idx++;
  }
  return lines.join("\n") + "\n";
}

export function bytesToBase64(arrayBufferOrUint8) {
  const bytes = arrayBufferOrUint8 instanceof Uint8Array ? arrayBufferOrUint8 : new Uint8Array(arrayBufferOrUint8);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(b64) {
  const clean = (b64 || "").replace(/\s+/g, "");
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
