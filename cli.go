// starrail-sim 命令行版（单文件可执行，内嵌战斗引擎与全部角色/遗器数据）
// 与 sim.py / APK / 网页版共用同一套角色数据与规则（app/assets/engine.js）。
package main

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/dop251/goja"
)

//go:embed app/assets/data.js
var dataJS string

//go:embed app/assets/engine.js
var engineJS string

//go:embed app/assets/rl.js
var rlJS string

//go:embed cli_train.js
var cliTrainJS string

const appVersion = "1.3.0"

// JS 引导层：把命令行参数组装成与 Python 版 sim.py 一致的模拟配置，并复用引擎的
// makeAlly / makeEnemy / Battle / renderReport。
const bootstrapJS = `
(function () {
  var ELEMENTS = ["物理", "火", "冰", "雷", "风", "量子", "虚数"];

  function kv(list) {
    var out = {};
    (list || []).forEach(function (it) {
      var i = it.indexOf("=");
      if (i >= 0) out[it.slice(0, i).trim()] = it.slice(i + 1).trim();
    });
    return out;
  }

  function applyCustom(custom) {
    if (!custom) return;
    if (custom.characters) window.SR_CHARACTERS = SRSim.deepMerge(window.SR_CHARACTERS, custom.characters);
    if (custom.enemies) window.SR_ENEMIES = SRSim.deepMerge(window.SR_ENEMIES, custom.enemies);
    if (custom.lightcones) window.SR_LIGHTCONES = SRSim.deepMerge(window.SR_LIGHTCONES, custom.lightcones);
  }

  function runWithPolicy(battle, weights) {
    var R = window.SRRL;
    battle.setup();
    var u = battle.nextAllyDecision(), steps = 0;
    var ACTS = R.ACTIONS;
    while (u && steps < 400) {
      steps += 1;
      var obs = R.buildObs(battle, u);
      var legal = battle.legalActions(u);
      var maskBits = 0;
      for (var i = 0; i < legal.length; i++) maskBits |= 1 << ACTS.indexOf(legal[i]);
      var a = R.selectAction(weights, obs, maskBits, true, null).a;
      battle.stepAllyAction(u, ACTS[a] !== undefined ? ACTS[a] : 'basic');
      u = battle.nextAllyDecision();
    }
    return battle.summary();
  }

  window.__cliSetPolicy = function (arr) {
    if (!window.SRRL) throw new Error("rl.js 未加载");
    if (!arr || arr.length !== window.SRRL.NPARAM) throw new Error("策略权重数量不符：需要 " + window.SRRL.NPARAM + "，实际 " + (arr ? arr.length : 0));
    window.__CLI_POLICY = Float64Array.from(arr);
  };

  window.__cliRun = function (cfgText) {
    var cfg = JSON.parse(cfgText);
    applyCustom(cfg.custom);
    var C = window.SR_CHARACTERS, E = window.SR_ENEMIES, L = window.SR_LIGHTCONES;
    var idxC = SRSim.buildIndex(C), idxE = SRSim.buildIndex(E), idxL = SRSim.buildIndex(L);
    var warnings = [];

    var names = [];
    (cfg.teamRaw || []).forEach(function (t) {
      String(t).split(/[,，、\s]+/).forEach(function (s) { if (s) names.push(s); });
    });
    if (names.length > 4) {
      warnings.push("警告：队伍超过 4 人，仅取前 4 人：" + names.slice(0, 4).join(", "));
      names = names.slice(0, 4);
    }
    var resolved = names.map(function (n) { return SRSim.resolveName(n, idxC, "角色"); });

    var eids = kv(cfg.eidolonsRaw), lcMap = kv(cfg.lcsRaw);
    (cfg.lcsRaw || []).forEach(function (x) {
      if (x.indexOf("=") < 0 && x.trim()) resolved.forEach(function (n) { lcMap[n] = x.trim(); });
    });
    var relicMap = kv(cfg.relicsRaw), mainMap = kv(cfg.relicMainsRaw);

    var allies = resolved.map(function (n) {
      var d = idxC[SRSim.norm(n)];
      var relics = null;
      if (relicMap[n] !== undefined) {
        relics = {};
        var dm = (d.default_relics || {}).main;
        if (dm) relics.main = Object.assign({}, dm);
        relicMap[n].split("+").forEach(function (p) {
          p = p.trim();
          if (!p) return;
          var last = p.slice(-1);
          if (last === "4") relics["4pc"] = p.slice(0, -1);
          else if (last === "2") relics["2pc"] = p.slice(0, -1);
          else if (!relics["2pc"]) relics["2pc"] = p;
        });
      }
      if (mainMap[n] !== undefined) {
        relics = relics || {};
        relics.main = {};
        var slots = ["body", "boots", "orb", "rope"];
        var vals = mainMap[n].split(",").map(function (s) { return s.trim(); }).filter(function (s) { return s; });
        vals.forEach(function (v, i) { if (slots[i]) relics.main[slots[i]] = v; });
      }
      var lc = null;
      if (lcMap[n] !== undefined) {
        var ln = SRSim.resolveName(lcMap[n], idxL, "光锥");
        lc = idxL[SRSim.norm(ln)];
        if (lc.path && lc.path !== d.path)
          warnings.push("提示：光锥「" + ln + "」为" + lc.path + "命途，与" + n + "命途不同（仍按数据生效）");
      }
      return SRSim.makeAlly(d, {
        eidolon: parseInt(eids[n] || 0, 10) || 0,
        level: cfg.level, lc: lc, relics: relics, no_relic: !!cfg.no_relic
      });
    });

    var enames = String(cfg.enemy || "").split(/[,，、]+/).map(function (s) { return s.trim(); }).filter(function (s) { return s; });
    if (!enames.length) enames.push("标准靶子");
    var edatas = enames.map(function (x) {
      return JSON.parse(JSON.stringify(idxE[SRSim.norm(SRSim.resolveName(x, idxE, "敌人"))]));
    });
    if (cfg.hp !== undefined && cfg.hp !== null) {
      var total = 0;
      edatas.forEach(function (d) { total += (d.hp || 300000); });
      edatas.forEach(function (d) { d.hp = cfg.hp * (d.hp || 300000) / total; });
    }
    if (cfg.tough !== undefined && cfg.tough !== null) edatas.forEach(function (d) { d.toughness = cfg.tough; });
    if (cfg.edef !== undefined && cfg.edef !== null) edatas.forEach(function (d) { d.defense = cfg.edef; });
    if (cfg.res !== undefined && cfg.res !== null) edatas.forEach(function (d) {
      var r = {};
      ELEMENTS.forEach(function (e) { r[e] = cfg.res; });
      d.res = r;
    });
    var opt = { cycles: cfg.cycles, sp: cfg.sp, seed: cfg.seed, log: cfg.log, roll_crit: !!cfg.roll_crit };
    if (cfg.weak) opt.weakness = cfg.weak.split(",").map(function (s) { return s.trim(); }).filter(function (s) { return s; });
    var enemies = edatas.map(function (d) { return SRSim.makeEnemy(d, opt); });
    var battle = new SRSim.Battle(allies, enemies, opt);
    var res;
    if (cfg.use_policy && window.__CLI_POLICY && window.SRRL) res = runWithPolicy(battle, window.__CLI_POLICY);
    else res = battle.run();
    var report = cfg.no_report ? "" : SRSim.renderReport(res, allies, enemies, cfg);
    return JSON.stringify({ summary: res, report: report, warnings: warnings });
  };

  window.__cliList = function (kind) {
    var C = window.SR_CHARACTERS, E = window.SR_ENEMIES, L = window.SR_LIGHTCONES, R = window.SR_RELICS || {};
    var lines = [];
    if (kind === "char") {
      Object.keys(C).forEach(function (k) {
        if (k.charAt(0) === "_") return;
        var v = C[k];
        lines.push(String(v.name).padEnd(18) + (v.rarity === undefined ? 5 : v.rarity) + "★ " +
          String(v.path || "").padEnd(4) + " " + String(v.element || "").padEnd(4) + "  " +
          String(v.precision || "").padEnd(10) + " " + String(v.desc || "").slice(0, 40));
      });
    } else if (kind === "enemy") {
      Object.keys(E).forEach(function (k) {
        if (k.charAt(0) === "_") return;
        var v = E[k];
        lines.push(String(v.name).padEnd(24) + "HP " + String(Math.round(v.hp || 0)).padEnd(10) +
          " 弱:" + ((v.weakness || []).join(",")));
      });
    } else if (kind === "lc") {
      Object.keys(L).forEach(function (k) {
        var v = L[k];
        lines.push(String(v.name).padEnd(24) + String(v.path || "") + "  " + String(v.desc || "").slice(0, 40));
      });
    } else if (kind === "relic") {
      var sets = R.sets || {};
      Object.keys(sets).forEach(function (k) {
        var v = sets[k];
        lines.push(String(v.name || k).padEnd(22) + String(v.type === "planar" ? "内圈" : "外圈").padEnd(6) + " " +
          String(v.precision || "").padEnd(10) + " " + String(v.desc || "").replace(/\s+/g, " ").slice(0, 46));
      });
    }
    return lines.join("\n");
  };

  window.__cliDump = function () {
    var C = window.SR_CHARACTERS, out = {};
    Object.keys(C).forEach(function (k) { if (k.charAt(0) !== "_") out[k] = C[k]; });
    return JSON.stringify(out, null, 2);
  };

  window.__cliPrintChar = function (name) {
    var idx = SRSim.buildIndex(window.SR_CHARACTERS);
    var n = SRSim.resolveName(name, idx, "角色");
    return JSON.stringify(idx[SRSim.norm(n)], null, 2);
  };

  window.__cliApplyCustom = function (custom) { applyCustom(custom); };
})();
`

