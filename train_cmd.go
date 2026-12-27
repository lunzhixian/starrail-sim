package main

// 命令行版策略训练：Go 侧实现策略网络前向/反向/Adam/精英搜索（速度快），
// 战斗引擎通过内嵌 goja 复用 app/assets/engine.js，保证与网页/APK/Python 同规则。

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/dop251/goja"
)

const (
	trObsDim = 40
	trHid    = 64
	trNParam = 6979
	trPW1    = 0
	trPB1    = trPW1 + trHid*trObsDim // 2560
	trPW2    = trPB1 + trHid          // 2624
	trPB2    = trPW2 + trHid*trHid    // 6720
	trPW3    = trPB2 + trHid          // 6784
	trPB3    = trPW3 + 3*trHid        // 6976
)

type trainSummary struct {
	Win       float64 `json:"win"`
	Cycles    float64 `json:"cycles"`
	Damage    float64 `json:"damage"`
	Reward    float64 `json:"reward"`
	WinCycles float64 `json:"win_cycles"`
}

type trainOutput struct {
	Baseline  trainSummary   `json:"baseline"`
	Policy    trainSummary   `json:"policy"`
	Final     trainSummary   `json:"final"`
	Weights   []float64      `json:"weights"`
	Cfg       map[string]any `json:"cfg"`
	Hyper     map[string]any `json:"hyper"`
	History   []any          `json:"history"`
	ElapsedMs float64        `json:"elapsedMs"`
}

// ---------------- 随机数与网络（与 app/assets/rl.js 完全同布局/同公式） ----------------

type trng struct{ a uint32 }

func newRng(seed uint32) *trng { return &trng{a: seed} }

func (r *trng) next() float64 {
	r.a += 0x6D2B79F5
	t := r.a
	t = (t ^ (t >> 15)) * (t | 1)
	t = (t + ((t ^ (t >> 7)) * (61 | t))) ^ t
	return float64(t^(t>>14)) / 4294967296.0
}

func initWeights(seed uint32) []float64 {
	rng := newRng(seed)
	w := make([]float64, trNParam)
	p := 0
	fill := func(count, fanIn int) {
		bound := 1.0 / math.Sqrt(float64(fanIn))
		for i := 0; i < count; i++ {
			w[p] = (rng.next()*2 - 1) * bound
			p++
		}
	}
	fill(trHid*trObsDim, trObsDim)
	fill(trHid, trObsDim)
	fill(trHid*trHid, trHid)
	fill(trHid, trHid)
	fill(3*trHid, trHid)
	fill(3, trHid)
	return w
}

type fwdCache struct {
	h1, h2 [trHid]float64
	p      [3]float64
}

func trForward(w, obs []float64, mask int, c *fwdCache) {
	var s float64
	for j := 0; j < trHid; j++ {
		s = w[trPB1+j]
		off := trPW1 + j*trObsDim
		for i := 0; i < trObsDim; i++ {
			s += w[off+i] * obs[i]
		}
		if s > 0 {
			c.h1[j] = s
		} else {
			c.h1[j] = 0
		}
	}
	for j := 0; j < trHid; j++ {
		s = w[trPB2+j]
		off := trPW2 + j*trHid
		for i := 0; i < trHid; i++ {
			s += w[off+i] * c.h1[i]
		}
		if s > 0 {
			c.h2[j] = s
		} else {
			c.h2[j] = 0
		}
	}
	var z [3]float64
	for k := 0; k < 3; k++ {
		s = w[trPB3+k]
		off := trPW3 + k*trHid
		for i := 0; i < trHid; i++ {
			s += w[off+i] * c.h2[i]
		}
		if mask&(1<<k) != 0 {
			z[k] = s
		} else {
			z[k] = -1e9
		}
	}
	mx := math.Max(z[0], math.Max(z[1], z[2]))
	sum := 0.0
	for k := 0; k < 3; k++ {
		c.p[k] = math.Exp(z[k] - mx)
		sum += c.p[k]
	}
	for k := 0; k < 3; k++ {
		c.p[k] /= sum
	}
}

func firstLegal(mask int) int {
	for k := 0; k < 3; k++ {
		if mask&(1<<k) != 0 {
			return k
		}
	}
	return 0
}

func trBackward(w, grad []float64, c *fwdCache, obs []float64, dZ [3]float64) {
	var dH1, dH2 [trHid]float64
	for k := 0; k < 3; k++ {
		dz := dZ[k]
		if dz == 0 {
			continue
		}
		off := trPW3 + k*trHid
		for i := 0; i < trHid; i++ {
			grad[off+i] += dz * c.h2[i]
			dH2[i] += dz * w[off+i]
		}
		grad[trPB3+k] += dz
	}
	for j := 0; j < trHid; j++ {
		if c.h2[j] <= 0 {
			continue
		}
		d := dH2[j]
		if d == 0 {
			continue
		}
		off := trPW2 + j*trHid
		for i := 0; i < trHid; i++ {
			grad[off+i] += d * c.h1[i]
			dH1[i] += d * w[off+i]
		}
		grad[trPB2+j] += d
	}
	for j := 0; j < trHid; j++ {
		if c.h1[j] <= 0 {
			continue
		}
		d := dH1[j]
		if d == 0 {
			continue
		}
		off := trPW1 + j*trObsDim
		for i := 0; i < trObsDim; i++ {
			grad[off+i] += d * obs[i]
		}
		grad[trPB1+j] += d
	}
}

