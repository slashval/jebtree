/**
 * Clean hierarchical flowchart layout for JebTree.
 * Keeps Character Lines and Player Choices neatly spaced and readable.
 */

export const STATE_W = 256;
export const STATE_H = 114;
export const REPLY_W = 224;
export const REPLY_H = 88;

const H_GAP = 40;
const V_GAP_STATE_TO_REPLY = 72;
const V_GAP_REPLY_TO_STATE = 82;
const TREE_GAP = 92;

export function stateNodeId(si) {
  return `S:${si}`;
}

export function replyNodeId(si, ri) {
  return `R:${si}:${ri}`;
}

export function isInternalTarget(tr, ownerName) {
  if (!tr || tr.exit) return false;
  const nd = (tr.next_dlg || "").trim().toLowerCase();
  const own = (ownerName || "").replace(/\.dlg$/i, "").trim().toLowerCase();
  return !nd || nd === own;
}

export function computeAutoLayout(dlg, ownerName = "") {
  const positions = {};
  const states = (dlg && dlg.states) || [];
  if (!states.length) return positions;

  const visitedStates = new Set();

  function buildStateTree(si) {
    visitedStates.add(si);
    const st = states[si];
    const replyTrees = [];
    const transitions = st.transitions || [];

    for (let ri = 0; ri < transitions.length; ri++) {
      const tr = transitions[ri];
      let childStateTree = null;
      if (isInternalTarget(tr, ownerName)) {
        const target = Number.parseInt(tr.next_state, 10);
        if (Number.isInteger(target) && target >= 0 && target < states.length && !visitedStates.has(target)) {
          childStateTree = buildStateTree(target);
        }
      }
      const subtreeW = Math.max(REPLY_W, childStateTree ? childStateTree.width : REPLY_W);
      replyTrees.push({
        id: replyNodeId(si, ri),
        child: childStateTree,
        width: subtreeW,
      });
    }

    let childrenWidth = 0;
    if (replyTrees.length) {
      childrenWidth = replyTrees.reduce((sum, r) => sum + r.width, 0) + H_GAP * (replyTrees.length - 1);
    }
    const totalW = Math.max(STATE_W, childrenWidth);
    return {
      id: stateNodeId(si),
      replies: replyTrees,
      width: totalW,
      childrenWidth,
    };
  }

  const roots = [];
  for (let i = 0; i < states.length; i++) {
    if (!visitedStates.has(i)) roots.push(buildStateTree(i));
  }

  function assignCoords(tree, leftX, topY) {
    const stateX = leftX + (tree.width - STATE_W) / 2;
    positions[tree.id] = { x: Math.round(stateX), y: Math.round(topY), w: STATE_W, h: STATE_H };

    if (!tree.replies.length) return;
    const replyTopY = topY + STATE_H + V_GAP_STATE_TO_REPLY;
    let cursorX = leftX + (tree.width - tree.childrenWidth) / 2;

    for (const rep of tree.replies) {
      const repX = cursorX + (rep.width - REPLY_W) / 2;
      positions[rep.id] = { x: Math.round(repX), y: Math.round(replyTopY), w: REPLY_W, h: REPLY_H };
      if (rep.child) {
        const childY = replyTopY + REPLY_H + V_GAP_REPLY_TO_STATE;
        assignCoords(rep.child, cursorX, childY);
      }
      cursorX += rep.width + H_GAP;
    }
  }

  let cursorX = 72;
  const startY = 72;
  for (const root of roots) {
    assignCoords(root, cursorX, startY);
    cursorX += root.width + TREE_GAP;
  }

  return positions;
}

export function computeBounds(positions) {
  const keys = Object.keys(positions);
  if (!keys.length) return { minX: 0, minY: 0, maxX: 800, maxY: 500, width: 800, height: 500 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const k of keys) {
    const p = positions[k];
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x + p.w > maxX) maxX = p.x + p.w;
    if (p.y + p.h > maxY) maxY = p.y + p.h;
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}
