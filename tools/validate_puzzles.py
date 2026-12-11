"""Independently verify every shipped FEN, exact mate tree and Syzygy outcome."""
import argparse
from collections import Counter, defaultdict
from pathlib import Path
import json

import chess
import chess.syzygy

from generate_endgames import PAWN, edge_distance, result
from puzzle_rules import FILES, FOLDER, MATERIAL, MIN_MATES, SPECIAL, THEMES, canonical, forced_tree, side_of


def validate(folder, tables):
    seen, identifiers = set(), set()
    counts = Counter()
    zones = defaultdict(Counter)
    themes = Counter()
    defenses = multi = moves = 0
    for name in FILES:
        puzzles = json.loads((folder / name).read_text(encoding="utf-8"))
        for item in puzzles:
            identity = item["id"]
            assert identity not in identifiers, f"Duplicate id {identity}"
            identifiers.add(identity)
            board = chess.Board(item["fen"])
            assert board.is_valid() and not board.is_game_over(), f"Invalid board {identity}"
            assert item["side"] == item["turn"] == side_of(board), f"Wrong side {identity}"
            for field in ("title", "goal", "themes", "difficulty", "hint", "explanation", "source", "group"):
                assert item[field], f"Missing {field}: {identity}"
            key = canonical(board)
            assert key not in seen, f"Repeated or symmetric position {identity}"
            seen.add(key)
            group = item["group"]
            counts[group] += 1
            if name.startswith("mate"):
                depth = int(name[4])
                assert item["mate"] == depth and group == f"mate{depth}" and item["goal"] == "mate", identity
                answer = forced_tree(board, depth)
                assert answer and answer == item["solutions"], f"Wrong exact mate or incomplete tree: {identity}"
                if identity.startswith("lichess-"):
                    assert item["source"] == "https://lichess.org/training/" + identity.removeprefix("lichess-"), identity
                else:
                    assert item["source"] == "original", f"Missing or unsupported source: {identity}"
                multi += len(answer) > 1
                defenders = [node for node in answer.values() if node]
                defenses += any(len(node) > 1 for node in defenders)
                moves += len(answer)
                themes.update(item["themes"])
            else:
                assert item["source"] == "original/syzygy" and board.halfmove_clock == 0, identity
                assert result(tables, board) == item["goal"], f"Wrong WDL: {identity}"
                assert result(tables, board.mirror()) == item["goal"], f"Wrong WDL after color swap: {identity}"
                if group in MATERIAL:
                    expected = sorted("K" + MATERIAL[group])
                    actual = sorted(piece.symbol().upper() for piece in board.piece_map().values() if piece.color == board.turn)
                    assert expected == actual and len(board.piece_map()) == len(expected) + 1, identity
                    if group == "KBBK":
                        assert len(board.pieces(chess.BISHOP, board.turn) & chess.BB_LIGHT_SQUARES) == 1, identity
                    assert forced_tree(board, 1) is None, f"Trivial mate drill: {identity}"
                    king = board.king(not board.turn)
                    zones[group]["corner" if king in (chess.A1, chess.H1, chess.A8, chess.H8)
                                 else "edge" if edge_distance(king) == 0 else "inside"] += 1
                    zones[group]["far" if chess.square_distance(king, board.king(board.turn)) >= 4 else "near"] += 1
                else:
                    assert group in PAWN and item["type"] == "pawn", identity
    for depth, minimum in MIN_MATES.items():
        assert counts[f"mate{depth}"] >= minimum
    assert sum(counts[group] for group in PAWN) >= 40 and all(counts[group] for group in PAWN)
    for group in MATERIAL:
        assert counts[group] >= 15
        assert all(zones[group][key] for key in ("corner", "edge", "inside", "far", "near"))
    assert {THEMES[tag][0] for tag in SPECIAL} <= themes.keys()
    print(f"Verified {len(seen)} puzzles. Groups: {dict(counts)}")
    print(f"{moves} accepted first moves; {multi} multi-solution puzzles; {defenses} puzzles with multiple defenses.")
    print("Themes:", json.dumps(themes, ensure_ascii=False))
    return counts


def metadata(folder):
    fields = ["id", "type", "group", "title", "themes", "difficulty", "side"]
    return [{**{field: item[field] for field in fields}, "file": Path(name).stem}
            for name in FILES for item in json.loads((folder / name).read_text(encoding="utf-8"))]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tables", type=Path)
    parser.add_argument("--data", type=Path, default=Path(FOLDER))
    parser.add_argument("--write-index", action="store_true", help="Rebuild index.json after validation")
    args = parser.parse_args()
    with chess.syzygy.open_tablebase(str(args.tables)) as tables:
        validate(args.data, tables)
    index = args.data / "index.json"
    expected = metadata(args.data)
    if args.write_index:
        index.write_text(json.dumps(expected, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    elif json.loads(index.read_text(encoding="utf-8")) != expected:
        parser.exit(1, "index.json does not match the validated puzzles. Run with --write-index.\n")


if __name__ == "__main__":
    main()
