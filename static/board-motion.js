export const motionTimes = { off: 0, fast: 160, normal: 285, slow: 380 };
export const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const easing = "cubic-bezier(.36,.16,.31,1)";

const settleEasing = "cubic-bezier(.21,.73,.31,1)";
const transform = (x = 0, y = 0, scale = 1) => "translate3d(" + x + "px," + y + "px,0) scale(" + scale + ")";

export function motionDuration(speed, followSystem = true) {
  return document.hidden || followSystem && reducedMotion.matches ? 0 : (motionTimes[speed] ?? motionTimes.normal);
}

export class BoardMotion {
  nodes = new Map();
  squares = [];
  frame = null;
  drag = null;
  followSystem = true;

  constructor(board) {
    this.board = board;
    this.layer = document.createElement("div");
    this.layer.className = "piece-layer";
    this.layer.setAttribute("aria-hidden", "true");
    this.guide = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.guide.setAttribute("viewBox", "0 0 8 8");
    this.guide.setAttribute("aria-hidden", "true");
    this.guide.classList.add("board-guide");
    this.annotations = this.guide.cloneNode(false);
    this.annotations.classList.replace("board-guide", "board-marks");
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.finish();
        this.cancelDrag(0);
      }
    });
    reducedMotion.addEventListener("change", () => { if (this.followSystem && reducedMotion.matches) this.finish(); });
  }

  mount(squares) {
    this.finish();
    this.cancelDrag(false);
    this.squares = squares;
    this.nodes.clear();
    this.layer.replaceChildren();
    this.frame = null;
    this.lastGuide = null;
    this.guide.replaceChildren();
    this.annotations.replaceChildren();
    this.board.append(this.layer, this.guide, this.annotations);
  }

  finish() {
    this.landing?.cancel();
    for (const animation of this.layer.getAnimations({ subtree: true })) animation.finish();
  }

  position(node, square) {
    const index = this.squares.indexOf(square);
    node.dataset.pieceSquare = square;
    node.style.left = (index % 8) * 12.5 + "%";
    node.style.top = Math.floor(index / 8) * 12.5 + "%";
  }

  create(square, piece) {
    const node = document.createElement("img");
    node.draggable = false;
    node.alt = "";
    node.className = "board-piece";
    this.setPiece(node, piece, 0);
    this.position(node, square);
    this.layer.append(node);
    return node;
  }

  setPiece(node, piece, movement) {
    const key = piece.color + piece.type;
    const source = "/static/pieces/" + key + ".svg";
    node.dataset.piece = key;
    const apply = () => {
      if (node.dataset.piece === key && node.getAttribute("src") !== source) node.src = source;
    };
    if (movement) movement.finished.then(apply, apply);
    else apply();
  }

  animate(node, keyframes, duration, options = {}) {
    if (!duration) return null;
    return node.animate(keyframes, { duration, easing, ...options });
  }

  transition(move, backwards, baseDuration, bounds, settling = false) {
    const fromIndex = this.squares.indexOf(move.from);
    const toIndex = this.squares.indexOf(move.to);
    const distance = Math.hypot(fromIndex % 8 - toIndex % 8, Math.floor(fromIndex / 8) - Math.floor(toIndex / 8));
    const duration = settling ? Math.min(baseDuration, 185) :
      baseDuration ? Math.round(baseDuration + Math.min(baseDuration / 4, (distance - 1) * 21)) : 0;
    const capturedSquare = move.flags.includes("e") ? move.to[0] + move.from[1] : move.to;
    if (move.captured && !backwards) {
      const captured = this.nodes.get(capturedSquare);
      this.nodes.delete(capturedSquare);
      if (captured) {
        this.setPiece(captured, { color: move.color === "w" ? "b" : "w", type: move.captured }, 0);
        captured.classList.add("vanishing");
        const fade = this.animate(captured, [{ opacity: 1 }, { opacity: 0 }], duration * .37,
          { delay: duration * .56, fill: "forwards" });
        if (fade) fade.onfinish = fade.oncancel = () => captured.remove();
        else captured.remove();
      }
    }
    const shift = (from, to, type, promotion = false) => {
      if (backwards) [from, to] = [to, from];
      const node = this.nodes.get(from);
      if (!node) return;
      const start = duration && node.getBoundingClientRect();
      node.getAnimations().forEach(animation => animation.cancel());
      node.classList.remove("dragging");
      node.style.transform = "";
      this.position(node, to);
      const index = this.squares.indexOf(to);
      const width = bounds.width / 8;
      const height = bounds.height / 8;
      const offset = start && transform(
        start.left + start.width / 2 - bounds.left - (index % 8 + .5) * width,
        start.top + start.height / 2 - bounds.top - (Math.floor(index / 8) + .5) * height,
        start.width / width,
      );
      const frames = [{ transform: offset, zIndex: 3 }, { transform: transform(), zIndex: 3 }];
      if (settling) frames.splice(1, 0, { transform: transform(0, 0, .985), zIndex: 3, offset: .72 });
      const movement = this.animate(node, frames, duration, settling ? { easing: settleEasing } : {});
      this.nodes.delete(from);
      this.nodes.set(to, node);
      this.setPiece(node, { color: move.color, type }, promotion && !backwards ? movement : null);
    };
    shift(move.from, move.to, backwards ? move.piece : move.promotion || move.piece, Boolean(move.promotion));
    if (/[kq]/.test(move.flags)) {
      const rank = move.from[1];
      const kingSide = move.flags.includes("k");
      shift((kingSide ? "h" : "a") + rank, (kingSide ? "f" : "d") + rank, "r");
    }
    if (move.captured && backwards) {
      const node = this.create(capturedSquare, { color: move.color === "w" ? "b" : "w", type: move.captured });
      this.nodes.set(capturedSquare, node);
      this.animate(node, [{ opacity: 0 }, { opacity: 1 }], duration);
    }
    return duration;
  }

  markLanding(square, duration) {
    this.landing?.cancel();
    if (!duration) return;
    const cell = this.board.children[this.squares.indexOf(square)];
    this.landing = this.animate(cell, [
      { boxShadow: "inset 0 0 0 2px rgb(87 103 40 / 0)" },
      { boxShadow: "inset 0 0 0 2px rgb(87 103 40 / .75)", offset: .18 },
      { boxShadow: "inset 0 0 0 2px rgb(87 103 40 / 0)" },
    ], 210, { delay: duration * .82 });
  }

  draw(board, gameId, ply, record, duration) {
    const fen = board.fen();
    const previous = this.frame;
    if (previous?.fen === fen && previous.id === gameId && previous.ply === ply) return;
    this.frame = { fen, id: gameId, ply };
    const difference = ply - previous?.ply;
    const backwards = difference === -1;
    const move = backwards ? previous?.moves.at(-1) : record[ply - 1];
    this.frame.moves = record.slice(Math.max(0, ply - 2), ply);
    const adjacent = previous?.id === gameId && Math.abs(difference) === 1 &&
      move?.[backwards ? "after" : "before"] === previous.fen && move?.[backwards ? "before" : "after"] === fen;
    const snap = !backwards && this.drag?.released && move?.from === this.drag.square;
    const undoTwo = difference === -2 && previous?.id === gameId && previous.moves.length === 2 &&
      previous.moves[1].after === previous.fen && previous.moves[0].before === fen;
    if (adjacent || undoTwo) {
      const bounds = this.layer.getBoundingClientRect();
      if (snap) this.drag = null;
      else this.cancelDrag(0);
      if (undoTwo) {
        for (const undo of [...previous.moves].reverse()) this.transition(undo, true, duration, bounds);
      } else {
        const travel = this.transition(move, backwards, duration, bounds, snap);
        this.markLanding(backwards ? move.from : move.to, travel);
      }
    } else {
      this.cancelDrag(false);
      this.finish();
    }
    for (const square of this.squares) {
      const piece = board.get(square);
      const node = this.nodes.get(square);
      if (node && node.dataset.piece === (piece ? piece.color + piece.type : "")) continue;
      if (node) {
        node.remove();
        this.nodes.delete(square);
      }
      if (piece) this.nodes.set(square, this.create(square, piece));
    }
  }

  arrow(move) {
    if (move === this.lastGuide) return;
    this.lastGuide = move;
    this.guide.replaceChildren();
    if (move) this.drawMark(this.guide, move);
  }

  marks(marks) {
    this.annotations.replaceChildren();
    for (const { by, squares } of marks) {
      const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
      group.dataset.by = by;
      group.dataset.squares = squares;
      this.drawMark(group, { from: squares.slice(0, 2), to: squares.slice(2) });
      this.annotations.append(group);
    }
  }

  drawMark(layer, move) {
    const at = square => {
      const index = this.squares.indexOf(square);
      return [index % 8 + .5, Math.floor(index / 8) + .5];
    };
    const [x, y] = at(move.from);
    const svg = "http://www.w3.org/2000/svg";
    const ring = document.createElementNS(svg, "circle");
    for (const [name, value] of Object.entries({ cx: x, cy: y, r: .42, fill: "none", "stroke-width": .08 })) ring.setAttribute(name, value);
    layer.append(ring);
    if (!move.to) return;
    const [toX, toY] = at(move.to);
    const distance = Math.hypot(toX - x, toY - y);
    const dx = (toX - x) / distance;
    const dy = (toY - y) / distance;
    const tip = [toX - dx * .07, toY - dy * .07];
    const tail = [x + dx * .25, y + dy * .25];
    const head = [tip[0] - dx * .35, tip[1] - dy * .35];
    const arrow = document.createElementNS(svg, "path");
    arrow.setAttribute("d", "M" + tail.join(" ") + " L" + head.join(" ") +
      " M" + (head[0] + dy * .17) + " " + (head[1] - dx * .17) + " L" + tip.join(" ") +
      " L" + (head[0] - dy * .17) + " " + (head[1] + dx * .17) + " Z");
    arrow.setAttribute("stroke-width", ".13");
    layer.append(arrow);
  }

  beginDrag(square, x, y, lift) {
    const node = this.nodes.get(square);
    if (!node) return;
    const start = node.getBoundingClientRect();
    node.getAnimations().forEach(animation => animation.cancel());
    const end = node.getBoundingClientRect();
    this.drag = { square, node, x, y, scale: lift ? 1.08 : 1, frame: 0,
      dx: start.left + start.width / 2 - end.left - end.width / 2,
      dy: start.top + start.height / 2 - end.top - end.height / 2 };
    node.classList.add("dragging");
    this.moveDrag(x, y, true);
  }

  moveDrag(x, y, flush = false) {
    const drag = this.drag;
    if (!drag) return;
    drag.offset = transform(drag.dx + x - drag.x, drag.dy + y - drag.y, drag.scale);
    if (flush) {
      cancelAnimationFrame(drag.frame);
      drag.frame = 0;
      drag.node.style.transform = drag.offset;
    } else if (!drag.frame) {
      drag.frame = requestAnimationFrame(() => {
        drag.frame = 0;
        drag.node.style.transform = drag.offset;
      });
    }
  }

  cancelDrag(duration) {
    if (!this.drag) return;
    const { node, frame } = this.drag;
    cancelAnimationFrame(frame);
    const from = node.style.transform;
    this.drag = null;
    node.classList.remove("dragging");
    node.style.transform = "";
    this.animate(node, [{ transform: from, zIndex: 3 }, { transform: transform(), zIndex: 3 }],
      duration, { easing: settleEasing });
  }
}
