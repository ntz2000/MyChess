"""FastAPI application for a single-process private chess server."""
import asyncio
from collections import Counter, defaultdict
from contextlib import asynccontextmanager, closing, suppress
from datetime import datetime, timezone
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import chess
import chess.pgn
from fastapi import FastAPI, HTTPException, Request as Incoming, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
CODE = re.compile(r"[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{7}")
TOKEN = re.compile(r"[a-f0-9]{64}")
COLORS = ("w", "b")
listeners = defaultdict(dict)
presence = defaultdict(Counter)
timed_rooms = set()
REASONS = {
    "checkmate": "将杀", "stalemate": "逼和", "insufficient_material": "子力不足",
    "seventyfive_moves": "七十五回合规则", "fivefold_repetition": "五次重复局面",
    "draw_claim": "规则和棋", "draw_agreed": "协议和棋", "resign": "认输",
    "timeout": "超时", "timeout_draw": "超时和棋（另一方子力不足）",
}
PROPOSALS = {"undo", "draw", "swap", "rematch", "study"}


def timestamp():
    return time.time_ns() // 1_000_000


def database():
    path = Path(os.environ.get("CHESS_DB", ROOT / "data" / "chess.sqlite3"))
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=5)
    conn.row_factory = sqlite3.Row
    return conn


@asynccontextmanager
async def lifespan(_app):
    with closing(database()) as conn, conn:
        conn.executescript("""
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS rooms (
                code TEXT PRIMARY KEY, data TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS games (
                id TEXT PRIMARY KEY, code TEXT NOT NULL, white TEXT, black TEXT,
                finished INTEGER NOT NULL, data TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS games_white ON games (white, finished DESC);
            CREATE INDEX IF NOT EXISTS games_black ON games (black, finished DESC);
        """)
        timed_rooms.clear()
        timed_rooms.update(row["code"] for row in conn.execute("""
            SELECT code FROM rooms WHERE json_extract(data, '$.minutes') > 0
              AND json_extract(data, '$.game.started') IS NOT NULL
              AND json_extract(data, '$.game.finished') IS NULL
        """))
    sweep = asyncio.create_task(sweep_timers())
    try:
        yield
    finally:
        sweep.cancel()
        with suppress(asyncio.CancelledError):
            await sweep


app = FastAPI(title="静棋", lifespan=lifespan, docs_url=None, redoc_url=None)


class NewRoom(BaseModel):
    name: str = Field(max_length=24)
    color: str = Field(default="random", pattern="^(w|b|random)$")
    minutes: int = Field(default=0, ge=0, le=180)
    increment: int = Field(default=0, ge=0, le=120)
    fen: str = Field(default="", max_length=120)
    handicap: list[str] = Field(default_factory=list, max_length=15)


class Join(BaseModel):
    name: str = Field(max_length=24)


class Action(BaseModel):
    action: str = Field(max_length=20)
    game: str | None = Field(default=None, max_length=24)
    revision: int | None = Field(default=None, ge=0)
    uci: str | None = Field(default=None, max_length=5)
    kind: str | None = Field(default=None, max_length=12)
    accepted: bool = False
    body: str = Field(default="", max_length=280)
    ply: int = Field(default=0, ge=0)


class Explanation(BaseModel):
    fen: str = Field(max_length=120)
    pv: list[str] = Field(default_factory=list, max_length=12)
    score: int | None = Field(default=None, ge=-100000, le=100000)


def identity(raw):
    if not raw or not TOKEN.fullmatch(raw):
        raise HTTPException(401, "请刷新页面，重新建立浏览器身份。")
    return raw


def client(request):
    return identity(request.headers.get("authorization", "").removeprefix("Bearer "))


def nickname(value):
    return value.strip() or "棋友"


def unpack(raw):
    return json.loads(raw)


def get_room(conn, code):
    if not CODE.fullmatch(code):
        raise HTTPException(404, "找不到这个房间，请检查房间码。")
    row = conn.execute("SELECT data FROM rooms WHERE code = ?", (code,)).fetchone()
    if row is None:
        raise HTTPException(404, "找不到这个房间，请检查房间码。")
    return unpack(row["data"])


def public_names(room):
    return {color: seat["name"] if seat else None for color, seat in room["players"].items()}


def color_for(room, token):
    return next((color for color, seat in room["players"].items() if seat and hmac.compare_digest(seat["token"], token)), None)


