package main

// 并行批量模拟：--repeat / --batch 配合 --jobs 使用多个 goroutine，
// 每个 worker 持有独立的 goja Runtime（goja Runtime 非线程安全），
// 一次初始化引擎后循环处理任务。

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"runtime/debug"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/dop251/goja"
)

type batchResult struct {
	Index       int             `json:"index"`
	Tag         string          `json:"tag"`
	Seed        int             `json:"seed"`
	Elapsed     float64         `json:"elapsed"`
	ResultName  string          `json:"result,omitempty"`
	Cycles      float64         `json:"cycles,omitempty"`
	AV          float64         `json:"av,omitempty"`
	TotalDamage float64         `json:"total_damage,omitempty"`
	DPSPerCycle float64         `json:"dps_per_cycle,omitempty"`
	Summary     json.RawMessage `json:"summary,omitempty"`
	Report      string          `json:"report,omitempty"`
	Error       string          `json:"error,omitempty"`
}

type summaryPeek struct {
	Result      string  `json:"result"`
	Cycles      float64 `json:"cycles"`
	AV          float64 `json:"av"`
	TotalDamage float64 `json:"total_damage"`
	DPSPerCycle float64 `json:"dps_per_cycle"`
}

type batchTask struct {
	Tag       string
	Team      []string
	Enemy     string
	Cycles    float64
	HP        *float64
	EDef      *float64
	Res       *float64
	Tough     *float64
	Weak      string
	SP        int
	Level     int
	Seed      int
	NoRelic   bool
	RollCrit  bool
	Eidolon   []string
	LC        []string
	Relic     []string
	RelicMain []string
	Log       string
	UsePolicy bool
}

var teamSplitRe = regexp.MustCompile(`[,，、\s]+`)

func splitTeam(parts []string) []string {
	var out []string
	for _, p := range parts {
		for _, s := range teamSplitRe.Split(p, -1) {
			if s != "" {
				out = append(out, s)
			}
		}
	}
	return out
}

func defaultTask(opts *cliOpts) batchTask {
	logLevel := opts.logLevel
	if logLevel == "brief" {
		logLevel = "none" // 批量默认安静，避免海量战报
	}
	return batchTask{
		Team:      splitTeam(opts.team),
		Enemy:     opts.enemy,
		Cycles:    opts.cycles,
		HP:        opts.hp,
		EDef:      opts.edef,
		Res:       opts.res,
		Tough:     opts.tough,
		Weak:      opts.weak,
		SP:        opts.sp,
		Level:     opts.level,
		Seed:      opts.seed,
		NoRelic:   opts.noRelic,
		RollCrit:  opts.rollCrit,
		Eidolon:   append([]string{}, opts.eidolons...),
		LC:        append([]string{}, opts.lcs...),
		Relic:     append([]string{}, opts.relics...),
		RelicMain: append([]string{}, opts.relicMains...),
		Log:       logLevel,
		UsePolicy: opts.policy != "",
	}
}

