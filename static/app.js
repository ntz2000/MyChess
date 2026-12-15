import { randomHex } from "./random-id.js";
import { Chess } from "./vendor/chess.js";
import { Engine } from "./engine.js?v=1.2.1";
import { Training, legacyPuzzles, playUci } from "./training.js?v=1.2.1";
import { MarkTools, exitFocus, sound, unlockAudio } from "./board-extras.js?v=1.2.1";
import { Editor, validFen } from "./editor.js";
import { BoardMotion, motionDuration, reducedMotion } from "./board-motion.js?v=1.2.1";

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const startingBoard = new Chess();
const initial = startingBoard.fen();
const handicapPanels = new Map();
const pieceImage = (color, type, className = "piece") =>
  '<img class="' + className + '" src="/static/pieces/' + color + type + '.svg" alt="" draggable="false">';
const pieceName = { k: "王", q: "后", r: "车", b: "象", n: "马", p: "兵" };
const colors = { w: "白方", b: "黑方" };
const opponent = side => side === "w" ? "b" : "w";
const resultFor = side => side === "w" ? "1-0" : "0-1";
const localPlayers = { w: "玩家一", b: "玩家二" };
const offerNames = { undo: "悔棋", draw: "和棋", swap: "交换黑白", rematch: "交换颜色再战", study: "共同分析" };
const roomCode = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{7}$/;


const memoryStorage = new Map();
function get(key, fallback = null) {
  try { return JSON.parse(localStorage.getItem("quiet-chess." + key)) ?? fallback; }
  catch { return memoryStorage.get(key) ?? fallback; }
}
function put(key, value) {
  memoryStorage.set(key, value);
  try { localStorage.setItem("quiet-chess." + key, JSON.stringify(value)); }
  catch { /* Continue on browsers with storage disabled. */ }
}

const token = get("token") || randomHex(32);
put("token", token);

let mode = "home";
const editor = new Editor();
let training;
let state = null;
let code = null;
let watch = false;
let session = 0;
let socket = null;
let reconnectTimer;
let finishReplyDelay;
const replyDelay = 1500;
let connected = false;
let receivedAt = 0;
let selected = null;
let pointer = null;
let suppressClick = false;
let speed = get("motion", "normal");
const boardMotion = new BoardMotion($("#board"));
boardMotion.followSystem = get("motion-follow-system", true);
const animationDuration = () => motionDuration(speed, boardMotion.followSystem);
const dragReturn = () => boardMotion.cancelDrag(Math.min(170, animationDuration()));
let replay = null;
let turnBoard = new Chess();
let positions = [turnBoard.fen()];
let record = [];
let boardGameId;
let boardOrder = [];
let orientation = "w";
let tab = "moves";
let pendingMove = null;
let playingRun = 0;
let promotionContext = null;
let boardPrompt = null;
let seenBoardOffer = null;
let boardOfferSubmitting = null;
const boardDialog = $("#board-dialog");
const resultDialog = $("#result-dialog");
let follow = false;
let localGame = null;
let archiveGame = null;
let listings = [];
let historyFailed = false;
let analysis = new Map();
let analysisRun = 0;
let analyzing = false;
let hintRequested = false;
let explainEnabled = false;
let warningMove = null;
let reviewing = false;
let autoReview = get("auto-review", true);
let noticeTimer;
let soundEnabled = get("sound", false);
const loadingEngines = new Set();
function engineLoading(engine, loading) {
  if (loading) loadingEngines.add(engine);
  else loadingEngines.delete(engine);
  $("#engine-load").hidden = !loadingEngines.size;
}
const playingEngine = new Engine(engineLoading);
const reviewEngine = new Engine(engineLoading);

const esc = value => String(value ?? "").replace(/[&<>"']/g,
  character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
const visible = (element, show) => { element.hidden = !show; };
function html(element, markup) {
  if (element.rendered !== markup) {
    element.innerHTML = markup;
    element.rendered = markup;
  }
}
function alertUser(message, error = false) {
  const el = $("#notice");
  el.textContent = message;
  el.classList.toggle("error", error);
  visible(el, true);
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => visible(el, false), 5100);
}
function report(error) { alertUser(error.message || "操作失败，请重试。", true); }

async function api(path, options = {}) {
  const headers = { Authorization: "Bearer " + token, ...options.headers };
  const body = options.body === undefined ? undefined : JSON.stringify(options.body);
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch("/api" + path, {
    method: body ? "POST" : "GET", headers, body, signal: AbortSignal.timeout(25000), cache: "no-store",
  });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "输入有误，请检查后重试。");
  return data;
}

document.addEventListener("pointerdown", () => { if (soundEnabled) unlockAudio(); }, { passive: true });
function playSound(move) {
  if (soundEnabled && move) sound(move);
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = theme === "light" ? "#faf9f4" : "#1d201e";
  put("theme", theme);
}
setTheme(get("theme", "dark"));
document.documentElement.dataset.palette = get("palette", "warm");
$("#create [name=name]").value = get("name", "");
$("#take-seat [name=name]").value = get("name", "");

function stopShared() {
  session += 1;
  clearTimeout(reconnectTimer);
  if (socket) socket.close();
  socket = null;
  code = null;
  connected = false;
  state = null;
}

function resetView(side = "w") {
  markTools.reset();
  warningMove = null;
  for (const dialog of [$("#position-dialog"), $("#stalemate-warning")]) if (dialog.open) dialog.close();
  if (resultDialog.open) resultDialog.close();
  orientation = side;
  pendingMove = null;
  boardMotion.frame = null;
  selected = null;
  replay = null;
  follow = false;
  tab = "moves";
  $("#follow-review").checked = false;
  cancelAnalysis();
  analysis.clear();
  if ($("#promotion").open) $("#promotion").close();
}

function navigate(next, { updateUrl = true } = {}) {
  exitFocus();
  if (mode === "drill" && next !== "drill") {
    training.save(localGame);
    training.invalidateHint();
  }
  if (next === "daily") {
    $("#training-category").value = "daily";
    next = "training";
  }
  stopShared();
  cancelComputerReply();
  mode = next;
  localGame = archiveGame = null;
  resetView();
  if (updateUrl) history.replaceState(null, "", "/");
  updateBoard();
  render();
  if (mode === "history") loadHistory();
  if (mode === "training") training.enter();
}

function inviteUrl(isWatch) {
  const url = new URL("/", location.href);
  url.searchParams.set("room", code);
  if (isWatch) url.searchParams.set("watch", "1");
  return url.href;
}

function rememberRoom(next) {
  put("lastRoom", next);
}

async function openRoom(next, isWatch = false, created = null) {
  if (!roomCode.test(next)) throw new Error("房间码格式不正确。");
  const before = session;
  const incoming = created || await api("/rooms/" + next);
  if (before !== session) return;
  navigate("room", { updateUrl: false });
  code = next;
  watch = isWatch;
  history.replaceState(null, "", inviteUrl(watch));
  resetView(incoming.role || "w");
  setState(incoming);
  if (incoming.role) rememberRoom(next);
  connect(session);
}

function setState(incoming) {
  if (!code || incoming.code !== code || state?.version > incoming.version) return;
  const previous = state;
  receivedAt = performance.now();
  state = incoming;
  const freshGame = previous?.game.id !== state.game.id;
  const freshRole = previous?.role !== state.role;
  const changed = freshGame || previous?.game.moves.join() !== state.game.moves.join();
  const reviewMoved = follow && state.game.finished && replay !== state.game.review;
  if (freshGame || freshRole) resetView(state.role || "w");
  else if (previous.game.finished && !state.game.finished) resetView(orientation);
  const studyTransition = studying() !== Boolean(previous?.game.study);
  if (studyTransition || studying() && previous?.game.revision !== state.game.revision) {
    refreshStudy(studyTransition || freshGame);
    return;
  }
  if (changed && !freshGame) {
    selected = null;
    if ($("#promotion").open) $("#promotion").close();
    if (state.game.moves.length < previous.game.moves.length) replay = null;
  }
  if (reviewMoved) replay = state.game.review;
  if (changed) {
    updateBoard();
    if (!freshGame && state.game.moves.length > previous.game.moves.length) playSound(record.at(-1));
  }
  render();
  if (!freshGame && !previous.game.finished && state.game.finished) showResult(state.game);
}

function connect(id) {
  if (id !== session || !code) return;
  const next = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws/" + code);
  socket = next;
  next.onopen = () => next.send(JSON.stringify({ token }));
  next.onmessage = event => {
    if (id !== session || socket !== next) return;
    connected = true;
    setState(JSON.parse(event.data));
  };
  next.onclose = () => {
    if (id !== session || socket !== next) return;
    connected = false;
    render();
    reconnectTimer = setTimeout(() => connect(id), 2400);
  };
}
setInterval(async () => {
  if (code && !connected && !document.hidden) {
    const expected = session;
    try {
      const incoming = await api("/rooms/" + code);
      if (expected === session && !connected) setState(incoming);
    } catch { /* The socket will keep reconnecting. */ }
  }
}, 3000);

async function send(action, extra = {}) {
  const room = code;
  const requestSession = session;
  if (!room || !state) return;
  try {
    const incoming = await api("/rooms/" + room + "/action", {
      body: { action, game: state.game.id, revision: state.game.revision, ...extra },
    });
    if (code === room && session === requestSession) setState(incoming);
    return incoming;
  } catch (error) {
    if (code === room && session === requestSession) report(error);
  }
}

function getGame() { return state?.game ?? localGame ?? archiveGame; }

function studying() { return Boolean(getGame()?.study); }

function canStartStudy() {
  return Boolean(state?.role && state.game.active ||
    localGame?.mode === "human" && !localGame.finished && !studying());
}

function cancelAnalysis() {
  $("#review-open").textContent = "查看复盘";
  reviewing = false;
  hintRequested = false;
  analysisRun++;
  analyzing = false;
  reviewEngine.cancel();
  $("#explanation").hidden = true;
  $("#explanation").textContent = "";
}

function refreshStudy(transition) {
  cancelAnalysis();
  markTools.reset();
  if (localGame) delete localGame.marks;
  if (transition) {
    tab = studying() ? "review" : "moves";
    analysis.clear();
  }
  pointer = selected = replay = promotionContext = null;
  if (!boardMotion.drag?.released || transition) dragReturn();
  if ($("#promotion").open) $("#promotion").close();
  const oldPositions = positions;
  updateBoard();
  for (const ply of analysis.keys()) {
    if (positions[ply] !== oldPositions[ply]) analysis.delete(ply);
  }
  if (localGame) persistLocal();
  render();
  if (studying() && (!state || state.role)) analyze(false);
}