def save_room(conn, room):
    room["version"] = room.get("version", 0) + 1
    conn.execute("INSERT INTO rooms VALUES (?, ?) ON CONFLICT(code) DO UPDATE SET data = excluded.data",
                 (room["code"], json.dumps(room, ensure_ascii=False)))
    game = room["game"]
    if room["minutes"] and game["started"] and not game["finished"]:
        timed_rooms.add(room["code"])
    else:
        timed_rooms.discard(room["code"])
    if game["finished"]:
        saved = {"id": game["id"], "code": room["code"], "names": public_names(room), **game}
        tokens = [room["players"][c]["token"] if room["players"][c] else None for c in COLORS]
        conn.execute("INSERT OR IGNORE INTO games VALUES (?, ?, ?, ?, ?, ?)",
                     (game["id"], room["code"], *tokens, game["finished"], json.dumps(saved, ensure_ascii=False)))


def publish(code):
    for event in tuple(listeners.get(code, {}).values()):
        event.set()


def new_game(room, start=False):
    base = room["minutes"] * 60000
    return {
        "id": secrets.token_hex(10), "fen": room["fen"], "handicap": room.get("handicap", []),
        "moves": [], "revision": 0,
        "clock": dict.fromkeys(COLORS, base), "clock_history": [],
        "started": timestamp() if start else None, "finished": None, "result": "*",
        "reason": None, "proposal": None, "review": 0,
    }


def board_for(game):
    board = chess.Board(game["fen"])
    for move in game["moves"]:
        board.push_uci(move)
    return board


def side(board):
    return "w" if board.turn else "b"


def result_for(color):
    return "1-0" if color == "w" else "0-1"


def other(color):
    return "b" if color == "w" else "w"


def finish(game, result, reason):
    game.update(result=result, reason=reason, finished=timestamp(), proposal=None,
                review=len(game["moves"]))


def reason_label(game):
    if game["reason"] == "draw_claim" and game.get("claim_rule"):
        return game["claim_rule"] + "（申诉和棋）"
    return REASONS.get(game["reason"])


def live_clock(room, board, now):
    game = room["game"]
    clock = game["clock"].copy()
    if room["minutes"] and game["started"] is not None and not game["finished"]:
        active = side(board)
        clock[active] = max(0, clock[active] - max(0, now - game["started"]))
    return clock


def check_timeout(room, board, now):
    game = room["game"]
    if not room["minutes"] or game["started"] is None or game["finished"]:
        return False
    clock = live_clock(room, board, now)
    active = side(board)
    if clock[active] > 0:
        return False
    deadline = game["started"] + game["clock"][active]
    game["clock"] = clock
    winner = other(active)
    if board.has_insufficient_material(winner == "w"):
        finish(game, "1/2-1/2", "timeout_draw")
    else:
        finish(game, result_for(winner), "timeout")
    game["finished"] = deadline
    game["revision"] += 1
    return True


def maybe_finish(board, game):
    outcome = board.outcome()
    if outcome:
        finish(game, outcome.result(), outcome.termination.name.lower())


def snapshot(room, board, token):
    game = room["game"]
    now = timestamp()
    active = bool(game["started"] and not game["finished"])
    online = presence.get(room["code"], {})
    seats_online = {c: bool(seat and online.get(seat["token"])) for c, seat in room["players"].items()}
    player_tokens = {seat["token"] for seat in room["players"].values() if seat}
    role = color_for(room, token)
    return {
        "code": room["code"], "version": room.get("version", 0), "minutes": room["minutes"], "increment": room["increment"],
        "names": public_names(room), "online": seats_online, "role": role,
        "spectators": sum(t not in player_tokens for t in online), "can_join": not all(room["players"].values()),
        "messages": room["messages"], "game": {
            **{k: game[k] for k in ("id", "fen", "moves", "started", "finished", "result", "reason",
                                    "proposal", "review", "revision")},
            "handicap": game.get("handicap", []), "reason_label": reason_label(game), "turn": side(board),
            "clock": live_clock(room, board, now), "active": active, "study": game.get("study"),
            "marks": game.get("marks", []),
            "claimable": active and role == side(board) and board.can_claim_draw(),
        }
    }


