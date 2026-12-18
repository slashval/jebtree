/**
 * Simplified, friendly Flowchart Canvas (Desktop Mouse + Mobile Touch/Pinch).
 * Clean cards, smooth curved arrows, and one obvious "+ Add" button on the selected card.
 */

import {
  computeBounds,
  isInternalTarget,
  replyNodeId,
  stateNodeId,
} from "./layout.js";

const SVG_NS = "http://www.w3.org/2000/svg";

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function snap(v, grid = 12) {
  return Math.round(v / grid) * grid;
}

function escapeHtml(str) {
  return (str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function truncate(str, max) {
  const s = (str || "").replace(/\s+/g, " ").trim();
  return s.length <= max ? s : s.slice(0, max - 1) + "…";
}

export class FlowchartCanvas {
  constructor(viewportEl, callbacks = {}) {
    this.viewport = viewportEl;
    this.cb = callbacks;

    this.stage = viewportEl.querySelector(".canvas-stage");
    this.svgLayer = viewportEl.querySelector(".canvas-edges");
    this.nodesLayer = viewportEl.querySelector(".canvas-nodes");
    this.connectBanner = viewportEl.querySelector(".connect-banner");

    this.panX = 40;
    this.panY = 40;
    this.zoom = 1;

    this.dlg = null;
    this.ownerName = "";
    this.positions = {};
    this.selected = { state: 0, reply: -1 };
    this.connectMode = false;
    this.connectSource = null;

    this._pointers = new Map();
    this._pinchStartDist = 0;
    this._pinchStartZoom = 1;
    this._dragNode = null;
    this._panning = false;
    this._panOrigin = { pointerId: null, x: 0, y: 0, px: 0, py: 0 };
    this._spaceDown = false;
    this._lastTap = { time: 0, id: null };

    this._bindEvents();
    this._applyTransform();
  }

  setData({ dlg, ownerName, positions, selected }) {
    this.dlg = dlg;
    this.ownerName = ownerName || "";
    this.positions = positions || {};
    this.selected = selected || { state: 0, reply: -1 };
    this.render();
  }

  setConnectMode(enabled) {
    this.connectMode = Boolean(enabled);
    if (!this.connectMode) {
      this.connectSource = null;
    } else if (this.selected && this.selected.reply >= 0) {
      this.connectSource = { state: this.selected.state, reply: this.selected.reply };
    } else {
      this.connectSource = null;
    }
    this.viewport.dataset.connect = this.connectMode ? "true" : "false";
    this._updateConnectBanner();
    this.render();
  }

  _updateConnectBanner() {
    if (!this.connectBanner) return;
    if (!this.connectMode) {
      this.connectBanner.hidden = true;
      return;
    }
    this.connectBanner.hidden = false;
    const msg = this.connectBanner.querySelector(".connect-banner-text");
    if (this.connectSource) {
      msg.textContent = "Now tap any Character Line to connect this choice";
    } else {
      msg.textContent = "Tap a Player Choice, then tap the Character Line it leads to";
    }
  }

  fitToView(padding = 52) {
    const rect = this.viewport.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const b = computeBounds(this.positions);
    const availW = Math.max(120, rect.width - padding * 2);
    const availH = Math.max(120, rect.height - padding * 2);
    const z = clamp(Math.min(availW / Math.max(240, b.width), availH / Math.max(180, b.height), 1.05), 0.35, 1.2);
    this.zoom = z;
    this.panX = Math.round((rect.width - b.width * z) / 2 - b.minX * z);
    this.panY = Math.round((rect.height - b.height * z) / 2 - b.minY * z);
    this._applyTransform();
  }

  centerOnNode(nodeId) {
    const pos = this.positions[nodeId];
    if (!pos) return;
    const rect = this.viewport.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    this.panX = Math.round(rect.width / 2 - (pos.x + pos.w / 2) * this.zoom);
    this.panY = Math.round(rect.height / 2 - (pos.y + pos.h / 2) * this.zoom);
    this._applyTransform();
  }

  setZoom(nextZoom, anchorClientX = null, anchorClientY = null) {
    const rect = this.viewport.getBoundingClientRect();
    const clamped = clamp(nextZoom, 0.28, 2.0);
    const ax = anchorClientX !== null ? anchorClientX - rect.left : rect.width / 2;
    const ay = anchorClientY !== null ? anchorClientY - rect.top : rect.height / 2;
    const worldX = (ax - this.panX) / this.zoom;
    const worldY = (ay - this.panY) / this.zoom;
    this.zoom = clamped;
    this.panX = ax - worldX * this.zoom;
    this.panY = ay - worldY * this.zoom;
    this._applyTransform();
  }

  _applyTransform() {
    if (!this.stage) return;
    this.stage.style.transform = `translate3d(${this.panX}px, ${this.panY}px, 0) scale(${this.zoom})`;
    const minor = 28 * this.zoom;
    const major = 140 * this.zoom;
    this.viewport.style.setProperty("--grid-minor", `${minor}px`);
    this.viewport.style.setProperty("--grid-major", `${major}px`);
    this.viewport.style.setProperty("--grid-x", `${this.panX}px`);
    this.viewport.style.setProperty("--grid-y", `${this.panY}px`);
  }

  render() {
    if (!this.nodesLayer || !this.svgLayer) return;
    this.nodesLayer.innerHTML = "";
    this.svgLayer.innerHTML = "";
    const states = (this.dlg && this.dlg.states) || [];
    if (!states.length) return;

    this._renderEdges(states);
    this._renderNodes(states);
    this._updateConnectBanner();
  }

  _renderEdges(states) {
    const defs = document.createElementNS(SVG_NS, "defs");
    defs.innerHTML = `
      <marker id="arr-branch" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
        <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="#5e7694" />
      </marker>
      <marker id="arr-branch-hi" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="#63a4ff" />
      </marker>
      <marker id="arr-goto" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="#3ec49f" />
      </marker>
      <marker id="arr-loop" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="#e6b450" />
      </marker>
    `;
    this.svgLayer.appendChild(defs);

    const selS = this.selected?.state ?? -1;
    const selR = this.selected?.reply ?? -1;

    for (let si = 0; si < states.length; si++) {
      const sPos = this.positions[stateNodeId(si)];
      if (!sPos) continue;
      const transitions = states[si].transitions || [];

      for (let ri = 0; ri < transitions.length; ri++) {
        const tr = transitions[ri];
        const rPos = this.positions[replyNodeId(si, ri)];
        if (!rPos) continue;

        const isSel = selS === si && (selR === -1 || selR === ri);
        const sx = sPos.x + sPos.w / 2;
        const sy = sPos.y + sPos.h;
        const rx = rPos.x + rPos.w / 2;
        const ry = rPos.y;
        const dy = Math.max(26, (ry - sy) * 0.5);

        const p1 = document.createElementNS(SVG_NS, "path");
        p1.setAttribute("d", `M ${sx} ${sy} C ${sx} ${sy + dy}, ${rx} ${ry - dy}, ${rx} ${ry}`);
        p1.setAttribute("class", isSel ? "edge-path edge-branch is-hi" : "edge-path edge-branch");
        p1.setAttribute("marker-end", isSel ? "url(#arr-branch-hi)" : "url(#arr-branch)");
        this.svgLayer.appendChild(p1);

        if (isInternalTarget(tr, this.ownerName)) {
          const targetIdx = Number.parseInt(tr.next_state, 10);
          const tPos = this.positions[stateNodeId(targetIdx)];
          if (tPos) {
            const isSelGoto = selS === si && selR === ri;
            const isBack = targetIdx <= si || tPos.y <= rPos.y + 8;
            let d2;
            if (!isBack) {
              const x1 = rPos.x + rPos.w / 2;
              const y1 = rPos.y + rPos.h;
              const x2 = tPos.x + tPos.w / 2;
              const y2 = tPos.y;
              const mid = Math.max(28, (y2 - y1) * 0.5);
              d2 = `M ${x1} ${y1} C ${x1} ${y1 + mid}, ${x2} ${y2 - mid}, ${x2} ${y2}`;
            } else {
              const x1 = rPos.x + rPos.w;
              const y1 = rPos.y + rPos.h / 2;
              const x2 = tPos.x + tPos.w;
              const y2 = tPos.y + tPos.h / 2;
              const outX = Math.max(x1, x2) + 58 + (ri % 3) * 16;
              d2 = `M ${x1} ${y1} C ${outX} ${y1}, ${outX} ${y2}, ${x2} ${y2}`;
            }
            const p2 = document.createElementNS(SVG_NS, "path");
            p2.setAttribute("d", d2);
            p2.setAttribute("class", ["edge-path", isBack ? "edge-loop" : "edge-goto", isSelGoto ? "is-hi" : ""].filter(Boolean).join(" "));
            p2.setAttribute("marker-end", isBack ? "url(#arr-loop)" : "url(#arr-goto)");
            this.svgLayer.appendChild(p2);
          }
        }
      }
    }
  }

  _renderNodes(states) {
    const selS = this.selected?.state ?? -1;
    const selR = this.selected?.reply ?? -1;

    for (let si = 0; si < states.length; si++) {
      const st = states[si];
      const id = stateNodeId(si);
      const pos = this.positions[id];
      if (!pos) continue;

      const isSelected = selS === si && selR === -1;
      const isConnectTarget = this.connectMode && this.connectSource !== null;
      const hasAdvanced = Boolean((st.condition || "").trim() || (st.sound || "").trim() || (st.scene_plate || "").trim());

      const el = document.createElement("div");
      el.className = [
        "flow-node",
        "node-line",
        isSelected ? "is-selected" : "",
        isConnectTarget ? "is-connect-target" : "",
      ].filter(Boolean).join(" ");
      el.dataset.nodeId = id;
      el.dataset.kind = "state";
      el.dataset.si = String(si);
      el.style.left = `${pos.x}px`;
      el.style.top = `${pos.y}px`;
      el.style.width = `${pos.w}px`;
      el.style.minHeight = `${pos.h}px`;

      const startBadge = si === 0 ? `<span class="node-badge badge-start">Start</span>` : "";
      const advDot = hasAdvanced ? `<span class="adv-dot" title="Has advanced settings"></span>` : "";
      const preview = truncate(st.text, 88) || "Tap to write what the character says…";
      const emptyCls = (st.text || "").trim() ? "" : "is-placeholder";

      el.innerHTML = `
        <div class="node-head">
          <span class="node-label">Line ${si + 1}</span>
          <div class="node-badges">${advDot}${startBadge}</div>
        </div>
        <div class="node-text ${emptyCls}">${escapeHtml(preview)}</div>
        ${isSelected ? `<button type="button" class="node-quick-add" data-quick-add="choice" data-si="${si}">+ Add Choice</button>` : ""}
      `;
      this.nodesLayer.appendChild(el);

      const transitions = st.transitions || [];
      for (let ri = 0; ri < transitions.length; ri++) {
        const tr = transitions[ri];
        const rId = replyNodeId(si, ri);
        const rPos = this.positions[rId];
        if (!rPos) continue;

        const rSel = selS === si && selR === ri;
        const isConnSrc =
          this.connectMode &&
          this.connectSource &&
          this.connectSource.state === si &&
          this.connectSource.reply === ri;

        const isExtern = !tr.exit && !isInternalTarget(tr, this.ownerName);
        const rEl = document.createElement("div");
        rEl.className = [
          "flow-node",
          "node-choice",
          tr.exit ? "is-exit" : "",
          isExtern ? "is-extern" : "",
          rSel ? "is-selected" : "",
          isConnSrc ? "is-connect-source" : "",
        ].filter(Boolean).join(" ");
        rEl.dataset.nodeId = rId;
        rEl.dataset.kind = "reply";
        rEl.dataset.si = String(si);
        rEl.dataset.ri = String(ri);
        rEl.style.left = `${rPos.x}px`;
        rEl.style.top = `${rPos.y}px`;
        rEl.style.width = `${rPos.w}px`;
        rEl.style.minHeight = `${rPos.h}px`;

        let destPill;
        if (tr.exit) {
          destPill = `<span class="node-badge badge-end">End</span>`;
        } else if (isExtern) {
          destPill = `<span class="node-badge badge-extern">↗ ${escapeHtml(tr.next_dlg)}</span>`;
        } else {
          destPill = `<span class="node-badge badge-next">→ Line ${(Number.parseInt(tr.next_state, 10) || 0) + 1}</span>`;
        }

        const rPreview = truncate(tr.text, 70) || "(Continue)";
        rEl.innerHTML = `
          <div class="node-head">
            <span class="node-label">Choice ${ri + 1}</span>
            <div class="node-badges">${destPill}</div>
          </div>
          <div class="node-text">${escapeHtml(rPreview)}</div>
          ${rSel ? `<button type="button" class="node-quick-add" data-quick-add="response" data-si="${si}" data-ri="${ri}">+ Next Line</button>` : ""}
        `;
        this.nodesLayer.appendChild(rEl);
      }
    }
  }

  _bindEvents() {
    if (this.connectBanner) {
      this.connectBanner.addEventListener("pointerdown", (e) => e.stopPropagation());
      this.connectBanner.addEventListener("click", (e) => {
        if (e.target.closest(".connect-cancel-btn")) {
          this.setConnectMode(false);
          this.cb.onConnectModeChange?.(false);
        }
      });
    }

    this.viewport.addEventListener(
      "wheel",
      (e) => {
        if (e.target.closest(".insert-pill, .zoom-pill, .connect-banner")) return;
        e.preventDefault();
        this.setZoom(this.zoom * (e.deltaY < 0 ? 1.1 : 0.91), e.clientX, e.clientY);
      },
      { passive: false }
    );

    window.addEventListener("keydown", (e) => {
      if (e.code === "Space" && !e.target.matches("input, textarea, select")) {
        this._spaceDown = true;
      } else if (e.key === "Escape" && this.connectMode) {
        this.setConnectMode(false);
        this.cb.onConnectModeChange?.(false);
      }
    });
    window.addEventListener("keyup", (e) => {
      if (e.code === "Space") this._spaceDown = false;
    });

    this.viewport.addEventListener("pointerdown", (e) => this._onPointerDown(e));
    window.addEventListener("pointermove", (e) => this._onPointerMove(e));
    window.addEventListener("pointerup", (e) => this._onPointerUp(e));
    window.addEventListener("pointercancel", (e) => this._onPointerUp(e));
  }

  _onPointerDown(e) {
    if (e.target.closest(".insert-pill, .zoom-pill, .connect-banner, .empty-canvas")) return;

    const addBtn = e.target.closest(".node-quick-add");
    if (addBtn) {
      e.stopPropagation();
      e.preventDefault();
      const kind = addBtn.dataset.quickAdd;
      const si = Number.parseInt(addBtn.dataset.si, 10);
      if (kind === "choice") {
        this.cb.onQuickAddChoice?.(si);
      } else if (kind === "response") {
        const ri = Number.parseInt(addBtn.dataset.ri, 10);
        this.cb.onQuickAddResponse?.(si, ri);
      }
      return;
    }

    this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this._pointers.size === 2) {
      this._dragNode = null;
      this._panning = false;
      const pts = [...this._pointers.values()];
      this._pinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
      this._pinchStartZoom = this.zoom;
      return;
    }

    const nodeEl = e.target.closest(".flow-node");
    if (nodeEl && !this._spaceDown && e.button !== 1) {
      e.stopPropagation();
      const kind = nodeEl.dataset.kind;
      const si = Number.parseInt(nodeEl.dataset.si, 10);
      const ri = kind === "reply" ? Number.parseInt(nodeEl.dataset.ri, 10) : -1;
      const nodeId = nodeEl.dataset.nodeId;

      if (this.connectMode) {
        if (kind === "reply") {
          this.connectSource = { state: si, reply: ri };
          this.cb.onSelect?.(si, ri);
          this._updateConnectBanner();
          this.render();
          return;
        }
        if (kind === "state" && this.connectSource) {
          const src = this.connectSource;
          this.setConnectMode(false);
          this.cb.onConnectModeChange?.(false);
          this.cb.onConnect?.(src.state, src.reply, si);
          return;
        }
      }

      const now = Date.now();
      const isDouble = this._lastTap.id === nodeId && now - this._lastTap.time < 340;
      this._lastTap = { time: now, id: nodeId };

      this.cb.onSelect?.(si, ri);
      if (isDouble) {
        this.cb.onFocusEditor?.(si, ri);
        return;
      }

      const pos = this.positions[nodeId];
      if (pos) {
        this._dragNode = {
          id: nodeId,
          pointerId: e.pointerId,
          startClientX: e.clientX,
          startClientY: e.clientY,
          origX: pos.x,
          origY: pos.y,
          moved: false,
        };
      }
      return;
    }

    this._panning = true;
    this._panOrigin = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, px: this.panX, py: this.panY };
    this.viewport.classList.add("is-panning");
  }

  _onPointerMove(e) {
    if (this._pointers.has(e.pointerId)) {
      this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (this._pointers.size === 2) {
      const pts = [...this._pointers.values()];
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      this.setZoom(this._pinchStartZoom * (dist / this._pinchStartDist), midX, midY);
      return;
    }
    if (this._dragNode && e.pointerId === this._dragNode.pointerId) {
      const dx = (e.clientX - this._dragNode.startClientX) / this.zoom;
      const dy = (e.clientY - this._dragNode.startClientY) / this.zoom;
      if (!this._dragNode.moved && Math.hypot(dx, dy) < 5) return;
      this._dragNode.moved = true;
      const pos = this.positions[this._dragNode.id];
      if (pos) {
        pos.x = snap(this._dragNode.origX + dx, 12);
        pos.y = snap(this._dragNode.origY + dy, 12);
        this.render();
      }
      return;
    }
    if (this._panning && e.pointerId === this._panOrigin.pointerId) {
      this.panX = this._panOrigin.px + (e.clientX - this._panOrigin.x);
      this.panY = this._panOrigin.py + (e.clientY - this._panOrigin.y);
      this._applyTransform();
    }
  }

  _onPointerUp(e) {
    this._pointers.delete(e.pointerId);
    if (this._dragNode && e.pointerId === this._dragNode.pointerId) {
      const moved = this._dragNode.moved;
      this._dragNode = null;
      if (moved) this.cb.onPositionsChanged?.(this.positions);
    }
    if (this._panning && e.pointerId === this._panOrigin.pointerId) {
      this._panning = false;
      this.viewport.classList.remove("is-panning");
    }
  }
}