func jsonStrings(v any) ([]string, error) {
	switch t := v.(type) {
	case nil:
		return nil, nil
	case string:
		var out []string
		for _, p := range regexp.MustCompile(`[,，]+`).Split(t, -1) {
			p = strings.TrimSpace(p)
			if p != "" {
				out = append(out, p)
			}
		}
		return out, nil
	case []any:
		out := make([]string, 0, len(t))
		for _, x := range t {
			s, ok := x.(string)
			if !ok {
				return nil, fmt.Errorf("应为字符串")
			}
			out = append(out, s)
		}
		return out, nil
	case map[string]any:
		keys := make([]string, 0, len(t))
		for k := range t {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		out := make([]string, 0, len(keys))
		for _, k := range keys {
			var val string
			switch x := t[k].(type) {
			case string:
				val = x
			case float64:
				val = strconv.FormatFloat(x, 'f', -1, 64)
			default:
				val = fmt.Sprint(x)
			}
			out = append(out, k+"="+val)
		}
		return out, nil
	}
	return nil, fmt.Errorf("无法解析为字符串列表")
}

func jsonFloat(v any) (float64, bool, error) {
	switch t := v.(type) {
	case nil:
		return 0, false, nil
	case float64:
		return t, true, nil
	case string:
		if strings.TrimSpace(t) == "" {
			return 0, false, nil
		}
		f, err := strconv.ParseFloat(strings.TrimSpace(t), 64)
		if err != nil {
			return 0, false, fmt.Errorf("需要数字，收到 %q", t)
		}
		return f, true, nil
	}
	return 0, false, fmt.Errorf("需要数字")
}

func applyTask(base batchTask, m map[string]any, idx int) (batchTask, error) {
	t := base
	t.Tag = fmt.Sprintf("#%d", idx+1)
	if s, ok := m["tag"].(string); ok && s != "" {
		t.Tag = s
	} else if s, ok := m["name"].(string); ok && s != "" {
		t.Tag = s
	}
	for k, v := range m {
		switch k {
		case "tag", "name":
		case "team":
			switch x := v.(type) {
			case string:
				t.Team = splitTeam([]string{x})
			case []any:
				var parts []string
				for _, it := range x {
					s, ok := it.(string)
					if !ok {
						return t, fmt.Errorf("任务 %s 的 team 需为字符串或字符串数组", t.Tag)
					}
					parts = append(parts, s)
				}
				t.Team = splitTeam(parts)
			case nil:
				t.Team = nil
			default:
				return t, fmt.Errorf("任务 %s 的 team 需为字符串或字符串数组", t.Tag)
			}
		case "enemy":
			if v == nil {
				t.Enemy = ""
			} else if s, ok := v.(string); ok {
				t.Enemy = s
			} else {
				return t, fmt.Errorf("任务 %s 的 enemy 需为字符串", t.Tag)
			}
		case "weak":
			if v != nil {
				s, ok := v.(string)
				if !ok {
					return t, fmt.Errorf("任务 %s 的 weak 需为字符串", t.Tag)
				}
				t.Weak = s
			}
		case "cycles", "hp", "def", "edef", "res", "tough":
			f, has, err := jsonFloat(v)
			if err != nil {
				return t, fmt.Errorf("任务 %s 的 %s %v", t.Tag, k, err)
			}
			var pf *float64
			if has {
				val := f
				pf = &val
			}
			switch k {
			case "cycles":
				if has {
					t.Cycles = f
				}
			case "hp":
				t.HP = pf
			case "def", "edef":
				t.EDef = pf
			case "res":
				t.Res = pf
			case "tough":
				t.Tough = pf
			}
		case "sp", "level", "seed":
			f, has, err := jsonFloat(v)
			if err != nil {
				return t, fmt.Errorf("任务 %s 的 %s %v", t.Tag, k, err)
			}
			if !has {
				continue
			}
			switch k {
			case "sp":
				t.SP = int(f)
			case "level":
				t.Level = int(f)
			case "seed":
				t.Seed = int(f)
			}
		case "no_relic":
			if b, ok := v.(bool); ok {
				t.NoRelic = b
			}
		case "roll_crit":
			if b, ok := v.(bool); ok {
				t.RollCrit = b
			}
		case "log":
			if s, ok := v.(string); ok && s != "" {
				if s != "none" && s != "brief" && s != "full" {
					return t, fmt.Errorf("任务 %s 的 log 只能是 none / brief / full", t.Tag)
				}
				t.Log = s
			}
		case "eidolon", "lc", "relic", "relic_main":
			list, err := jsonStrings(v)
			if err != nil {
				return t, fmt.Errorf("任务 %s 的 %s %v", t.Tag, k, err)
			}
			switch k {
			case "eidolon":
				t.Eidolon = list
			case "lc":
				t.LC = list
			case "relic":
				t.Relic = list
			case "relic_main":
				t.RelicMain = list
			}
		case "policy":
			return t, fmt.Errorf("任务 %s 指定了 policy：单文件版不支持 --policy，请使用 Python 版", t.Tag)
		default:
			return t, fmt.Errorf("任务 %s 含未知字段：%s", t.Tag, k)
		}
	}
	return t, nil
}

func loadBatchFile(path string) ([]map[string]any, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	text := strings.TrimSpace(string(b))
	if text == "" {
		return nil, fmt.Errorf("批量任务文件为空")
	}
	var out []map[string]any
	if strings.HasPrefix(text, "[") {
		if err := json.Unmarshal([]byte(text), &out); err != nil {
			return nil, fmt.Errorf("批量任务文件需为 JSON 数组或 JSONL：%v", err)
		}
		if out == nil {
			out = []map[string]any{}
		}
		return out, nil
	}
	for i, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			return nil, fmt.Errorf("第 %d 行不是合法 JSON：%v", i+1, err)
		}
		out = append(out, m)
	}
	return out, nil
}

