/**
 * Direct GitHub Pull & Atomic Multi-File Push for slashval/cl.
 *
 * Updates projects/<id>/dialog.tlk, projects/<id>/override/<name>.dlg,
 * projects/<id>/override/source/<name>.d, sceneplt.2da, AND active game/
 * runtime files + game/chitin.key in ONE atomic Git commit so Chrome Tools
 * pulls everything seamlessly with zero StrRef (<#153>) mismatches.
 */

import {
  base64ToBytes,
  buildChitinKeyBuffer,
  bytesToBase64,
  decompileDlgToD,
  parseDlgBuffer,
  parseScenePlt,
  parseTlkBuffer,
  serializeDlgWithTlk,
  serializeScenePlt,
  serializeTlkBuffer,
} from "./ie-codec.js?v=5";

export const DEFAULT_GH_OWNER = "slashval";
export const DEFAULT_GH_REPO = "cl";
export const DEFAULT_GH_BRANCH = "main";

const TOKEN_STORAGE_KEY = "jebtree:gh_token";
const REPO_STORAGE_KEY = "jebtree:gh_repo";

export function getSavedToken() {
  try {
    return (localStorage.getItem(TOKEN_STORAGE_KEY) || "").trim();
  } catch {
    return "";
  }
}

export function saveToken(token) {
  try {
    const clean = (token || "").trim();
    if (clean) localStorage.setItem(TOKEN_STORAGE_KEY, clean);
    else localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function getSavedRepoConfig() {
  try {
    const raw = localStorage.getItem(REPO_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.owner && parsed.repo) {
        return {
          owner: parsed.owner.trim(),
          repo: parsed.repo.trim(),
          branch: (parsed.branch || DEFAULT_GH_BRANCH).trim(),
        };
      }
    }
  } catch {
    // ignore
  }
  return { owner: DEFAULT_GH_OWNER, repo: DEFAULT_GH_REPO, branch: DEFAULT_GH_BRANCH };
}

export function saveRepoConfig({ owner, repo, branch }) {
  try {
    localStorage.setItem(
      REPO_STORAGE_KEY,
      JSON.stringify({
        owner: (owner || DEFAULT_GH_OWNER).trim(),
        repo: (repo || DEFAULT_GH_REPO).trim(),
        branch: (branch || DEFAULT_GH_BRANCH).trim(),
      })
    );
  } catch {
    // ignore
  }
}

function ghHeaders(token, extra = {}) {
  const h = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...extra,
  };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

async function ghFetchJson(url, { token = "", method = "GET", body = null, fetchImpl = fetch } = {}) {
  const opts = {
    method,
    cache: "no-store",
    headers: ghHeaders(token, body ? { "Content-Type": "application/json" } : {}),
  };
  if (body) opts.body = JSON.stringify(body);
  const resp = await fetchImpl(url, opts);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const detail = data.message || `HTTP ${resp.status}`;
    if (resp.status === 401) throw new Error("Invalid GitHub token.");
    if (resp.status === 403) throw new Error(`GitHub permission/rate limit: ${detail}`);
    if (resp.status === 404) throw new Error(`Not found on GitHub: ${detail}`);
    if (resp.status === 422) throw new Error(`GitHub rejected update (someone else may have pushed): ${detail}`);
    throw new Error(`GitHub error: ${detail}`);
  }
  return data;
}

async function fetchBlobBytes(owner, repo, headSha, filePath, blobSha, token, fetchImpl = fetch) {
  if (token && blobSha) {
    const blob = await ghFetchJson(
      `https://api.github.com/repos/${owner}/${repo}/git/blobs/${blobSha}`,
      { token, fetchImpl }
    );
    const bytes = base64ToBytes(blob.content);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }
  // Pin to exact commit SHA so CDN NEVER serves a stale cached version
  const ref = headSha || DEFAULT_GH_BRANCH;
  const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
  const resp = await fetchImpl(rawUrl, { cache: "no-store" });
  if (!resp.ok) throw new Error(`Failed to load ${filePath} (${resp.status})`);
  return await resp.arrayBuffer();
}