function studyControl(action) {
  if (pendingMove) return;
  if (state) {
    if (action === "start") {
      if (state.game.proposal?.kind === "study") {
        if (state.game.proposal.by === state.role) send("withdraw");
        else showBoardDialog(boardOffer());
      } else if (canStartStudy()) send("propose", { kind: "study" });
    } else if (studying()) send(action);
    return;
  }
  if (localGame?.mode !== "human" || localGame.finished) return;
  if (action === "resume") delete localGame.study;
  else if (action === "study_back") localGame.study.pop();
  else localGame.study = localGame.moves.slice();
  refreshStudy(action === "start" || action === "resume");
}

function updateBoard() {
  const game = getGame();
  const moves = game?.study ?? game?.moves ?? [];
  if (game?.id !== boardGameId || record.length > moves.length ||
      !record.every((move, index) => move.lan === moves[index])) {
    turnBoard = new Chess(game?.fen || initial);
    record = [];
    positions = [turnBoard.fen()];
    boardGameId = game?.id;
  }
  for (const uci of moves.slice(record.length)) appendMove(uci);
}

function appendMove(uci) {
  const move = turnBoard.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  record.push(move);
  positions.push(turnBoard.fen());
}

function viewPly() { return Math.min(replay ?? record.length, record.length); }
function displayBoard() {
  if (mode === "editor") return editor;
  return handicapPanels.get(mode)?.preview || (replay === null ? turnBoard : new Chess(positions[viewPly()]));
}

function canMove() {
  if (pendingMove) return false;
  if (studying()) return !state || Boolean(state.role);
  if (replay !== null) return false;
  if (mode === "room") return Boolean(state?.game.active && state.role === turnBoard.turn());
  if (!["playing", "drill"].includes(mode) || !localGame || localGame.finished || localGame.thinking) return false;
  return localGame.mode === "human" || localGame.mode === "analysis" || turnBoard.turn() === localGame.side;
}

function makeBoard() {
  const files = [..."abcdefgh"];
  const ranks = [..."87654321"];
  if (orientation === "b") { files.reverse(); ranks.reverse(); }
  boardOrder = ranks.flatMap(rank => files.map(file => file + rank));
  const board = $("#board");
  board.replaceChildren(...boardOrder.map((square, index) => {
    const element = document.createElement("button");
    element.type = "button";
    element.dataset.square = square;
    element.tabIndex = index === 0 ? 0 : -1;
    return element;
  }));
  boardMotion.mount(boardOrder);
}

function drawBoard() {
  if (boardOrder.length === 0 || boardOrder[0] !== (orientation === "w" ? "a8" : "h1")) makeBoard();
  const board = displayBoard();
  const last = record[viewPly() - 1];
  const chosen = mode === "editor" ? editor.source : selected;
  const legal = selected && canMove() ? board.moves({ square: selected, verbose: true }) : [];
  const targets = new Map(legal.map(move => [move.to, Boolean(move.captured)]));
  const checked = board.isCheck() ? board.findPiece({ color: board.turn(), type: "k" })[0] : null;
  const moving = canMove();
  boardMotion.draw(board, getGame()?.id ?? mode, viewPly(), record, animationDuration());
  boardOrder.forEach((square, index) => {
    const button = $("#board").children[index];
    const piece = board.get(square);
    const dark = (square.charCodeAt(0) - 97 + Number(square[1])) % 2 === 1;
    const target = targets.has(square);
    const style = ["square", dark ? "dark" : "light", square === checked ? "check" : "",
      square === last?.from || square === last?.to ? "last" : "", square === chosen ? "pick" : "",
      target ? "target" : "", targets.get(square) ? "capture" : "",
      piece && (mode === "editor" || moving && piece.color === board.turn()) ? "movable" : "",
    ].filter(Boolean).join(" ");
    if (button.className !== style) button.className = style;
    const label = square + (piece ? " " + colors[piece.color] + pieceName[piece.type] : " 空格") + (target ? "，可落子" : "");
    const pressed = String(square === chosen);
    if (button.getAttribute("aria-label") !== label) button.setAttribute("aria-label", label);
    if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
    html(button, (index % 8 === 7 ? '<span class="coord rank" aria-hidden="true">' + square[1] + "</span>" : "") +
      (index >= 56 ? '<span class="coord file" aria-hidden="true">' + square[0] + "</span>" : ""));
  });
  drawGuide();
}

function drawGuide() {
  markTools.draw();
  if (hintRequested) {
    boardMotion.arrow(computerHint());
    return;
  }
  const move = studying() && !selected && analysis.get(viewPly())?.pv?.[0];
  boardMotion.arrow(move ? { from: move.slice(0, 2), to: move.slice(2, 4) } :
    mode === "drill" ? training.current?.arrow : null);
}

function selectSquare(square) {
  if (mode === "editor") { editor.click(square); renderEditor(); return; }
  if (!canMove()) return;
  const board = displayBoard();
  if (square === selected) {
    selected = null;
  } else if (selected && board.moves({ square: selected, verbose: true }).some(move => move.to === square)) {
    requestMove(selected, square);
    return;
  } else {
    const friendly = board.get(square)?.color === board.turn();
    if (mode === "drill" && selected && !friendly) training.feedback("这步不符合走棋规则。", false);
    selected = friendly ? square : null;
  }
  drawBoard();
}

function requestMove(from, to) {
  if (!canMove() || !from || from === to) return;
  const board = displayBoard();
  const choices = board.moves({ square: from, verbose: true }).filter(move => move.to === to);
  if (!choices.length) {
    selected = null;
    dragReturn();
    if (mode === "drill") training.feedback("这步不符合走棋规则。", false);
    else drawBoard();
    return;
  }
  if (!choices[0].promotion) { submitMove(from + to); return; }
  const dialog = $("#promotion");
  const side = board.turn();
  promotionContext = { from, to, id: getGame().id, count: record.length };
  dialog.returnValue = "";
  html($(".promotion-picks"), ["q", "r", "b", "n"].map(type =>
    '<button value="' + type + '" class="' + side + '" aria-label="升变为' + pieceName[type] + '">' + pieceImage(side, type) + "</button>").join(""));
  dialog.showModal();
}

async function submitMove(uci) {
  if (!canMove()) return;
  selected = null;
  if (mode === "room") {
    const marker = {};
    pendingMove = marker;
    renderBoardActions();
    drawBoard();
    if (studying()) await send("study_move", { uci, ply: viewPly() });
    else await send("move", { uci });
    if (pendingMove !== marker) return;
    pendingMove = null;
    renderBoardActions();
    dragReturn();
    drawBoard();
  } else if (studying()) {
    localGame.study = [...localGame.study.slice(0, viewPly()), uci];
    refreshStudy(false);
  } else {
    if (mode === "drill" && training.current.settings.type === "lesson" && training.current.item.goal === "win") {
      const trial = new Chess(turnBoard.fen());
      playUci(trial, uci);
      if (trial.isStalemate()) {
        dragReturn();
        drawBoard();
        warningMove = { game: localGame, fen: turnBoard.fen(), uci };
        const dialog = $("#stalemate-warning");
        dialog.returnValue = "";
        dialog.showModal();
        return;
      }
    }
    if (mode === "drill" && !training.accepted(uci, localGame)) {
      dragReturn();
      training.feedback("这步合法，但对方有办法逃脱。再试一次。", true);
      return;
    }
    if (mode === "drill") training.current.feedback = training.current.item.type === "mate" ? "正确。" : "";
    commitLocal(uci);
    queueEngine();
  }
}

function playerRows() {
  const names = state?.names || localGame?.names || archiveGame?.names || colors;
  const game = getGame();
  const turn = game ? displayBoard().turn() : null;
  for (const [element, side] of [[$("#far-player"), opponent(orientation)], [$("#near-player"), orientation]]) {
    const assigned = state?.role === side || Boolean(localGame?.side === side);
    const captures = record.slice(0, viewPly()).filter(move => move.color === side && move.captured)
      .sort((a, b) => "qrbnp".indexOf(a.captured) - "qrbnp".indexOf(b.captured));
    element.classList.toggle("to-move", Boolean(game && !game.finished && (!state || game.active) && turn === side));
    const status = state ? (names[side] ? (assigned ? "你" : state.online[side] ? "在线" : "离线") : "等待入座")
      : game ? (assigned ? "你" : colors[side]) : "尚未开局";
    html(element, '<div class="player-avatar ' + (side === "w" ? "white" : "") + '" aria-hidden="true">' + pieceImage(side, "k", "avatar-piece") + '</div>' +
      '<div class="player-info"><div class="player-name">' + (state?.online[side] ? '<i class="dot" aria-hidden="true"></i>' : "") +
      "<span>" + esc(names[side] || colors[side]) + "</span></div><small>" + status + '</small></div><div class="captured" aria-label="吃子">' +
      captures.map(move => '<span role="img" aria-label="' + pieceName[move.captured] + '">' + pieceImage(opponent(side), move.captured, "captured-piece") + '</span>').join("") + '</div>' +
      '<div class="clock" data-clock="' + side + '" aria-label="' + colors[side] + '剩余时间"></div>');
  }
  updateClocks();
}

function updateClocks() {
  for (const clock of $$("[data-clock]")) {
    const color = clock.dataset.clock;
    const timed = Boolean(state?.minutes);
    const active = timed && state.game.active && color === state.game.turn;
    const left = timed ? Math.max(0, state.game.clock[color] - (active ? performance.now() - receivedAt : 0)) : 0;
    const seconds = Math.ceil(left / 1000);
    const formatted = timed ? Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0") : "∞";
    if (clock.textContent !== formatted) clock.textContent = formatted;
    clock.classList.toggle("active", active);
    clock.classList.toggle("low", timed && left < 15000 && !active);
  }
}
setInterval(updateClocks, 150);

function button(action, label, options = {}) {
  return '<button type="button" data-action="' + action + '"' +
    (options.className ? ' class="' + options.className + '"' : "") + (options.disabled ? " disabled" : "") + ">" + label + "</button>";
}

