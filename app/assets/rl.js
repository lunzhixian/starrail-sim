/* 崩铁战斗模拟器 · 强化学习环境与策略网络（纯 JS，主线程与 Web Worker 通用）
 *
 * 与 Python 版 gym_env.py / train.py 对齐：
 *   - 环境：每个 step = 一名角色的一次行动决策（普攻 / 战技 / 终结技），奖励与观测维度一致
 *   - 策略网络：40 → 64 → 64 → 3 的 MLP（ReLU），行为克隆（BC）+ REINFORCE 两阶段训练
 *   - 网络参数用单个 Float64Array 保存，Adam 优化器手写实现，可完整序列化保存/继续训练
 */
(function (global) {
  'use strict';

  var OBS_DIM = 40;
  var ACTIONS = ['basic', 'skill', 'ult'];
  var ACT_TO_IDX = { basic: 0, skill: 1, ult: 2 };
  var HIDDEN = 64;
  var CYCLE_AV = 150.0;

  // 参数布局：W1(64x40) b1(64) W2(64x64) b2(64) W3(3x64) b3(3)
  var P_W1 = 0;
  var P_B1 = P_W1 + HIDDEN * OBS_DIM;   // 2560
  var P_W2 = P_B1 + HIDDEN;             // 2624
  var P_B2 = P_W2 + HIDDEN * HIDDEN;    // 6720
  var P_W3 = P_B2 + HIDDEN;             // 6784
  var P_B3 = P_W3 + 3 * HIDDEN;         // 6976
  var NPARAM = P_B3 + 3;                // 6979

  function sim() { return global.SRSim; }

  function mulberry32(a) {
    a |= 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function zerosObs() { return new Float64Array(OBS_DIM); }

  // ---------------------------------------------------------------- 观测编码
  // 与 gym_env.build_obs 的 40 维特征逐项对应
  function buildObs(battle, unit) {
    var f = new Array(OBS_DIM);
    var i = 0;
    var enemies = battle.aliveEnemies();
    var allies = battle.aliveAllies();
    var main = enemies.length ? battle.pickTarget('single', unit)[0] : null;
    var eMaxHp = Math.max(1, battle.enemies.reduce(function (a, e) { return a + e.max_hp; }, 0));

    f[i++] = unit.hp / Math.max(1, unit.max_hp);                         // 0
    f[i++] = unit.stat('atk') / 4000;                                     // 1
    f[i++] = unit.effSpd() / 160;                                         // 2
    f[i++] = unit.energy / Math.max(1, unit.energy_max);                  // 3
    f[i++] = Math.min(1, unit.stat('crit_rate'));                         // 4
    f[i++] = unit.stat('crit_dmg') / 2;                                   // 5
    f[i++] = unit.stat('break_eff') / 2;                                  // 6
    f[i++] = unit.enhanced_basic > 0 ? 1 : 0;                             // 7
    f[i++] = battle.legalActions(unit).indexOf('ult') >= 0 ? 1 : 0;       // 8
    f[i++] = unit.ult_gate > 0
      ? Math.min(1, (unit.charges[unit.ult_gate_name] || 0) / Math.max(1, unit.ult_gate))
      : 0;                                                                // 9
    f[i++] = Math.min(1, unit.buffs.filter(function (b) {
      return b.active && b.kind === 'buff';
    }).length / 10);                                                      // 10
    f[i++] = unit.shield / Math.max(1, unit.max_hp);                      // 11

    f[i++] = battle.sp / 7;                                               // 12
    f[i++] = Math.min(1, battle.clock / Math.max(1, battle.max_cycles * CYCLE_AV)); // 13
    f[i++] = allies.length / 4;                                           // 14

    if (main) {
      f[i++] = main.hp / Math.max(1, main.max_hp);                        // 15
      f[i++] = main.toughness / Math.max(1, main.max_toughness);          // 16
      f[i++] = main.broken ? 1 : 0;                                       // 17
      f[i++] = battle.isWeak(main, unit.element) ? 1 : 0;                 // 18
      f[i++] = Math.max(-0.5, Math.min(1, battle.targetRes(main, unit.element))) / 0.5; // 19
      f[i++] = Math.min(1, Math.max(0, main.statPct('vuln')));            // 20
      f[i++] = Math.min(1, Math.max(0, -main.statPct('def')));            // 21
      f[i++] = Math.min(1, main.buffs.filter(function (b) {
        return b.active && b.kind === 'dot';
      }).length / 10);                                                    // 22
      f[i++] = (main.atk || 0) / 2000;                                    // 23
      f[i++] = main.effSpd() / 150;                                       // 24
    } else {
      for (var z = 0; z < 10; z++) f[i++] = 0;
    }
    f[i++] = enemies.length / 4;                                          // 25
    f[i++] = enemies.reduce(function (a, e) { return a + e.hp; }, 0) / eMaxHp; // 26
    f[i++] = enemies.some(function (e) { return e.broken; }) ? 1 : 0;     // 27

    if (allies.length) {
      f[i++] = allies.reduce(function (a, u) { return a + u.hp / Math.max(1, u.max_hp); }, 0) / allies.length; // 28
      f[i++] = allies.reduce(function (a, u) { return a + u.energy / Math.max(1, u.energy_max); }, 0) / allies.length; // 29
      f[i++] = Math.max.apply(null, allies.map(function (u) { return u.energy / Math.max(1, u.energy_max); })); // 30
      f[i++] = Math.min.apply(null, allies.map(function (u) { return u.hp / Math.max(1, u.max_hp); })); // 31
      var nb = 0;
      for (var k = 0; k < allies.length; k++) {
        nb += allies[k].buffs.filter(function (b) { return b.active && b.kind === 'buff'; }).length;
      }
      f[i++] = Math.min(1, nb / 20);                                      // 32
      f[i++] = Math.min(1, Math.max(0, unit.statPct('dmg')));             // 33
      f[i++] = Math.min(1, Math.max(0, unit.statPct('crit_dmg')));        // 34
      f[i++] = Math.min(1, Math.max(0, unit.statPct('break_eff')));       // 35
    } else {
      for (var z2 = 0; z2 < 8; z2++) f[i++] = 0;
    }

    f[i++] = battle.ult_events > 0 ? 1 : 0;                               // 36
    f[i++] = Math.min(1, battle.ult_events / 10);                         // 37
    f[i++] = battle.sp >= 6 ? 1 : 0;                                      // 38
    f[i++] = 1;                                                           // 39

    var out = new Float64Array(OBS_DIM);
    for (var q = 0; q < OBS_DIM; q++) out[q] = f[q];
    return out;
  }

  // ---------------------------------------------------------------- 环境
  // 与 gym_env.StarRailEnv 对齐：reset / legal mask / baseline action / step（奖励见 step）
  function makeEnv(cfg) {
    cfg = cfg || {};
    var S = sim();
    var C = global.SR_CHARACTERS || {};
    var E = global.SR_ENEMIES || {};
    var L = global.SR_LIGHTCONES || {};
    if (cfg.custom) {
      C = S.deepMerge(C, cfg.custom.characters || {});
      E = S.deepMerge(E, cfg.custom.enemies || {});
      L = S.deepMerge(L, cfg.custom.lightcones || {});
    }
    if (cfg.custom_panels) {
      var patch = {};
      Object.keys(cfg.custom_panels).forEach(function (nm) { patch[nm] = { custom_panel: cfg.custom_panels[nm] }; });
      C = S.deepMerge(C, patch);
    }
    var idxC = S.buildIndex(C), idxE = S.buildIndex(E), idxL = S.buildIndex(L);
    var names = (cfg.team || ['流萤', '忘归人', '阮·梅', '灵砂']).map(function (n) { return S.resolveName(n, idxC, '角色'); });
    var ename = S.resolveName(cfg.enemy || '标准靶子', idxE, '敌人');
    var cycles = Number(cfg.cycles) || 10;
    var objective = cfg.objective === 'speed' ? 'speed' : 'damage';

    var env = {
      cfg: cfg,
      cycles: cycles,
      objective: objective,
      battle: null,
      unit: null,
      totalEnemyHp: 1,
      lastAv: 0,
      steps: 0,

      reset: function (seed) {
        var relicsCfg = cfg.relics || {};
        var allies = names.map(function (n) {
          var lc = null;
          if (cfg.lightcones && cfg.lightcones[n]) lc = idxL[S.norm(S.resolveName(cfg.lightcones[n], idxL, '光锥'))];
          var rc = relicsCfg[n] ? clone(relicsCfg[n]) : null;
          return S.makeAlly(idxC[S.norm(n)], {
            eidolon: (cfg.eidolons || {})[n] || 0,
            level: Number(cfg.level) || 80,
            lc: lc, relics: rc, no_relic: !!cfg.no_relic
          });
        });
        var edata = clone(idxE[S.norm(ename)]);
        if (cfg.hp !== undefined && cfg.hp !== null && cfg.hp !== '') edata.hp = Number(cfg.hp);
        if (cfg.defense !== undefined && cfg.defense !== null && cfg.defense !== '') edata.defense = Number(cfg.defense);
        if (cfg.toughness !== undefined && cfg.toughness !== null && cfg.toughness !== '') edata.toughness = Number(cfg.toughness);
        if (cfg.weakness && cfg.weakness.length) edata.weakness = cfg.weakness.slice();
        var opts = {
          cycles: cycles, sp: 3,
          seed: seed !== undefined ? seed : (cfg.seed || 42),
          roll_crit: false, log: 'none',
          enemy_res: (cfg.res !== undefined && cfg.res !== null && cfg.res !== '') ? Number(cfg.res) : null
        };
        var battle = new S.Battle(allies, [S.makeEnemy(edata, opts)], opts);
        battle.setup();
        env.battle = battle;
        env.totalEnemyHp = Math.max(1, battle.enemies.reduce(function (a, e) { return a + e.max_hp; }, 0));
        env.lastAv = 0;
        env.steps = 0;
        env.unit = battle.nextAllyDecision();
        return env.unit ? buildObs(battle, env.unit) : zerosObs();
      },

      maskBits: function () {
        var battle = env.battle;
        if (!battle || !env.unit) return 7;
        var legal = battle.legalActions(env.unit);
        var bits = 0;
        for (var k = 0; k < legal.length; k++) bits |= 1 << ACT_TO_IDX[legal[k]];
        return bits;
      },

      baselineAction: function () {
        if (!env.battle || !env.unit) return 0;
        var a = env.battle.defaultAction(env.unit);
        return ACT_TO_IDX[a] !== undefined ? ACT_TO_IDX[a] : 0;
      },

      step: function (a) {
        var battle = env.battle;
        if (!battle || !env.unit) {
          return { obs: zerosObs(), reward: 0, done: true };
        }
        var action = ACTIONS[a] !== undefined ? ACTIONS[a] : 'basic';
        var delta = battle.stepAllyAction(env.unit, action);
        env.steps += 1;
        var avDelta = Math.max(0, battle.clock - env.lastAv);
        env.lastAv = battle.clock;

        // ---- 奖励：damage=最大化总伤害（默认），speed=速杀通关（旧版）----
        var reward;
        if (objective === 'speed') {
          reward = 0.3 * delta.damage / env.totalEnemyHp;
          reward += 0.05 * delta.breaks;
          reward -= 0.01 * (avDelta / CYCLE_AV);
        } else {
          // 伤害优先：每造成 100% 敌方血量伤害记 1 分，击破给少量引导，时间成本极小；
          // 击杀只给 0.2 奖励，不再用高额速度奖励盖过输出手法差异。
          reward = delta.damage / env.totalEnemyHp;
          reward += 0.02 * delta.breaks;
          reward -= 0.002 * (avDelta / CYCLE_AV);
        }
        if (action === 'ult' && delta.ults === 0) reward -= 0.05;

        var done = false;
        env.unit = battle.nextAllyDecision();
        if (!env.unit) {
          done = true;
          if (objective === 'speed') {
            if (battle.result === '胜利') {
              var speedBonus = Math.max(0, (env.cycles - battle.clock / CYCLE_AV) / Math.max(1, env.cycles));
              reward += 4 + 3 * speedBonus;
            } else if (battle.result === '失败') {
              reward -= 3;
            } else {
              var hpLeft = battle.enemies.reduce(function (t, e) { return t + e.hp; }, 0) / env.totalEnemyHp;
              reward -= 1.5 + 1.0 * hpLeft;
            }
          } else {
            if (battle.result === '胜利') reward += 0.2;
            else if (battle.result === '失败') reward -= 0.5;
          }
        }
        return {
          obs: env.unit ? buildObs(battle, env.unit) : zerosObs(),
          reward: reward,
          done: done
        };
      }
    };
    return env;
  }

  // ---------------------------------------------------------------- 策略网络
  function initWeights(seed) {
    var rng = mulberry32((seed === undefined ? 42 : seed) >>> 0);
    var w = new Float64Array(NPARAM);
    var p = 0;
    function fill(count, fanIn) {
      var bound = 1 / Math.sqrt(fanIn);
      for (var i = 0; i < count; i++) w[p++] = (rng() * 2 - 1) * bound;
    }
    fill(HIDDEN * OBS_DIM, OBS_DIM);
    fill(HIDDEN, OBS_DIM);
    fill(HIDDEN * HIDDEN, HIDDEN);
    fill(HIDDEN, HIDDEN);
    fill(3 * HIDDEN, HIDDEN);
    fill(3, HIDDEN);
    return w;
  }

  // 前向：obs(40) + 合法动作位掩码 -> 动作概率
  function forward(w, obs, maskBits) {
    var h1 = new Float64Array(HIDDEN), h2 = new Float64Array(HIDDEN), p = new Float64Array(3);
    var j, i, s, off;
    for (j = 0; j < HIDDEN; j++) {
      s = w[P_B1 + j];
      off = P_W1 + j * OBS_DIM;
      for (i = 0; i < OBS_DIM; i++) s += w[off + i] * obs[i];
      h1[j] = s > 0 ? s : 0;
    }
    for (j = 0; j < HIDDEN; j++) {
      s = w[P_B2 + j];
      off = P_W2 + j * HIDDEN;
      for (i = 0; i < HIDDEN; i++) s += w[off + i] * h1[i];
      h2[j] = s > 0 ? s : 0;
    }
    var z = [0, 0, 0];
    for (var k = 0; k < 3; k++) {
      s = w[P_B3 + k];
      off = P_W3 + k * HIDDEN;
      for (i = 0; i < HIDDEN; i++) s += w[off + i] * h2[i];
      z[k] = (maskBits & (1 << k)) ? s : -1e9;
    }
    var m = Math.max(z[0], z[1], z[2]);
    var sum = 0;
    for (k = 0; k < 3; k++) { p[k] = Math.exp(z[k] - m); sum += p[k]; }
    for (k = 0; k < 3; k++) p[k] = p[k] / sum;
    return { h1: h1, h2: h2, p: p, maskBits: maskBits };
  }

  function firstLegal(maskBits) {
    for (var k = 0; k < 3; k++) if (maskBits & (1 << k)) return k;
    return 0;
  }

  function selectAction(w, obs, maskBits, deterministic, rng, epsilon) {
    // 训练探索：以 epsilon 概率无视当前策略，在合法动作里随机变招
    if (!deterministic && epsilon > 0) {
      var r0 = rng ? rng() : Math.random();
      if (r0 < epsilon) {
        var legal = [];
        for (var q = 0; q < 3; q++) if (maskBits & (1 << q)) legal.push(q);
        var pick = legal.length ? legal[Math.floor((rng ? rng() : Math.random()) * legal.length)] : 0;
        return { a: pick, cache: null };
      }
    }
    var cache = forward(w, obs, maskBits);
    var p = cache.p;
    var a;
    if (deterministic) {
      var best = -1;
      a = firstLegal(maskBits);
      for (var k = 0; k < 3; k++) {
        if (!(maskBits & (1 << k))) continue;
        if (p[k] > best) { best = p[k]; a = k; }
      }
    } else {
      var r = rng ? rng() : Math.random();
      var cum = 0;
      a = firstLegal(maskBits);
      for (var j = 0; j < 3; j++) {
        if (!(maskBits & (1 << j))) continue;
        cum += p[j];
        a = j;
        if (r < cum) break;
      }
    }
    return { a: a, cache: cache };
  }

  // 反向：从动作 logits 梯度 dZ 反传到全部参数（累加到 grad）
  function backward(w, grad, cache, obs, dZ, scratch) {
    var h1 = cache.h1, h2 = cache.h2;
    var dH1 = scratch.dH1, dH2 = scratch.dH2;
    dH1.fill(0); dH2.fill(0);
    var k, j, i, off, dz, d;
    for (k = 0; k < 3; k++) {
      dz = dZ[k];
      if (!dz) continue;
      off = P_W3 + k * HIDDEN;
      for (i = 0; i < HIDDEN; i++) {
        grad[off + i] += dz * h2[i];
        dH2[i] += dz * w[off + i];
      }
      grad[P_B3 + k] += dz;
    }
    for (j = 0; j < HIDDEN; j++) {
      d = h2[j] > 0 ? dH2[j] : 0;
      if (!d) continue;
      off = P_W2 + j * HIDDEN;
      for (i = 0; i < HIDDEN; i++) {
        grad[off + i] += d * h1[i];
        dH1[i] += d * w[off + i];
      }
      grad[P_B2 + j] += d;
    }
    for (j = 0; j < HIDDEN; j++) {
      d = h1[j] > 0 ? dH1[j] : 0;
      if (!d) continue;
      off = P_W1 + j * OBS_DIM;
      for (i = 0; i < OBS_DIM; i++) grad[off + i] += d * obs[i];
      grad[P_B1 + j] += d;
    }
  }

  function makeScratch() {
    return { dH1: new Float64Array(HIDDEN), dH2: new Float64Array(HIDDEN) };
  }

  // 行为克隆：单样本交叉熵梯度（scale = 1 / minibatch size）
  function addCEGrad(w, grad, obs, maskBits, a, scale, scratch) {
    var cache = forward(w, obs, maskBits);
    var p = cache.p;
    var dZ = [0, 0, 0];
    for (var k = 0; k < 3; k++) {
      if (!(maskBits & (1 << k))) continue;
      dZ[k] = (p[k] - (k === a ? 1 : 0)) * scale;
    }
    backward(w, grad, cache, obs, dZ, scratch);
  }

  // REINFORCE：-adv * logp - entCoef * entropy 的梯度
  // advWeight = adv / T，entWeight = entropy_coef / T（T 为批内总决策步数）
  // epsilon > 0 时对 ε-greedy 行为策略求梯度：等价于对 [(1-ε)π + ε·均匀] 求 score，
  // 随机探索动作按 (1-ε)π(a) / [(1-ε)π(a) + ε/L] 缩放，避免探索样本干扰策略梯度。
  function addPolicyGrad(w, grad, obs, maskBits, a, advWeight, entWeight, scratch, epsilon) {
    var cache = forward(w, obs, maskBits);
    var p = cache.p;
    var H = 0;
    for (var k = 0; k < 3; k++) {
      if (p[k] > 0) H -= p[k] * Math.log(p[k]);
    }
    var selfScale = 1;
    if (epsilon > 0) {
      var nLegal = 0;
      for (var q = 0; q < 3; q++) if (maskBits & (1 << q)) nLegal++;
      var pe = (1 - epsilon) * p[a] + epsilon / Math.max(1, nLegal);
      if (pe > 1e-12) selfScale = (1 - epsilon) * p[a] / pe;
      else selfScale = 0;
    }
    var dZ = [0, 0, 0];
    for (k = 0; k < 3; k++) {
      if (!(maskBits & (1 << k))) continue;
      var pk = p[k];
      if (pk <= 0 && k !== a) continue;
      var g = advWeight * selfScale * (pk - (k === a ? 1 : 0));
      if (entWeight && pk > 0) g += entWeight * pk * (Math.log(pk) + H);
      dZ[k] = g;
    }
    backward(w, grad, cache, obs, dZ, scratch);
  }

  // Adam 更新（clipNorm > 0 时做全局梯度范数裁剪，与 PyTorch clip_grad_norm_ 一致）
  function adamStep(w, grad, adam, lr, clipNorm) {
    var scale = 1;
    if (clipNorm) {
      var s = 0;
      for (var i0 = 0; i0 < NPARAM; i0++) s += grad[i0] * grad[i0];
      var norm = Math.sqrt(s);
      if (norm > clipNorm) scale = clipNorm / norm;
    }
    adam.t += 1;
    var b1 = 0.9, b2 = 0.999, eps = 1e-8;
    var bc1 = 1 - Math.pow(b1, adam.t);
    var bc2 = 1 - Math.pow(b2, adam.t);
    var m = adam.m, v = adam.v;
    for (var i = 0; i < NPARAM; i++) {
      var g = grad[i] * scale;
      var mi = b1 * m[i] + (1 - b1) * g;
      var vi = b2 * v[i] + (1 - b2) * g * g;
      m[i] = mi; v[i] = vi;
      w[i] -= lr * (mi / bc1) / (Math.sqrt(vi / bc2) + eps);
    }
    grad.fill(0);
  }

  // ---------------------------------------------------------------- 采样一局
  function rollout(env, w, opt) {
    opt = opt || {};
    var seed = opt.seed !== undefined ? opt.seed : 42;
    var deterministic = !!opt.deterministic;
    var baseline = !!opt.baseline;
    var coverage = !!opt.coverage;     // BC 覆盖探索：执行随机变招，但标签仍是基线动作
    var epsilon = Number(opt.epsilon) || 0;
    var collect = opt.collect !== false;
    var rng = mulberry32((seed ^ 0x2c1b3c6d) >>> 0);
    var obs = env.reset(seed);
    var totalReward = 0;
    var steps = 0;
    var done = false;
    var traj = [];
    while (!done && steps < 400) {
      steps += 1;
      var maskBits = env.maskBits();
      var a, label;
      if (baseline) {
        label = env.baselineAction();
        a = label;
        // BC 预热时按探索率随机换手法，让 40 局覆盖不同战斗状态，而不是 40 份相同轨迹
        if (coverage && epsilon > 0 && rng() < epsilon) {
          var legal = [];
          for (var q = 0; q < 3; q++) if (maskBits & (1 << q)) legal.push(q);
          if (legal.length > 1) a = legal[Math.floor(rng() * legal.length)];
        }
      } else {
        a = selectAction(w, obs, maskBits, deterministic, rng, epsilon).a;
        label = a;
      }
      var r = env.step(a);
      totalReward += r.reward;
      if (collect) traj.push({ o: obs, m: maskBits, a: label, r: r.reward });
      obs = r.obs;
      done = r.done;
    }
    var s = env.battle.summary();
    return {
      reward: totalReward,
      damage: s.total_damage,
      cycles: s.cycles,
      win: s.result === '胜利' ? 1 : 0,
      result: s.result,
      steps: steps,
      traj: collect ? traj : []
    };
  }

  // 精英搜索：对策略网络权重做高斯扰动，作为候选策略交给环境评估
  function perturbWeights(w, sigma, rng) {
    var out = new Float64Array(NPARAM);
    var s = sigma || 0.05;
    for (var i = 0; i < NPARAM; i++) {
      var u = rng ? rng() : Math.random();
      if (u < 1e-12) u = 1e-12;
      var v = rng ? rng() : Math.random();
      out[i] = w[i] + s * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    }
    return out;
  }

  global.SRRL = {
    OBS_DIM: OBS_DIM, ACTIONS: ACTIONS, HIDDEN: HIDDEN, NPARAM: NPARAM,
    mulberry32: mulberry32,
    buildObs: buildObs, makeEnv: makeEnv,
    initWeights: initWeights, forward: forward, selectAction: selectAction,
    makeScratch: makeScratch, addCEGrad: addCEGrad, addPolicyGrad: addPolicyGrad,
    adamStep: adamStep, rollout: rollout, perturbWeights: perturbWeights
  };
})(typeof window !== 'undefined' ? window : globalThis);
