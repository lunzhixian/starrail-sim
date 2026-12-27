# 崩坏：星穹铁道 战斗模拟器（非官方）

一个可离线运行的回合制战斗模拟器：内置 96 名角色、11 种敌人、25 张光锥、64 套遗器（34 套外圈 + 30 套位面饰品），提供 **Android APK**、**浏览器版**、**单文件命令行版（Windows exe / Linux）** 与 **Python 命令行版**，支持自定义 JSON 数据与强化学习策略训练。

> 非官方项目，与米哈游 / HoYoverse 无关。角色基础数据来自 BWIKI，配装与毕业面板参考法拉拉《星穹铁道角色养成推荐（正式版）》，仅用于学习与研究。

## 功能特性

- **图形界面**：配队设置（4 槽位、可搜索选角、8 套预设、敌人参数覆盖、星魂、自定义 JSON、遗器与面板编辑）
- **亲自体验**：手动选择普攻 / 战技 / 终结技，行动条、血条、韧性条、能量条、弱点与负面状态实时显示，支持自动托管与暂停
- **一键模拟**：总伤害、击破伤害、行动时间轴、角色统计表、机制协同分析、战斗日志与纯文本战报
- **战斗引擎**：伤害乘区（增伤、双暴、防御、抗性、易伤、减伤、超击破）、动态天赋增幅、DoT、击破与韧性、行动值推条 / 拉条、战技点循环
- **遗器与协同**：64 套遗器（4 件套 / 2+2 散搭 / 位面饰品 2 件套）、主词条与副词条预算、套装条件效果（`conditional`）与行迹加成（`trace_stats`）、7 类机制协同识别
- **数据核实**：96 名角色白板与行迹按 BWIKI 核对；92 名角色的默认遗器配装与毕业面板按法拉拉攻略核实，4 名未收录角色使用默认配装；4.8 联动新角色艾莲 / 耀嘉音已补齐
- **多端一致**：APK / 网页 / Windows exe / Linux 二进制共用同一份 JS 引擎与数据，Python 版 `sim.py` 与之一致（已做 96 角色 + 随机阵容回归）
- **并行批量**：命令行 `--repeat N` / `--batch FILE` 配合 `--jobs N` 并行跑多场（Python 多进程、单文件版多 goroutine + 多 goja Runtime）；App / 网页的「批量多线程」页用 Web Worker 线程池并行，适合蒙特卡洛、多配装 / 多阵容扫描
- **强化学习环境**：`gym_env.py` 提供 Gymnasium 风格接口（每步 = 一名角色的一次行动决策），`train.py` 支持行为克隆 + REINFORCE 微调；默认以 `--explore 0.3` 做 ε 探索，每局随机变招后再更新策略
- **训练策略（App / 网页）**：内置「训练策略」页，纯 JS 实现 40→64→64→3 策略网络与 BC + REINFORCE 训练；每局按「探索率」随机换手法（BC 预热带覆盖探索，RL 用 ε-greedy 采样并对 ε 平滑策略求梯度），评估与策略战报使用确定性策略；多 Web Worker 并行采样；支持暂停 / 继续 / 停止、草稿自动保存、模型保存到本机存储、断点续训、评估对比（基线 vs 策略）、策略战报与 JSON 导入导出
- **自定义数据**：任何角色、技能、敌人、遗器字段都可通过 JSON 覆盖，示例见 `custom_example.json`

## 快速开始

### Android APK（v1.2.3）

