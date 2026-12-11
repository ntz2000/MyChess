const workerPath = "/static/stockfish/stockfish-17.1-lite-single-03e3232.js";

export class Engine {
  worker = null;
  request = null;
  ready = null;

  async open() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      try {
        this.worker = new Worker(workerPath);
      } catch (error) {
        reject(error);
        return;
      }
      const timeout = setTimeout(() => this.fail(new Error("Stockfish 启动超时。")), 18000);
      this.startup = {
        resolve: () => { clearTimeout(timeout); this.startup = null; resolve(); },
        reject: error => { clearTimeout(timeout); this.startup = null; reject(error); },
      };
      this.worker.onmessage = event => this.onLine(String(event.data).trim());
      this.worker.onerror = () => this.fail(new Error("无法加载 Stockfish，请检查引擎是否已安装。"));
      this.worker.postMessage("uci");
    });
    return this.ready;
  }

  onLine(line) {
    if (line === "uciok") {
      this.worker.postMessage("isready");
    } else if (line === "readyok") {
      this.startup?.resolve();
    }
    const req = this.request;
    if (!req) return;
    if (line.startsWith("info ") && !/\b(upperbound|lowerbound)\b/.test(line)) {
      const score = line.match(/\bscore (cp|mate) (-?\d+)/);
      const pv = line.match(/\bpv (.+)$/);
      const depth = line.match(/\bdepth (\d+)/);
      if (score && pv) req.info = {
        unit: score[1], score: Number(score[2]) * req.sign, pv: pv[1].split(" "), depth: Number(depth?.[1] ?? 0),
      };
    } else if (line.startsWith("bestmove ")) {
      clearTimeout(req.timeout);
      this.request = null;
      req.resolve({ ...req.info, best: line.split(/\s+/)[1] });
    }
  }

  async search(fen, { level = 20, depth = 12, ms = 0, position = "" } = {}) {
    await this.open();
    if (this.request) throw new Error("Stockfish 正在计算。");
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => this.fail(new Error("Stockfish 计算超时。")), 20000);
      this.request = { timeout, resolve, reject, info: null, sign: fen.split(" ")[1] === "b" ? -1 : 1 };
      this.worker.postMessage("setoption name Skill Level value " + level);
      this.worker.postMessage("position fen " + (position || fen));
      this.worker.postMessage(ms ? "go movetime " + ms : "go depth " + depth);
    });
  }

  fail(error) {
    this.startup?.reject(error);
    if (this.request) {
      clearTimeout(this.request.timeout);
      this.request.reject(error);
    }
    this.worker?.terminate();
    this.worker = this.ready = this.request = null;
  }

  close() {
    this.fail(new Error("计算已取消。"));
  }
}