function renderRoom() {
  const game = getGame();
  const isRoom = Boolean(state);
  const isLocal = Boolean(localGame);
  const role = state?.role;
  const ended = Boolean(game?.finished);
  const chessActive = Boolean(state?.game.active);
  const title = studying() ? (isRoom ? "共同分析 · 已暂停" : "局中分析") :
    ended ? resultTitle(game.result) : isRoom ? (chessActive ? "对局进行中" : "等待棋友")
    : isLocal ? ({ human: "同屏双人", engine: "挑战电脑", puzzle: "残局练习", analysis: "自由分析" })[localGame.mode] : "棋谱回放";
  $("#room-title").textContent = title;
  $("#room-meta").textContent = isRoom ? "好友联机" : isLocal ? "本地对弈" : "历史棋谱";
  $("#room-description").textContent = ended ? (game.reason_label || game.reason || "对局结束")
    : isRoom ? [state.minutes ? state.minutes + " 分钟" + (state.increment ? " + " + state.increment + " 秒" : "") : "不限时",
      role ? "你执" + colors[role] : "观战中", state.spectators ? state.spectators + " 人观战" : ""].filter(Boolean).join(" · ")
    : localGame?.goal || "不限时";
  const handicap = game.handicap || [];
  visible($("#room-handicap"), handicap.length > 0);
  if (handicap.length) {
    const items = handicap.map(square => pieceName[startingBoard.get(square).type] + "（" + square + "）");
    $("#room-handicap").textContent = colors[startingBoard.get(handicap[0]).color] + "让" + items.join("、");
  }
  visible($("#invite"), isRoom);
  if (isRoom) $("#room-code").textContent = state.code;
  visible($("#take-seat"), isRoom && !role && state.can_join && !watch);
  const actions = [];
  if (role && chessActive) {
    actions.push(button("draw", "提和", { disabled: Boolean(game.proposal) }),
      button("swap", "交换黑白", { disabled: Boolean(game.proposal) }), button("resign", "认输", { className: "danger" }));
    if (game.claimable) actions.push(button("claim", "申诉和棋"));
  }
  if (isLocal && !studying()) {
    if (!ended) actions.push(button("local-resign", "认输", { className: "danger" }));
    if (!ended && localGame.mode === "human") actions.push(button("local-draw", "和棋"), button("local-swap", "交换黑白"));
    if (!canReplayLocal()) actions.push(button("local-restart", ended ? "再来一局" : "重开练习"));
  }
  html($("#actions"), actions.join(""));
  const proposal = game.proposal?.kind === "rematch" ? null : game.proposal;
  visible($("#proposal"), Boolean(proposal));
  if (proposal) {
    const label = offerNames[proposal.kind];
    html($("#proposal"), role && proposal.by !== role ?
      "对方请求" + label + button("accept", "同意") + button("decline", "拒绝")
      : esc((role ? "已请求" : colors[proposal.by] + "请求") + label) +
        (role === proposal.by && ["swap", "study", "undo"].includes(proposal.kind) ? button("withdraw", "撤回") : ""));
  }
  visible($('[data-tab="chat"]'), isRoom);
  if (!isRoom && tab === "chat") tab = "moves";
  for (const control of $$("[data-tab]")) control.setAttribute("aria-pressed", control.dataset.tab === tab);
  for (const panel of ["moves", "chat", "review"]) visible($("#" + panel + "-panel"), panel === tab);
  if (tab === "moves") renderMoves();
  if (tab === "chat") renderChat();
  if (tab === "review") renderAnalysis();
}

function resultTitle(result) {
  return result === "1-0" ? "白方获胜" : result === "0-1" ? "黑方获胜" : result === "1/2-1/2" ? "和棋" : "棋局结束";
}

function showResult(game) {
  if (game.result === "*" || resultDialog.open) return;
  if ($("#promotion").open) $("#promotion").close();
  const sides = game.result === "1/2-1/2" ? ["w", "b"] : [game.result === "1-0" ? "w" : "b"];
  html($("#result-kings"), sides.map(side => pieceImage(side, "k", "result-king")).join(""));
  $("#result-title").textContent = resultTitle(game.result);
  $("#result-reason").textContent = drawExplanation(game) || game.reason_label || game.reason;
  $("#result-undo").textContent = state ? "请求悔棋" : "悔棋";
  resultDialog.showModal();
  if (autoReview && record.length && (state?.role || ["engine", "human"].includes(localGame?.mode))) {
    cancelAnalysis();
    analyze(true, 170);
  }
}

function drawExplanation(game) {
  if (game?.result !== "1/2-1/2") return "";
  const reason = game.reason_label || game.reason;
  if (reason === "逼和") {
    return "逼和 · " + colors[turnBoard.turn()] + "没有被将军，但已无合法走法，本局和棋。";
  }
  if (reason === "子力不足") return "子力不足 · 双方剩余的棋子都无法完成将杀。";
  if (reason === "三次重复局面" || reason === "五次重复局面") return reason + "，本局和棋。";
  if (reason === "五十回合规则") return "连续 50 回合没有吃子或移动兵，本局和棋。";
  if (reason === "七十五回合规则") return "连续 75 回合没有吃子或移动兵，本局和棋。";
  return reason ? "和棋 · " + reason : "本局和棋。";
}

function renderMoves() {
  const list = $("#move-list");
  const rows = [];
  for (const [index, move] of record.entries()) {
    const turn = Number(move.before.split(" ")[5]);
    if (rows.at(-1)?.turn !== turn) rows.push({ turn });
    rows.at(-1)[move.color] = '<button type="button" class="' + (viewPly() === index + 1 ? "current" : "") +
      '" data-ply="' + (index + 1) + '">' + esc(move.san) + "</button>";
  }
  const markup = rows.map(row => '<div class="move-row"><span>' + row.turn + '.</span><span>' +
    (row.w || "") + "</span><span>" + (row.b || "") + "</span></div>").join("");
  const needsScroll = list.rendered !== markup;
  html(list, markup || '<p class="empty">第一步落子后，着法会显示在这里。</p>');
  if (needsScroll && replay === null) list.scrollTop = list.scrollHeight;
  for (const control of $$("[data-replay]")) {
    control.disabled = ["start", "previous"].includes(control.dataset.replay) ? viewPly() === 0 :
      control.dataset.replay === "next" ? viewPly() >= record.length : replay === null;
  }
  $("#pgn").disabled = !getGame().moves.length;
  $("#pgn").textContent = studying() ? "下载实战 PGN" : "下载 PGN";
  visible($("#sync-review"), Boolean(state?.game.finished));
  visible($("#share-position"), Boolean(state?.role));
}

function renderChat() {
  const log = $("#chat-log");
  const markup = state.messages.map(message => '<div class="chat-message"><b>' + esc(message.by) +
    "</b>　" + esc(message.body) + "</div>").join("") || '<p class="empty">还没有聊天消息。</p>';
  const changed = log.rendered !== markup;
  html(log, markup);
  if (changed) log.scrollTop = log.scrollHeight;
  visible($("#chat-form"), Boolean(state.role));
}

function render() {
  const game = getGame();
  visible($("#landing"), mode === "home");
  visible($("#editor"), mode === "editor");
  if (mode === "editor") renderEditor(false);
  visible($("#lobby"), mode === "online");
  visible($("#practice"), mode === "local");
  visible($("#history"), mode === "history");
  visible($("#training"), mode === "training");
  visible($("#training-drill"), mode === "drill");
  visible($("#room"), Boolean(game) && mode !== "drill");
  if (mode === "drill" && game) training.render(turnBoard, game);
  renderBoardActions();
  $(".layout").dataset.screen = mode;
  visible($("#resume-local"), Boolean(get("local")));
  visible($("#resume-online"), Boolean(get("lastRoom")));
  for (const control of $$("[data-page]")) {
    const active = mode === control.dataset.page || (mode === "room" && control.dataset.page === "online") ||
      (mode === "drill" && control.dataset.page === "training") || (mode === "playing" && control.dataset.page === "local") || (mode === "archive" && control.dataset.page === "history");
    if (active) control.setAttribute("aria-current", "page");
    else control.removeAttribute("aria-current");
  }
  drawBoard();
  playerRows();
  if (game && mode !== "drill") renderRoom();
  if (mode === "history") renderHistory();
  $("#board-status").textContent = studying() ? studyStatus() :
    mode === "editor" ? colors[editor.data.turn] + "先走" : !game ? (handicapPanels.get(mode)?.preview ? "让子开局" : "标准开局") : replay !== null ?
    "复盘 · " + (viewPly() === 0 ? "起始局面" : record[viewPly() - 1].san) : game.finished ? resultTitle(game.result) :
    localGame?.engineFailed ? "电脑应手失败" :
    state && !game.active ? "等棋友入座后开局" : localGame?.thinking ? (mode === "drill" && training.current.item.type === "mate" ? "对方应手中…" : "电脑思考中…") :
    colors[turnBoard.turn()] + "走棋" + (turnBoard.isCheck() ? " · 将军" : "");
  $("#footer-status").textContent = mode === "room" ? (connected ? "联机已连接" : "连接中 · 自动重连") :
    mode === "playing" ? "本机对弈" : "";
}

function studyStatus() {
  const board = displayBoard();
  if (board.isCheckmate()) return "试走 · 将杀";
  if (board.isStalemate()) return "试走 · 逼和";
  return "试走 · " + colors[board.turn()] + (board.isCheck() ? "被将军" : "走棋");
}

function setReplay(ply, manual = true) {
  markTools.reset();
  if (manual && follow) {
    follow = false;
    $("#follow-review").checked = false;
  }
  replay = typeof ply === "number" ? Math.min(Math.max(ply, 0), record.length) : null;
  selected = null;
  $("#explanation").hidden = true;
  if (studying() || hintRequested) cancelAnalysis();
  render();
  if (studying() && (!state || state.role) && !analysis.has(viewPly())) analyze(false);
}

function persistLocal() {
  if (!localGame || ["analysis", "drill"].includes(localGame.mode)) return;
  const { thinking, engineFailed, ...saved } = localGame;
  put("local", saved);
  if (saved.finished) {
    const past = get("localHistory", []).filter(item => item.id !== saved.id);
    put("localHistory", [saved, ...past].slice(0, 100));
  }
}

function newLocal(settings) {
  navigate("playing");
  const puzzle = settings.mode === "puzzle" ? legacyPuzzles[settings.puzzle] : null;
  const fen = puzzle?.fen || settings.fen || initial;
  const side = ["human", "analysis"].includes(settings.mode) ? null : settings.side === "random" ?
    (crypto.getRandomValues(new Uint8Array(1))[0] % 2 ? "w" : "b")
    : puzzle ? new Chess(fen).turn() : settings.side;
  const names = side ? { [side]: get("name", "") || "棋手", [opponent(side)]: "Stockfish" } : settings.mode === "human" ? { ...localPlayers } : colors;
  localGame = {
    id: "local-" + Date.now() + "-" + crypto.getRandomValues(new Uint32Array(1))[0],
    mode: settings.mode, fen, side, handicap: settings.handicap || [], level: settings.mode === "puzzle" ? 20 : Number(settings.level),
    goal: puzzle?.goal, limit: puzzle?.moves, names, moves: [], result: "*", finished: null,
    settings, reason: null,
  };
  resetView(side || settings.orientation || "w");
  if (settings.mode === "analysis") tab = "review";
  updateBoard();
  persistLocal();
  render();
  queueEngine();
}

