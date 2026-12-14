"""Check the entire domain of the browser's random king drills against Syzygy."""
import argparse
from itertools import combinations, permutations

import chess
import chess.syzygy

from puzzle_rules import MATERIAL


def verify(tables, pieces):
    count = 0
    # With no pawns or castling, rotations and reflections put the lone king
    # in a1..d1, b2..d2, c3..d3 or d4. Swapping colors preserves WDL too.
    for rank in range(4):
        for file in range(rank, 4):
            defender = chess.square(file, rank)
            squares = [s for s in chess.SQUARES if chess.square_distance(defender, s) >= 2]
            board = chess.Board(None)
            board.set_piece_at(defender, chess.Piece(chess.KING, chess.BLACK))
            choose = combinations if pieces in ("BB", "RR") else permutations
            for men in choose(squares, len(pieces)):
                if pieces == "BN" and not chess.BB_SQUARES[men[1]] & 0x00003c3c3c3c0000:
                    continue
                if pieces == "BB" and sum(bool(chess.BB_SQUARES[s] & chess.BB_LIGHT_SQUARES) for s in men) != 1:
                    continue
                for symbol, square in zip(pieces, men):
                    board.set_piece_at(square, chess.Piece.from_symbol(symbol))
                for attacker in squares:
                    if attacker in men:
                        continue
                    board.set_piece_at(attacker, chess.Piece(chess.KING, chess.WHITE))
                    if not board.is_attacked_by(chess.WHITE, defender):
                        # The attacker can never capture against a lone king.
                        # Thus a direct WDL table lookup is exact, with no capture search.
                        if tables.probe_wdl_table(board) != 2:
                            raise ValueError(board.fen())
                        count += 1
                    board.remove_piece_at(attacker)
                for square in men:
                    board.remove_piece_at(square)
    return count


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tables")
    args = parser.parse_args()
    with chess.syzygy.open_tablebase(args.tables) as tables:
        for group, pieces in MATERIAL.items():
            print(group, verify(tables, pieces), flush=True)