func trSelect(w, obs []float64, mask int, deterministic bool, rng *trng, epsilon float64, c *fwdCache) int {
	if !deterministic && epsilon > 0 {
		if rng.next() < epsilon {
			var legal [3]int
			n := 0
			for q := 0; q < 3; q++ {
				if mask&(1<<q) != 0 {
					legal[n] = q
					n++
				}
			}
			if n > 0 {
				return legal[int(rng.next()*float64(n))]
			}
		}
	}
	trForward(w, obs, mask, c)
	if deterministic {
		a := firstLegal(mask)
		best := -1.0
		for k := 0; k < 3; k++ {
			if mask&(1<<k) == 0 {
				continue
			}
			if c.p[k] > best {
				best = c.p[k]
				a = k
			}
		}
		return a
	}
	rv := rng.next()
	cum := 0.0
	a := firstLegal(mask)
	for j := 0; j < 3; j++ {
		if mask&(1<<j) == 0 {
			continue
		}
		cum += c.p[j]
		a = j
		if rv < cum {
			break
		}
	}
	return a
}

func trAddCEGrad(w, grad, obs []float64, mask, a int, scale float64) {
	var c fwdCache
	trForward(w, obs, mask, &c)
	var dZ [3]float64
	for k := 0; k < 3; k++ {
		if mask&(1<<k) == 0 {
			continue
		}
		target := 0.0
		if k == a {
			target = 1.0
		}
		dZ[k] = (c.p[k] - target) * scale
	}
	trBackward(w, grad, &c, obs, dZ)
}

func trAddPolicyGrad(w, grad, obs []float64, mask, a int, advWeight, entWeight, epsilon float64) {
	var c fwdCache
	trForward(w, obs, mask, &c)
	H := 0.0
	for k := 0; k < 3; k++ {
		if c.p[k] > 0 {
			H -= c.p[k] * math.Log(c.p[k])
		}
	}
	selfScale := 1.0
	if epsilon > 0 {
		nLegal := 0
		for q := 0; q < 3; q++ {
			if mask&(1<<q) != 0 {
				nLegal++
			}
		}
		if nLegal < 1 {
			nLegal = 1
		}
		pe := (1-epsilon)*c.p[a] + epsilon/float64(nLegal)
		if pe > 1e-12 {
			selfScale = (1 - epsilon) * c.p[a] / pe
		} else {
			selfScale = 0
		}
	}
	var dZ [3]float64
	for k := 0; k < 3; k++ {
		if mask&(1<<k) == 0 {
			continue
		}
		pk := c.p[k]
		if pk <= 0 && k != a {
			continue
		}
		target := 0.0
		if k == a {
			target = 1.0
		}
		g := advWeight * selfScale * (pk - target)
		if entWeight != 0 && pk > 0 {
			g += entWeight * pk * (math.Log(pk) + H)
		}
		dZ[k] = g
	}
	trBackward(w, grad, &c, obs, dZ)
}

func trAdamStep(w, grad, m, v []float64, adamT *int, lr, clipNorm float64) {
	scale := 1.0
	if clipNorm > 0 {
		s := 0.0
		for i := 0; i < trNParam; i++ {
			s += grad[i] * grad[i]
		}
		norm := math.Sqrt(s)
		if norm > clipNorm {
			scale = clipNorm / norm
		}
	}
	*adamT++
	t := float64(*adamT)
	b1, b2, eps := 0.9, 0.999, 1e-8
	bc1 := 1 - math.Pow(b1, t)
	bc2 := 1 - math.Pow(b2, t)
	for i := 0; i < trNParam; i++ {
		g := grad[i] * scale
		mi := b1*m[i] + (1-b1)*g
		vi := b2*v[i] + (1-b2)*g*g
		m[i] = mi
		v[i] = vi
		w[i] -= lr * (mi / bc1) / (math.Sqrt(vi/bc2) + eps)
	}
	for i := 0; i < trNParam; i++ {
		grad[i] = 0
	}
}

func trPerturb(w []float64, sigma float64, rng *trng) []float64 {
	out := make([]float64, trNParam)
	for i := 0; i < trNParam; i++ {
		u := rng.next()
		if u < 1e-12 {
			u = 1e-12
		}
		v := rng.next()
		z := math.Sqrt(-2*math.Log(u)) * math.Cos(2*math.Pi*v)
		out[i] = w[i] + sigma*z
	}
	return out
}

// ---------------- goja 环境包装 ----------------

