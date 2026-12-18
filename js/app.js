/**
 * JebTree — Simple, Writer-Friendly Dialog Editor Controller.
 * Works 100% statically on GitHub Pages (with 1-click GitHub slashval/cl loading,
 * File System Access folder open/save, and device file open/download) AND with
 * the optional local Python server (./jebtree).
 */

import { FlowchartCanvas } from "./canvas.js?v=5";
import {
  DEFAULT_GH_BRANCH,
  DEFAULT_GH_OWNER,
  DEFAULT_GH_REPO,
  getSavedRepoConfig,
  getSavedToken,
  listGitHubProjects,
  loadGitHubDialogFile,
  loadGitHubProjectBundle,
  pushDialogToGitHub,
  saveToken,
} from "./github-sync.js?v=5";
import {
  compileDTextClient,
  createBlankDialogModel,
  decompileDlgToD,
  decompilePortableD,
  parseDlgBuffer,
  parseTlkBuffer,
  serializeDlgWithTlk,
  serializeTlkBuffer,
} from "./ie-codec.js?v=5";
import {
  REPLY_H,
  REPLY_W,
  STATE_H,
  STATE_W,
  computeAutoLayout,
  isInternalTarget,
  replyNodeId,
  stateNodeId,
} from "./layout.js?v=5";
import { DialogPlaytester } from "./playtester.js?v=5";

