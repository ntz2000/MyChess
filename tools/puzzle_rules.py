"""Shared offline chess checks. Nothing here runs in the web server."""
import chess

MIN_MATES = {1: 150, 2: 150, 3: 50}
MATERIAL = {"KQK": "Q", "KRK": "R", "KRRK": "RR", "KBBK": "BB", "KQRK": "QR", "KBNK": "BN"}
FOLDER = "static/data"
FILES = ["endgames.json", "mate1.json", "mate2.json", "mate3.json"]
THEMES = {
    "backRankMate": ("底线杀", "观察王的底线和挡住逃路的己方兵。"),
    "doubleRook": ("双车阶梯杀", "用一辆车横切逃路，另一辆车在相邻一线将军。"),
    "queenKing": ("后与王配合", "让王保护后，留心对手能否吃掉贴身将军的后。"),
    "hookMate": ("后与车配合", "找后和车互相保护、同时切断直线逃路的位置。"),
    "bishopQueen": ("后与象配合", "沿象控制的斜线寻找后能安全到达的将军格。"),
    "arabianMate": ("车与马配合", "让马守住角落的逃路并保护贴身将军的车。"),
    "queenKnight": ("马后配合", "观察马控制的要点，找后进入王区的机会。"),
    "doubleBishop": ("双象配合", "两只象分别负责一组颜色的斜线。先检查王的逃路。"),
    "smotheredMate": ("闷杀", "王被自己的棋子包围。找能越过这些棋子的马。"),
    "doubleCheck": ("双将", "找一步同时打开一条攻击线并由移动的棋子将军。"),
    "discoveredAttack": ("闪击将军", "找挡住己方长程棋子的棋子。移开它往往能带威胁。"),
    "pin": ("牵制", "检查哪些守子移动后会暴露自己的王，或者失去更贵重的棋子。"),
    "deflection": ("引离", "找出承担关键防守任务的棋子，并把它引离。"),
    "sacrifice": ("弃子将杀", "换取将杀时，可以考虑允许对方吃掉进攻棋子。"),
    "promotion": ("升变将杀", "考虑兵升变后的将军路线，也要检查升变为车、象或马。"),
    "mate": ("王的逃路", "逐个检查对方王的逃格、挡将与吃掉进攻棋子的可能。"),
}
SPECIAL = set(THEMES) - {"mate", "arabianMate"}


def canonical(board):
    """Reject reflected and color-reversed duplicates without changing the exercise."""
    normal = board if board.turn else board.mirror()
    variants = [normal, normal.transform(chess.flip_horizontal)]
    if not normal.pawns and not normal.castling_rights:
        variants += [normal.transform(chess.flip_vertical), normal.transform(chess.flip_diagonal)]
        variants += [b.transform(chess.flip_horizontal) for b in variants[2:]]
        variants += [b.transform(chess.flip_vertical) for b in variants[3:5]]
    return min(" ".join(b.fen().split()[:4]) for b in variants)


def key_for(board):
    # Ignore counters in repetition keys, but keep them in the cache key for draw rules.
    return " ".join(board.fen().split()[:4])


def forced_tree(board, depth):
    """Exact minimax proof. Attacker nodes keep every win; defender nodes keep every reply."""
    attacker = board.turn
    cache = {}

    def search(left, pursue_all):
        if board.is_checkmate():
            return {} if board.turn != attacker else None
        if not left or board.is_stalemate() or board.is_insufficient_material() or board.is_seventyfive_moves():
            return None
        if board.turn != attacker and ((board.halfmove_clock >= 99 and board.can_claim_fifty_moves()) or
                                       (board.halfmove_clock >= 7 and board.can_claim_threefold_repetition())):
            return None
        # Irreversible moves in tactical data make most paths unique. Include position history
        # when a short search approaches a claimable repeat.
        history = tuple(move.uci() for move in board.move_stack) if board.halfmove_clock >= 6 else ()
        key = (board._transposition_key(), board.halfmove_clock, history, left, pursue_all)
        if key in cache:
            return cache[key]
        attacking = board.turn == attacker
        answers = {}
        moves = board.legal_moves
        for move in moves:
            if attacking and left == 1 and not board.gives_check(move):
                continue
            board.push(move)
            continuation = search(left - 1, pursue_all)
            board.pop()
            if continuation is not None:
                answers[move.uci()] = continuation
                if attacking and not pursue_all:
                    break
            elif not attacking:
                cache[key] = None
                return None
        result = dict(sorted(answers.items())) if answers else None
        cache[key] = result
        return result

    if depth > 1 and search(2 * depth - 3, False) is not None:
        return None
    return search(2 * depth - 1, True)


def piece_locations(board, side, piece):
    return list(board.pieces(piece, side))


def side_of(board):
    return "w" if board.turn else "b"


def standard_fields(board):
    return {"fen": board.fen(), "side": side_of(board), "turn": side_of(board)}