func taskToCfgJSON(t batchTask) (string, error) {
	cfg := map[string]any{
		"teamRaw":       t.Team,
		"enemy":         t.Enemy,
		"cycles":        t.Cycles,
		"sp":            t.SP,
		"eidolonsRaw":   t.Eidolon,
		"lcsRaw":        t.LC,
		"relicsRaw":     t.Relic,
		"relicMainsRaw": t.RelicMain,
		"level":         t.Level,
		"log":           t.Log,
		"no_relic":      t.NoRelic,
		"seed":          t.Seed,
		"roll_crit":     t.RollCrit,
		"weak":          t.Weak,
		"use_policy":    t.UsePolicy,
	}
	if t.HP != nil {
		cfg["hp"] = *t.HP
	}
	if t.EDef != nil {
		cfg["edef"] = *t.EDef
	}
	if t.Res != nil {
		cfg["res"] = *t.Res
	}
	if t.Tough != nil {
		cfg["tough"] = *t.Tough
	}
	if t.Log == "none" {
		cfg["no_report"] = true // 批量模式不生成文本战报，省去整篇渲染开销
	}
	b, err := json.Marshal(cfg)
	return string(b), err
}

func initWorkerVM(customRaw json.RawMessage) (*goja.Runtime, error) {
	vm := goja.New()
	vm.Set("window", vm.GlobalObject())
	for _, src := range []string{dataJS, engineJS, rlJS, bootstrapJS} {
		if _, err := vm.RunString(src); err != nil {
			return nil, fmt.Errorf("引擎初始化失败：%v", err)
		}
	}
	if len(customRaw) > 0 {
		if _, err := vm.RunString("window.__cliApplyCustom(" + string(customRaw) + ")"); err != nil {
			return nil, fmt.Errorf("应用自定义数据失败：%v", err)
		}
	}
	return vm, nil
}

func execTask(vm *goja.Runtime, idx int, task batchTask) batchResult {
	res := batchResult{Index: idx, Tag: task.Tag, Seed: task.Seed}
	t0 := time.Now()
	cfgJSON, err := taskToCfgJSON(task)
	if err != nil {
		res.Error = err.Error()
		res.Elapsed = time.Since(t0).Seconds()
		return res
	}
	fn, _ := goja.AssertFunction(vm.Get("__cliRun"))
	v, err := fn(goja.Undefined(), vm.ToValue(cfgJSON))
	if err != nil {
		res.Error = err.Error()
		res.Elapsed = time.Since(t0).Seconds()
		return res
	}
	var out runResult
	if err := json.Unmarshal([]byte(v.String()), &out); err != nil {
		res.Error = "解析模拟结果失败：" + err.Error()
		res.Elapsed = time.Since(t0).Seconds()
		return res
	}
	var peek summaryPeek
	_ = json.Unmarshal(out.Summary, &peek)
	res.ResultName = peek.Result
	res.Cycles = peek.Cycles
	res.AV = peek.AV
	res.TotalDamage = peek.TotalDamage
	res.DPSPerCycle = peek.DPSPerCycle
	res.Summary = out.Summary
	res.Elapsed = time.Since(t0).Seconds()
	for _, w := range out.Warnings {
		fmt.Fprintln(os.Stderr, w)
	}
	if task.Log != "none" {
		res.Report = out.Report
	}
	return res
}

func fmtComma(v float64) string {
	s := strconv.FormatInt(int64(v+0.5), 10)
	neg := strings.HasPrefix(s, "-")
	if neg {
		s = s[1:]
	}
	var parts []string
	for len(s) > 3 {
		parts = append([]string{s[len(s)-3:]}, parts...)
		s = s[:len(s)-3]
	}
	parts = append([]string{s}, parts...)
	out := strings.Join(parts, ",")
	if neg {
		out = "-" + out
	}
	return out
}

