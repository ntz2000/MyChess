const workerPath = "/static/stockfish/stockfish-17.1-lite-single-03e3232.js";

export class Engine {
  worker = null;
  request = null;
  ready = null;
  draining = null;
  generation = 0;

  constructor(onLoad = () => {}) {
    this.onLoad = onLoad;
  }

  async open() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      try {
        this.worker = new Worker(workerPath);
      } catch (error) {
        reject(error);
        return;
      }
      // Downloading the 7 MB WASM over a slow connection can take longer
      // than searching a position. Only the startup deadline includes it.
      const timeout = setTimeout(() => this.fail(new Error("Stockfish 加载超时，请检查网络后重试。")), 120000);
      const slow = setTimeout(() => this.onLoad(this, true), 1600);
      const finish = () => {
        clearTimeout(timeout);
        clearTimeout(slow);
        this.startup = null;
        this.onLoad(this, false);
      };
      this.startup = {
        resolve: () => { finish(); resolve(); },
        reject: error => { finish(); reject(error); },
      };
      this.worker.onmessage = event => this.onLine(String(event.data).trim());
      this.worker.onerror = () => this.fail(new Error("无法加载 Stockfish，请检查引擎是否已安装。"));
      this.worker.postMessage("uci");
    });
    const startup = this.ready;
    try { return await startup; }
    catch (error) {
      if (startup === this.ready) this.fail(error);
      throw error;
    }
  }

  onLine(line) {
    if (line === "uciok") {
      this.worker.postMessage("isready");
    } else if (line === "readyok") {
      this.startup?.resolve();
    }
    if (this.draining && line.startsWith("bestmove ")) {
      this.draining.done();
      return;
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

  async search(fen, { level = 20, depth = 12, ms = 0, position = "", timeoutMs = 20000 } = {}) {
    const generation = this.generation;
    await this.open();
    while (this.draining) await this.draining.promise;
    if (generation !== this.generation || !this.worker) throw new Error("计算已取消。");
    if (this.request) throw new Error("Stockfish 正在计算。");
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => this.fail(new Error("Stockfish 计算超时。")), timeoutMs);
      this.request = { timeout, resolve, reject, info: null, sign: fen.split(" ")[1] === "b" ? -1 : 1 };
      this.worker.postMessage("setoption name Skill Level value " + level);
      this.worker.postMessage("position fen " + (position || fen));
      this.worker.postMessage(ms ? "go movetime " + ms : "go depth " + depth);
    });
  }

  fail(error) {
    this.generation++;
    this.draining?.done();
    this.startup?.reject(error);
    if (this.request) {
      clearTimeout(this.request.timeout);
      this.request.reject(error);
    }
    if (this.worker) {
      this.worker.onmessage = this.worker.onerror = null;
      this.worker.terminate();
    }
    this.worker = this.ready = this.request = null;
  }

  cancel() {
    const error = new Error("计算已取消。");
    if (this.startup) { this.fail(error); return; }
    this.generation++;
    if (!this.request) return;
    const request = this.request;
    clearTimeout(request.timeout);
    this.request = null;
    request.reject(error);
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    const timeout = setTimeout(() => this.fail(error), 2000);
    this.draining = {
      promise,
      done: () => {
        clearTimeout(timeout);
        this.draining = null;
        resolve();
      },
    };
    this.worker.postMessage("stop");
  }
}