function resumeLocal() {
  const saved = get("local");
  if (!saved) return;
  navigate("playing");
  localGame = saved;
  resetView(localGame.orientation || localGame.side || localGame.settings?.orientation || "w");
  if (studying()) return refreshStudy(true);
  updateBoard();
  render();
  queueEngine();
}

function endLocal(result, reason) {
  if (hintRequested) cancelAnalysis();
  cancelComputerReply();
  localGame.thinking = false;
  localGame.result = result;
  localGame.finished = Date.now();
  localGame.reason = reason;
  if (mode === "drill") {
    training.invalidateHint();
    training.finished(result, reason, localGame);
    training.save(localGame);
  }
  persistLocal();
  render();
  showResult(localGame);
}

function commitLocal(uci) {
  if (hintRequested) cancelAnalysis();
  appendMove(uci);
  localGame.moves.push(uci);
  playSound(record.at(-1));
  const repetitions = positions.filter(fen => fen.split(" ").slice(0, 4).join(" ") ===
    turnBoard.fen().split(" ").slice(0, 4).join(" ")).length;
  if (turnBoard.isCheckmate()) endLocal(resultFor(opponent(turnBoard.turn())), "将杀");
  else if (turnBoard.isStalemate()) endLocal("1/2-1/2", "逼和");
  else if (turnBoard.isInsufficientMaterial()) endLocal("1/2-1/2", "子力不足");
  else if (Number(turnBoard.fen().split(" ")[4]) >= 150) endLocal("1/2-1/2", "七十五回合规则");
  else if (repetitions >= 5) endLocal("1/2-1/2", "五次重复局面");
  else if (mode === "drill" && turnBoard.isDrawByFiftyMoves()) endLocal("1/2-1/2", "五十回合规则");
  else if (mode === "drill" && repetitions >= 3) endLocal("1/2-1/2", "三次重复局面");
  else if (localGame.limit && record.length >= localGame.limit) {
    localGame.moves.pop();
    updateBoard();
    alertUser("这步没有将杀，试试另一招。");
  }
  if (mode === "drill" && !localGame.finished) {
    training.afterMove(turnBoard, localGame);
    training.save(localGame);
  }
  persistLocal();
  render();
}

function enginePosition(ply) {
  const game = getGame();
  const moves = game.study ?? game.moves;
  return game.fen + (ply ? " moves " + moves.slice(0, ply).join(" ") : "");
}

function cancelComputerReply() {
  playingRun++;
  finishReplyDelay?.();
  playingEngine.cancel();
}

function waitForReplyTime(replyAt) {
  return new Promise(resolve => {
    const timer = setTimeout(finish, Math.max(0, Math.ceil(replyAt - performance.now())));
    function finish() {
      clearTimeout(timer);
      finishReplyDelay = null;
      resolve();
    }
    finishReplyDelay = finish;
  });
}

async function computerMove(current, legal, run) {
  if (legal.length === 1) return legal[0];
  const fen = turnBoard.fen();
  const options = {
    level: current.level, ms: [140, 270, 450, 950][[0, 6, 12, 20].indexOf(current.level)] ?? 420,
    position: enginePosition(record.length), timeoutMs: 4000,
  };
  // Retry once with a fresh worker. A cancelled search belongs to an older position.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { best } = await playingEngine.search(fen, options);
      if (!legal.includes(best)) throw new Error("电脑返回的走法不适用于当前局面。");
      return best;
    } catch (error) {
      if (run !== playingRun) throw error;
      if (playingEngine.worker) playingEngine.fail(error);
      if (attempt === 1) throw error;
      $("#board-status").textContent = "正在重试电脑应手…";
    }
  }
}

async function queueEngine() {
  const current = localGame;
  if (!current?.side || current.finished || current.thinking) return;
  const tactical = mode === "drill" && training.current.item.type === "mate";
  if (turnBoard.turn() === current.side) {
    if (!tactical && !playingEngine.ready) playingEngine.open().catch(() => {});
    return;
  }

  const legal = turnBoard.moves({ verbose: true }).map(move => move.lan);
  if (!legal.length) {
    if (turnBoard.isCheckmate()) endLocal(resultFor(current.side), "将杀");
    else endLocal("1/2-1/2", "逼和");
    return;
  }
  const run = ++playingRun;
  const stillCurrent = () => localGame === current && run === playingRun && !current.finished;
  const replyAt = performance.now() + replyDelay;
  current.thinking = true;
  current.engineFailed = false;
  render();
  try {
    const move = tactical ? training.defense(current) : await computerMove(current, legal, run);
    if (!stillCurrent()) return;
    if (!legal.includes(move)) throw new Error("这道题缺少合法防守分支。");
    await waitForReplyTime(replyAt);
    if (!stillCurrent()) return;
    current.thinking = false;
    commitLocal(move);
  } catch (error) {
    if (stillCurrent()) {
      current.thinking = false;
      current.engineFailed = turnBoard.turn() !== current.side;
      render();
      report(error);
    }
  }
}

function undoCount(game) {
  if (!game?.moves.length) return 0;
  const count = game.side && record.at(-1)?.color !== game.side ? 2 : 1;
  return game.side && record.at(-count)?.color !== game.side ? 0 : count;
}

function canReplayLocal() {
  return Boolean(mode === "playing" && localGame?.finished && localGame.mode !== "analysis");
}

function boardOffer(offer = state?.game.proposal?.kind || "undo") {
  if (studying()) return null;
  if (localGame) return offer === "undo" && undoCount(localGame) ? { kind: "local", offer, gameId: localGame.id } : null;
  const game = state?.game;
  if (!state?.role || pendingMove || boardOfferSubmitting === session) return null;
  const context = { offer, gameId: game.id, revision: game.revision };
  if (game.proposal) {
    if (game.proposal.kind !== offer || game.proposal.by === state.role || !["undo", "rematch", "study"].includes(offer)) return null;
    return { ...context, kind: "receive" };
  }
  if (offer === "undo" && record.length && (game.active || game.finished) || offer === "rematch" && game.finished) {
    return { ...context, kind: "send" };
  }
  return null;
}

function sameBoardOffer(first, second) {
  return Boolean(first && second && first.offer === second.offer && first.kind === second.kind &&
    first.gameId === second.gameId && first.revision === second.revision);
}

function showBoardDialog(action) {
  if (!action || boardPrompt || $("dialog[open]")) return;
  const incoming = action.kind === "receive";
  const rematch = action.offer === "rematch";
  const requester = incoming ? state.names[state.game.proposal.by] || "对方" : "";
  $("#board-dialog-title").textContent = rematch ? requester + "邀请再来一局" :
    incoming ? requester + "请求悔棋" : action.kind === "send" ? "发送悔棋请求？" : "确认悔棋？";
  $("#board-dialog-message").textContent = rematch ? "同意后在本房间换色再战，沿用开局和计时设置。" :
    incoming ? "同意后将撤回本局上一手。" : action.kind === "send" ?
      "对方同意后将撤回本局上一手。" : localGame.side ?
        "退回到你上一次落子之前。对手已应手时，会一并撤回。" : "撤回本局上一手。";
  $("#board-dialog-cancel").textContent = incoming ? "拒绝" : "取消";
  $("#board-dialog-cancel").value = incoming ? "decline" : "cancel";
  $("#board-dialog-confirm").textContent = rematch ? "同意再战" :
    incoming ? "同意悔棋" : action.kind === "send" ? "发送请求" : "确认悔棋";
  if (action.offer === "study") {
    $("#board-dialog-title").textContent = requester + "邀请共同分析";
    $("#board-dialog-message").textContent = "同意后暂停棋钟，双方可试走任一方并查看引擎建议。任一方都能结束分析，从原局面继续。";
    $("#board-dialog-confirm").textContent = "同意分析";
  }
  boardPrompt = action;
  if (incoming) seenBoardOffer = action;
  boardDialog.returnValue = "";
  boardDialog.showModal();
}

function computerHint() {
  const best = analysis.get(record.length)?.best;
  if (!best) return null;
  return turnBoard.moves({ square: best.slice(0, 2), verbose: true }).find(move => move.lan === best);
}

function renderHints() {
  const active = localGame && !localGame.finished;
  const drill = mode === "drill" && active;
  const failed = active && localGame.engineFailed;
  visible($("#board-retry"), failed);
  visible($("#drill-hint"), drill && !failed);
  visible($("#drill-explain"), drill);
  const button = $("#board-hint");
  const note = $("#board-hint-text");
  const computer = active && !failed && mode === "playing" && ["engine", "puzzle"].includes(localGame.mode);
  visible(button, computer);
  const move = hintRequested && computerHint();
  button.disabled = !computer || !canMove() || analyzing;
  button.textContent = move ? "收起提示" : hintRequested && analyzing ? "计算中…" : "提示";
  visible(note, Boolean(move));
  if (move) {
    const promotion = move.promotion ? "，升变为" + pieceName[move.promotion] : "";
    note.textContent = "建议走" + pieceName[move.piece] + " " + move.from + " → " + move.to + promotion + "（" + move.san + "）";
  }
}

