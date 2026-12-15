# 静棋 · MyChess V1.2

静棋是一个浏览器双人国际象棋应用。房主创建房间后，把邀请链接或七位房间码发给棋友即可开始。房间默认不限时，支持每方 1–180 分钟、每步加 0–120 秒，以及自定义 FEN 开局。

## V1.2 使用指南

- **自动复盘**　人机、同屏双人和好友对局结束后，Stockfish 默认在浏览器后台分析整局。关掉结果弹窗，点击「查看复盘」或「分析」查看进度、走势和每手建议。点击一行可回到落子前。可停止本次计算，或在设置中关闭自动复盘。历史棋谱可手动启动复盘。
- **从此处挑战电脑**　在已结束的对局或历史棋谱中选中某一手，点「从此处挑战电脑」，选择执棋颜色和难度。若当前已将杀、逼和或子力不足，程序会先退回一手。新对局从该 FEN 开始，保留走棋方、易位权等字段。之前的重复局面次数不会带入，原棋谱保持不变。
- **收藏局面**　在棋盘下方点击「收藏局面」立即保存，再点「已收藏」可以命名。从「历史棋谱 → 收藏局面」打开，可挑战电脑、送入摆棋编辑器或删除。收藏只保存在本机浏览器，训练题的收藏仍在训练中心。
- **共同标记**　进入双人局中分析，点「画箭头」后拖动可画箭头，点格可画圈。重复操作取消同一标记，点「完成标记」恢复走棋。鼠标也可直接用右键拖动。联机时白方用蓝色、黑方用橙色，观战者可以看。切换试走局面或恢复实战时清除标记。
- **全屏**　点击棋盘下方「全屏」收起导航和侧栏，保留双方棋钟、棋盘与常用操作。再次点击或按 Esc 可退出。浏览器限制原生全屏时使用页内专注布局。
- **音效**　在设置中开启「走棋音效」。普通落子、吃子、将军和将杀分别使用不同音调。将杀和将军优先于吃子音效。
- **逼和预警**　在以获胜为目标的残局教学中，落子前检查是否会直接逼和。点「换一步」保留原局面，点「仍然走这步」则按规则判和。自由练习、挑战和实战不提前提醒。
- **随机生成残局**　在训练中心选「基础杀王」或六类杀王专项之一，设置题量、方式和执棋颜色后点「随机生成新残局」。每组现场生成新局面，支持刷新续练、收藏和错题重练。原有「随机练习」仍用于打乱固定题库顺序。

复盘中的「最佳」按引擎首选着法标注。「漏杀」表示走前看到了己方强制杀，走后搜索未再找到该杀法且实际走法与首选不同。评估按走棋方视角下降 0.75、1.2、2 兵时分别标为欠佳、失误、严重失误。快速复盘是限时搜索估计，可用「分析当前局面」复核。

首次使用人机、提示或复盘时，浏览器需要下载约 7 MB 的 Stockfish 引擎。慢速网络下棋盘下方会显示加载提示，最多等待 120 秒。引擎文件按版本缓存，支持后续复用。训练记录、局面收藏和浏览器身份按站点保存，直接更换 IP 访问会使用新的本机存储。

## Windows 先试一局

