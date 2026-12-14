"""Chromium UI acceptance against a running local MyChess instance.

Install the dev-only Playwright package and browser, then run:
    python tests/browser_acceptance.py --url http://127.0.0.1:8888
"""
import argparse
import json
import os
import subprocess
import sys
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import urlopen
from tempfile import TemporaryDirectory
import socket
import time

import chess
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SCREENSHOTS = ROOT / "output" / "playwright"
HTTP_TEST_HOST = "mychess-http.test"
sys.path.insert(0, str(ROOT / "tools"))
from puzzle_rules import forced_tree

WATCH_SOCKETS = """(() => {
  window.chessSockets = [];
  const Native = window.WebSocket;
  window.WebSocket = class extends Native {
    constructor(...args) { super(...args); window.chessSockets.push(this); }
  };
})()"""


def screenshot(page, filename):
    page.locator("#board:not([hidden])").evaluate("""async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images, image => image.decode()));
    }""")
    page.screenshot(path=SCREENSHOTS / filename, full_page=True, animations="disabled")


def click_move(page, uci):
    page.locator(f"[data-square={uci[:2]}]").click()
    page.locator(f"[data-square={uci[2:4]}]").click()
    if len(uci) > 4:
        page.locator(f"#promotion button[value={uci[4]}]").click()


def close_result(page, title=None, reason=None):
    expect(page.locator("#result-dialog")).to_be_visible()
    if title:
        expect(page.locator("#result-title")).to_have_text(title)
    if reason:
        expect(page.locator("#result-reason")).to_contain_text(reason)
    page.locator("#result-close").click()
    expect(page.locator("#result-dialog")).to_be_hidden()


def confirm_undo(page):
    page.locator("#board-undo").click()
    expect(page.locator("#board-dialog")).to_be_visible()
    page.locator("#board-dialog-confirm").click()
    expect(page.locator("#board-dialog")).to_be_hidden()


def observe_piece(page, square, piece):
    expect(page.locator(f"[data-piece-square={square}][data-piece={piece}]")).to_have_count(1)


def drag(page, from_square, to_square):
    def center(square):
        box = page.locator(f"[data-square={square}]").bounding_box()
        return box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.mouse.move(*center(from_square))
    page.mouse.down()
    page.mouse.move(*center(to_square), steps=6)
    page.mouse.up()


def local(page, mode="human", fen=None, side="w"):
    page.locator("#home").click()
    page.locator(f"[data-local-mode={mode}]").click()
    if fen:
        page.locator("#local-form input[name=fen]").fill(fen)
    else:
        page.locator("#local-form input[name=fen]").clear()
    if mode == "engine":
        page.locator("#local-form select[name=side]").select_option(side)
    page.locator("#local-form button[type=submit]").click()
    expect(page.locator("#room")).to_be_visible()


def measure_move(page, start, target):
    samples, duration, retained = page.evaluate("""async ([start, target]) => {
      const node = document.querySelector('[data-piece-square=' + start + ']');
      const coordinate = () => node.getBoundingClientRect().top;
      const samples = [coordinate()];
      document.querySelector('[data-square=' + start + ']').click();
      document.querySelector('[data-square=' + target + ']').click();
      const movement = node.getAnimations()[0];
      const duration = movement?.effect.getComputedTiming().duration ?? 0;
      let sampledPhase = 0;
      while (movement && movement.playState !== "finished") {
        await new Promise(requestAnimationFrame);
        const phase = Math.floor(movement.currentTime * 5 / duration);
        if (phase > sampledPhase && phase < 5) {
          samples.push(coordinate());
          sampledPhase = phase;
        }
      }
      samples.push(coordinate());
      return [samples, duration, node === document.querySelector('[data-piece-square=' + target + ']')];
    }""", [start, target])
    between = [y for y in samples[1:-1] if samples[-1] < y < samples[0]]
    assert 280 <= duration <= 370 and retained and len(set(between)) >= 4, (samples, duration, retained)
    print(f"Animation {duration} ms, y samples {[round(y, 1) for y in samples]}, retained DOM node: {retained}")


def shared_study(w, b, watch):
    for page in (w, b, watch):
        expect(page.locator("#board-hint")).to_be_hidden()
        expect(page.locator("#drill-hint")).to_be_hidden()
    w.locator('[data-tab=review]').click()
    expect(w.locator("#analyze")).to_be_hidden()
    w.locator("#study-request").click()
    expect(b.locator("#board-dialog-title")).to_contain_text("邀请共同分析")
    b.locator("#board-dialog-cancel").click()
    expect(w.locator("#study-start")).to_have_text("邀请分析")
    w.locator("#study-start").click()
    b.locator("#board-dialog-confirm").click()
    for page in (w, b, watch):
        expect(page.locator("#room-title")).to_contain_text("共同分析")
        expect(page.locator("#board-undo")).to_be_hidden()
    expect(watch.locator("#study-actions")).to_be_hidden()
    expect(watch.locator(".movable")).to_have_count(0)
    expect(w.locator("#analysis-summary")).to_contain_text("建议", timeout=20000)
    expect(w.locator(".board-guide path")).to_have_count(1)
    expect(watch.locator("#mark-tools")).to_be_hidden()
    w.locator("#mark-toggle").click()
    drag(w, "e2", "e4")
    for page in (w, b, watch):
        expect(page.locator('.board-marks [data-squares="e2e4"] path')).to_have_count(1)
    b.locator("#mark-toggle").click()
    b.locator("[data-square=d5]").click()
    expect(w.locator('.board-marks [data-by="b"] circle')).to_have_count(1)
    b.locator("#flip").click()
    expect(b.locator('.board-marks [data-squares="e2e4"] circle')).to_have_attribute("cx", "4.5")
    b.locator("#mark-clear").click()
    expect(w.locator(".board-marks g")).to_have_count(0)
    w.locator("#mark-toggle").click()
    click_move(w, "d8d5")
    observe_piece(b, "d5", "bq")
    click_move(b, "b1c3")
    observe_piece(watch, "c3", "wn")
    w.reload()
    observe_piece(w, "c3", "wn")
    w.locator("#study-back").click()
    observe_piece(b, "b1", "wn")
    b.locator("#study-reset").click()
    observe_piece(w, "d5", "wp")
    w.locator("[data-tab=moves]").click()
    w.locator("[data-replay=start]").click()
    click_move(w, "c2c4")
    observe_piece(b, "c4", "wp")
    b.locator("#study-resume").click()
    for page in (w, b, watch):
        expect(page.locator("#room-title")).to_have_text("对局进行中")
        observe_piece(page, "d5", "wp")
        observe_piece(page, "c2", "wp")
        expect(page.locator(".board-guide path")).to_have_count(0)
        expect(page.locator("#move-list button")).to_have_count(3)
    print("Shared analysis: consent, automatic Stockfish, synchronized trials, rewind, reset, spectator, reload and resume")