const helpText = `崩坏：星穹铁道 · 纯文本战斗模拟器（命令行版 v` + appVersion + `）
================================================================
用法示例：
  starrail-sim "流萤, 忘归人, 阮·梅, 灵砂"
  starrail-sim "黄泉, 椒丘, 佩拉, 加拉赫" --enemy "砂金" --cycles 6
  starrail-sim "希儿, 布洛妮娅, 停云, 白露" --log full --eidolon "希儿=6,布洛妮娅=1"
  starrail-sim "流萤" --lc "流萤=于夜色中" --relic "流萤=荡除蠹灾的铁骑4+盗贼公国塔利亚2"
  starrail-sim --list char          # 查看全部角色与核实状态
  starrail-sim --list relic         # 查看 64 套遗器/位面饰品
  starrail-sim "自定义角色" --custom my_data.json --json

常用参数：
  --enemy 名字          敌人名（默认：标准靶子，可用逗号指定多个）
  --cycles N            最大轮次（默认 10，1 轮 = 150 AV）
  --hp N / --def N / --res N / --tough N / --weak 火,物理   覆盖敌人参数
  --eidolon 角色=6,...  指定星魂
  --lc 角色=光锥名,...  指定光锥（不带“角色=”则对全队生效）
  --log none|brief|full 战报详细度
  --json                输出 JSON 结果
  --list [char|enemy|lc|relic]  列出全部可用名称
  --print-char 角色名   打印该角色完整数据与机制（JSON）
  --dump                导出全部角色数据为 JSON 模板
  --custom FILE         载入自定义角色/敌人/光锥 JSON（深度合并）
  --relic 角色=4件套+2件套  指定遗器套装（内圈可写内圈名2）与位面饰品
  --relic-main 角色=衣,鞋,球,绳  指定主词条
  --no-relic            关闭遗器套装，退回通用折算
  --seed N              随机种子（默认 42）
  --roll-crit           启用随机暴击（默认期望伤害）
  --repeat N            重复模拟 N 次（seed 依次 +1），配合 --jobs 并行
  --batch FILE          批量任务 JSONL 文件（每行一个任务 JSON）
  --jobs N              并行线程数（0=自动=CPU 核数；仅 --repeat/--batch/--train 生效）
  --version             显示版本号

策略训练（探索最高伤害出招；与网页/APK 同算法：BC 预热 + REINFORCE + 精英回放 + 精英搜索）：
  --train               训练策略模型（默认伤害优先，保存最佳权重）
  --train-episodes N    训练局数（默认 80）
  --train-bc N          BC 预热采样局数（默认 20）
  --train-batch N       批大小（默认 16）
  --train-lr F          RL 学习率（默认 0.0003）
  --train-explore F     每步随机变招探索率（默认 0.3）
  --train-es-iters N    精英搜索轮数（默认 10，0=跳过）
  --train-es-pop N      每轮候选数（默认 4）
  --train-es-eval-n N   候选评估局数（默认 8）
  --train-es-sigma F    扰动强度（默认 0.05）
  --train-eval-every N  评估间隔局数（默认 30）
  --train-eval-n N      评估局数（默认 8）
  --train-elite N       精英轨迹回放缓冲大小（默认 8，0=关闭）
  --train-save FILE     模型保存路径（默认 policy.json）
  --policy FILE         使用训练好的 JSON 策略（--train 保存或网页导出）替代内置决策

说明：
  · 94 名角色默认面板按「法拉拉养成推荐（正式版）」的毕业配装与毕业面板折算，
    未收录的 4 名（阿兰 / 卢卡 / 开拓者·毁灭 / 开拓者·存护）使用默认配装。
  · 单文件版已内嵌全部数据与引擎，无需安装 Python / 联网。
  · --policy 支持 JSON 策略模型（本程序 --train 保存或网页版导出）；Python 版 sim.py 使用 .pt。
`