function renderBoardActions() {
  renderHints();
  const draw = replay === null ? drawExplanation(getGame()) : "";
  visible($("#draw-note"), Boolean(draw));
  $("#draw-note").textContent = draw;
  const action = boardOffer();
  const undo = $("#board-undo");
  const rematch = $("#board-rematch");
  const replayLocal = canReplayLocal();
  const showRematch = replayLocal || Boolean(state?.role && state.game.finished);
  const showUndo = localGame ? !localGame.finished || Boolean(undoCount(localGame)) :
    Boolean(state?.role && (state.game.active || state.game.finished && record.length));
  const proposal = state?.game.proposal;
  const awaiting = proposal?.by === state?.role && Boolean(proposal);

  const studyInvite = proposal?.kind === "study";
  for (const control of [$("#study-start"), $("#study-request")]) {
    visible(control, canStartStudy());
    control.disabled = Boolean(pendingMove || proposal && !studyInvite);
    control.textContent = studyInvite ? (awaiting ? "撤回邀请" : "处理邀请") : state ? "邀请分析" : "局中分析";
  }
  visible($("#study-actions"), studying() && (!state || state.role));
  visible($("#mark-tools"), studying() && (!state || state.role));
  markTools.render();
  visible($("#fullscreen"), Boolean(getGame()));
  visible($("#position-open"), Boolean(getGame()) || mode === "editor");
  if (getGame()) $("#position-open").textContent = get("saved-positions", []).some(item => item.fen === positions[viewPly()]) ?
    "已收藏" : "收藏局面";
  visible($(".after-game"), Boolean(archiveGame || getGame()?.finished) && mode !== "drill");
  $("#study-back").textContent = replay === null ? "退一步" : "到最新";
  $("#study-back").disabled = !record.length || Boolean(pendingMove);
  $("#study-reset").disabled = Boolean(pendingMove);
  $("#study-resume").disabled = Boolean(pendingMove);
  visible($("#board-actions"), !studying() && (showUndo || showRematch));
  visible(undo, showUndo);
  visible(rematch, showRematch);
  undo.classList.toggle("secondary", showRematch);
  undo.classList.toggle("primary", !showRematch);
  undo.disabled = action?.offer !== "undo";
  rematch.disabled = !replayLocal && !boardOffer("rematch");
  visible($("#result-undo"), showUndo);
  $("#result-undo").disabled = undo.disabled;
  $("#board-undo-label").textContent = action?.offer === "undo" && action.kind === "receive" ? "处理悔棋请求" :
    awaiting && proposal.kind === "undo" ? "等待对方确认悔棋" : "悔棋";
  $("#board-rematch-label").textContent = action?.offer === "rematch" && action.kind === "receive" ? "处理再战邀请" :
    awaiting && proposal.kind === "rematch" ? "等待对方同意再战" : "再来一局";

  if (action?.kind !== "receive" && boardOfferSubmitting !== session) seenBoardOffer = null;
  if (boardDialog.open && !sameBoardOffer(boardPrompt, action)) boardDialog.close("cancel");
  if (action?.kind === "receive" && !sameBoardOffer(seenBoardOffer, action)) {
    if (resultDialog.open) resultDialog.close();
    showBoardDialog(action);
  }
}

function undoLocal() {
  const game = localGame;
  const count = undoCount(game);
  if (!count) return;
  const wasFinished = Boolean(game.finished);
  cancelComputerReply();
  game.thinking = false;
  game.finished = null;
  game.result = "*";
  game.reason = null;
  game.moves.splice(-count, count);
  cancelAnalysis();
  if (wasFinished && game.mode === "human") {
    analysis.clear();
    tab = "moves";
  }
  for (const ply of analysis.keys()) {
    if (ply > game.moves.length) analysis.delete(ply);
  }
  game.engineFailed = false;
  selected = null;
  replay = null;
  promotionContext = null;
  if ($("#promotion").open) $("#promotion").close();
  updateBoard();
  if (mode === "drill") training.rewound(game);
  else if (wasFinished) put("localHistory", get("localHistory", []).filter(item => item.id !== game.id));
  persistLocal();
  render();
  queueEngine();
}