def local_study(page):
    local(page)
    expect(page.locator("#board-hint")).to_be_hidden()
    expect(page.locator("#drill-hint")).to_be_hidden()
    click_move(page, "f2f3")
    page.locator("#study-start").click()
    for move in ("e7e5", "g2g4", "d8h4"):
        click_move(page, move)
    expect(page.locator("#board-status")).to_contain_text("试走 · 将杀")
    page.locator("#home").click()
    page.locator("[data-local-mode=human]").click()
    page.locator("#resume-local").click()
    observe_piece(page, "h4", "bq")
    page.locator("#study-resume").click()
    observe_piece(page, "f3", "wp")
    observe_piece(page, "d8", "bq")
    expect(page.locator("#move-list button")).to_have_count(1)
    click_move(page, "c7c5")
    observe_piece(page, "c5", "bp")
    print("Same-screen analysis: trial mate, reopen, restore original line and continue")


def online(browser, url, errors):
    contexts = [browser.new_context(viewport={"width": 1920, "height": 1080}, service_workers="block")
                for _ in range(3)]
    pages = [context.new_page() for context in contexts]
    w, b, watch = pages
    for page in pages:
        page.add_init_script(WATCH_SOCKETS)
        page.on("pageerror", lambda error: errors.append(str(error)))
    w.goto(url)
    w.locator(".nav [data-page=online]").click()
    w.locator("#create input[name=name]").fill("白方测试")
    w.locator("#create select[name=color]").select_option("w")
    w.locator("#create button[type=submit]").click()
    expect(w.locator("#room-title")).to_have_text("等待棋友")
    room = w.url
    b.goto(room)
    b.locator("#take-seat input[name=name]").fill("黑方测试")
    b.locator("#take-seat button").click()
    expect(w.locator("#room-title")).to_have_text("对局进行中")
    for page in (w, b):
        expect(page.locator("#footer-status")).to_have_text("联机已连接")
        expect(page.locator("#room-description")).to_contain_text("不限时")
    watch.goto(room + "&watch=1")
    expect(watch.locator("#room-description")).to_contain_text("观战中")
    expect(watch.locator("#take-seat")).to_be_hidden()

    b.evaluate("""() => {
      window.opponentMotion = new Promise(resolve => {
        const piece = document.querySelector('[data-piece-square=e2]');
        const before = piece.getBoundingClientRect().top;
        const watcher = new MutationObserver(async () => {
          if (piece.dataset.pieceSquare !== 'e4') return;
          watcher.disconnect();
          const movement = piece.getAnimations()[0];
          await new Promise(done => setTimeout(done, 75));
          const during = piece.getBoundingClientRect().top;
          await movement?.finished;
          resolve([before, during, piece.getBoundingClientRect().top,
            piece === document.querySelector('[data-piece-square=e4]')]);
        });
        watcher.observe(piece, { attributes: true, attributeFilter: ['data-piece-square'] });
      });
    }""")
    click_move(w, "e2e4")
    motion = b.evaluate("window.opponentMotion")
    assert min(motion[0], motion[2]) < motion[1] < max(motion[0], motion[2]) and motion[3], motion
    observe_piece(watch, "e4", "wp")
    click_move(b, "d7d5")
    observe_piece(w, "d5", "bp")
    click_move(w, "e4d5")
    observe_piece(b, "d5", "wp")
    expect(w.locator("#near-player .captured-piece")).to_have_count(1)
    screenshot(w, "02-online-desktop.png")
    shared_study(w, b, watch)

    w.locator('[data-tab=chat]').click()
    w.locator("#chat-form input").fill("这局走 d5")
    w.locator("#chat-form button").click()
    b.locator('[data-tab=chat]').click()
    watch.locator('[data-tab=chat]').click()
    for page in (b, watch):
        expect(page.locator("#chat-log")).to_contain_text("这局走 d5")
    b.evaluate("window.chessSockets.at(-1).close()")
    expect(b.locator("#footer-status")).to_contain_text("自动重连")
    expect(b.locator("#footer-status")).to_have_text("联机已连接", timeout=9000)
    b.reload()
    expect(b.locator("#room-description")).to_contain_text("你执黑方")
    observe_piece(b, "d5", "wp")

    w.locator("#board-undo").click()
    expect(w.locator("#board-dialog-title")).to_have_text("发送悔棋请求？")
    w.locator("#board-dialog-cancel").click()
    expect(b.locator("#board-dialog")).to_be_hidden()
    expect(w.locator("#board-undo")).to_be_enabled()
    confirm_undo(w)
    expect(b.locator("#board-dialog")).to_be_visible()
    expect(b.locator("#board-dialog-title")).to_contain_text("白方测试请求悔棋")
    b.locator("#board-dialog-cancel").click()
    expect(w.locator("#board-undo")).to_be_enabled()
    observe_piece(w, "d5", "wp")

    confirm_undo(w)
    expect(b.locator("#board-dialog")).to_be_visible()
    b.keyboard.press("Escape")
    expect(b.locator("#board-dialog")).to_be_hidden()
    expect(b.locator("#board-undo")).to_contain_text("处理悔棋请求")
    b.locator('[data-tab=chat]').click()
    w.locator('[data-tab=chat]').click()
    w.locator("#chat-form input").fill("悔棋请求收到吗")
    w.locator("#chat-form button").click()
    expect(b.locator("#chat-log")).to_contain_text("悔棋请求收到吗")
    expect(b.locator("#board-dialog")).to_be_hidden()
    confirm_undo(b)
    observe_piece(w, "e4", "wp")
    observe_piece(w, "d5", "bp")
    w.locator('[data-action=draw]').click()
    b.locator('[data-action=accept]').click()
    expect(watch.locator("#room-title")).to_have_text("和棋")
    expect(watch.locator("#result-undo")).to_be_hidden()
    close_result(watch, "和棋", "协议和棋")
    close_result(w, "和棋", "协议和棋")
    expect(b.locator("#result-dialog")).to_be_visible()
    expect(w.locator("#board-rematch")).to_be_enabled()
    confirm_undo(w)
    expect(b.locator("#result-dialog")).to_be_hidden()
    expect(b.locator("#board-dialog-title")).to_contain_text("请求悔棋")
    b.locator("#board-dialog-confirm").click()
    for page in (w, b, watch):
        expect(page.locator("#room-title")).to_have_text("对局进行中")
        observe_piece(page, "d7", "bp")
        expect(page.locator("#board-rematch")).to_be_hidden()
    click_move(b, "d7d5")
    observe_piece(w, "d5", "bp")
    w.locator('[data-action=draw]').click()
    b.locator('[data-action=accept]').click()
    for page in (w, b, watch):
        close_result(page, "和棋", "协议和棋")
    w.locator('[data-tab=moves]').click()
    w.locator('[data-replay=previous]').click()
    observe_piece(w, "d7", "bp")
    w.locator("#share-position").click()
    b.locator('[data-tab=moves]').click()
    b.locator("#follow-review").check()
    observe_piece(b, "d7", "bp")
    with w.expect_download() as pgn:
        w.locator("#pgn").click()
    assert pgn.value.suggested_filename.endswith(".pgn")
    expect(watch.locator("#board-rematch")).to_be_hidden()
    w.locator("#board-rematch").click()
    expect(w.locator("#board-rematch")).to_contain_text("等待对方同意再战")
    expect(b.locator("#board-dialog-title")).to_contain_text("邀请再来一局")
    b.locator("#board-dialog-cancel").click()
    expect(w.locator("#board-rematch")).to_be_enabled()
    expect(w.locator("#room-title")).to_have_text("和棋")

    w.locator("#board-rematch").click()
    expect(b.locator("#board-dialog")).to_be_visible()
    b.locator("#board-dialog-confirm").click()
    expect(w.locator("#room-description")).to_contain_text("你执黑方")
    assert w.url == b.url == room
    observe_piece(w, "d2", "wp")
    expect(w.locator("#board-rematch")).to_be_hidden()
    expect(b.locator("#room-description")).to_contain_text("你执白方")
    w.once("dialog", lambda dialog: dialog.accept())
    w.locator('[data-action=resign]').click()
    expect(b.locator("#room-title")).to_have_text("白方获胜")
    for page in (w, b, watch):
        close_result(page, "白方获胜", "认输")
        expect(page.locator("#board-undo")).to_be_hidden()

    w.locator(".nav [data-page=online]").click()
    # The shared study reload restores the new-room form's random color default.
    w.locator("#create select[name=color]").select_option("w")
    w.locator("#create select[name=time]").select_option("custom")
    w.locator("#create input[name=minutes]").fill("2")
    w.locator("#create input[name=increment]").fill("3")
    w.locator("#create .handicap summary").click()
    w.locator('#create [data-handicap-square=h1]').click()
    w.locator('#create [data-handicap-square=d1]').click()
    expect(w.locator('[data-piece-square=d1]')).to_have_count(0)
    w.locator("#create button[type=submit]").click()
    expect(w.locator("#room-title")).to_have_text("等待棋友")
    b.goto(w.url)
    b.locator("#take-seat button").click()
    expect(w.locator("#room-description")).to_contain_text("2 分钟 + 3 秒")
    expect(w.locator("#room-description")).to_contain_text("你执白方")
    expect(b.locator("#room-handicap")).to_have_text("白方让后（d1）、车（h1）")
    expect(b.locator('[data-piece-square=h1]')).to_have_count(0)
    expect(w.locator("[data-clock=w]")).to_have_class("clock active")
    click_move(w, "d2d4")
    expect(b.locator("[data-clock=b]")).to_have_class("clock active")

    w.locator('[data-action=swap]').click()
    expect(b.locator("#proposal")).to_contain_text("交换黑白")
    b.locator('[data-action=decline]').click()
    expect(w.locator("#proposal")).to_be_hidden()
    expect(w.locator("#room-description")).to_contain_text("你执白方")
    w.locator('[data-action=swap]').click()
    b.locator('[data-action=accept]').click()
    expect(w.locator("#room-description")).to_contain_text("你执黑方")
    expect(b.locator("#room-description")).to_contain_text("你执白方")
    expect(w.locator("[data-square]").first).to_have_attribute("data-square", "h1")
    expect(b.locator("[data-square]").first).to_have_attribute("data-square", "a8")
    observe_piece(w, "d4", "wp")
    click_move(w, "e7e5")
    observe_piece(b, "e5", "bp")
    w.reload()
    expect(w.locator("#room-description")).to_contain_text("你执黑方")

    w.locator("#home").click()
    w.locator(".landing [data-page=editor]").click()
    w.locator("#editor-fen").fill("7k/8/8/8/3q4/8/8/7K b - - 0 1")
    w.locator('[data-edit=import]').click()
    w.locator("#editor-mode").select_option("online")
    w.locator("#editor-side").select_option("w")
    w.locator("#editor-launch").click()
    expect(w.locator("#room-title")).to_have_text("等待棋友")
    b.goto(w.url)
    b.locator("#take-seat button").click()
    expect(b.locator("#board-status")).to_have_text("黑方走棋")
    click_move(b, "d4d3")
    observe_piece(w, "d3", "bq")
    for context in contexts:
        context.close()
    print("Online: isolated player identities, watch, animation, clocks, reconnect, refresh, undo, draw, PGN, review, rematch, resign, chat, agreed color swap, handicap and custom FEN")


