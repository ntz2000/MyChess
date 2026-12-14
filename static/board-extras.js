const $ = selector => document.querySelector(selector);
let audio;

export function unlockAudio() {
  try {
    audio ||= new AudioContext();
    if (audio.state === "suspended") audio.resume().catch(() => {});
  } catch { /* Audio is optional. */ }
}

export function sound(move) {
  unlockAudio();
  if (!audio) return;
  const mate = move.san?.endsWith("#"), check = move.san?.endsWith("+");
  const notes = mate ? [523, 659, 784] : check ? [587, 784] : move.captured ? [310, 195] : [425];
  const duration = mate ? .32 : check ? .17 : .09;
  notes.forEach((frequency, index) => {
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    const start = audio.currentTime + index * (mate ? .11 : check ? .08 : .035);
    tone.type = mate || check ? "sine" : "triangle";
    tone.frequency.setValueAtTime(frequency, start);
    if (!mate && !check) tone.frequency.exponentialRampToValueAtTime(125, start + duration);
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(.11, start + .004);
    gain.gain.exponentialRampToValueAtTime(.0001, start + duration);
    tone.connect(gain).connect(audio.destination);
    tone.start(start);
    tone.stop(start + duration);
  });
}

let savedScroll = 0;
function setFocus(on) {
  if (on === document.body.classList.contains("focused")) return;
  if (on) savedScroll = window.scrollY;
  document.body.classList.toggle("focused", on);
  $("#fullscreen").textContent = on ? "退出全屏" : "全屏";
  $("#fullscreen").setAttribute("aria-pressed", on);
  window.scrollTo(0, on ? 0 : savedScroll);
}

export function exitFocus() {
  if (!document.body.classList.contains("focused")) return;
  setFocus(false);
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

$("#fullscreen").onclick = () => {
  if (document.body.classList.contains("focused")) return exitFocus();
  setFocus(true);
  // Mobile Safari and embedded browsers can use the in-page layout alone.
  if (document.fullscreenEnabled) document.documentElement.requestFullscreen().catch(() => {});
};
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement) setFocus(false);
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !$("dialog[open]")) exitFocus();
});

export class MarkTools {
  enabled = false;
  drag = null;

  constructor(host) {
    this.host = host;
    const board = $("#board");
    const squareAt = event => document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-square]")?.dataset.square;
    $("#mark-toggle").onclick = () => {
      this.enabled = !this.enabled;
      host.refresh();
    };
    $("#mark-clear").onclick = () => host.change("");
    board.oncontextmenu = event => { if (host.allowed()) event.preventDefault(); };
    board.addEventListener("pointerdown", event => {
      const from = squareAt(event);
      if (!from || !event.isPrimary || !host.allowed() || !(this.enabled || event.button === 2)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.drag = { id: event.pointerId, from, squares: from };
      board.setPointerCapture(event.pointerId);
      this.draw();
    }, true);
    board.addEventListener("pointermove", event => {
      if (event.pointerId !== this.drag?.id) return;
      const to = squareAt(event);
      const squares = this.drag.from + (to && to !== this.drag.from ? to : "");
      if (squares !== this.drag.squares) { this.drag.squares = squares; this.draw(); }
    });
    board.addEventListener("pointerup", event => {
      if (event.pointerId !== this.drag?.id) return;
      const from = this.drag.from, to = squareAt(event);
      this.drag = null;
      this.draw();
      if (to && host.allowed()) host.change(from === to ? from : from + to);
    });
    board.addEventListener("lostpointercapture", event => {
      if (event.pointerId === this.drag?.id) { this.drag = null; this.draw(); }
    });
    board.addEventListener("click", event => {
      if (!this.enabled || !host.allowed()) return;
      event.stopImmediatePropagation();
      if (!event.detail && event.target.dataset.square) host.change(event.target.dataset.square);
    }, true);
  }

  reset() {
    this.enabled = false;
    this.drag = null;
  }

  render() {
    const allowed = this.host.allowed();
    $("#mark-toggle").disabled = !allowed;
    $("#mark-clear").disabled = !allowed || !this.host.marks().length;
    $("#mark-toggle").setAttribute("aria-pressed", this.enabled);
    $("#mark-toggle").textContent = this.enabled ? "完成标记" : "画箭头";
    $("#mark-help").textContent = allowed ? "拖动画箭头，点格画圈" : "返回最新局面后标记";
    $("#board").classList.toggle("marking", this.enabled);
  }

  draw() {
    const marks = this.host.marks();
    this.host.draw(this.drag ? [...marks, { by: this.host.role(), squares: this.drag.squares }] : marks);
  }
}
