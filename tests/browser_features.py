"""Focused V1.2 checks. No production rooms or accounts are used."""
import argparse
import os
from urllib.parse import urljoin

import chess
from playwright.sync_api import expect, sync_playwright

from browser_acceptance import (ROOT, SCREENSHOTS, choose_drill, click_move, close_result, confirm_undo,
                                data, drill_moves, layout, local, observe_piece, server)


def slow_start(page):
    # Exercise the old 18 s cutoff while using the actual Stockfish worker.
    page.evaluate("""() => {
      const send = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function(message, ...args) {
        if (message === "uci") return setTimeout(() => send.call(this, message, ...args), 19000);
        return send.call(this, message, ...args);
      };
    }""")
    local(page, fen="7k/8/5KQ1/8/8/8/8/8 w - - 0 1")
    click_move(page, "g6f7")
    close_result(page, "和棋", "逼和")
    page.locator("[data-tab=review]").click()
    expect(page.locator("#engine-load")).to_be_visible(timeout=5000)
    expect(page.locator("#review-report")).to_contain_text("漏杀 1", timeout=30000)
    expect(page.locator("#engine-load")).to_be_hidden()
    local(page, "engine")
    expect(page.locator("#engine-load")).to_be_visible(timeout=5000)
    page.locator("#home").click()
    expect(page.locator("#engine-load")).to_be_hidden()
    wasm = next((ROOT / "static" / "stockfish").glob("*.wasm"))
    response = page.request.head(urljoin(page.url, "/static/stockfish/" + wasm.name))
    assert response.ok and "immutable" in response.headers["cache-control"]
    print("19-second startup, cancellation and versioned WASM caching OK")


def exercises(page):
    loc = page.locator
    page.set_viewport_size({"width": 360, "height": 800})
    loc(".nav [data-page=training]").click()
    loc("#training-method").select_option("lesson")
    item = next(item for item in data("endgames") if item["id"] == "kbbk-04")
    choose_drill(page, item)
    click_move(page, "c8e6")
    expect(loc("#stalemate-warning")).to_be_visible()
    assert not drill_moves(page)
    layout(page)
    page.screenshot(path=SCREENSHOTS / "lesson-warning.png", animations="disabled")
    loc("#stalemate-warning [value=cancel]").click()
    observe_piece(page, "c8", "wb")
    click_move(page, "c8e6")
    loc("#stalemate-warning [value=play]").click()
    close_result(page, "和棋", "逼和")
    confirm_undo(page)
    click_move(page, "c8d7")
    observe_piece(page, "g8", "bk")
    print("Lesson warning, retry, proceed, undo and reply OK")
    for group in ("KQK", "KRK", "KRRK", "KBBK", "KQRK", "KBNK"):
        loc(".nav [data-page=training]").click()
        loc("#training-category").select_option(group)
        loc("#training-color").select_option("b")
        loc("#training-quantity").select_option("5")
        loc("#training-generate").click()
        expect(loc("#drill-title")).to_contain_text("随机")
        read = "JSON.parse(localStorage.getItem('quiet-chess.training-session'))"
        saved = page.evaluate(read)
        assert len(set(saved["queue"])) == 5
        assert saved["run"]["item"]["group"] == group
        board = chess.Board(saved["state"]["fen"])
        assert board.is_valid() and not board.turn and not board.is_game_over()
        assert not any(san.endswith("#") for san in (board.san(m) for m in board.legal_moves))
        if group == "KBBK":
            assert len(board.pieces(chess.BISHOP, chess.BLACK) & chess.BB_LIGHT_SQUARES) == 1
        if group == "KBNK":
            assert board.knights & 0x00003c3c3c3c0000
            loc("#drill-favorite").click()
            page.reload()
            expect(loc("#drill-count")).to_contain_text("1 / 5")
            expect(loc("#drill-favorite")).to_have_text("已收藏")
            loc("#drill-skip").click()
            expect(loc("#drill-count")).to_contain_text("2 / 5")
            loc(".nav [data-page=training]").click()
            loc("#training-category").select_option("favorites")
            loc("#training-position").select_option(saved["run"]["item"]["id"])
            loc("#training-start").click()
            expect(loc("#drill-title")).to_contain_text("马象杀王")
            assert page.evaluate(read)["state"]["fen"] == board.fen()
    print("Generated six types, black orientation, queue persistence and favorites OK")


