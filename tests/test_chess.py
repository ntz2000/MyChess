"""End-to-end suite for the HTTP and WebSocket interfaces."""
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import socket
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from threading import Thread
import unittest
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import chess.pgn
from io import StringIO
from websockets.sync.client import connect

ROOT = Path(__file__).resolve().parents[1]


class ChessTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.db = Path(self.temp.name) / "test.sqlite3"
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        self.root = f"http://127.0.0.1:{self.port}"
        self.white, self.black, self.watcher = (secrets.token_hex(32) for _ in range(3))
        self.start_server()
        self.addCleanup(self.stop_server)

    def start_server(self, settings=None):
        self.server = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "app:app", "--port", str(self.port),
             "--log-level", "error", "--ws-max-size", "4096"],
            cwd=ROOT, env={**os.environ, "CHESS_DB": str(self.db), **(settings or {})},
        )
        for _ in range(100):
            try:
                if self.req("/health")["ok"]:
                    return
            except URLError:
                if self.server.poll() is not None:
                    break
                time.sleep(0.06)
        self.stop_server()
        self.fail("测试服务没有正常启动")

    def stop_server(self):
        if self.server.poll() is None:
            self.server.terminate()
            try:
                self.server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.server.kill()
                self.server.wait()

    def req(self, path, token=None, body=None, status=200, extra_headers=None):
        headers = {"Authorization": "Bearer " + (token or self.white), **(extra_headers or {})}
        data = json.dumps(body).encode() if body is not None else None
        if data:
            headers["Content-Type"] = "application/json"
        req = Request(self.root + "/api" + path, data=data, headers=headers)
        try:
            response = urlopen(req, timeout=2)
        except HTTPError as error:
            response = error
        with response:
            result = json.load(response)
            self.assertEqual(response.status, status, msg=result)
            return result

    def open(self, **extra):
        return self.req("/rooms", body={"name": "白棋", "color": "w", **extra}, status=201)

    def join(self, state):
        return self.req(f'/rooms/{state["code"]}/join', self.black, {"name": "黑棋"})

    def act(self, state, token, action, status=200, **extra):
        game = state["game"]
        return self.req(f'/rooms/{state["code"]}/action', token, {
            "action": action, "game": game["id"], "revision": game["revision"], **extra,
        }, status)

    def moves(self, state, *uci):
        token_for = {"w": self.white, "b": self.black}
        for move in uci:
            state = self.act(state, token_for[state["game"]["turn"]], "move", uci=move)
        return state

    def test_room_realtime_reconnect_and_role_permissions(self):
        room = self.open()
        self.assertEqual(room["minutes"], 0)
        self.assertFalse(room["game"]["active"])
        with connect(f'ws://127.0.0.1:{self.port}/ws/{room["code"]}') as ws:
            ws.send(json.dumps({"token": self.white}))
            self.assertTrue(json.loads(ws.recv(timeout=2))["online"]["w"])
            start = self.join(room)
            self.assertTrue(json.loads(ws.recv(timeout=2))["game"]["active"])
            self.assertEqual(start["role"], "b")
            self.req(f'/rooms/{room["code"]}/join', self.watcher, {"name": "旁观者"}, status=409)
            self.act(start, self.watcher, "move", status=403, uci="e2e4")
            self.act(start, self.black, "move", status=409, uci="e7e5")
            self.act(start, self.white, "move", status=422, uci="e2e5")
            played = self.moves(start, "e2e4")
            self.assertEqual(json.loads(ws.recv(timeout=2))["game"]["moves"], ["e2e4"])
            self.act(start, self.white, "move", status=409, uci="d2d4")
        self.stop_server()
        self.start_server()
        resumed = self.req(f'/rooms/{room["code"]}')
        self.assertEqual(resumed["role"], "w")
        self.assertEqual(resumed["game"]["id"], played["game"]["id"])
        self.assertEqual(resumed["game"]["moves"], ["e2e4"])

    def test_shared_study_freezes_clock_and_keeps_original_game(self):
        state = self.moves(self.join(self.open(minutes=1, increment=2)), "e2e4")
        self.act(state, self.white, "study_move", status=409, uci="e7e5", ply=1)
        request = self.act(state, self.black, "propose", kind="study")
        self.assertTrue(request["game"]["active"])
        self.act(request, self.black, "answer", status=409, accepted=True)
        self.act(request, self.watcher, "answer", status=403, accepted=True)
        paused = self.act(request, self.white, "answer", accepted=True)
        clock = paused["game"]["clock"]
        self.assertFalse(paused["game"]["active"])
        self.act(paused, self.black, "move", status=409, uci="e7e5")
        self.act(paused, self.black, "study_move", status=422, uci="a1a8", ply=1)
        self.act(paused, self.watcher, "study_back", status=403)
        line = self.act(paused, self.white, "study_move", uci="e7e5", ply=1)
        self.act(paused, self.black, "resume", status=409)
        self.stop_server()
        self.start_server()
        resumed = self.req("/rooms/" + state["code"])
        self.assertEqual(resumed["game"]["study"], ["e2e4", "e7e5"])
        self.assertEqual(resumed["game"]["clock"], clock)
        line = self.act(resumed, self.black, "study_move", uci="d2d4", ply=0)
        self.assertEqual(line["game"]["study"], ["d2d4"])
        line = self.act(line, self.white, "study_back")
        self.assertEqual(line["game"]["study"], [])
        self.assertFalse(line["game"]["active"])
        line = self.act(line, self.black, "study_reset")
        self.assertEqual(line["game"]["study"], ["e2e4"])
        live = self.act(line, self.white, "resume")
        self.assertTrue(live["game"]["active"])
        self.assertIsNone(live["game"]["study"])
        self.assertEqual(live["game"]["moves"], ["e2e4"])
        self.assertEqual(live["game"]["clock"]["w"], clock["w"])
        self.assertAlmostEqual(live["game"]["clock"]["b"], clock["b"], delta=200)
        self.assertEqual(self.moves(live, "c7c5")["game"]["moves"], ["e2e4", "c7c5"])

    def test_shared_marks_track_only_the_current_study_position(self):
        state = self.join(self.open(minutes=2))
        self.act(state, self.white, "mark", body="a2a4", status=409)
        state = self.act(state, self.white, "propose", kind="study")
        paused = self.act(state, self.black, "answer", accepted=True)
        self.act(paused, self.watcher, "mark", body="a2", status=403)
        for invalid in ("z6", "a1a1", "a2c", "a2a4q", ""):
            self.act(paused, self.white, "mark", body=invalid, status=422)
        self.act(paused, self.white, "mark", body="a2", ply=1, status=409)
        first = self.act(paused, self.white, "mark", body="a2a4")
        second = self.act(paused, self.black, "mark", body="b2")
        self.assertEqual(second["game"]["revision"], paused["game"]["revision"])
        self.assertGreater(second["version"], first["version"])
        self.assertEqual(second["game"]["clock"], paused["game"]["clock"])
        self.assertEqual(second["game"]["marks"], [{"by": "w", "squares": "a2a4"}, {"by": "b", "squares": "b2"}])
        toggled = self.act(second, self.white, "mark", body="a2a4")
        self.assertEqual(len(toggled["game"]["marks"]), 1)
        cleared = self.act(toggled, self.black, "clear_marks")
        self.assertEqual(cleared["game"]["marks"], [])
        marked = self.act(cleared, self.white, "mark", body="e4")
        line = self.act(marked, self.white, "study_move", uci="e2e4")
        self.assertEqual(line["game"]["marks"], [])
        self.act(marked, self.black, "mark", body="a3", status=409)
        marked = self.act(line, self.white, "mark", body="e4", ply=1)
        resumed = self.act(marked, self.black, "resume")
        self.assertEqual(resumed["game"]["marks"], [])
        self.assertEqual(resumed["game"]["moves"], [])

    def test_clock_undo_draw_chat_review_rematch_and_pgn(self):
        state = self.join(self.open(minutes=2, increment=3))
        self.assertLessEqual(state["game"]["clock"]["w"], 120000)
        state = self.moves(state, "e2e4")
        self.assertGreater(state["game"]["clock"]["w"], 122000)
        state = self.act(state, self.black, "chat", body="你好")
        self.assertEqual(state["messages"][0]["body"], "你好")
        state = self.act(state, self.black, "propose", kind="undo")
        state = self.act(state, self.white, "answer", accepted=True)
        self.assertEqual(state["game"]["moves"], [])
        self.assertLessEqual(state["game"]["clock"]["w"], 120000)
        state = self.moves(state, "d2d4", "d7d5")
        state = self.act(state, self.white, "propose", kind="draw")
        state = self.act(state, self.black, "answer", accepted=True)
        self.assertEqual(state["game"]["result"], "1/2-1/2")
        state = self.act(state, self.white, "review", ply=1)
        self.assertEqual(state["game"]["review"], 1)
        record = self.req("/history")[0]
        self.assertEqual(record["side"], "w")
        self.assertEqual(list(chess.pgn.read_game(StringIO(record["pgn"])).mainline_moves()),
                         [chess.Move.from_uci("d2d4"), chess.Move.from_uci("d7d5")])
        state = self.act(state, self.white, "propose", kind="rematch")
        switched = self.act(state, self.black, "answer", accepted=True)
        self.assertEqual(switched["role"], "w")
        self.assertEqual(switched["game"]["moves"], [])
        self.assertNotEqual(switched["game"]["id"], record["id"])
        self.assertEqual(switched["code"], state["code"])
        self.assertEqual(switched["minutes"], state["minutes"])
        self.assertEqual(switched["increment"], state["increment"])
        self.assertEqual(switched["game"]["fen"], state["game"]["fen"])
        self.assertTrue(switched["game"]["active"])
        self.assertEqual(self.req("/history")[0]["id"], record["id"])

    def test_finished_undo_requires_consent_and_replaces_only_current_result(self):
        state = self.join(self.open(minutes=2, increment=3))
        state = self.act(state, self.black, "resign")
        self.act(state, self.white, "propose", kind="undo", status=409)
        old_id = state["game"]["id"]
        state = self.act(state, self.white, "propose", kind="rematch")
        state = self.act(state, self.black, "answer", accepted=True)
        # Seats swapped on rematch.
        for token, move in [(self.black, "f2f3"), (self.white, "e7e5"), (self.black, "g2g4"), (self.white, "d8h4")]:
            state = self.act(state, token, "move", uci=move)
        game_id = state["game"]["id"]
        self.assertEqual(state["game"]["result"], "0-1")
        state = self.act(state, self.white, "review", ply=2)
        self.act(state, self.watcher, "propose", kind="undo", status=403)
        request = self.act(state, self.white, "propose", kind="undo")
        self.act(request, self.white, "answer", accepted=True, status=409)
        state = self.act(request, self.black, "answer", accepted=False)
        self.assertTrue(state["game"]["finished"])
        self.assertEqual(len(self.req("/history")), 2)
        state = self.act(state, self.white, "propose", kind="undo")
        state = self.act(state, self.white, "withdraw")
        state = self.act(state, self.black, "propose", kind="undo")
        self.act(request, self.black, "answer", accepted=True, status=409)
        state = self.act(state, self.white, "answer", accepted=True)
        game = state["game"]
        self.assertTrue(game["active"])
        self.assertIsNone(game["finished"])
        self.assertIsNone(game["reason"])
        self.assertEqual((game["id"], game["result"], game["review"], game["turn"]), (game_id, "*", 0, "b"))
        self.assertEqual(game["moves"], ["f2f3", "e7e5", "g2g4"])
        self.assertTrue(120000 < game["clock"]["b"] <= 123000)
        self.assertEqual([item["id"] for item in self.req("/history")], [old_id])
        state = self.act(state, self.white, "move", uci="b8c6")
        self.act(state, self.white, "resign")
        history = self.req("/history")
        self.assertEqual(len(history), 2)
        record = next(item for item in history if item["id"] == game_id)
        self.assertEqual(record["result"], "1-0")
        self.assertIn("Nc6", record["pgn"])

    def expire(self, room):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("UPDATE rooms SET data=json_set(data,'$.game.started',0) WHERE code=?", (room["code"],))
        deadline = time.monotonic() + 4
        while time.monotonic() < deadline:
            for game in self.req("/history"):
                if game["id"] == room["game"]["id"]:
                    return game
            time.sleep(0.1)
        self.fail("后台未归档已超时的棋局")

    def test_clock_expires_without_connected_clients(self):
        state = self.join(self.open(minutes=1))
        self.assertEqual(self.expire(state)["result"], "0-1")

    def test_clock_expiry_when_winner_has_only_king(self):
        state = self.join(self.open(minutes=1, fen="7k/8/8/8/8/8/6r1/K7 b - - 0 1"))
        self.assertEqual(self.expire(state)["result"], "1/2-1/2")

    def test_special_moves_and_checkmate(self):
        ep = self.join(self.open())
        ep = self.moves(ep, "e2e4", "a7a6", "e4e5", "d7d5", "e5d6")
        self.assertEqual(ep["game"]["moves"][-1], "e5d6")

        castles = self.join(self.open(fen="r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"))
        castles = self.moves(castles, "e1g1", "e8c8")
        self.assertEqual(castles["game"]["moves"], ["e1g1", "e8c8"])

        promotion = self.join(self.open(fen="7k/P7/8/8/8/8/8/7K w - - 0 1"))
        promotion = self.moves(promotion, "a7a8q")
        self.assertEqual(promotion["game"]["moves"], ["a7a8q"])

        mate = self.moves(self.join(self.open()), "f2f3", "e7e5", "g2g4", "d8h4")
        self.assertEqual(mate["game"]["reason"], "checkmate")
        self.assertEqual(mate["game"]["result"], "0-1")

    def test_capture_stalemate_and_fifty_move_claim(self):
        captured = self.moves(self.join(self.open()), "e2e4", "d7d5", "e4d5")
        self.assertEqual(captured["game"]["moves"][-1], "e4d5")
        self.assertFalse(captured["game"]["finished"])

        stalemate = self.join(self.open(fen="7k/5K2/8/6Q1/8/8/8/8 w - - 0 1"))
        stalemate = self.moves(stalemate, "g5g6")
        self.assertEqual(stalemate["game"]["reason"], "stalemate")
        self.assertEqual(stalemate["game"]["result"], "1/2-1/2")

        rule = self.join(self.open(fen="7k/8/8/8/8/8/6R1/K7 w - - 99 70"))
        rule = self.moves(rule, "a1a2")
        self.assertTrue(self.req("/rooms/" + rule["code"], token=self.black)["game"]["claimable"])
        ended = self.act(rule, self.black, "claim")
        self.assertEqual(ended["game"]["reason"], "draw_claim")
        self.assertEqual(ended["game"]["reason_label"], "五十回合规则（申诉和棋）")

    def test_custom_room_invalid_position_and_independent_color(self):
        options = {"name": "测试", "color": "w"}
        for fen, text in [
            ("8/8/8/8/8/8/8/7K w - - 0 1", "恰好一个王"),
            ("4k3/8/8/8/8/8/8/4K3 w K - 0 1", "易位权"),
            ("4k3/8/8/8/8/8/8/4K3 w - e6 0 1", "过路兵"),
        ]:
            error = self.req("/rooms", body={**options, "fen": fen}, status=422)
            self.assertIn(text, error["detail"])
        room = self.open(fen="7k/8/8/8/3q4/8/8/7K b - - 0 1")
        self.assertEqual(room["role"], "w")
        self.assertEqual(room["game"]["turn"], "b")
        joined = self.join(room)
        moved = self.act(joined, self.black, "move", uci="d4d3")
        self.assertEqual(moved["game"]["moves"], ["d4d3"])
        self.assertEqual(moved["game"]["turn"], "w")

    def test_draw_claim_and_resignation(self):
        threefold = self.join(self.open())
        threefold = self.moves(threefold, *(["g1f3", "g8f6", "f3g1", "f6g8"] * 2))
        claimed = self.act(threefold, self.white, "claim")
        self.assertEqual(claimed["game"]["reason"], "draw_claim")
        self.assertEqual(claimed["game"]["reason_label"], "三次重复局面（申诉和棋）")
        self.assertEqual(self.req("/history")[0]["reason"], claimed["game"]["reason_label"])
        state = self.join(self.open())
        ended = self.act(state, self.black, "resign")
        self.assertEqual(ended["game"]["result"], "1-0")
        self.assertEqual(ended["game"]["reason"], "resign")


    def test_handicap_and_swap_preserve_running_game(self):
        room = self.open(minutes=2, increment=3, handicap=["h1", "d1"])
        start = chess.Board(room["game"]["fen"])
        self.assertEqual(room["game"]["handicap"], ["d1", "h1"])
        self.assertIsNone(start.piece_at(chess.H1))
        self.assertIsNone(start.piece_at(chess.D1))
        self.assertFalse(start.has_kingside_castling_rights(chess.WHITE))
        self.assertTrue(start.has_queenside_castling_rights(chess.WHITE))
        state = self.join(room)
        state = self.act(state, self.white, "propose", kind="swap")
        self.assertEqual(state["role"], "w")
        self.act(state, self.white, "answer", status=409, accepted=True)
        self.act(state, self.watcher, "answer", status=403, accepted=True)
        state = self.act(state, self.black, "answer", accepted=False)
        self.assertEqual(state["role"], "b")

        state = self.act(state, self.white, "propose", kind="swap")
        state = self.act(state, self.white, "withdraw")
        self.assertIsNone(state["game"]["proposal"])
        state = self.act(state, self.white, "propose", kind="swap")
        state = self.act(state, self.white, "move", uci="d2d4")
        self.assertEqual(state["game"]["proposal"]["kind"], "swap")
        accepted = self.act(state, self.black, "answer", accepted=True)
        self.assertEqual(accepted["role"], "w")
        self.assertEqual(accepted["names"], {"w": "黑棋", "b": "白棋"})
        self.assertEqual(accepted["game"]["id"], state["game"]["id"])
        self.assertEqual(accepted["game"]["moves"], ["d2d4"])
        self.assertEqual(accepted["game"]["fen"], state["game"]["fen"])
        self.assertEqual(accepted["game"]["turn"], "b")
        self.assertEqual(accepted["game"]["clock"]["w"], state["game"]["clock"]["w"])
        self.assertLessEqual(accepted["game"]["clock"]["b"], state["game"]["clock"]["b"])
        self.act(accepted, self.black, "move", status=409, uci="d7d5")
        state = self.act(accepted, self.white, "move", uci="d7d5")
        self.assertEqual(state["game"]["moves"], ["d2d4", "d7d5"])
        restored = self.req(f'/rooms/{room["code"]}', self.white)
        self.assertEqual(restored["role"], "b")

    def test_handicap_rejects_invalid_removals(self):
        for squares in (["e1"], ["d4"], ["i1"], ["a1", "a1"], ["a1", "a8"]):
            with self.subTest(squares=squares):
                self.req("/rooms", body={"name": "棋友", "handicap": squares}, status=422)
        self.req("/rooms", body={"name": "棋友", "fen": chess.STARTING_FEN, "handicap": ["a1"]}, status=422)

    def test_optional_explainer_with_compatible_api(self):
        requests = []

        class Model(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                requests.append((self.path, self.headers.get("Authorization"), body))
                response = json.dumps({"choices": [{"message": {"content": "白方可以先走 e4。"}}]}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(response)

            def log_message(self, *args):
                pass

        with ThreadingHTTPServer(("127.0.0.1", 0), Model) as model:
            thread = Thread(target=model.serve_forever, daemon=True)
            thread.start()
            try:
                self.stop_server()
                self.start_server({
                    "CHESS_LLM_BASE_URL": f"http://127.0.0.1:{model.server_port}/v1",
                    "CHESS_LLM_MODEL": "test-model", "CHESS_LLM_API_KEY": "test-key",
                    "CHESS_LLM_ACCESS_CODE": "test-access",
                })
                self.assertEqual(self.req("/config"), {"explain": True})
                body = {"fen": chess.STARTING_FEN, "pv": ["e2e4", "e7e5"], "score": 23}
                self.req("/explain", body=body, status=403)
                outcome = self.req("/explain", body=body, extra_headers={"X-Chess-Access": "test-access"})
                self.assertEqual(outcome["text"], "白方可以先走 e4。")
                path, key, sent = requests.pop()
                self.assertEqual(path, "/v1/chat/completions")
                self.assertEqual(key, "Bearer test-key")
                self.assertEqual(sent["model"], "test-model")
                self.assertIn("e4 e5", sent["messages"][0]["content"])
            finally:
                model.shutdown()
                thread.join()


if __name__ == "__main__":
    unittest.main()