type cliOpts struct {
	team       []string
	enemy      string
	cycles     float64
	hp         *float64
	edef       *float64
	res        *float64
	tough      *float64
	weak       string
	sp         int
	eidolons   []string
	lcs        []string
	level      int
	logLevel   string
	jsonOut    bool
	listKind   string
	listSet    bool
	custom     string
	printChar  string
	dump       bool
	policy     string
	relics     []string
	relicMains []string
	noRelic    bool
	seed       int
	rollCrit   bool
	repeat     int
	batch      string
	jobs       int
	train      bool
	trainEpisodes int
	trainBc    int
	trainBatch int
	trainLr    float64
	trainExplore float64
	trainEsIters int
	trainEsPop int
	trainEsEvalN int
	trainEsSigma float64
	trainEvalEvery int
	trainEvalN int
	trainEliteK int
	trainObjective string
	trainSave  string
	help       bool
	version    bool
}

func optStr(args []string, i *int, val string, hasVal bool, flag string) (string, bool) {
	if hasVal {
		return val, true
	}
	if *i+1 < len(args) {
		*i++
		return args[*i], true
	}
	fmt.Fprintf(os.Stderr, "参数 %s 需要一个值\n", flag)
	return "", false
}

func parseArgs(args []string) (*cliOpts, error) {
	o := &cliOpts{cycles: 10, sp: 3, level: 80, logLevel: "brief", seed: 42, repeat: 1,
		trainEpisodes: 80, trainBc: 20, trainBatch: 16, trainLr: 0.0003, trainExplore: 0.3,
		trainEsIters: 10, trainEsPop: 4, trainEsEvalN: 8, trainEsSigma: 0.05,
		trainEvalEvery: 30, trainEvalN: 8, trainEliteK: 8, trainObjective: "damage", trainSave: "policy.json"}
	for i := 0; i < len(args); i++ {
		a := args[i]
		if !strings.HasPrefix(a, "-") || a == "-" {
			o.team = append(o.team, a)
			continue
		}
		name, val, hasVal := a, "", false
		if strings.HasPrefix(a, "--") {
			if eq := strings.Index(a, "="); eq > 0 {
				name, val, hasVal = a[:eq], a[eq+1:], true
			}
		}
		need := func() (string, bool) { return optStr(args, &i, val, hasVal, name) }
		str := func() (string, error) {
			s, ok := need()
			if !ok {
				return "", fmt.Errorf("参数 %s 需要一个值", name)
			}
			return s, nil
		}
		num := func() (*float64, error) {
			s, ok := need()
			if !ok {
				return nil, fmt.Errorf("参数 %s 需要一个值", name)
			}
			f, err := strconv.ParseFloat(s, 64)
			if err != nil {
				return nil, fmt.Errorf("参数 %s 需要数字，收到 %q", name, s)
			}
			return &f, nil
		}
		var err error
		switch name {
		case "-h", "--help":
			o.help = true
		case "--version", "-v":
			o.version = true
		case "--json":
			o.jsonOut = true
		case "--no-relic":
			o.noRelic = true
		case "--roll-crit":
			o.rollCrit = true
		case "--dump":
			o.dump = true
		case "--enemy":
			if o.enemy, err = str(); err != nil {
				return nil, err
			}
		case "--weak":
			if o.weak, err = str(); err != nil {
				return nil, err
			}
		case "--log":
			if o.logLevel, err = str(); err != nil {
				return nil, err
			}
			if o.logLevel != "none" && o.logLevel != "brief" && o.logLevel != "full" {
				return nil, fmt.Errorf("--log 只能是 none / brief / full")
			}
		case "--custom":
			if o.custom, err = str(); err != nil {
				return nil, err
			}
		case "--print-char":
			if o.printChar, err = str(); err != nil {
				return nil, err
			}
		case "--policy":
			if o.policy, err = str(); err != nil {
				return nil, err
			}
		case "--cycles":
			if o.cycles, err = numVal(num); err != nil {
				return nil, err
			}
		case "--hp":
			if o.hp, err = num(); err != nil {
				return nil, err
			}
		case "--def":
			if o.edef, err = num(); err != nil {
				return nil, err
			}
		case "--res":
			if o.res, err = num(); err != nil {
				return nil, err
			}
		case "--tough":
			if o.tough, err = num(); err != nil {
				return nil, err
			}
		case "--sp":
			f, e := num()
			if e != nil {
				return nil, e
			}
			o.sp = int(*f)
		case "--level":
			f, e := num()
			if e != nil {
				return nil, e
			}
			o.level = int(*f)
		case "--seed":
			f, e := num()
			if e != nil {
				return nil, e
			}
			o.seed = int(*f)
		case "--repeat":
			f, e := num()
			if e != nil {
				return nil, e
			}
			o.repeat = int(*f)
		case "--batch":
			if o.batch, err = str(); err != nil {
				return nil, err
			}
		case "--train":
			o.train = true
		case "--train-save":
			if o.trainSave, err = str(); err != nil {
				return nil, err
			}
		case "--train-objective":
			if o.trainObjective, err = str(); err != nil {
				return nil, err
			}
			if o.trainObjective != "damage" && o.trainObjective != "speed" {
				return nil, fmt.Errorf("--train-objective 只能是 damage / speed")
			}
		case "--train-episodes", "--train-bc", "--train-batch", "--train-es-iters", "--train-es-pop",
			"--train-es-eval-n", "--train-eval-every", "--train-eval-n", "--train-elite":
			f, e := num()
			if e != nil {
				return nil, e
			}
			switch name {
			case "--train-episodes":
				o.trainEpisodes = int(*f)
			case "--train-bc":
				o.trainBc = int(*f)
			case "--train-batch":
				o.trainBatch = int(*f)
			case "--train-es-iters":
				o.trainEsIters = int(*f)
			case "--train-es-pop":
				o.trainEsPop = int(*f)
			case "--train-es-eval-n":
				o.trainEsEvalN = int(*f)
			case "--train-eval-every":
				o.trainEvalEvery = int(*f)
			case "--train-eval-n":
				o.trainEvalN = int(*f)
			case "--train-elite":
				o.trainEliteK = int(*f)
			}
		case "--train-lr", "--train-explore", "--train-es-sigma":
			f, e := num()
			if e != nil {
				return nil, e
			}
			switch name {
			case "--train-lr":
				o.trainLr = *f
			case "--train-explore":
				o.trainExplore = *f
			case "--train-es-sigma":
				o.trainEsSigma = *f
			}
		case "--jobs":
			f, e := num()
			if e != nil {
				return nil, e
			}
			o.jobs = int(*f)
		case "--eidolon", "--lc", "--relic", "--relic-main":
			var items []string
			if hasVal {
				items = append(items, val)
			}
			for i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
				i++
				items = append(items, args[i])
			}
			switch name {
			case "--eidolon":
				o.eidolons = append(o.eidolons, items...)
			case "--lc":
				o.lcs = append(o.lcs, items...)
			case "--relic":
				o.relics = append(o.relics, items...)
			case "--relic-main":
				o.relicMains = append(o.relicMains, items...)
			}
		case "--list":
			o.listSet = true
			o.listKind = "char"
			if hasVal {
				o.listKind = val
			} else if i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
				i++
				o.listKind = args[i]
			}
			switch o.listKind {
			case "char", "enemy", "lc", "relic":
			default:
				return nil, fmt.Errorf("--list 只能是 char / enemy / lc / relic")
			}
		default:
			return nil, fmt.Errorf("未知参数：%s（使用 --help 查看帮助）", a)
		}
	}
	return o, nil
}

