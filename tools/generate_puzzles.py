"""Import CC0 Lichess positions and build complete exact-mate trees."""
import argparse
from collections import Counter, defaultdict
import csv
import io
import json
from pathlib import Path

import chess

from puzzle_rules import FOLDER, MIN_MATES, SPECIAL, THEMES, canonical, forced_tree, standard_fields


def rows_from(path):
    if path.suffix != ".zst":
        with path.open(encoding="utf-8", newline="") as stream:
            yield from csv.DictReader(stream)
        return
    import zstandard
    with path.open("rb") as packed, zstandard.ZstdDecompressor().stream_reader(packed) as reader:
        with io.TextIOWrapper(reader, encoding="utf-8", newline="") as stream:
            yield from csv.DictReader(stream)


def inferred_tags(board, line):
    tags = set()
    for uci in line:
        move = board.parse_uci(uci)
        color, mover = board.turn, board.piece_type_at(move.from_square)
        target = board.king(not color)
        board.push(move)
        checkers = board.checkers()
        if len(checkers) == 2:
            tags.add("doubleCheck")
        if checkers and any(sq != move.to_square for sq in checkers) and not board.is_castling(move):
            tags.add("discoveredAttack")
        if move.promotion and board.is_checkmate():
            tags.add("promotion")
        if not board.is_checkmate():
            continue
        supporting = set()
        for square in chess.SquareSet(chess.BB_KING_ATTACKS[target]) | checkers:
            for support in board.attackers(color, square) - checkers:
                supporting.add(board.piece_type_at(support))
        if mover == chess.ROOK and chess.ROOK in supporting and len(board.pieces(chess.ROOK, color)) >= 2:
            if chess.square_rank(target) in (0, 7) or chess.square_file(target) in (0, 7):
                tags.add("doubleRook")
        if mover == chess.BISHOP and chess.BISHOP in supporting:
            tags.add("doubleBishop")
        for piece, tag in [(chess.KING, "queenKing"), (chess.BISHOP, "bishopQueen"),
                           (chess.KNIGHT, "queenKnight"), (chess.ROOK, "hookMate")]:
            if mover == chess.QUEEN and piece in supporting or mover == piece and chess.QUEEN in supporting:
                tags.add(tag)
    return tags


def line_for(tree):
    if not tree:
        return []
    branches = [[move, *line_for(subtree)] for move, subtree in tree.items()]
    return max(branches, key=len)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path, help="Lichess data in CSV or CSV.ZST format")
    parser.add_argument("--out", type=Path, default=Path(FOLDER))
    for depth, minimum in MIN_MATES.items():
        parser.add_argument(f"--mate{depth}", type=int, default=minimum, help=f"Number of mate-in-{depth} puzzles")
    args = parser.parse_args()
    targets = {depth: getattr(args, f"mate{depth}") for depth in MIN_MATES}
    if any(targets[depth] < minimum for depth, minimum in MIN_MATES.items()):
        parser.error("Puzzle counts must meet the minimum quotas.")
    seen = set()
    groups = defaultdict(list)
    balanced = Counter()
    represented = set()
    args.out.mkdir(parents=True, exist_ok=True)
    for row in rows_from(args.csv):
        tags = set(row["Themes"].split()) if row.get("Themes") else set()
        for depth in MIN_MATES:
            if f"mateIn{depth}" in tags:
                break
        else:
            continue
        if "Moves" not in row or not row["Moves"] or int(row.get("Popularity") or -100) < 65:
            continue
        move_text = row["Moves"].split()
        if len(move_text) != depth * 2:
            continue
        board = chess.Board(row["FEN"])
        board.push_uci(move_text[0])
        board = board.copy(stack=False)
        if not board.is_valid() or board.is_game_over() or board.halfmove_clock >= 92:
            continue
        inferred = inferred_tags(board.copy(stack=False), move_text[1:])
        labels = (tags & {"backRankMate", "smotheredMate", "pin", "deflection", "sacrifice", "arabianMate"}) | inferred
        extras = labels - represented
        if len(groups[depth]) >= targets[depth] and not extras:
            continue
        color = "w" if board.turn else "b"
        if balanced[depth, color] >= targets[depth] * .64 and not extras:
            continue
        key = canonical(board)
        if key in seen:
            continue
        tree = forced_tree(board, depth)
        if not tree:
            continue
        seen.add(key)
        represented |= labels
        balanced[depth, color] += 1
        labels = sorted(labels or {"mate"}, key=lambda tag: list(THEMES).index(tag))
        title, hint = THEMES[labels[0]]
        san = []
        clone = board.copy(stack=False)
        defense = 0
        for ply, uci in enumerate(line_for(tree)):
            move = clone.parse_uci(uci)
            san.append(clone.san(move))
            if ply % 2 == 0 and not clone.gives_check(move):
                defense += 1
            clone.push(move)
        explanation = f"{title}。一条经验证的变化是 {' '.join(san)}。"
        explanation += "第一手需要考虑全部合法应手。" if defense else "沿将军路线封锁逃格，直到对方无解。"
        groups[depth].append({
            **standard_fields(board), "id": "lichess-" + row["PuzzleId"],
            "type": "mate", "group": f"mate{depth}", "mate": depth, "title": title,
            "difficulty": "basic" if int(row["Rating"]) < 1500 else "advanced" if int(row["Rating"]) >= 2000 else "intermediate",
            "rating": int(row["Rating"]), "themes": [THEMES[tag][0] for tag in labels], "goal": "mate",
            "hint": hint, "explanation": explanation, "solutions": tree,
            "source": f"https://lichess.org/training/{row['PuzzleId']}",
        })
        if len(groups[depth]) % 25 == 0 or extras:
            print(dict((d, len(groups[d])) for d in MIN_MATES), "new themes:", sorted(extras), flush=True)
        if all(len(groups[d]) >= target for d, target in targets.items()) and SPECIAL <= represented:
            break
    for depth, minimum in targets.items():
        if len(groups[depth]) < minimum:
            raise SystemExit(f"mate{depth}: need {minimum}, have {len(groups[depth])}")
        (args.out / f"mate{depth}.json").write_text(json.dumps(groups[depth], ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if SPECIAL - represented:
        raise SystemExit(f"Missing tactical themes: {sorted(SPECIAL - represented)}")


if __name__ == "__main__":
    main()
