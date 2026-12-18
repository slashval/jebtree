/**
 * Simple, friendly Interactive Playtester for writers.
 * Lets anyone read and click through their dialog scene just like playing the game.
 */

import { isInternalTarget } from "./layout.js";

function escapeHtml(s) {
  return (s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export class DialogPlaytester {
  constructor(containerEl, callbacks = {}) {
    this.el = containerEl;
    this.cb = callbacks;
    this.dlg = null;
    this.ownerName = "";
    this.project = null;
    this.playState = 0;
    this.ended = false;
    this.externalTarget = null;
    this.notes = [];

    this._bind();
  }

  setContext({ dlg, ownerName, project }) {
    this.dlg = dlg;
    this.ownerName = ownerName || "";
    this.project = project || null;
    if (this.playState >= ((dlg && dlg.states && dlg.states.length) || 0)) {
      this.playState = 0;
    }
    this.render();
  }

  jumpToState(stateIndex, note = "") {
    this.playState = Math.max(0, stateIndex || 0);
    this.ended = false;
    this.externalTarget = null;
    this.notes = note ? [note] : [];
    this.render();
  }

  restart() {
    this.jumpToState(0);
  }

  _bind() {
    this.el.addEventListener("click", (e) => {
      if (e.target.closest('[data-pt="restart"]')) {
        this.restart();
        return;
      }
      const replyBtn = e.target.closest("[data-pt-reply]");
      if (replyBtn) {
        this._chooseReply(Number.parseInt(replyBtn.dataset.ptReply, 10));
        return;
      }
      const extBtn = e.target.closest("[data-pt-open-ext]");
      if (extBtn) {
        this.cb.onOpenExternalDialog?.(extBtn.dataset.ptOpenExt);
      }
    });
  }

  _chooseReply(replyIdx) {
    const states = (this.dlg && this.dlg.states) || [];
    const st = states[this.playState];
    const tr = st?.transitions?.[replyIdx];
    if (!tr) return;

    const notes = [];
    if ((tr.action || "").trim()) notes.push(`Game Action: ${tr.action.trim()}`);
    if ((tr.journal_text || "").trim()) notes.push(`Journal Update: ${tr.journal_text.trim()}`);
    this.notes = notes;

    if (tr.exit) {
      this.ended = true;
      this.externalTarget = null;
      this.render();
      return;
    }

    if (!isInternalTarget(tr, this.ownerName)) {
      this.ended = false;
      this.externalTarget = {
        dlg: (tr.next_dlg || "").trim(),
        state: Number.parseInt(tr.next_state, 10) || 0,
      };
      this.render();
      return;
    }

    this.ended = false;
    this.externalTarget = null;
    this.playState = Number.parseInt(tr.next_state, 10) || 0;
    this.cb.onStepState?.(this.playState);
    this.render();
  }

  _resolvePlateUrl(st) {
    const plate =
      (st && st.scene_plate && st.scene_plate.trim()) ||
      (this.dlg && this.dlg.scene_plate && this.dlg.scene_plate.trim()) ||
      (this.project?.dialog_view?.scene_plate) ||
      "";
    if (!plate || !this.project) return "";

    if (this.project.githubBaseUrl) {
      const match = (this.project.scene_plates || []).find((p) => p.toLowerCase() === plate.toLowerCase());
      if (match) return `${this.project.githubBaseUrl}/override/${encodeURIComponent(match)}.png`;
    }
    if (this.project.clproj_path) {
      const match = (this.project.scene_plates || []).find((p) => p.toLowerCase() === plate.toLowerCase());
      if (match) {
        return `/api/asset?project=${encodeURIComponent(this.project.clproj_path)}&name=${encodeURIComponent(match)}`;
      }
    }
    return "";
  }

  render() {
    const promptEl = this.el.querySelector(".pt-prompt");
    const metaEl = this.el.querySelector(".pt-meta");
    const repliesEl = this.el.querySelector(".pt-replies");
    const plateWrap = this.el.querySelector(".pt-plate-wrap");
    if (!promptEl || !metaEl || !repliesEl) return;

    const states = (this.dlg && this.dlg.states) || [];
    if (!states.length) {
      if (plateWrap) plateWrap.hidden = true;
      promptEl.innerHTML = `<div class="pt-muted">Open or create a scene to test it here.</div>`;
      metaEl.innerHTML = "";
      repliesEl.innerHTML = "";
      return;
    }

    if (this.ended) {
      if (plateWrap) plateWrap.hidden = true;
      promptEl.innerHTML = `
        <div class="pt-end-title">End of Conversation</div>
        <div class="pt-muted">Click <strong>Restart</strong> to play through from Line 1 again.</div>
      `;
      metaEl.innerHTML = this.notes.map((n) => `<div class="pt-note">${escapeHtml(n)}</div>`).join("");
      repliesEl.innerHTML = "";
      return;
    }

    if (this.externalTarget) {
      if (plateWrap) plateWrap.hidden = true;
      promptEl.innerHTML = `
        <div class="pt-end-title">Continues in ${escapeHtml(this.externalTarget.dlg.toLowerCase())}.dlg</div>
        <div class="pt-muted">This choice switches to another dialog file (Line ${this.externalTarget.state + 1}).</div>
        <button type="button" class="btn btn-sm btn-primary" data-pt-open-ext="${escapeHtml(this.externalTarget.dlg)}">
          Open ${escapeHtml(this.externalTarget.dlg.toLowerCase())}.dlg
        </button>
      `;
      metaEl.innerHTML = this.notes.map((n) => `<div class="pt-note">${escapeHtml(n)}</div>`).join("");
      repliesEl.innerHTML = "";
      return;
    }

    const st = states[this.playState];
    if (!st) {
      if (plateWrap) plateWrap.hidden = true;
      promptEl.innerHTML = `<div class="pt-end-title">Line ${this.playState + 1} not found</div>`;
      metaEl.innerHTML = "";
      repliesEl.innerHTML = "";
      return;
    }

    const plateUrl = this._resolvePlateUrl(st);
    if (plateWrap) {
      if (plateUrl) {
        plateWrap.hidden = false;
        const img = plateWrap.querySelector("img");
        if (img && img.dataset.src !== plateUrl) {
          img.src = plateUrl;
          img.dataset.src = plateUrl;
        }
      } else {
        plateWrap.hidden = true;
      }
    }

    promptEl.innerHTML = `
      <div class="pt-line-tag">Line ${this.playState + 1}</div>
      <div class="pt-speech">${escapeHtml(st.text || "(Empty line)")}</div>
    `;

    metaEl.innerHTML = this.notes.map((n) => `<div class="pt-note">${escapeHtml(n)}</div>`).join("");

    const transitions = st.transitions || [];
    if (!transitions.length) {
      repliesEl.innerHTML = `<div class="pt-muted">No player choices on this line yet.</div>`;
      return;
    }

    repliesEl.innerHTML = transitions
      .map((tr, i) => {
        const lbl = (tr.text || "").trim() || "(Continue)";
        const tag = tr.exit
          ? `<span class="pt-dest is-end">End</span>`
          : !isInternalTarget(tr, this.ownerName)
            ? `<span class="pt-dest is-ext">${escapeHtml(tr.next_dlg)}</span>`
            : `<span class="pt-dest">Line ${(Number.parseInt(tr.next_state, 10) || 0) + 1}</span>`;
        return `
          <button type="button" class="pt-choice" data-pt-reply="${i}">
            <span class="pt-choice-num">${i + 1}</span>
            <span class="pt-choice-txt">${escapeHtml(lbl)}</span>
            ${tag}
          </button>
        `;
      })
      .join("");
  }
}
