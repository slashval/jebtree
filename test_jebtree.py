#!/usr/bin/env python3
"""End-to-end automated tests for JebTree (Python codec, JS codec interop, and HTTP API)."""

import json
import os
import subprocess
import tempfile
import threading
import urllib.request
from http.server import ThreadingHTTPServer

from dlg_codec import (
    compile_d_source_to_dialog,
    create_new_dialog,
    list_project_dialogs,
    load_rich_dialog,
    read_dlg,
    read_tlk,
    resolve_clproj_paths,
    save_rich_dialog,
)
from server import JebTreeHandler


def test_python_codec_and_api():
    with tempfile.TemporaryDirectory(prefix="jebtree_test_") as tmp:
        proj_dir = os.path.join(tmp, "projects", "testgame")
        ovr_dir = os.path.join(proj_dir, "override")
        os.makedirs(ovr_dir, exist_ok=True)
        clproj_path = os.path.join(tmp, "projects", "testgame.clproj")
        with open(clproj_path, "w", encoding="utf-8") as f:
            json.dump({"id": "testgame", "title": "Supernatural Test", "subtitle": "Unit Test", "author": "Jeb"}, f)

        tlk_path = os.path.join(proj_dir, "dialog.tlk")

        # 1. Create a new .dlg from template
        created = create_new_dialog("bobby01", ovr_dir, tlk_path, template="quest")
        assert created["ok"] and created["states"] == 2
        assert os.path.isfile(os.path.join(ovr_dir, "bobby01.dlg"))
        assert os.path.isfile(os.path.join(ovr_dir, "source", "bobby01.d"))
        assert os.path.isfile(tlk_path)

        # 2. Load rich dialog & verify text, condition, action
        loaded = load_rich_dialog(created["path"], tlk_path=tlk_path, override_dir=ovr_dir)
        assert loaded["name"] == "bobby01"
        assert len(loaded["dlg"]["states"]) == 2
        assert "urgent task" in loaded["dlg"]["states"][0]["text"]
        assert "SetGlobal" in loaded["dlg"]["states"][0]["transitions"][0]["action"]

        # 3. Edit & save with sound, scene plate, journal entry, and new state
        dlg = loaded["dlg"]
        dlg["scene_plate"] = "dlgscene"
        dlg["states"][0]["text"] = "Hey idjits, check the lore!"
        dlg["states"][0]["sound"] = "BOBBY01"
        dlg["states"][0]["scene_plate"] = "bobbypl"
        dlg["states"][0]["transitions"][0]["journal_text"] = "Bobby sent us to check the lore."
        saved = save_rich_dialog("bobby01", dlg, ovr_dir, tlk_path)
        assert saved["ok"]

        reloaded = load_rich_dialog(saved["dlg_path"], tlk_path=tlk_path, override_dir=ovr_dir)
        assert reloaded["dlg"]["scene_plate"] == "dlgscene"
        assert reloaded["dlg"]["states"][0]["text"] == "Hey idjits, check the lore!"
        assert reloaded["dlg"]["states"][0]["sound"] == "BOBBY01"
        assert reloaded["dlg"]["states"][0]["scene_plate"] == "bobbypl"
        assert reloaded["dlg"]["states"][0]["transitions"][0]["journal_text"] == "Bobby sent us to check the lore."

        # 4. Compile custom WeiDU .D source
        d_src = """BEGIN ~BOBBY01~ 7
IF ~True()~ THEN BEGIN 0
  SAY ~Balls!~
  IF ~~ THEN REPLY ~What happened?~ GOTO 1
  IF ~~ THEN REPLY ~Later.~ EXIT
END
IF ~~ THEN BEGIN 1
  SAY ~Demons in the basement.~
  IF ~~ THEN REPLY ~On it.~ EXIT
END
"""
        comp = compile_d_source_to_dialog("bobby01", d_src, ovr_dir, tlk_path)
        assert comp["ok"] and comp["states"] == 2
        reloaded2 = load_rich_dialog(saved["dlg_path"], tlk_path=tlk_path, override_dir=ovr_dir)
        assert reloaded2["dlg"]["states"][0]["text"] == "Balls!"
        assert reloaded2["dlg"]["states"][1]["text"] == "Demons in the basement."

        # 5. Live HTTP API test
        JebTreeHandler.cl_root = tmp
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), JebTreeHandler)
        port = httpd.server_address[1]
        t = threading.Thread(target=httpd.serve_forever, daemon=True)
        t.start()
        try:
            base = f"http://127.0.0.1:{port}"
            with urllib.request.urlopen(f"{base}/api/status") as r:
                st = json.loads(r.read().decode())
                assert st["ok"] and len(st["projects"]) == 1
                assert st["projects"][0]["id"] == "testgame"

            req = urllib.request.Request(
                f"{base}/api/project/open",
                data=json.dumps({"path": clproj_path}).encode(),
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req) as r:
                proj = json.loads(r.read().decode())
                assert proj["ok"] and len(proj["dialogs"]) == 1
                assert proj["dialogs"][0]["name"] == "bobby01"

            with urllib.request.urlopen(f"{base}/") as r:
                html = r.read().decode()
                assert "JebTree" in html and "Load Game" in html
                assert "connect-banner" not in html
                assert "empty-canvas" not in html
                assert "welcome-card" not in html

            # Create new .dlg via API (must not touch .clproj)
            clproj_before = open(clproj_path, "rb").read()
            req_new = urllib.request.Request(
                f"{base}/api/dialog/new",
                data=json.dumps({"project": clproj_path, "name": "castiel", "template": "npc"}).encode(),
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req_new) as r:
                created_api = json.loads(r.read().decode())
                assert created_api["ok"] and created_api["name"] == "castiel"
            assert open(clproj_path, "rb").read() == clproj_before, ".clproj must never be modified!"

            # Cross-check JS binary codec interop against Python binary files + syntax check all JS modules
            app_dir = os.path.dirname(os.path.abspath(__file__))
            js_dir = os.path.join(app_dir, "js")
            for js_file in sorted(os.listdir(js_dir)):
                if js_file.endswith(".js"):
                    tmp_mjs = os.path.join(tmp, js_file.replace(".js", ".mjs"))
                    with open(os.path.join(js_dir, js_file), "r", encoding="utf-8") as sf, open(tmp_mjs, "w", encoding="utf-8") as df:
                        src = sf.read().replace(".js?v=4", ".js")
                        df.write(src.replace(".js\";", ".mjs\";").replace(".js';", ".mjs';"))
                    syn = subprocess.run(["node", "--check", tmp_mjs], capture_output=True, text=True)
                    assert syn.returncode == 0, f"Syntax error in {js_file}:\n{syn.stderr}"

            codec_mjs = os.path.join(tmp, "ie-codec.mjs")
            js_test = f"""
import fs from 'fs';
import {{ parseTlkBuffer, parseDlgBuffer, serializeDlgWithTlk, serializeTlkBuffer, decompilePortableD, compileDTextClient }} from {json.dumps(codec_mjs)};

const tlkBuf = fs.readFileSync({json.dumps(tlk_path)});
const dlgBuf = fs.readFileSync({json.dumps(os.path.join(ovr_dir, "bobby01.dlg"))});

const tlk = parseTlkBuffer(tlkBuf.buffer.slice(tlkBuf.byteOffset, tlkBuf.byteOffset + tlkBuf.byteLength));
const dlg = parseDlgBuffer(dlgBuf.buffer.slice(dlgBuf.byteOffset, dlgBuf.byteOffset + dlgBuf.byteLength), tlk.entries);

if (dlg.states[0].text !== 'Balls!') throw new Error('JS TLK/DLG mismatch: ' + dlg.states[0].text);
if (dlg.states[1].text !== 'Demons in the basement.') throw new Error('JS State 1 mismatch');

const portable = decompilePortableD(dlg, 'bobby01');
const reparsed = compileDTextClient(portable, [], 'BOBBY01');
if (reparsed.states[0].text !== 'Balls!' || reparsed.states[1].text !== 'Demons in the basement.') {{
  throw new Error('Portable .D roundtrip mismatch');
}}

dlg.states[0].text = 'JS Roundtrip Works!';
const outDlg = serializeDlgWithTlk(dlg, tlk.entries);
const outTlk = serializeTlkBuffer(tlk.lang, tlk.entries);
fs.writeFileSync({json.dumps(os.path.join(ovr_dir, "jsout.dlg"))}, Buffer.from(outDlg));
fs.writeFileSync({json.dumps(os.path.join(proj_dir, "jsout.tlk"))}, Buffer.from(outTlk));
console.log('JS_CODEC_OK');
"""
            res = subprocess.run(
                ["node", "--input-type=module", "-e", js_test],
                cwd=app_dir,
                capture_output=True,
                text=True,
            )
            assert res.returncode == 0, f"Node test failed:\n{res.stderr}"
            assert "JS_CODEC_OK" in res.stdout

            # Verify Python reads the JS-written binary .dlg & .tlk cleanly!
            js_loaded = load_rich_dialog(
                os.path.join(ovr_dir, "jsout.dlg"),
                tlk_path=os.path.join(proj_dir, "jsout.tlk"),
                override_dir=ovr_dir,
            )
            assert js_loaded["dlg"]["states"][0]["text"] == "JS Roundtrip Works!"
            assert js_loaded["dlg"]["states"][1]["text"] == "Demons in the basement."
        finally:
            httpd.shutdown()
            httpd.server_close()

    print("ALL PYTHON, JS CODEC, AND HTTP API TESTS PASSED!")


if __name__ == "__main__":
    test_python_codec_and_api()
