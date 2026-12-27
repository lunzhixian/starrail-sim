/* 命令行版策略训练（与网页/APK 同算法：BC 精确预热 + REINFORCE + 精英轨迹回放 + 精英搜索）
 * 在 goja 中运行：依赖 data.js / engine.js / rl.js 已加载到 window。
 * 输出单一 JSON 字符串，供 Go 侧保存模型与打印摘要。
 */
(function () {
  'use strict';
  var ACTIONS = ['basic', 'skill', 'ult'];
  var ACT_TO_IDX = { basic: 0, skill: 1, ult: 2 };

  function log(s) {
    try { if (window.__goLog) window.__goLog(String(s)); } catch (e) {}
  }
  function splitTeam(parts) {
    var out = [];
    (parts || []).forEach(function (p) {
      String(p).split(/[,，、\s]+/).forEach(function (s) { if (s) out.push(s); });
    });
    return out;
  }
  function kv(list) {
    var out = {};
    (list || []).forEach(function (it) {
      var s = String(it), i = s.indexOf('=');
      if (i >= 0) out[s.slice(0, i).trim()] = s.slice(i + 1).trim();
    });
    return out;
  }
  function normKeyMap(m, idx) {
    var out = {};
    Object.keys(m).forEach(function (k) {
      var nk = k;
      try { nk = window.SRSim.resolveName(k, idx, '角色'); } catch (e) { nk = k; }
      out[nk] = m[k];
    });
    return out;
  }

  function buildEnvCfg(c) {
    var S = window.SRSim;
    var idxC = S.buildIndex(window.SR_CHARACTERS);
    var team = splitTeam(c.teamRaw && c.teamRaw.length ? c.teamRaw : c.team);
    if (team.length > 4) team = team.slice(0, 4);
    team = team.map(function (n) { return S.resolveName(n, idxC, '角色'); });

    var eids = normKeyMap(kv(c.eidolonsRaw), idxC);
    var lcRaw = kv(c.lcsRaw), lcs = {};
    (c.lcsRaw || []).forEach(function (x) {
      if (String(x).indexOf('=') < 0 && String(x).trim()) team.forEach(function (n) { lcRaw[n] = String(x).trim(); });
    });
    Object.keys(lcRaw).forEach(function (k) {
      var nk = k;
      try { nk = S.resolveName(k, idxC, '角色'); } catch (e) { nk = k; }
      lcs[nk] = lcRaw[k];
    });

    var relicRaw = normKeyMap(kv(c.relicsRaw), idxC), relics = {};
    Object.keys(relicRaw).forEach(function (n) {
      var obj = {};
      String(relicRaw[n]).split('+').forEach(function (p) {
        p = p.trim(); if (!p) return;
        var last = p.slice(-1);
        if (last === '4') obj['4pc'] = p.slice(0, -1);
        else if (last === '2') obj['2pc'] = p.slice(0, -1);
        else if (!obj['2pc']) obj['2pc'] = p;
      });
      relics[n] = obj;
    });
    var mainRaw = normKeyMap(kv(c.relicMainsRaw), idxC);
    Object.keys(mainRaw).forEach(function (n) {
      var slots = ['body', 'boots', 'orb', 'rope'];
      var vals = String(mainRaw[n]).split(',').map(function (s) { return s.trim(); }).filter(function (s) { return s; });
      relics[n] = relics[n] || {};
      relics[n].main = {};
      vals.forEach(function (v, i) { if (slots[i]) relics[n].main[slots[i]] = v; });
    });

    var envCfg = {
      team: team,
      enemy: c.enemy || '标准靶子',
      cycles: Number(c.cycles) || 10,
      seed: Number(c.seed) || 42,
      objective: c.objective === 'speed' ? 'speed' : 'damage',
      eidolons: eids,
      lightcones: lcs,
      relics: relics,
      level: Number(c.level) || 80,
      no_relic: !!c.no_relic
    };
    if (c.hp !== undefined && c.hp !== null) envCfg.hp = Number(c.hp);
    if (c.defense !== undefined && c.defense !== null) envCfg.defense = Number(c.defense);
    if (c.toughness !== undefined && c.toughness !== null) envCfg.toughness = Number(c.toughness);
    if (c.res !== undefined && c.res !== null) envCfg.res = Number(c.res);
    if (c.weakness && c.weakness.length) envCfg.weakness = c.weakness.slice();
    envCfg._sp_raw = c.sp;
    return envCfg;
  }

  function agg(eps) {
    var n = Math.max(1, eps.length), win = 0, wc = 0, wcn = 0, dmg = 0, rew = 0, cyc = 0;
    for (var i = 0; i < eps.length; i++) {
      var e = eps[i];
      win += e.win; cyc += e.cycles; dmg += e.damage; rew += e.reward;
      if (e.win) { wc += e.cycles; wcn += 1; }
    }
    return {
      win: win / n, cycles: cyc / n,
      win_cycles: wcn ? wc / wcn : cyc / n,
      damage: dmg / n, reward: rew / n
    };
  }

  function evalSeedsOf(n) {
    var a = [];
    for (var i = 0; i < n; i++) a.push(9000 + i);
    return a;
  }

  // ---------------- Go 侧原生训练器的低层环境接口 ----------------
  // 每次返回 JSON：{obs:[40], mask, base, done, reward?, damage?, cycles?, win?, result?}
  var TR_CTX = null;
  function trArr(a) {
    var out = new Array(a.length);
    for (var i = 0; i < a.length; i++) out[i] = a[i];
    return out;
  }
  function trPack(obs) {
    var env = TR_CTX.env;
    var u = env.unit;
    var done = !env.battle || !u;
    var out = { obs: trArr(obs), mask: 0, base: 0, done: done };
    if (done) {
      var s = env.battle.summary();
      out.damage = s.total_damage; out.cycles = s.cycles;
      out.win = s.result === '胜利' ? 1 : 0; out.result = s.result;
    } else {
      out.mask = env.maskBits();
      out.base = env.baselineAction();
    }
    return out;
  }
  window.__trInit = function (cfgText) {
    var R = window.SRRL;
    if (!R) throw new Error('rl.js 未加载');
    var envCfg = buildEnvCfg(JSON.parse(cfgText));
    TR_CTX = { env: R.makeEnv(envCfg), envCfg: envCfg };
    return JSON.stringify({ nparam: R.NPARAM, obsDim: R.OBS_DIM });
  };
  window.__trStart = function (seed) {
    var obs = TR_CTX.env.reset(seed);
    return JSON.stringify(trPack(obs));
  };
  window.__trCfg = function () {
    if (!TR_CTX) return '{}';
    var c = TR_CTX.envCfg, out = {};
    for (var k in c) if (k !== '_sp_raw') out[k] = c[k];
    return JSON.stringify(out);
  };
  window.__trStep = function (a) {
    var r = TR_CTX.env.step(a);
    var out = trPack(r.obs);
    out.reward = r.reward;
    return JSON.stringify(out);
  };

  window.__cliTrain = function (cfgText) {
    var R = window.SRRL;
    if (!R) throw new Error('rl.js 未加载');
    var c = JSON.parse(cfgText);
    var envCfg = buildEnvCfg(c);
    var env = R.makeEnv(envCfg);
    var seed = envCfg.seed || 42;
    var bcEpisodes = Math.max(0, Math.floor(c.bcEpisodes !== undefined ? c.bcEpisodes : 24));
    var explore = c.explore !== undefined ? Number(c.explore) : 0.3;
    if (!(explore >= 0 && explore <= 1)) explore = 0.3;
    var lr = Number(c.lr) || 0.0003;
    var episodes = Math.max(0, Math.floor(c.episodes !== undefined ? c.episodes : 120));
    var batch = Math.max(1, Math.min(64, Math.floor(c.batch || 16)));
    var eliteK = Math.max(0, Math.floor(c.eliteK !== undefined ? c.eliteK : 8));
    var evalEvery = Math.max(1, Math.floor(c.evalEvery || 60));
    var evalN = Math.max(1, Math.min(50, Math.floor(c.evalN || 10)));
    var esIters = Math.max(0, Math.floor(c.esIters !== undefined ? c.esIters : 10));
    var esPop = Math.max(1, Math.min(32, Math.floor(c.esPop || 4)));
    var esEvalN = Math.max(1, Math.min(50, Math.floor(c.esEvalN || 8)));
    var esSigma = Number(c.esSigma) || 0.05;

    var w = R.initWeights(seed);
    var grad = new Float64Array(R.NPARAM);
    var scratch = R.makeScratch();
    var adam = { m: new Float64Array(R.NPARAM), v: new Float64Array(R.NPARAM), t: 0 };
    var t0 = Date.now();
    var evalSeeds = evalSeedsOf(evalN);
    var esSeeds = evalSeedsOf(esEvalN);

    function evalPolicy(weights, baseline) {
      var eps = [];
      for (var i = 0; i < evalSeeds.length; i++) {
        eps.push(R.rollout(env, baseline ? null : weights, {
          seed: evalSeeds[i], baseline: !!baseline, deterministic: true, collect: false
        }));
      }
      return agg(eps);
    }
    function scoreOn(weights, seeds) {
      var s = 0, d = 0, wc = 0;
      for (var i = 0; i < seeds.length; i++) {
        var e = R.rollout(env, weights, { seed: seeds[i], deterministic: true, collect: false });
        s += e.reward; d += e.damage; wc += e.win;
      }
      var n = Math.max(1, seeds.length);
      return { reward: s / n, damage: d / n, win: wc / n };
    }

    // ---------------- BC 精确预热 ----------------
    var samples = [], anchor = [];
    for (var k = 0; k < bcEpisodes; k++) {
      var ep = R.rollout(env, null, { seed: seed + 1000 + k, baseline: true, coverage: true, epsilon: explore, collect: true });
      for (var q = 0; q < ep.traj.length; q++) samples.push(ep.traj[q]);
    }
    if (bcEpisodes > 0) {
      for (var j = 0; j < 2; j++) {
        var aep = R.rollout(env, null, { seed: seed + 500 + j, baseline: true, coverage: false, collect: true });
        for (var q2 = 0; q2 < aep.traj.length; q2++) anchor.push(aep.traj[q2]);
      }
      for (var q3 = 0; q3 < anchor.length; q3++) { samples.push(anchor[q3]); samples.push(anchor[q3]); }
      var n = samples.length;
      if (n) {
        var rng = R.mulberry32((seed + 7777) >>> 0);
        var order = [];
        for (var i0 = 0; i0 < n; i0++) order.push(i0);
        function anchorAcc() {
          if (!anchor.length) return 1;
          var ok = 0;
          for (var i1 = 0; i1 < anchor.length; i1++) {
            var st = anchor[i1];
            if (R.selectAction(w, st.o, st.m, true, null, 0).a === st.a) ok++;
          }
          return ok / anchor.length;
        }
        for (var epc = 0; epc < 100; epc++) {
          for (var i2 = n - 1; i2 > 0; i2--) {
            var j2 = Math.floor(rng() * (i2 + 1));
            var tmp = order[i2]; order[i2] = order[j2]; order[j2] = tmp;
          }
          for (var off = 0; off < n; off += 128) {
            var end = Math.min(n, off + 128), inv = 1 / (end - off);
            grad.fill(0);
            for (var q4 = off; q4 < end; q4++) {
              var s4 = samples[order[q4]];
              R.addCEGrad(w, grad, s4.o, s4.m, s4.a, inv, scratch);
            }
            R.adamStep(w, grad, adam, 0.003, 0);
          }
          if (epc >= 8 && anchorAcc() >= 0.999) break;
        }
        log('BC 预热完成：样本 ' + n + '，基线一致率 ' + (anchorAcc() * 100).toFixed(1) + '%');
      }
    }

    var baselineStats = evalPolicy(null, true);
    var curStats = evalPolicy(w, false);
    var bestW = Float64Array.from(w);
    var bestStats = curStats;
    var history = [{ tag: 'BC后', ep: 0, baseline: baselineStats, policy: curStats }];
    log('基线 总伤 ' + baselineStats.damage.toFixed(0) + ' 奖励 ' + baselineStats.reward.toFixed(3) +
      ' | BC后 总伤 ' + curStats.damage.toFixed(0) + ' 奖励 ' + curStats.reward.toFixed(3));

    // ---------------- REINFORCE + 精英回放 ----------------
    var elite = [];
    var doneEp = 0;
    var nextEval = evalEvery;
    function update(epsEp) {
      var items = [];
      for (var e = 0; e < epsEp.length; e++) {
        var tr = epsEp[e].traj || [];
        var G = new Array(tr.length), g = 0;
        for (var t = tr.length - 1; t >= 0; t--) { g = tr[t].r + 0.99 * g; G[t] = g; }
        for (var t2 = 0; t2 < tr.length; t2++) items.push({ o: tr[t2].o, m: tr[t2].m, a: tr[t2].a, adv: G[t2] });
      }
      var T = items.length;
      if (!T) return;
      var mean = 0, i;
      for (i = 0; i < T; i++) mean += items[i].adv;
      mean /= T;
      var va = 0;
      for (i = 0; i < T; i++) { var d = items[i].adv - mean; va += d * d; }
      va /= T;
      var std = Math.sqrt(va), advW = 1 / (T * (std + 1e-6)), entW = 0.01 / T;
      grad.fill(0);
      for (i = 0; i < T; i++) {
        var it = items[i];
        R.addPolicyGrad(w, grad, it.o, it.m, it.a, (it.adv - mean) * advW, entW, scratch, explore);
      }
      R.adamStep(w, grad, adam, lr, 1.0);
      if (eliteK > 0 && elite.length) {
        var top = elite.slice(0, Math.max(1, Math.ceil(elite.length / 2)));
        var sm = [];
        for (var ti = 0; ti < top.length; ti++) for (var sj = 0; sj < top[ti].traj.length; sj++) sm.push(top[ti].traj[sj]);
        if (sm.length) {
          grad.fill(0);
          var inv = 1 / sm.length;
          for (var si = 0; si < sm.length; si++) R.addCEGrad(w, grad, sm[si].o, sm[si].m, sm[si].a, inv, scratch);
          R.adamStep(w, grad, adam, lr, 1.0);
        }
      }
    }
    while (doneEp < episodes) {
      var b = Math.max(1, Math.min(batch, episodes - doneEp));
      var epsEp = [];
      for (var bi = 0; bi < b; bi++) {
        epsEp.push(R.rollout(env, w, { seed: seed + 100000 + doneEp + bi, deterministic: false, epsilon: explore, collect: true }));
      }
      if (eliteK > 0) {
        for (var ei = 0; ei < epsEp.length; ei++) elite.push({ reward: epsEp[ei].reward, traj: epsEp[ei].traj });
        elite.sort(function (x, y) { return y.reward - x.reward; });
        if (elite.length > eliteK) elite.length = eliteK;
      }
      update(epsEp);
      doneEp += b;
      if (doneEp >= nextEval || doneEp >= episodes) {
        nextEval = doneEp + evalEvery;
        var ev = evalPolicy(w, false);
        history.push({ tag: 'RL', ep: doneEp, baseline: baselineStats, policy: ev });
        if (ev.reward > bestStats.reward + 1e-12) { bestStats = ev; bestW = Float64Array.from(w); }
        log('RL ' + doneEp + '/' + episodes + ' 训练批奖励 ' + (epsEp.reduce(function (s, x) { return s + x.reward; }, 0) / epsEp.length).toFixed(3) +
          ' | 评估总伤 ' + ev.damage.toFixed(0) + ' 奖励 ' + ev.reward.toFixed(3));
      }
    }
    w = Float64Array.from(bestW);

    // ---------------- 精英搜索 ----------------
    if (esIters > 0) {
      var esBest = scoreOn(bestW, esSeeds);
      var sigma = esSigma;
      log('精英搜索：初始 总伤 ' + esBest.damage.toFixed(0) + ' 奖励 ' + esBest.reward.toFixed(3));
      for (var it2 = 1; it2 <= esIters; it2++) {
        var rng2 = R.mulberry32(((seed * 131 + it2 * 997 + 17) >>> 0));
        var improved = false;
        for (var kk = 0; kk < esPop; kk++) {
          var cand = R.perturbWeights(bestW, sigma, rng2);
          var sc = scoreOn(cand, esSeeds);
          if (sc.reward > esBest.reward + 1e-9) {
            esBest = sc; bestW = cand; improved = true;
          }
        }
        if (!improved) sigma = Math.max(0.005, sigma * 0.7);
        if (improved) {
          w = Float64Array.from(bestW);
          var ev2 = evalPolicy(w, false);
          if (ev2.reward > bestStats.reward + 1e-12) bestStats = ev2;
          history.push({ tag: '精英搜索', ep: doneEp, baseline: baselineStats, policy: bestStats });
        }
        log('精英 ' + it2 + '/' + esIters + ' 最佳总伤 ' + esBest.damage.toFixed(0) + ' 奖励 ' + esBest.reward.toFixed(3) + ' 扰动 ' + sigma.toFixed(3));
      }
    }
    w = Float64Array.from(bestW);
    var finalStats = evalPolicy(w, false);
    if (finalStats.reward > bestStats.reward + 1e-12) bestStats = finalStats;

    var weightsOut = [];
    for (var wi = 0; wi < R.NPARAM; wi++) weightsOut.push(Number(w[wi].toPrecision(9)));
    return JSON.stringify({
      baseline: baselineStats,
      policy: bestStats,
      final: finalStats,
      weights: weightsOut,
      cfg: {
        team: envCfg.team, enemy: envCfg.enemy, cycles: envCfg.cycles, seed: envCfg.seed,
        objective: envCfg.objective, hp: envCfg.hp, defense: envCfg.defense,
        toughness: envCfg.toughness, res: envCfg.res, weakness: envCfg.weakness,
        eidolons: envCfg.eidolons, lightcones: envCfg.lightcones, relics: envCfg.relics,
        level: envCfg.level, no_relic: envCfg.no_relic
      },
      hyper: {
        episodes: episodes, bcEpisodes: bcEpisodes, batch: batch, lr: lr,
        entropy: 0.01, explore: explore, objective: envCfg.objective, gamma: 0.99, seed: seed,
        evalEvery: evalEvery, evalN: evalN, eliteK: eliteK,
        esIters: esIters, esPop: esPop, esEvalN: esEvalN, esSigma: esSigma
      },
      history: history,
      elapsedMs: Date.now() - t0
    });
  };
})();