1. 准备 Python 3.10 或更新版本，将 ZIP 完整解压。
2. 双击 `start-windows.bat`。第一次启动会自动安装 Python 依赖。
3. 打开 [本机静棋](http://127.0.0.1:8888)。单机练习可以同屏双人，也可以挑战 Stockfish。
4. 测试两人联机时，用另一个浏览器配置或无痕窗口打开邀请链接。每个浏览器配置对应一个身份。

## 阿里云更新与运行

默认监听 `0.0.0.0:8888`。在服务器上访问 `http://127.0.0.1:8888`，在手机或电脑上访问 `http://服务器公网IP:8888`。网页、API 与 WebSocket 共用此端口。

在阿里云放行入方向 TCP **8888**。ECS 使用安全组，轻量应用服务器使用实例防火墙。如果系统启用了防火墙，在该处也放行同一个端口。 [ECS 安全组](https://help.aliyun.com/zh/ecs/user-guide/start-using-security-groups) · [轻量应用服务器防火墙](https://help.aliyun.com/zh/simple-application-server/user-guide/manage-the-firewall-of-a-server)

### 已经通过 start.sh 后台运行

在 SSH 中进入原来的 MyChess Git 目录并拉取更新。继续使用原目录中的数据库和 `.env`。

~~~bash
cd /你的/MyChess目录
git pull --ff-only origin master
pgrep -af 'uvicorn app:app'
~~~

从列表中找出原来静棋进程的 PID。服务器有多个 Uvicorn 服务时，可用 `readlink -f /proc/PID/cwd` 核对它是否来自 MyChess 目录。将下方的 `12345` 换成已确认的 PID，停止旧进程，再从同一目录启动新版。

~~~bash
kill 12345
CHESS_HOST=0.0.0.0 CHESS_PORT=8888 nohup bash start.sh > mychess.log 2>&1 < /dev/null &
echo $! > mychess.pid
~~~

等启动完成后检查日志和健康接口。

~~~bash
tail -n 40 mychess.log
curl -fsS http://127.0.0.1:8888/api/health
~~~

健康接口会返回 `{"ok":true}`。`start.sh` 会准备 Python 虚拟环境、按需安装依赖并运行 Uvicorn。`nohup` 让进程在退出 SSH 后继续运行。需要换监听地址或端口时，可在运行命令前指定 `CHESS_HOST` 或 `CHESS_PORT`。

### deploy-linux.sh 与 systemd

`sudo bash deploy-linux.sh` 适用于希望随系统启动的部署。它把程序安装到 `/opt/quiet-chess`，准备独立的虚拟环境，注册并启动 `quiet-chess.service`，并配置异常退出后自动重启。该服务使用 `/var/lib/quiet-chess/chess.sqlite3`，环境文件为 `/etc/quiet-chess.env`。脚本只在首次安装时创建环境文件。已有 systemd 部署升级后，旧环境文件中的 `CHESS_PORT` 仍生效，可以把它更新为 `8888`。

已使用 systemd 的实例可以从更新后的 Git 目录运行 `sudo bash deploy-linux.sh` 并检查状态。

~~~bash
sudo systemctl status quiet-chess
sudo journalctl -u quiet-chess -n 80 --no-pager
~~~

### 端口切换与 HTTPS

公网直连地址从 `:8765` 切到 `:8888` 后，浏览器会把它当作新的站点来源。服务器 SQLite 里的房间和历史仍在原文件中，浏览器原来的棋手身份和本机训练记录仍属于旧地址。旧房间邀请链接的端口可改为 `8888`。 [浏览器同源规则](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy)

如果已经使用固定的 HTTPS 域名，保持浏览器访问地址一致，并将反向代理的上游端口改为 `8888`。反向代理需要保留原始 Host，并为 `/ws/` 转发 WebSocket Upgrade。HTTPS 或本机 localhost 支持安装为 PWA。首次打开并完成缓存后，单机练习、题库和 Stockfish 可离线运行。

## 下棋与复盘

- **好友联机**支持昵称、选色、邀请与观战、聊天、悔棋、提和、认输和换色再战。默认不限时。进行中可发送「交换黑白」请求，对方同意后双方以新颜色继续，棋盘随执棋方翻转，棋谱和计时按颜色延续。服务器统一判定走法、结果和棋钟。使用同一浏览器配置和原链接可以续局。终局后棋盘下方的「再来一局」会向棋友发出邀请，对方同意后留在原房间换色开局。
- **本地双人和电脑对弈**支持标准局面和自定义开局。Stockfish 17.1 在浏览器中运行，有四档难度。玩家落子后，电脑通常约 1.5 秒应手。人机对弈的「悔棋」在棋盘下方，刚结束的本机人机对局也可撤回到上次玩家落子前。本地双人可在同屏确认交换黑白。本地双人和人机终局后，点棋盘下方的「再来一局」即可按原开局设置重开。
- **棋盘**支持点击、触摸拖拽、键盘方向键导航、升变选择、翻转和五种配色。深浅色、音效和四档走棋动画都在右上角设置。标准走棋动画根据移动距离约为 285–356 毫秒，拖放时棋子从松手位置吸附，吃子在进攻棋子接近目标格时淡出。默认遵循系统的「减少动态效果」。需要单独为棋盘开启动画时，可在设置里取消勾选「跟随系统减少动态效果」，并选取动画速度。
- **历史棋谱**可回放、导出 PGN、查看 Stockfish 主变化和整局评估曲线。联机对局结束后可以共享复盘位置。个人联机成绩与浏览器身份绑定。

手机竖屏的棋盘两侧保留留白。「悔棋」在棋盘下方，点击后弹窗确认。好友收到悔棋请求时会看到「同意悔棋」和「拒绝」按钮。

### 单机与练习提示

**终局与悔棋**　分出胜负或和棋时会弹窗显示结果和原因。可以直接点「悔棋」，也可以点「关闭」或按 Esc 看终局，再用棋盘下方的「悔棋」。刷新已结束的对局或查看历史棋谱时不会重复弹窗。跳过题目、主动结束练习和局中分析试走不会触发胜负弹窗。

- 同屏双人撤回上一手。人机与练习退回到你上一次落子前，电脑已走的应手一起撤回。练习成绩随之回退，再次完成只计一次。
- 好友联机需要对方同意。双方同意后撤回上一手，恢复原棋钟并继续本局，旧的终局记录随之撤销，重新结束后保存新版棋谱。拒绝或撤回请求会保留原结果。观战者和没有可撤回着法的棋手看不到终局悔棋按钮。
- 和棋原因也会留在棋盘下方。如果轮到一方走棋，王没有被将军，但这一方没有任何合法走法，就会判为逼和。新对局申诉和棋时会区分三次重复局面和五十回合规则。

电脑只有一种合法应手时会直接选取该着法。引擎搜索超时或返回无效着法时会自动重试一次，仍未成功时可以在棋盘下方点「重试电脑」。

挑战电脑时，轮到你走棋就能点棋盘下方「悔棋」旁的「提示」。Stockfish 在浏览器中计算建议走法，箭头标出起点和落点，下方文字给出棋子、坐标和棋谱记号。再点「收起提示」可隐藏建议。走棋、悔棋或进入回放时会自动收起。

残局和每日练习在同一位置提供分级提示。依次点击可查看思路、标出棋子、显示走法箭头、查看完整变化与解析。好友联机和同屏双人可通过下方的局中分析功能一起试走。

### 双人局中分析

好友对弈时，在棋盘下方或「分析」页点「邀请分析」。对方同意后棋钟暂停，双方可以试走黑白两方，观战者也能看到试走。收到答复前棋钟继续运行，任一方落子会取消本次邀请。同屏双人可直接点「局中分析」。

进入分析后，Stockfish 在浏览器里自动计算，棋盘箭头标出建议走法。「退一步」撤回试走，也可以在棋谱里选中更早的局面，试走另一条路线。「重置试走」回到暂停时的局面，继续留在分析中。任一方点「继续对局」即可结束分析，恢复原棋谱、轮走方和棋钟。试走中的将杀只在分析棋盘上显示，下载 PGN 始终导出实战着法。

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

通过 `start.sh` 运行时从原 Git 目录更新，默认数据库为 `data/chess.sqlite3`。通过 systemd 运行时，从更新后的源码目录运行 `sudo bash deploy-linux.sh`。可用 SQLite 备份工具保存正在使用的数据库。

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
python tools/verify_random_endgames.py output/syzygy
```

验证会检查 FEN、黑白方、重复或对称局面、所有合法答案和防守分支，以及严格步数和升变。残局额外验证双方颜色和胜和结果。仅检查现有题库时运行 `python -X utf8 tools/validate_puzzles.py output/syzygy`。来源和许可证见 [题库来源](static/data/SOURCES.md)。

随机生成器和穷举脚本使用相同限制。攻方先走，守方只有王且没有被将军，攻方所有棋子与守方王至少相距两格（按王走法计）。双象分居异色格，马象中的马从 c3 至 f6 的中央 16 格起步。验证器利用棋盘对称性和换色检查所有候选局面的 Syzygy 胜和负值。浏览器再排除直接一步杀、终局和重复题。表库仅供开发验证，部署时无需安装。

## 自动化测试

前端使用原生 HTML、CSS 和 JavaScript。后端由单一 Uvicorn 进程运行 FastAPI、WebSocket、python-chess 和 SQLite。生产启动无需 Node.js。Linux 可按上方流程选用 `start.sh` 或 systemd。Windows 本机可用下面的命令在线备份 SQLite。

```powershell
.venv\Scripts\python.exe ops/db.py backup data/chess.sqlite3 quiet-chess-backup.sqlite3
```

浏览器中的训练记录和棋手身份属于站点数据，SQLite 备份只包含服务器棋局。迁移电脑时，请使用同一浏览器配置或迁移浏览器站点数据。

```bash
python -m unittest discover -s tests -v
python -m pip install playwright
python -m playwright install chromium
python tests/browser_acceptance.py
python tests/browser_features.py
```

浏览器测试自动启动一个使用临时数据库的本地服务。也可通过 `--url` 指定专用测试服务，或用 `--browser-executable` 指定现有 Chromium。Ubuntu 可用 `python -m playwright install --with-deps chromium` 一并安装系统依赖。截图存入 `output/playwright/`。详细结果见 [V1.1 验收报告](docs/验收报告.md)。

如需复测 iPhone 17 Pro Max 的 440×956 竖屏布局和触屏弹窗，可另安装 WebKit 并运行定向验收。 [机型视口参考](https://www.webmobilefirst.com/devices/apple-iphone-17-pro-max-2025/)

~~~bash
python -m playwright install webkit
python tests/browser_acceptance.py --iphone-webkit
~~~

棋子使用 [静棋原创 SVG](static/pieces/LICENSE.md)。规则库和 Stockfish 的许可随 `static/vendor` 和 `static/stockfish` 分发。Stockfish 来自 [Stockfish.js 17.1 上游源码](https://github.com/nmrugg/stockfish.js/tree/602fd7e1a571a2be71f242942db90483731f2a1f)。
