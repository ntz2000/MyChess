import { randomHex } from "./random-id.js";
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
const materials = { KQK: "Q", KRK: "R", KRRK: "RR", KBBK: "BB", KQRK: "QR", KBNK: "BN" };
const dailyGroups = [...mateFiles, "king"];
const dailyDefaults = { counts: [3, 3, 1, 1], difficulty: "" };
const percent = (a, b) => b ? Math.round(a * 100 / b) + "%" : "—";

function localDay(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, "0")).join("-");
}

function hash(text) {
  let code = 2166136261;
  for (const character of text) code = Math.imul(code ^ character.codePointAt(0), 16777619);
  return code >>> 0;
}
function lineFrom(tree, attacker = true) {
  let line = [];
  for (const [move, children] of Object.entries(tree)) {
    const option = [move, ...lineFrom(children, !attacker)];
    if (!line.length || (attacker ? option.length < line.length : option.length > line.length)) line = option;
  }
  return line;
}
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

// Keep the domain in sync with tools/verify_random_endgames.py. The stronger
// side starts, and no attacking piece touches the defending king.
function generatedItem(template, squares, side = "w") {
  const pieces = "Kk" + materials[template.group];
  const cells = Array(64).fill(".");
  squares.forEach((square, index) => { cells[square] = pieces[index]; });
  const ranks = Array.from({ length: 8 }, (_, i) => cells.slice(i * 8, i * 8 + 8).join("").replace(/\.+/g, gap => gap.length));
  const fen = ranks.join("/") + " w - - 0 1";
  return { ...template, id: ["random", template.group, side, ...squares].join("-"), fen: side === "w" ? fen : mirrored(fen),
    title: template.title + " · 随机", type: "generated", side, turn: side, source: "random/syzygy" };
}