type stepInfo struct {
	Obs    []float64 `json:"obs"`
	Mask   int       `json:"mask"`
	Base   int       `json:"base"`
	Done   bool      `json:"done"`
	Reward float64   `json:"reward"`
	Damage float64   `json:"damage"`
	Cycles float64   `json:"cycles"`
	Win    int       `json:"win"`
	Result string    `json:"result"`
}

type jsEnv struct {
	vm      *goja.Runtime
	startFn goja.Callable
	stepFn  goja.Callable
}

func newJsEnv(cfgJSON string, customRaw []byte) (*jsEnv, error) {
	vm := goja.New()
	vm.Set("window", vm.GlobalObject())
	for _, src := range []string{dataJS, engineJS, rlJS, bootstrapJS, cliTrainJS} {
		if _, err := vm.RunString(src); err != nil {
			return nil, fmt.Errorf("引擎初始化失败：%v", err)
		}
	}
	if len(customRaw) > 0 {
		if _, err := vm.RunString("window.__cliApplyCustom(" + string(customRaw) + ")"); err != nil {
			return nil, fmt.Errorf("应用自定义数据失败：%v", err)
		}
	}
	initFn, ok := goja.AssertFunction(vm.Get("__trInit"))
	if !ok {
		return nil, fmt.Errorf("训练接口 __trInit 不可用")
	}
	if _, err := initFn(goja.Undefined(), vm.ToValue(cfgJSON)); err != nil {
		return nil, err
	}
	startFn, _ := goja.AssertFunction(vm.Get("__trStart"))
	stepFn, _ := goja.AssertFunction(vm.Get("__trStep"))
	if startFn == nil || stepFn == nil {
		return nil, fmt.Errorf("训练环境接口不完整")
	}
	return &jsEnv{vm: vm, startFn: startFn, stepFn: stepFn}, nil
}

func (e *jsEnv) start(seed int) stepInfo {
	var si stepInfo
	v, err := e.startFn(goja.Undefined(), e.vm.ToValue(seed))
	if err != nil {
		panic(err)
	}
	if err := json.Unmarshal([]byte(v.String()), &si); err != nil {
		panic(err)
	}
	return si
}

func (e *jsEnv) step(a int) stepInfo {
	var si stepInfo
	v, err := e.stepFn(goja.Undefined(), e.vm.ToValue(a))
	if err != nil {
		panic(err)
	}
	if err := json.Unmarshal([]byte(v.String()), &si); err != nil {
		panic(err)
	}
	return si
}

// ---------------- 训练器 ----------------

type stepSample struct {
	Obs    []float64
	Mask   int
	Act    int
	Reward float64
}

type epResult struct {
	Reward float64
	Damage float64
	Cycles float64
	Win    int
}

type eliteEp struct {
	reward float64
	traj   []stepSample
}

type trainer struct {
	env       *jsEnv
	w, grad   []float64
	adamM     []float64
	adamV     []float64
	adamT     int
	logf      func(string)
	objective string
}

func newTrainer(env *jsEnv, seed uint32, logf func(string), objective string) *trainer {
	return &trainer{
		env: env, w: initWeights(seed),
		grad: make([]float64, trNParam), adamM: make([]float64, trNParam), adamV: make([]float64, trNParam),
		logf: logf, objective: objective,
	}
}

func copyWeights(w []float64) []float64 {
	out := make([]float64, len(w))
	copy(out, w)
	return out
}

func runPolicyEnv(env *jsEnv, w []float64, seed int, deterministic bool, epsilon float64, collect bool) (epResult, []stepSample) {
	rng := newRng(uint32(seed) ^ 0x2c1b3c6d)
	info := env.start(seed)
	total := 0.0
	var traj []stepSample
	steps := 0
	for !info.Done && steps < 400 {
		steps++
		var c fwdCache
		a := trSelect(w, info.Obs, info.Mask, deterministic, rng, epsilon, &c)
		var smp stepSample
		if collect {
			smp = stepSample{Obs: append([]float64(nil), info.Obs...), Mask: info.Mask, Act: a}
		}
		info = env.step(a)
		total += info.Reward
		if collect {
			smp.Reward = info.Reward
			traj = append(traj, smp)
		}
	}
	return epResult{Reward: total, Damage: info.Damage, Cycles: info.Cycles, Win: info.Win}, traj
}

func (t *trainer) runPolicyW(w []float64, seed int, deterministic bool, epsilon float64, collect bool) (epResult, []stepSample) {
	return runPolicyEnv(t.env, w, seed, deterministic, epsilon, collect)
}

func runBaselineEnv(env *jsEnv, seed int) epResult {
	info := env.start(seed)
	total := 0.0
	steps := 0
	for !info.Done && steps < 400 {
		steps++
		info = env.step(info.Base)
		total += info.Reward
	}
	return epResult{Reward: total, Damage: info.Damage, Cycles: info.Cycles, Win: info.Win}
}

func (t *trainer) runBaseline(seed int) epResult { return runBaselineEnv(t.env, seed) }

