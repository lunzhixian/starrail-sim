/* 崩铁战斗模拟器核心引擎（JavaScript 版，与 Python 版 sim.py 公式与机制对齐） */
(function (global) {
  'use strict';

  const CYCLE_AV = 150.0;
  const BASE_SPD_DIV = 10000.0;
  const ENEMY_BASE_LEVEL = 80;
  const DEFAULT_GEAR = {
    atk_mult: 3.0, atk_flat: 350,
    hp_mult: 3.0, hp_flat: 1200,
    def_mult: 1.8, def_flat: 250,
    spd_flat: 22.0,
    crit_rate: 0.62, crit_dmg: 0.95,
    break_eff: 0.25, err: 0.0
  };

  function norm(s) {
    return String(s == null ? '' : s)
      .replace(/[\s·•・\-—_&Xx×\.,，。!！?？'"（）()\[\]【】★☆]+/g, '').toLowerCase();
  }
  function deepMerge(base, over) {
    if (base && over && typeof base === 'object' && !Array.isArray(base) && typeof over === 'object' && !Array.isArray(over)) {
      const out = Object.assign({}, base);
      for (const k of Object.keys(over)) out[k] = deepMerge(base[k], over[k]);
      return out;
    }
    return over === undefined ? base : JSON.parse(JSON.stringify(over));
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function fmt(n) {
    var v = Math.round(n || 0);
    try { return v.toLocaleString('en-US'); }
    catch (e) { return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  }
  function pct(n) { return ((n || 0) * 100).toFixed(1) + '%'; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function buildIndex(db) {
    const idx = {};
    for (const k of Object.keys(db)) {
      const v = db[k];
      if (!v || typeof v !== 'object' || k.startsWith('_')) continue;
      idx[norm(k)] = v;
      idx[norm(v.name || k)] = v;
      for (const al of (v.aliases || [])) idx[norm(al)] = v;
    }
    return idx;
  }
  function resolveName(raw, idx, kind) {
    const q = norm(raw);
    if (idx[q]) return idx[q].name;
    const hits = [];
    for (const k of Object.keys(idx)) {
      if (q && (k.indexOf(q) >= 0 || q.indexOf(k) >= 0) && hits.indexOf(idx[k].name) < 0) hits.push(idx[k].name);
    }
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) return hits.slice().sort((a, b) => a.length - b.length)[0];
    throw new Error('未找到' + (kind || '角色') + '：' + raw);
  }

  function makeBuff(name, owner, stats, opt) {
    opt = opt || {};
    return {
      name: name, owner: owner, stats: stats || {}, stacks: opt.stacks || 1,
      max_stacks: opt.max_stacks || opt.stacks || 1,
      kind: opt.kind || 'buff',
      duration_actions: opt.actions !== undefined ? opt.actions : (opt.av !== undefined ? null : 2),
      expire_av: opt.av !== undefined ? opt.clock + opt.av : null,
      dot_mul: opt.dot_mul || 0, dot_element: opt.dot_element || '',
      source_tag: opt.tag || '', active: true, applied_turn: -1
    };
  }


  function dynamicEffects(unit, target, battle, tag, dot, isSuperBreak) {
    let dmgBonus = 0, critBonus = 0, reduction = 0;
    for (const r of (unit.data.dynamic || [])) {
      const id = r.id || '';
      const v = r.bonus_dmg !== undefined ? r.bonus_dmg : (r.val !== undefined ? r.val : (r.per || 0));
      if (id === 'per_debuff') {
        const n = target ? target.buffs.filter(b => b.active && (b.kind === 'debuff' || b.kind === 'dot')).length : 0;
        dmgBonus += v * n;
      } else if (id === 'per_dot_stack') {
        const n = target ? target.buffs.filter(b => b.active && b.kind === 'dot').reduce((a, b) => a + b.stacks, 0) : 0;
        dmgBonus += v * n;
      } else if (id === 'target_hp_below') {
        if (target && target.hp / Math.max(1, target.max_hp) < (r.threshold !== undefined ? r.threshold : 0.5)) dmgBonus += v;
      } else if (id === 'self_hp_below' || id === 'low_hp_atk') {
        if (unit.hp / Math.max(1, unit.max_hp) < (r.threshold !== undefined ? r.threshold : 0.5)) dmgBonus += v;
      } else if (id === 'vs_broken') {
        if (target && (target.broken || isSuperBreak)) dmgBonus += v;
      } else if (id === 'super_break_vs_broken') {
        if (isSuperBreak && target && target.broken) dmgBonus += v;
      } else if (id === 'vs_broken_super') {
        if (target && target.broken) dmgBonus += v;
      } else if (id === 'dot_bonus') {
        if (dot) dmgBonus += v;
      } else if (id === 'follow_up_bonus') {
        if (['追加','追击','反击','神君','协奏','协同','天击','提提','衣匠','账账'].some(k => tag.indexOf(k) >= 0)) dmgBonus += v;
      } else if (id === 'ult_follow_crit_dmg') {
        if (['终结','追加','协同','追击'].some(k => tag.indexOf(k) >= 0)) dmgBonus += v;
      } else if (id === 'crit_gate_ult_follow') {
        if (unit.stat('crit_rate') >= (r.gate !== undefined ? r.gate : 0.5) &&
            ['终结','追加','协同','追击'].some(k => tag.indexOf(k) >= 0)) dmgBonus += v;
      } else if (id === 'basic_crit_dmg') {
        if (tag.indexOf('普攻') >= 0) dmgBonus += v;
      } else if (id === 'sp_crit_dmg') {
        if (['终结','战技','普攻'].some(k => tag.indexOf(k) >= 0)) critBonus += v * battle.sp;
      } else if (id === 'low_hp_reduction') {
        if (unit.hp / Math.max(1, unit.max_hp) < (r.threshold !== undefined ? r.threshold : 0.30)) reduction += v;
      } else if (id === 'per_charge') {
        dmgBonus += v * (unit.charges[r.tag || ''] || 0);
      } else if (id === 'break_eff_to_dmg') {
        dmgBonus += v * unit.stat('break_eff');
      } else if (id === 'target_element_weak') {
        if (target && battle.isWeak(target, unit.element)) dmgBonus += v;
      } else if (id === 'per_crit_rate_to_dmg') {
        dmgBonus += v * unit.stat('crit_rate');
      } else if (id === 'tag_dmg') {
        const tags = r.tags || [];
        let hit = (!tags.length) || tags.some(k => tag.indexOf(k) >= 0);
        if (hit && r.gate_stat) hit = unit.stat(r.gate_stat) >= (r.gate !== undefined ? r.gate : 0);
        if (hit) dmgBonus += v;
      } else if (id === 'spd_gate_dmg') {
        const spd = unit.stat('spd');
        if (spd >= (r.t2 !== undefined ? r.t2 : 160)) dmgBonus += (r.b2 !== undefined ? r.b2 : v);
        else if (spd >= (r.t1 !== undefined ? r.t1 : 135)) dmgBonus += (r.b1 !== undefined ? r.b1 : v);
      } else if (id === 'atk_gate_dot') {
        if (dot) {
          const atk = unit.stat('atk');
          if (atk >= (r.t2 !== undefined ? r.t2 : 3600)) dmgBonus += (r.b2 !== undefined ? r.b2 : v);
          else if (atk >= (r.t1 !== undefined ? r.t1 : 2400)) dmgBonus += (r.b1 !== undefined ? r.b1 : v);
        }
      } else if (id === 'energy_gate_dmg') {
        dmgBonus += Math.min(r.max !== undefined ? r.max : 0.32,
          Math.max(0, unit.energy_max - (r.base !== undefined ? r.base : 200)) * (r.per !== undefined ? r.per : 0.002));
      } else if (id === 'per_dot_stack_cap') {
        const n = target ? target.buffs.filter(b => b.active && b.kind === 'dot').reduce((a, b) => a + b.stacks, 0) : 0;
        dmgBonus += v * Math.min(n, r.max !== undefined ? r.max : 3);
      } else if (id === 'atk_to_crit_dmg') {
        const steps = Math.floor(Math.max(0, unit.stat('atk') - (r.gate !== undefined ? r.gate : 2000)) / (r.step !== undefined ? r.step : 200));
        critBonus += Math.min(r.max !== undefined ? r.max : 2.0, steps * (r.per !== undefined ? r.per : 0.2));
      }
    }
    return [dmgBonus, critBonus, reduction];
  }

  function applyRelics(d, u, lcStats, relicCfg, scale) {
    const RD = global.SR_RELICS || {};
    const sets = RD.sets || {};
    const mv = RD.main_values || {};
    const sub = Object.assign({}, RD.default_substats || {}, relicCfg.substats || {});
    const main = Object.assign({}, relicCfg.main || {});
    if (!Object.keys(main).length) {
      if (['同谐','丰饶','存护'].indexOf(d.path) >= 0)
        Object.assign(main, {body:'生命值%', boots:'速度', orb:'生命值%', rope:'能量恢复'});
      else
        Object.assign(main, {body:'暴击率', boots:'速度', orb:'攻击力%', rope:'能量恢复'});
    }
    const pct = {};
    let flatAtk = mv['攻击力固定'] || 311.0;
    const flatHp = mv['生命值固定'] || 705.0;
    let flatSpd = 0.0;
    const keyMap = {'攻击力%':'atk','生命值%':'hp','防御力%':'def','暴击率':'crit_rate',
      '暴击伤害':'crit_dmg','治疗加成':'heal_bonus','击破特攻':'break_eff',
      '效果命中':'effect_hit','属性增伤':'elem_dmg','速度':'spd'};
    for (const slot of Object.keys(main)) {
      const val = main[slot];
      if (val === '速度') flatSpd += mv['速度'] || 25.0;
      else if (val === '能量恢复') pct.err = (pct.err || 0) + (mv['能量恢复'] || 0.194);
      else if (keyMap[val]) {
        const k = keyMap[val];
        pct[k] = (pct[k] || 0) + (mv[val] !== undefined ? mv[val] : 0.432);
      }
    }
    for (const k of Object.keys(sub)) {
      const v = sub[k];
      if (k === 'spd') flatSpd += v;
      else if (['atk','hp','def','crit_rate','crit_dmg','break_eff','err','heal_bonus','shield_bonus','effect_hit'].indexOf(k) >= 0)
        pct[k] = (pct[k] || 0) + v;
      else if (k === 'atk_flat') flatAtk += v;
    }
    // 行迹加成（角色自带，不占遗器词条）
    for (const k of Object.keys(d.trace_stats || {})) {
      const v = d.trace_stats[k];
      if (k.indexOf('elem_dmg_') === 0) {
        const el = k.slice(9); u.elem_bonus[el] = (u.elem_bonus[el] || 0) + v;
      } else if (['atk','hp','def','spd','crit_rate','crit_dmg','break_eff','err','heal_bonus','shield_bonus','effect_hit'].indexOf(k) >= 0)
        pct[k] = (pct[k] || 0) + v;
    }
    if (!d.dynamic) d.dynamic = [];
    if (!d.mechs) d.mechs = [];
    const statKeys = ['atk','hp','def','spd','crit_rate','crit_dmg','break_eff','err',
      'heal_bonus','shield_bonus','dmg_reduction','effect_hit'];
    const conds = [];
    const entries = [];
    if (relicCfg['4pc']) entries.push(['4pc', relicCfg['4pc']]);
    for (const ex of (relicCfg['2x2'] || [])) entries.push(['2x2', ex]);
    if (relicCfg['2pc']) entries.push(['2pc', relicCfg['2pc']]);
    for (const [key, sname] of entries) {
      const st = sets[sname];
      if (!st) continue;
      const blocks = key === '4pc' ? ['2pc','4pc'] : ['2pc'];
      for (const bk of blocks) {
        const blk = st[bk] || {};
        for (const k of Object.keys(blk.stats || {})) {
          const v = blk.stats[k];
          if (k.indexOf('elem_dmg_') === 0) {
            const el = k.slice(9); u.elem_bonus[el] = (u.elem_bonus[el] || 0) + v;
          } else if (statKeys.indexOf(k) >= 0) {
            pct[k] = (pct[k] || 0) + v;
          }
        }
        for (const cd of (blk.conditional || [])) conds.push(clone(cd));
        for (const m of (blk.mechs || [])) d.mechs.push(clone(m));
        for (const dr of (blk.dynamic || [])) {
          d.dynamic.push(clone(dr));
          if (dr.id === 'effect_hit_to_break') pct.break_eff = (pct.break_eff || 0) + (pct.effect_hit || 0) * (dr.val || 0.5);
          else if (dr.id === 'effect_hit_to_atk') pct.atk = (pct.atk || 0) + Math.min(dr.cap !== undefined ? dr.cap : 0.25, (pct.effect_hit || 0) * (dr.val !== undefined ? dr.val : 0.25));
        }
      }
      if (pct.elem_dmg) {
        const el = d.element || '';
        u.elem_bonus[el] = (u.elem_bonus[el] || 0) + pct.elem_dmg;
      }
    }
    const calc = () => ({
      hp: ((d.hp !== undefined ? d.hp : 1200) + (lcStats.hp || 0) + flatHp) * (1 + (pct.hp || 0)) * scale,
      atk: ((d.atk !== undefined ? d.atk : 650) + (lcStats.atk || 0) + flatAtk) * (1 + (pct.atk || 0)) * scale,
      def: ((d.def !== undefined ? d.def : 500) + (lcStats.def || 0)) * (1 + (pct.def || 0)) * scale,
      spd: (((d.spd !== undefined ? d.spd : 105) + flatSpd) * (1 + (pct.spd || 0)) + (lcStats.spd_flat || 0)) * scale,
      crit_rate: Math.min(1, (d.crit_rate !== undefined ? d.crit_rate : 0.05) + (lcStats.crit_rate || 0) + (pct.crit_rate || 0)),
      crit_dmg: (d.crit_dmg !== undefined ? d.crit_dmg : 0.50) + (lcStats.crit_dmg || 0) + (pct.crit_dmg || 0),
      break_eff: (d.break_eff !== undefined ? d.break_eff : 0) + (lcStats.break_eff || 0) + (pct.break_eff || 0),
      err: (d.err !== undefined ? d.err : 0) + (lcStats.err || 0) + (pct.err || 0),
      heal_bonus: pct.heal_bonus || 0, shield_bonus: pct.shield_bonus || 0,
      dmg_reduction: pct.dmg_reduction || 0, effect_hit: pct.effect_hit || 0
    });
    let out = calc();
    const applied = conds.map(() => false);
    for (let iter = 0; iter < 4; iter++) {
      let changed = false;
      for (let i = 0; i < conds.length; i++) {
        if (applied[i]) continue;
        const cd = conds[i];
        let stat = cd.stat || '';
        if (!(stat in out)) stat = keyMap[stat] || stat;
        const cur = out[stat];
        if (cur === undefined) continue;
        let ok = true;
        if (cd.gte !== undefined) ok = ok && cur >= cd.gte;
        if (cd.gt !== undefined) ok = ok && cur > cd.gt;
        if (cd.lte !== undefined) ok = ok && cur <= cd.lte;
        if (cd.lt !== undefined) ok = ok && cur < cd.lt;
        if (!ok) continue;
        applied[i] = true; changed = true;
        for (const k of Object.keys(cd.stats || {})) {
          const v = cd.stats[k];
          if (k.indexOf('elem_dmg_') === 0) {
            const el = k.slice(9); u.elem_bonus[el] = (u.elem_bonus[el] || 0) + v;
          } else if (statKeys.indexOf(k) >= 0) pct[k] = (pct[k] || 0) + v;
        }
      }
      if (!changed) break;
      out = calc();
    }
    return out;
  }
  class Unit {
    constructor(o) {
      Object.assign(this, {
        name: '', side: 'ally', hp: 1, max_hp: 1, atk: 1, defense: 1, spd: 100,
        crit_rate: 0, crit_dmg: 0, break_eff: 0, err: 0, energy: 0, energy_max: 120,
        elem_bonus: {},
        element: '', path: '', rarity: 5, toughness: 0, max_toughness: 0, broken: false,
        av: 0, buffs: [], summons: [], charges: {}, shield: 0, dead: false, data: {},
        actions: 0, ult_count: 0, skill_count: 0, basic_count: 0, follow_count: 0,
        break_count: 0, damage_dealt: 0, damage_taken: 0, healed: 0,
        enhanced_basic: 0, enhanced_mul: 0, enhanced_tough: 0, enhanced_tag: '强化普攻',
        ult_gate: 0, ult_gate_name: '', extra_actions: 0, taunt: false, death_save: 0
      }, o);
    }
    stat(key) {
      const base = {
        hp: this.max_hp, atk: this.atk, def: this.defense, spd: this.spd,
        crit_rate: this.crit_rate, crit_dmg: this.crit_dmg,
        break_eff: this.break_eff, err: this.err
      }[key] || 0;
      let mul = 0, flat = 0;
      for (const b of this.buffs) {
        if (!b.active || b.kind === 'dot') continue;
        if (b.stats[key] !== undefined) mul += b.stats[key] * b.stacks;
        if (b.stats[key + '_flat'] !== undefined) flat += b.stats[key + '_flat'] * b.stacks;
      }
      return base * (1 + mul) + flat;
    }
    statPct(key) {
      let t = 0;
      for (const b of this.buffs) {
        if (!b.active || b.kind === 'dot') continue;
        t += (b.stats[key] || 0) * b.stacks;
      }
      return t;
    }
    addBuff(b) {
      // 同名同源的增益/减益刷新持续时间，而不是重复叠加成多份（叠层类按 max_stacks 累加）
      for (const old of this.buffs) {
        if (old.active && old.name === b.name && old.owner === b.owner && old.kind === b.kind) {
          if (old.max_stacks > 1 || b.max_stacks > 1) {
            const cap = Math.max(old.max_stacks, b.max_stacks);
            old.stacks = Math.min(cap, old.stacks + b.stacks);
            old.max_stacks = cap;
          } else {
            old.stacks = b.stacks;
            old.max_stacks = b.max_stacks;
          }
          old.stats = Object.assign({}, b.stats);
          old.duration_actions = b.duration_actions;
          old.expire_av = b.expire_av;
          old.dot_mul = b.dot_mul;
          old.dot_element = b.dot_element;
          old.source_tag = b.source_tag;
          old.applied_turn = b.applied_turn;
          old.active = true;
          return;
        }
      }
      this.buffs.push(b);
    }
    effSpd() { return Math.max(10, this.stat('spd')); }
    avCost() { return BASE_SPD_DIV / this.effSpd(); }
    alive() { return !this.dead && this.hp > 0; }
  }

  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  class Battle {
    constructor(allies, enemies, opts) {
      opts = opts || {};
      this.allies = allies;
      this.enemies = enemies;
      this.opts = opts;
      this.rng = mulberry32(opts.seed || 42);
      this.clock = 0;
      this.max_cycles = opts.cycles || 10;
      this.sp = opts.sp !== undefined ? opts.sp : 3;
      this.max_sp = opts.max_sp !== undefined ? opts.max_sp : 5;
      this.turn_serial = 0;
      this._lastAllyAction = null;
      this._lastTargets = null;
      this.logs = [];
      this.dmgBySource = {};
      this.total_damage = 0;
      this.break_events = 0;
      this.ult_events = 0;
      this.sp_spent = 0;
      this.sp_gained = 0;
      this.result = '超时';
      this.verbosity = opts.log || 'brief';
      this.enemy_weakness_extra = opts.extra_weak || [];
      this.enemy_res_override = opts.enemy_res !== undefined ? opts.enemy_res : null;
      this.target_cursor = 0;
      this.counters = {breaks:0, super_break_hits:0, super_break_damage:0, dot_ticks:0,
        dot_detonations:0, follow_ups:0, advances:0, ults:0, energy_given:0,
        buff_applied:0, debuff_applied:0};
      this.roll_crit = !!opts.roll_crit;
      this.custom = opts.custom || null;
    }
    log(text, level) {
      if (this.verbosity === 'none') return;
      if (level === 'full' && this.verbosity !== 'full') return;
      const cycle = Math.floor(this.clock / CYCLE_AV) + 1;
      this.logs.push('[C' + String(cycle).padStart(2, '0') + ' AV ' + this.clock.toFixed(1).padStart(6, ' ') + '] ' + text);
    }
    aliveEnemies() { return this.enemies.filter(e => e.alive()); }
    aliveAllies() { return this.allies.filter(a => a.alive()); }
    findUnit(name) {
      for (const u of this.allies.concat(this.enemies)) if (u.name === name) return u;
      return null;
    }
    isWeak(enemy, element) {
      if (!element) return true;
      const weak = (enemy.data.weakness || []).concat(enemy.data.implanted || [], this.enemy_weakness_extra);
      return weak.indexOf(element) >= 0 || weak.indexOf('全属性') >= 0;
    }
    targetRes(enemy, element) {
      if (this.enemy_res_override !== null) return this.enemy_res_override;
      const rm = enemy.data.res || {};
      return (rm[element] !== undefined ? rm[element] : (rm.default || 0)) + enemy.statPct('res');
    }
    pickTarget(mode, caster) {
      const es = this.aliveEnemies();
      if (!es.length) return [];
      if (mode === 'aoe') return es;
      if (mode === 'blast') {
        const main = es.slice().sort((a, b) => a.hp / Math.max(1, a.max_hp) - b.hp / Math.max(1, b.max_hp))[0];
        return [main].concat(es.filter(e => e !== main).slice(0, 2));
      }
      const weak = es.filter(e => this.isWeak(e, caster.element));
      const pool = weak.length ? weak : es;
      return [pool.slice().sort((a, b) => a.hp / Math.max(1, a.max_hp) - b.hp / Math.max(1, b.max_hp))[0]];
    }
    advance(u, val) {
      const delta = Math.max(0, u.av - this.clock);
      u.av = this.clock + delta * Math.max(0, 1 - val);
    }
    delay(u, val) { u.av += u.avCost() * val; }

    calcDamage(atkUnit, target, mul, tag, element, bonus, superBreakFactor, isBreakDmg, dot) {
      element = element || atkUnit.element;
      bonus = bonus || 0; superBreakFactor = superBreakFactor || 0;
      const atkVal = dot ? atkUnit.atk * (1 + atkUnit.statPct('atk')) : atkUnit.stat('atk');
      const defVal = target.stat('def');
      let defMul = 1.0;
      if (!isBreakDmg) {
        const lvl = target.data.level || ENEMY_BASE_LEVEL;
        defMul = target.side === 'ally'
          ? 1 - defVal / (defVal + 200 + 10 * 80)
          : 1 - defVal / (defVal + 200 + 10 * lvl);
        defMul = clamp(defMul, 0.15, 1.0);
      }
      const isSuper = !!(target.broken && superBreakFactor > 0 && !isBreakDmg);
      const dyn = dynamicEffects(atkUnit, target, this, tag, dot, isSuper);
      let dmgPct = atkUnit.statPct('dmg') + atkUnit.statPct('elem_dmg_' + element) +
        (atkUnit.elem_bonus[element] || 0) + bonus + dyn[0];
      if (tag.indexOf('普攻') >= 0) dmgPct += atkUnit.statPct('basic_dmg');
      if (isBreakDmg) dmgPct = 0;
      let critMul = 1.0;
      if (!dot && !isBreakDmg) {
        const cr = clamp(atkUnit.stat('crit_rate'), 0, 1);
        const cd = Math.max(0, atkUnit.stat('crit_dmg') + dyn[1]);
        critMul = this.roll_crit ? (this.rng() < cr ? 1 + cd : 1) : 1 + cr * cd;
      }
      let res = target.side === 'enemy' ? this.targetRes(target, element) : 0;
      res -= atkUnit.statPct('res_pen');
      if (res < 0) res *= 0.5;
      const resMul = Math.max(0.05, 1 - res);
      let vuln = 1 + target.statPct('vuln');
      if (tag.indexOf('普攻') >= 0) vuln += target.statPct('basic_vuln');
      const taken = 1 + target.statPct(isBreakDmg ? 'break_vuln' : 'dmg_taken');
      let tgtRed = 0;
      if (target.side === 'ally') tgtRed = dynamicEffects(target, atkUnit, this, tag, false, false)[2];
      const reduction = clamp(target.statPct('dmg_reduction') + tgtRed, 0, 0.9);
      const superMul = isSuper ? 1 + atkUnit.stat('break_eff') * superBreakFactor : 1;
      if (isBreakDmg) {
        const baseBreak = 376 + 23 * ENEMY_BASE_LEVEL;
        return Math.max(0, baseBreak * mul * (1 + atkUnit.stat('break_eff')) * resMul * vuln * taken);
      }
      return Math.max(0, atkVal * mul * defMul * (1 + dmgPct) * critMul * resMul * vuln * taken * superMul * (1 - reduction));
    }

    applyDamage(atkUnit, target, mul, tag, element, opt) {
      opt = opt || {};
      if (!target.alive() || !atkUnit.alive()) return 0;
      element = element || atkUnit.element;
      const dmg = this.calcDamage(atkUnit, target, mul, tag, element, opt.bonus,
        opt.super_break_factor, opt.is_break_dmg, opt.dot);
      let actual = dmg;
      if (target.shield > 0 && !opt.is_break_dmg) {
        const absorbed = Math.min(target.shield, actual);
        target.shield -= absorbed;
        actual -= absorbed;
      }
      if (opt.dot) this.counters.dot_ticks += 1;
      const sbFactor = (opt.super_break_factor || 0) > 0 ? opt.super_break_factor : (atkUnit.data.super_break || 0);
      if (target.broken && sbFactor > 0 && !opt.is_break_dmg) {
        this.counters.super_break_hits += 1;
        this.counters.super_break_damage += dmg;
      }
      target.hp -= actual;
      target.damage_taken += actual;
      atkUnit.damage_dealt += actual;
      this.total_damage += actual;
      if (!this.dmgBySource[atkUnit.name]) this.dmgBySource[atkUnit.name] = {};
      this.dmgBySource[atkUnit.name][tag] = (this.dmgBySource[atkUnit.name][tag] || 0) + actual;
      if (opt.can_break !== false && opt.tough > 0 && target.side === 'enemy' && !target.broken) {
        this.applyToughness(atkUnit, target, opt.tough, element);
      }
      if (target.side === 'enemy' && !target.alive()) this.runMechs(atkUnit, 'on_kill', { killed: target });
      if (target.side === 'ally' && !target.alive() && target.death_save > 0) {
        target.death_save -= 1;
        target.hp = target.max_hp * 0.25;
        this.log(target.name + ' 触发免死，恢复至 25% 生命', 'full');
      }
      if (target.side === 'ally' && !opt.dot && actual > 0) this.onAllyHit(target, atkUnit);
      return dmg;
    }

    applyToughness(atkUnit, target, tough, element) {
      if (!this.isWeak(target, element)) return;
      let eff = tough * (1 + atkUnit.stat('break_eff'));
      if (target.side === 'enemy') eff *= 1 + atkUnit.statPct('break_efficiency') + target.statPct('break_vuln');
      target.toughness -= eff;
      if (target.toughness <= 0 && !target.broken) {
        target.toughness = 0;
        target.broken = true;
        target.break_count += 1;
        atkUnit.break_count += 1;
        this.counters.breaks += 1;
        this.delay(target, 0.25);
        this.break_events += 1;
        this.log('★ 弱点击破！' + target.name + '（' + element + '）被击破，推条 25%');
        const bmul = 1 + atkUnit.statPct('break_dmg');
        const bd = this.applyDamage(atkUnit, target, bmul, '击破伤害', element, { is_break_dmg: true, can_break: false });
        this.log('  击破伤害 ' + fmt(bd), 'full');
        this.onBreak(atkUnit, target, element);
        this.runMechs(atkUnit, 'on_break', { breaker: atkUnit, broken_target: target });
        for (const a of this.aliveAllies()) this.runMechs(a, 'on_ally_break', { breaker: atkUnit, broken_target: target });
      }
    }

    addBuff(caster, target, b) {
      if (!target.alive()) return;
      b.applied_turn = this.turn_serial;
      target.addBuff(b);
      if (this.verbosity === 'full') {
        this.log('  ' + target.name + ' 获得 [' + b.name + '] ' +
          (b.kind === 'dot' ? '倍率' + b.dot_mul.toFixed(2) : JSON.stringify(b.stats)), 'full');
      }
    }

    targetsFor(caster, tsel, src) {
      if (tsel === 'self') return [caster];
      if (tsel === 'allies') return this.aliveAllies();
      if (tsel === 'other_allies') return this.aliveAllies().filter(u => u !== caster);
      if (tsel === 'enemies') return this.aliveEnemies();
      if (tsel === 'target') {
        if (src && src.length) return src;
        if (this._lastTargets && this._lastTargets.length) return this._lastTargets;
        return this.aliveEnemies().slice(0, 1);
      }
      if (tsel === 'carry') {
        const others = this.aliveAllies().filter(u => u !== caster);
        const dps = others.filter(u => (u.data.ai || 'dps') === 'dps');
        const pool = dps.length ? dps : others;
        if (!pool.length) return [];
        let best = pool[0];
        for (const u of pool) if (u.stat('atk') > best.stat('atk') + 1e-9) best = u;
        return [best];
      }
      if (tsel === 'lowest_hp_ally') {
        const aa = this.aliveAllies();
        return aa.length ? [aa.slice().sort((a, b) => a.hp / a.max_hp - b.hp / b.max_hp)[0]] : [];
      }
      if (tsel === 'taunt_ally') {
        const aa = this.aliveAllies().filter(u => u.taunt);
        if (aa.length) return aa;
        const all = this.aliveAllies();
        return all.length ? [all.slice().sort((a, b) => a.hp / a.max_hp - b.hp / b.max_hp)[0]] : [];
      }
      return [caster];
    }

    applyMechanic(caster, m, src, extra) {
      src = src || []; extra = extra || {};
      const kind = m.kind || 'buff';
      const tl = this.targetsFor(caster, m.target || 'self', src);
      const name = m.name || kind;
      const stats = m.stats || {};
      const stacks = m.stacks || 1;
      const maxStacks = m.max_stacks || stacks;
      const clock = this.clock;
      const opt = {
        stacks, max_stacks: maxStacks, clock, tag: m.tag,
        actions: m.actions !== undefined ? m.actions : (m.av !== undefined ? undefined : (m.duration !== undefined ? m.duration : 2)),
        av: m.av
      };
      if (kind === 'buff' || kind === 'debuff' || kind === 'team_aura') {
        this.counters[kind === 'debuff' ? 'debuff_applied' : 'buff_applied'] += tl.length;
        for (const t of tl) this.addBuff(caster, t, makeBuff(name, caster.name, stats,
          Object.assign({}, opt, { kind: kind === 'debuff' ? 'debuff' : 'buff' })));
      } else if (kind === 'dot') {
        for (const t of tl) this.addBuff(caster, t, makeBuff(name, caster.name, {},
          Object.assign({}, opt, {
            kind: 'dot', dot_mul: m.mul || 0.3, dot_element: m.element || caster.element,
            max_stacks: m.max_stacks || 1
          })));
      } else if (kind === 'advance') {
        this.counters.advances += tl.length;
        for (const t of tl) { this.advance(t, m.val || 0); this.log('  ' + t.name + ' 行动提前 ' + pct(m.val || 0), 'full'); }
      } else if (kind === 'delay') {
        for (const t of tl) { this.delay(t, m.val || 0); this.log('  ' + t.name + ' 行动延后 ' + pct(m.val || 0), 'full'); }
      } else if (kind === 'sp') {
        const before = this.sp;
        this.sp = clamp(this.sp + (m.val || 1), 0, this.max_sp);
        if (this.sp > before) this.sp_gained += this.sp - before; else this.sp_spent += before - this.sp;
        this.log('  战技点 ' + before + ' → ' + this.sp, 'full');
      } else if (kind === 'sp_max') {
        this.max_sp = Math.min(12, this.max_sp + (m.val || 1));
        this.log('  战技点上限 → ' + this.max_sp, 'full');
      } else if (kind === 'sp_set') {
        this.sp = clamp(m.val || 0, 0, this.max_sp);
      } else if (kind === 'energy') {
        this.counters.energy_given += (m.val || 0) * tl.length;
        for (const t of tl) if (t.side === 'ally') t.energy = Math.min(t.energy_max, t.energy + (m.val || 0));
      } else if (kind === 'heal') {
        for (const t of tl) {
          if (!t.alive()) continue;
          const amt = (caster.stat('atk') * (m.mul || 0) + (m.flat || 0)) *
            (1 + caster.statPct('heal_bonus')) * (1 + t.statPct('heal_taken'));
          const actual = Math.min(t.max_hp - t.hp, amt);
          t.hp += actual; caster.healed += actual;
          this.log('  ' + t.name + ' 回复 ' + fmt(actual) + ' 生命', 'full');
        }
      } else if (kind === 'shield') {
        for (const t of tl) {
          const amt = (caster.stat('atk') * (m.mul || 0) + (m.flat || 0)) * (1 + caster.statPct('shield_bonus'));
          t.shield += amt;
          this.log('  ' + t.name + ' 获得护盾 ' + fmt(amt), 'full');
        }
      } else if (kind === 'summon') {
        for (const t of (m.target === 'self' ? [caster] : tl)) {
          if (!t.alive()) continue;
          const sm = {
            name: m.summon_name || name, owner: t.name, mul: m.mul || 0, hits: m.hits || 1,
            tough: m.tough || 0, target: m.sm_target || 'single',
            trigger: m.sm_trigger || 'on_ally_action', per: m.per || 1, counter: 0,
            tag: m.tag || '召唤物', element: m.element || t.element, note: m.note || '', charge: 0
          };
          t.summons = t.summons.filter(s => s.name !== sm.name);
          t.summons.push(sm);
          this.log('  召唤 ' + sm.name + '（' + sm.note + '）', 'full');
        }
      } else if (kind === 'charge') {
        const tag = m.tag || '层数';
        caster.charges[tag] = Math.min(m.max || 999, (caster.charges[tag] || 0) + (m.val || 1));
        if (tag === '残梦' || tag === '怨念') caster.energy = Math.min(caster.energy_max, caster.energy + (m.val || 1));
        this.log('  ' + caster.name + ' ' + tag + '：' + caster.charges[tag] + '/' + (m.max || 999), 'full');
      } else if (kind === 'ult_gate') {
        caster.ult_gate = m.max || 9;
        caster.ult_gate_name = m.tag || '充能';
      } else if (kind === 'enhance_basic') {
        caster.enhanced_basic = m.val !== undefined ? m.val : 1;
        caster.enhanced_mul = m.mul || caster.enhanced_mul;
        caster.enhanced_tough = m.tough || caster.enhanced_tough;
        caster.enhanced_tag = m.tag || '强化普攻';
      } else if (kind === 'extra_action') {
        caster.extra_actions += (m.val || 1);
        this.log('  ' + caster.name + ' 触发额外行动', 'full');
      } else if (kind === 'implant_weakness') {
        for (const t of tl) {
          if (t.side === 'enemy') {
            if (!t.data.implanted) t.data.implanted = [];
            for (const e of (m.elements || [])) if (t.data.implanted.indexOf(e) < 0) t.data.implanted.push(e);
            this.log('  ' + t.name + ' 植入弱点：' + (m.elements || []).join(','), 'full');
          }
        }
      } else if (kind === 'dispel') {
        for (const t of tl) t.buffs = t.buffs.filter(b => !(b.kind === 'debuff' && (!m.only || m.only.indexOf(b.name) >= 0)));
      } else if (kind === 'death_save') {
        caster.death_save += (m.val || 1);
      } else if (kind === 'taunt') {
        caster.taunt = true;
        this.applyMechanic(caster, { kind: 'buff', target: 'self', name: '嘲讽',
          stats: { dmg_reduction: m.dmg_reduction !== undefined ? m.dmg_reduction : 0.2 },
          actions: m.actions || 2 });
      } else if (kind === 'dot_detonate') {
        this.counters.dot_detonations += tl.length;
        for (const t of tl) {
          for (const b of t.buffs) {
            if (b.kind === 'dot' && b.active) {
              const owner = this.findUnit(b.owner);
              if (owner) {
                const d = this.applyDamage(owner, t, b.dot_mul * Math.max(1, b.stacks),
                  '引爆' + b.name, b.dot_element, { dot: true, can_break: false });
                this.log('  引爆 ' + b.name + ' → ' + t.name + ' ' + fmt(d), 'full');
              }
              b.active = false;
            }
          }
        }
      } else if (kind === 'follow_up') {
        this.doFollowUp(caster, m, src);
      } else if (kind === 'revive') {
        for (const t of tl) if (!t.alive() && t.side === 'ally') {
          t.dead = false; t.hp = t.max_hp * (m.ratio || 0.5);
          this.log('  ' + t.name + ' 被复活', 'full');
        }
      } else if (kind === 'custom') {
        this.doCustom(caster, m, src, extra);
      }
    }

    doFollowUp(caster, m, src) {
      const es = this.aliveEnemies();
      if (!es.length) return;
      const mode = m.target || 'single';
      let tl = mode === 'aoe' || mode === 'enemies' ? es :
        (mode === 'blast' ? this.pickTarget('blast', caster) :
          (src && src.length && src[0].alive() ? src : this.pickTarget('single', caster)));
      const hits = m.hits || 1, mul = m.mul || 0, tough = m.tough || 0;
      for (const t of tl) {
        for (let i = 0; i < hits; i++) {
          if (!t.alive()) break;
          const d = this.applyDamage(caster, t, mul, m.tag || '追加攻击', caster.element,
            { tough: tough / hits, super_break_factor: m.super_break || 0 });
          if (this.verbosity === 'full') this.log('  ' + caster.name + ' ' + (m.tag || '追加攻击') + ' → ' + t.name + ' ' + fmt(d), 'full');
        }
      }
      caster.follow_count += 1;
      this.counters.follow_ups += 1;
      for (const sub of (m.then || [])) this.applyMechanic(caster, sub, tl);
    }

    doCustom(caster, m, src, extra) {
      const id = m.id || '';
      const es = this.aliveEnemies();
      if (id === 'acheron_ult') {
        const stacks = Math.min(9, Math.floor(caster.charges['怨念'] || 0));
        const bonus = (m.per_stack !== undefined ? m.per_stack : 0.15) * stacks;
        for (const t of es) {
          const d = this.applyDamage(caster, t, (m.mul || 3.0) + bonus, '终结技', caster.element,
            { bonus: m.bonus_dmg || 0, tough: m.tough || 60 });
          this.log('  ' + caster.name + ' 终结技（怨念' + stacks + '层）→ ' + t.name + ' ' + fmt(d), 'full');
        }
      } else if (id === 'firefly_ult') {
        for (const t of es) {
          this.delay(t, m.delay !== undefined ? m.delay : 0.25);
          const d = this.applyDamage(caster, t, (m.mul || 1.4), '终结技', caster.element, { tough: m.tough || 40 });
          this.log('  ' + caster.name + ' 终结技 → ' + t.name + ' ' + fmt(d), 'full');
        }
      } else if (id === 'kafka_ult') {
        for (const t of es) {
          this.applyDamage(caster, t, m.mul || 1.2, '终结技', caster.element, { tough: m.tough || 30 });
          this.applyMechanic(caster, { kind: 'dot_detonate', target: 'target' }, [t]);
        }
      } else if (id === 'castorice_ult') {
        const stacks = caster.charges['新叶'] || 0;
        const mul = (m.mul || 2.0) + stacks * (m.per_stack !== undefined ? m.per_stack : 0.15);
        for (const t of es) {
          const d = this.applyDamage(caster, t, mul, '终结技/死龙', caster.element, { tough: m.tough || 60 });
          this.log('  ' + caster.name + ' 死龙吐息 → ' + t.name + ' ' + fmt(d), 'full');
        }
      } else if (id === 'phainon_ult') {
        const hits = m.hits || 8;
        for (const t of es) {
          for (let i = 0; i < hits; i++) this.applyDamage(caster, t, m.mul || 0.8, '终结技/变身', caster.element, { tough: (m.tough || 80) / hits });
          this.log('  ' + caster.name + ' 变身连击 → ' + t.name, 'full');
        }
      } else if (id === 'jingyuan_summon') {
        const sm = caster.summons.find(s => s.name === '神君');
        if (!sm) return;
        const hits = Math.min(10, Math.max(1, sm.charge));
        sm.charge = 0;
        for (const t of es) for (let i = 0; i < hits; i++) {
          if (!t.alive()) break;
          this.applyDamage(caster, t, sm.mul, '神君', sm.element, { tough: sm.tough / hits });
        }
        caster.follow_count += 1;
        this.log('  神君降下 ' + hits + ' 段打击', 'full');
      } else if (id === 'dhil_enhance') {
        const pts = Math.floor(caster.charges['逆鳞'] || 0);
        const lvl = Math.min(3, Math.max(1, pts));
        const mul = [0, 1.32, 2.16, 3.24][lvl];
        caster.charges['逆鳞'] = 0;
        for (const t of this.pickTarget('single', caster)) {
          const d = this.applyDamage(caster, t, mul, '普攻·' + lvl + '段', caster.element, { tough: 30 * lvl });
          this.log('  ' + caster.name + ' ' + lvl + '段强化普攻 → ' + t.name + ' ' + fmt(d), 'full');
        }
      } else if (id === 'bronya_basic_sp') {
        // 布洛妮娅天赋「先人一步」：普攻后自身行动提前 30%（普攻回复 1 战技点由普攻通用逻辑结算）
        this.advance(caster, 0.3);
        this.log('  ' + caster.name + ' 先人一步：行动提前 30%', 'full');
      } else if (id === 'asta_speed') {
        const n = Math.floor(caster.charges['蓄能'] || 0);
        if (n > 0) for (const a of this.aliveAllies()) this.addBuff(caster, a,
          makeBuff('「蓄能」', caster.name, { spd: 0.10 * n }, { actions: 1, clock: this.clock }));
      } else if (id === 'luocha_auto_heal') {
        const aa = this.aliveAllies();
        if (aa.length) {
          const t = aa.slice().sort((a, b) => a.hp / a.max_hp - b.hp / b.max_hp)[0];
          if (t.hp < t.max_hp * 0.92) this.applyMechanic(caster, { kind: 'heal', target: 'lowest_hp_ally', mul: 0.65, name: '自动治疗' });
        }
      } else if (id === 'firefly_ult_real') {
        this.advance(caster, 1.0);
        caster.charges['完全燃烧'] = 1;
        this.addBuff(caster, caster, makeBuff('完全燃烧', caster.name,
          { spd_flat: 60.0, break_eff: 0.25, break_dmg: 0.20, break_efficiency: 0.50, dmg_reduction: 0.40 },
          { actions: 99, clock: this.clock }));
        caster.enhanced_basic = 3; caster.enhanced_mul = 2.0; caster.enhanced_tough = 15;
        caster.enhanced_tag = '火萤Ⅳ型-底火斩击';
        for (const t of this.aliveEnemies()) {
          this.delay(t, 0.25);
          this.applyDamage(caster, t, 1.5, '终结技·完全燃烧', caster.element, { tough: 30 });
        }
      } else if (id === 'fugue_super_break') {
        const tgt = (extra && extra.broken_target);
        if (tgt && tgt.alive()) this.applyDamage(caster, tgt, 1.0, '超击破·云火昭', caster.element,
          { super_break_factor: 1.0, can_break: false });
      } else if (id === 'ruanmei_break_dmg') {
        const tgt = (extra && extra.broken_target);
        if (tgt && tgt.alive()) this.applyDamage(caster, tgt, 1.2, '天赋·击破伤害', '冰',
          { is_break_dmg: true, can_break: false });
      } else if (id === 'acheron_debuff_charge') {
        caster.energy = Math.min(caster.energy_max, caster.energy + 1);
        caster.charges['集真赤'] = Math.min(99, (caster.charges['集真赤'] || 0) + 1);
      } else if (id === 'acheron_ult_real') {
        const stacks = Math.min(9, Math.floor(caster.charges['集真赤'] || 0));
        caster.energy = 0; caster.charges['残梦'] = 0; caster.charges['集真赤'] = 0;
        const bonus = stacks * 0.12;
        for (const t of this.aliveEnemies()) {
          for (let i = 0; i < 3; i++) this.applyDamage(caster, t, 0.24 + bonus / 3, '啼泽雨斩', caster.element, { tough: 20 / 3 });
          this.applyDamage(caster, t, 1.20 + bonus, '黄泉返渡', caster.element, { tough: 20 });
          this.addBuff(caster, t, makeBuff('「残梦」全抗降低', caster.name, { res: -0.20 }, { actions: 2, clock: this.clock, kind: 'debuff' }));
        }
      } else if (id === 'kafka_ult_real') {
        for (const t of this.aliveEnemies()) {
          this.applyDamage(caster, t, 0.80, '终结技', caster.element, { tough: 20 });
          this.addBuff(caster, t, makeBuff('触电', caster.name, {}, { kind: 'dot', actions: 2, clock: this.clock,
            dot_mul: 2.90, dot_element: '雷', tag: '终结技' }));
          this.applyMechanic(caster, { kind: 'dot_detonate', target: 'target' }, [t]);
        }
      } else if (id === 'feixiao_ult') {
        if ((caster.charges['飞黄'] || 0) >= 6) {
          caster.charges['飞黄'] = 0;
          for (const t of es) for (let i = 0; i < 3; i++) this.applyDamage(caster, t, 1.4, '天击', caster.element, { tough: 20 });
          caster.follow_count += 1;
          this.log('  ' + caster.name + ' 触发「天击」全体追加攻击');
        }
      } else if (id === 'ailian_ult') {
        for (const t of es) {
          this.applyDamage(caster, t, m.mul !== undefined ? m.mul : 4.0, '终结技·欢迎来到冰河纪', caster.element, { tough: m.tough !== undefined ? m.tough : 20 });
          if (t.alive() && t.buffs.some(b => b.active && b.name === '咬痕')) {
            this.applyDamage(caster, t, m.mark_mul !== undefined ? m.mark_mul : 2.4, '终结技·咬痕追加', caster.element, { tough: 0, can_break: false });
          }
        }
      } else if (id === 'linghao_link') {
        const allies = this.aliveAllies();
        const ailian = allies.find(a => a.name === '艾莲');
        const astra = allies.find(a => a.name === '耀嘉音');
        if (caster.name === '耀嘉音') {
          if (ailian) {
            for (const t of es) this.applyDamage(astra, t, 1.6, '零号连线·高歌，倾落华彩', astra.element, { tough: 10 });
            for (const t of this.pickTarget('single', ailian)) this.applyDamage(ailian, t, 1.0, '零号连线·利齿修剪法', ailian.element, { tough: 10 });
            for (const t of this.pickTarget('blast', ailian)) this.applyDamage(ailian, t, 4.0, '零号连线·冰海潜游式', ailian.element, { tough: 10 });
            ailian.follow_count += 1;
            this.log('  零号连线：耀嘉音 + 艾莲连携攻击');
          } else {
            caster.energy = Math.min(caster.energy_max, caster.energy + 40.0);
            this.log('  耀嘉音单独作战：终结技额外恢复 40 点能量', 'full');
          }
        } else if (caster.name === '艾莲' && astra) {
          for (const t of this.pickTarget('blast', caster)) this.applyDamage(caster, t, 4.0, '零号连线·冰海潜游式', caster.element, { tough: 10 });
          for (const t of this.pickTarget('blast', astra)) this.applyDamage(astra, t, 1.8, '零号连线·共舞，跃动轻音', astra.element, { tough: 10 });
          astra.extra_actions += 1;
          this.log('  零号连线：艾莲 + 耀嘉音连携攻击，耀嘉音获得额外回合');
        }
      }
    }

    runMechs(unit, trigger, extra) {
      for (const m of (unit.data.mechs || [])) {
        if ((m.trigger || 'always') !== trigger) continue;
        // 队友只是施放增益/治疗、未造成伤害时，不触发依赖攻击的友方追击
        if (trigger === 'on_ally_action' && m.kind === 'follow_up' && extra && extra.attacked === false) continue;
        this.applyMechanic(unit, m, null, extra);
      }
    }
    onBreak(breaker, target, element) {
      const map = { '火': ['灼烧', 0.32], '物理': ['裂伤', 0.30], '雷': ['感电', 0.26],
        '风': ['风化', 0.28], '冰': ['冻结', 0], '量子': ['纠缠', 0.24], '虚数': ['禁锢', 0] };
      const item = map[element] || ['击破', 0];
      if (item[1] > 0) this.addBuff(breaker, target, makeBuff(item[0], breaker.name, {},
        { kind: 'dot', actions: 2, dot_mul: item[1], dot_element: element, clock: this.clock, tag: '击破' }));
      if (element === '冰' || element === '虚数') this.delay(target, 0.15);
    }
    onAllyHit(target, attacker) {
      if (!target.alive()) return;
      for (const m of (target.data.mechs || [])) if (m.trigger === 'on_hit_taken') this.applyMechanic(target, m, [attacker]);
      if (target.data.counter_on_hit) {
        this.advance(target, target.data.counter_on_hit);
        this.doFollowUp(target, { mul: target.data.counter_mul || 0.8, tag: '反击',
          target: 'single', tough: target.data.counter_tough || 20 }, [attacker]);
        this.log('  ' + target.name + ' 触发反击！', 'full');
      }
    }
    tickBuffs(unit, onAction) {
      const keep = [];
      for (const b of unit.buffs) {
        if (!b.active) continue;
        if (b.expire_av !== null && this.clock >= b.expire_av) continue;
        if (onAction && b.duration_actions !== null) {
          // 本回合刚施加的增益不在施放当回合结束时扣回合数（自身增益应覆盖接下来的 N 次行动）
          if (b.applied_turn === this.turn_serial) { keep.push(b); continue; }
          b.duration_actions -= 1;
          if (b.duration_actions <= 0) continue;
        }
        keep.push(b);
      }
      unit.buffs = keep;
    }
    triggerSummon(owner, sm) {
      if (sm.name === '神君') {
        sm.charge = Math.min(10, sm.charge + 1);
        this.log('  神君蓄力 ' + sm.charge + '/10', 'full');
        if (sm.charge >= 6) this.doCustom(owner, { id: 'jingyuan_summon' });
        return;
      }
      const tl = this.pickTarget(sm.target, owner);
      for (const t of tl) for (let i = 0; i < sm.hits; i++) {
        if (!t.alive()) break;
        const d = this.applyDamage(owner, t, sm.mul, sm.tag, sm.element, { tough: sm.tough / sm.hits });
        if (this.verbosity === 'full') this.log('  ' + sm.name + ' ' + sm.tag + ' → ' + t.name + ' ' + fmt(d), 'full');
      }
      owner.follow_count += 1;
      this.counters.follow_ups += 1;
    }
    finishAction(unit) {
      unit.actions += 1;
      if (unit.extra_actions > 0) { unit.extra_actions -= 1; unit.av = this.clock; }
      else unit.av = this.clock + unit.avCost();
      this.tickBuffs(unit, true);
      for (const sm of unit.summons.slice()) {
        if (!unit.alive() || !this.aliveEnemies().length) break;
        sm.counter += 1;
        if (sm.trigger === 'on_ally_action' && sm.counter % Math.max(1, sm.per) === 0) this.triggerSummon(unit, sm);
        else if (sm.trigger === 'every_cycle' && sm.counter >= sm.per) { this.triggerSummon(unit, sm); sm.counter = 0; }
      }
      this.runMechs(unit, 'after_action');
      // 队友行动后的联动触发（如知更鸟/欢愉命途的协战追击、遐蝶的蓄层）
      if (unit.side === 'ally' && this._lastAllyAction && this._lastAllyAction.actor === unit) {
        const ctx = this._lastAllyAction;
        this._lastAllyAction = null;
        for (const a of this.aliveAllies()) {
          if (a !== unit) this.runMechs(a, 'on_ally_action', { caster: unit, kind: ctx.kind, attacked: ctx.attacked });
        }
      }
    }
    takeAction(unit) {
      this.clock = Math.max(this.clock, unit.av);
      this.turn_serial += 1;
      if (unit.side === 'enemy') this.enemyAction(unit); else this.allyAction(unit);
      this.finishAction(unit);
    }
    energyGain(u, base) { u.energy = Math.min(u.energy_max, u.energy + base * (1 + u.stat('err'))); }
    performHit(u, act, tag) {
      if ((act.mul || 0) <= 0 && (act.hits || 1) <= 1) { this.log(u.name + ' 使用' + tag + '（辅助）'); return; }
      const tl = this.pickTarget(act.target || 'single', u);
      if (!tl.length) return;
      const hits = act.hits || 1, mul = act.mul || 1.0, tough = act.tough || 0;
      const sb = act.super_break !== undefined ? act.super_break : (u.data.super_break || 0);
      const element = act.element || u.element;
      let total = 0;
      for (const t of tl) for (let i = 0; i < hits; i++) {
        if (!t.alive()) break;
        const d = this.applyDamage(u, t, hits > 1 && act.split !== false ? mul / hits : mul, tag, element,
          { bonus: act.bonus || 0, tough: tough / hits, super_break_factor: sb });
        total += d;
      }
      const who = tl.map(t => t.name).join(',');
      this.log(u.name + ' 使用' + tag + ' → ' + who + (this.verbosity === 'full' ? '  ' + fmt(total) : ''));
      this._lastTargets = tl;
    }
    castBasic(u, enhanced) {
      const act = u.data.basic || {};
      if (enhanced) {
        const mul = u.enhanced_mul || (act.mul || 1) * 1.6;
        const tough = u.enhanced_tough || (act.tough || 30) * 1.5;
        this.performHit(u, { mul, hits: act.hits || 1, tough, target: u.data.enhanced_target || 'single' }, u.enhanced_tag);
      } else this.performHit(u, act, '普攻');
      const before = this.sp;
      const spGain = (enhanced && u.data.enhanced_no_sp) ? 0 : (act.sp !== undefined ? act.sp : 1);
      this.sp = Math.min(this.max_sp, this.sp + spGain);
      if (this.sp > before) this.sp_gained += this.sp - before;
      this.energyGain(u, act.energy !== undefined ? act.energy : 20);
      u.basic_count += 1;
    }
    castSkill(u) {
      const act = u.data.skill || {};
      if (act.hp_cost_ratio) u.hp = Math.max(1, u.hp - u.max_hp * act.hp_cost_ratio);
      this.performHit(u, act, '战技');
      const before = this.sp;
      this.sp = clamp(this.sp + (act.sp !== undefined ? act.sp : -1), 0, this.max_sp);
      if (this.sp < before) this.sp_spent += before - this.sp;
      if (act.fixed_energy) u.energy = Math.min(u.energy_max, u.energy + act.fixed_energy);
      else this.energyGain(u, act.energy !== undefined ? act.energy : 30);
      u.skill_count += 1;
    }
    castUlt(u) {
      const act = u.data.ult || {};
      if (act.custom_id) this.doCustom(u, Object.assign({ id: act.custom_id }, act));
      else this.performHit(u, act, '终结技');
      for (const m of (act.mechs || [])) this.applyMechanic(u, m);
      this.runMechs(u, 'on_ult');
      for (const a of this.aliveAllies()) if (a !== u) this.runMechs(a, 'on_ally_ult', { caster: u });
      if (u.ult_gate_name) u.charges[u.ult_gate_name] = 0;
      this.log('  ★ ' + u.name + ' 释放终结技');
    }
    chooseSkill(u) {
      const ai = u.data.ai || 'dps';
      const sf = u.data.skill && u.data.skill.sp !== undefined ? u.data.skill.sp : -1;
      const cost = sf < 0 ? Math.max(1, -sf) : 0;
      if (cost === 0) return true;
      if (ai === 'support') {
        const nb = u.buffs.filter(b => b.active && b.kind === 'buff').length;
        if (nb < (u.data.desired_buffs || 1) && this.sp >= cost) return true;
        if (this.sp >= 5 && u.energy < u.energy_max) return true;
        return false;
      }
      if (ai === 'healer') {
        const low = this.aliveAllies().some(a => a.hp / a.max_hp < 0.72);
        if (low && this.sp >= cost) return true;
        return this.sp >= 6;
      }
      if (ai === 'tank') return u.shield < u.max_hp * 0.10 && this.sp >= cost;
      if (this.sp >= cost) {
        if (this.sp <= 1 && u.energy > u.energy_max * 0.7) return false;
        return true;
      }
      return false;
    }
    allyAction(u) {
      if (!u.alive()) return;
      this.applyAllyChoice(u, this.defaultAction(u));
    }
    afterSkillLike(u, kind) {
      this.runMechs(u, 'on_' + kind + '_after');
      if (kind === 'ult') for (const sm of u.summons.slice()) if (sm.trigger === 'on_ult') this.triggerSummon(u, sm);
    }
    enemyAction(e) {
      if (!e.alive()) return;
      this.tickBuffs(e, false);
      this.tickEnemyDots(e);
      if (!e.alive()) return;
      const aa = this.aliveAllies();
      if (!aa.length) return;
      const taunt = aa.filter(a => a.taunt);
      const pool = taunt.length ? taunt : aa;
      this.target_cursor = (this.target_cursor + 1) % pool.length;
      const t = pool[this.target_cursor];
      this.applyDamage(e, t, e.data.skill_mul || 1.0, '敌方攻击', e.data.element || '', { can_break: false });
      this.log(e.name + ' 攻击 ' + t.name + '（' + e.name + ' 剩余 ' + fmt(e.hp) + ' HP）', 'full');
      if (e.broken) { e.broken = false; e.toughness = e.max_toughness; this.log('  ' + e.name + ' 韧性恢复', 'full'); }
    }
    tickEnemyDots(e) {
      for (const b of e.buffs.slice()) {
        if (b.kind !== 'dot' || !b.active) continue;
        const owner = this.findUnit(b.owner);
        if (owner) {
          const d = this.applyDamage(owner, e, b.dot_mul * Math.max(1, b.stacks), '持续伤害·' + b.name,
            b.dot_element, { dot: true, can_break: false });
          if (this.verbosity === 'full') this.log('  ' + b.name + ' → ' + e.name + ' ' + fmt(d), 'full');
        }
        b.duration_actions = (b.duration_actions || 1) - 1;
        if (b.duration_actions <= 0) b.active = false;
      }
    }
    setup() {
      for (const u of this.allies.concat(this.enemies)) {
        u.av = u.avCost() / (1 + (u.data.start_advance || 0));
        this.runMechs(u, 'on_battle_start');
      }
      for (const u of this.allies) this.runMechs(u, 'on_combat_start');
      this.log('战斗开始：' + this.allies.map(a => a.name).join(' / ') + ' VS ' + this.enemies.map(e => e.name).join(' / '));
    }
    legalActions(u) {
      const acts = ['basic'];
      const sf = u.data.skill && u.data.skill.sp !== undefined ? u.data.skill.sp : -1;
      const cost = sf < 0 ? Math.max(1, -sf) : 0;
      if (this.sp >= cost && u.enhanced_basic <= 0) acts.push('skill');
      let ultOk = u.energy >= u.energy_max - 1e-6;
      if (ultOk && u.ult_gate > 0) ultOk = (u.charges[u.ult_gate_name] || 0) >= u.ult_gate;
      if (ultOk) acts.push('ult');
      return acts;
    }
    defaultAction(u) {
      let ultOk = u.energy >= u.energy_max - 1e-6;
      if (ultOk && u.ult_gate > 0) ultOk = (u.charges[u.ult_gate_name] || 0) >= u.ult_gate;
      if (ultOk) return 'ult';
      if (u.enhanced_basic > 0) return 'basic';
      return this.chooseSkill(u) ? 'skill' : 'basic';
    }
    applyAllyChoice(u, action) {
      if (!u.alive()) return;
      this.tickBuffs(u, false);
      this._lastTargets = null;
      const dmg0 = this.total_damage;
      this.runMechs(u, 'on_turn_start');
      const legal = this.legalActions(u);
      if (action === 'ult' && legal.indexOf('ult') >= 0) {
        this.castUlt(u); u.energy = 0; u.ult_count += 1;
        this.ult_events += 1; this.counters.ults += 1;
        this.afterSkillLike(u, 'ult');
        this._lastAllyAction = { actor: u, kind: 'ult', attacked: this.total_damage > dmg0 };
        return;
      }
      if (action === 'skill' && legal.indexOf('skill') >= 0) {
        this.castSkill(u); this.runMechs(u, 'on_skill');
        for (const a of this.aliveAllies()) if (a !== u) this.runMechs(a, 'on_ally_skill', { caster: u });
        this.afterSkillLike(u, 'skill');
        this._lastAllyAction = { actor: u, kind: 'skill', attacked: this.total_damage > dmg0 };
        return;
      }
      const enhanced = u.enhanced_basic > 0;
      if (enhanced) {
        u.enhanced_basic -= 1;
        this.castBasic(u, true);
        this.runMechs(u, 'on_basic');
        this.afterSkillLike(u, 'basic');
        this._lastAllyAction = { actor: u, kind: 'basic', attacked: this.total_damage > dmg0 };
        return;
      }
      this.castBasic(u, false);
      this.runMechs(u, 'on_basic');
      for (const a of this.aliveAllies()) if (a !== u) this.runMechs(a, 'on_ally_basic', { caster: u });
      this.afterSkillLike(u, 'basic');
      this._lastAllyAction = { actor: u, kind: 'basic', attacked: this.total_damage > dmg0 };
    }
    nextAllyDecision() {
      const maxSteps = Math.floor(this.max_cycles * CYCLE_AV / 3) + 500;
      for (let i = 0; i < maxSteps; i++) {
        const active = this.allies.concat(this.enemies).filter(u => u.alive());
        if (!this.aliveEnemies().length) { this.result = '胜利'; return null; }
        if (!this.aliveAllies().length) { this.result = '失败'; return null; }
        const u = this.pickActor(active);
        if (u.av >= this.max_cycles * CYCLE_AV) { this.result = '超时'; return null; }
        if (u.side === 'enemy') { this.takeAction(u); continue; }
        this.clock = Math.max(this.clock, u.av);
        this.tickBuffs(u, false);
        return u;
      }
      this.result = '超时';
      return null;
    }
    stepAllyAction(u, action) {
      const d0 = this.total_damage, b0 = this.break_events, u0 = this.ult_events;
      this.turn_serial += 1;
      this.applyAllyChoice(u, action);
      this.finishAction(u);
      return { damage: this.total_damage - d0, breaks: this.break_events - b0, ults: this.ult_events - u0 };
    }
    pickActor(active) {
      // 与 Python 版 min(active, key=(av, ally优先)) 完全一致：精确比较 AV，平局取靠前单位
      let best = null;
      for (const x of active) {
        if (!best) { best = x; continue; }
        if (x.av < best.av) best = x;
        else if (x.av === best.av && x.side === 'ally' && best.side !== 'ally') best = x;
      }
      return best;
    }
    run() {
      this.setup();
      const maxSteps = Math.floor(this.max_cycles * CYCLE_AV / 3) + 200;
      for (let i = 0; i < maxSteps; i++) {
        const active = this.allies.concat(this.enemies).filter(u => u.alive());
        if (!active.length || !this.aliveEnemies().length || !this.aliveAllies().length) break;
        const u = this.pickActor(active);
        if (u.av >= this.max_cycles * CYCLE_AV) { this.result = '超时'; break; }
        this.takeAction(u);
      }
      if (!this.aliveEnemies().length) this.result = '胜利';
      else if (!this.aliveAllies().length) this.result = '失败';
      else if (this.result !== '超时') this.result = '超时';
      return this.summary();
    }
    synergyReport() {
      const tags = {};
      for (const a of this.allies) for (const t of (a.data.tags || [])) {
        if (!tags[t]) tags[t] = [];
        tags[t].push(a.name);
      }
      const total = Math.max(1, this.total_damage);
      const fuKeys = ['追加','追击','反击','神君','协奏','协同','天击','提提','衣匠','账账',
        '诠释','追随','门径','余音','裁决','点赞','笑谑','卜算','月影','迷思','死龙','变身'];
      let dotDmg = 0, fuDmg = 0;
      for (const src of Object.keys(this.dmgBySource)) {
        for (const k of Object.keys(this.dmgBySource[src])) {
          const v = this.dmgBySource[src][k];
          if (k.indexOf('持续') >= 0 || k.indexOf('引爆') >= 0 || k.indexOf('奥迹') >= 0) dotDmg += v;
          if (fuKeys.some(x => k.indexOf(x) >= 0)) fuDmg += v;
        }
      }
      const c = this.counters;
      const out = [];
      const add = (name, members, detail, share) => out.push({
        name, members: Array.from(new Set(members)), detail,
        share: share !== null && share !== undefined ? Math.round(share * 10) / 10 : null
      });
      if (tags.super_break && tags.break_efficiency && tags.break_vuln)
        add('超击破闭环', tags.super_break.concat(tags.break_efficiency, tags.break_vuln),
          '削韧效率→击破→击破易伤→超击破增伤；击破 ' + c.breaks + ' 次，超击破命中 ' + c.super_break_hits + ' 次',
          c.super_break_damage / total * 100);
      if (tags.dot_applier && tags.dot_detonate)
        add('DoT 引爆闭环', tags.dot_applier.concat(tags.dot_detonate),
          '叠层→引爆→再叠层；持续/引爆伤害 ' + fmt(dotDmg) + '，引爆 ' + c.dot_detonations + ' 次',
          dotDmg / total * 100);
      if ((tags.follow_up || []).length >= 2)
        add('追击协同', tags.follow_up,
          '多源追加攻击与召唤物协同；追击类触发 ' + c.follow_ups + ' 次', fuDmg / total * 100);
      if (tags.advance && this.allies.some(a => a.data.path === '同谐'))
        add('拉条增益窗口', tags.advance,
          '行动提前与增伤/暴伤覆盖主 C；拉条 ' + c.advances + ' 次，增益施加 ' + c.buff_applied + ' 次');
      if (tags.energy_battery && (tags.ult_gate || tags.energy_battery.length >= 2))
        add('充能循环', tags.energy_battery.concat(tags.ult_gate || []),
          '充能拐支撑终结技节奏；全队回能 ' + fmt(c.energy_given) + '，终结技 ' + c.ults + ' 次');
      if (tags.def_down && tags.vuln)
        add('减防与易伤乘算', tags.def_down.concat(tags.vuln),
          '防御区与易伤区独立乘算；施加负面 ' + c.debuff_applied + ' 次');
      if (tags.sp_generator && tags.sp_heavy)
        add('战技点经济', tags.sp_generator.concat(tags.sp_heavy),
          '回点与耗点角色配对；消耗 ' + this.sp_spent + ' / 回复 ' + this.sp_gained);
      return out;
    }
    summary() {
      const cycles = this.clock / CYCLE_AV;
      const characters = {};
      for (const a of this.allies) {
        const src = this.dmgBySource[a.name] || {};
        characters[a.name] = {
          total: Math.round(a.damage_dealt * 10) / 10,
          share: Math.round(a.damage_dealt / Math.max(1, this.total_damage) * 10000) / 100,
          by_source: Object.keys(src).sort((x, y) => src[y] - src[x]).reduce((o, k) => { o[k] = Math.round(src[k] * 10) / 10; return o; }, {}),
          actions: a.actions, skill: a.skill_count, basic: a.basic_count, ult: a.ult_count,
          follow_up: a.follow_count, breaks: a.break_count, healed: Math.round(a.healed * 10) / 10,
          alive: a.alive(), hp_left: Math.round(a.hp * 10) / 10
        };
      }
      return {
        result: this.result, cycles: Math.round(cycles * 100) / 100, av: Math.round(this.clock * 10) / 10,
        total_damage: Math.round(this.total_damage * 10) / 10,
        dps_per_cycle: Math.round(this.total_damage / Math.max(0.1, cycles) * 10) / 10,
        break_events: this.break_events, ult_events: this.ult_events,
        sp_spent: this.sp_spent, sp_gained: this.sp_gained,
        enemies_remaining: this.enemies.filter(e => e.alive()).map(e => ({ name: e.name, hp: Math.round(e.hp), max_hp: Math.round(e.max_hp) })),
        characters, synergy: this.synergyReport(), counters: this.counters,
        relics: this.allies.reduce((o, a) => { o[a.name] = a.data.relics_used || null; return o; }, {}),
        logs: this.logs
      };
    }
  }

  function makeAlly(data, opt) {
    if (opt.relics && !opt.relics.main && data.default_relics && data.default_relics.main)
      opt.relics.main = Object.assign({}, data.default_relics.main);
    opt = opt || {};
    const d = clone(data);
    const allMechs = (d.mechs || []).slice();
    for (const [slot, trig] of [['basic', 'on_basic'], ['skill', 'on_skill'], ['ult', 'on_ult']]) {
      for (const m of ((d[slot] && d[slot].mechs) || [])) {
        const nm = clone(m); if (!nm.trigger) nm.trigger = trig; allMechs.push(nm);
      }
    }
    d.mechs = allMechs;
    const gear = opt.gear || DEFAULT_GEAR;
    const lc = opt.lc || {};
    const lcs = lc.stats || {};
    const final = d.final_stats || {};
    const scale = opt.level && opt.level < 80 ? 0.85 + 0.15 * (opt.level - 1) / 79 : 1.0;
    const val = (key, def, formula) => final[key] !== undefined ? final[key] * scale : formula((d[key] !== undefined ? d[key] : def) + (lcs[key] || 0)) * scale;
    const u = new Unit({
      name: d.name, side: 'ally',
      max_hp: val('hp', 1200, x => x * gear.hp_mult + gear.hp_flat),
      atk: val('atk', 650, x => x * gear.atk_mult + gear.atk_flat),
      defense: val('def', 500, x => x * gear.def_mult + gear.def_flat),
      spd: val('spd', 105, x => x + gear.spd_flat) + (lcs.spd_flat || 0),
      crit_rate: Math.min(1, val('crit_rate', 0.05, x => x + gear.crit_rate) + (lcs.crit_rate || 0)),
      crit_dmg: val('crit_dmg', 0.50, x => x + gear.crit_dmg) + (lcs.crit_dmg || 0),
      break_eff: val('break_eff', 0, x => x + gear.break_eff) + (lcs.break_eff || 0),
      err: val('err', 0, x => x + gear.err) + (lcs.err || 0),
      energy_max: d.energy_max || 120, element: d.element || '', path: d.path || '',
      rarity: d.rarity || 5, data: d
    });
    u.hp = u.max_hp;
    if (lc && lc.mechs) d.mechs = d.mechs.concat(lc.mechs);
    for (const k of Object.keys(d.initial_charges || {})) u.charges[k] = d.initial_charges[k];
    const cp = d.custom_panel;
    if (cp) {
      d.relics_used = { custom_panel: true };
      const fm = {hp:'max_hp', atk:'atk', def:'defense', spd:'spd', crit_rate:'crit_rate',
        crit_dmg:'crit_dmg', break_eff:'break_eff', err:'err', energy_max:'energy_max'};
      for (const k of Object.keys(fm)) if (cp[k] !== undefined && cp[k] !== null) {
        u[fm[k]] = cp[k];
        if (k === 'hp') u.hp = u.max_hp;
      }
      for (const slot of ['basic','skill','ult']) if (cp[slot]) Object.assign(d[slot], cp[slot]);
    } else {
    const relicCfg = opt.relics || d.default_relics;
    if (relicCfg && !opt.no_relic) {
      d.relics_used = clone(relicCfg);
      const st = applyRelics(d, u, lcs, relicCfg, scale);
      Object.assign(u, {max_hp: st.hp, hp: st.hp, atk: st.atk, defense: st.def, spd: st.spd,
        crit_rate: Math.min(1, st.crit_rate), crit_dmg: st.crit_dmg,
        break_eff: st.break_eff, err: st.err});
      if (final) {
        const fm = {hp:'max_hp', atk:'atk', def:'defense', spd:'spd', crit_rate:'crit_rate',
          crit_dmg:'crit_dmg', break_eff:'break_eff', err:'err'};
        for (const k of Object.keys(fm)) if (final[k] !== undefined) {
          u[fm[k]] = final[k] * scale;
          if (k === 'hp') u.hp = u.max_hp;
        }
      }
    }
    }
    // 星魂简化：每魂提供少量属性与机制增益（必须在遗器面板成型之后结算）
    const eo = opt.eidolon || 0;
    if (eo) {
      u.atk *= 1 + 0.04 * Math.min(6, eo);
      u.crit_dmg += 0.04 * Math.min(6, eo);
      u.energy_max = Math.max(100, u.energy_max - (eo >= 3 ? 3 : 0));
    }
    u.death_save = d.death_save || 0;
    if (d.counter_on_hit) u.taunt = true;
    return u;
  }

  function makeEnemy(data, opt) {
    opt = opt || {};
    const d = clone(data);
    const hp = (d.hp || 300000) * (opt.enemy_hp_scale || 1);
    const tough = (d.toughness || 240) * (opt.enemy_tough_scale || 1);
    if (opt.weakness) d.weakness = opt.weakness.slice();
    if (opt.enemy_def !== undefined) d.defense = opt.enemy_def;
    return new Unit({
      name: d.name, side: 'enemy', max_hp: hp, hp, atk: d.atk || 900,
      defense: d.defense || 1000, spd: d.spd || 100, element: d.element || '物理',
      toughness: tough, max_toughness: tough, data: d
    });
  }

  function simulate(cfg) {
    const dbC = global.SR_CHARACTERS || {};
    const dbE = global.SR_ENEMIES || {};
    const dbL = global.SR_LIGHTCONES || {};
    let C = dbC, E = dbE, L = dbL;
    if (cfg.custom) {
      C = deepMerge(C, cfg.custom.characters || {});
      E = deepMerge(E, cfg.custom.enemies || {});
      L = deepMerge(L, cfg.custom.lightcones || {});
    }
    if (cfg.custom_panels) {
      const patch = {};
      for (const nm of Object.keys(cfg.custom_panels)) patch[nm] = { custom_panel: cfg.custom_panels[nm] };
      C = deepMerge(C, patch);
    }
    const idxC = buildIndex(C), idxE = buildIndex(E), idxL = buildIndex(L);
    const names = cfg.team.map(n => resolveName(n, idxC, '角色'));
    const allies = names.map(n => {
      let lc = null;
      if (cfg.lightcones && cfg.lightcones[n]) lc = idxL[norm(resolveName(cfg.lightcones[n], idxL, '光锥'))];
      return makeAlly(idxC[norm(n)], { eidolon: (cfg.eidolons || {})[n] || 0,
        level: cfg.level || 80, lc, relics: (cfg.relics || {})[n] || null, no_relic: !!cfg.no_relic });
    });
    const ename = resolveName(cfg.enemy || '标准靶子', idxE, '敌人');
    const edata = clone(idxE[norm(ename)]);
    if (cfg.hp !== undefined && cfg.hp !== null && cfg.hp !== '') edata.hp = Number(cfg.hp);
    if (cfg.defense !== undefined && cfg.defense !== null && cfg.defense !== '') edata.defense = Number(cfg.defense);
    if (cfg.toughness !== undefined && cfg.toughness !== null && cfg.toughness !== '') edata.toughness = Number(cfg.toughness);
    if (cfg.weakness && cfg.weakness.length) edata.weakness = cfg.weakness.slice();
    const opts = {
      cycles: cfg.cycles || 10, sp: cfg.sp !== undefined ? cfg.sp : 3,
      seed: cfg.seed || 42, log: cfg.log || 'brief',
      roll_crit: !!cfg.roll_crit,
      enemy_res: (cfg.res !== undefined && cfg.res !== null && cfg.res !== '') ? Number(cfg.res) : null
    };
    const battle = new Battle(allies, [makeEnemy(edata, opts)], opts);
    const res = battle.run();
    return { summary: res, allies, enemies: battle.enemies,
      render: () => renderReport(res, allies, battle.enemies, cfg) };
  }

  function renderReport(res, allies, enemies, cfg) {
    const L = [];
    L.push('='.repeat(62));
    L.push('崩坏：星穹铁道 · 战斗模拟结果');
    L.push('='.repeat(62));
    L.push('阵容：' + allies.map(a => a.name + '[' + a.element + '/' + a.path + ']').join('  '));
    L.push('敌人：' + enemies.map(e => e.name + '(HP ' + fmt(e.max_hp) + ', 弱:' + (e.data.weakness || []).join(',') + ')').join('  '));
    if (cfg.log !== 'none') {
      L.push('-'.repeat(62)); L.push('战斗日志'); L.push('-'.repeat(62));
      L.push.apply(L, res.logs);
    }
    L.push('-'.repeat(62)); L.push('结果汇总'); L.push('-'.repeat(62));
    const verdict = { '胜利': '✔ 胜利', '失败': '✘ 队伍全灭', '超时': '⏱ 轮次耗尽' }[res.result] || res.result;
    L.push('结果：' + verdict + '    用时：' + res.cycles.toFixed(2) + ' 轮（AV ' + res.av.toFixed(1) + '）');
    L.push('总伤害：' + fmt(res.total_damage) + '    每轮 DPS：' + fmt(res.dps_per_cycle));
    L.push('弱点击破：' + res.break_events + ' 次    终结技：' + res.ult_events + ' 次    战技点：消耗 ' + res.sp_spent + ' / 回复 ' + res.sp_gained);
    if (res.enemies_remaining.length) {
      L.push('敌人残余：' + res.enemies_remaining.map(x => x.name + ' 剩余 ' + fmt(x.hp) + '/' + fmt(x.max_hp)).join('；'));
    }
    L.push(''); L.push('伤害占比 / 行动统计');
    L.push('角色            总伤害      占比   行动 战技 普攻 终结 追击         治疗');
    for (const a of allies) {
      const c = res.characters[a.name];
      L.push(a.name.padEnd(12) + fmt(c.total).padStart(12) + (c.share.toFixed(1) + '%').padStart(7) +
        String(c.actions).padStart(6) + String(c.skill).padStart(6) + String(c.basic).padStart(6) +
        String(c.ult).padStart(6) + String(c.follow_up).padStart(6) + fmt(c.healed).padStart(11));
    }
    const syn = res.synergy || [];
    if (syn.length) {
      L.push(''); L.push('机制协同分析');
      for (const item of syn) {
        const share = item.share !== null && item.share !== undefined ? ' · 伤害占比 ' + item.share + '%' : '';
        L.push('  ◆ ' + item.name + ' [' + item.members.join(' ') + ']' + share);
        L.push('    ' + item.detail);
      }
    }
    L.push(''); L.push('伤害来源拆分');
    for (const a of allies) {
      const c = res.characters[a.name];
      const parts = Object.keys(c.by_source).slice(0, 6).map(k =>
        k + ' ' + fmt(c.by_source[k]) + '(' + Math.round(c.by_source[k] / Math.max(1, c.total) * 100) + '%)');
      if (parts.length) L.push('  ' + a.name + '：' + parts.join('  '));
    }
    L.push('='.repeat(62));
    return L.join('\n');
  }

  global.SRSim = { Battle, Unit, makeAlly, makeEnemy, simulate, renderReport, norm, buildIndex, resolveName, deepMerge };
})(typeof window !== 'undefined' ? window : globalThis);