export function generateKing(template, used, side = "w") {
  const material = materials[template.group];
  const x = s => s % 8, y = s => Math.floor(s / 8);
  for (let attempt = 0; attempt < 500; attempt++) {
    const squares = Array.from({ length: material.length + 2 }, () => Math.floor(Math.random() * 64));
    if (new Set(squares).size !== squares.length) continue;
    const [, king, a, b] = squares;
    if (material === "BN" && Math.min(x(b), y(b), 7 - x(b), 7 - y(b)) < 2) continue;
    if (squares.some(s => s !== king && Math.max(Math.abs(x(s) - x(king)), Math.abs(y(s) - y(king))) < 2)) continue;
    if (material === "BB" && (x(a) + y(a) + x(b) + y(b)) % 2 === 0) continue;
    if (["BB", "RR"].includes(material) && a > b) [squares[2], squares[3]] = [b, a];
    const item = generatedItem(template, squares);
    if (used.has(item.fen)) continue;
    const board = new Chess(item.fen);
    const defender = board.findPiece({ color: "b", type: "k" })[0];
    if (board.isAttacked(defender, "w") || board.isGameOver() || board.moves().some(san => san.endsWith("#"))) continue;
    used.add(item.fen);
    return side === "b" ? generatedItem(template, squares, side) : item;
  }
  throw new Error("本次未能生成新局面，请重试。");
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
  queue = [];
  batch = {};
  cursor = 0;
  quantity = 0;

  constructor(host) {
    this.host = host;
    this.records = host.get("training-progress", {});
    $("#training-start").onclick = () => this.startSelected();
    $("#training-generate").onclick = () => this.generate().catch(host.report);
    $("#drill-hint").onclick = () => this.hint();
    $("#drill-restart").onclick = () => {
      if (!this.current.finished) this.host.finish("*", "重新开始");
      this.launch(this.current.item);
    };
    $("#drill-prev").onclick = () => this.step(-1);
    $("#drill-next").onclick = () => this.step(1);
    $("#drill-skip").onclick = () => { this.host.finish("*", "跳过"); this.step(1); };
    $("#drill-favorite").onclick = () => this.toggleFavorite();
    $("#training-resume").onclick = () => this.resume().catch(host.report);
    $("#drill-errors").onclick = () => { $("#training-category").value = "errors"; host.center(); };
    $("#daily-settings").onsubmit = event => {
      event.preventDefault();
      const form = event.currentTarget;
      const data = new FormData(form);
      const config = { counts: dailyGroups.map(group => Number(data.get(group))), difficulty: data.get("difficulty") };
      this.daily(config).then(() => {
        host.put("daily-settings", config);
        this.select();
      }).catch(error => { $("#daily-error").textContent = error.message; });
    };
    $("#training-category-list").onclick = event => {
      const category = event.target.closest("[data-training-category]")?.dataset.trainingCategory;
      if (category) { $("#training-category").value = category; this.select(); }
    };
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
    const resume = this.host.get("training-session");
    $("#training-resume").hidden = !resume;
    $("#training-resume").textContent = resume?.run.finished ? "查看上次训练" : "继续上次训练";
    const config = this.host.get("daily-settings", dailyDefaults);
    const form = $("#daily-settings");
    dailyGroups.forEach((group, i) => { form.elements[group].value = config.counts[i]; });
    form.elements.difficulty.value = config.difficulty;
    await this.select();
  }

  async metadata() {
    const index = await this.load("index");
    const generated = this.host.get("generated-ids", []).map(id => {
      const [, group, side] = id.split("-");
      return { ...index.find(item => item.group === group), id, side, type: "generated", title: trainingGroups[group] + " · 随机" };
    });
    return [...index, ...this.personal(), ...generated];
  }

  async materialize(entries) {
    const names = [...new Set(entries.map(item => item.file).filter(Boolean))];
    const data = [...(await Promise.all(names.map(name => this.load(name)))).flat(), ...this.personal()];
    const items = new Map(data.map(item => [item.id, item]));
    return entries.map(item => {
      if (item.type !== "generated") return items.get(item.id);
      const [, group, side, ...coords] = item.id.split("-");
      return generatedItem(data.find(entry => entry.group === group), coords.map(Number), side);
    }).filter(Boolean);
  }

  async daily(update) {
    const date = localDay();
    const active = this.host.get("daily-list");
    const metadata = await this.metadata();
    if (!update && active?.date === date) return active.ids.map(id => metadata.find(item => item.id === id)).filter(Boolean);
    const config = update || this.host.get("daily-settings", dailyDefaults);
    if (!config.counts.some(Boolean)) throw new Error("每天至少选择一道题。");
    const selected = dailyGroups.flatMap((group, index) => {
      const candidates = metadata.filter(item => (item.group === group || item.type === group) &&
        (!config.difficulty || config.difficulty === item.difficulty));
      if (candidates.length < config.counts[index]) {
        throw new Error((trainingGroups[group] || "基础杀王") + "在所选难度只有 " + candidates.length + " 道题。");
      }
      return candidates.sort((a, b) => hash(date + a.id) - hash(date + b.id) || a.id.localeCompare(b.id)).slice(0, config.counts[index]);
    });
    this.host.put("daily-list", { date, ids: selected.map(item => item.id) });
    $("#daily-error").textContent = "";
    return selected;
  }

  stats(items) {
    const attempted = items.filter(item => this.records[item.id]?.attempts);
    return {
      completed: items.filter(item => this.records[item.id]?.completed).length,
      first: percent(attempted.filter(item => this.records[item.id].first).length, attempted.length),
    };
  }

  streak() {
    const days = this.host.get("training-days", []);
    const date = new Date();
    if (!days.includes(localDay(date))) date.setDate(date.getDate() - 1);
    let count = 0;
    while (days.includes(localDay(date))) {
      count++;
      date.setDate(date.getDate() - 1);
    }
    return count;
  }

  renderCenter(items) {
    const groups = Object.entries(trainingGroups).filter(([group]) => group !== "tactics");
    groups.unshift(["king", "基础杀王"], ["pawn", "兵残局"], ["tactics", "战术主题练习"],
      ["daily", "每日练习"], ["favorites", "我的收藏"], ["errors", "错题重练"]);
    const favorites = this.host.get("training-favorites", []);
    const daily = this.host.get("daily-list");
    const counts = items.reduce((sum, item) => sum + (this.records[item.id]?.attempts || 0), 0);
    $("#training-stats").textContent = "累计 " + counts + " 次练习 · 连续 " + this.streak() + " 天";
    $("#training-category-list").replaceChildren(...groups.map(([group, title]) => {
      const list = items.filter(item => (item.type !== "generated" && item.group === group) || item.type === group ||
        (group === "tactics" && item.type === "mate") || (group === "favorites" && favorites.includes(item.id)) ||
        (group === "errors" && this.records[item.id]?.wrong) ||
        (group === "daily" && daily?.date === localDay() && daily.ids.includes(item.id)));
      const { completed, first } = this.stats(list);
      const button = text("button", title, "training-category");
      button.type = "button";
      button.dataset.trainingCategory = group;
      button.setAttribute("aria-pressed", $("#training-category").value === group);
      button.append(text("small", list.length + " 题 · 完成 " + completed + " · 首次 " + first));
      return button;
    }));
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
    $("#training-generate").hidden = true;
    $("#training-load").textContent = "正在载入局面…";
    try {
      const metadata = await this.metadata();
      const favorites = this.host.get("training-favorites", []);
      const dayList = await this.daily().catch(error => { if (category === "daily") throw error; return []; });
      const candidates = category === "daily" ? dayList : metadata.filter(item =>
        (item.type !== "generated" && item.group === category) || item.type === category || (category === "tactics" && item.type === "mate") ||
        (category === "favorites" && favorites.includes(item.id)) || (category === "errors" && this.records[item.id]?.wrong));
      if (loading !== this.loading) return;
      $("#daily-options").hidden = category !== "daily";
      $("#training-filters").hidden = category === "daily";
      $("#training-sequence").hidden = category === "daily";
      this.renderCenter(metadata);
      const themes = $("#training-theme");
      const previous = themes.value;
      const names = [...new Set(candidates.flatMap(item => item.themes))].sort((a, b) => a.localeCompare(b, "zh-CN"));
      themes.replaceChildren(new Option("全部主题", ""), ...names.map(name => new Option(name, name)));
      themes.value = names.includes(previous) ? previous : "";
      const level = $("#training-difficulty").value;
      const side = $("#training-filter-side").value;
      const pool = category === "daily" ? candidates : candidates.filter(item => (!level || item.difficulty === level) &&
        (!themes.value || item.themes.includes(themes.value)) && (!side || item.side === side));
      this.pool = pool;
      this.fillPositions(pool);
      $("#training-generate").hidden = !pool.length || !(category === "king" || materials[category]);
    } catch (error) {
      if (loading === this.loading) $("#training-load").textContent = error.message;
    }
  }

  fillPositions(pool) {
    $("#training-position").replaceChildren(...pool.map((item, index) => new Option(
      (index + 1) + " · " + item.title + (item.goal === "draw" ? " · 守和" : item.goal === "win" ? " · 获胜" : ""), item.id)));
    $("#training-start").disabled = !pool.length;
    const { completed, first } = this.stats(pool);
    $("#training-load").textContent = pool.length ? completed + " / " + pool.length + " 已完成 · 首次正确率 " + first :
      "当前类别与筛选没有匹配的局面。";
  }

  settings() {
    return {
      type: $("#training-method").value,
      color: $("#training-color").value,
      limit: Math.min(200, Math.max(0, Number($("#training-limit").value) || 0)),
    };
  }

  async generate() {
    const guard = this.loading;
    const settings = this.settings();
    const quantity = Number($("#training-quantity").value);
    const button = $("#training-generate");
    button.disabled = true;
    try {
      const data = await this.load("endgames");
      const templates = [...new Set(this.pool.filter(item => item.type === "king").map(item => item.group))]
        .map(group => data.find(item => item.group === group));
      if (!templates.length || guard !== this.loading || !this.host.inCenter()) return;
      const used = new Set(data.map(item => item.fen));
      const ids = new Set(this.host.get("generated-ids", []));
      const queue = [];
      for (let attempts = 0; queue.length < quantity; attempts++) {
        if (attempts > quantity * 20) throw new Error("暂时没有找到未练过的局面，请换一个专项。");
        const item = generateKing(templates[Math.floor(Math.random() * templates.length)], used, settings.color);
        if (!ids.has(item.id)) queue.push(item);
        if (queue.length % 3 === 0) await new Promise(resolve => setTimeout(resolve, 0));
        if (guard !== this.loading || !this.host.inCenter()) return;
      }
      this.host.put("generated-ids", [...ids, ...queue.map(item => item.id)]);
      this.queue = queue;
      this.batch = {};
      this.cursor = 0;
      this.quantity = queue.length;
      this.launch(queue[0], settings);
    } finally { button.disabled = false; }
  }

  async startSelected() {
    const button = $("#training-start");
    const category = $("#training-category").value;
    const guard = this.loading;
    const selected = $("#training-position").value;
    const settings = this.settings();
    button.disabled = true;
    try {
      const daily = category === "daily";
      const picks = [...this.pool];
      const random = $("#training-order").value === "random";
      if (random && !daily) {
        for (let index = picks.length - 1; index > 0; index--) {
          const j = Math.floor(Math.random() * (index + 1));
          [picks[index], picks[j]] = [picks[j], picks[index]];
        }
      } else if (!daily) {
        const index = picks.findIndex(item => item.id === selected);
        if (index > 0) picks.push(...picks.splice(0, index));
      }
      const limit = daily ? picks.length : Number($("#training-quantity").value);
      const chosen = picks.slice(0, limit);
      const queue = await this.materialize(chosen);
      if (guard !== this.loading || !this.host.inCenter() || !queue.length) return;
      this.queue = queue;
      this.batch = {};
      this.cursor = daily ? Math.max(0, queue.findIndex(item => !this.records[item.id]?.completed)) : 0;
      this.quantity = queue.length;
      this.launch(queue[this.cursor], settings);
    } catch (error) { this.host.report(error); }
    finally { if (guard === this.loading) button.disabled = !this.pool.length; }
  }

  save(game) {
    if (!this.current || !game) return;
    const run = { ...this.current, elapsed: elapsed(this.current), since: null, pendingHint: false };
    const { thinking, engineFailed, ...state } = game;
    this.host.put("training-session", { run, state, cursor: this.cursor, batch: this.batch,
      queue: this.queue.map(item => item.id) });
  }

  async resume() {
    const saved = this.host.get("training-session");
    if (!saved) return;
    const guard = this.loading;
    const metadata = await this.metadata();
    const index = new Map(metadata.map(item => [item.id, item]));
    const queue = await this.materialize(saved.queue.map(id => index.get(id)).filter(Boolean));
    if (this.host.inCenter() && guard !== this.loading) return;
    if (!this.host.inCenter() && !this.host.canRestore()) return;
    this.queue = queue;
    this.quantity = queue.length;
    this.cursor = Math.max(0, queue.findIndex(item => item.id === saved.run.item.id));
    this.batch = saved.batch;
    this.current = { ...saved.run, since: saved.run.finished ? null : Date.now() };
    this.host.start(this.current, saved.state.moves, saved.state);
  }

  step(offset) {
    const index = this.cursor + offset;
    if (!this.queue[index]) return;
    if (!this.current.finished) this.host.finish("*", "中止练习");
    this.cursor = index;
    this.launch(this.queue[index]);
  }

  toggleFavorite() {
    const favorites = new Set(this.host.get("training-favorites", []));
    const id = this.current.item.id;
    if (favorites.has(id)) favorites.delete(id);
    else favorites.add(id);
    this.host.put("training-favorites", [...favorites]);
    this.host.render();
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

  feedback(message, wrong) {
    this.current.feedback = message;
    this.current.errors += Number(wrong);
    this.save(this.host.game());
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
    this.hintRequest = null;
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
    const id = run.item.id;
    this.records = { ...this.host.get("training-progress", this.records) };
    const previous = this.records[id];
    const resultId = randomHex();
    run.resultUndo = { resultId, previous, previousBatch: this.batch[id] };
    const tally = previous ? { ...previous } : { attempts: 0, completed: 0, hints: 0, ms: 0 };
    tally.first ??= ok && !run.errors;
    tally.attempts++;
    tally.wrong = !ok || run.errors > 0;
    tally.completed += Number(ok);
    tally.hints += run.hints;
    tally.ms += run.elapsed;
    tally.last = { resultId, ok, hints: run.hints, ms: run.elapsed, moves: this.playerMoves(game), reason, at: Date.now() };
    this.records[id] = tally;
    this.batch[id] = { ...tally.last, first: ok && !run.errors, title: run.item.title, themes: run.item.themes };
    const days = this.host.get("training-days", []);
    if (!days.includes(localDay())) this.host.put("training-days", [...days, localDay()].slice(-4000));
    this.host.put("training-progress", this.records);
  }

  renderSummary() {
    const entries = Object.values(this.batch);
    const complete = entries.filter(entry => entry.ok);
    const wrong = entries.filter(entry => !entry.first);
    const box = $("#drill-summary");
    const finished = this.current.finished && this.cursor === this.quantity - 1;
    box.hidden = !finished;
    $("#drill-errors").hidden = !finished || !wrong.length;
    if (!finished) return;
    const times = entries.reduce((sum, entry) => sum + entry.ms, 0);
    const hints = entries.reduce((sum, entry) => sum + entry.hints, 0);
    const themes = new Map();
    for (const entry of wrong) for (const theme of entry.themes) themes.set(theme, (themes.get(theme) || 0) + 1);
    const weak = [...themes].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([theme]) => theme);
    const list = text("ul", "");
    list.append(...wrong.map(entry => text("li", entry.title + " · " + entry.reason)));
    box.replaceChildren(text("h2", "本组练习结果"),
      text("p", "完成 " + complete.length + " / " + this.quantity + " · 首次正确率 " + percent(entries.length - wrong.length, entries.length)),
      text("p", "平均 " + Math.round(times / Math.max(entries.length, 1) / 1000) + " 秒 · 提示 " + hints + " 次"));
    if (weak.length) box.append(text("p", "可复习 " + weak.join("、")), list);
  }

  playerMoves(game) {
    const starts = this.current.fen.split(" ")[1] === this.current.color;
    return Math.floor((game.moves.length + Number(starts)) / 2);
  }

  phase(game, board) {
    const { lesson, type } = this.current.item;
    if (!lesson) return 0;
    if (!["king", "generated"].includes(type)) return Math.min(lesson.length - 1, Math.floor(this.playerMoves(game) / 3));
    const king = board.findPiece({ type: "k", color: opposite(this.current.color) })[0];
    const friend = board.findPiece({ type: "k", color: this.current.color })[0];
    if (!king || !friend) return 0;
    const edge = /[ah]/.test(king[0]) || /[18]/.test(king[1]);
    const near = Math.max(Math.abs(friend.charCodeAt(0) - king.charCodeAt(0)), Math.abs(friend[1] - king[1])) <= 2;
    if (edge && near) return lesson.length - 1;
    if (edge) return lesson.length - 2;
    return this.playerMoves(game) > 1 ? 1 : 0;
  }

  rewound(game) {
    this.invalidateHint();
    const run = this.current;
    if (run.finished) {
      const id = run.item.id;
      const undo = run.resultUndo;
      this.records = { ...this.host.get("training-progress", this.records) };
      if (undo && this.records[id]?.last?.resultId === undo.resultId) {
        if (undo.previous) this.records[id] = undo.previous;
        else delete this.records[id];
        this.host.put("training-progress", this.records);
      }
      if (undo?.previousBatch) this.batch[id] = undo.previousBatch;
      else delete this.batch[id];
      Object.assign(run, { finished: false, recorded: false, reason: null, success: null, resultUndo: null,
        since: document.hidden ? null : Date.now() });
    }
    run.feedback = "已悔棋，轮到你走。";
    this.save(game);
  }

  render(board, game) {
    const run = this.current;
    if (!run) return;
    const { item } = run;
    $("#drill-title").textContent = item.type === "mate" ? depthNames[item.mate] + " · " + item.title : item.title;
    $("#drill-feedback").textContent = run.feedback || "";
    $("#drill-goal").textContent = item.type === "mate" ? "在 " + item.mate + " 步内强制将杀。" : item.goal === "draw" ? "目标是守和。更好的实战结果也算完成。" :
      item.goal === "win" ? "目标是获胜。注意别把优势变成逼和。" : "自由探索这个自定义局面。";
    $("#drill-count").textContent = (this.quantity ? "第 " + (this.cursor + 1) + " / " + this.quantity + " 题 · " : "") + "已用 " + this.playerMoves(game) + " 步" +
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
    $("#drill-prev").disabled = this.cursor === 0;
    $("#drill-next").disabled = !run.finished || this.cursor >= this.quantity - 1;
    $("#drill-skip").hidden = run.finished;
    const favorite = this.host.get("training-favorites", []).includes(item.id);
    $("#drill-favorite").textContent = favorite ? "已收藏" : "收藏";
    $("#drill-favorite").setAttribute("aria-pressed", favorite);
    this.renderSummary();
  }

  async hint() {
    const run = this.current;
    if (!run || run.pendingHint || $("#drill-hint").disabled) return;
    const level = run.hintLevel = Math.min(run.hintLevel + 1, 4);
    run.hints++;
    if (level === 1) {
      run.hintText = run.item.hint;
      this.save(this.host.game());
      this.host.render();
      return;
    }
    const board = this.host.board();
    const fen = board.fen();
    const request = this.hintRequest = {};
    run.pendingHint = true;
    this.host.render();
    try {
      const tactic = run.item.type === "mate";
      const proof = tactic ? lineFrom(this.tree(this.host.game())) : null;
      const result = proof ? { best: proof[0], pv: proof } : await this.host.hint(fen);
      if (this.current !== run || this.host.board().fen() !== fen || this.hintRequest !== request) return;
      const move = playUci(new Chess(fen), result.best);
      run.arrow = { from: move.from, to: level >= 3 ? move.to : null };
      const line = this.sanLine(fen, result.pv || [result.best]);
      run.hintText = level === 4 ? (tactic ? "一条强制解法 " : "推荐变化 ") + line.join(" ") + "。 " + run.item.explanation :
        level === 3 ? "试试 " + move.san + "。" : "关注 " + move.from + " 的棋子。";
    } catch (error) {
      if (this.current === run && this.hintRequest === request) run.hintText = error.message;
    } finally {
      if (this.current === run && this.hintRequest === request) {
        this.hintRequest = null;
        run.pendingHint = false;
        this.save(this.host.game());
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
