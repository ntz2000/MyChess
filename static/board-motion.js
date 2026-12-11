export const motionTimes = { off: 0, fast: 100, normal: 180, slow: 300 };
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const easing = "cubic-bezier(.18,.76,.32,1)";

export function motionDuration(speed) {
  return document.hidden || reducedMotion.matches ? 0 : (motionTimes[speed] ?? motionTimes.normal);
}

export class BoardMotion {
  nodes = new Map();
  squares = [];
  frame = null;
  drag = null;

  constructor(board) {
    this.board = board;
    this.layer = document.createElement("div");
    this.layer.className = "piece-layer";
    this.layer.setAttribute("aria-hidden", "true");
    this.guide = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.guide.setAttribute("viewBox", "0 0 8 8");
    this.guide.setAttribute("aria-hidden", "true");
    this.guide.classList.add("board-guide");
    document.addEventListener("visibilitychange", () => { if (document.hidden) this.finish(); });
    reducedMotion.addEventListener("change", () => { if (reducedMotion.matches) this.finish(); });
  }

  mount(squares) {
    this.finish();
    this.cancelDrag(false);
    this.squares = squares;
    this.nodes.clear();
    this.layer.replaceChildren();
    this.frame = null;
    this.board.append(this.layer, this.guide);
  }

  finish() {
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

  setPiece(node, piece, delay) {
    const key = piece.color + piece.type;
    clearTimeout(node.changePiece);
    node.dataset.piece = key;
    const apply = () => { node.src = "/static/pieces/" + key + ".svg"; };
    if (delay) node.changePiece = setTimeout(apply, delay);
    else apply();
  }

  animate(node, keyframes, duration, options = {}) {
    if (!duration) return null;
    return node.animate(keyframes, { duration, easing, ...options });
  }

  transition(move, backwards, duration) {
    const capturedSquare = move.flags.includes("e") ? move.to[0] + move.from[1] : move.to;
    if (move.captured && !backwards) {
      const captured = this.nodes.get(capturedSquare);
      this.nodes.delete(capturedSquare);
      if (captured) {
        this.setPiece(captured, { color: move.color === "w" ? "b" : "w", type: move.captured }, 0);
        captured.classList.add("vanishing");
        const fade = this.animate(captured, [{ opacity: 1 }, { opacity: 0 }], duration * .65);
        if (fade) fade.onfinish = fade.oncancel = () => captured.remove();
        else captured.remove();
      }
    }
    const shift = (from, to, type, promotion = false) => {
      if (backwards) [from, to] = [to, from];
      const node = this.nodes.get(from);
      if (!node) return;
      const start = node.getBoundingClientRect();
      node.getAnimations().forEach(animation => animation.cancel());
      node.classList.remove("dragging");
      node.style.transform = "";
      this.position(node, to);
      const end = node.getBoundingClientRect();
      const offset = "translate(" + (start.left - end.left) + "px," + (start.top - end.top) + "px)";
      this.animate(node, [{ transform: offset, zIndex: 3 }, { transform: "none", zIndex: 3 }], duration);
      this.nodes.delete(from);
      this.nodes.set(to, node);
      this.setPiece(node, { color: move.color, type }, promotion && !backwards ? duration : 0);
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
    const snap = this.drag?.released && move?.from === this.drag.square;
    const undoTwo = difference === -2 && previous?.id === gameId && previous.moves.length === 2 &&
      previous.moves[1].after === previous.fen && previous.moves[0].before === fen;
    if (adjacent || undoTwo) {
      if (snap) this.drag = null;
      else this.cancelDrag(false);
      if (undoTwo) {
        for (const undo of [...previous.moves].reverse()) this.transition(undo, true, duration);
      } else {
        this.transition(move, backwards, snap ? Math.min(duration, 110) : duration);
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
    const at = square => {
      const index = this.squares.indexOf(square);
      return [index % 8 + .5, Math.floor(index / 8) + .5];
    };
    this.guide.replaceChildren();
    if (!move) return;
    const [x, y] = at(move.from);
    const svg = "http://www.w3.org/2000/svg";
    const ring = document.createElementNS(svg, "circle");
    for (const [name, value] of Object.entries({ cx: x, cy: y, r: .42, fill: "none", "stroke-width": .08 })) ring.setAttribute(name, value);
    this.guide.append(ring);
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
    this.guide.append(arrow);
  }

  beginDrag(square, x, y) {
    const node = this.nodes.get(square);
    if (!node) return;
    const start = node.getBoundingClientRect();
    node.getAnimations().forEach(animation => animation.cancel());
    const end = node.getBoundingClientRect();
    this.drag = { square, node, x, y, dx: start.left - end.left, dy: start.top - end.top };
    node.classList.add("dragging");
    this.moveDrag(x, y);
  }

  moveDrag(x, y) {
    if (!this.drag) return;
    const drag = this.drag;
    drag.node.style.transform = "translate(" + (drag.dx + x - drag.x) + "px," + (drag.dy + y - drag.y) + "px)";
  }

  cancelDrag(duration) {
    if (!this.drag) return;
    const { node } = this.drag;
    const from = node.style.transform;
    this.drag = null;
    node.classList.remove("dragging");
    node.style.transform = "";
    this.animate(node, [{ transform: from, zIndex: 3 }, { transform: "none", zIndex: 3 }], duration);
  }
}