下载 [`dist/starrail-sim.apk`](dist/starrail-sim.apk)（或到 [Releases](https://github.com/lunzhixian/starrail-sim/releases) 下载）并安装：Android 7.0+（minSdk 24，targetSdk 34），约 137 KB，完全离线，无网络权限。

### Windows 命令行版（exe）

到 [Releases](https://github.com/lunzhixian/starrail-sim/releases/latest) 下载 `starrail-sim-windows-x64.exe`（约 9.1 MB，单文件，已内嵌数据与引擎，**无需安装 Python**）。双击可直接查看帮助；在 cmd / PowerShell 中运行：

```bat
starrail-sim-windows-x64.exe "流萤, 忘归人, 阮·梅, 灵砂"
starrail-sim-windows-x64.exe "黄泉, 椒丘, 佩拉, 加拉赫" --enemy "砂金" --cycles 6
starrail-sim-windows-x64.exe --list char
```

Linux 单文件版见 Release 附件 `starrail-sim-linux-x64`（`chmod +x` 后直接运行）。

### 浏览器

直接用浏览器打开 [`app/assets/index.html`](app/assets/index.html)，或在项目根目录执行：

```bash
python3 -m http.server 8080
# 访问 http://localhost:8080/app/assets/index.html
```

### Python 命令行版

```bash
python3 sim.py "流萤, 忘归人, 阮·梅, 灵砂"
python3 sim.py "黄泉, 椒丘, 佩拉, 加拉赫" --enemy "砂金" --cycles 6
python3 sim.py "希儿, 布洛妮娅, 停云, 白露" --log full --eidolon 希儿=6 布洛妮娅=1
python3 sim.py "希儿, 花火, 黄泉, 卡芙卡" --lc 希儿=于夜色中 --json
python3 sim.py --list char        # 96 名角色（含核实状态）
python3 sim.py --list relic       # 64 套遗器 / 位面饰品
python3 sim.py --version

# 并行批量：同配置重复 1000 场（seed 依次 +1）/ 跑批量任务文件
python3 sim.py "流萤, 忘归人, 阮·梅, 灵砂" --repeat 1000 --jobs 4
python3 sim.py --batch batch_example.jsonl --jobs 4
```

`sim.py` 零第三方依赖，需要 Python 3.9+；单文件 exe / Linux 版的参数与它一致（`--policy` 除外）。完整参数见 `--help`。

常用参数速查（两种命令行版通用）：

| 参数 | 说明 |
|---|---|
| `--enemy 名字` | 敌人（默认标准靶子，可用逗号指定多个） |
| `--cycles N` | 最大轮次（默认 10，1 轮 = 150 行动值） |
| `--hp / --def / --res / --tough N` | 覆盖敌人血量 / 防御 / 全属性抗性 / 韧性 |
| `--weak 火,物理` | 覆盖敌人弱点 |
| `--eidolon 角色=6` | 星魂（可多个） |
| `--lc 角色=光锥名` | 光锥（不带 `角色=` 时对全队生效） |
| `--relic 角色=外圈4+内圈2` | 指定遗器套装，如 `流萤=荡除蠹灾的铁骑4+盗贼公国塔利亚2` |
| `--relic-main 角色=衣,鞋,球,绳` | 指定主词条，如 `流萤=暴击率,速度,攻击力%,能量恢复` |
| `--no-relic` | 关闭遗器套装，退回通用折算 |
| `--level N` / `--sp N` / `--seed N` | 等级 / 初始战技点 / 随机种子 |
| `--log none\|brief\|full` / `--json` / `--roll-crit` | 日志详细度 / JSON 输出 / 随机暴击 |
| `--list [char\|enemy\|lc\|relic]` | 列出可用名称 |
| `--print-char 角色` / `--dump` / `--custom FILE` | 打印角色数据 / 导出模板 / 载入自定义 JSON |
| `--repeat N` | 同一配置重复模拟 N 次（seed 从 `--seed` 起依次 +1），批量时默认不输出战报 |
| `--batch FILE` | 批量任务文件（JSONL，每行一个任务 JSON；也接受 JSON 数组），可与 `--jobs` 并行 |
| `--jobs N` | 并行工作数（默认 `0` = 自动用满可用 CPU；仅对 `--repeat` / `--batch` 生效） |
| `--executor process\|thread` | 并行后端，`process` 为默认（多进程绕过 GIL）；`thread` 仅用于对比（Python 有 GIL，纯 Python 计算不会加速，仅 Python 版支持） |

## 并行批量模拟

单场战斗只有 1～2 ms，真正的耗时来自「要跑很多场」：多套配装、多个队伍、多个敌人或蒙特卡洛采样。为此 `sim.py` 与单文件命令行版都提供了并行批量模式：

```bash
# 1) 同一配置跑 1000 场（seed = 42..1041），自动按 CPU 核数并行
python3 sim.py "流萤, 忘归人, 阮·梅, 灵砂" --repeat 1000 --jobs 4

# 2) 批量任务文件（每行一个任务 JSON），示例见 batch_example.jsonl
python3 sim.py --batch batch_example.jsonl --jobs 4
starrail-sim-windows-x64.exe --batch batch_example.jsonl --jobs 4

# 3) 输出 JSON（含每场完整 summary），便于脚本汇总
python3 sim.py --batch batch_example.jsonl --json > out.json
```

任务字段与命令行参数同名，均是可选（缺省沿用命令行参数或 `team.txt` 的默认队伍）：`team`（字符串或数组）、`enemy`、`cycles`、`hp`、`def`、`res`、`tough`、`weak`、`sp`、`level`、`seed`、`eidolon`、`lc`、`relic`、`relic_main`、`no_relic`、`roll_crit`、`log`、`tag`（标签）；`eidolon` / `lc` / `relic` / `relic_main` 支持 `["希儿=6"]` 数组或 `{"希儿": 6}` 对象写法。单场结果与逐条运行完全一致（相同 seed 下逐字节可复现）。

**Android APK / 浏览器版**：在 App 或网页的「批量多线程」页填入场数（1–5000）与线程数（留空按 `navigator.hardwareConcurrency` 自动取 1–8），可选「随机暴击」，使用当前配队与模拟参数，种子从设定值起依次 +1。多个 Web Worker 并行计算并实时显示进度、汇总统计（胜率、平均 / 最高 / 最低总伤、平均轮次、每角色平均伤害）与 Top 20 单场明细，可随时停止。APK 的 `MainActivity` 通过 `shouldInterceptRequest` 把 assets 映射到虚拟 HTTPS 源（`https://appassets.androidplatform.net/`），从而绕开 `file://` 源下 Web Worker 被拦截的限制；桌面浏览器直接打开本地文件等无 Worker 环境会自动回退主线程分片执行。

**实现方式**

- **Python**：`--repeat` / `--batch` 由 `concurrent.futures.ProcessPoolExecutor` 调度多进程（默认 `process`），父进程预热数据缓存后 fork，子进程共享只读数据；`--executor thread` 走 `ThreadPoolExecutor`，因 GIL 纯 Python 计算不加速，可用于对比。
- **单文件版（Go）**：`parallel.go` 用 worker goroutine 池（`runtime.NumCPU()` 为默认并行度），每个 worker 持有独立的 `goja.Runtime`（goja Runtime 非线程安全），一次初始化引擎后循环取任务；批量时放宽 GOGC 并跳过文本战报渲染以减少开销。
- **App / 网页**：`app/assets/worker.js` 作为 Web Worker 入口（`importScripts` 载入 `data.js` 与 `engine.js`），主线程维护任务队列并复用固定数量的 Worker；批量时强制 `log: 'none'`、只回传精简 summary，避免日志序列化开销。

**实测参考**（本机 5 vCPU、cgroup 配额 4 核；400 条随机任务 `--batch`，1 线程 vs 多线程的墙钟耗时）：

| 并行度 | Python（进程） | Go 单文件版（线程） |
|---|---|---|
| 1 | 1.094 s | 7.754 s |
| 2 | 0.540 s | 4.061 s |
| 4 | **0.302 s**（3.6×） | **2.411 s**（3.2×） |
| 5 | 0.322 s | 2.454 s |

同配置 `--repeat 1000`：Python 2.007 s → 0.548 s（4 进程，3.7×）；Go `--repeat 500` 7.57 s → 2.38 s（5 线程，3.2×）。并行度超过可用核数后不再提升；`--repeat` / `--batch` 默认 `--jobs 0` 自动取 CPU 核数。

## 训练策略

### App / 网页：「训练策略」页

用「配队设置」当前的队伍、敌人与模拟参数作为训练场景，在「训练策略」页直接训练策略网络（与 Python 版同构的 40→64→64→3 MLP）：

1. 设置训练局数（默认 600）、BC 预热局数（默认 40）、批大小（16）、评估间隔 / 评估局数、线程数（留空按 `hardwareConcurrency` 自动取 1–4）与学习率 / 熵系数 / 每局探索率（默认 0.3）。
2. 点「开始训练」：先用内置启发式做行为克隆（40 局 × 12 epoch，采样时按探索率随机变招以覆盖不同状态、标签仍是基线动作），再按批跑 REINFORCE（奖励与 `gym_env.py` 一致：伤害引导 + 击破 + 时间成本 + 通关/速度奖励）。RL 采样每局都按策略分布随机出招，并以探索率随机变招（ε-greedy）；策略梯度按 ε 平滑后的行为策略计算，避免探索样本把策略带偏。进度条会显示「近批手法 X/Y 种」，用于确认每局打法确有差异。
3. 训练中可 **暂停 / 继续 / 停止**：暂停会把进度自动存为草稿（重新打开页面可看到「继续训练」入口）；停止保留当前权重与进度，可再次点「继续」。继续训练时可调整探索率等超参，旧模型没有探索率字段时默认按 0.3 处理。
4. 点「保存当前模型」把权重、Adam 状态、进度、场景配置与评估历史存到本机存储（localStorage）；模型列表可一键「继续训练」（可改训练局数后接着练）、「评估」（基线 vs 策略，确定性）、「策略战报」（用策略打一局并输出完整战报）、「导出 / 导入 JSON」与删除。
5. 训练完成后会自动保存为模型并清除草稿；从已有模型续训完成的会覆盖原模型。

**并行与效率**：训练采样由多个 Web Worker 并行执行（`app/assets/train_worker.js`，每个 Worker 独立加载数据与引擎），主线程汇总轨迹、计算折扣回报与优势标准化并做 Adam 更新；网络参数用单个 `Float64Array`、梯度手写反传，不依赖任何第三方库。浏览器实测（本机 4 核，包含 40 局 BC 预热与定期评估）：

| 规模 | Python `train.py` | App 单线程 | App 4 线程 |
|---|---|---|---|
| 1200 局 | 19.11 s（wall） | 1.86 s | **1.44 s** |
| 4800 局 | — | 6.05 s（794 局/秒） | **4.06 s（1182 局/秒）** |

即 JS 版单线程约为 Python 版的 10 倍、4 线程约 13 倍；无 Worker 环境（如本地 `file://` 打开）自动回退主线程执行，功能不变。

### Python 命令行版

```bash
pip install torch numpy
python3 train.py --episodes 1200 --save policy.pt
python3 train.py --eval-only --policy policy.pt --show-battle
python3 sim.py "流萤, 忘归人, 阮·梅, 灵砂" --policy policy.pt
```

`--explore`（默认 0.3）控制训练时每步随机变招的概率：BC 预热按探索率执行随机合法动作但监督标签保持基线动作，RL 阶段按 ε-greedy 采样；评估时固定为确定性策略。`policy.pt` 为预训练好的策略权重示例；`--policy` 仅 Python 版支持（单文件命令行版不支持加载策略，App / 网页端训练的是 JS 版策略模型）。

## 数据与精确度

- **基础白板与行迹（96 / 96）**：80 级生命 / 攻击 / 防御 / 速度取自 BWIKI 角色页，行迹加成写入 `trace_stats`（不占遗器词条）；每名角色附 `base_source_url`。
- **配装与毕业面板（92 / 96）**：按法拉拉《星穹铁道角色养成推荐（正式版）》（<https://b23.tv/00ZYLZd>）设置 `default_relics`（外圈 4 件套或 2+2 散搭、内圈位面饰品、主词条、副词条）并反推毕业面板，标记 `verified=true`、`source_url` 指向攻略；`build_guide` 保留攻略原文的套装、主副词条优先级、推荐光锥与多组毕业面板目标。
  - 攻略未收录的 4 名（阿兰、卢卡、开拓者·毁灭、开拓者·存护）`verified=false`，使用默认推荐配装（白板仍按 BWIKI）。
  - 罗刹的攻略未列内圈，默认采用 `折断的龙骨` 并在 `build_guide.note` 说明。
- **技能倍率与机制（7 / 96）**：流萤、忘归人、阮·梅、黄泉、希儿、花火、卡芙卡按 BWIKI 逐项核实（`skill_verified=true`，附 `skill_source_url`）；其余 89 名技能为参数化估算（`precision=approx`）。其中 4.8 联动新角色艾莲、耀嘉音的技能文本与行迹取自 BWIKI，机制按引擎能力做说明性折算（召唤物鲨牙布、咬痕、强化普攻、结界、切分音、零号连线等）。
- **遗器（64 套）**：34 套外圈 + 30 套内圈，效果按 BWIKI 原文建模；21 套可精确表达（`precision=reference`），43 套含叠层、概率、目标限制等效果，按 `desc` 中「〔模拟折算：…〕」说明折算为近似（`precision=approx`）。
- 所有面板与技能字段都可在 `custom_example.json` 这类自定义文件中逐项覆盖，也可在 App 的「面板编辑」中直接修改并标记为自定义。

## 目录结构

```
starrail_sim/
├── sim.py                 # Python 战斗引擎与命令行入口
├── cli.go / cli_*.go      # Go 单文件命令行版（内嵌 engine.js + data.js）
├── parallel.go            # Go 版并行批量（--repeat / --batch / --jobs）
├── go.mod / go.sum
├── gym_env.py             # 强化学习环境（Gymnasium 风格）
├── train.py               # 行为克隆 + REINFORCE 训练脚本
├── policy.pt              # 预训练策略权重
├── custom_example.json    # 自定义角色 / 敌人 / 遗器示例
├── batch_example.jsonl    # 批量任务示例（--batch）
├── team.txt               # 默认队伍示例
├── data/
│   ├── characters.json    # 96 名角色（白板 / 行迹 / 配装 / build_guide）
│   ├── enemies.json       # 11 种敌人
│   ├── lightcones.json    # 25 张光锥
│   └── relics.json        # 64 套遗器与词条预算
├── app/
│   ├── AndroidManifest.xml
│   ├── res/values/strings.xml
│   ├── src/.../MainActivity.java
│   └── assets/            # 离线 Web 前端（index.html / app.js / engine.js / data.js / worker.js / rl.js / train_worker.js）
└── dist/
    ├── starrail-sim.apk             # 已签名安装包（v1.2.3）
    ├── starrail-sim-windows-x64.exe # Windows 单文件命令行版
    └── starrail-sim-linux-x64       # Linux 单文件命令行版
```

## 重新构建

**APK**：需要 JDK 与 Android SDK build-tools（含 `aapt2`、`d8`、`zipalign`、`apksigner`）。流程为：`aapt2 compile/link` 生成资源包 → `javac` 编译 `MainActivity.java` → `d8` 转 dex → 与 `app/assets` 一起打包（`resources.arsc` 与图标以 STORED 存储）→ `zipalign` 对齐 → `apksigner` 签名。签名密钥库不入库，请使用自己的密钥。

**单文件命令行版**（需要 Go 1.21+，`app/assets/data.js`、`app/assets/engine.js` 会被 `go:embed` 内嵌）：

```bash
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-s -w" -o dist/starrail-sim-windows-x64.exe .
CGO_ENABLED=0 GOOS=linux   GOARCH=amd64 go build -trimpath -ldflags "-s -w" -o dist/starrail-sim-linux-x64 .
```

修改 `data/*.json` 后需重新生成 `app/assets/data.js`（四条 `window.SR_* = ...;` 赋值），再重建 APK 与单文件版。

## 已知限制

- APK 已在桌面 Chromium 以 390×844 视口对包内前端资源完成交互测试（配队、2+2 遗器弹窗、面板编辑来源、手动战斗、一键模拟、批量多线程、训练策略：训练 / 暂停 / 继续 / 停止 / 草稿恢复 / 保存 / 续训 / 评估 / 策略战报 / 导入导出），并通过 `apksigner verify`、`aapt2 dump badging`、`zipalign -c 4` 校验；尚未在真实 Android 设备上安装验证。
- Windows exe 由 `GOOS=windows` 交叉编译并校验为 PE32+ 可执行文件，内嵌数据完整；尚未在真实 Windows 环境运行验证。
- 除 7 名技能核实角色外，其余技能数值为估算；遗器有 43 套为折算近似，不代表游戏内真实结算。
- 模拟为确定性近似（默认不掷暴击）；`--roll-crit` 使用与 JS 引擎相同的 mulberry32 随机序列（Python 版 `Mulberry32`），同一 `--seed` 下两版结果逐位一致。
- 策略训练：App / 网页端与 Python 版使用同构网络与相同超参（BC 12 epoch、batch 128、Adam 3e-4、REINFORCE 优势标准化、熵系数 0.01、探索率 0.3）；RL 采样序列（Python 为 numpy RNG、JS 为 mulberry32）与权重初始化不同，两端的训练轨迹不逐位一致，但评估口径（确定性策略、种子从 9000 起）一致。训练采样每局都会随机变招：App 进度条显示「近批手法 X/Y 种」，实测 16 局批内 16 种；BC 覆盖探索后 16 局同样 16 种（改造前 BC 40 局全是同一条基线轨迹）。
- 双引擎回归：96 名角色单人 + 40 组随机 4 人阵容（含星魂 / 光锥 / 遗器覆盖 / 多敌人）在 Python 与 JS 引擎下 `total_damage`、`result`、`cycles` 完全一致。
- 未覆盖游戏内全部隐藏机制、命途效果与随机变量；结果仅供娱乐与研究参考。
