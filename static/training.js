import { Chess } from "./vendor/chess.js";

export const trainingGroups = {
  KQK: "单后杀王", KRK: "单车杀王", KRRK: "双车杀王",
  KBBK: "双象杀王", KQRK: "后车杀王", KBNK: "马象杀王",
  kpk: "单兵与王", key: "关键格", opposition: "对王", promotion: "兵升变",
  passer: "通路兵", "rook-pawn": "边兵残局", "rook-endgame": "基础车兵残局",
  personal: "个人残局", mate1: "一步杀", mate2: "两步杀", mate3: "三步杀", tactics: "战术主题",
};

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const depthNames = ["", "一步杀", "两步杀", "三步杀"];
const mateFiles = ["mate1", "mate2", "mate3"];
const lineFrom = tree => Object.entries(tree).reduce((line, [move, children]) => {
  const candidate = [move, ...lineFrom(children)];
  return line.length >= candidate.length ? line : candidate;
}, []);
const opposite = side => side === "w" ? "b" : "w";
export const playUci = (board, uci) => board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });

function mirrored(fen) {
  const [ranks, side, castling, ep, half, full] = fen.split(" ");
  const swap = text => text.replace(/[a-z]/gi, c => c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase());
  const rights = swap(castling);
  return [
    swap(ranks.split("/").reverse().join("/")), opposite(side),
    [..."KQkq"].filter(flag => rights.includes(flag)).join("") || "-",
    ep === "-" ? ep : ep[0] + (9 - Number(ep[1])), half, full,
  ].join(" ");
}

function text(tag, content, className = "") {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = content;
  return element;
}

function winningSide(result) {
  return result === "1-0" ? "w" : result === "0-1" ? "b" : null;
}

export function elapsed(run) {
  return run.elapsed + (run.since === null ? 0 : Date.now() - run.since);
}

export class Training {
  records;
  files = new Map();
  pool = [];
  current = null;
  loading = 0;

  constructor(host) {
    this.host = host;
    this.records = host.get("training-progress", {});
    $("#training-start").onclick = () => this.startSelected();
    $("#drill-hint").onclick = () => this.hint();
    $("#drill-restart").onclick = () => this.launch(this.current.item);
    $("#drill-stop").onclick = () => {
      this.host.finish("*", "主动结束");
    };
    for (const field of ["category", "difficulty", "theme", "filter-side"]) {
      $("#training-" + field).onchange = () => this.select();
    }
  }

  load(name) {
    if (!this.files.has(name)) {
      this.files.set(name, fetch("/static/data/" + name + ".json").then(response => {
        if (!response.ok) throw new Error("无法加载题库。请检查连接后重试。");
        return response.json();
      }).catch(error => {
        this.files.delete(name);
        throw error;
      }));
    }
    return this.files.get(name);
  }

  async enter() {
    await this.select();
  }

  personal() {
    return this.host.get("personal-puzzles", []).map(item => ({
      ...item, title: item.name, type: "personal", group: "personal",
      turn: item.fen.split(" ")[1], goal: "play", difficulty: "basic",
      themes: ["个人残局"], hint: "观察双方的王、可推进的兵和可以交换的棋子。",
      explanation: "用自由练习探索不同应手，再对照 Stockfish 建议。",
      lesson: ["先比较双方子力与王的位置。", "检查对方的直接威胁，再形成自己的计划。"],
    }));
  }

  async select() {
    const loading = ++this.loading;
    const category = $("#training-category").value;
    $("#training-start").disabled = true;
    $("#training-load").textContent = "正在载入局面…";
    try {
      const tactics = mateFiles.includes(category) || category === "tactics";
      const candidates = category === "personal" ? this.personal() : tactics ?
        (await Promise.all((category === "tactics" ? mateFiles : [category]).map(file => this.load(file)))).flat() :
        (await this.load("endgames")).filter(item => item.group === category);
      if (loading !== this.loading) return;
      const themes = $("#training-theme");
      const previous = themes.value;
      const names = [...new Set(candidates.flatMap(item => item.themes))].sort((a, b) => a.localeCompare(b, "zh-CN"));
      themes.replaceChildren(new Option("全部主题", ""), ...names.map(name => new Option(name, name)));
      themes.value = names.includes(previous) ? previous : "";
      const level = $("#training-difficulty").value;
      const side = $("#training-filter-side").value;
      const pool = candidates.filter(item => (!level || item.difficulty === level) &&
        (!themes.value || item.themes.includes(themes.value)) && (!side || item.side === side));
      this.pool = pool;
      this.fillPositions(pool);
    } catch (error) {
      if (loading === this.loading) $("#training-load").textContent = error.message;
    }
  }