def special_moves(page):
    local(page)
    measure_move(page, "e2", "e4")
    click_move(page, "d7d5")
    click_move(page, "e4d5")
    expect(page.locator(".board-piece.vanishing")).to_have_count(0)
    observe_piece(page, "d5", "wp")
    confirm_undo(page)
    observe_piece(page, "d5", "bp")
    drag(page, "e4", "e6")
    observe_piece(page, "e4", "wp")
    page.evaluate("""() => {
      const piece = document.querySelector('[data-piece-square=e4]');
      window.dropFrames = null;
      new MutationObserver(() => {
        if (piece.dataset.pieceSquare === 'd5') window.dropFrames = piece.getAnimations()[0].effect.getKeyframes();
      }).observe(piece, { attributes: true, attributeFilter: ['data-piece-square'] });
    }""")
    drag(page, "e4", "d5")
    observe_piece(page, "d5", "wp")
    frames = page.evaluate("window.dropFrames")
    assert "scale(1.08" in frames[0]["transform"] and "scale(1)" in frames[-1]["transform"], frames

    local(page, fen="r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1")
    click_move(page, "e1g1")
    observe_piece(page, "g1", "wk")
    observe_piece(page, "f1", "wr")
    click_move(page, "e8c8")
    observe_piece(page, "c8", "bk")
    observe_piece(page, "d8", "br")
    page.locator('[data-replay=previous]').click()
    observe_piece(page, "e8", "bk")
    observe_piece(page, "a8", "br")
    page.locator('[data-replay=next]').click()
    observe_piece(page, "c8", "bk")

    local(page, fen="4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 10")
    click_move(page, "e5d6")
    observe_piece(page, "d6", "wp")
    expect(page.locator("[data-piece-square=d5]")).to_have_count(0)
    confirm_undo(page)
    observe_piece(page, "d5", "bp")

    local(page, fen="7k/P7/8/8/8/8/8/7K w - - 0 1")
    click_move(page, "a7a8n")
    observe_piece(page, "a8", "wn")
    expect(page.locator('[data-piece-square=a8]')).to_have_attribute("src", "/static/pieces/wn.svg")
    expect(page.locator("#room-title")).to_have_text("和棋")
    expect(page.locator("#draw-note")).to_contain_text("子力不足")
    close_result(page, "和棋", "子力不足")
    confirm_undo(page)
    observe_piece(page, "a7", "wp")
    page.emulate_media(reduced_motion="reduce")
    local(page)
    click_move(page, "e2e4")
    assert page.locator("[data-piece-square=e4]").evaluate("node => node.getAnimations().length") == 0
    page.locator("#settings-open").click()
    expect(page.locator("#motion-note")).to_be_visible()
    page.locator("#motion-follow-system").uncheck()
    expect(page.locator("#motion-note")).to_be_hidden()
    page.locator("#preferences .primary").click()
    local(page)
    measure_move(page, "e2", "e4")
    page.locator("#settings-open").click()
    page.locator("#motion-follow-system").check()
    page.locator("#preferences .primary").click()
    page.emulate_media(reduced_motion="no-preference")
    print("Local: real interpolation,  capture, both castles, en passant, underpromotion, drag, return, undo and adjacent replay")