func numVal(fn func() (*float64, error)) (float64, error) {
	f, err := fn()
	if err != nil {
		return 0, err
	}
	return *f, nil
}

type runResult struct {
	Summary  json.RawMessage `json:"summary"`
	Report   string          `json:"report"`
	Warnings []string        `json:"warnings"`
}

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	opts, err := parseArgs(args)
	if err != nil {
		fmt.Fprintln(os.Stderr, "错误："+err.Error())
		return 2
	}
	if opts.version {
		fmt.Printf("starrail-sim %s\n", appVersion)
		return 0
	}
	if opts.help || (len(opts.team) == 0 && opts.batch == "" && !opts.train && !opts.listSet && !opts.dump && opts.printChar == "") {
		fmt.Print(helpText)
		if len(args) == 0 {
			waitOnExit()
		}
		return 0
	}
	if opts.train {
		return runTrain(opts)
	}
	if opts.batch != "" || opts.repeat > 1 {
		return runParallel(opts)
	}

	var policyWeights []float64
	if opts.policy != "" {
		w, err := loadPolicyWeights(opts.policy)
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误："+err.Error())
			return 2
		}
		policyWeights = w
	}

	vm := goja.New()
	vm.Set("window", vm.GlobalObject())
	for _, src := range []string{dataJS, engineJS, rlJS, bootstrapJS} {
		if _, err := vm.RunString(src); err != nil {
			fmt.Fprintln(os.Stderr, "错误：引擎初始化失败："+err.Error())
			return 1
		}
	}

	// --custom：读取自定义数据，供列表 / 导出 / 模拟共用
	var customRaw json.RawMessage
	if opts.custom != "" {
		b, err := os.ReadFile(opts.custom)
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误：无法读取自定义文件："+err.Error())
			return 1
		}
		if !json.Valid(b) {
			fmt.Fprintln(os.Stderr, "错误：自定义文件不是合法 JSON："+opts.custom)
			return 1
		}
		customRaw = b
		if opts.printChar == "" && !opts.dump && !opts.listSet {
			var cm map[string]any
			_ = json.Unmarshal(b, &cm)
			// 与 Python 版一致：自定义文件可带 team / enemy 默认值
			if len(opts.team) == 0 {
				if t, ok := cm["team"].(string); ok && t != "" {
					opts.team = []string{t}
				}
			}
			if opts.enemy == "" {
				if e, ok := cm["enemy"].(string); ok {
					opts.enemy = e
				}
			}
		}
		if _, err := vm.RunString("window.__cliApplyCustom(" + string(b) + ")"); err != nil {
			fmt.Fprintln(os.Stderr, "错误：应用自定义数据失败："+err.Error())
			return 1
		}
	}

	if len(policyWeights) > 0 {
		b, _ := json.Marshal(policyWeights)
		if _, err := vm.RunString("window.__cliSetPolicy(" + string(b) + ")"); err != nil {
			fmt.Fprintln(os.Stderr, "错误：加载策略失败："+err.Error())
			return 2
		}
	}

	if opts.listSet {
		fn, _ := goja.AssertFunction(vm.Get("__cliList"))
		v, err := fn(goja.Undefined(), vm.ToValue(opts.listKind))
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误："+err.Error())
			return 1
		}
		fmt.Println(v.String())
		return 0
	}
	if opts.dump {
		fn, _ := goja.AssertFunction(vm.Get("__cliDump"))
		v, err := fn(goja.Undefined())
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误："+err.Error())
			return 1
		}
		fmt.Println(v.String())
		return 0
	}
	if opts.printChar != "" {
		fn, _ := goja.AssertFunction(vm.Get("__cliPrintChar"))
		v, err := fn(goja.Undefined(), vm.ToValue(opts.printChar))
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误："+err.Error())
			return 1
		}
		fmt.Println(v.String())
		return 0
	}
	if len(opts.team) == 0 {
		// 无队伍参数时尝试读取同目录 team.txt（与 Python 版一致）
		var tf string
		if exe, err := os.Executable(); err == nil {
			tf = filepath.Join(filepath.Dir(exe), "team.txt")
		}
		if tf == "" {
			tf = "team.txt"
		}
		if b, err := os.ReadFile(tf); err == nil {
			for _, line := range strings.Split(string(b), "\n") {
				line = strings.TrimSpace(line)
				if line != "" && !strings.HasPrefix(line, "#") {
					opts.team = []string{line}
					break
				}
			}
		}
		if len(opts.team) == 0 {
			fmt.Print(helpText)
			waitOnExit()
			return 0
		}
	}

	cfg := map[string]any{
		"teamRaw":        opts.team,
		"enemy":          opts.enemy,
		"cycles":         opts.cycles,
		"hp":             opts.hp,
		"edef":           opts.edef,
		"res":            opts.res,
		"tough":          opts.tough,
		"weak":           opts.weak,
		"sp":             opts.sp,
		"eidolonsRaw":    opts.eidolons,
		"lcsRaw":         opts.lcs,
		"relicsRaw":      opts.relics,
		"relicMainsRaw":  opts.relicMains,
		"level":          opts.level,
		"log":            opts.logLevel,
		"no_relic":       opts.noRelic,
		"seed":           opts.seed,
		"roll_crit":      opts.rollCrit,
		"use_policy":     len(policyWeights) > 0,
		"custom":         customRaw,
	}
	if cfg["custom"] == nil {
		delete(cfg, "custom")
	}
	cfgJSON, _ := json.Marshal(cfg)

	fn, _ := goja.AssertFunction(vm.Get("__cliRun"))
	v, err := fn(goja.Undefined(), vm.ToValue(string(cfgJSON)))
	if err != nil {
		fmt.Fprintln(os.Stderr, "错误："+err.Error())
		return 1
	}
	var out runResult
	if err := json.Unmarshal([]byte(v.String()), &out); err != nil {
		fmt.Fprintln(os.Stderr, "错误：解析模拟结果失败："+err.Error())
		return 1
	}
	for _, w := range out.Warnings {
		fmt.Fprintln(os.Stderr, w)
	}
	if opts.jsonOut {
		var buf bytes.Buffer
		if err := json.Indent(&buf, out.Summary, "", "  "); err != nil {
			fmt.Println(string(out.Summary))
		} else {
			fmt.Println(buf.String())
		}
	} else {
		fmt.Println(out.Report)
	}
	return 0
}