const DRAFT_KEY = "jebtree:drafts:v2";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function escapeHtml(s) {
  return (s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function truncate(s, max) {
  const clean = (s || "").replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1) + "…";
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

class JebTreeApp {
  constructor() {
    this.serverAvailable = false;
    this.serverProjects = [];
    this.activeProject = null; // unified project descriptor (server, github, or folder)
    this.folderHandle = null; // FileSystemDirectoryHandle when opened via showDirectoryPicker
    this.folderProjectMap = new Map(); // id -> { meta, dirHandle, overrideHandle, tlkHandle, dlgs }
    this.localTlk = { lang: 0, entries: [], filename: "" };

    this.pages = [];
    this.activePageId = null;
    this.panelMode = "edit";
    this._loadingEditor = false;
    this._undoTimer = null;
    this._toastTimer = null;

    this.canvas = new FlowchartCanvas($("#canvas-viewport"), {
      onSelect: (si, ri) => this.selectNode(si, ri),
      onFocusEditor: (si, ri) => this.focusTextEditor(si, ri),
      onQuickAddChoice: (si) => this.addChoice(si),
      onQuickAddResponse: (si, ri) => this.createAndLinkResponse(si, ri),
      onConnect: (si, ri, targetIdx) => this.connectChoiceToLine(si, ri, targetIdx),
      onConnectModeChange: (active) => $("#btn-connect")?.classList.toggle("is-active", active),
      onPositionsChanged: (positions) => this.persistPositions(positions),
    });

    this.playtester = new DialogPlaytester($("#playtester-pane"), {
      onStepState: (stateIdx) => {
        const page = this.getActivePage();
        if (page) {
          this.selectNode(stateIdx, -1, { syncPlaytest: false });
          this.canvas.centerOnNode(stateNodeId(stateIdx));
        }
      },
      onOpenExternalDialog: (name) => this.openExternalDialog(name),
    });

    this._bindUI();
    this.boot();
  }

  // -------------------------------------------------------------------------
  // Startup
  // -------------------------------------------------------------------------

  async boot() {
    // 1. Check if running via local Python server (./jebtree)
    try {
      const resp = await fetch("/api/status", { cache: "no-store" });
      if (resp.ok && (resp.headers.get("content-type") || "").includes("application/json")) {
        const data = await resp.json();
        if (data && data.ok) {
          this.serverAvailable = true;
          this.serverProjects = data.projects || [];
          const preferred =
            this.serverProjects.find((p) => p.active && !p.error) ||
            this.serverProjects.find((p) => p.id === "scl" && !p.error) ||
            this.serverProjects.find((p) => !p.error);
          if (preferred) {
            await this.openServerProject(preferred.path, { autoOpen: true });
            return;
          }
        }
      }
    } catch {
      this.serverAvailable = false;
    }

    // 2. Static mode (GitHub Pages): restore previous drafts if present
    const restored = this.restoreDraftsFromStorage();
    if (restored) {
      this.renderAll();
      setTimeout(() => this.canvas.fitToView(), 30);
      return;
    }

    // 3. No draft yet: open directly into the live graph view (try Supernatural repo, fallback to blank scene)
    try {
      await this.loadFromGitHub({ openDefault: true, silent: true });
      if (this.pages.length) return;
    } catch {
      // fallback below
    }

    await this.createNewScene("scene01", "npc");
  }

  toast(msg, isError = false) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle("is-error", Boolean(isError));
    el.hidden = false;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      el.hidden = true;
    }, isError ? 4200 : 2600);
  }

  async api(path, options = {}) {
    const resp = await fetch(path, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data.error) throw new Error(data.error || `Request failed (${resp.status})`);
    return data;
  }

  // -------------------------------------------------------------------------
  // Draft Auto-Save (localStorage so writers never lose edits)
  // -------------------------------------------------------------------------

  saveDraftsToStorage() {
    try {
      if (!this.pages.length) {
        localStorage.removeItem(DRAFT_KEY);
        return;
      }
      const snapshot = {
        activeName: this.getActivePage()?.name || "",
        projectId: this.activeProject?.id || "",
        projectTitle: this.activeProject?.title || "",
        pages: this.pages.map((p) => ({
          name: p.name,
          sourceType: p.sourceType === "project" ? "local" : p.sourceType,
          githubId: p.githubId || this.activeProject?.id || "scl",
          repoPath: p.repoPath || "",
          dlg: p.dlg,
          positions: p.positions,
          dirty: p.dirty,
        })),
      };
      localStorage.setItem(DRAFT_KEY, JSON.stringify(snapshot));
    } catch {
      // ignore quota errors
    }
  }

  restoreDraftsFromStorage() {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (!raw) return false;
      const snap = JSON.parse(raw);
      if (!snap || !Array.isArray(snap.pages) || !snap.pages.length) return false;
      if (snap.projectId && !this.activeProject) {
        this.activeProject = {
          source: "github",
          id: snap.projectId,
          title: snap.projectTitle || snap.projectId,
          dialogs: [],
          scene_plates: [],
          sounds: [],
        };
      }
      for (const sp of snap.pages) {
        const page = this._upsertPage({
          name: sp.name,
          sourceType: sp.sourceType || "local",
          githubId: sp.githubId || snap.projectId || "scl",
          repoPath: sp.repoPath || `projects/${sp.githubId || snap.projectId || "scl"}/override/${sp.name}.dlg`,
          dlg: sp.dlg,
        });
        if (sp.positions) page.positions = sp.positions;
        page.dirty = Boolean(sp.dirty);
      }
      const target = this.pages.find((p) => p.name === snap.activeName) || this.pages[0];
      if (target) this.activePageId = target.id;
      return true;
    } catch {
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // Source 1: Load Live from GitHub (slashval/cl) — Always Latest Commit SHA!
  // -------------------------------------------------------------------------

  async loadFromGitHub({ openDefault = false, projectId = "scl", silent = false } = {}) {
    try {
      if (!silent) this.toast("Loading…");
      const cfg = getSavedRepoConfig();
      const { projects, snap } = await listGitHubProjects({ ...cfg, token: getSavedToken() });
      this.githubProjects = projects;
      const chosen = projects.find((p) => p.id === projectId) || projects[0];
      if (!chosen) throw new Error("No projects found.");

      await this.openGitHubProject(chosen, { autoOpen: openDefault, snap });
      this.renderOpenModal();
    } catch (err) {
      if (!silent) this.toast(`Load failed: ${err.message}`, true);
    }
  }

  async openGitHubProject(projEntry, { autoOpen = false, snap = null } = {}) {
    const cfg = getSavedRepoConfig();
    const bundle = await loadGitHubProjectBundle(projEntry, {
      ...cfg,
      token: getSavedToken(),
      snap,
    });
    this.localTlk = { ...bundle.tlk, filename: "dialog.tlk" };

    this.activeProject = {
      source: "github",
      id: projEntry.id,
      title: projEntry.title,
      author: projEntry.author,
      dialog_view: projEntry.meta?.dialog_view || {},
      githubBaseUrl: bundle.githubBaseUrl,
      headSha: bundle.headSha,
      scenePltRules: bundle.scenePltRules,
      dialogs: bundle.dialogs,
      scene_plates: bundle.plates,
      sounds: [],
    };

    if (autoOpen && bundle.dialogs.length) {
      for (let i = 0; i < Math.min(2, bundle.dialogs.length); i++) {
        await this.openGitHubDialog(bundle.dialogs[i], { activate: i === 0 });
      }
      this.closeAllModals();
      this.toast(`Loaded ${projEntry.title}`);
    }
    this.renderAll();
  }

  async openGitHubDialog(dlgInfo, { activate = true, forceReload = false } = {}) {
    const projId = this.activeProject?.id || "scl";
    const existing = this.pages.find(
      (p) => (p.sourceType === "github" || p.sourceType === "local") && p.name === dlgInfo.name && (p.githubId || projId) === projId
    );
    if (existing && !forceReload) {
      if (activate) this.activatePage(existing.id);
      return existing;
    }
    const cfg = getSavedRepoConfig();
    const dlg = await loadGitHubDialogFile(dlgInfo, {
      ...cfg,
      token: getSavedToken(),
      tlkEntries: this.localTlk.entries,
      scenePltRules: this.activeProject?.scenePltRules || [],
    });
    const page = this._upsertPage({
      existingPage: existing,
      name: dlgInfo.name,
      sourceType: "github",
      githubId: projId,
      repoPath: dlgInfo.repoPath,
      dlg,
    });
    if (activate) {
      this.activatePage(page.id);
      setTimeout(() => this.canvas.fitToView(), 25);
    }
    this.saveDraftsToStorage();
    return page;
  }

  // -------------------------------------------------------------------------
  // Source 2: Local Python Server (./jebtree)
  // -------------------------------------------------------------------------

  async openServerProject(clprojPath, { autoOpen = false } = {}) {
    try {
      const proj = await this.api("/api/project/open", {
        method: "POST",
        body: JSON.stringify({ path: clprojPath }),
      });
      this.activeProject = { ...proj, source: "server" };
      if (autoOpen && proj.dialogs?.length) {
        for (let i = 0; i < Math.min(2, proj.dialogs.length); i++) {
          await this.openServerDialog(proj.dialogs[i].name, { activate: i === 0 });
        }
        this.closeAllModals();
      }
      this.renderAll();
      this.renderOpenModal();
      this.toast(`Opened ${proj.title}`);
    } catch (err) {
      this.toast(err.message, true);
    }
  }

  async openServerDialog(name, { activate = true, forceReload = false } = {}) {
    if (!this.activeProject?.clproj_path) return;
    const clean = name.replace(/\.dlg$/i, "").toLowerCase();
    const existing = this.pages.find(
      (p) => p.sourceType === "server" && p.projectPath === this.activeProject.clproj_path && p.name === clean
    );
    if (existing && !forceReload) {
      if (activate) this.activatePage(existing.id);
      return existing;
    }
    const res = await this.api(
      `/api/dialog/load?project=${encodeURIComponent(this.activeProject.clproj_path)}&name=${encodeURIComponent(clean)}`
    );
    const page = this._upsertPage({
      existingPage: existing,
      name: res.name,
      sourceType: "server",
      projectPath: this.activeProject.clproj_path,
      diskPath: res.path,
      tlkPath: res.tlk_path,
      dlg: res.dlg,
    });
    if (activate) {
      this.activatePage(page.id);
      setTimeout(() => this.canvas.fitToView(), 25);
    }
    return page;
  }

  // -------------------------------------------------------------------------
  // Source 3: Open Project Folder (File System Access API or fallback folder)
  // -------------------------------------------------------------------------

  async openProjectFolder() {
    if (typeof window.showDirectoryPicker === "function") {
      try {
        const rootDir = await window.showDirectoryPicker({ mode: "readwrite" });
        await this._scanDirectoryHandle(rootDir);
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    // Fallback for Safari / Firefox / Mobile browsers
    $("#inp-local-folder").click();
  }

  async _scanDirectoryHandle(rootHandle) {
    this.folderHandle = rootHandle;
    this.folderProjectMap.clear();

    // Check if user picked `cl/`, `cl/projects/`, or `cl/projects/<id>/`
    let projectsDir = rootHandle;
    try {
      projectsDir = await rootHandle.getDirectoryHandle("projects");
    } catch {
      projectsDir = rootHandle;
    }

    const foundProjects = [];
    for await (const [name, handle] of projectsDir.entries()) {
      if (handle.kind === "file" && name.endsWith(".clproj")) {
        try {
          const meta = JSON.parse(await (await handle.getFile()).text());
          const id = meta.id || name.replace(/\.clproj$/i, "");
          const projDir = await projectsDir.getDirectoryHandle(id);
          const ovrDir = await projDir.getDirectoryHandle("override");
          let tlkHandle = null;
          try {
            tlkHandle = await projDir.getFileHandle("dialog.tlk");
          } catch {
            tlkHandle = null;
          }
          const dlgs = [];
          for await (const [fn, fh] of ovrDir.entries()) {
            if (fh.kind === "file" && fn.toLowerCase().endsWith(".dlg")) {
              dlgs.push({ file: fn, name: fn.replace(/\.dlg$/i, "").toLowerCase(), handle: fh });
            }
          }
          dlgs.sort((a, b) => a.name.localeCompare(b.name));
          const entry = { id, file: name, title: meta.title || id, author: meta.author || "", meta, projDir, ovrDir, tlkHandle, dlgs };
          this.folderProjectMap.set(id, entry);
          foundProjects.push(entry);
        } catch {
          // skip incomplete project
        }
      }
    }

    if (foundProjects.length) {
      const preferred = foundProjects.find((p) => p.id === "scl") || foundProjects[0];
      await this.openFolderProject(preferred.id, { autoOpen: true });
      this.renderOpenModal();
      return;
    }

    // Otherwise check if this folder itself has override/*.dlg or *.dlg directly
    let ovrDir = rootHandle;
    try {
      ovrDir = await rootHandle.getDirectoryHandle("override");
    } catch {
      ovrDir = rootHandle;
    }
    let tlkHandle = null;
    try {
      tlkHandle = await rootHandle.getFileHandle("dialog.tlk");
    } catch {
      tlkHandle = null;
    }
    if (tlkHandle) {
      const parsed = parseTlkBuffer(await (await tlkHandle.getFile()).arrayBuffer());
      this.localTlk = { ...parsed, filename: "dialog.tlk" };
    }
    const dlgs = [];
    for await (const [fn, fh] of ovrDir.entries()) {
      if (fh.kind === "file" && fn.toLowerCase().endsWith(".dlg")) {
        dlgs.push({ file: fn, name: fn.replace(/\.dlg$/i, "").toLowerCase(), handle: fh });
      }
    }
    if (!dlgs.length) {
      this.toast("No .clproj or .dlg files found in that folder.", true);
      return;
    }
    const entry = { id: rootHandle.name, file: rootHandle.name, title: rootHandle.name, meta: {}, projDir: rootHandle, ovrDir, tlkHandle, dlgs };
    this.folderProjectMap.set(entry.id, entry);
    await this.openFolderProject(entry.id, { autoOpen: true });
  }

  async openFolderProject(projId, { autoOpen = false } = {}) {
    const entry = this.folderProjectMap.get(projId);
    if (!entry) return;
    if (entry.tlkHandle) {
      const parsed = parseTlkBuffer(await (await entry.tlkHandle.getFile()).arrayBuffer());
      this.localTlk = { ...parsed, filename: "dialog.tlk" };
    }
    this.activeProject = {
      source: "folder",
      id: entry.id,
      title: entry.title,
      author: entry.author,
      dialog_view: entry.meta?.dialog_view || {},
      dialogs: entry.dlgs,
      scene_plates: [],
      sounds: [],
    };
    if (autoOpen && entry.dlgs.length) {
      for (let i = 0; i < Math.min(2, entry.dlgs.length); i++) {
        await this.openFolderDialog(entry.dlgs[i], { activate: i === 0 });
      }
      this.closeAllModals();
      this.toast(`Opened folder "${entry.title}" (saves directly to disk!)`);
    }
    this.renderAll();
  }

  async openFolderDialog(dlgItem, { activate = true, forceReload = false } = {}) {
    const existing = this.pages.find((p) => p.sourceType === "folder" && p.name === dlgItem.name);
    if (existing && !forceReload) {
      if (activate) this.activatePage(existing.id);
      return existing;
    }
    const file = await dlgItem.handle.getFile();
    const dlg = parseDlgBuffer(await file.arrayBuffer(), this.localTlk.entries.length ? this.localTlk.entries : null);
    const page = this._upsertPage({
      existingPage: existing,
      name: dlgItem.name,
      sourceType: "folder",
      fileHandle: dlgItem.handle,
      folderProjectId: this.activeProject?.id,
      dlg,
    });
    if (activate) {
      this.activatePage(page.id);
      setTimeout(() => this.canvas.fitToView(), 25);
    }
    return page;
  }

  // -------------------------------------------------------------------------
  // Source 4: Standard Device File Picker (.dlg, dialog.tlk, .d, .clproj)
  // -------------------------------------------------------------------------

  async handleLocalFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;

    const clproj = files.find((f) => f.name.toLowerCase().endsWith(".clproj"));
    if (clproj) {
      try {
        const meta = JSON.parse(await clproj.text());
        this.activeProject = {
          source: "local",
          id: meta.id || clproj.name.replace(/\.clproj$/i, ""),
          title: meta.title || clproj.name,
          dialog_view: meta.dialog_view || {},
          dialogs: [],
          scene_plates: [],
          sounds: [],
        };
      } catch {
        // ignore bad json
      }
    }

    const tlkFile = files.find((f) => f.name.toLowerCase().endsWith(".tlk"));
    if (tlkFile) {
      try {
        const parsed = parseTlkBuffer(await tlkFile.arrayBuffer());
        this.localTlk = { ...parsed, filename: tlkFile.name };
      } catch (err) {
        this.toast(`Could not read ${tlkFile.name}: ${err.message}`, true);
      }
    }

    const dlgFiles = files.filter((f) => f.name.toLowerCase().endsWith(".dlg"));
    const dFiles = files.filter((f) => f.name.toLowerCase().endsWith(".d"));

    let opened = 0;
    for (const f of dlgFiles) {
      try {
        const dlg = parseDlgBuffer(await f.arrayBuffer(), this.localTlk.entries.length ? this.localTlk.entries : null);
        const page = this._upsertPage({
          name: f.name.replace(/\.dlg$/i, "").toLowerCase(),
          sourceType: "local",
          dlg,
        });
        if (opened === 0) this.activatePage(page.id);
        opened++;
      } catch (err) {
        this.toast(`Could not read ${f.name}: ${err.message}`, true);
      }
    }

    for (const f of dFiles) {
      try {
        const txt = await f.text();
        const stem = f.name.replace(/\.d$/i, "").toLowerCase();
        const dlg = compileDTextClient(txt, this.localTlk.entries, stem.toUpperCase());
        const page = this._upsertPage({ name: stem, sourceType: "local", dlg });
        if (opened === 0) this.activatePage(page.id);
        opened++;
      } catch (err) {
        this.toast(`Could not parse ${f.name}: ${err.message}`, true);
      }
    }

    if (opened > 0) {
      this.closeAllModals();
      this.saveDraftsToStorage();
      setTimeout(() => this.canvas.fitToView(), 25);
      this.toast(`Opened ${opened} scene(s)`);
    } else if (tlkFile || clproj) {
      this.toast("Project metadata loaded — now choose a .dlg file to edit");
    }
  }

  // -------------------------------------------------------------------------
  // Page Management
  // -------------------------------------------------------------------------

  _upsertPage({ existingPage, name, sourceType, projectPath, diskPath, tlkPath, githubId, repoPath, fileHandle, folderProjectId, dlg }) {
    const clean = (name || "scene").replace(/\.dlg$/i, "").toLowerCase();
    const positions = computeAutoLayout(dlg, clean);
    if (existingPage) {
      existingPage.dlg = dlg;
      existingPage.positions = positions;
      existingPage.dirty = false;
      existingPage.undoStack = [];
      existingPage.redoStack = [];
      if (repoPath) existingPage.repoPath = repoPath;
      if (githubId) existingPage.githubId = githubId;
      if (existingPage.selected.state >= dlg.states.length) existingPage.selected = { state: 0, reply: -1 };
      return existingPage;
    }
    const page = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: clean,
      sourceType,
      projectPath: projectPath || "",
      diskPath: diskPath || "",
      tlkPath: tlkPath || "",
      githubId: githubId || "",
      repoPath: repoPath || "",
      fileHandle: fileHandle || null,
      folderProjectId: folderProjectId || "",
      dlg,
      positions,
      selected: { state: 0, reply: -1 },
      dirty: false,
      undoStack: [],
      redoStack: [],
    };
    this.pages.push(page);
    return page;
  }

  getActivePage() {
    return this.pages.find((p) => p.id === this.activePageId) || null;
  }

  activatePage(pageId) {
    this.activePageId = pageId;
    const page = this.getActivePage();
    if (page) {
      this.playtester.setContext({ dlg: page.dlg, ownerName: page.name, project: this.activeProject });
      this.playtester.jumpToState(Math.max(0, page.selected.state));
    }
    this.renderAll();
  }

  closePage(pageId) {
    const idx = this.pages.findIndex((p) => p.id === pageId);
    if (idx < 0) return;
    const p = this.pages[idx];
    if (p.dirty && !confirm(`Close "${p.name}" without saving?`)) return;
    this.pages.splice(idx, 1);
    if (this.activePageId === pageId) {
      this.activePageId = this.pages[Math.max(0, idx - 1)]?.id || null;
    }
    this.saveDraftsToStorage();
    this.renderAll();
  }

  async openExternalDialog(dlgName) {
    const clean = (dlgName || "").replace(/\.dlg$/i, "").trim().toLowerCase();
    if (!clean) return;
    const openMatch = this.pages.find((p) => p.name === clean);
    if (openMatch) {
      this.activatePage(openMatch.id);
      return;
    }
    if (this.activeProject?.source === "server") {
      await this.openServerDialog(clean, { activate: true });
    } else if (this.activeProject?.source === "github") {
      const d = (this.activeProject.dialogs || []).find((x) => x.name === clean);
      if (d) await this.openGitHubDialog(d, { activate: true });
    } else if (this.activeProject?.source === "folder") {
      const d = (this.activeProject.dialogs || []).find((x) => x.name === clean);
      if (d) await this.openFolderDialog(d, { activate: true });
    }
  }

  // -------------------------------------------------------------------------
  // Save, Reload, Create New Scene
  // -------------------------------------------------------------------------

  async saveActiveScene() {
    const page = this.getActivePage();
    if (!page) return;

    // 1. Local Python server direct save
    if (this.serverAvailable && page.sourceType === "server") {
      try {
        const res = await this.api("/api/dialog/save", {
          method: "POST",
          body: JSON.stringify({ project: page.projectPath, name: page.name, dlg: page.dlg }),
        });
        if (res.loaded) page.dlg = res.loaded.dlg;
        page.dirty = false;
        this.renderAll();
        this.toast(`Saved ${page.name}.dlg to project!`);
        return;
      } catch (err) {
        this.toast(`Save failed: ${err.message}`, true);
        return;
      }
    }

    // 2. Chromium File System Access API direct disk save (right from GitHub Pages!)
    if (page.sourceType === "folder" && page.folderProjectId && this.folderProjectMap.has(page.folderProjectId)) {
      try {
        const entry = this.folderProjectMap.get(page.folderProjectId);
        const tlkEntries = clone(this.localTlk.entries);
        const dlgBuf = serializeDlgWithTlk(clone(page.dlg), tlkEntries);
        this.localTlk.entries = tlkEntries;

        const dlgHandle = await entry.ovrDir.getFileHandle(`${page.name}.dlg`, { create: true });
        const dw = await dlgHandle.createWritable();
        await dw.write(dlgBuf);
        await dw.close();

        const tlkHandle = await entry.projDir.getFileHandle("dialog.tlk", { create: true });
        const tw = await tlkHandle.createWritable();
        await tw.write(serializeTlkBuffer(this.localTlk.lang, tlkEntries));
        await tw.close();

        try {
          const srcDir = await entry.ovrDir.getDirectoryHandle("source", { create: true });
          const dHandle = await srcDir.getFileHandle(`${page.name}.d`, { create: true });
          const dWritable = await dHandle.createWritable();
          await dWritable.write(decompileDlgToD(page.dlg, page.name));
          await dWritable.close();
        } catch {
          // source/ optional
        }

        page.dirty = false;
        this.saveDraftsToStorage();
        this.renderAll();
        this.toast(`Saved ${page.name}.dlg & dialog.tlk straight to folder!`);
        return;
      } catch (err) {
        this.toast(`Direct folder save failed: ${err.message}`, true);
      }
    }

    // 3. Static browser / Mobile: open Save / Push to GitHub modal
    this.saveDraftsToStorage();
    this._prepareSaveModal(page);
    this.openModal("#modal-save");
  }

  _prepareSaveModal(page) {
    const cfg = getSavedRepoConfig();
    const projId = page.githubId || this.activeProject?.id || "scl";
    $("#gh-target-label").textContent = `${cfg.owner}/${cfg.repo} · ${projId}`;
    $("#inp-commit-msg").value = "";
    $("#inp-commit-msg").placeholder = `Update ${page.name}.dlg`;
    const tok = getSavedToken();
    const st = $("#gh-token-status");
    const tokDetails = $("#gh-token-details");
    const tokInput = $("#inp-gh-token");
    if (tokInput) tokInput.value = tok ? "••••••••••••••••" : "";
    if (st) {
      st.textContent = tok ? "Connected ✓" : "Token needed";
      st.classList.toggle("is-ok", Boolean(tok));
    }
    if (tokDetails) tokDetails.open = !tok;
  }

  async ensureFreshTlkForExport(page) {
    if (this.localTlk.entries.length) return;
    try {
      const cfg = getSavedRepoConfig();
      const projId = page?.githubId || this.activeProject?.id || "scl";
      const bundle = await loadGitHubProjectBundle({ id: projId, title: projId }, { ...cfg, token: getSavedToken() });
      if (bundle.tlk?.entries?.length) {
        this.localTlk = { ...bundle.tlk, filename: "dialog.tlk" };
      }
    } catch {
      // proceed with whatever localTlk we have
    }
  }

  async pushActiveSceneToGitHub() {
    const page = this.getActivePage();
    if (!page) return;
    const token = getSavedToken();
    if (!token) {
      $("#gh-token-details").open = true;
      $("#inp-gh-token").focus();
      this.toast("Paste your GitHub token and tap Save", true);
      return;
    }

    const btn = $("#btn-push-github");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Pushing…";
    }
    try {
      const cfg = getSavedRepoConfig();
      const projectId = page.githubId || this.activeProject?.id || "scl";
      const res = await pushDialogToGitHub({
        ...cfg,
        token,
        projectId,
        dlgName: page.name,
        dlgData: page.dlg,
        commitMessage: $("#inp-commit-msg").value,
      });

      this.localTlk = { lang: res.tlkLang, entries: res.tlkEntries, filename: "dialog.tlk" };
      page.dlg = res.dlgData;
      page.sourceType = "github";
      page.githubId = projectId;
      page.repoPath = `projects/${projectId}/override/${page.name}.dlg`;
      page.dirty = false;
      this.saveDraftsToStorage();
      this.renderAll();
      this.closeAllModals();
      this.toast(`Pushed ${page.name}.dlg to GitHub!`);
    } catch (err) {
      this.toast(err.message, true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Push to GitHub";
      }
    }
  }

  async reloadActiveScene() {
    const page = this.getActivePage();
    if (!page) return;
    if (page.dirty && !confirm(`Discard unsaved changes in "${page.name}" and reload latest?`)) return;

    try {
      if (this.serverAvailable && page.sourceType === "server") {
        await this.openServerDialog(page.name, { activate: true, forceReload: true });
        this.toast(`Reloaded ${page.name}.dlg`);
      } else if (page.sourceType === "folder" && page.fileHandle) {
        await this.openFolderDialog({ name: page.name, handle: page.fileHandle }, { activate: true, forceReload: true });
        this.toast(`Reloaded ${page.name}.dlg`);
      } else {
        // Pull fresh HEAD commit from GitHub (updates dialog.tlk + .dlg!)
        this.toast("Loading latest from GitHub…");
        const cfg = getSavedRepoConfig();
        const projId = page.githubId || this.activeProject?.id || "scl";
        const bundle = await loadGitHubProjectBundle(
          { id: projId, title: this.activeProject?.title || projId, meta: {} },
          { ...cfg, token: getSavedToken() }
        );
        this.localTlk = { ...bundle.tlk, filename: "dialog.tlk" };
        if (this.activeProject) {
          this.activeProject.dialogs = bundle.dialogs;
          this.activeProject.headSha = bundle.headSha;
          this.activeProject.scenePltRules = bundle.scenePltRules;
        }
        const match = bundle.dialogs.find((d) => d.name === page.name);
        if (!match) {
          this.toast(`${page.name}.dlg is not on GitHub yet — push it first.`, true);
          return;
        }
        await this.openGitHubDialog(match, { activate: true, forceReload: true });
        this.toast(`Loaded latest ${page.name}.dlg`);
      }
    } catch (err) {
      this.toast(`Reload failed: ${err.message}`, true);
    }
  }

  async createNewScene(name, template) {
    const stem = (name || "").replace(/\.dlg$/i, "").trim().toLowerCase();
    if (!/^[a-z0-9_]{1,8}$/.test(stem)) {
      this.toast("Use 1–8 letters, numbers, or underscores for the scene name.", true);
      return false;
    }

    if (this.serverAvailable && this.activeProject?.source === "server") {
      try {
        const res = await this.api("/api/dialog/new", {
          method: "POST",
          body: JSON.stringify({ project: this.activeProject.clproj_path, name: stem, template }),
        });
        if (res.dialogs) this.activeProject.dialogs = res.dialogs;
        const page = this._upsertPage({
          name: res.loaded.name,
          sourceType: "server",
          projectPath: this.activeProject.clproj_path,
          diskPath: res.loaded.path,
          tlkPath: res.loaded.tlk_path,
          dlg: res.loaded.dlg,
        });
        this.activatePage(page.id);
        setTimeout(() => this.canvas.fitToView(), 25);
        this.toast(`Created ${stem}.dlg`);
        return true;
      } catch (err) {
        this.toast(err.message, true);
        return false;
      }
    }

    const dlg = createBlankDialogModel(stem, template);
    const isFolder = this.activeProject?.source === "folder" && this.folderProjectMap.has(this.activeProject.id);
    const page = this._upsertPage({
      name: stem,
      sourceType: isFolder ? "folder" : "local",
      folderProjectId: isFolder ? this.activeProject.id : "",
      dlg,
    });
    page.dirty = true;
    this.activatePage(page.id);
    this.saveDraftsToStorage();
    setTimeout(() => this.canvas.fitToView(), 25);
    this.toast(`Created new scene "${stem}"`);
    return true;
  }

  // -------------------------------------------------------------------------
  // Simple, Confident Editing Operations
  // -------------------------------------------------------------------------

  pushUndo(page) {
    if (!page) return;
    page.undoStack.push({ dlg: clone(page.dlg), positions: clone(page.positions), selected: clone(page.selected) });
    if (page.undoStack.length > 50) page.undoStack.shift();
    page.redoStack = [];
    this._updateUndoButtons();
  }

  undo() {
    const page = this.getActivePage();
    if (!page || !page.undoStack.length) return;
    page.redoStack.push({ dlg: clone(page.dlg), positions: clone(page.positions), selected: clone(page.selected) });
    const prev = page.undoStack.pop();
    page.dlg = prev.dlg;
    page.positions = prev.positions;
    page.selected = prev.selected;
    page.dirty = true;
    this.saveDraftsToStorage();
    this.renderAll();
  }

  redo() {
    const page = this.getActivePage();
    if (!page || !page.redoStack.length) return;
    page.undoStack.push({ dlg: clone(page.dlg), positions: clone(page.positions), selected: clone(page.selected) });
    const next = page.redoStack.pop();
    page.dlg = next.dlg;
    page.positions = next.positions;
    page.selected = next.selected;
    page.dirty = true;
    this.saveDraftsToStorage();
    this.renderAll();
  }

  selectNode(si, ri = -1, { syncPlaytest = true } = {}) {
    const page = this.getActivePage();
    if (!page || si < 0 || si >= page.dlg.states.length) return;
    const st = page.dlg.states[si];
    const safeRi = ri >= 0 && ri < (st.transitions || []).length ? ri : -1;
    page.selected = { state: si, reply: safeRi };
    this.renderCanvas();
    this.renderEditor();
    if (syncPlaytest && safeRi < 0) this.playtester.jumpToState(si);
  }

  focusTextEditor(si, ri) {
    this.selectNode(si, ri);
    this.setPanelMode("edit");
    this.setMobileSheet(true);
    setTimeout(() => {
      const ta = $("#inp-text");
      if (ta) {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
    }, 50);
  }

  addCharacterLine() {
    const page = this.getActivePage();
    if (!page) {
      this.createNewScene("scene01", "blank");
      return;
    }
    this.pushUndo(page);
    const newIdx = page.dlg.states.length;
    page.dlg.states.push({
      index: newIdx,
      strref: null,
      text: "",
      sound: "",
      scene_plate: "",
      condition: "",
      transitions: [
        { text: "Continue", text_ref: null, journal_text: "", journal_ref: null, condition: "", action: "", exit: true, next_dlg: "", next_state: 0 },
      ],
    });
    const auto = computeAutoLayout(page.dlg, page.name);
    page.positions[stateNodeId(newIdx)] = auto[stateNodeId(newIdx)];
    page.positions[replyNodeId(newIdx, 0)] = auto[replyNodeId(newIdx, 0)];
    page.selected = { state: newIdx, reply: -1 };
    page.dirty = true;
    this.saveDraftsToStorage();
    this.renderAll();
    this.canvas.centerOnNode(stateNodeId(newIdx));
    this.focusTextEditor(newIdx, -1);
  }

  addChoice(stateIdx = null) {
    const page = this.getActivePage();
    if (!page) return;
    const si = stateIdx !== null ? stateIdx : page.selected.state;
    if (si < 0 || si >= page.dlg.states.length) return;

    this.pushUndo(page);
    const st = page.dlg.states[si];
    if (!st.transitions) st.transitions = [];
    const ri = st.transitions.length;
    st.transitions.push({
      text: "",
      text_ref: null,
      journal_text: "",
      journal_ref: null,
      condition: "",
      action: "",
      exit: true,
      next_dlg: "",
      next_state: 0,
    });

    const sPos = page.positions[stateNodeId(si)] || { x: 100, y: 100, w: STATE_W, h: STATE_H };
    const offsetX = (ri - (st.transitions.length - 1) / 2) * (REPLY_W + 32);
    page.positions[replyNodeId(si, ri)] = {
      x: Math.round(sPos.x + (STATE_W - REPLY_W) / 2 + offsetX),
      y: Math.round(sPos.y + STATE_H + 72),
      w: REPLY_W,
      h: REPLY_H,
    };
    page.selected = { state: si, reply: ri };
    page.dirty = true;
    this.saveDraftsToStorage();
    this.renderAll();
    this.focusTextEditor(si, ri);
  }

  createAndLinkResponse(si, ri) {
    const page = this.getActivePage();
    const tr = page?.dlg?.states?.[si]?.transitions?.[ri];
    if (!tr) return;

    this.pushUndo(page);
    const newIdx = page.dlg.states.length;
    page.dlg.states.push({
      index: newIdx,
      strref: null,
      text: "",
      sound: "",
      scene_plate: "",
      condition: "",
      transitions: [
        { text: "Goodbye.", text_ref: null, journal_text: "", journal_ref: null, condition: "", action: "", exit: true, next_dlg: "", next_state: 0 },
      ],
    });
    tr.exit = false;
    tr.next_dlg = page.name.toUpperCase();
    tr.next_state = newIdx;

    const rPos = page.positions[replyNodeId(si, ri)] || { x: 140, y: 240, w: REPLY_W, h: REPLY_H };
    const nx = Math.round(rPos.x + (rPos.w - STATE_W) / 2);
    const ny = Math.round(rPos.y + rPos.h + 80);
    page.positions[stateNodeId(newIdx)] = { x: nx, y: ny, w: STATE_W, h: STATE_H };
    page.positions[replyNodeId(newIdx, 0)] = {
      x: Math.round(nx + (STATE_W - REPLY_W) / 2),
      y: Math.round(ny + STATE_H + 72),
      w: REPLY_W,
      h: REPLY_H,
    };

    page.selected = { state: newIdx, reply: -1 };
    page.dirty = true;
    this.saveDraftsToStorage();
    this.renderAll();
    this.canvas.centerOnNode(stateNodeId(newIdx));
    this.focusTextEditor(newIdx, -1);
  }

  connectChoiceToLine(si, ri, targetIdx) {
    const page = this.getActivePage();
    const tr = page?.dlg?.states?.[si]?.transitions?.[ri];
    if (!tr) return;
    this.pushUndo(page);
    tr.exit = false;
    tr.next_dlg = page.name.toUpperCase();
    tr.next_state = targetIdx;
    page.selected = { state: si, reply: ri };
    page.dirty = true;
    this.saveDraftsToStorage();
    this.renderAll();
    this.toast(`Connected Choice ${ri + 1} → Line ${targetIdx + 1}`);
  }

  deleteSelectedNode() {
    const page = this.getActivePage();
    if (!page) return;
    const { state: si, reply: ri } = page.selected;
    if (si < 0 || si >= page.dlg.states.length) return;

    if (ri < 0) {
      if (page.dlg.states.length <= 1) {
        this.toast("A scene needs at least 1 Character Line.", true);
        return;
      }
      this.pushUndo(page);
      page.dlg.states.splice(si, 1);
      for (const st of page.dlg.states) {
        for (const tr of st.transitions || []) {
          if (isInternalTarget(tr, page.name)) {
            if (tr.next_state === si) {
              tr.exit = true;
              tr.next_dlg = "";
              tr.next_state = 0;
            } else if (tr.next_state > si) {
              tr.next_state -= 1;
            }
          }
        }
      }
      page.dlg.states.forEach((s, i) => (s.index = i));
      page.positions = computeAutoLayout(page.dlg, page.name);
      page.selected = { state: Math.max(0, si - 1), reply: -1 };
    } else {
      this.pushUndo(page);
      page.dlg.states[si].transitions.splice(ri, 1);
      page.positions = computeAutoLayout(page.dlg, page.name);
      page.selected = { state: si, reply: -1 };
    }
    page.dirty = true;
    this.saveDraftsToStorage();
    this.renderAll();
  }

  duplicateSelectedNode() {
    const page = this.getActivePage();
    if (!page) return;
    const { state: si, reply: ri } = page.selected;
    this.pushUndo(page);
    if (ri < 0) {
      const copy = clone(page.dlg.states[si]);
      const idx = page.dlg.states.length;
      copy.index = idx;
      page.dlg.states.push(copy);
      page.positions = computeAutoLayout(page.dlg, page.name);
      page.selected = { state: idx, reply: -1 };
    } else {
      const trans = page.dlg.states[si].transitions;
      trans.splice(ri + 1, 0, clone(trans[ri]));
      page.positions = computeAutoLayout(page.dlg, page.name);
      page.selected = { state: si, reply: ri + 1 };
    }
    page.dirty = true;
    this.saveDraftsToStorage();
    this.renderAll();
  }

  moveSelectedNode(delta) {
    const page = this.getActivePage();
    if (!page) return;
    const { state: si, reply: ri } = page.selected;
    if (ri < 0) {
      const target = si + delta;
      if (target < 0 || target >= page.dlg.states.length) return;
      this.pushUndo(page);
      const arr = page.dlg.states;
      [arr[si], arr[target]] = [arr[target], arr[si]];
      arr.forEach((s, i) => (s.index = i));
      for (const st of arr) {
        for (const tr of st.transitions || []) {
          if (isInternalTarget(tr, page.name)) {
            if (tr.next_state === si) tr.next_state = target;
            else if (tr.next_state === target) tr.next_state = si;
          }
        }
      }
      page.positions = computeAutoLayout(page.dlg, page.name);
      page.selected = { state: target, reply: -1 };
    } else {
      const trans = page.dlg.states[si].transitions;
      const target = ri + delta;
      if (target < 0 || target >= trans.length) return;
      this.pushUndo(page);
      [trans[ri], trans[target]] = [trans[target], trans[ri]];
      page.positions = computeAutoLayout(page.dlg, page.name);
      page.selected = { state: si, reply: target };
    }
    page.dirty = true;
    this.saveDraftsToStorage();
    this.renderAll();
  }

  tidyLayout() {
    const page = this.getActivePage();
    if (!page) return;
    page.positions = computeAutoLayout(page.dlg, page.name);
    this.saveDraftsToStorage();
    this.renderCanvas();
    this.canvas.fitToView();
  }

  persistPositions(positions) {
    const page = this.getActivePage();
    if (!page) return;
    page.positions = positions;
    this.saveDraftsToStorage();
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  renderAll() {
    const page = this.getActivePage();
    const hasPage = Boolean(page);
    $("#project-badge").textContent = this.activeProject
      ? this.activeProject.title
      : page
        ? page.name
        : "JebTree";

    $("#btn-save").disabled = !hasPage;
    $("#btn-reload").disabled = !hasPage;
    $("#btn-test").disabled = !hasPage;

    this._updateDatalists();
    this.renderPagesBar();
    this.renderCanvas();
    this.renderEditor();
    this.renderPlaytester();
    this._updateUndoButtons();
  }

  _updateDatalists() {
    const names = new Set((this.activeProject?.dialogs || []).map((d) => d.name.toUpperCase()));
    this.pages.forEach((p) => names.add(p.name.toUpperCase()));
    $("#dl-dialogs").innerHTML = [...names].sort().map((n) => `<option value="${escapeHtml(n)}"></option>`).join("");
    $("#dl-plates").innerHTML = (this.activeProject?.scene_plates || []).map((n) => `<option value="${escapeHtml(n)}"></option>`).join("");
    $("#dl-sounds").innerHTML = (this.activeProject?.sounds || []).map((n) => `<option value="${escapeHtml(n)}"></option>`).join("");
  }

  renderPagesBar() {
    const list = $("#pages-list");
    if (!list) return;
    if (!this.pages.length) {
      list.innerHTML = "";
      return;
    }
    list.innerHTML = this.pages
      .map((p) => {
        const active = p.id === this.activePageId ? "is-active" : "";
        const dot = p.dirty ? `<span class="dirty-dot" title="Unsaved">●</span>` : "";
        return `
          <div class="page-tab ${active}" data-page-id="${p.id}">
            <span class="page-tab-name">${escapeHtml(p.name)}</span>
            ${dot}
            <button type="button" class="page-tab-x" data-close-page="${p.id}" aria-label="Close ${escapeHtml(p.name)}">×</button>
          </div>
        `;
      })
      .join("");
  }

  renderCanvas() {
    const page = this.getActivePage();
    if (!page) {
      this.canvas.setData({ dlg: null, ownerName: "", positions: {}, selected: { state: -1, reply: -1 } });
      return;
    }
    this.canvas.setData({ dlg: page.dlg, ownerName: page.name, positions: page.positions, selected: page.selected });
  }

  renderEditor() {
    const page = this.getActivePage();
    this._loadingEditor = true;

    const title = $("#editor-title");
    const backBtn = $("#btn-back-parent");
    const delBtn = $("#btn-delete-node");
    const lblText = $("#lbl-text");
    const txt = $("#inp-text");

    if (!page || !page.dlg.states.length) {
      title.textContent = "Write";
      backBtn.hidden = true;
      delBtn.hidden = true;
      txt.value = "";
      txt.disabled = true;
      $("#section-choices").hidden = true;
      $("#section-next").hidden = true;
      $("#advanced-details").hidden = true;
      this._loadingEditor = false;
      return;
    }

    txt.disabled = false;
    delBtn.hidden = false;
    $("#advanced-details").hidden = false;

    const { state: si, reply: ri } = page.selected;
    const st = page.dlg.states[si] || page.dlg.states[0];
    const isChoice = ri >= 0 && st.transitions && st.transitions[ri];

    $("#inp-dlg-plate").value = page.dlg.scene_plate || "";

    if (!isChoice) {
      backBtn.hidden = true;
      title.textContent = `Line ${si + 1}`;
      lblText.textContent = "Character";
      txt.placeholder = "Write dialogue…";
      txt.value = st.text || "";

      $("#section-choices").hidden = false;
      $("#section-next").hidden = true;
      const choices = st.transitions || [];
      $("#inline-choices-list").innerHTML = choices.length
        ? choices
            .map((tr, idx) => {
              const label = truncate(tr.text, 44) || "(Continue)";
              const dest = tr.exit
                ? "End"
                : !isInternalTarget(tr, page.name)
                  ? tr.next_dlg
                  : `→ Line ${(Number.parseInt(tr.next_state, 10) || 0) + 1}`;
              return `
                <button type="button" class="choice-row" data-jump-choice="${idx}">
                  <span class="choice-row-text">${escapeHtml(label)}</span>
                  <span class="choice-row-dest ${tr.exit ? "is-end" : ""}">${escapeHtml(dest)}</span>
                </button>
              `;
            })
            .join("")
        : `<div class="empty-inline">None</div>`;

      $("#inp-condition").value = st.condition || "";
      $("#inp-sound").value = st.sound || "";
      $("#inp-state-plate").value = st.scene_plate || "";
      $("#adv-action").hidden = true;
      $("#adv-journal").hidden = true;
      $("#adv-extern").hidden = true;
      $("#adv-state-media").hidden = false;
    } else {
      const tr = st.transitions[ri];
      backBtn.hidden = false;
      backBtn.textContent = `← Line ${si + 1}`;
      title.textContent = `Choice ${ri + 1}`;
      lblText.textContent = "Player";
      txt.placeholder = "Write reply…";
      txt.value = tr.text || "";

      $("#section-choices").hidden = true;
      $("#section-next").hidden = false;

      const isExit = Boolean(tr.exit);
      $("#seg-goto").classList.toggle("is-active", !isExit);
      $("#seg-exit").classList.toggle("is-active", isExit);
      $("#goto-picker-wrap").hidden = isExit;

      const sel = $("#inp-next-line");
      sel.innerHTML = page.dlg.states
        .map((s, idx) => `<option value="${idx}">Line ${idx + 1}: ${escapeHtml(truncate(s.text, 34) || "(empty)")}</option>`)
        .join("");
      sel.value = String(tr.next_state ?? 0);

      // Advanced fields for Reply
      $("#inp-condition").value = tr.condition || "";
      $("#inp-action").value = tr.action || "";
      $("#inp-journal").value = tr.journal_text || "";
      $("#inp-next-dlg").value = tr.next_dlg || "";
      $("#adv-action").hidden = false;
      $("#adv-journal").hidden = false;
      $("#adv-extern").hidden = false;
      $("#adv-state-media").hidden = true;
    }

    this._loadingEditor = false;
  }

  renderPlaytester() {
    const page = this.getActivePage();
    this.playtester.setContext({
      dlg: page ? page.dlg : null,
      ownerName: page ? page.name : "",
      project: this.activeProject,
    });
  }

  _updateUndoButtons() {
    const page = this.getActivePage();
    $("#btn-undo").disabled = !(page && page.undoStack.length);
    $("#btn-redo").disabled = !(page && page.redoStack.length);
  }

  _commitEditorField(immediateUndo = false) {
    if (this._loadingEditor) return;
    const page = this.getActivePage();
    if (!page) return;
    const { state: si, reply: ri } = page.selected;
    const st = page.dlg.states[si];
    if (!st) return;

    if (immediateUndo) {
      this.pushUndo(page);
    } else if (!this._undoTimer) {
      this.pushUndo(page);
      this._undoTimer = setTimeout(() => (this._undoTimer = null), 800);
    }

    page.dlg.scene_plate = $("#inp-dlg-plate").value.trim().slice(0, 8);

    if (ri < 0) {
      st.text = $("#inp-text").value;
      st.condition = $("#inp-condition").value;
      st.sound = $("#inp-sound").value.trim().toUpperCase().slice(0, 8);
      st.scene_plate = $("#inp-state-plate").value.trim().slice(0, 8);
    } else {
      const tr = st.transitions[ri];
      if (!tr) return;
      tr.text = $("#inp-text").value;
      tr.condition = $("#inp-condition").value;
      tr.action = $("#inp-action").value;
      tr.journal_text = $("#inp-journal").value;
      tr.next_dlg = $("#inp-next-dlg").value.trim().toUpperCase().slice(0, 8);
      tr.next_state = Number.parseInt($("#inp-next-line").value, 10) || 0;
    }

    page.dirty = true;
    this.saveDraftsToStorage();
    this.renderPagesBar();
    this.renderCanvas();
    this.renderPlaytester();
  }

  // -------------------------------------------------------------------------
  // Modals & Mobile Sheet
  // -------------------------------------------------------------------------

  setPanelMode(mode) {
    this.panelMode = mode;
    $$(".mode-tab").forEach((t) => t.classList.toggle("is-active", t.dataset.mode === mode));
    $$(".mode-pane").forEach((p) => p.classList.toggle("is-active", p.dataset.pane === mode));
    if (mode === "test") this.renderPlaytester();
  }

  setMobileSheet(open) {
    $("#writer-panel").dataset.open = open ? "true" : "false";
  }

  openModal(id) {
    this.closeAllModals();
    const el = $(id);
    if (el) el.hidden = false;
  }

  closeAllModals() {
    $$(".modal-backdrop").forEach((m) => (m.hidden = true));
  }

  renderOpenModal() {
    const projSec = $("#projects-section");
    const projList = $("#projects-list");
    const dlgSec = $("#dialogs-section");
    const dlgList = $("#dialogs-list");

    const allProjects =
      this.serverAvailable && this.serverProjects.length
        ? this.serverProjects.map((p) => ({ ...p, source: "server" }))
        : this.githubProjects?.length
          ? this.githubProjects
          : this.folderProjectMap.size
            ? [...this.folderProjectMap.values()].map((p) => ({ ...p, source: "folder" }))
            : [];

    if (allProjects.length) {
      projSec.hidden = false;
      projList.innerHTML = allProjects
        .map((p) => {
          const isCur = this.activeProject && this.activeProject.id === p.id;
          return `
            <button type="button" class="simple-row ${isCur ? "is-selected" : ""}" data-pick-proj-src="${p.source}" data-pick-proj-id="${escapeHtml(p.path || p.id)}">
              <span><strong>${escapeHtml(p.title)}</strong> <small class="hint">${escapeHtml(p.file || "")}</small></span>
              <span class="row-cta">${isCur ? "Opened" : "Open"}</span>
            </button>
          `;
        })
        .join("");
    } else {
      projSec.hidden = true;
    }

    if (this.activeProject?.dialogs?.length) {
      dlgSec.hidden = false;
      $("#dialogs-section-title").textContent = `Scenes in ${this.activeProject.title}`;
      dlgList.innerHTML = this.activeProject.dialogs
        .map(
          (d) => `
          <button type="button" class="simple-row" data-pick-dlg="${escapeHtml(d.name)}">
            <span><strong>${escapeHtml(d.file || `${d.name}.dlg`)}</strong></span>
            <span class="row-cta">Open</span>
          </button>
        `
        )
        .join("");
    } else {
      dlgSec.hidden = true;
    }
  }

  // -------------------------------------------------------------------------
  // Event Wiring
  // -------------------------------------------------------------------------

  _bindUI() {
    // Open buttons
    $("#btn-open")?.addEventListener("click", () => {
      this.renderOpenModal();
      this.openModal("#modal-open");
    });
    $("#btn-open-modal")?.addEventListener("click", () => {
      this.renderOpenModal();
      this.openModal("#modal-open");
    });
    $("#btn-src-github")?.addEventListener("click", () => this.loadFromGitHub({ openDefault: false }));
    $("#btn-src-folder")?.addEventListener("click", () => this.openProjectFolder());
    $("#btn-src-files")?.addEventListener("click", () => $("#inp-local-files").click());
    $("#inp-local-files")?.addEventListener("change", (e) => this.handleLocalFiles(e.target.files));
    $("#inp-local-folder")?.addEventListener("change", (e) => this.handleLocalFiles(e.target.files));

    // New Scene
    const openNewModal = () => {
      $("#inp-new-name").value = "";
      this.openModal("#modal-new");
      setTimeout(() => $("#inp-new-name").focus(), 40);
    };
    $("#btn-new-scene")?.addEventListener("click", openNewModal);
    $("#form-new")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (await this.createNewScene($("#inp-new-name").value, $("#inp-new-template").value)) {
        this.closeAllModals();
      }
    });

    // Topbar & Mobile Dock actions
    $("#btn-undo")?.addEventListener("click", () => this.undo());
    $("#btn-redo")?.addEventListener("click", () => this.redo());
    $("#btn-save")?.addEventListener("click", () => this.saveActiveScene());
    $("#btn-mobile-save")?.addEventListener("click", () => this.saveActiveScene());
    $("#btn-reload")?.addEventListener("click", () => this.reloadActiveScene());
    $("#btn-mobile-reload")?.addEventListener("click", () => this.reloadActiveScene());

    $("#btn-test")?.addEventListener("click", () => {
      this.setPanelMode("test");
      this.playtester.restart();
    });
    $("#btn-mobile-edit")?.addEventListener("click", () => {
      this.setPanelMode("edit");
      this.setMobileSheet(true);
    });
    $("#btn-mobile-test")?.addEventListener("click", () => {
      this.setPanelMode("test");
      this.playtester.restart();
      this.setMobileSheet(true);
    });
    $("#btn-close-sheet")?.addEventListener("click", () => this.setMobileSheet(false));

    // Floating Insert Pill (+ Line / + Choice / Connect)
    $(".insert-pill")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-insert]");
      if (!btn) return;
      const act = btn.dataset.insert;
      if (act === "line") this.addCharacterLine();
      else if (act === "choice") this.addChoice();
      else if (act === "connect") {
        const next = !this.canvas.connectMode;
        this.canvas.setConnectMode(next);
        $("#btn-connect")?.classList.toggle("is-active", next);
      }
    });

    // Zoom & Tidy controls
    $("#btn-zoom-in")?.addEventListener("click", () => this.canvas.setZoom(this.canvas.zoom * 1.18));
    $("#btn-zoom-out")?.addEventListener("click", () => this.canvas.setZoom(this.canvas.zoom * 0.84));
    $("#btn-fit")?.addEventListener("click", () => this.canvas.fitToView());
    $("#btn-tidy")?.addEventListener("click", () => this.tidyLayout());

    // Pages bar
    $("#pages-list")?.addEventListener("click", (e) => {
      const x = e.target.closest("[data-close-page]");
      if (x) {
        e.stopPropagation();
        this.closePage(x.dataset.closePage);
        return;
      }
      const tab = e.target.closest("[data-page-id]");
      if (tab) this.activatePage(tab.dataset.pageId);
    });

    // Right panel Edit / Test tabs
    $$(".mode-tab").forEach((t) => t.addEventListener("click", () => this.setPanelMode(t.dataset.mode)));

    // Plain-English Editor interactions
    $("#btn-back-parent")?.addEventListener("click", () => {
      const page = this.getActivePage();
      if (page) this.selectNode(page.selected.state, -1);
    });
    $("#btn-delete-node")?.addEventListener("click", () => this.deleteSelectedNode());
    $("#btn-inline-add-choice")?.addEventListener("click", () => this.addChoice());
    $("#inline-choices-list")?.addEventListener("click", (e) => {
      const row = e.target.closest("[data-jump-choice]");
      const page = this.getActivePage();
      if (row && page) this.selectNode(page.selected.state, Number.parseInt(row.dataset.jumpChoice, 10));
    });

    // "What happens next?" segmented buttons
    $("#seg-goto")?.addEventListener("click", () => {
      const page = this.getActivePage();
      const tr = page?.dlg?.states?.[page.selected.state]?.transitions?.[page.selected.reply];
      if (!tr || !tr.exit) return;
      this.pushUndo(page);
      tr.exit = false;
      if (!tr.next_dlg) tr.next_dlg = page.name.toUpperCase();
      page.dirty = true;
      this.saveDraftsToStorage();
      this.renderAll();
    });
    $("#seg-exit")?.addEventListener("click", () => {
      const page = this.getActivePage();
      const tr = page?.dlg?.states?.[page.selected.state]?.transitions?.[page.selected.reply];
      if (!tr || tr.exit) return;
      this.pushUndo(page);
      tr.exit = true;
      page.dirty = true;
      this.saveDraftsToStorage();
      this.renderAll();
    });

    $("#btn-follow-line")?.addEventListener("click", () => {
      const page = this.getActivePage();
      if (!page) return;
      const idx = Number.parseInt($("#inp-next-line").value, 10);
      if (Number.isInteger(idx) && idx >= 0 && idx < page.dlg.states.length) {
        this.selectNode(idx, -1);
        this.canvas.centerOnNode(stateNodeId(idx));
      }
    });
    $("#btn-write-response")?.addEventListener("click", () => {
      const page = this.getActivePage();
      if (page && page.selected.reply >= 0) {
        this.createAndLinkResponse(page.selected.state, page.selected.reply);
      }
    });
    $("#btn-pick-canvas")?.addEventListener("click", () => {
      this.setMobileSheet(false);
      this.canvas.setConnectMode(true);
      $("#btn-connect")?.classList.add("is-active");
    });

    // Field commits
    for (const sel of ["#inp-text", "#inp-condition", "#inp-action", "#inp-journal", "#inp-next-dlg", "#inp-sound", "#inp-state-plate", "#inp-dlg-plate"]) {
      $(sel)?.addEventListener("input", () => this._commitEditorField(false));
    }
    $("#inp-next-line")?.addEventListener("change", () => this._commitEditorField(true));

    // Advanced buttons
    $("#btn-move-up")?.addEventListener("click", () => this.moveSelectedNode(-1));
    $("#btn-move-down")?.addEventListener("click", () => this.moveSelectedNode(1));
    $("#btn-duplicate")?.addEventListener("click", () => this.duplicateSelectedNode());

    $("#btn-open-d-modal")?.addEventListener("click", () => {
      const page = this.getActivePage();
      if (!page) return;
      $("#inp-dsource").value = decompilePortableD(page.dlg, page.name);
      this.openModal("#modal-dsource");
    });
    $("#btn-copy-d")?.addEventListener("click", async () => {
      await navigator.clipboard.writeText($("#inp-dsource").value).catch(() => {});
      this.toast("Copied .D script");
    });
    $("#btn-apply-d")?.addEventListener("click", () => {
      const page = this.getActivePage();
      if (!page) return;
      try {
        const compiled = compileDTextClient($("#inp-dsource").value, this.localTlk.entries, page.name.toUpperCase());
        this.pushUndo(page);
        page.dlg = compiled;
        page.positions = computeAutoLayout(page.dlg, page.name);
        page.selected = { state: 0, reply: -1 };
        page.dirty = true;
        this.saveDraftsToStorage();
        this.closeAllModals();
        this.renderAll();
        this.canvas.fitToView();
        this.toast("Updated flowchart from .D script");
      } catch (err) {
        this.toast(`Script error: ${err.message}`, true);
      }
    });

    // Open Modal project & dialog clicks
    $("#projects-list")?.addEventListener("click", async (e) => {
      const row = e.target.closest("[data-pick-proj-id]");
      if (!row) return;
      const src = row.dataset.pickProjSrc;
      const id = row.dataset.pickProjId;
      if (src === "server") await this.openServerProject(id, { autoOpen: false });
      else if (src === "github") {
        const entry = (this.githubProjects || []).find((p) => p.id === id);
        if (entry) await this.openGitHubProject(entry, { autoOpen: false });
      } else if (src === "folder") {
        await this.openFolderProject(id, { autoOpen: false });
      }
      this.renderOpenModal();
    });

    $("#dialogs-list")?.addEventListener("click", async (e) => {
      const row = e.target.closest("[data-pick-dlg]");
      if (!row || !this.activeProject) return;
      const name = row.dataset.pickDlg;
      if (this.activeProject.source === "server") await this.openServerDialog(name, { activate: true });
      else if (this.activeProject.source === "github") {
        const d = this.activeProject.dialogs.find((x) => x.name === name);
        if (d) await this.openGitHubDialog(d, { activate: true });
      } else if (this.activeProject.source === "folder") {
        const d = this.activeProject.dialogs.find((x) => x.name === name);
        if (d) await this.openFolderDialog(d, { activate: true });
      }
      this.closeAllModals();
    });

    $("#btn-open-all-dlgs")?.addEventListener("click", async () => {
      if (!this.activeProject?.dialogs?.length) return;
      for (let i = 0; i < this.activeProject.dialogs.length; i++) {
        const d = this.activeProject.dialogs[i];
        if (this.activeProject.source === "server") await this.openServerDialog(d.name, { activate: i === 0 });
        else if (this.activeProject.source === "github") await this.openGitHubDialog(d, { activate: i === 0 });
        else if (this.activeProject.source === "folder") await this.openFolderDialog(d, { activate: i === 0 });
      }
      this.closeAllModals();
    });

    // Save / Push to GitHub / Download Modal buttons
    $("#btn-push-github")?.addEventListener("click", () => this.pushActiveSceneToGitHub());
    $("#btn-save-token")?.addEventListener("click", () => {
      const inp = $("#inp-gh-token");
      const raw = (inp.value || "").trim();
      if (raw === "••••••••••••••••") {
        this.toast("Token already saved");
        return;
      }
      saveToken(raw);
      const page = this.getActivePage();
      if (page) this._prepareSaveModal(page);
      this.toast(raw ? "GitHub token saved" : "GitHub token cleared");
    });
    $("#inp-gh-token")?.addEventListener("focus", () => {
      const inp = $("#inp-gh-token");
      if (inp.value === "••••••••••••••••") inp.value = "";
    });
    $("#btn-dl-portable-d")?.addEventListener("click", () => {
      const page = this.getActivePage();
      if (!page) return;
      const txt = decompilePortableD(page.dlg, page.name);
      downloadBlob(new Blob([txt], { type: "text/plain;charset=utf-8" }), `${page.name}.d`);
      page.dirty = false;
      this.saveDraftsToStorage();
      this.renderPagesBar();
      this.closeAllModals();
      this.toast(`Downloaded ${page.name}.d`);
    });
    $("#btn-dl-dlg")?.addEventListener("click", async () => {
      const page = this.getActivePage();
      if (!page) return;
      await this.ensureFreshTlkForExport(page);
      const tlkCopy = clone(this.localTlk.entries);
      const buf = serializeDlgWithTlk(clone(page.dlg), tlkCopy);
      this.localTlk.entries = tlkCopy;
      downloadBlob(new Blob([buf], { type: "application/octet-stream" }), `${page.name}.dlg`);
      this.toast(`Downloaded ${page.name}.dlg (also download dialog.tlk!)`);
    });
    $("#btn-dl-tlk")?.addEventListener("click", async () => {
      const page = this.getActivePage();
      if (!page) return;
      await this.ensureFreshTlkForExport(page);
      const tlkCopy = clone(this.localTlk.entries);
      serializeDlgWithTlk(clone(page.dlg), tlkCopy);
      this.localTlk.entries = tlkCopy;
      const buf = serializeTlkBuffer(this.localTlk.lang, tlkCopy);
      downloadBlob(new Blob([buf], { type: "application/octet-stream" }), "dialog.tlk");
      this.toast(`Downloaded dialog.tlk (${tlkCopy.length} lines)`);
    });

    // Modal closing
    $$(".modal-close").forEach((b) => b.addEventListener("click", () => this.closeAllModals()));
    $$(".modal-backdrop").forEach((bg) => {
      bg.addEventListener("click", (e) => {
        if (e.target === bg) this.closeAllModals();
      });
    });

    // Drag & Drop files anywhere on the app!
    window.addEventListener("dragover", (e) => e.preventDefault());
    window.addEventListener("drop", (e) => {
      e.preventDefault();
      if (e.dataTransfer?.files?.length) this.handleLocalFiles(e.dataTransfer.files);
    });

    // Keyboard shortcuts
    window.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        this.saveActiveScene();
        return;
      }
      if (e.target.matches("input, textarea, select")) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        this.undo();
      } else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey))) {
        e.preventDefault();
        this.redo();
      }
    });
  }
}

window.jebtree = new JebTreeApp();