def wait_for_reply(page, move, key):
    milliseconds = page.evaluate("""async ([move, key]) => {
      const moves = () => {
        const save = JSON.parse(localStorage.getItem(key));
        return (save.state || save).moves;
      };
      const length = moves().length;
      document.querySelector('[data-square=' + move.slice(0, 2) + ']').click();
      const start = performance.now();
      document.querySelector('[data-square=' + move.slice(2, 4) + ']').click();
      if (moves().length !== length + 1) throw new Error('Player move not committed');
      while (moves().length < length + 2) {
        if (performance.now() - start > 5000) throw new Error('Reply did not arrive');
        await new Promise(requestAnimationFrame);
      }
      return performance.now() - start;
    }""", [move, key])
    assert 1000 <= milliseconds <= 2050, milliseconds
    return round(milliseconds)


def computer_undo(page):
    undo = page.locator("#board-undo")
    hint = page.locator("#board-hint")
    note = page.locator("#board-hint-text")
    local(page, "engine")
    expect(undo).to_be_visible()
    expect(undo).to_be_disabled()
    hint.click()
    expect(note).to_contain_text("→", timeout=20000)
    expect(page.locator(".board-guide path")).to_have_count(1)
    expect(page.locator("#move-list button")).to_have_count(0)
    hint.click()
    expect(note).to_be_hidden()
    expect(page.locator(".board-guide path")).to_have_count(0)
    hint.click()
    click_move(page, "e2e4")
    expect(hint).to_be_disabled()
    expect(note).to_be_hidden()
    expect(page.locator(".board-guide path")).to_have_count(0)
    expect(page.locator("#board-status")).to_contain_text("电脑思考中")
    confirm_undo(page)
    page.wait_for_timeout(1700)
    expect(page.locator("#move-list button")).to_have_count(0)
    delay = wait_for_reply(page, "d2d4", "quiet-chess.local")
    hint.click()
    confirm_undo(page)
    expect(hint).to_be_enabled()
    expect(note).to_be_hidden()
    observe_piece(page, "d2", "wp")
    expect(page.locator("#move-list button")).to_have_count(0)

    fen = "7k/8/5KQ1/8/8/8/8/8 w - - 0 1"
    mate = next(iter(forced_tree(chess.Board(fen), 1)))
    local(page, "engine", fen=fen)
    hint.click()
    expect(note).to_contain_text("g6 → g7", timeout=20000)
    click_move(page, mate)
    expect(page.locator("#room-title")).to_have_text("白方获胜")
    expect(hint).to_be_hidden()
    expect(note).to_be_hidden()
    finished_id = page.evaluate("JSON.parse(localStorage.getItem('quiet-chess.local')).id")
    close_result(page, "白方获胜", "将杀")
    history_has_game = """id => JSON.parse(localStorage.getItem('quiet-chess.localHistory')).some(game => game.id === id)"""
    assert page.evaluate(history_has_game, finished_id)
    confirm_undo(page)
    expect(page.locator("#room-title")).to_have_text("挑战电脑")
    expect(hint).to_be_enabled()
    assert not page.evaluate(history_has_game, finished_id)
    click_move(page, mate)
    expect(page.locator("#room-title")).to_have_text("白方获胜")
    close_result(page, "白方获胜", "将杀")
    page.locator("#board-rematch").click()
    expect(page.locator("#room-title")).to_have_text("挑战电脑")
    expect(page.locator("#board-rematch")).to_be_hidden()
    saved = page.evaluate("JSON.parse(localStorage.getItem('quiet-chess.local'))")
    assert saved["id"] != finished_id and saved["fen"] == fen and saved["moves"] == []
    assert page.evaluate(history_has_game, finished_id)
    print(f"Computer undo, reopening checkmate and replay with custom FEN; reply after {delay} ms")


def local_handicap(page):
    page.locator("#home").click()
    page.locator("[data-local-mode=human]").click()
    form = page.locator("#local-form")
    form.locator("input[name=fen]").clear()
    form.locator(".handicap summary").click()
    form.locator("[data-handicap-square=a1]").click()
    expect(page.locator('[data-piece-square=a1]')).to_have_count(0)
    form.locator("button[type=submit]").click()
    expect(page.locator("#room-handicap")).to_contain_text("车（a1）")
    click_move(page, "e2e4")
    page.once("dialog", lambda dialog: dialog.accept())
    page.locator('[data-action=local-swap]').click()
    expect(page.locator("#near-player")).to_contain_text("玩家一")
    expect(page.locator("[data-square]").first).to_have_attribute("data-square", "h1")
    observe_piece(page, "e4", "wp")

    page.locator("#home").click()
    page.locator("[data-local-mode=engine]").click()
    form.locator("[data-handicap-side]").select_option("b")
    form.locator("[data-handicap-square=d8]").click()
    form.locator("[name=side]").select_option("b")
    form.locator("button[type=submit]").click()
    expect(page.locator("#room-handicap")).to_have_text("黑方让后（d8）")
    expect(page.locator("#move-list button").first).to_be_visible(timeout=20000)
    expect(page.locator("[data-piece=bq]")).to_have_count(0)
    page.locator('#leave').click()
    form.locator("[data-handicap-clear]").click()
    print("Local: color swap, user-selected handicap previews and Stockfish handicap")


def editor(page):
    page.locator("#home").click()
    page.locator(".landing [data-page=editor]").click()
    screenshot(page, "04-editor-laptop.png")
    page.locator('[data-edit=clear]').click()
    page.locator('#editor-launch').click()
    expect(page.locator('#editor-error')).to_contain_text("恰好一个王")
    for piece, square in (("K", "h1"), ("k", "h8"), ("q", "d4")):
        page.locator(f'[data-tool={piece}]').click()
        page.locator(f'[data-square={square}]').click()
    page.locator('[data-edit=undo]').click()
    expect(page.locator('[data-piece-square=d4]')).to_have_count(0)
    page.locator('[data-edit=redo]').click()
    observe_piece(page, "d4", "bq")
    page.locator('[data-tool=move]').click()
    drag(page, "d4", "d5")
    observe_piece(page, "d5", "bq")
    page.locator('[data-tool=erase]').click()
    page.locator('[data-square=d5]').click()
    expect(page.locator('[data-piece-square=d5]')).to_have_count(0)
    fen = "7k/8/8/8/3q4/8/8/7K b - - 0 1"
    page.locator('#editor-fen').fill(fen)
    page.locator('[data-edit=import]').click()
    expect(page.locator('#editor-fen')).to_have_value(fen)
    page.locator('[data-edit=copy]').click()
    assert page.evaluate("navigator.clipboard.readText()") == fen
    page.locator('#editor-mode').select_option("save")
    page.locator('#editor-launch').click()
    expect(page.locator('#editor-error')).to_have_text("已保存个人残局。")
    page.locator('#editor-mode').select_option("engine")
    page.locator('#editor-side').select_option("w")
    page.locator('#editor-level').select_option("0")
    page.locator('#editor-launch').click()
    expect(page.locator('#move-list button').first).to_be_visible(timeout=20000)
    screenshot(page, "03-engine-laptop.png")
    print("Editor: import/export, clipboard, temporary invalid position, move, erase, undo/redo, saved personal drill, independent turn and color")