func aggResults(rs []epResult) trainSummary {
	n := float64(len(rs))
	if n < 1 {
		n = 1
	}
	var win, cyc, wcyc, dmg, rew float64
	wn := 0
	for _, r := range rs {
		win += float64(r.Win)
		cyc += r.Cycles
		dmg += r.Damage
		rew += r.Reward
		if r.Win > 0 {
			wcyc += r.Cycles
			wn++
		}
	}
	wc := cyc / n
	if wn > 0 {
		wc = wcyc / float64(wn)
	}
	return trainSummary{Win: win / n, Cycles: cyc / n, WinCycles: wc, Damage: dmg / n, Reward: rew / n}
}

type parallelPool struct {
	envs []*jsEnv
}

func (p *parallelPool) run(total int, fn func(env *jsEnv, i int)) {
	if total <= 0 {
		return
	}
	n := len(p.envs)
	if n < 1 {
		n = 1
	}
	if n > total {
		n = total
	}
	if n == 1 {
		for i := 0; i < total; i++ {
			fn(p.envs[0], i)
		}
		return
	}
	ch := make(chan int)
	var wg sync.WaitGroup
	for w := 0; w < n; w++ {
		wg.Add(1)
		go func(env *jsEnv) {
			defer wg.Done()
			for i := range ch {
				fn(env, i)
			}
		}(p.envs[w])
	}
	for i := 0; i < total; i++ {
		ch <- i
	}
	close(ch)
	wg.Wait()
}

func (p *parallelPool) evalBaseline(seeds []int) trainSummary {
	rs := make([]epResult, len(seeds))
	p.run(len(seeds), func(env *jsEnv, i int) {
		rs[i] = runBaselineEnv(env, seeds[i])
	})
	return aggResults(rs)
}

func (p *parallelPool) evalW(w []float64, seeds []int) trainSummary {
	rs := make([]epResult, len(seeds))
	p.run(len(seeds), func(env *jsEnv, i int) {
		r, _ := runPolicyEnv(env, w, seeds[i], true, 0, false)
		rs[i] = r
	})
	return aggResults(rs)
}

func (p *parallelPool) scoreW(w []float64, seeds []int) (float64, float64) {
	rs := make([]epResult, len(seeds))
	p.run(len(seeds), func(env *jsEnv, i int) {
		r, _ := runPolicyEnv(env, w, seeds[i], true, 0, false)
		rs[i] = r
	})
	sumR, sumD := 0.0, 0.0
	for _, r := range rs {
		sumR += r.Reward
		sumD += r.Damage
	}
	n := float64(len(seeds))
	if n < 1 {
		n = 1
	}
	return sumR / n, sumD / n
}

func (t *trainer) evalW(w []float64, seeds []int) trainSummary {
	return (&parallelPool{envs: []*jsEnv{t.env}}).evalW(w, seeds)
}

func (t *trainer) evalBaseline(seeds []int) trainSummary {
	return (&parallelPool{envs: []*jsEnv{t.env}}).evalBaseline(seeds)
}

func (t *trainer) scoreW(w []float64, seeds []int) (float64, float64) {
	return (&parallelPool{envs: []*jsEnv{t.env}}).scoreW(w, seeds)
}

func legalActions(mask int) []int {
	var out []int
	for q := 0; q < 3; q++ {
		if mask&(1<<q) != 0 {
			out = append(out, q)
		}
	}
	return out
}

func (t *trainer) collectBCParallel(p *parallelPool, bcEpisodes int, explore float64, seed int) ([]stepSample, []stepSample) {
	covEps := make([][]stepSample, bcEpisodes)
	p.run(bcEpisodes, func(env *jsEnv, idx int) {
		epSeed := seed + 1000 + idx
		rng := newRng(uint32(epSeed) ^ 0x2c1b3c6d)
		info := env.start(epSeed)
		var out []stepSample
		steps := 0
		for !info.Done && steps < 400 {
			steps++
			out = append(out, stepSample{Obs: append([]float64(nil), info.Obs...), Mask: info.Mask, Act: info.Base})
			a := info.Base
			if explore > 0 && rng.next() < explore {
				legal := legalActions(info.Mask)
				if len(legal) > 1 {
					a = legal[int(rng.next()*float64(len(legal)))]
				}
			}
			info = env.step(a)
		}
		covEps[idx] = out
	})
	var cov []stepSample
	for _, e := range covEps {
		cov = append(cov, e...)
	}
	ancEps := make([][]stepSample, 2)
	p.run(2, func(env *jsEnv, j int) {
		info := env.start(seed + 500 + j)
		var out []stepSample
		steps := 0
		for !info.Done && steps < 400 {
			steps++
			out = append(out, stepSample{Obs: append([]float64(nil), info.Obs...), Mask: info.Mask, Act: info.Base})
			info = env.step(info.Base)
		}
		ancEps[j] = out
	})
	var anchor []stepSample
	for _, e := range ancEps {
		anchor = append(anchor, e...)
	}
	return cov, anchor
}

