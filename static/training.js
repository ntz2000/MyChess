import { Chess } from "./vendor/chess.js";

export const trainingGroups = {
  KQK: "单后杀王", KRK: "单车杀王", KRRK: "双车杀王",
  KBBK: "双象杀王", KQRK: "后车杀王", KBNK: "马象杀王",
  kpk: "单兵与王", key: "关键格", opposition: "对王", promotion: "兵升变",
  passer: "通路兵", "rook-pawn": "边兵残局", "rook-endgame": "基础车兵残局",
  personal: "个人残局",
};

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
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
    $("#training-category").onchange = () => this.select();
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
      const pool = category === "personal" ? this.personal() : (await this.load("endgames")).filter(item => item.group === category);
      if (loading !== this.loading) return;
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
    const color = settings.color === "original" || item.type === "personal" ? item.side : settings.color;
    const fen = color === item.side ? item.fen : mirrored(item.fen);
    this.current = {
      item, settings: { ...settings }, color, fen, elapsed: 0, since: Date.now(),
      hints: 0, hintLevel: 0, errors: 0, arrow: null, hintText: "", pendingHint: false,
      finished: false, recorded: false,
    };
    this.host.start(this.current);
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
    const used = Math.ceil(game.moves.length / 2);
    if (run.settings.type === "challenge" && run.settings.limit && used >= run.settings.limit && board.turn() === run.color) {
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
    $("#drill-title").textContent = item.title;
    $("#drill-goal").textContent = item.goal === "draw" ? "目标是守和。更好的实战结果也算完成。" :
      item.goal === "win" ? "目标是获胜。注意别把优势变成逼和。" : "自由探索这个自定义局面。";
    $("#drill-count").textContent = "已用 " + this.playerMoves(game) + " 步" +
      (run.settings.type === "challenge" && run.settings.limit ? " / " + run.settings.limit + " 步" : "");
    const lesson = $("#drill-lesson");
    lesson.hidden = run.settings.type !== "lesson" || run.finished;
    const stage = this.phase(game, board);
    lesson.replaceChildren(...item.lesson.map((line, index) => text("li", line, index === stage ? "current-step" : "")));
    $("#drill-hint").disabled = run.finished || run.pendingHint || game.thinking || board.turn() !== run.color;
    $("#drill-hint").textContent = run.pendingHint ? "Stockfish 计算中…" : run.hintLevel >= 4 ? "再次分析" : "提示";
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
      const result = await this.host.hint(fen);
      if (this.current !== run || this.host.board().fen() !== fen || !run.pendingHint) return;
      const move = playUci(new Chess(fen), result.best);
      run.arrow = { from: move.from, to: level >= 3 ? move.to : null };
      const line = this.sanLine(fen, result.pv || [result.best]);
      run.hintText = level === 4 ? "推荐变化 " + line.join(" ") + "。 " + run.item.explanation :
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