async function fetchBlobText(owner, repo, headSha, filePath, blobSha, token, fetchImpl = fetch) {
  const buf = await fetchBlobBytes(owner, repo, headSha, filePath, blobSha, token, fetchImpl);
  return new TextDecoder("utf-8").decode(buf);
}

/**
 * Fetch exact latest branch SHA + full recursive file tree in 3 tiny calls (or 1 fallback).
 */
export async function fetchGitHubTree({
  owner = DEFAULT_GH_OWNER,
  repo = DEFAULT_GH_REPO,
  branch = DEFAULT_GH_BRANCH,
  token = getSavedToken(),
  fetchImpl = fetch,
} = {}) {
  const refData = await ghFetchJson(
    `https://api.github.com/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`,
    { token, fetchImpl }
  );
  const headSha = refData.object.sha;
  const commitData = await ghFetchJson(
    `https://api.github.com/repos/${owner}/${repo}/git/commits/${headSha}`,
    { token, fetchImpl }
  );
  const baseTreeSha = commitData.tree.sha;
  const treeData = await ghFetchJson(
    `https://api.github.com/repos/${owner}/${repo}/git/trees/${baseTreeSha}?recursive=1`,
    { token, fetchImpl }
  );
  const pathToBlob = new Map();
  for (const item of treeData.tree || []) {
    if (item.type === "blob") pathToBlob.set(item.path, item.sha);
  }
  return { headSha, baseTreeSha, tree: treeData.tree || [], pathToBlob };
}

/**
 * List all .clproj projects in the GitHub repo (latest HEAD).
 */