function pgnFor(game) {
  if (game.pgn) return game.pgn;
  const board = new Chess(game.fen);
  const date = new Date(game.finished || Date.now()).toISOString().slice(0, 10).replaceAll("-", ".");
  const name = raw => String(raw || "").replace(/[\r\n"\\]/g, " ");
  board.setHeader("Event", "静棋");
  board.setHeader("Site", "Quiet Chess");
  board.setHeader("Date", date);
  board.setHeader("White", name((state?.names ?? game.names)?.w || "白方"));
  board.setHeader("Black", name((state?.names ?? game.names)?.b || "黑方"));
  board.setHeader("Result", game.result);
  for (const move of game.moves) board.move({ from: move.slice(0, 2), to: move.slice(2, 4), promotion: move[4] });
  return board.pgn({ maxWidth: 80 });
}

function downloadPgn() {
  const game = getGame();
  const url = URL.createObjectURL(new Blob([pgnFor(game)], { type: "application/x-chess-pgn;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "quiet-chess-" + (state?.code || game.id) + ".pgn";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function loadHistory() {
  historyFailed = false;
  listings = get("localHistory", []);
  renderHistory();
  try {
    const online = await api("/history");
    listings = [...listings, ...online].sort((a, b) => b.finished - a.finished);
  } catch { historyFailed = true; }
  if (mode === "history") renderHistory();
}

function renderHistory() {
  renderSaved();
  const considered = listings.filter(game => game.side);
  const wins = considered.filter(game => game.result === resultFor(game.side)).length;
  const draws = considered.filter(game => game.result === "1/2-1/2").length;
  html($("#stats"), "<span>胜 <b>" + wins + "</b></span><span>和 <b>" + draws + "</b></span><span>负 <b>" +
    (considered.length - wins - draws) + "</b></span>");
  const note = historyFailed ? '<p class="empty">联机棋谱暂不可用。可照常打开本机棋谱。</p>' : "";
  html($("#history-list"), note + (listings.map(game => '<button class="history-item" type="button" data-history="' + esc(game.id) + '">' +
    esc(game.names?.w) + " · " + esc(game.names?.b) + '<small>' + resultTitle(game.result) + " · " +
    new Date(game.finished).toLocaleDateString("zh-CN") + (game.code ? " · 联机" : " · 本机") + "</small></button>").join("") ||
    '<p class="empty">完成一局棋后，棋谱会保存在这里。</p>'));
}

const positionDialog = $("#position-dialog");
let positionDraft;

function openPosition(fen, saved = null, challenge = false, steppedBack = false) {
  const board = new Chess(fen);
  const item = saved || get("saved-positions", []).find(entry => entry.fen === fen);
  const finished = board.isCheckmate() || board.isStalemate() || board.isInsufficientMaterial() ||
    Number(fen.split(" ")[4]) >= 150;
  const live = Boolean(state && !state.game.finished);
  const name = item?.name || (getGame()?.names ? Object.values(getGame().names).join(" · ") : "自定义局面") +
    " · " + (record[viewPly() - 1]?.san || "起始局面");
  positionDraft = { id: item?.id || randomHex(), fen, name };
  $("#position-title").textContent = challenge ? "从此处挑战电脑" : item ? "已收藏的局面" : "收藏局面";
  $("#position-name").value = name.slice(0, 36);
  $("#position-info").textContent = finished ? "局面已结束。可返回上一步再挑战，或在编辑器里调整。" :
    (steppedBack ? "已退到终局前一手 · " : "") + colors[board.turn()] + "走棋 · 第 " + fen.split(" ")[5] + " 回合" +
    (live ? " · 联机结束后可从历史棋谱打开" : " · 电脑对弈将另开一局");
  $("#position-side").value = item?.side || board.turn();
  $("#position-level").value = item?.level ?? "12";
  $("#position-save").textContent = item ? "更新收藏" : "收藏局面";
  visible($("#position-play"), !live && !finished);
  visible($("#position-edit"), !live);
  visible($("#position-side").closest(".form-row"), !live && !finished);
  positionDialog.showModal();
}

function renderSaved() {
  const items = get("saved-positions", []);
  $("#saved-count").textContent = "收藏局面 · " + items.length;
  html($("#saved-list"), items.map(item => '<div class="saved-row"><button class="history-item" data-position="' +
    esc(item.id) + '">' + esc(item.name) + '<small>' + colors[item.fen.split(" ")[1]] + '走棋 · ' +
    new Date(item.at).toLocaleDateString("zh-CN") + '</small></button><button class="text-button" data-remove="' +
    esc(item.id) + '">删除</button></div>').join("") || '<p class="empty">在棋盘下方点「收藏局面」保存在本机。</p>');
}

$("#saved-list").onclick = event => {
  const control = event.target.closest("button");
  if (!control) return;
  const items = get("saved-positions", []);
  const item = items.find(entry => entry.id === (control.dataset.position || control.dataset.remove));
  if (!item) return;
  if (control.dataset.position) openPosition(item.fen, item);
  else if (confirm("删除收藏「" + item.name + "」？")) {
    put("saved-positions", items.filter(entry => entry.id !== item.id));
    renderSaved();
  }
};
$("#position-open").onclick = () => {
  try {
    const fen = mode === "editor" ? validFen(editor.fen()) : positions[viewPly()];
    const items = get("saved-positions", []);
    const saved = items.find(entry => entry.fen === fen);
    if (saved) return openPosition(fen, saved);
    const title = mode === "drill" ? $("#drill-title").textContent : mode === "editor" ? "自定义局面" :
      [getGame().names?.w || state?.names.w || "白方", getGame().names?.b || state?.names.b || "黑方"].join(" · ");
    const name = title.slice(0, 24) + " · " + (record[viewPly() - 1]?.san || "起始局面");
    put("saved-positions", [{ id: randomHex(), fen, name, at: Date.now(), side: fen.split(" ")[1] }, ...items]);
    $("#position-open").textContent = "已收藏";
    alertUser("局面已保存，再点「已收藏」可命名。");
  }
  catch (error) { report(error); }
};
$("#continue-here").onclick = () => {
  const board = displayBoard();
  const back = viewPly() && (board.isCheckmate() || board.isStalemate() || board.isInsufficientMaterial() ||
    Number(positions[viewPly()].split(" ")[4]) >= 150);
  if (back) setReplay(viewPly() - 1);
  openPosition(positions[viewPly()], null, true, back);
};
$("#position-save").onclick = () => {
  const item = { ...positionDraft, name: $("#position-name").value.trim() || positionDraft.name,
    side: $("#position-side").value, level: $("#position-level").value, at: Date.now() };
  const rest = get("saved-positions", []).filter(entry => entry.fen !== item.fen);
  put("saved-positions", [item, ...rest]);
  positionDialog.close();
  if (getGame() && positions[viewPly()] === item.fen) $("#position-open").textContent = "已收藏";
  renderSaved();
  alertUser("局面已保存到「历史棋谱 → 收藏局面」。");
};
$("#position-play").onclick = () => {
  if (state && !state.game.finished) return;
  positionDialog.close();
  newLocal({ fen: positionDraft.fen, side: $("#position-side").value, level: $("#position-level").value, mode: "engine" });
};
$("#position-edit").onclick = () => {
  if (state && !state.game.finished) return;
  positionDialog.close();
  editor.load(positionDraft.fen);
  $("#editor-side").value = $("#position-side").value;
  navigate("editor");
};

function openHistory(id) {
  const match = listings.find(item => item.id === id);
  if (!match) return;
  navigate("archive");
  archiveGame = match;
  resetView(match.side || "w");
  updateBoard();
  render();
}

function formatEval(info) {
  if (!info || info.score === undefined) return "无评估";
  if (info.terminal) return info.terminal;
  if (info.unit === "mate") return (info.score >= 0 ? "白方" : "黑方") + "可在 " + Math.abs(info.score) + " 步内将杀";
  return (info.score >= 0 ? "+" : "") + (info.score / 100).toFixed(2);
}

function pvFor(fen, moves) {
  const board = new Chess(fen);
  const line = [];
  for (const uci of moves || []) {
    try { line.push(board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san); }
    catch { break; }
  }
  return line;
}

function normalized(info) {
  return info.unit === "mate" ? Math.sign(info.score) * (2000 - Math.abs(info.score) * 5) : info.score;
}

function analysisBlocked() {
  return Boolean(state && !state.game.finished && !(studying() && state.role));
}

function stopReview() {
  cancelAnalysis();
  render();
}

$("#review-stop").onclick = stopReview;
$("#review-open").onclick = () => {
  exitFocus();
  tab = "review";
  render();
  if (!analyzing && record.length && analysis.size < positions.length) analyze(true, 170);
  $("#review-panel").scrollIntoView({ block: "nearest" });
};
$("#review-report").onclick = event => {
  const button = event.target.closest("[data-before]");
  if (button) setReplay(Number(button.dataset.before));
};

function renderReport() {
  const root = $("#review-report");
  const complete = analysis.size === positions.length && record.length;
  visible(root, Boolean(complete && !analysisBlocked() && !studying()));
  if (root.hidden) return;
  const rows = [];
  let mistakes = 0, missed = 0, best = 0;
  record.forEach((move, ply) => {
    const before = analysis.get(ply), after = analysis.get(ply + 1);
    if (!before?.best || before.score === undefined || after?.score === undefined) return;
    const sign = move.color === "w" ? 1 : -1;
    const playedBest = move.lan === before.best;
    const mate = info => info.unit === "mate" && sign * info.score > 0;
    const lostMate = !playedBest && mate(before) && !mate(after);
    const loss = sign * (normalized(before) - normalized(after));
    const label = playedBest ? "最佳" : lostMate ? "漏杀" : loss >= 200 ? "严重失误" :
      loss >= 120 ? "失误" : loss >= 75 ? "欠佳" : "可行";
    if (playedBest) best++;
    else if (lostMate) missed++;
    else if (loss >= 120) mistakes++;
    const number = move.before.split(" ")[5] + (sign === 1 ? ". " : "... ");
    rows.push('<button data-before="' + ply + '" class="review-row' +
      (!playedBest && (lostMate || loss >= 120) ? " critical" : "") + '" aria-pressed="' + (viewPly() === ply) +
      '"><span>' + esc(number + move.san) + '</span><strong>' + label + '</strong><span>' +
      (playedBest ? "✓" : "建议 " + esc(before.suggested || before.best)) + '</span></button>');
  });
  html(root, '<p>最佳 ' + best + ' · 失误 ' + mistakes + ' · 漏杀 ' + missed +
    '</p><small>Stockfish 估计，点击着法查看落子前的局面。</small><div class="review-list">' + rows.join("") + '</div>');
}

function renderAnalysis() {
  const blocked = analysisBlocked();
  visible($("#review-stop"), reviewing && !blocked);
  let note = "Stockfish 评估以白方为正，可逐步分析或查看整局变化。";
  if (blocked) note = canStartStudy() ? "对方同意后暂停棋钟，双方可一起试走并查看引擎建议。" :
    studying() ? "观战中，可查看双方的试走。" : "对局结束后可使用引擎分析。";
  else if (studying()) note = (state ? "双方可同步试走黑白两方。" : "可自由试走黑白两方。") +
    "箭头为引擎建议，继续对局将回到实战局面。";
  $("#review-note").textContent = note;
  visible($("#analyze"), !blocked);
  visible($("#analyze-all"), !blocked);
  $("#analyze").disabled = blocked || analyzing;
  $("#analyze-all").disabled = blocked || analyzing || !record.length;
  const ply = viewPly();
  const info = analysis.get(ply);
  const previous = analysis.get(ply - 1);
  let summary = analyzing ? "<p>Stockfish 正在计算 · 已分析 " + analysis.size + " 个局面</p>" : "";
  if (info) {
    const line = pvFor(positions[ply], info.pv);
    summary += "<p><strong>" + esc(formatEval(info)) + "</strong>" + (info.depth ? " · 深度 " + info.depth : "") + "</p>";
    if (line.length) summary += "<p>建议 " + esc(line[0]) +
      (line.length > 1 ? " · 后续 " + esc(line.slice(1).join(" ")) : "") + "</p>";
    if (previous?.unit === "cp" && info.unit === "cp" && ply > 0) {
      const loss = Math.max(0, (normalized(previous) - normalized(info)) * (record[ply - 1].color === "w" ? 1 : -1));
      if (loss >= 75) summary += "<p>上一步 " + esc(record[ply - 1].san) + " · " +
        (loss >= 200 ? "严重失误" : loss >= 120 ? "失误" : "欠佳") + " · 估分下降 " +
        (loss / 100).toFixed(2) + " 兵</p>";
    }
  }
  html($("#analysis-summary"), summary);
  renderReport();
  visible($("#explain-form"), !blocked && explainEnabled && Boolean(info?.pv?.length));
  drawChart();
}

function drawChart() {
  const holder = $("#evaluation-chart");
  if (analysis.size < 2) { html(holder, ""); return; }
  html(holder, '<canvas id="eval-plot" style="width:100%;height:auto;display:block;cursor:pointer" width="640" height="180" aria-label="局面评估曲线，点击跳转着法"></canvas>');
  const canvas = $("#eval-plot");
  const context = canvas.getContext("2d");
  const styles = getComputedStyle(document.documentElement);
  const width = canvas.width;
  const height = canvas.height;
  const x = ply => 12 + ply / Math.max(1, record.length) * (width - 24);
  const y = info => height / 2 - Math.max(-600, Math.min(600, normalized(info))) / 600 * (height / 2 - 12);
  context.clearRect(0, 0, width, height);
  context.strokeStyle = styles.getPropertyValue("--faint");
  context.beginPath();
  context.moveTo(12, height / 2);
  context.lineTo(width - 12, height / 2);
  context.stroke();
  context.strokeStyle = styles.getPropertyValue("--good");
  context.fillStyle = context.strokeStyle;
  context.lineWidth = 3;
  context.beginPath();
  let last = -2;
  const entries = [...analysis.entries()].filter(([, info]) => info.score !== undefined).sort(([a], [b]) => a - b);
  for (const [ply, info] of entries) {
    const position = [x(ply), y(info)];
    if (ply === last + 1) context.lineTo(...position);
    else context.moveTo(...position);
    last = ply;
  }
  context.stroke();
  for (const [ply, info] of entries) {
    context.beginPath();
    context.arc(x(ply), y(info), ply === viewPly() ? 6 : 2.5, 0, Math.PI * 2);
    context.fill();
  }
  canvas.onclick = event => {
    const offset = (event.clientX - canvas.getBoundingClientRect().left) / canvas.clientWidth * width;
    setReplay(Math.round((offset - 12) / (width - 24) * record.length));
  };
}

async function analyze(all, ms = 0) {
  if (analyzing || analysisBlocked()) return;
  const run = ++analysisRun;
  const indices = all ? Array.from({ length: positions.length }, (_, index) => index) : [viewPly()];
  analyzing = true;
  reviewing = all;
  $("#review-open").textContent = all ? "复盘中…" : "查看复盘";
  renderHints();
  renderAnalysis();
  try {
    for (const ply of indices) {
      if (run !== analysisRun) return;
      if (all && analysis.has(ply)) continue;
      const fen = positions[ply];
      const board = new Chess(fen);
      const draw = ply === record.length && getGame().result === "1/2-1/2" &&
        !["协议和棋", "draw_agreed", "timeout_draw", "超时和棋（另一方子力不足）"].includes(getGame().reason);
      const result = board.isCheckmate() ? { score: board.turn() === "w" ? -1 : 1, unit: "mate", pv: [], terminal: "将杀" } :
        (draw || board.isStalemate() || board.isInsufficientMaterial()) ? { score: 0, unit: "cp", pv: [], terminal: "和棋" } :
        await reviewEngine.search(fen, { depth: all ? 10 : 14, ms, position: enginePosition(ply) });
      if (run !== analysisRun) return;
      if (result.best) result.suggested = pvFor(fen, [result.best])[0];
      analysis.set(ply, result);
      if (all) $("#review-open").textContent = "复盘 " + analysis.size + "/" + positions.length;
      if (studying() && ply === viewPly()) drawGuide();
      if (tab === "review") renderAnalysis();
    }
  } catch (error) {
    if (run === analysisRun) {
      hintRequested = false;
      report(error);
    }
  } finally {
    if (run === analysisRun) {
      analyzing = false;
      reviewing = false;
      $("#review-open").textContent = "查看复盘";
      renderHints();
      if (hintRequested) drawGuide();
      if (tab === "review") renderAnalysis();
    }
  }
}

async function copyLink(isWatch) {
  const url = inviteUrl(isWatch);
  try {
    await navigator.clipboard.writeText(url);
    alertUser(isWatch ? "观战链接已复制" : "邀请链接已复制");
  } catch {
    $("#share-url").value = url;
    $("#share-dialog").showModal();
    $("#share-url").select();
  }
}

function lockForm(form, operation) {
  const button = form.querySelector('button[type="submit"]');
  if (button.disabled) return;
  button.disabled = true;
  Promise.resolve().then(operation).catch(report).finally(() => { button.disabled = false; });
}

function setupHandicap(screen, selector) {
  const form = $(selector);
  const slot = form.querySelector("[data-handicap-panel]");
  slot.append($("#handicap-controls").content.cloneNode(true));
  const sidePicker = slot.querySelector("[data-handicap-side]");
  const picks = slot.querySelector("[data-handicap-picks]");
  const label = slot.querySelector("[data-handicap-label]");
  const clear = slot.querySelector("[data-handicap-clear]");
  const removed = new Set();
  const panel = { removed, preview: null };
  handicapPanels.set(screen, panel);

  function refresh() {
    label.textContent = removed.size ? "让子开局 · " + removed.size + " 枚" : "让子开局";
    clear.disabled = !removed.size;
    panel.preview = removed.size && !form.elements.fen.value.trim() ? new Chess() : null;
    if (panel.preview) for (const square of removed) panel.preview.remove(square);
    for (const button of picks.children) button.setAttribute("aria-pressed", removed.has(button.dataset.handicapSquare));
    if (mode === screen) render();
  }

  function showSide() {
    const side = sidePicker.value;
    const ranks = side === "w" ? [1, 2] : [8, 7];
    html(picks, ranks.flatMap(rank => [..."abcdefgh"].map(file => {
      const square = file + rank;
      const { type } = startingBoard.get(square);
      const description = square + " " + colors[side] + pieceName[type];
      return '<button type="button" data-handicap-square="' + square + '" title="' + description + '" aria-label="' +
        description + '"' + (type === "k" ? " disabled" : "") + ">" + pieceImage(side, type) + "</button>";
    })).join(""));
    removed.clear();
    refresh();
  }

  sidePicker.onchange = showSide;
  picks.onclick = event => {
    const square = event.target.closest("[data-handicap-square]")?.dataset.handicapSquare;
    if (!square || startingBoard.get(square).type === "k") return;
    if (removed.has(square)) removed.delete(square);
    else removed.add(square);
    refresh();
  };
  clear.onclick = () => {
    removed.clear();
    refresh();
  };
  form.elements.fen.addEventListener("input", refresh);
  showSide();
}

function getHandicap(screen, fen) {
  const handicap = [...handicapPanels.get(screen).removed].sort();
  if (fen && handicap.length) throw new Error("让子开局以标准棋局为起点。请清空自定义 FEN 或恢复全部棋子。");
  return handicap;
}

setupHandicap("online", "#create");
setupHandicap("local", "#local-form");

$("#create [name=time]").onchange = event => visible($("#clock-fields"), event.target.value === "custom");
$("#create").onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget;
  lockForm(form, async () => {
    const fields = Object.fromEntries(new FormData(form));
    const custom = fields.time === "custom";
    const name = fields.name.trim();
    const fen = fields.fen.trim();
    const handicap = getHandicap("online", fen);
    put("name", name);
    $("#take-seat [name=name]").value = name;
    const incoming = await api("/rooms", { body: {
      name, color: fields.color, fen, handicap,
      minutes: Number(custom ? fields.minutes : fields.time), increment: custom ? Number(fields.increment) : 0,
    } });
    await openRoom(incoming.code, false, incoming);
  });
};
$("#join-code").onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget;
  lockForm(form, () => openRoom(new FormData(form).get("code").trim().toUpperCase()));
};
$("#take-seat").onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget;
  lockForm(form, async () => {
    const name = new FormData(form).get("name").trim();
    const expected = session;
    const incoming = await api("/rooms/" + code + "/join", { body: { name } });
    if (expected !== session) return;
    put("name", name);
    $("#create [name=name]").value = name;
    rememberRoom(code);
    setState(incoming);
  });
};
$("#local-form [name=mode]").onchange = event => {
  const value = event.target.value;
  visible($("#engine-options"), value === "engine");
};
$("#local-form").onsubmit = event => {
  event.preventDefault();
  try {
    const settings = Object.fromEntries(new FormData(event.currentTarget));
    const fen = settings.fen.trim();
    settings.handicap = getHandicap("local", fen);
    settings.fen = validFen(handicapPanels.get("local").preview?.fen() || fen);
    newLocal(settings);
  } catch (error) { report(error); }
};
$("#chat-form").onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget;
  lockForm(form, async () => {
    const body = new FormData(form).get("body").trim();
    if (body && await send("chat", { body })) form.reset();
  });
};
$("#explain-form").onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget;
  lockForm(form, async () => {
    const game = getGame();
    const ply = viewPly();
    const info = analysis.get(ply);
    if (!info?.pv?.length) return;
    const access = new FormData(form).get("access");
    const outcome = await api("/explain", {
      body: { fen: positions[ply], pv: info.pv.slice(0, 12), score: info.unit === "cp" ? info.score : null },
      headers: { "X-Chess-Access": access },
    });
    if (game.id !== getGame()?.id || ply !== viewPly() || analysis.get(ply) !== info) return;
    $("#explanation").textContent = outcome.text;
    visible($("#explanation"), true);
  });
};