def state_for(code, token):
    with closing(database()) as conn, conn:
        room = get_room(conn, code)
        board = board_for(room["game"])
        expired = check_timeout(room, board, timestamp())
        if expired:
            save_room(conn, room)
        state = snapshot(room, board, token)
    if expired:
        publish(code)
    return state


async def sweep_timers():
    while True:
        await asyncio.sleep(1)
        if not timed_rooms:
            continue
        changed = []
        with closing(database()) as conn, conn:
            now = timestamp()
            for code in tuple(timed_rooms):
                room = get_room(conn, code)
                if check_timeout(room, board_for(room["game"]), now):
                    save_room(conn, room)
                    changed.append(code)
        for code in changed:
            publish(code)


@app.exception_handler(HTTPException)
async def handle_http(_request, exc):
    return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)


@app.get("/api/config")
async def config():
    return {"explain": all(os.environ.get(key) for key in (
        "CHESS_LLM_MODEL", "CHESS_LLM_API_KEY", "CHESS_LLM_ACCESS_CODE",
    ))}


@app.get("/api/health")
async def health():
    return {"ok": True}


def apply_handicap(board, squares):
    """Remove selected starting pieces and revoke the corresponding castling rights."""
    try:
        positions = [chess.parse_square(square) for square in squares]
    except ValueError as error:
        raise HTTPException(422, "让子格格式无效。") from error
    pieces = [board.piece_at(square) for square in positions]
    if any(piece is None or piece.piece_type == chess.KING for piece in pieces):
        raise HTTPException(422, "请选择开局时存在的非王棋子。")
    if len(set(positions)) != len(positions) or len({piece.color for piece in pieces}) != 1:
        raise HTTPException(422, "请选择同一方的不同棋子。")
    for square in positions:
        board.remove_piece_at(square)
    board.castling_rights = board.clean_castling_rights()


@app.post("/api/rooms", status_code=201)
async def create_room(body: NewRoom, request: Incoming):
    token = client(request)
    try:
        board = chess.Board(body.fen.strip() or chess.STARTING_FEN)
    except ValueError as error:
        raise HTTPException(422, "FEN 格式无效。") from error
    if body.handicap:
        if body.fen.strip():
            raise HTTPException(422, "让子开局以标准棋局为起点，请清空自定义 FEN。")
        apply_handicap(board, body.handicap)
    status = board.status()
    invalid = (
        (chess.STATUS_NO_WHITE_KING | chess.STATUS_NO_BLACK_KING | chess.STATUS_TOO_MANY_KINGS, "双方各需要恰好一个王。"),
        (chess.STATUS_PAWNS_ON_BACKRANK, "兵不能放在第一或第八横线。"),
        (chess.STATUS_BAD_CASTLING_RIGHTS, "易位权与王、车的初始位置不符。"),
        (chess.STATUS_INVALID_EP_SQUARE, "过路兵目标与上一步兵走两格的局面不符。"),
        (chess.STATUS_OPPOSITE_CHECK, "未轮到走棋的一方不能被将军，双方的王不能相邻。"),
        (chess.STATUS_TOO_MANY_CHECKERS | chess.STATUS_IMPOSSIBLE_CHECK, "当前将军状态不符合规则。"),
    )
    for flag, message in invalid:
        if status & flag:
            raise HTTPException(422, message)
    if status != chess.STATUS_VALID or board.is_game_over():
        raise HTTPException(422, "请输入合法且尚未结束的棋局。")
    color = secrets.choice(COLORS) if body.color == "random" else body.color
    alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
    with closing(database()) as conn, conn:
        while True:
            code = "".join(secrets.choice(alphabet) for _ in range(7))
            if not conn.execute("SELECT 1 FROM rooms WHERE code = ?", (code,)).fetchone():
                break
        room = {
            "code": code, "fen": board.fen(), "minutes": body.minutes,
            "increment": body.increment if body.minutes else 0, "messages": [], "handicap": sorted(body.handicap),
            "players": {color: {"name": nickname(body.name), "token": token}, other(color): None},
        }
        room["game"] = new_game(room)
        save_room(conn, room)
    return snapshot(room, board, token)


@app.get("/api/rooms/{code}")
async def room_state(code: str, request: Incoming):
    return state_for(code, client(request))


