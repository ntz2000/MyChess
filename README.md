# 静棋 · MyChess V1.1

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

公网直连 HTTP 可以对弈。长期使用、配置讲棋或需要 PWA 安装时，可通过已有 HTTPS 反向代理转发到静棋。在环境文件中把 `CHESS_HOST` 设为 `127.0.0.1` 并重启。反向代理需要保留原始 Host，并为 `/ws/` 转发 WebSocket Upgrade。使用 HTTPS 或本机 localhost 时，可从浏览器菜单安装应用。首次打开并完成离线缓存后，单机练习、题库和 Stockfish 可离线运行。

## 下棋与复盘

- **好友联机**支持昵称、选色、邀请与观战、聊天、悔棋、提和、认输和换色再战。默认不限时。进行中可发送「交换黑白」请求，对方同意后双方以新颜色继续，棋盘随执棋方翻转，棋谱和计时按颜色延续。服务器统一判定走法、结果和棋钟。使用同一浏览器配置和原链接可以续局。
- **本地双人和电脑对弈**支持标准局面和自定义开局。Stockfish 17.1 在浏览器中运行，有四档难度。玩家落子后，电脑通常约 1.5 秒应手。人机对弈的「悔棋」在棋盘下方，刚结束的本机人机对局也可撤回到上次玩家落子前。本地双人可在同屏确认交换黑白。
- **棋盘**支持点击、触摸拖拽、键盘方向键导航、升变选择、翻转和五种配色。深浅色、音效和四档走棋动画都在右上角设置。标准走棋动画根据移动距离约为 285–356 毫秒，拖放时棋子从松手位置吸附，吃子在进攻棋子接近目标格时淡出。默认遵循系统的「减少动态效果」。需要单独为棋盘开启动画时，可在设置里取消勾选「跟随系统减少动态效果」，并选取动画速度。
- **历史棋谱**可回放、导出 PGN、查看 Stockfish 主变化和整局评估曲线。联机对局结束后可以共享复盘位置。个人联机成绩与浏览器身份绑定。

手机竖屏的棋盘两侧保留留白。「悔棋」在棋盘下方，点击后弹窗确认。好友收到悔棋请求时会看到「同意悔棋」和「拒绝」按钮。

## 让子开局

好友联机、本地双人和挑战电脑均可展开「让子开局」，选择白方或黑方，再点选要让掉的棋子。每个按钮对应一个初始格，可多选并查看棋盘预览。取消选中会放回棋子，撤掉角上的车也会撤销对应方向的易位权。联机房间在入座前向棋友显示让子内容。

## 自定义摆棋

1. 在首页或训练中心打开 **自定义棋局**。选择棋子后点目标格，也可以从工具栏拖入。选择「移动」后可以在棋盘内调动棋子。用「删除」「撤销」「重做」「清空」或「初始局面」调整。
2. 分别设置「先走方」和「我的执棋颜色」。例如先走方选黑方、执棋颜色选白方，开始人机后由电脑先走。高级设置提供易位权、过路兵目标格及两个回合计数。
3. 可直接编辑或复制实时生成的 FEN。粘贴已有 FEN 后点击「导入 FEN」。编辑过程可以暂时缺少王等棋子，启动时会检查规则并显示中文原因。
4. 选择同屏双人、挑战 Stockfish、自由分析、创建不限时联机房间或保存个人残局。保存的局面可在训练中心的「个人残局」打开。

## 训练中心

| 分类 | 题数 |
|---|---:|
| 一步杀 | 150 |
| 两步杀 | 150 |
| 三步杀 | 50 |
| 基础杀王 | 90 |
| 兵残局专项 | 40 |
| 合计 | 480 |

基础杀王包括单后、单车、双车、双象、后车及马象，每类 15 个不同局面，可换色练习。兵残局覆盖单兵、关键格、对王、升变、通路兵、边兵和基础车兵。每题标出获胜或守和目标。自由和教学模式可完整下完，挑战模式可选玩家步数上限。残局防守及推荐走法由浏览器里的 Stockfish 计算。

按主题、难度或原题颜色筛选。顺序练习从所选局面开始，随机练习在筛选范围内洗牌。将杀题接受所有满足步数目标的走法，题库在每次正确落子后选择已验证的防守。训练中的电脑和题库防守通常约 1.5 秒应手。可用棋盘下方的「悔棋」退回到你上一次落子之前。若对手已经应手，这两步会一起撤回。训练刚结束后也能悔棋继续。逐级提示从战术方向开始，然后标出棋子、目标格与箭头，最后显示一条完整变化和解析。合法但无法达到目标的走法可以立即重试。