$("#home").onclick = () => navigate("home");
for (const control of $$("[data-local-mode]")) control.onclick = () => {
  const field = $("#local-form [name=mode]");
  field.value = control.dataset.localMode;
  field.dispatchEvent(new Event("change"));
  navigate("local");
};
$("#settings-open").onclick = $("#palette").onclick = () => {
  $("#auto-review").checked = autoReview;
  $("#appearance").value = document.documentElement.dataset.theme;
  $("#board-theme").value = document.documentElement.dataset.palette;
  $("#sound-setting").checked = soundEnabled;
  $("#motion-setting").value = speed;
  $("#motion-follow-system").checked = boardMotion.followSystem;
  updateMotionNote();
  $("#preferences").showModal();
};
$("#appearance").onchange = event => setTheme(event.target.value);
$("#board-theme").onchange = event => {
  document.documentElement.dataset.palette = event.target.value;
  put("palette", event.target.value);
};
function updateMotionNote() {
  $("#motion-note").hidden = speed === "off" || !(boardMotion.followSystem && reducedMotion.matches);
}
reducedMotion.addEventListener("change", updateMotionNote);
$("#motion-setting").onchange = event => {
  speed = event.target.value;
  put("motion", speed);
  updateMotionNote();
  if (!animationDuration()) boardMotion.finish();
};
$("#motion-follow-system").onchange = event => {
  boardMotion.followSystem = event.target.checked;
  put("motion-follow-system", boardMotion.followSystem);
  updateMotionNote();
  if (!animationDuration()) boardMotion.finish();
};
$("#auto-review").onchange = event => {
  autoReview = event.target.checked;
  put("auto-review", autoReview);
  if (!autoReview && reviewing) stopReview();
};
$("#sound-setting").onchange = event => {
  soundEnabled = event.target.checked;
  put("sound", soundEnabled);
  if (soundEnabled) playSound({});
};
$("#leave").onclick = () => navigate(mode === "playing" ? "local" : mode === "archive" ? "history" : "online");
$("#resume-online").onclick = () => openRoom(get("lastRoom")).catch(report);
$("#resume-local").onclick = resumeLocal;
$("#copy-link").onclick = () => copyLink(false);
$("#copy-watch").onclick = () => copyLink(true);
$("#study-request").onclick = $("#study-start").onclick = () => studyControl("start");
$("#study-back").onclick = () => replay === null ? studyControl("study_back") : setReplay(null);
$("#study-reset").onclick = () => studyControl("study_reset");
$("#study-resume").onclick = () => studyControl("resume");
$("#analyze").onclick = () => analyze(false);
$("#board-hint").onclick = () => {
  if ($("#board-hint").disabled) return;
  hintRequested = !hintRequested;
  if (hintRequested && !computerHint()) {
    analyze(false, 650);
    return;
  }
  renderHints();
  drawGuide();
};
$("#analyze-all").onclick = () => analyze(true);
$("#pgn").onclick = downloadPgn;
$("#share-position").onclick = () => send("review", { ply: viewPly() });
$("#follow-review").onchange = event => {
  follow = event.target.checked;
  if (follow) setReplay(state.game.review, false);
};
$("#flip").onclick = () => { orientation = opponent(orientation); drawBoard(); playerRows(); };
$("#promotion").onclose = event => {
  const value = event.currentTarget.returnValue;
  if (value && promotionContext?.id === getGame()?.id && promotionContext?.count === record.length) {
    submitMove(promotionContext.from + promotionContext.to + value);
  }
  else dragReturn();
  promotionContext = null;
};

$("#stalemate-warning").onclose = event => {
  const pending = warningMove;
  warningMove = null;
  if (event.target.returnValue === "play" && pending && pending.game === localGame &&
      pending.fen === turnBoard.fen() && canMove()) {
    commitLocal(pending.uci);
    queueEngine();
  }
};
const markTools = new MarkTools({
  allowed: () => studying() && (!state || state.role) && viewPly() === record.length && !pendingMove,
  marks: () => studying() && viewPly() === record.length ? getGame().marks || [] : [],
  role: () => state?.role || "w",
  refresh: () => { selected = null; render(); },
  draw: marks => boardMotion.marks(marks),
  change: squares => {
    if (state) return send(squares ? "mark" : "clear_marks", { body: squares, ply: viewPly() });
    const marks = localGame.marks ??= [];
    const index = marks.findIndex(item => item.squares === squares);
    if (!squares) marks.length = 0;
    else if (index >= 0) marks.splice(index, 1);
    else if (marks.length < 24) marks.push({ by: "w", squares });
    else return alertUser("请先清除部分标记。");
    persistLocal();
    render();
  },
});
const boardEl = $("#board");
boardEl.onclick = event => {
  if (suppressClick && event.detail > 0) { suppressClick = false; return; }
  const square = event.target.closest("[data-square]");
  if (square) selectSquare(square.dataset.square);
};
boardEl.onkeydown = event => {
  const direction = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -8, ArrowDown: 8 }[event.key];
  if (!direction || !event.target.dataset.square) return;
  const from = boardOrder.indexOf(event.target.dataset.square);
  const next = from + direction;
  if (next < 0 || next >= 64 || Math.abs(direction) === 1 && Math.floor(from / 8) !== Math.floor(next / 8)) return;
  event.preventDefault();
  event.target.tabIndex = -1;
  boardEl.children[next].tabIndex = 0;
  boardEl.children[next].focus();
};
boardEl.onpointerdown = event => {
  suppressClick = false;
  const square = event.target.closest(".movable");
  if (!square || event.button !== 0 || !event.isPrimary) return;
  pointer = { id: event.pointerId, square: square.dataset.square, x: event.clientX, y: event.clientY };
  square.setPointerCapture(event.pointerId);
};
boardEl.onpointermove = event => {
  if (event.pointerId !== pointer?.id) return;
  if (!pointer.started && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 5) {
    pointer.started = true;
    selected = pointer.square;
    boardMotion.beginDrag(pointer.square, pointer.x, pointer.y, animationDuration() > 0);
    drawBoard();
  }
  if (pointer.started) boardMotion.moveDrag(event.clientX, event.clientY);
};
boardEl.onpointerup = event => {
  if (event.pointerId !== pointer?.id) return;
  const from = pointer.square;
  const started = pointer.started;
  pointer = null;
  if (!started) return;
  suppressClick = true;
  const to = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-square]")?.dataset.square;
  if (mode === "editor") {
    if (to && from !== to) editor.place(to, from, null);
    dragReturn();
    renderEditor();
    return;
  }
  if (!to || from === to || !canMove() || !boardMotion.drag) { dragReturn(); return; }
  boardMotion.moveDrag(event.clientX, event.clientY, true);
  boardMotion.drag.released = true;
  requestMove(from, to);
};
boardEl.onpointercancel = boardEl.onlostpointercapture = event => {
  if (event.pointerId === pointer?.id) {
    pointer = null;
    dragReturn();
  }
};
for (const control of $$("[data-page]")) control.onclick = () => navigate(control.dataset.page);
for (const control of $$("[data-tab]")) control.onclick = () => { tab = control.dataset.tab; render(); };
for (const control of $$("[data-replay]")) {
  control.onclick = () => setReplay({ start: 0, previous: viewPly() - 1, next: viewPly() + 1, latest: null }[control.dataset.replay]);
}
$("#move-list").onclick = event => {
  const control = event.target.closest("[data-ply]");
  if (control) setReplay(Number(control.dataset.ply));
};
$("#history-list").onclick = event => {
  const control = event.target.closest("[data-history]");
  if (control) openHistory(control.dataset.history);
};
$("#room").onclick = event => {
  const control = event.target.closest("[data-action]");
  if (!control) return;
  const action = control.dataset.action;
  if (offerNames[action]) send("propose", { kind: action });
  else if (action === "accept" || action === "decline") send("answer", { accepted: action === "accept" });
  else if (action === "resign" && confirm("确定认输吗？")) send("resign");
  else if (action === "claim") send("claim");
  else if (action === "withdraw") send("withdraw");
  else if (action === "local-swap" && confirm("请双方棋手确认交换黑白。确认后继续当前对局。")) {
    const names = localGame.names;
    localGame.names = { w: names.b === colors.b ? localPlayers.b : names.b,
      b: names.w === colors.w ? localPlayers.w : names.w };
    localGame.orientation = orientation = opponent(orientation);
    selected = null;
    persistLocal();
    render();
  }
  else if (action === "local-restart" && (localGame.finished || !record.length || confirm("重新开始这一局？"))) {
    newLocal(localGame.settings);
  } else if (action === "local-resign" && confirm("确定认输吗？")) {
    endLocal(resultFor(opponent(localGame.side || turnBoard.turn())), "认输");
  } else if (action === "local-draw" && confirm("以和棋结束本局？")) {
    endLocal("1/2-1/2", "协议和棋");
  }
};

