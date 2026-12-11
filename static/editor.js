import { Chess } from "./vendor/chess.js";

const start = new Chess().fen();
const files = "abcdefgh";
const flags = [
  ["K", "e1", "h1", "K", "R"], ["Q", "e1", "a1", "K", "R"],
  ["k", "e8", "h8", "k", "r"], ["q", "e8", "a8", "k", "r"],
];

function parseFen(raw) {
  const fields = raw.trim().split(/\s+/);
  const [placement, turn, castling, ep, half, full] = fields;
  if (fields.length !== 6 || !/^[wb]$/.test(turn) || !/^(?:-|K?Q?k?q?)$/.test(castling) ||
      !/^(?:-|[a-h][36])$/.test(ep)) throw new Error("FEN 必须包含棋子、走棋方、易位权、过路兵和两个回合字段。");
  if (![half, full].every(n => /^\d+$/.test(n) && Number.isSafeInteger(Number(n))) || Number(full) < 1) {
    throw new Error("半回合计数应为非负整数，完整回合数应至少为 1。");
  }
  const rows = placement.split("/");
  const pieces = {};
  if (rows.length !== 8) throw new Error("FEN 棋盘必须有八条横线。");
  for (const [index, row] of rows.entries()) {
    if (!/^[prnbqkPRNBQK1-8]+$/.test(row) || /\d\d/.test(row)) throw new Error("FEN 横线包含无效棋子或空格计数。");
    let file = 0;
    for (const symbol of row) {
      if (/[1-8]/.test(symbol)) file += Number(symbol);
      else pieces[files[file++] + (8 - index)] = symbol;
    }
    if (file !== 8) throw new Error("FEN 每条横线必须恰好有八格。");
  }
  return { pieces, turn, castling, ep, half: String(Number(half)), full: String(Number(full)) };
}

function encodeFen({ pieces, turn, castling, ep, half, full }) {
  const rows = Array.from({ length: 8 }, (_, index) =>
    [...files].map(file => pieces[file + (8 - index)] || ".").join("").replace(/\.+/g, gap => gap.length));
  return [rows.join("/"), turn, castling || "-", ep || "-", half, full].join(" ");
}

export function validFen(raw = "") {
  const data = parseFen(raw || start);
  const { pieces, turn, castling, ep, half } = data;
  const kings = ["K", "k"].map(king => Object.keys(pieces).filter(square => pieces[square] === king));
  if (kings.some(side => side.length !== 1)) throw new Error("双方各需要恰好一个王。");
  const [[white], [black]] = kings;
  if (Math.max(Math.abs(files.indexOf(white[0]) - files.indexOf(black[0])), Math.abs(white[1] - black[1])) <= 1) {
    throw new Error("双方的王不能相邻。");
  }
  if (Object.entries(pieces).some(([square, piece]) => /[18]/.test(square[1]) && /p/i.test(piece))) {
    throw new Error("兵不能放在第一或第八横线。");
  }
  for (const regex of [/[A-Z]/, /[a-z]/]) {
    const side = Object.values(pieces).filter(piece => regex.test(piece));
    if (side.length > 16 || side.filter(piece => /p/i.test(piece)).length > 8) {
      throw new Error("每方最多十六个棋子，其中兵最多八个。");
    }
  }
  for (const [flag, king, rook, k, r] of flags) {
    if (castling.includes(flag) && (pieces[king] !== k || pieces[rook] !== r)) throw new Error("易位权与王、车的初始位置不符。");
  }
  if (ep !== "-") {
    const file = ep[0];
    const whiteMoves = turn === "w";
    if (ep[1] !== (whiteMoves ? "6" : "3") || pieces[ep] || pieces[file + (whiteMoves ? "7" : "2")] ||
        pieces[file + (whiteMoves ? "5" : "4")] !== (whiteMoves ? "p" : "P") || Number(half) !== 0) {
      throw new Error("过路兵目标与上一步兵走两格的局面不符，半回合计数须为 0。");
    }
  }
  const fen = encodeFen(data);
  const board = new Chess(fen);
  const checkedWhite = board.isAttacked(white, "b");
  const checkedBlack = board.isAttacked(black, "w");
  if (checkedWhite && checkedBlack) throw new Error("双方不能同时被将军。");
  if (turn === "w" ? checkedBlack : checkedWhite) throw new Error("未轮到走棋的一方不能被将军。");
  if (board.isGameOver()) throw new Error("这个局面已经结束，请调整棋子或回合计数。");
  return fen;
}

export class Editor {
  data = parseFen(start);
  stack = [];
  future = [];
  tool = null;
  source = null;
  fen() { return encodeFen(this.data); }
  get(square) {
    const piece = this.data.pieces[square];
    return piece ? { color: /[A-Z]/.test(piece) ? "w" : "b", type: piece.toLowerCase() } : null;
  }
  isCheck() { return false; }

  commit(next) {
    if (encodeFen(next) === this.fen()) return;
    this.stack.push(this.data);
    this.future = [];
    this.data = next;
  }

  rewind(redo) {
    const [from, to] = redo ? [this.future, this.stack] : [this.stack, this.future];
    if (!from.length) return;
    to.push(this.data);
    this.data = from.pop();
    this.source = null;
  }

  load(fen) {
    this.commit(parseFen(fen));
    this.source = null;
  }

  place(to, from = this.source, tool = this.tool) {
    const pieces = { ...this.data.pieces };
    if (from && from !== to) {
      pieces[to] = pieces[from];
      delete pieces[from];
    } else if (tool === "erase") delete pieces[to];
    else if (tool) pieces[to] = tool;
    const castling = flags.filter(([flag, king, rook, k, r]) =>
      this.data.castling.includes(flag) && pieces[king] === k && pieces[rook] === r).map(([flag]) => flag).join("") || "-";
    this.commit({ ...this.data, pieces, castling });
    this.source = null;
  }

  click(square) {
    if (this.tool || this.source && this.source !== square) this.place(square);
    else this.source = this.source === square || !this.get(square) ? null : square;
  }
}