@app.post("/api/rooms/{code}/join")
async def join_room(code: str, body: Join, request: Incoming):
    token = client(request)
    with closing(database()) as conn, conn:
        room = get_room(conn, code)
        if not color_for(room, token):
            color = next((c for c in COLORS if room["players"][c] is None), None)
            if color is None:
                raise HTTPException(409, "两个座位已满，可以继续观战。")
            room["players"][color] = {"name": nickname(body.name), "token": token}
            room["game"]["started"] = timestamp()
            room["game"]["revision"] += 1
            save_room(conn, room)
        board = board_for(room["game"])
        state = snapshot(room, board, token)
    publish(code)
    return state


def legal_move(board, uci):
    try:
        move = board.parse_uci(uci or "")
        if not move:
            raise ValueError
    except ValueError as error:
        raise HTTPException(422, "这步棋不能走。") from error
    return move


def play_move(room, board, role, uci, now):
    game = room["game"]
    if side(board) != role:
        raise HTTPException(409, "还没轮到你。")
    move = legal_move(board, uci)
    clock = live_clock(room, board, now)
    game["clock_history"].append(game["clock"])
    if room["minutes"]:
        clock[role] += room["increment"] * 1000
    game.update(clock=clock, started=now)
    if game["proposal"] and game["proposal"]["kind"] != "swap":
        game["proposal"] = None
    game["moves"].append(move.uci())
    board.push(move)
    maybe_finish(board, game)


def study_action(game, body, now):
    line = game["study"]
    if body.action == "resume":
        del game["study"]
        game["started"] = now
    elif body.action == "study_reset":
        game["study"] = game["moves"].copy()
    elif body.action == "study_back" and line:
        line.pop()
    elif body.action == "study_move" and body.ply <= len(line):
        branch = line[:body.ply]
        board = board_for({"fen": game["fen"], "moves": branch})
        branch.append(legal_move(board, body.uci).uci())
        game["study"] = branch
    else:
        raise HTTPException(409, "共同分析中，请先返回对局。")
    game.pop("marks", None)


def annotate(game, body, role):
    if body.ply != len(game["study"]):
        raise HTTPException(409, "请回到最新试走局面再标记。")
    if body.action == "clear_marks":
        game.pop("marks", None)
        return
    if not re.fullmatch(r"[a-h][1-8](?:[a-h][1-8])?", body.body) or body.body[:2] == body.body[2:]:
        raise HTTPException(422, "标记坐标无效。")
    marks = game.setdefault("marks", [])
    mark = {"by": role, "squares": body.body}
    if mark in marks:
        marks.remove(mark)
    elif len(marks) >= 24:
        raise HTTPException(409, "请先清除部分标记。")
    else:
        marks.append(mark)


def apply_action(room, board, role, body, now):
    game = room["game"]
    active = game["started"] is not None and not game["finished"]
    action = body.action
    if body.game != game["id"]:
        raise HTTPException(409, "对局已更新，请重试。")
    if action == "review" and game["finished"]:
        if body.ply > len(game["moves"]):
            raise HTTPException(422, "无效的棋谱位置。")
        game["review"] = body.ply
        return board
    if body.revision != game["revision"]:
        raise HTTPException(409, "对局已更新，请重试。")
    if game.get("study") is not None:
        # Room version orders annotations. The chess position revision stays
        # unchanged so a concurrent mark cannot discard a move or engine result.
        if action in {"mark", "clear_marks"}:
            annotate(game, body, role)
            return board
        study_action(game, body, now)
    elif action == "move" and active:
        play_move(room, board, role, body.uci, now)
    elif action == "resign" and active:
        game["clock"] = live_clock(room, board, now)
        finish(game, result_for(other(role)), "resign")
    elif action == "claim" and active and side(board) == role and board.can_claim_draw():
        game["clock"] = live_clock(room, board, now)
        game["claim_rule"] = "五十回合规则" if board.can_claim_fifty_moves() else "三次重复局面"
        finish(game, "1/2-1/2", "draw_claim")
    elif action == "propose" and body.kind in PROPOSALS:
        allowed = (active and body.kind in {"draw", "swap", "study"}
                   or (active or game["finished"]) and body.kind == "undo" and game["moves"] and game["clock_history"]
                   or game["finished"] and body.kind == "rematch")
        if not allowed or game["proposal"]:
            raise HTTPException(409, "当前无法发起该请求。")
        game["proposal"] = {"kind": body.kind, "by": role}
    elif (action == "withdraw" and game["proposal"] and
          game["proposal"]["by"] == role and game["proposal"]["kind"] in {"swap", "study", "undo"}):
        game["proposal"] = None
    elif action == "answer" and game["proposal"] and game["proposal"]["by"] != role:
        kind = game["proposal"]["kind"]
        game["proposal"] = None
        if body.accepted and kind == "draw":
            game["clock"] = live_clock(room, board, now)
            finish(game, "1/2-1/2", "draw_agreed")
        elif body.accepted and kind == "undo":
            game["moves"].pop()
            game["clock"] = game["clock_history"].pop()
            game.pop("claim_rule", None)
            game.update(started=now, finished=None, result="*", reason=None, review=0)
            board.pop()
        elif body.accepted and kind == "study":
            game["clock"] = live_clock(room, board, now)
            game["started"] = None
            game["study"] = game["moves"].copy()
        elif body.accepted and kind == "swap":
            game["clock"] = live_clock(room, board, now)
            game["started"] = now
            room["players"] = {"w": room["players"]["b"], "b": room["players"]["w"]}
        elif body.accepted and kind == "rematch":
            room["players"] = {"w": room["players"]["b"], "b": room["players"]["w"]}
            room["game"] = new_game(room, start=True)
            return board_for(room["game"])
    else:
        raise HTTPException(409, "当前无法进行该操作。")
    game["revision"] += 1
    return board