  fillPositions(pool) {
    $("#training-position").replaceChildren(...pool.map((item, index) => new Option(
      (index + 1) + " · " + item.title + (item.goal === "draw" ? " · 守和" : item.goal === "win" ? " · 获胜" : ""), item.id)));
    $("#training-start").disabled = !pool.length;
    const completed = pool.filter(item => this.records[item.id]?.completed).length;
    $("#training-load").textContent = pool.length ? completed + " / " + pool.length + " 已完成" : "这个类别还没有局面。";
  }

  settings() {
    return {
      type: $("#training-method").value,
      color: $("#training-color").value,
      limit: Math.min(200, Math.max(0, Number($("#training-limit").value) || 0)),
    };
  }

  startSelected() {
    const item = this.pool.find(puzzle => puzzle.id === $("#training-position").value);
    if (item) this.launch(item, this.settings());
  }

  launch(item, settings = this.current?.settings ?? this.settings()) {
    const color = settings.color === "original" || ["personal", "mate"].includes(item.type) ? item.side : settings.color;
    const fen = color === item.side ? item.fen : mirrored(item.fen);
    this.current = {
      item, settings: { ...settings }, color, fen, elapsed: 0, since: Date.now(),
      hints: 0, hintLevel: 0, errors: 0, arrow: null, hintText: "", pendingHint: false,
      finished: false, recorded: false,
    };
    this.host.start(this.current);
  }

  tree(game) {
    return game.moves.reduce((node, move) => node?.[move], this.current.item.solutions);
  }

  accepted(uci, game) {
    return this.current.item.type !== "mate" || Object.hasOwn(this.tree(game) || {}, uci);
  }

  feedback(message, wrong, game) {
    this.current.feedback = message;
    this.current.errors += Number(wrong);
    this.host.render();
  }

  defense(game) {
    const branches = Object.entries(this.tree(game) || {}).map(([move, children]) => [move, lineFrom(children).length]);
    const distance = Math.max(...branches.map(([, depth]) => depth));
    const longest = branches.filter(([, depth]) => depth === distance);
    const tries = this.records[this.current.item.id]?.attempts || 0;
    return longest[tries % longest.length]?.[0];
  }

  invalidateHint() {
    const run = this.current;
    if (!run) return;
    this.host.stopHint();
    run.pendingHint = false;
    run.hintLevel = 0;
    run.hintText = "";
    run.arrow = null;
  }

  afterMove(board, game) {
    const run = this.current;
    if (!run) return;
    this.invalidateHint();
    if (game.finished || board.isGameOver()) return;
    const used = this.playerMoves(game);
    if (run.item.type !== "mate" && run.settings.type === "challenge" && run.settings.limit && used >= run.settings.limit && board.turn() === run.color) {
      this.host.finish("*", "已达到挑战步数上限");
    }
  }

  finished(result, reason, game) {
    const run = this.current;
    if (!run || run.recorded) return;
    const playerWon = winningSide(result) === run.color;
    const ok = run.item.goal === "draw" ? result === "1/2-1/2" || playerWon :
      run.item.goal === "play" ? result !== "*" : playerWon;
    run.finished = true;
    run.success = ok;
    run.reason = reason;
    run.elapsed = elapsed(run);
    run.since = null;
    run.recorded = true;
    const tally = this.records[run.item.id] ?? { attempts: 0, completed: 0, hints: 0, ms: 0 };
    tally.first ??= ok && !run.errors;
    tally.attempts++;
    tally.completed += Number(ok);
    tally.hints += run.hints;
    tally.ms += run.elapsed;
    tally.last = { ok, hints: run.hints, ms: run.elapsed, moves: this.playerMoves(game), reason, at: Date.now() };
    this.records[run.item.id] = tally;
    this.host.put("training-progress", this.records);
  }

  playerMoves(game) {
    const starts = this.current.fen.split(" ")[1] === this.current.color;
    return Math.floor((game.moves.length + Number(starts)) / 2);
  }

  phase(game, board) {
    const { lesson, type } = this.current.item;
    if (!lesson) return 0;
    if (type !== "king") return Math.min(lesson.length - 1, Math.floor(this.playerMoves(game) / 3));
    const king = board.findPiece({ type: "k", color: opposite(this.current.color) })[0];
    const friend = board.findPiece({ type: "k", color: this.current.color })[0];
    if (!king || !friend) return 0;
    const edge = /[ah]/.test(king[0]) || /[18]/.test(king[1]);
    const near = Math.max(Math.abs(friend.charCodeAt(0) - king.charCodeAt(0)), Math.abs(friend[1] - king[1])) <= 2;
    if (edge && near) return lesson.length - 1;
    if (edge) return lesson.length - 2;
    return this.playerMoves(game) > 1 ? 1 : 0;
  }