export async function listGitHubProjects({
  owner = DEFAULT_GH_OWNER,
  repo = DEFAULT_GH_REPO,
  branch = DEFAULT_GH_BRANCH,
  token = getSavedToken(),
  fetchImpl = fetch,
} = {}) {
  try {
    const snap = await fetchGitHubTree({ owner, repo, branch, token, fetchImpl });
    const clprojPaths = [...snap.pathToBlob.keys()]
      .filter((p) => /^projects\/[^/]+\.clproj$/i.test(p))
      .sort();

    const projects = [];
    for (const p of clprojPaths) {
      try {
        const txt = await fetchBlobText(owner, repo, snap.headSha, p, snap.pathToBlob.get(p), token, fetchImpl);
        const meta = JSON.parse(txt);
        const file = p.split("/").pop();
        projects.push({
          id: meta.id || file.replace(/\.clproj$/i, ""),
          file,
          title: meta.title || file,
          author: meta.author || "",
          source: "github",
          meta,
        });
      } catch {
        // skip unreadable
      }
    }
    return { projects, snap };
  } catch {
    // Graceful anonymous fallback if GitHub API is rate-limited
    const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/projects/scl.clproj`;
    const meta = await (await fetchImpl(rawUrl, { cache: "no-store" })).json();
    return {
      projects: [
        {
          id: meta.id || "scl",
          file: "scl.clproj",
          title: meta.title || "Supernatural: Chrome Lamented",
          author: meta.author || "",
          source: "github",
          meta,
        },
      ],
      snap: null,
    };
  }
}

/**
 * Load a specific project's latest dialog.tlk, sceneplt.2da, and dialog list from GitHub HEAD.
 */
export async function loadGitHubProjectBundle(
  projEntry,
  {
    owner = DEFAULT_GH_OWNER,
    repo = DEFAULT_GH_REPO,
    branch = DEFAULT_GH_BRANCH,
    token = getSavedToken(),
    snap = null,
    fetchImpl = fetch,
  } = {}
) {
  const id = projEntry.id;
  let treeSnap = snap;
  if (!treeSnap) {
    try {
      treeSnap = await fetchGitHubTree({ owner, repo, branch, token, fetchImpl });
    } catch {
      treeSnap = null;
    }
  }

  const headSha = treeSnap?.headSha || branch;
  const pathToBlob = treeSnap?.pathToBlob || new Map();

  // 1. Fresh dialog.tlk
  let tlk = { lang: 0, entries: [] };
  const tlkPath = `projects/${id}/dialog.tlk`;
  try {
    const tlkBuf = await fetchBlobBytes(owner, repo, headSha, tlkPath, pathToBlob.get(tlkPath), token, fetchImpl);
    tlk = parseTlkBuffer(tlkBuf);
  } catch {
    // empty tlk
  }

  // 2. Optional sceneplt.2da
  let scenePltRules = [];
  const pltPath = [...pathToBlob.keys()].find(
    (p) => p.toLowerCase() === `projects/${id}/override/sceneplt.2da`
  );
  if (pltPath) {
    try {
      const txt = await fetchBlobText(owner, repo, headSha, pltPath, pathToBlob.get(pltPath), token, fetchImpl);
      scenePltRules = parseScenePlt(txt);
    } catch {
      // ignore
    }
  }

  // 3. List .dlg & .png files in projects/<id>/override/
  const ovrPrefix = `projects/${id}/override/`;
  let dialogs = [];
  let plates = [];
  if (treeSnap) {
    for (const [p, sha] of pathToBlob.entries()) {
      if (!p.startsWith(ovrPrefix)) continue;
      const rel = p.slice(ovrPrefix.length);
      if (rel.includes("/")) continue;
      if (rel.toLowerCase().endsWith(".dlg")) {
        dialogs.push({
          file: rel,
          name: rel.replace(/\.dlg$/i, "").toLowerCase(),
          repoPath: p,
          blobSha: sha,
          headSha,
        });
      } else if (rel.toLowerCase().endsWith(".png") && !rel.toLowerCase().startsWith("cursor")) {
        plates.push(rel.replace(/\.png$/i, ""));
      }
    }
    dialogs.sort((a, b) => a.name.localeCompare(b.name));
    plates.sort();
  } else if (id === "scl") {
    dialogs = ["npc01.dlg", "uncpp.dlg"].map((file) => ({
      file,
      name: file.replace(/\.dlg$/i, ""),
      repoPath: `${ovrPrefix}${file}`,
      blobSha: null,
      headSha: branch,
    }));
    plates = ["dlgscene"];
  }

  return {
    headSha,
    tlk,
    scenePltRules,
    dialogs,
    plates,
    githubBaseUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${headSha}/projects/${encodeURIComponent(id)}`,
  };
}

/**
 * Load a single .dlg from GitHub HEAD with resolved TLK strings + sceneplt.2da plates.
 */
export async function loadGitHubDialogFile(
  dlgInfo,
  {
    owner = DEFAULT_GH_OWNER,
    repo = DEFAULT_GH_REPO,
    branch = DEFAULT_GH_BRANCH,
    token = getSavedToken(),
    tlkEntries = [],
    scenePltRules = [],
    fetchImpl = fetch,
  } = {}
) {
  const buf = await fetchBlobBytes(
    owner,
    repo,
    dlgInfo.headSha || branch,
    dlgInfo.repoPath,
    dlgInfo.blobSha,
    token,
    fetchImpl
  );
  const dlg = parseDlgBuffer(buf, tlkEntries.length ? tlkEntries : null);
  const stem = dlgInfo.name.toLowerCase();
  for (const r of scenePltRules) {
    if (r.type === "DIALOG" && r.key.toLowerCase() === stem) {
      dlg.scene_plate = r.plate;
    } else if (r.type === "STATE" && r.key.toLowerCase() === stem) {
      const idx = Number.parseInt(r.state, 10);
      if (Number.isInteger(idx) && dlg.states[idx]) {
        dlg.states[idx].scene_plate = r.plate;
      }
    }
  }
  return dlg;
}

/**
 * Atomically push an edited or newly created dialog directly to GitHub (slashval/cl).
 * Always merges against the latest HEAD dialog.tlk so StrRefs NEVER break (<#153> impossible!),
 * and updates both projects/<id>/ AND active game/ runtime + game/chitin.key in ONE commit.
 */