@app.post("/api/rooms/{code}/action")
async def room_action(code: str, body: Action, request: Incoming):
    token = client(request)
    with closing(database()) as conn, conn:
        room = get_room(conn, code)
        role = color_for(room, token)
        if not role:
            raise HTTPException(403, "观战状态下只有棋手可以操作。")
        board = board_for(room["game"])
        now = timestamp()
        expired = check_timeout(room, board, now)
        if body.action == "chat":
            message = body.body.strip()
            if not message:
                raise HTTPException(422, "请输入消息。")
            recent = next((m for m in reversed(room["messages"]) if m["color"] == role), None)
            if recent and now - recent["at"] < 500:
                raise HTTPException(429, "发送太快了，请稍等。")
            room["messages"] = [*room["messages"][-99:], {
                "id": secrets.token_hex(5), "by": room["players"][role]["name"], "color": role,
                "at": now, "body": message,
            }]
        elif not expired:
            finished_id = room["game"]["id"] if room["game"]["finished"] else None
            board = apply_action(room, board, role, body, now)
            # Reopening the same game invalidates its archived result. A rematch has a new id.
            if room["game"]["id"] == finished_id and not room["game"]["finished"]:
                conn.execute("DELETE FROM games WHERE id = ? AND code = ?", (finished_id, room["code"]))
        save_room(conn, room)
        state = snapshot(room, board, token)
    publish(code)
    return state


@app.websocket("/ws/{code}")
async def room_socket(ws: WebSocket, code: str):
    if not CODE.fullmatch(code):
        await ws.close(code=1008)
        return
    await ws.accept()
    socket_id = id(ws)
    registered = False
    receive = changed = None
    try:
        hello = await asyncio.wait_for(ws.receive_json(), timeout=8)
        token = identity(hello.get("token") if isinstance(hello, dict) and isinstance(hello.get("token"), str) else None)
        state_for(code, token)
        event = listeners[code][socket_id] = asyncio.Event()
        presence[code][token] += 1
        registered = True
        publish(code)
        receive = asyncio.create_task(ws.receive())
        while True:
            event.clear()
            await ws.send_json(state_for(code, token))
            changed = asyncio.create_task(event.wait())
            done, _ = await asyncio.wait((receive, changed), timeout=10, return_when=asyncio.FIRST_COMPLETED)
            if receive in done:
                if receive.result()["type"] == "websocket.disconnect":
                    break
                receive = asyncio.create_task(ws.receive())
            if not changed.done():
                changed.cancel()
                with suppress(asyncio.CancelledError):
                    await changed
    except (WebSocketDisconnect, RuntimeError, OSError):
        pass
    except (HTTPException, ValueError, TimeoutError):
        with suppress(RuntimeError, OSError):
            await ws.close(code=1008)
    finally:
        tasks = [task for task in (receive, changed) if task]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        if registered:
            listeners[code].pop(socket_id, None)
            presence[code][token] -= 1
            if presence[code][token] <= 0:
                del presence[code][token]
            if not listeners[code]:
                del listeners[code]
                del presence[code]
            publish(code)