**每日练习**默认选取 3 道一步杀、3 道两步杀、1 道三步杀和 1 道基础残局。同一天保留同一题单，可在该页调整题量和难度。首次正确率按每道题的首次完整尝试计算，完成且未提交偏离训练目标的合法着法计为首次正确。结果包含实际用时与提示次数。错题在一次无误完成后移出待复习列表。

训练会话、收藏、错题、连续练习天数及个人残局保存在当前站点的浏览器存储。刷新可接着训练，训练中心也有「继续上次训练」。保持相同的协议、域名、端口和浏览器配置，就能继续使用原身份及本机记录。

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

## 题库维护与验证

- `static/data/endgames.json` 保存原创残局。生成脚本从 Syzygy WDL（胜和负）表筛选局面。表库仅在开发验证时下载。
- `static/data/mate1.json`、`mate2.json`、`mate3.json` 来自 Lichess 开放题库。每条数据保留来源、FEN、颜色、难度、主题、中文提示、解析和完整解题树。
- `static/data/index.json` 是筛选和题单用的轻量索引。扩大题量或补入局面后，验证脚本可重建索引。修改离线资源时同步更新 `static/sw.js` 的缓存版本。

开发者可先从 Lichess 下载题库导出文件，再执行下面的命令。已有 V1.1 使用 2026-12-01 发布的导出快照。扩充时可使用 `--mate1`、`--mate2`、`--mate3` 指定题数，也可以复制现有题目的字段结构加入自编局面（使用独立 ID，`source` 设为 `original`）并通过验证。 [Lichess 开放数据库](https://database.lichess.org/#puzzles)

```bash
python -m pip install -r requirements.txt
python -m pip install zstandard
python tools/fetch_tablebases.py output/syzygy
python tools/generate_endgames.py output/syzygy
python tools/generate_puzzles.py lichess_db_puzzle.csv.zst
python -X utf8 tools/validate_puzzles.py output/syzygy --write-index
```

验证会检查 FEN、黑白方、重复或对称局面、所有合法答案和防守分支，以及严格步数和升变。残局额外验证双方颜色和胜和结果。仅检查现有题库时运行 `python -X utf8 tools/validate_puzzles.py output/syzygy`。来源和许可证见 [题库来源](static/data/SOURCES.md)。

## 自动化测试

前端使用原生 HTML、CSS 和 JavaScript。后端由单一 Uvicorn 进程运行 FastAPI、WebSocket、python-chess 和 SQLite。生产启动无需 Node.js。Linux 升级仍运行上方的 `sudo bash deploy-linux.sh`，保留 `/var/lib/quiet-chess` 和 `/etc/quiet-chess.env`。Windows 本机可用下面的命令在线备份 SQLite。

```powershell
.venv\Scripts\python.exe ops/db.py backup data/chess.sqlite3 quiet-chess-backup.sqlite3
```

浏览器中的训练记录和棋手身份属于站点数据，SQLite 备份只包含服务器棋局。迁移电脑时，请使用同一浏览器配置或迁移浏览器站点数据。

```bash
python -m unittest discover -s tests -v
python -m pip install playwright
python -m playwright install chromium
python tests/browser_acceptance.py
```

浏览器测试自动启动一个使用临时数据库的本地服务。也可通过 `--url` 指定专用测试服务，或用 `--browser-executable` 指定现有 Chromium。Ubuntu 可用 `python -m playwright install --with-deps chromium` 一并安装系统依赖。截图存入 `output/playwright/`。详细结果见 [V1.1 验收报告](docs/验收报告.md)。

如需复测 iPhone 17 Pro Max 的 440×956 竖屏布局和触屏弹窗，可另安装 WebKit 并运行定向验收。 [机型视口参考](https://www.webmobilefirst.com/devices/apple-iphone-17-pro-max-2025/)

~~~bash
python -m playwright install webkit
python tests/browser_acceptance.py --iphone-webkit
~~~

棋子使用 [静棋原创 SVG](static/pieces/LICENSE.md)。规则库和 Stockfish 的许可随 `static/vendor` 和 `static/stockfish` 分发。Stockfish 来自 [Stockfish.js 17.1 上游源码](https://github.com/nmrugg/stockfish.js/tree/602fd7e1a571a2be71f242942db90483731f2a1f)。