export async function pushDialogToGitHub({
  owner = DEFAULT_GH_OWNER,
  repo = DEFAULT_GH_REPO,
  branch = DEFAULT_GH_BRANCH,
  token = getSavedToken(),
  projectId = "scl",
  dlgName,
  dlgData,
  commitMessage = "",
  fetchImpl = fetch,
} = {}) {
  if (!token) {
    throw new Error("Add a GitHub token to push changes.");
  }
  const stem = (dlgName || "").replace(/\.dlg$/i, "").trim().toLowerCase();
  if (!/^[a-z0-9_]{1,8}$/.test(stem)) {
    throw new Error("Scene name must be 1–8 letters, numbers, or underscores.");
  }

  // 1. Read exact HEAD commit + full file tree
  const { headSha, baseTreeSha, pathToBlob } = await fetchGitHubTree({
    owner,
    repo,
    branch,
    token,
    fetchImpl,
  });

  // 2. Read FRESHEST dialog.tlk from HEAD (never stale!)
  const projTlkPath = `projects/${projectId}/dialog.tlk`;
  let tlkLang = 0;
  let tlkEntries = [];
  if (pathToBlob.has(projTlkPath)) {
    const tlkBuf = await fetchBlobBytes(owner, repo, headSha, projTlkPath, pathToBlob.get(projTlkPath), token, fetchImpl);
    const parsed = parseTlkBuffer(tlkBuf);
    tlkLang = parsed.lang;
    tlkEntries = parsed.entries;
  }

  // 3. Compile DLG V1.0 + updated TLK V1 + matching WeiDU .D source
  const workingDlg = JSON.parse(JSON.stringify(dlgData));
  const dlgBuf = serializeDlgWithTlk(workingDlg, tlkEntries);
  const tlkBuf = serializeTlkBuffer(tlkLang, tlkEntries);
  const dSource = decompileDlgToD(workingDlg, stem);

  // 4. Optional sceneplt.2da update
  const projPltExisting = [...pathToBlob.keys()].find(
    (p) => p.toLowerCase() === `projects/${projectId}/override/sceneplt.2da`
  );
  let scenePltText = null;
  const hasAnyPlate =
    Boolean((workingDlg.scene_plate || "").trim()) ||
    (workingDlg.states || []).some((s) => Boolean((s.scene_plate || "").trim()));

  if (projPltExisting || hasAnyPlate) {
    let rules = [];
    if (projPltExisting) {
      const oldTxt = await fetchBlobText(
        owner,
        repo,
        headSha,
        projPltExisting,
        pathToBlob.get(projPltExisting),
        token,
        fetchImpl
      );
      rules = parseScenePlt(oldTxt).filter(
        (r) => !( (r.type === "DIALOG" || r.type === "STATE") && r.key.toLowerCase() === stem )
      );
    }
    if ((workingDlg.scene_plate || "").trim()) {
      rules.push({ type: "DIALOG", key: stem.toUpperCase(), state: "*", plate: workingDlg.scene_plate.trim() });
    }
    (workingDlg.states || []).forEach((st, idx) => {
      if ((st.scene_plate || "").trim()) {
        rules.push({ type: "STATE", key: stem.toUpperCase(), state: String(idx), plate: st.scene_plate.trim() });
      }
    });
    scenePltText = serializeScenePlt(rules);
  }

  // 5. Check if game/ runtime on HEAD is currently active for this projectId
  let syncGameRuntime = false;
  const gameCfgPath = "game/override/project_config.json";
  if (pathToBlob.has(gameCfgPath)) {
    try {
      const cfgTxt = await fetchBlobText(owner, repo, headSha, gameCfgPath, pathToBlob.get(gameCfgPath), token, fetchImpl);
      const cfg = JSON.parse(cfgTxt);
      if ((cfg.id || "").toLowerCase() === projectId.toLowerCase()) {
        syncGameRuntime = true;
      }
    } catch {
      syncGameRuntime = false;
    }
  }

  // 6. Prepare all files for ONE atomic commit
  const filesToWrite = [
    { path: projTlkPath, binary: tlkBuf },
    { path: `projects/${projectId}/override/${stem}.dlg`, binary: dlgBuf },
    { path: `projects/${projectId}/override/source/${stem}.d`, text: dSource },
  ];
  if (scenePltText !== null) {
    filesToWrite.push({ path: projPltExisting || `projects/${projectId}/override/sceneplt.2da`, text: scenePltText });
  }

  if (syncGameRuntime) {
    filesToWrite.push(
      { path: "game/dialog.tlk", binary: tlkBuf },
      { path: `game/override/${stem}.dlg`, binary: dlgBuf },
      { path: `game/override/source/${stem}.d`, text: dSource }
    );
    if (scenePltText !== null) {
      filesToWrite.push({ path: "game/override/sceneplt.2da", text: scenePltText });
    }

    // Rebuild game/chitin.key from all files in game/override/ so new .dlg files work immediately in GemRB
    const overrideNames = [];
    for (const p of pathToBlob.keys()) {
      if (!p.startsWith("game/override/")) continue;
      const rel = p.slice("game/override/".length);
      if (!rel.includes("/")) overrideNames.push(rel);
    }
    if (!overrideNames.some((n) => n.toLowerCase() === `${stem}.dlg`)) {
      overrideNames.push(`${stem}.dlg`);
    }
    if (scenePltText !== null && !overrideNames.some((n) => n.toLowerCase() === "sceneplt.2da")) {
      overrideNames.push("sceneplt.2da");
    }
    filesToWrite.push({ path: "game/chitin.key", binary: buildChitinKeyBuffer(overrideNames) });
  }

  // 7. Upload blobs in parallel (deduplicating identical binary/text uploads!)
  const blobCache = new Map();
  async function createBlob(item) {
    const key = item.binary ? `b:${item.path === "game/dialog.tlk" ? projTlkPath : item.path === `game/override/${stem}.dlg` ? `projects/${projectId}/override/${stem}.dlg` : item.path}` : `t:${item.text}`;
    if (blobCache.has(key)) return blobCache.get(key);
    const p = ghFetchJson(`https://api.github.com/repos/${owner}/${repo}/git/blobs`, {
      token,
      method: "POST",
      body: item.binary
        ? { content: bytesToBase64(item.binary), encoding: "base64" }
        : { content: item.text, encoding: "utf-8" },
      fetchImpl,
    }).then((r) => r.sha);
    blobCache.set(key, p);
    return p;
  }

  const treeEntries = await Promise.all(
    filesToWrite.map(async (f) => ({
      path: f.path,
      mode: "100644",
      type: "blob",
      sha: await createBlob(f),
    }))
  );

  // 8. Create tree -> commit -> fast-forward branch ref
  const newTree = await ghFetchJson(`https://api.github.com/repos/${owner}/${repo}/git/trees`, {
    token,
    method: "POST",
    body: { base_tree: baseTreeSha, tree: treeEntries },
    fetchImpl,
  });

  const msg = (commitMessage || "").trim() || `Update ${stem}.dlg (${projectId})`;
  const newCommit = await ghFetchJson(`https://api.github.com/repos/${owner}/${repo}/git/commits`, {
    token,
    method: "POST",
    body: { message: msg, tree: newTree.sha, parents: [headSha] },
    fetchImpl,
  });

  await ghFetchJson(
    `https://api.github.com/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branch)}`,
    {
      token,
      method: "PATCH",
      body: { sha: newCommit.sha, force: false },
      fetchImpl,
    }
  );

  return {
    ok: true,
    commitSha: newCommit.sha,
    commitUrl: `https://github.com/${owner}/${repo}/commit/${newCommit.sha}`,
    syncedGameRuntime: syncGameRuntime,
    fileCount: filesToWrite.length,
    dlgData: workingDlg,
    tlkLang,
    tlkEntries,
  };
}