def data(group):
    return json.loads((ROOT / "static" / "data" / (group + ".json")).read_text(encoding="utf-8"))


def choose_drill(page, item):
    page.locator('.nav [data-page=training]').click()
    page.locator('#training-category').select_option(item["group"])
    page.locator('#training-quantity').select_option("1")
    page.locator('#training-position').select_option(item["id"])
    page.locator('#training-start').click()
    expect(page.locator('#drill-title')).to_contain_text(item["title"])


def drill_moves(page):
    return page.evaluate("JSON.parse(localStorage.getItem('quiet-chess.training-session')).state.moves")


def computer_defense(browser, url, errors):
    page = browser.new_page(viewport={"width": 390, "height": 844}, service_workers="block")
    page.on("pageerror", lambda error: errors.append(str(error)))
    # Drop or corrupt only the requested replies. Recovery must use real Stockfish.
    page.add_init_script("""(() => {
      window.faults = [];
      window.searches = 0;
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function(command, ...args) {
        if (typeof command === 'string' && command.startsWith('go ')) {
          window.searches++;
          const fault = window.faults.shift();
          if (fault === 'lost') return;
          if (fault === 'illegal') {
            setTimeout(() => this.dispatchEvent(new MessageEvent('message', {data:'bestmove a1a2'})), 10);
            return;
          }
        }
        return post.call(this, command, ...args);
      };
    })()""")
    page.goto(url)
    items = {item["id"]: item for item in data("endgames")}
    for key, draw, move, reply in (("krrk-01", "g7f7", "g7g8", "h8h7"),
                                   ("kbbk-04", "c8e6", "c8d7", "h8g8")):
        choose_drill(page, items[key])
        click_move(page, draw)
        expect(page.locator("#draw-note")).to_contain_text("黑方没有被将军，但已无合法走法")
        expect(page.locator("#drill-result")).to_contain_text("逼和")
        close_result(page, "和棋", "黑方没有被将军，但已无合法走法")
        expect(page.locator("#board-retry")).to_be_hidden()
        layout(page)
        confirm_undo(page)
        expect(page.locator("#draw-note")).to_be_hidden()
        click_move(page, move)
        observe_piece(page, reply[2:], "bk")
        assert drill_moves(page) == [move, reply]
        assert page.evaluate("window.searches") == 0

    for key, move, fault in (("kbbk-01", "d8d7", "lost"), ("krrk-02", "h4h5", "illegal")):
        choose_drill(page, items[key])
        page.evaluate("fault => {window.searches = 0; window.faults = [fault]}", fault)
        click_move(page, move)
        page.wait_for_function("""JSON.parse(localStorage.getItem('quiet-chess.training-session'))
            .state.moves.length === 2""", timeout=15000)
        assert page.evaluate("window.searches") == 2
        position = chess.Board(items[key]["fen"])
        position.push_uci(move)
        assert chess.Move.from_uci(drill_moves(page)[-1]) in position.legal_moves
        expect(page.locator("#board-status")).to_contain_text("白方走棋")

    local(page, "engine")
    page.evaluate("window.faults = ['illegal', 'illegal']")
    click_move(page, "e2e4")
    expect(page.locator("#board-retry")).to_be_visible(timeout=10000)
    expect(page.locator("#move-list button")).to_have_count(1)
    page.locator("#board-retry").click()
    expect(page.locator("#move-list button")).to_have_count(2, timeout=10000)
    expect(page.locator("#board-retry")).to_be_hidden()
    page.context.close()
    print("Computer defense: KRRK and KBBK stalemate, undo, forced replies, lost or illegal responses and retry")


def complete_endgame(page, item, depth):
    proof = forced_tree(chess.Board(item["fen"]), depth)
    assert proof, item["id"]
    choose_drill(page, item)
    while proof:
        move = next(iter(proof))
        length = len(drill_moves(page))
        click_move(page, move)
        proof = proof[move]
        if proof:
            page.wait_for_function("""n => JSON.parse(localStorage.getItem('quiet-chess.training-session'))
                .state.moves.length === n""", arg=length + 2, timeout=20000)
            proof = proof[drill_moves(page)[-1]]
    expect(page.locator("#drill-result")).to_contain_text("练习完成")
    close_result(page)