func runParallel(opts *cliOpts) int {
	// --policy：JSON 策略权重（所有任务共用）
	var policyWeights []float64
	if opts.policy != "" {
		w, err := loadPolicyWeights(opts.policy)
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误："+err.Error())
			return 2
		}
		policyWeights = w
	}
	var policyJSON []byte
	if len(policyWeights) > 0 {
		policyJSON, _ = json.Marshal(policyWeights)
	}
	// --custom 先校验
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
		// 与单次运行一致：自定义文件可带 team / enemy 默认值
		var cm map[string]any
		_ = json.Unmarshal(b, &cm)
		if len(opts.team) == 0 {
			if t, ok := cm["team"].(string); ok && t != "" {
				opts.team = []string{t}
			}
		}
		if opts.enemy == "" {
			if e, ok := cm["enemy"].(string); ok && e != "" {
				opts.enemy = e
			}
		}
	}

	if opts.batch != "" && opts.repeat > 1 {
		fmt.Fprintln(os.Stderr, "错误：--batch 与 --repeat 不能同时使用")
		return 2
	}
	if opts.repeat < 1 {
		fmt.Fprintln(os.Stderr, "错误：--repeat 需 >= 1")
		return 2
	}
	if len(opts.team) == 0 {
		// 与单次运行一致：无队伍参数时尝试读取同目录 team.txt（批量任务缺 team 时作为默认队伍）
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
	}

	base := defaultTask(opts)
	var tasks []batchTask
	if opts.batch != "" {
		rows, err := loadBatchFile(opts.batch)
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误：读取批量任务文件失败："+err.Error())
			return 2
		}
		if len(rows) == 0 {
			fmt.Fprintln(os.Stderr, "错误：批量任务文件为空")
			return 2
		}
		for i, m := range rows {
			t, err := applyTask(base, m, i)
			if err != nil {
				fmt.Fprintln(os.Stderr, "错误："+err.Error())
				return 2
			}
			if len(t.Team) == 0 {
				fmt.Fprintf(os.Stderr, "错误：第 %d 条任务缺少队伍（team）\n", i+1)
				return 2
			}
			tasks = append(tasks, t)
		}
	} else {
		for i := 0; i < opts.repeat; i++ {
			t := base
			t.Seed = opts.seed + i
			t.Tag = fmt.Sprintf("#%d", i+1)
			tasks = append(tasks, t)
		}
	}

	jobs := opts.jobs
	if jobs <= 0 {
		jobs = runtime.NumCPU()
	}
	if jobs > len(tasks) {
		jobs = len(tasks)
	}
	if jobs < 1 {
		jobs = 1
	}

	// 多 runtime 并发时堆对象多，默认 GOGC=100 会让 GC 频繁抢占 CPU；
	// 批量模拟内存宽裕一些，放宽 GC 阈值换取吞吐（结束后恢复）。
	prevGC := debug.SetGCPercent(400)
	defer debug.SetGCPercent(prevGC)

	results := make([]batchResult, len(tasks))
	taskCh := make(chan int)
	var wg sync.WaitGroup
	t0 := time.Now()
	for w := 0; w < jobs; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			vm, err := initWorkerVM(customRaw)
			if err != nil {
				for idx := range taskCh {
					results[idx] = batchResult{Index: idx, Tag: tasks[idx].Tag, Seed: tasks[idx].Seed, Error: err.Error()}
				}
				return
			}
			if len(policyJSON) > 0 {
				if _, e := vm.RunString("window.__cliSetPolicy(" + string(policyJSON) + ")"); e != nil {
					for idx := range taskCh {
						results[idx] = batchResult{Index: idx, Tag: tasks[idx].Tag, Seed: tasks[idx].Seed, Error: e.Error()}
					}
					return
				}
			}
			for idx := range taskCh {
				results[idx] = execTask(vm, idx, tasks[idx])
			}
		}()
	}
	for i := range tasks {
		taskCh <- i
	}
	close(taskCh)
	wg.Wait()
	wall := time.Since(t0).Seconds()

	if opts.jsonOut {
		b, err := json.MarshalIndent(results, "", "  ")
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误：输出 JSON 失败："+err.Error())
			return 1
		}
		fmt.Println(string(b))
		return 0
	}

	okCount := 0
	var sumDmg, sumDPS, sumCycles float64
	wins, fails, timeouts := 0, 0, 0
	for i, r := range results {
		if r.Error != "" {
			fmt.Printf("[%d/%d] %s seed=%d 失败：%s\n", i+1, len(results), r.Tag, r.Seed, r.Error)
			continue
		}
		okCount++
		fmt.Printf("[%d/%d] %s seed=%d %s 轮次 %.2f 伤害 %s DPS %s\n",
			i+1, len(results), r.Tag, r.Seed, r.ResultName, r.Cycles,
			fmtComma(r.TotalDamage), fmtComma(r.DPSPerCycle))
		if r.Report != "" {
			fmt.Println(r.Report)
		}
		sumDmg += r.TotalDamage
		sumDPS += r.DPSPerCycle
		sumCycles += r.Cycles
		switch r.ResultName {
		case "胜利":
			wins++
		case "失败":
			fails++
		case "超时":
			timeouts++
		}
	}
	if okCount > 0 {
		fmt.Println(strings.Repeat("-", 62))
		line := fmt.Sprintf("汇总：%d 场（胜利 %d / 失败 %d / 超时 %d）", len(results), wins, fails, timeouts)
		if len(results) > okCount {
			line += fmt.Sprintf("，失败 %d 场", len(results)-okCount)
		}
		fmt.Println(line)
		fmt.Printf("平均伤害 %s · 平均 DPS %s · 平均轮次 %.2f\n",
			fmtComma(sumDmg/float64(okCount)), fmtComma(sumDPS/float64(okCount)), sumCycles/float64(okCount))
	}
	fmt.Printf("并行：%d 线程 · %d 场 · 墙钟 %.3fs (平均 %.2f ms/场)\n",
		jobs, len(results), wall, wall/float64(len(results))*1000)
	return 0
}