def position_review(page):
    loc = page.locator
    page.set_viewport_size({"width": 1366, "height": 768})
    fen = "7k/8/5KQ1/8/8/8/8/8 w - - 0 1"
    local(page, fen=fen)
    click_move(page, "g6f7")
    close_result(page, "和棋", "逼和")
    # Open the tab without triggering a manual review.
    loc("[data-tab=review]").click()
    expect(loc("#review-report")).to_contain_text("漏杀 1", timeout=125000)
    expect(loc("#review-report")).to_contain_text("Qg7#")
    loc("[data-before='0']").click()
    observe_piece(page, "g6", "wq")
    page.screenshot(path=SCREENSHOTS / "auto-review.png", full_page=True, animations="disabled")
    loc("#position-open").click()
    expect(loc("#position-open")).to_have_text("已收藏")
    loc("#position-open").click()
    loc("#position-name").fill("单后 · 只差一步")
    loc("#position-save").click()
    loc("#continue-here").click()
    loc("#position-side").select_option("w")
    loc("#position-level").select_option("6")
    loc("#position-play").click()
    expect(loc("#room-title")).to_have_text("挑战电脑")
    game = page.evaluate("JSON.parse(localStorage.getItem('quiet-chess.local'))")
    assert game["level"] == 6 and game["fen"] == fen and game["side"] == "w"
    click_move(page, "g6g7")
    close_result(page, "白方获胜", "将杀")
    page.reload()
    loc(".nav [data-page=history]").click()
    expect(loc("#saved-count")).to_contain_text("1")
    loc("#saved-count").click()
    loc("[data-position]").click()
    expect(loc("#position-name")).to_have_value("单后 · 只差一步")
    loc("#position-edit").click()
    expect(loc("#editor-fen")).to_have_value(fen)
    loc(".nav [data-page=history]").click()
    loc("[data-position]").click()
    loc("#position-side").select_option("b")
    loc("#position-level").select_option("20")
    loc("#position-play").click()
    expect(loc("#result-title")).to_have_text("白方获胜", timeout=125000)
    close_result(page, "白方获胜", "将杀")
    loc(".nav [data-page=history]").click()
    page.once("dialog", lambda dlg: dlg.accept())
    loc("[data-remove]").click()
    expect(loc("#saved-count")).to_contain_text("0")
    print("Engine missed mate, replay, branching, bookmarks, editor, both sides OK")


def sound_and_focus(page):
    loc = page.locator
    page.evaluate("""() => {
      window.frequencies = [];
      const set = AudioParam.prototype.setValueAtTime;
      AudioParam.prototype.setValueAtTime = function(value, time) {
        if (value > 0) window.frequencies.push(value);
        return set.call(this, value, time);
      };
    }""")
    page.set_viewport_size({"width": 390, "height": 844})
    local(page)
    loc("#settings-open").click()
    loc("#auto-review").uncheck()
    loc("#sound-setting").check()
    loc("#preferences .primary").click()
    page.evaluate("frequencies.length = 0")
    loc("#fullscreen").click()
    expect(loc(".sidebar")).to_be_hidden()
    expect(loc("#fullscreen")).to_have_text("退出全屏")
    layout(page)
    click_move(page, "e2e4")
    page.screenshot(path=SCREENSHOTS / "focus-mode.png", animations="disabled")
    click_move(page, "d7d5")
    click_move(page, "e4d5")
    loc("#fullscreen").click()
    expect(loc(".sidebar")).to_be_visible()
    local(page, fen="7k/8/5KQ1/8/8/8/8/8 w - - 0 1")
    click_move(page, "g6h6")
    confirm_undo(page)
    click_move(page, "g6g7")
    close_result(page, "白方获胜")
    assert page.evaluate("frequencies") == [425, 425, 310, 195, 587, 784, 523, 659, 784]
    loc("[data-tab=review]").click()
    expect(loc("#analyze-all")).to_be_enabled()
    expect(loc("#review-report")).to_be_hidden()
    print("Focus mode, audio events and disabled automatic review OK")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browser-executable", default=os.environ.get("CHESS_BROWSER"))
    parser.add_argument("--url")
    args = parser.parse_args()
    SCREENSHOTS.mkdir(parents=True, exist_ok=True)
    with server(args.url) as address, sync_playwright() as p:
        browser = p.chromium.launch(executable_path=args.browser_executable)
        errors = []
        checks = [exercises, position_review, sound_and_focus]
        if not args.url:
            checks.insert(0, slow_start)
        for check in checks:
            page = browser.new_page(service_workers="block")
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.set_default_timeout(7000)
            page.goto(address)
            check(page)
            page.close()
        assert not errors, errors
        browser.close()