def pgn_for(game):
    board = chess.Board(game["fen"])
    record = chess.pgn.Game()
    record.setup(board)
    names = {c: re.sub(r'[\r\n"\\]', " ", game["names"][c] or ("白方" if c == "w" else "黑方")) for c in COLORS}
    record.headers.update({
        "Event": "静棋", "Site": "Quiet Chess",
        "Date": datetime.fromtimestamp(game["finished"] / 1000, timezone.utc).strftime("%Y.%m.%d"),
        "White": names["w"], "Black": names["b"],
        "Result": game["result"],
    })
    node = record
    for move in game["moves"]:
        node = node.add_variation(board.push_uci(move))
    return record.accept(chess.pgn.StringExporter(headers=True, variations=False, comments=False))


@app.get("/api/history")
async def history(request: Incoming):
    token = client(request)
    with closing(database()) as conn:
        rows = conn.execute(
            "SELECT data, white FROM games WHERE white = ? OR black = ? ORDER BY finished DESC LIMIT 100",
            (token, token),
        ).fetchall()
    games = [(unpack(row["data"]), "w" if row["white"] == token else "b") for row in rows]
    return [{"id": g["id"], "code": g["code"], "finished": g["finished"], "names": g["names"],
             "result": g["result"], "reason": reason_label(g), "side": side,
             "fen": g["fen"], "moves": g["moves"], "handicap": g.get("handicap", []), "pgn": pgn_for(g)} for g, side in games]


def call_explainer(fen, pv, score):
    base = os.environ.get("CHESS_LLM_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    model = os.environ.get("CHESS_LLM_MODEL")
    key = os.environ.get("CHESS_LLM_API_KEY")
    if not model or not key:
        raise HTTPException(503, "服务器尚未配置讲棋模型。")
    prompt = (
        f"局面 FEN：{fen}\nStockfish 主变化（SAN）：{' '.join(pv) or '无'}\n"
        f"白方评估（百分之一兵，正数利白）：{score if score is not None else '未知'}\n"
        "用简洁中文解释谁有优势、推荐着法和实际威胁。只依据给定局面与主变化，不虚构走法。"
    )
    req = Request(base + "/chat/completions", method="POST",
                  headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                  data=json.dumps({"model": model, "messages": [{"role": "user", "content": prompt}],
                                   "max_tokens": 500}).encode())
    try:
        with urlopen(req, timeout=18) as response:
            data = json.load(response)
        return data["choices"][0]["message"]["content"].strip()[:2500]
    except (HTTPError, URLError, TimeoutError, KeyError, IndexError, AttributeError, ValueError) as exc:
        raise HTTPException(502, "讲棋模型暂时不可用。") from exc


explanation_slots = asyncio.Semaphore(2)


@app.post("/api/explain")
async def explain(body: Explanation, request: Incoming):
    client(request)
    access = os.environ.get("CHESS_LLM_ACCESS_CODE")
    if not access or not hmac.compare_digest(request.headers.get("x-chess-access", "").encode(), access.encode()):
        raise HTTPException(403, "请填写服务器设置的讲棋访问码。")
    try:
        board = chess.Board(body.fen)
        if not board.is_valid():
            raise ValueError
        san = []
        for uci in body.pv:
            san.append(board.san(board.parse_uci(uci)))
            board.push_uci(uci)
    except (ValueError, AssertionError) as exc:
        raise HTTPException(422, "讲棋局面或变化无效。") from exc
    if explanation_slots.locked():
        raise HTTPException(429, "讲棋请求过多，请稍后再试。")
    async with explanation_slots:
        return {"text": await asyncio.to_thread(call_explainer, body.fen, san, body.score)}


@app.get("/")
async def index():
    return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/sw.js")
async def service_worker():
    return FileResponse(STATIC / "sw.js", media_type="application/javascript",
                        headers={"Cache-Control": "no-cache"})


class FrontendFiles(StaticFiles):
    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        if path.endswith((".js", ".css")):
            response.headers["Cache-Control"] = "no-cache"
        elif (response.status_code in (200, 206, 304) and path.endswith(".wasm")
              and re.fullmatch(r"stockfish/stockfish-[\w.-]+-[a-f0-9]{7,}\.wasm", Path(path).as_posix())):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


app.mount("/static", FrontendFiles(directory=STATIC), name="static")