func (t *trainer) anchorAcc(anchor []stepSample) float64 {
	if len(anchor) == 0 {
		return 1
	}
	ok := 0
	var c fwdCache
	for _, s := range anchor {
		// 确定性 argmax
		trForward(t.w, s.Obs, s.Mask, &c)
		a := firstLegal(s.Mask)
		best := -1.0
		for k := 0; k < 3; k++ {
			if s.Mask&(1<<k) == 0 {
				continue
			}
			if c.p[k] > best {
				best = c.p[k]
				a = k
			}
		}
		if a == s.Act {
			ok++
		}
	}
	return float64(ok) / float64(len(anchor))
}

func (t *trainer) bcTrain(samples []stepSample, anchor []stepSample, seed int) int {
	n := len(samples)
	if n == 0 {
		return 0
	}
	rng := newRng(uint32(seed + 7777))
	order := make([]int, n)
	for i := 0; i < n; i++ {
		order[i] = i
	}
	epochsDone := 0
	for ep := 0; ep < 100; ep++ {
		for i := n - 1; i > 0; i-- {
			j := int(rng.next() * float64(i+1))
			order[i], order[j] = order[j], order[i]
		}
		for off := 0; off < n; off += 128 {
			end := off + 128
			if end > n {
				end = n
			}
			inv := 1.0 / float64(end-off)
			for q := off; q < end; q++ {
				s := samples[order[q]]
				trAddCEGrad(t.w, t.grad, s.Obs, s.Mask, s.Act, inv)
			}
			trAdamStep(t.w, t.grad, t.adamM, t.adamV, &t.adamT, 0.003, 0)
		}
		epochsDone = ep + 1
		if ep >= 8 && t.anchorAcc(anchor) >= 0.999 {
			break
		}
	}
	return epochsDone
}

func (t *trainer) policyUpdate(batchEps []struct {
	res  epResult
	traj []stepSample
}, elite []eliteEp, lr, explore float64, eliteK int) []eliteEp {
	type item struct {
		o        []float64
		m, a     int
		advance  float64
	}
	var items []item
	const gamma = 0.99
	for _, ep := range batchEps {
		tr := ep.traj
		G := make([]float64, len(tr))
		g := 0.0
		for i := len(tr) - 1; i >= 0; i-- {
			g = tr[i].Reward + gamma*g
			G[i] = g
		}
		for i := range tr {
			items = append(items, item{o: tr[i].Obs, m: tr[i].Mask, a: tr[i].Act, advance: G[i]})
		}
	}
	if len(items) > 0 {
		mean := 0.0
		for _, it := range items {
			mean += it.advance
		}
		mean /= float64(len(items))
		va := 0.0
		for _, it := range items {
			d := it.advance - mean
			va += d * d
		}
		va /= float64(len(items))
		std := math.Sqrt(va)
		advW := 1.0 / (float64(len(items)) * (std + 1e-6))
		entW := 0.01 / float64(len(items))
		for _, it := range items {
			trAddPolicyGrad(t.w, t.grad, it.o, it.m, it.a, (it.advance-mean)*advW, entW, explore)
		}
		trAdamStep(t.w, t.grad, t.adamM, t.adamV, &t.adamT, lr, 1.0)
	}
	if eliteK > 0 && len(elite) > 0 {
		topN := (len(elite) + 1) / 2
		if topN < 1 {
			topN = 1
		}
		var sm []stepSample
		for i := 0; i < topN; i++ {
			sm = append(sm, elite[i].traj...)
		}
		if len(sm) > 0 {
			inv := 1.0 / float64(len(sm))
			for _, s := range sm {
				trAddCEGrad(t.w, t.grad, s.Obs, s.Mask, s.Act, inv)
			}
			trAdamStep(t.w, t.grad, t.adamM, t.adamV, &t.adamT, lr, 1.0)
		}
	}
	return elite
}

// ---------------- 外部入口与保存 ----------------

func loadPolicyWeights(path string) ([]float64, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("无法读取策略文件：%v", err)
	}
	var raw any
	if err := json.Unmarshal(b, &raw); err != nil {
		return nil, fmt.Errorf("策略文件不是合法 JSON（Go 单文件版支持 JSON 策略；.pt 请用 Python 版）：%v", err)
	}
	var arr []any
	switch v := raw.(type) {
	case []any:
		arr = v
	case map[string]any:
		if w, ok := v["weights"].([]any); ok && len(w) > 0 {
			arr = w
		} else if w, ok := v["bestWeights"].([]any); ok && len(w) > 0 {
			arr = w
		}
	}
	if len(arr) == 0 {
		return nil, fmt.Errorf("策略文件缺少 weights 数组：%s", path)
	}
	out := make([]float64, len(arr))
	for i, x := range arr {
		f, ok := x.(float64)
		if !ok {
			return nil, fmt.Errorf("策略权重第 %d 项不是数字", i)
		}
		out[i] = f
	}
	if len(out) != trNParam {
		return nil, fmt.Errorf("策略权重数量不符：需要 %d，实际 %d", trNParam, len(out))
	}
	return out, nil
}