def training(page):
    page.locator('.nav [data-page=training]').click()
    expect(page.locator('#training-load')).to_contain_text('/ 90')
    screenshot(page, "05-training-laptop.png")
    page.locator('#training-category').select_option("personal")
    expect(page.locator('#training-load')).to_contain_text('/ 1')

    endgames = data("endgames")
    page.locator("#training-method").select_option("lesson")
    page.locator("#training-color").select_option("b")
    for group in ("KQK", "KRK", "KRRK", "KBBK", "KQRK", "KBNK"):
        item = next(item for item in endgames if item["group"] == group)
        choose_drill(page, item)
        expect(page.locator('#drill-lesson .current-step')).to_be_visible()
        expect(page.locator("#board-actions #drill-hint")).to_be_enabled()
        expect(page.locator("#board-hint")).to_be_hidden()
        for _ in range(3):
            page.locator('#drill-hint').click()
        expect(page.locator('.board-guide path')).to_have_count(1)
        if group == "KBBK":
            expect(page.locator('[data-piece=bb]')).to_have_count(2)
            screenshot(page, "07-two-bishops-laptop.png")
        expect(page.locator("#drill-explain")).to_contain_text("试试 ")
        page.locator('#drill-stop').click()
        expect(page.locator("#drill-hint")).to_be_hidden()
        expect(page.locator(".board-guide path")).to_have_count(0)
        expect(page.locator('#drill-result')).to_contain_text("主动结束")
        expect(page.locator("#result-dialog")).to_be_hidden()

    page.locator(".nav [data-page=training]").click()
    page.locator("#training-color").select_option("w")
    for identity, depth in (("kqk-03", 2), ("krk-03", 2), ("krrk-02", 2), ("kbbk-03", 3)):
        item = next(item for item in endgames if item["id"] == identity)
        complete_endgame(page, item, depth)
    print("Completed KQK, KRK, KRRK and KBBK checkmates against Stockfish")

    endgame = next(item for item in endgames if item["id"] == "kqk-03")
    win = next(iter(forced_tree(chess.Board(endgame["fen"]), 2)))
    choose_drill(page, endgame)
    click_move(page, win)
    page.wait_for_function("""() => JSON.parse(localStorage.getItem('quiet-chess.training-session')).state.moves.length === 2""")
    confirm_undo(page)
    assert drill_moves(page) == []
    expect(page.locator("#drill-count")).to_contain_text("已用 0 步")
    click_move(page, win)
    confirm_undo(page)
    expect(page.locator("#board-status")).to_contain_text("白方走棋")
    assert drill_moves(page) == []

    tactic = data("mate2")[0]
    first = next(iter(tactic["solutions"]))
    choose_drill(page, tactic)
    expect(page.locator("#board-undo")).to_be_disabled()
    page.evaluate("""move => {
      document.querySelector('[data-square=' + move.slice(0, 2) + ']').click();
      document.querySelector('[data-square=' + move.slice(2, 4) + ']').click();
      const undo = document.querySelector('#board-undo');
      if (undo.disabled) throw new Error('Undo still disabled with a defense pending');
      undo.click();
      document.querySelector("#board-dialog-confirm").click();
    }""", first)
    page.wait_for_timeout(1700)
    assert drill_moves(page) == []
    expect(page.locator("#drill-feedback")).to_contain_text("已悔棋")
    delay = wait_for_reply(page, first, "quiet-chess.training-session")
    confirm_undo(page)
    assert drill_moves(page) == []
    page.reload()
    expect(page.locator("#drill-count")).to_contain_text("已用 0 步")
    expect(page.locator("#board-undo")).to_be_disabled()
    click_move(page, first)
    page.wait_for_function("""() => JSON.parse(localStorage.getItem('quiet-chess.training-session')).state.moves.length === 2""")
    mate = next(iter(tactic["solutions"][first][drill_moves(page)[-1]]))
    click_move(page, mate)
    expect(page.locator("#drill-result")).to_contain_text("练习完成")
    close_result(page)
    read_attempts = """id => JSON.parse(localStorage.getItem('quiet-chess.training-progress'))[id]?.attempts || 0"""
    attempts = page.evaluate(read_attempts, tactic["id"])
    page.reload()
    expect(page.locator("#drill-result")).to_contain_text("练习完成")
    expect(page.locator("#result-dialog")).to_be_hidden()
    confirm_undo(page)
    expect(page.locator("#drill-result")).to_be_hidden()
    expect(page.locator("#drill-count")).to_contain_text("已用 1 步")
    assert page.evaluate(read_attempts, tactic["id"]) == attempts - 1
    click_move(page, mate)
    expect(page.locator("#drill-result")).to_contain_text("练习完成")
    close_result(page)
    assert page.evaluate(read_attempts, tactic["id"]) == attempts
    print(f"Training undo before and after reply, reopening solved drill after refresh; reply after {delay} ms")

    for depth in (1, 2, 3):
        items = data(f"mate{depth}")
        item = next(item for item in items if (len(item["solutions"]) > 1 if depth == 1 else
                    any(len(branch) > 1 for branch in item["solutions"].values())))
        answers = item["solutions"]
        if depth == 1:
            choose_drill(page, item)
            screenshot(page, "06-mate-in-one-laptop.png")
            board = chess.Board(item["fen"])
            wrong = next(move.uci() for move in board.legal_moves if move.uci() not in answers and not move.promotion)
            click_move(page, wrong)
            expect(page.locator('#drill-feedback')).to_contain_text("这步合法")
            assert drill_moves(page) == []
            for _ in range(4):
                page.locator('#drill-hint').click()
            expect(page.locator('#drill-explain')).to_contain_text("强制解法")
            expect(page.locator('.board-guide path')).to_have_count(1)
            page.locator('#drill-favorite').click()
            page.reload()
            expect(page.locator('#drill-favorite')).to_have_text("已收藏")
            for index, answer in enumerate(answers):
                if index:
                    page.locator('#drill-restart').click()
                click_move(page, answer)
                expect(page.locator('#drill-result')).to_contain_text("练习完成")
                close_result(page)
            screenshot(page, "08-training-result-laptop.png")
        else:
            primary = next(move for move, branch in answers.items() if len(branch) > 1)
            defenses = []
            for _ in range(2 if depth == 2 else 1):
                choose_drill(page, item)
                click_move(page, primary)
                page.wait_for_function("""() => JSON.parse(localStorage.getItem('quiet-chess.training-session'))
                    .state.moves.length === 2""")
                reply = drill_moves(page)[-1]
                defenses.append(reply)
                subtree = answers[primary][reply]
                while subtree:
                    move = list(subtree)[-1]
                    length = len(drill_moves(page))
                    click_move(page, move)
                    subtree = subtree[move]
                    if subtree:
                        page.wait_for_function("""n => JSON.parse(localStorage.getItem('quiet-chess.training-session'))
                            .state.moves.length === n""", arg=length + 2)
                        subtree = subtree[drill_moves(page)[-1]]
                expect(page.locator('#drill-result')).to_contain_text("练习完成")
                close_result(page)
            if depth == 2:
                assert len(set(defenses)) == 2, defenses

    page.locator("#home").click()
    page.locator('[data-page=daily]').click()
    expect(page.locator('#training-load')).to_contain_text('/ 8')
    daily = page.evaluate("localStorage.getItem('quiet-chess.daily-list')")
    page.reload()
    page.locator('[data-page=daily]').click()
    expect(page.locator('#training-load')).to_contain_text('/ 8')
    assert daily == page.evaluate("localStorage.getItem('quiet-chess.daily-list')")
    page.locator("#daily-options summary").click()
    for group, count in (("mate1", 1), ("mate2", 0), ("mate3", 0), ("king", 0)):
        page.locator(f'#daily-settings [name={group}]').fill(str(count))
    page.locator("#daily-settings button[type=submit]").click()
    expect(page.locator('#training-load')).to_contain_text('/ 1')
    page.locator('#training-start').click()
    page.locator('#drill-skip').click()
    expect(page.locator('#drill-summary')).to_contain_text("完成 0 / 1")
    page.locator('#drill-errors').click()
    expect(page.locator('#training-category')).to_have_value("errors")
    page.locator('#training-category').select_option("favorites")
    expect(page.locator('#training-load')).to_contain_text("/ 1")
    print("Training: six specialist types, Stockfish hints, all exact depths, multiple solutions and defenses, daily, local history, favorite and wrong review")


def layout(page):
    measurements = page.evaluate("""() => {
        const board = document.querySelector('#board').getBoundingClientRect();
        const clips = Array.from(document.querySelectorAll('button:not(.square), select')).filter(el =>
          el.getClientRects().length && el.clientWidth && el.scrollWidth > el.clientWidth + 2);
        return [document.documentElement.scrollWidth, innerWidth, board.width, board.height,
          clips.map(el => el.textContent.trim().slice(0, 30))];
    }""")
    assert measurements[0] == measurements[1], measurements
    if measurements[2]:
        assert abs(measurements[2] - measurements[3]) < 1, measurements
    assert not measurements[4], measurements


def check_phone_spacing(page, width):
    gutters = page.locator(".board-frame").evaluate("""board => {
      const rect = board.getBoundingClientRect();
      return [rect.left, innerWidth - rect.right];
    }""")
    expected = 24 if width == 440 else 18
    assert all(abs(gutter - expected) < 1 for gutter in gutters), gutters
    undo = page.locator("#board-undo").bounding_box()
    board = page.locator(".board-frame").bounding_box()
    assert undo and abs(undo["width"] - board["width"]) < 1 and undo["height"] >= 44, (undo, board)
    assert 0 <= undo["y"] - board["y"] - board["height"] < 65, (undo, board)
    return gutters


