# 静棋 · 国际象棋

静棋是一个浏览器双人国际象棋应用。房主创建房间后，把邀请链接或七位房间码发给棋友即可开始。房间默认不限时，支持每方 1–180 分钟、每步加 0–120 秒，以及自定义 FEN 开局。

## Windows 先试一局

1. 准备 Python 3.10 或更新版本，将 ZIP 完整解压。
2. 双击 `start-windows.bat`。第一次启动会自动安装 Python 依赖。
3. 打开 [本机静棋](http://127.0.0.1:8765)。单机练习可以同屏双人，也可以挑战 Stockfish。
4. 测试两人联机时，用另一个浏览器配置或无痕窗口打开邀请链接。每个浏览器配置对应一个身份。

## 部署到阿里云 Linux

使用带 systemd 的 Linux 和 Python 3.10+。如果 Ubuntu 或 Debian 缺少 venv，可运行 `sudo apt install python3-venv unzip`。

1. 把 ZIP 上传到服务器并完整解压，在 SSH 里进入 `quiet-chess` 目录。
2. 执行：

   ```bash
   sudo bash deploy-linux.sh
   ```

3. 在阿里云控制台放行入方向 TCP **8765**。ECS 使用安全组，轻量应用服务器使用实例防火墙。如果服务器还开了系统防火墙，也需要放行同一端口。来源地址可以限制为两位棋手的网络出口 IP。 [ECS 安全组](https://help.aliyun.com/zh/ecs/user-guide/start-using-security-groups) · [轻量应用服务器防火墙](https://help.aliyun.com/zh/simple-application-server/user-guide/manage-the-firewall-of-a-server)
4. 两个人都可以访问 `http://服务器公网IP:8765`。房主创建房间，棋友打开邀请链接并点击入座。游戏网页、API 和 WebSocket 共用同一端口。

服务名为 `quiet-chess.service`，安装目录为 `/opt/quiet-chess`，会随系统启动。状态与日志：

```bash
sudo systemctl status quiet-chess
sudo journalctl -u quiet-chess -n 80 --no-pager
```

需要修改端口时，在 `/etc/quiet-chess.env` 修改 `CHESS_PORT`，重启并同步更新防火墙规则。在 Linux 本机临时运行，可使用 `bash start.sh`。该脚本默认监听 `127.0.0.1:8765`，关闭终端即关闭服务。

### HTTPS 与安装为应用

公网直连 HTTP 可以对弈。长期使用、配置讲棋或需要 PWA 安装时，可通过已有 HTTPS 反向代理转发到静棋。在环境文件中把 `CHESS_HOST` 设为 `127.0.0.1` 并重启。反向代理需要保留原始 Host，并为 `/ws/` 转发 WebSocket Upgrade。使用 HTTPS 或本机 localhost 时，可从浏览器菜单安装应用。首次打开完成缓存后，单机练习和 Stockfish 可离线运行。

## 下棋和复盘

- **联机**。昵称、选色、邀请及观战链接、聊天、悔棋和提和请求、认输、换色再战。服务器统一判定走法、结果和棋钟。关掉浏览器后，使用同一个浏览器配置和原链接可续局。限时对局离线期间继续计时。
- **棋盘**。点击棋子再点格子，桌面端也可拖动。支持合法落点、高亮上一步和将军提示、升变、翻转、三种棋盘配色、深浅色和音效。键盘方向键可在棋盘格之间移动焦点。
- **练习**。同屏双人、四档 Stockfish、五个残局、FEN 开局和本机续练。Stockfish 在浏览器内运行。
- **复盘**。对局记录、按浏览器身份统计胜和负、PGN 导出、Stockfish 主变化、整局评估曲线和基于估分变化的失误提示。复盘位置可在赛后共享，其他参与者可以开启跟随。
- **身份与存档**。棋手席位和个人联机棋谱按浏览器身份保存。清除该站点的浏览器数据、换浏览器配置或更换访问域名和端口后，会获得新的身份。局面仍保存在服务器，可用链接观战。

### 可选 AI 讲棋

配置一个支持 OpenAI 兼容 `/chat/completions` 的模型。Linux 服务编辑 `/etc/quiet-chess.env`，本机启动在项目目录新建 `.env`。模板见 `ops/service.env.example`。

```dotenv
CHESS_LLM_BASE_URL=https://api.openai.com/v1
CHESS_LLM_MODEL=模型名称
CHESS_LLM_API_KEY=服务端密钥
CHESS_LLM_ACCESS_CODE=自己设置的访问码
```

Linux 服务改完后执行 `sudo systemctl restart quiet-chess`，本机服务关闭后重新运行。在棋谱的分析页先计算当前局面，然后输入访问码，即可将 FEN 与 Stockfish 主变化发送给模型，获得中文讲解。访问码使用可直接输入的英文或数字。密钥留在服务端。

## 更新、备份和恢复

再次解压新版并运行 `sudo bash deploy-linux.sh` 即可更新程序，数据库和环境文件位于独立路径。升级前可创建 SQLite 在线备份：

```bash
sudo python3 /opt/quiet-chess/ops/db.py backup \
  /var/lib/quiet-chess/chess.sqlite3 ./quiet-chess-backup.sqlite3
```

恢复前停止服务。恢复脚本会保留一份原数据库，文件名带 `.before-restore.sqlite3`。如果该文件已存在，先将旧快照移到其他位置。

```bash
sudo systemctl stop quiet-chess
sudo python3 /opt/quiet-chess/ops/db.py restore \
  /var/lib/quiet-chess/chess.sqlite3 ./quiet-chess-backup.sqlite3
sudo systemctl start quiet-chess
```

本机启动的数据文件默认为 `data/chess.sqlite3`，可用同一脚本进行备份恢复。SQLite WAL 数据通过 SQLite 备份 API 读取。

## 源码和测试

前端是原生 HTML、CSS 和 JavaScript。后端使用 FastAPI、WebSocket、python-chess 和 SQLite，由一个 Uvicorn 进程提供服务。运行包已包括前端规则库、棋子字体及 Stockfish 17.1 Lite WASM。

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m unittest discover -s tests -v
```

第三方组件及许可证见 `static/vendor`、`static/stockfish` 及 Python 包元数据。Stockfish 二进制来自 npm 的 `stockfish@17.1.0`，对应的 [上游源码和构建脚本](https://github.com/nmrugg/stockfish.js/tree/602fd7e1a571a2be71f242942db90483731f2a1f) 和 [发布包](https://registry.npmjs.org/stockfish/-/stockfish-17.1.0.tgz) 可从上游获取。