  render(board, game) {
    const run = this.current;
    if (!run) return;
    const { item } = run;
    $("#drill-title").textContent = item.type === "mate" ? depthNames[item.mate] + " · " + item.title : item.title;
    $("#drill-feedback").textContent = run.feedback || "";
    $("#drill-goal").textContent = item.type === "mate" ? "在 " + item.mate + " 步内强制将杀。" : item.goal === "draw" ? "目标是守和。更好的实战结果也算完成。" :
      item.goal === "win" ? "目标是获胜。注意别把优势变成逼和。" : "自由探索这个自定义局面。";
    $("#drill-count").textContent = "已用 " + this.playerMoves(game) + " 步" +
      (run.settings.type === "challenge" && run.settings.limit ? " / " + run.settings.limit + " 步" : "");
    const lesson = $("#drill-lesson");
    lesson.hidden = !item.lesson || run.settings.type !== "lesson" || run.finished;
    const stage = this.phase(game, board);
    lesson.replaceChildren(...(item.lesson || []).map((line, index) => text("li", line, index === stage ? "current-step" : "")));
    $("#drill-hint").disabled = run.finished || run.pendingHint || game.thinking || board.turn() !== run.color;
    $("#drill-hint").textContent = run.pendingHint ? "Stockfish 计算中…" : run.hintLevel >= 4 ? item.type === "mate" ? "完整解法" : "再次分析" : "提示";
    $("#drill-explain").textContent = run.hintText;
    $("#drill-result").hidden = !run.finished;
    if (run.finished) {
      $("#drill-result").replaceChildren(text("h2", run.success ? "练习完成" : run.reason),
        text("p", "耗时 " + Math.round(run.elapsed / 1000) + " 秒 · 提示 " + run.hints + " 次"),
        text("p", item.explanation));
    }
    $("#drill-stop").hidden = run.finished;
    $("#drill-retry").hidden = !game.engineFailed || run.finished;
  }

  async hint() {
    const run = this.current;
    if (!run || run.pendingHint || $("#drill-hint").disabled) return;
    const level = run.hintLevel = Math.min(run.hintLevel + 1, 4);
    run.hints++;
    if (level === 1) {
      run.hintText = run.item.hint;
      this.host.render();
      return;
    }
    const board = this.host.board();
    const fen = board.fen();
    run.pendingHint = true;
    this.host.render();
    try {
      const tactic = run.item.type === "mate";
      const proof = tactic ? lineFrom(this.tree(this.host.game())) : null;
      const result = proof ? { best: proof[0], pv: proof } : await this.host.hint(fen);
      if (this.current !== run || this.host.board().fen() !== fen || !run.pendingHint) return;
      const move = playUci(new Chess(fen), result.best);
      run.arrow = { from: move.from, to: level >= 3 ? move.to : null };
      const line = this.sanLine(fen, result.pv || [result.best]);
      run.hintText = level === 4 ? (tactic ? "一条强制解法 " : "推荐变化 ") + line.join(" ") + "。 " + run.item.explanation :
        level === 3 ? "试试 " + move.san + "。" : "关注 " + move.from + " 的棋子。";
    } catch (error) {
      if (this.current === run && run.pendingHint) run.hintText = error.message;
    } finally {
      if (this.current === run && run.pendingHint) {
        run.pendingHint = false;
        this.host.render();
      }
    }
  }

  sanLine(fen, moves) {
    const clone = new Chess(fen);
    return moves.slice(0, 12).map(uci => playUci(clone, uci).san);
  }
}

// Retained for restarting existing local saves.
export const legacyPuzzles = [
  { name: "后与王 · 一步杀", fen: "7k/8/5KQ1/8/8/8/8/8 w - - 0 1", goal: "白方先走，在一步内将杀。", moves: 1 },
  { name: "车与王 · 一步杀", fen: "k7/8/1K6/8/8/8/8/7R w - - 0 1", goal: "白方先走，在一步内将杀。", moves: 1 },
  { name: "底线杀 · 一步杀", fen: "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1", goal: "白方先走，在一步内将杀。", moves: 1 },
  { name: "后对单王 · 练习将杀", fen: "8/6k1/8/8/4K3/8/8/3Q4 w - - 0 1", goal: "与电脑对弈，将杀对方的王。" },
  { name: "车对单王 · 练习将杀", fen: "8/6k1/8/8/4K3/8/8/3R4 w - - 0 1", goal: "与电脑对弈，练习用车和王将杀。" },
];
