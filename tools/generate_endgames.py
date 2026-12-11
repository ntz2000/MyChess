"""Create original endgame exercises and prove their WDL with Syzygy."""
import argparse
import json
from pathlib import Path
import random

import chess
import chess.syzygy

from puzzle_rules import MATERIAL, FOLDER, canonical, standard_fields

PAWN = {
    "kpk": ("单兵与王", "先让王到兵的前方。对手堵住升变格时，先想如何赶走它。"),
    "key": ("关键格", "找兵前方的关键格。王抢先占住关键格后，再决定何时推进。"),
    "opposition": ("对王", "数两王之间的格子，考虑谁必须先离开这条线。"),
    "promotion": ("兵升变", "算清兵离底线还有几步，以及对方王能否赶到。"),
    "passer": ("通路兵", "找对面同列和相邻列没有敌兵拦截的兵，并用王护送。"),
    "rook-pawn": ("边兵残局", "留意防守王是否能到达升变角。边兵缺少绕路空间。"),
    "rook-endgame": ("基础车兵残局", "进攻时用车切断对方王，防守时检查侧面或后方将军。"),
}

LESSONS = {
    "KQK": ("单后杀王", [
        "先用后切断一排或一列，把防守王限制在较小区域。",
        "后可以逐步缩小区域。留意它与防守王的相对位置。",
        "防守王靠边后，把己方王带近。走子前确认对方仍有合法着法。",
        "让王守住后或封住最后一个逃格，再用后将杀。",
    ]),
    "KRK": ("单车杀王", [
        "用车划出界线。车应站在对方王无法直接吃到的位置。",
        "用己方王接近防守王。必要时用车等着，让对方王走到对王位置。",
        "防守王被逼上边线后，王封住向内的逃路。",
        "从远处沿边线将军，检查所有逃格都被控制。",
    ]),
    "KRRK": ("双车杀王", [
        "一辆车先封锁对手身后的一线。",
        "另一辆车在相邻一线将军，两车交替向前推进。",
        "防守王靠近一辆车时，把受威胁的车移到另一侧并维持封锁。",
        "将对方压在边线，让第二辆车守住紧邻的一线并完成将杀。",
    ]),
    "KBBK": ("双象杀王", [
        "让异色格双象控制相邻斜线，逐步缩小防守王的活动区域。",
        "己方王向前，保护两象并补上它们无法控制的格子。",
        "把防守王赶向边角。两只象各守一种颜色的逃路。",
        "由一只象将军，另一只象和己方王共同封住所有逃格。",
    ]),
    "KQRK": ("后车杀王", [
        "用车或后先切断一条直线，把防守王赶向边线。",
        "让两件重子控制相邻的线，彼此照应。",
        "留意王能否吃掉将军子，同时避免让对方无着可走。",
        "在边线完成将杀，一子将军，另一子隔断逃路。",
    ]),
    "KBNK": ("马象杀王", [
        "用己方王协同马象控制中心，使防守王退到边线。",
        "观察象的格色。最终必须向与象同色的角落引导防守王。",
        "防守王在异色角时，让马沿边线附近走 W 形路径，象负责阻断回头路。",
        "己方王贴近正确角落。让马覆盖异色逃格，再由象或马完成将杀。",
    ]),
}
WDL = {-2: "loss", 0: "draw", 2: "win"}


def result(tables, board):
    return WDL.get(tables.probe_wdl(board))


def board_at(pieces, squares):
    board = chess.Board(None)
    for piece, square in zip(pieces, squares):
        board.set_piece_at(square, chess.Piece.from_symbol(piece))
    return board


def edge_distance(square):
    f, r = chess.square_file(square), chess.square_rank(square)
    return min(f, 7-f, r, 7-r)


