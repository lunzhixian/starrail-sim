# 崩坏：星穹铁道 战斗模拟器（非官方）

一个可离线运行的回合制战斗模拟器：内置 94 名角色（89 名可玩角色 + 5 种开拓者形态）、11 种敌人、25 张光锥、24 套遗器，支持自定义 JSON 数据与强化学习策略训练，并提供 Android APK 与浏览器版图形界面。

> 非官方项目，与米哈游 / HoYoverse 无关。角色与机制数据来自公开资料整理，仅用于学习与研究。

## 功能特性

- **图形界面**：配队设置（4 槽位、可搜索选角、8 套预设、敌人参数覆盖、星魂、自定义 JSON、遗器与面板编辑）
- **亲自体验**：手动选择普攻 / 战技 / 终结技，行动条、血条、韧性条、能量条、弱点与负面状态实时显示，支持自动托管与暂停
- **一键模拟**：总伤害、击破伤害、行动时间轴、角色统计表、机制协同分析、战斗日志与纯文本战报
- **战斗引擎**：伤害乘区（增伤、双暴、防御、抗性、易伤、减伤、超击破）、动态天赋增幅、DoT、击破与韧性、行动值推条 / 拉条、战技点循环
- **遗器与协同**：24 套遗器（4 件套 + 位面饰品）、主词条与副词条预算、按角色机制自动分配推荐套装；7 类机制协同识别（超击破闭环、DoT 引爆闭环、追击协同、拉条增益窗口、充能循环、减防与易伤乘算、战技点经济）
- **强化学习环境**：`gym_env.py` 提供 Gymnasium 风格接口（每步 = 一名角色的一次行动决策），`train.py` 支持行为克隆 + REINFORCE 微调
- **自定义数据**：任何角色、技能、敌人、遗器字段都可通过 JSON 覆盖，示例见 `custom_example.json`

## 快速开始

### Android APK

下载 [`dist/starrail-sim.apk`](dist/starrail-sim.apk) 并安装（Android 7.0+，minSdk 24，约 90 KB，完全离线，无网络权限）。

### 浏览器

直接用浏览器打开 [`app/assets/index.html`](app/assets/index.html)，或在项目根目录执行：

```bash
python3 -m http.server 8080
# 访问 http://localhost:8080/app/assets/index.html
```

### 命令行

```bash
# 只填角色名即可运行
python3 sim.py "流萤, 忘归人, 阮·梅, 灵砂"

# 指定敌人与轮次
python3 sim.py "希儿, 花火, 黄泉, 卡芙卡" --enemy "史瓦罗" --cycles 10

# 常用参数
python3 sim.py --list char                 # 列出全部角色
python3 sim.py --custom custom_example.json  # 加载自定义数据
python3 sim.py "流萤, 忘归人, 阮·梅, 灵砂" --enemy "幻胧" --hp 3000000 --weak 火,物理
python3 sim.py "流萤, 忘归人, 阮·梅, 灵砂" --relic 流萤="荡除蠹灾的铁骑4+盗贼公国塔利亚2"
python3 sim.py "希儿, 花火, 黄泉, 卡芙卡" --eidolon 希儿=6 黄泉=2 --lc 希儿=于夜色中
python3 sim.py "希儿, 花火, 黄泉, 卡芙卡" --json   # JSON 输出
```

`sim.py` 零第三方依赖，需要 Python 3.9+。完整参数见 `python3 sim.py --help`。

## 训练策略

```bash
pip install torch numpy
python3 train.py --episodes 1200 --save policy.pt
python3 train.py --eval-only --policy policy.pt --show-battle
python3 sim.py "流萤, 忘归人, 阮·梅, 灵砂" --policy policy.pt
```

`policy.pt` 为预训练好的策略权重示例。

## 数据与精确度

- **角色**：94 名（89 名可玩角色 + 5 种开拓者形态）。其中 **7 名**按 Wiki 逐项核实（`verified=true`，附 `source_url`）：流萤、忘归人、阮·梅、黄泉、希儿、花火、卡芙卡；其余 87 名为按命途、属性与公开机制搭建的参数化估算（`verified=false`）。
- **遗器 / 光锥**：参考游戏数值建模，部分为近似效果。
- 所有面板与技能字段都可在 `custom_example.json` 这类自定义文件中逐项覆盖，也可在 App 的「面板编辑」中直接修改并标记为自定义。

## 目录结构

```
starrail_sim/
├── sim.py                 # 战斗引擎与命令行入口
├── gym_env.py             # 强化学习环境（Gymnasium 风格）
├── train.py               # 行为克隆 + REINFORCE 训练脚本
├── policy.pt              # 预训练策略权重
├── custom_example.json    # 自定义角色 / 敌人 / 遗器示例
├── team.txt               # 默认队伍示例
├── data/
│   ├── characters.json    # 94 名角色
│   ├── enemies.json       # 11 种敌人
│   ├── lightcones.json    # 25 张光锥
│   └── relics.json        # 24 套遗器与词条预算
├── app/
│   ├── AndroidManifest.xml
│   ├── res/values/strings.xml
│   ├── src/.../MainActivity.java
│   └── assets/            # 离线 Web 前端（index.html / app.js / engine.js / data.js）
└── dist/
    └── starrail-sim.apk   # 已签名安装包
```

## 重新构建 APK

需要 JDK 与 Android SDK build-tools（含 `aapt2`、`d8`、`zipalign`、`apksigner`）。流程为：`aapt2 compile/link` 生成资源包 → `javac` 编译 `MainActivity.java` → `d8` 转 dex → 与 `app/assets` 一起打包 → `zipalign` 对齐 → `apksigner` 签名。签名密钥库不入库，请使用自己的密钥。

## 已知限制

- APK 未在真实 Android 设备上安装验证；已通过 `apksigner verify`、`aapt2 dump badging` 校验，并在桌面 Chromium 以 390×844 视口对 APK 内解压出的前端资源完成交互测试。
- 除上述 7 名核实角色外，其余角色数值为估算，不代表游戏内真实数值。
- 模拟为确定性近似（默认不掷暴击、敌人不暴击），可用 `--roll-crit` 开启暴击随机。
- 未覆盖游戏内全部隐藏机制、命途效果与随机变量；结果仅供娱乐与研究参考。