def iphone_webkit(browser, url, errors):
    first, second = [browser.new_context(viewport={"width": 440, "height": 956},
                  device_scale_factor=3, is_mobile=True, has_touch=True) for _ in range(2)]
    page, guest = first.new_page(), second.new_page()
    for tab in (page, guest):
        tab.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(url)
    local(page, "engine")
    page.locator("#board-hint").tap()
    expect(page.locator("#board-hint-text")).to_contain_text("→", timeout=20000)
    layout(page)
    page.locator(".nav [data-page=training]").tap()
    page.locator("#training-category").select_option("mate1")
    page.locator("#training-start").tap()
    page.locator("#drill-hint").tap()
    expect(page.locator("#drill-explain")).to_be_visible()
    layout(page)
    local(page)
    click_move(page, "e2e4")
    layout(page)
    gutters = check_phone_spacing(page, 440)
    page.locator(".topbar").evaluate("element => element.scrollIntoView()")
    expect(page.locator("#board-undo")).to_be_in_viewport()
    page.screenshot(path=SCREENSHOTS / "iphone-17-pro-max-board.png", scale="css", animations="disabled")
    page.locator("#board-undo").tap()
    expect(page.locator("#board-dialog")).to_be_visible()
    page.screenshot(path=SCREENSHOTS / "iphone-17-pro-max-undo.png", scale="css", animations="disabled")
    page.locator("#board-dialog-cancel").tap()
    observe_piece(page, "e4", "wp")
    page.locator("#board-undo").tap()
    page.locator("#board-dialog-confirm").tap()
    observe_piece(page, "e2", "wp")
    for move in ("f2f3", "e7e5", "g2g4", "d8h4"):
        click_move(page, move)
    expect(page.locator("#room-title")).to_have_text("黑方获胜")
    expect(page.locator("#result-title")).to_have_text("黑方获胜")
    expect(page.locator("#result-undo")).to_be_in_viewport()
    page.screenshot(path=SCREENSHOTS / "iphone-17-pro-max-result.png", scale="css", animations="disabled")
    page.locator("#result-undo").tap()
    page.locator("#board-dialog-confirm").tap()
    observe_piece(page, "d8", "bq")
    click_move(page, "d8h4")
    close_result(page, "黑方获胜", "将杀")
    expect(page.locator("#board-undo")).to_be_enabled()
    page.set_viewport_size({"width": 440, "height": 800})
    page.evaluate("scrollTo(0, 0)")
    expect(page.locator("#board-rematch")).to_be_in_viewport()
    page.locator("#board-rematch").tap()
    expect(page.locator("#room-title")).to_have_text("同屏双人")
    observe_piece(page, "f2", "wp")

    page.locator(".nav [data-page=online]").click()
    page.locator("#create select[name=color]").select_option("w")
    page.locator("#create button[type=submit]").click()
    expect(page.locator("#room-title")).to_have_text("等待棋友")
    guest.goto(page.url)
    guest.locator("#take-seat button").click()
    expect(page.locator("#room-title")).to_have_text("对局进行中")
    expect(guest.locator("#room-description")).to_contain_text("你执黑方")
    click_move(page, "d2d4")
    observe_piece(page, "d4", "wp")
    observe_piece(guest, "d4", "wp")
    page.locator("#study-start").tap()
    guest.locator("#board-dialog-confirm").tap()
    expect(page.locator("#study-actions")).to_be_visible()
    page.locator("#mark-toggle").tap()
    page.locator("[data-square=e4]").tap()
    expect(guest.locator('.board-marks [data-squares="e4"] circle')).to_have_count(1)
    page.locator("#mark-toggle").tap()
    page.locator("#fullscreen").tap()
    expect(page.locator(".sidebar")).to_be_hidden()
    expect(page.locator("#fullscreen")).to_be_in_viewport()
    page.locator("#fullscreen").tap()
    expect(page.locator(".sidebar")).to_be_visible()
    layout(page)
    guest.locator("#study-resume").tap()
    expect(page.locator("#room-title")).to_have_text("对局进行中")
    page.locator("#board-undo").tap()
    page.locator("#board-dialog-confirm").tap()
    expect(guest.locator("#board-dialog")).to_be_visible()
    expect(guest.locator("#board-dialog-title")).to_contain_text("请求悔棋")
    guest.locator("#board-dialog-confirm").tap()
    observe_piece(page, "d2", "wp")
    room = page.url
    guest.once("dialog", lambda prompt: prompt.accept())
    guest.locator("[data-action=resign]").click()
    expect(page.locator("#room-title")).to_have_text("白方获胜")
    close_result(page, "白方获胜", "认输")
    close_result(guest, "白方获胜", "认输")
    page.evaluate("scrollTo(0, 0)")
    expect(page.locator("#board-rematch")).to_be_in_viewport()
    page.locator("#board-rematch").tap()
    expect(guest.locator("#board-dialog-title")).to_contain_text("邀请再来一局")
    guest.locator("#board-dialog-confirm").tap()
    expect(page.locator("#room-description")).to_contain_text("你执黑方")
    assert page.url == guest.url == room
    for context in (first, second):
        context.close()
    print("WebKit 440×956 @3x:", gutters, "side gutters, local and online touch undo and replay")


def visual(browser, url, errors):
    for width, height in ((1920, 1080), (1366, 768), (440, 956), (390, 844), (360, 800)):
        context = browser.new_context(viewport={"width": width, "height": height},
                                      is_mobile=width < 500, has_touch=width < 500,
                                      device_scale_factor=3 if width == 440 else 1, service_workers="block")
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(url)
        page.locator(".landing").wait_for()
        for theme in ("dark", "light"):
            page.locator("#settings-open").click()
            page.locator("#appearance").select_option(theme)
            page.locator("#preferences button.primary").click()
            layout(page)
            screenshot(page, f"01-home-{width}x{height}-{theme}.png")
            if width < 500:
                local(page)
                layout(page)
                check_phone_spacing(page, width)
                if width == 390 and theme == "dark":
                    session = context.new_cdp_session(page)
                    points = [page.locator(f'[data-square={square}]').bounding_box() for square in ("e2", "e4")]
                    start, end = [{"x": point["x"] + point["width"] / 2, "y": point["y"] + point["height"] / 2} for point in points]
                    session.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [start]})
                    session.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [end]})
                    session.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
                    observe_piece(page, "e4", "wp")
                screenshot(page, f"09-mobile-{width}x{height}-{theme}.png")
                page.locator(".nav [data-page=training]").click()
                expect(page.locator("#training-load")).to_contain_text("/ 90")
                layout(page)
                page.locator("#home").click()
        context.close()
    print("Visual: 1920×1080, 1366×768, 440×956, 390×844, 360×800, dark and light, no scroll or clipped controls, touch drag")