def make_kings(tables, rng, seen):
    for kind, material in MATERIAL.items():
        title, lesson = LESSONS[kind]
        for index in range(15):
            zone = index // 5
            for _ in range(100_000):
                squares = rng.sample(range(64), 2 + len(material))
                attacker, defender, *_ = squares
                corner = defender in (chess.A1, chess.A8, chess.H1, chess.H8)
                if (0 if corner else 1 if edge_distance(defender) == 0 else 2) != zone:
                    continue
                if (index % 5 < 2) != (chess.square_distance(attacker, defender) >= 4):
                    continue
                board = board_at("Kk" + material, squares)
                if not board.is_valid() or board.is_game_over() or canonical(board) in seen:
                    continue
                if kind == "KBBK" and len(board.pieces(chess.BISHOP, chess.WHITE) & chess.BB_LIGHT_SQUARES) != 1:
                    continue
                if result(tables, board) != "win":
                    continue
                if any(board.gives_check(m) and is_mate_after(board, m) for m in board.legal_moves):
                    continue
                seen.add(canonical(board))
                yield {**standard_fields(board), "id": f"{kind.lower()}-{index + 1:02}",
                       "type": "king", "group": kind, "title": title, "themes": [title],
                       "difficulty": "advanced" if kind in ("KBBK", "KBNK") else "basic",
                       "goal": "win", "lesson": lesson, "hint": lesson[0],
                       "explanation": lesson[-1], "source": "original/syzygy"}
                break
            else:
                raise ValueError(f"Could not generate {kind} position {index + 1}")


def is_mate_after(board, move):
    board.push(move)
    mate = board.is_checkmate()
    board.pop()
    return mate


def make_pawns(tables, rng, seen):
    for kind, (title, hint) in PAWN.items():
        count = 6 if kind not in ("passer", "rook-endgame") else 5
        for index in range(count):
            expected = "win" if index % 3 != 0 or kind == "promotion" else "draw"
            pieces = "KkPRr" if kind == "rook-endgame" else "KkPp" if kind == "passer" else "KkP"
            for _ in range(100_000):
                squares = rng.sample(range(64), len(pieces))
                white, black, pawn = squares[:3]
                pf, pr = chess.square_file(pawn), chess.square_rank(pawn)
                if pr not in range(1, 7):
                    continue
                if kind == "key" and not (2 <= pf <= 5 and 2 <= pr <= 4 and chess.square_distance(white, pawn) <= 2):
                    continue
                if kind == "opposition" and not (white % 8 == black % 8 and abs(white // 8 - black // 8) == 2):
                    continue
                if kind == "promotion" and not (pr == 6 and pawn + 8 not in squares):
                    continue
                if kind == "rook-pawn" and pf not in (0, 7):
                    continue
                if kind == "passer" and (not 8 <= squares[3] < 56 or abs(squares[3] % 8 - pf) < 2):
                    continue
                board = board_at(pieces, squares)
                if not board.is_valid() or board.is_game_over() or canonical(board) in seen:
                    continue
                try:
                    if result(tables, board) != expected:
                        continue
                except chess.syzygy.MissingTableError:
                    continue
                if index % 2:
                    board = board.mirror()
                seen.add(canonical(board))
                lesson = [hint, "走棋前计算对方王的应手，确认推进或换子后的局面。",
                          "到达升变或简化局面后，重新确认将杀、逼和与和棋的可能。"]
                yield {**standard_fields(board), "id": f"{kind}-{index + 1:02}", "type": "pawn", "group": kind,
                       "title": title, "difficulty": "advanced" if kind in ("passer", "rook-endgame") else "basic",
                       "themes": [title], "goal": expected, "lesson": lesson, "hint": hint,
                       "explanation": "表库判定为" + ("获胜。" if expected == "win" else "和棋。") + hint,
                       "source": "original/syzygy"}
                break
            else:
                raise ValueError(f"Could not generate {kind} position {index + 1}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tables", type=Path)
    parser.add_argument("--out", type=Path, default=Path(FOLDER) / "endgames.json")
    args = parser.parse_args()
    rng = random.Random(18765)
    seen = set()
    with chess.syzygy.open_tablebase(str(args.tables)) as tables:
        puzzles = [*make_kings(tables, rng, seen), *make_pawns(tables, rng, seen)]
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(puzzles, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{len(puzzles)} Syzygy-verified endgames")


if __name__ == "__main__":
    main()