const editorTools = $("#editor-pieces");
const editorFields = ["turn", "ep", "half", "full"];
const editorMessage = (message = "") => { $("#editor-error").textContent = message; };
function renderEditor(redraw = true) {
  $("#position-open").textContent = get("saved-positions", []).some(item => item.fen === editor.fen()) ? "已收藏" : "收藏局面";
  $("#editor-fen").value = editor.fen();
  for (const field of editorFields) $("#editor-" + field).value = editor.data[field];
  for (const checkbox of $$("#editor-castle input")) checkbox.checked = editor.data.castling.includes(checkbox.value);
  for (const button of editorTools.children) button.setAttribute("aria-pressed", (editor.tool || "move") === button.dataset.tool);
  $('[data-edit="undo"]').disabled = !editor.stack.length;
  $('[data-edit="redo"]').disabled = !editor.future.length;
  if (redraw) {
    editorMessage();
    drawBoard();
    $("#board-status").textContent = colors[editor.data.turn] + "先走";
  }
}

html(editorTools, [..."KQRBNPkqrbnp"].map(piece => {
  const type = piece.toLowerCase();
  const side = piece === type ? "b" : "w";
  return '<button type="button" data-tool="' + piece + '" aria-label="' + colors[side] + pieceName[type] + '">' +
    pieceImage(side, type) + '</button>';
}).join("") + '<button type="button" data-tool="move">移动</button><button type="button" data-tool="erase">删除</button>');
editorTools.onclick = event => {
  const tool = event.target.closest("[data-tool]")?.dataset.tool;
  if (!tool) return;
  editor.tool = tool === "move" ? null : tool;
  editor.source = null;
  renderEditor();
};
let palettePointer;
editorTools.onpointerdown = event => {
  const button = event.target.closest("[data-tool]");
  if (event.button !== 0 || button?.dataset.tool.length !== 1) return;
  palettePointer = { button, id: event.pointerId, x: event.clientX, y: event.clientY };
  button.setPointerCapture(event.pointerId);
};
editorTools.onpointermove = event => {
  if (event.pointerId !== palettePointer?.id) return;
  const drag = palettePointer;
  if (!drag.ghost && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 5) {
    drag.ghost = drag.button.querySelector("img").cloneNode();
    drag.ghost.className = "editor-ghost";
    document.body.append(drag.ghost);
  }
  if (drag.ghost) {
    drag.ghost.style.left = event.clientX + "px";
    drag.ghost.style.top = event.clientY + "px";
  }
};
editorTools.onpointerup = event => {
  if (event.pointerId !== palettePointer?.id) return;
  const square = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-square]")?.dataset.square;
  if (square) {
    editor.tool = palettePointer.button.dataset.tool;
    editor.place(square, null);
    renderEditor();
  }
  palettePointer.ghost?.remove();
  palettePointer = null;
};
editorTools.onpointercancel = editorTools.onlostpointercapture = () => {
  palettePointer?.ghost?.remove();
  palettePointer = null;
};
for (const field of editorFields) $("#editor-" + field).onchange = event => {
  editor.commit({ ...editor.data, [field]: event.target.value });
  renderEditor();
};
$("#editor-castle").onchange = () => {
  editor.commit({ ...editor.data, castling: $$("#editor-castle input:checked").map(input => input.value).join("") || "-" });
  renderEditor();
};
$("#editor-mode").onchange = event => {
  visible($("#editor-level-label"), event.target.value === "engine");
  $("#editor-launch").textContent = ({ analysis: "开始分析", online: "创建不限时房间", save: "保存训练题" })[event.target.value] || "开始对弈";
};
$("#editor").addEventListener("click", async event => {
  const action = event.target.closest("[data-edit]")?.dataset.edit;
  if (!action) return;
  const field = $("#editor-fen");
  try {
    if (action === "undo" || action === "redo") editor.rewind(action === "redo");
    if (action === "clear" || action === "reset") editor.load(action === "reset" ? initial : "8/8/8/8/8/8/8/8 w - - 0 1");
    if (action === "import") editor.load(field.value);
    if (action === "copy") {
      try { await navigator.clipboard.writeText(editor.fen()); alertUser("FEN 已复制。"); }
      catch { field.value = editor.fen(); field.select(); editorMessage("已选中 FEN，请使用系统复制。"); }
      return;
    }
    renderEditor();
  } catch (error) { editorMessage(error.message); }
});
$("#editor-launch").onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const fen = validFen(editor.fen());
    const side = $("#editor-side").value;
    const next = $("#editor-mode").value;
    if (next === "save") {
      const saved = get("personal-puzzles", []);
      if (saved.some(item => item.fen === fen && item.side === side)) throw new Error("这个局面和执棋颜色已经保存。");
      put("personal-puzzles", [...saved, { id: "personal-" + randomHex(), fen, side, name: "自定义残局 " + (saved.length + 1) }]);
      editorMessage("已保存个人残局。");
    } else if (next === "online") {
      const expected = session;
      const incoming = await api("/rooms", { body: { name: get("name", ""), color: side, fen, minutes: 0, increment: 0 } });
      if (expected === session) await openRoom(incoming.code, false, incoming);
    } else {
      newLocal({ mode: next, side, fen, level: $("#editor-level").value, orientation: side });
    }
  } catch (error) { editorMessage(error.message); }
  finally { button.disabled = false; }
};

training = new Training({
  get, put, render, report, board: () => turnBoard, game: () => localGame,
  inCenter: () => mode === "training", canRestore: () => mode === "home" && new URLSearchParams(location.search).has("training"),
  center: () => navigate("training"),
  hint: fen => reviewEngine.search(fen, { ms: 650, position: enginePosition(record.length) }),
  stopHint: () => { if (reviewEngine.request || reviewEngine.startup) reviewEngine.cancel(); },
  finish: (result, reason) => {
    if (!localGame || localGame.finished) return;
    endLocal(result, reason);
  },
  start: (run, moves = [], saved = {}) => {
    navigate("drill");
    history.replaceState(null, "", "/?training=1");
    localGame = {
      id: "drill-" + randomHex(), mode: "drill", fen: run.fen, side: run.color, moves,
      level: 20,
      names: { [run.color]: get("name", "") || "棋手", [opponent(run.color)]: run.item.type === "mate" ? "题库防守" : "Stockfish" },
      result: saved.result || "*", finished: saved.finished || null, reason: saved.reason,
    };
    resetView(run.color);
    updateBoard();
    training.save(localGame);
    render();
    queueEngine();
  },
});
$("#board-retry").onclick = queueEngine;
async function submitBoardOffer(action, choice) {
  const requestSession = session;
  boardOfferSubmitting = requestSession;
  renderBoardActions();
  try {
    if (action.kind === "send") await send("propose", { kind: action.offer });
    else await send("answer", { accepted: choice === "confirm" });
  } finally {
    if (boardOfferSubmitting === requestSession) {
      boardOfferSubmitting = null;
      renderBoardActions();
    }
  }
}

$("#result-undo").onclick = event => {
  event.preventDefault();
  resultDialog.close();
  showBoardDialog(boardOffer("undo"));
};
$("#board-undo").onclick = () => showBoardDialog(boardOffer("undo"));
$("#board-rematch").onclick = () => {
  if (canReplayLocal()) {
    newLocal(localGame.settings);
    return;
  }
  const action = boardOffer("rematch");
  if (action?.offer !== "rematch") return;
  if (action.kind === "send") submitBoardOffer(action, "confirm");
  else showBoardDialog(action);
};
boardDialog.onclose = () => {
  const action = boardPrompt;
  boardPrompt = null;
  if (!sameBoardOffer(action, boardOffer())) {
    renderBoardActions();
    return;
  }
  const choice = boardDialog.returnValue;
  if (action.kind === "local") {
    if (choice === "confirm") undoLocal();
  } else if (choice === "confirm" || choice === "decline") {
    submitBoardOffer(action, choice);
  }
};
document.addEventListener("close", event => {
  if (event.target !== boardDialog && event.target instanceof HTMLDialogElement) renderBoardActions();
}, true);
$("#training-method").onchange = event => visible($("#training-limit-label"), event.target.value === "challenge");

const params = new URLSearchParams(location.search);
if (params.has("room")) {
  const room = params.get("room").toUpperCase();
  openRoom(room, params.get("watch") === "1").catch(report);
} else if (params.has("training") && get("training-session")) {
  training.resume().catch(error => { navigate("training"); report(error); });
}
window.addEventListener("pagehide", () => { if (mode === "drill") training.save(localGame); });
document.addEventListener("visibilitychange", () => {
  if (mode !== "drill" || training.current.finished) return;
  const run = training.current;
  if (document.hidden && run.since !== null) {
    run.elapsed += Date.now() - run.since;
    run.since = null;
    training.save(localGame);
  } else if (!document.hidden && run.since === null) {
    run.since = Date.now();
  }
});
render();
if (navigator.onLine) {
  api("/config").then(config => { explainEnabled = config.explain; }).catch(() => {});
}
if ("serviceWorker" in navigator && window.isSecureContext) {
  navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => {});
}