def plain_http_training(browser, address, errors):
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    page.on("pageerror", lambda error: errors.append(str(error)))
    modules = {}

    def capture_module(response):
        path = urlsplit(response.url)
        if path.path in ("/static/app.js", "/static/training.js", "/static/engine.js"):
            modules[path.path] = (path.query, response.headers.get("cache-control"))

    page.on("response", capture_module)
    # Use a non-loopback hostname so HTTP does not inherit localhost's secure-context exception.
    page.goto(f"http://{HTTP_TEST_HOST}:{urlsplit(address).port}/")
    assert page.evaluate("[isSecureContext, typeof crypto.randomUUID]") == [False, "undefined"]
    assert modules == {path: ("v=1.2.0", "no-cache")
                       for path in ("/static/app.js", "/static/training.js", "/static/engine.js")}

    for category in ("KQK", "KRK", "KRRK", "KQRK", "KBNK", "pawn", "mate1", "mate2", "mate3"):
        page.locator('.nav [data-page=training]').click()
        page.locator("#training-category").select_option(category)
        page.locator("#training-start").click()
        expect(page.locator("#training-drill")).to_be_visible()
        item = page.evaluate("JSON.parse(localStorage.getItem('quiet-chess.training-session')).run.item")
        assert category in (item["group"], item["type"]), (category, item["id"])

    bishops = next(item for item in data("endgames") if item["id"] == "kbbk-03")
    choose_drill(page, bishops)
    # Resume the reported position after Black's ...Ka1, preserving the real drill flow.
    page.add_init_script("""(() => {
        const key = 'quiet-chess.training-session';
        const saved = JSON.parse(localStorage.getItem(key));
        if (!saved || sessionStorage.getItem('bishops-fixture')) return;
        saved.run.fen = saved.state.fen = '8/8/8/5B2/8/1K2B3/8/1k6 b - - 53 27';
        saved.state.moves = ['b1a1'];
        localStorage.setItem(key, JSON.stringify(saved));
        sessionStorage.setItem('bishops-fixture', 'loaded');
    })()""")
    page.reload()
    observe_piece(page, "a1", "bk")
    click_move(page, "e3d4")
    observe_piece(page, "d4", "wb")
    expect(page.locator("#drill-result")).to_contain_text("练习完成")
    close_result(page, "白方获胜", "将杀")
    page.reload()
    expect(page.locator("#drill-result")).to_contain_text("练习完成")
    expect(page.locator("#result-dialog")).to_be_hidden()
    confirm_undo(page)
    expect(page.locator("#drill-result")).to_be_hidden()
    expect(page.locator("#drill-feedback")).to_have_text("已悔棋，轮到你走。")
    observe_piece(page, "e3", "wb")
    click_move(page, "e3d4")
    observe_piece(page, "d4", "wb")
    expect(page.locator("#drill-result")).to_contain_text("练习完成")
    close_result(page, "白方获胜", "将杀")
    book = page.evaluate("JSON.parse(localStorage.getItem('quiet-chess.training-progress'))")
    assert book[bishops["id"]]["attempts"] == book[bishops["id"]]["completed"] == 1

    page.locator("#home").click()
    page.locator('[data-page=daily]').click()
    page.locator('#training-start').click()
    expect(page.locator('#drill-title')).to_contain_text("一步杀")
    page.locator("#home").click()
    page.locator('.landing [data-page=editor]').click()
    page.locator("#editor-mode").select_option("save")
    page.locator("#editor-launch").click()
    expect(page.locator("#editor-error")).to_have_text("已保存个人残局。")
    page.locator('.nav [data-page=training]').click()
    page.locator("#training-category").select_option("personal")
    page.locator("#training-start").click()
    expect(page.locator("#drill-title")).to_have_text("自定义残局 1")
    context.close()
    print("Plain HTTP: versioned modules, all mate depths and endgame starts, KBBK Bd4# after refresh and undo, daily and personal drills")


def offline(browser, url, errors):
    context = browser.new_context()
    page = context.new_page()
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(url + "/static/manifest.webmanifest")
    page.evaluate("caches.open('quiet-chess-v1.1.10')")
    page.goto(url)
    page.wait_for_function("Boolean(navigator.serviceWorker.controller)", timeout=45000)
    assert page.evaluate("caches.keys()") == ["quiet-chess-v1.2.0"]
    context.set_offline(True)
    page.reload()
    page.locator('[data-page=daily]').click()
    expect(page.locator('#training-load')).to_contain_text('/ 8')
    page.locator('#training-start').click()
    expect(page.locator('#drill-title')).to_contain_text("一步杀")
    page.locator('#drill-hint').click()
    expect(page.locator('#drill-explain')).to_be_visible()
    local(page, "engine", side="b")
    expect(page.locator('#move-list button').first).to_be_visible(timeout=20000)
    page.locator('#board-hint').click()
    expect(page.locator('#board-hint-text')).to_contain_text("→", timeout=20000)
    context.close()
    print("Offline: installed versioned cache, daily drills, Stockfish WASM")


@contextmanager
def server(url):
    if url:
        yield url
        return
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    with TemporaryDirectory() as folder:
        env = {**os.environ, "CHESS_DB": str(Path(folder) / "browser.sqlite3")}
        process = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "app:app", "--host", "127.0.0.1", "--port", str(port), "--no-access-log"],
            cwd=ROOT, env=env,
        )
        try:
            for _ in range(100):
                if process.poll() is not None:
                    raise RuntimeError("The test server exited during startup.")
                try:
                    with urlopen(url + "/api/health", timeout=1):
                        break
                except OSError:
                    time.sleep(.1)
            else:
                raise RuntimeError("The test server did not become ready.")
            yield url
        finally:
            if process.poll() is None:
                process.terminate()
                process.wait(timeout=15)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", help="Existing test server. Default: launch one with a temporary database.")
    parser.add_argument("--browser-executable", default=os.environ.get("CHESS_BROWSER"))
    parser.add_argument("--iphone-webkit", action="store_true", help="Run the 440×956 mobile WebKit checks")
    args = parser.parse_args()
    SCREENSHOTS.mkdir(parents=True, exist_ok=True)
    errors = []
    with server(args.url) as address, sync_playwright() as playwright:
        if args.iphone_webkit:
            iphone_webkit(playwright.webkit.launch(), address, errors)
            assert not errors, errors
            return
        browser_args = [] if args.url else ["--no-proxy-server", f"--host-resolver-rules=MAP {HTTP_TEST_HOST} 127.0.0.1"]
        browser = playwright.chromium.launch(executable_path=args.browser_executable, args=browser_args)
        print("Chromium", browser.version)
        computer_defense(browser, address, errors)
        online(browser, address, errors)
        context = browser.new_context(viewport={"width": 1366, "height": 768}, service_workers="block")
        url = urlsplit(address)
        context.grant_permissions(["clipboard-read", "clipboard-write"], origin=f"{url.scheme}://{url.netloc}")
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(address)
        local_study(page)
        special_moves(page)
        computer_undo(page)
        local_handicap(page)
        editor(page)
        training(page)
        context.close()
        visual(browser, address, errors)
        offline(browser, address, errors)
        if not args.url:
            plain_http_training(browser, address, errors)
        assert not errors, errors
        print("Chromium UI acceptance passed.")


if __name__ == "__main__":
    main()