func splitWeak(s string) []string {
	var out []string
	for _, p := range strings.FieldsFunc(s, func(r rune) bool { return r == ',' || r == '，' || r == '、' }) {
		p = strings.TrimSpace(p)
		if p != "" {
			out = append(out, p)
		}
	}
	return out
}

func readTeamFile(opts *cliOpts) {
	if len(opts.team) > 0 {
		return
	}
	tf := "team.txt"
	if exe, err := os.Executable(); err == nil {
		for i := len(exe) - 1; i >= 0; i-- {
			if exe[i] == '/' || exe[i] == '\\' {
				tf = exe[:i+1] + "team.txt"
				break
			}
		}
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

func runTrain(opts *cliOpts) int {
	readTeamFile(opts)
	if len(opts.team) == 0 {
		fmt.Fprintln(os.Stderr, "错误：--train 需要指定队伍（参数或 team.txt）")
		return 2
	}
	if opts.trainEpisodes < 0 || opts.trainBc < 0 || opts.trainEsIters < 0 || opts.trainBatch < 1 || opts.trainEsPop < 1 || opts.trainEsEvalN < 1 {
		fmt.Fprintln(os.Stderr, "错误：训练参数超出范围（局数/轮数需 >=0，批大小/候选数/评估局数需 >=1）")
		return 2
	}
	if opts.trainExplore < 0 || opts.trainExplore > 1 {
		fmt.Fprintln(os.Stderr, "错误：--train-explore 需在 0–1 之间")
		return 2
	}

	var customRaw []byte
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
	}

	cfg := map[string]any{
		"teamRaw":       opts.team,
		"enemy":         opts.enemy,
		"cycles":        opts.cycles,
		"hp":            opts.hp,
		"defense":       opts.edef,
		"res":           opts.res,
		"toughness":     opts.tough,
		"weakness":      splitWeak(opts.weak),
		"sp":            opts.sp,
		"eidolonsRaw":   opts.eidolons,
		"lcsRaw":        opts.lcs,
		"relicsRaw":     opts.relics,
		"relicMainsRaw": opts.relicMains,
		"level":         opts.level,
		"no_relic":      opts.noRelic,
		"seed":          opts.seed,
		"objective":     opts.trainObjective,
	}
	cfgJSON, _ := json.Marshal(cfg)
	t0 := time.Now()
	env, err := newJsEnv(string(cfgJSON), customRaw)
	if err != nil {
		fmt.Fprintln(os.Stderr, "错误："+err.Error())
		return 1
	}
	// 取回规范化的环境配置（解析角色/光锥/遗器后的配置），用于保存模型
	// __trInit 内部已经构建了 envCfg；这里通过再次调用内部逻辑不方便，改为让 JS 返回规范化配置
	// （见 cli_train.js 的 __trCfg 函数）。
	var envCfgForSave map[string]any
	if fn, ok := goja.AssertFunction(env.vm.Get("__trCfg")); ok {
		if v, e := fn(goja.Undefined()); e == nil {
			_ = json.Unmarshal([]byte(v.String()), &envCfgForSave)
		}
	}
	if envCfgForSave == nil {
		envCfgForSave = map[string]any{"team": opts.team, "enemy": opts.enemy, "cycles": opts.cycles, "seed": opts.seed, "objective": opts.trainObjective}
	}

	seed := opts.seed
	if seed == 0 {
		seed = 42
	}
	logf := func(s string) { fmt.Fprintln(os.Stderr, s) }
	tr := newTrainer(env, uint32(seed), logf, opts.trainObjective)
	// 并行工作环境：每个 worker 独立 goja 运行时（引擎非线程安全），RL 采样/评估/精英候选可并行
	nWorkers := opts.jobs
	if nWorkers <= 0 {
		nWorkers = runtime.NumCPU()
		if nWorkers > 4 {
			nWorkers = 4
		}
	}
	if nWorkers > 8 {
		nWorkers = 8
	}
	if nWorkers < 1 {
		nWorkers = 1
	}
	envs := []*jsEnv{env}
	for i := 1; i < nWorkers; i++ {
		e2, err := newJsEnv(string(cfgJSON), customRaw)
		if err != nil {
			fmt.Fprintln(os.Stderr, "错误：创建并行训练环境失败："+err.Error())
			return 1
		}
		envs = append(envs, e2)
	}
	pool := &parallelPool{envs: envs}
	evalSeeds := make([]int, opts.trainEvalN)
	for i := range evalSeeds {
		evalSeeds[i] = 9000 + i
	}
	esSeeds := make([]int, opts.trainEsEvalN)
	for i := range esSeeds {
		esSeeds[i] = 9000 + i
	}

	// BC 精确预热
	if opts.trainBc > 0 {
		cov, anchor := tr.collectBCParallel(pool, opts.trainBc, opts.trainExplore, seed)
		samples := make([]stepSample, 0, len(cov)+len(anchor)*3)
		samples = append(samples, cov...)
		for i := 0; i < 3; i++ {
			samples = append(samples, anchor...)
		}
		epUsed := tr.bcTrain(samples, anchor, seed)
		logf(fmt.Sprintf("BC 预热完成：样本 %d，%d 轮，基线一致率 %.1f%%", len(samples), epUsed, tr.anchorAcc(anchor)*100))
	}

	baselineStats := pool.evalBaseline(evalSeeds)
	curStats := pool.evalW(tr.w, evalSeeds)
	bestW := copyWeights(tr.w)
	bestStats := curStats
	history := []any{map[string]any{"tag": "BC后", "ep": 0, "baseline": baselineStats, "policy": curStats}}
	logf(fmt.Sprintf("基线 总伤 %.0f 奖励 %.3f | BC后 总伤 %.0f 奖励 %.3f",
		baselineStats.Damage, baselineStats.Reward, curStats.Damage, curStats.Reward))

	// RL + 精英回放
	var elite []eliteEp
	doneEp := 0
	nextEval := opts.trainEvalEvery
	if nextEval < 1 {
		nextEval = 1
	}
	batchSize := opts.trainBatch
	for doneEp < opts.trainEpisodes {
		b := batchSize
		if b > opts.trainEpisodes-doneEp {
			b = opts.trainEpisodes - doneEp
		}
		type batchEp struct {
			res  epResult
			traj []stepSample
		}
		batch := make([]batchEp, b)
		pool.run(b, func(env *jsEnv, bi int) {
			res, traj := runPolicyEnv(env, tr.w, seed+100000+doneEp+bi, false, opts.trainExplore, true)
			batch[bi] = batchEp{res: res, traj: traj}
		})
		// 转成 policyUpdate 需要的匿名结构类型（字段完全一致，可直接重建切片）
		updBatch := make([]struct {
			res  epResult
			traj []stepSample
		}, b)
		sumReward := 0.0
		for bi := 0; bi < b; bi++ {
			updBatch[bi].res = batch[bi].res
			updBatch[bi].traj = batch[bi].traj
			sumReward += batch[bi].res.Reward
			if opts.trainEliteK > 0 {
				elite = append(elite, eliteEp{reward: batch[bi].res.Reward, traj: batch[bi].traj})
			}
		}
		if opts.trainEliteK > 0 {
			// 简单插入排序按回报降序，保留前 K 条
			for i := 1; i < len(elite); i++ {
				for j := i; j > 0 && elite[j].reward > elite[j-1].reward; j-- {
					elite[j], elite[j-1] = elite[j-1], elite[j]
				}
			}
			if len(elite) > opts.trainEliteK {
				elite = elite[:opts.trainEliteK]
			}
		}
		elite = tr.policyUpdate(updBatch, elite, opts.trainLr, opts.trainExplore, opts.trainEliteK)
		doneEp += b
		if doneEp >= nextEval || doneEp >= opts.trainEpisodes {
			nextEval = doneEp + opts.trainEvalEvery
			ev := pool.evalW(tr.w, evalSeeds)
			history = append(history, map[string]any{"tag": "RL", "ep": doneEp, "baseline": baselineStats, "policy": ev})
			if ev.Reward > bestStats.Reward+1e-12 {
				bestStats = ev
				bestW = copyWeights(tr.w)
			}
			logf(fmt.Sprintf("RL %d/%d 训练批奖励 %.3f | 评估总伤 %.0f 奖励 %.3f",
				doneEp, opts.trainEpisodes, sumReward/float64(b), ev.Damage, ev.Reward))
		}
	}
	tr.w = copyWeights(bestW)

	// 精英搜索
	if opts.trainEsIters > 0 {
		bestScore, bestDmg := pool.scoreW(bestW, esSeeds)
		sigma := opts.trainEsSigma
		logf(fmt.Sprintf("精英搜索：初始 总伤 %.0f 奖励 %.3f", bestDmg, bestScore))
		type candScore struct {
			reward float64
			damage float64
		}
		for it := 1; it <= opts.trainEsIters; it++ {
			rng := newRng(uint32(seed*131 + it*997 + 17))
			cands := make([][]float64, opts.trainEsPop)
			for k := 0; k < opts.trainEsPop; k++ {
				cands[k] = trPerturb(bestW, sigma, rng)
			}
			scores := make([]candScore, len(cands))
			pool.run(len(cands), func(env *jsEnv, k int) {
				sc, dmg := 0.0, 0.0
				for _, sd := range esSeeds {
					r, _ := runPolicyEnv(env, cands[k], sd, true, 0, false)
					sc += r.Reward
					dmg += r.Damage
				}
				n := float64(len(esSeeds))
				if n < 1 {
					n = 1
				}
				scores[k] = candScore{reward: sc / n, damage: dmg / n}
			})
			improved := false
			bestIdx := -1
			for k := 0; k < len(cands); k++ {
				if scores[k].reward > bestScore+1e-9 {
					bestScore = scores[k].reward
					bestDmg = scores[k].damage
					bestIdx = k
					improved = true
				}
			}
			if bestIdx >= 0 {
				bestW = cands[bestIdx]
			}
			if !improved {
				sigma *= 0.85
				if sigma < 0.005 {
					sigma = 0.005
				}
			}
			if improved {
				tr.w = copyWeights(bestW)
				ev := pool.evalW(tr.w, evalSeeds)
				if ev.Reward > bestStats.Reward+1e-12 {
					bestStats = ev
				}
				history = append(history, map[string]any{"tag": "精英搜索", "ep": doneEp, "baseline": baselineStats, "policy": bestStats})
			}
			logf(fmt.Sprintf("精英 %d/%d 最佳 总伤 %.0f 奖励 %.3f 扰动 %.3f", it, opts.trainEsIters, bestDmg, bestScore, sigma))
		}
	}
	tr.w = copyWeights(bestW)
	finalStats := pool.evalW(tr.w, evalSeeds)
	if finalStats.Reward > bestStats.Reward+1e-12 {
		bestStats = finalStats
	}

	weightsOut := make([]float64, trNParam)
	for i := range tr.w {
		weightsOut[i] = tr.w[i]
	}
	wall := time.Since(t0).Seconds()

	name := strings.TrimSuffix(opts.trainSave, ".json")
	epoch := time.Now().UnixMilli()
	hyper := map[string]any{
		"episodes": opts.trainEpisodes, "bcEpisodes": opts.trainBc, "batch": opts.trainBatch,
		"lr": opts.trainLr, "entropy": 0.01, "explore": opts.trainExplore, "objective": opts.trainObjective,
		"gamma": 0.99, "seed": seed, "evalEvery": opts.trainEvalEvery, "evalN": opts.trainEvalN,
		"eliteK": opts.trainEliteK, "esIters": opts.trainEsIters, "esPop": opts.trainEsPop,
		"esEvalN": opts.trainEsEvalN, "esSigma": opts.trainEsSigma,
	}
	ckpt := map[string]any{
		"v": 1, "name": name, "createdAt": epoch, "savedAt": epoch,
		"cfg": envCfgForSave, "hyper": hyper,
		"progress":    map[string]any{"bcDone": opts.trainBc > 0, "episodesDone": doneEp, "esDone": opts.trainEsIters},
		"weights":     weightsOut, "bestWeights": weightsOut,
		"bestEval":    map[string]any{"baseline": baselineStats, "policy": bestStats},
		"lastEval":    map[string]any{"baseline": baselineStats, "policy": bestStats},
		"history":     history,
		"source":      "cli-train", "engineVersion": appVersion,
	}
	rawOut, err := json.Marshal(ckpt)
	if err != nil {
		fmt.Fprintln(os.Stderr, "错误：序列化模型失败："+err.Error())
		return 1
	}
	if err := os.WriteFile(opts.trainSave, rawOut, 0o644); err != nil {
		fmt.Fprintln(os.Stderr, "错误：写入模型失败："+err.Error())
		return 1
	}

	damagePct := 0.0
	if baselineStats.Damage > 0 {
		damagePct = (bestStats.Damage/baselineStats.Damage - 1) * 100
	}
	if opts.jsonOut {
		b, _ := json.MarshalIndent(map[string]any{
			"baseline": baselineStats, "policy": bestStats, "final": finalStats,
			"damage_gain_percent": damagePct, "save": opts.trainSave,
			"episodes": opts.trainEpisodes, "elapsed": wall,
		}, "", "  ")
		fmt.Println(string(b))
		return 0
	}
	fmt.Printf("训练完成：%d 局 RL + %d 轮精英搜索 · 用时 %.2fs\n", opts.trainEpisodes, opts.trainEsIters, wall)
	fmt.Printf("基线（内置启发式）：总伤 %.0f · 奖励 %.3f · 胜率 %.0f%% · 平均轮次 %.2f\n",
		baselineStats.Damage, baselineStats.Reward, baselineStats.Win*100, baselineStats.Cycles)
	fmt.Printf("训练策略（确定性）：总伤 %.0f · 奖励 %.3f · 胜率 %.0f%% · 平均轮次 %.2f\n",
		bestStats.Damage, bestStats.Reward, bestStats.Win*100, bestStats.Cycles)
	fmt.Printf("最高伤害提升：%+.1f%% · 模型已保存到 %s\n", damagePct, opts.trainSave)
	fmt.Printf("使用模型模拟：starrail-sim \"%s\" --enemy \"%s\" --policy %s\n",
		strings.Join(opts.team, ", "), firstNonEmpty(opts.enemy, "标准靶子"), opts.trainSave)
	return 0
}

func firstNonEmpty(a, b string) string {
	if a != "" {
		return a
	}
	return b
}
