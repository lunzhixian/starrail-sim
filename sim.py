#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
崩坏：星穹铁道 · 纯文本战斗模拟器
只填角色名即可运行：python3 sim.py "流萤, 忘归人, 阮·梅, 灵砂"
支持自定义角色/敌人/光锥数据：python3 sim.py ... --custom my_data.json
零第三方依赖，Python 3.9+。
"""

import argparse

APP_VERSION = "1.3.0"
import copy
import json
import math
import os
import random
import re
import sys
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any, Dict, List, Optional, Tuple

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
CYCLE_AV = 150.0
BASE_SPD_DIV = 10000.0
ENEMY_BASE_LEVEL = 80
ELEMENTS = ["物理", "火", "冰", "雷", "风", "量子", "虚数"]
PATHS = ["毁灭", "巡猎", "智识", "同谐", "虚无", "存护", "丰饶", "记忆", "欢愉"]

# ---------------------------------------------------------------- 工具函数

def norm(s: str) -> str:
    """名字归一化：去空格、标点、大小写，便于模糊匹配"""
    return re.sub(r"[\s·•・\-—_&Xx×\.,，。!！?？'\"（）()\[\]【】★☆]+", "", str(s)).lower()


def deep_merge(base: Any, over: Any) -> Any:
    if isinstance(base, dict) and isinstance(over, dict):
        out = copy.deepcopy(base)
        for k, v in over.items():
            out[k] = deep_merge(out.get(k), v) if k in out else copy.deepcopy(v)
        return out
    return copy.deepcopy(over)


def load_json(path: str, default: Any = None) -> Any:
    if not os.path.exists(path):
        return default
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def fmt_num(n: float) -> str:
    return f"{n:,.0f}"


def pct(n: float) -> str:
    return f"{n * 100:.1f}%"


# ---------------------------------------------------------------- 数据结构

@dataclass
class Buff:
    name: str
    owner: str
    stats: Dict[str, float] = field(default_factory=dict)
    stacks: int = 1
    max_stacks: int = 1
    kind: str = "buff"             # buff / debuff / dot
    duration_actions: Optional[int] = None
    expire_av: Optional[float] = None
    dot_mul: float = 0.0
    dot_element: str = ""
    dot_tough: float = 0.0
    source_tag: str = ""
    active: bool = True
    applied_turn: int = -1

    def stack_add(self, amount: int = 1):
        self.stacks = min(self.max_stacks, self.stacks + amount)


@dataclass
class Summon:
    name: str
    owner: str
    mul: float = 0.0
    hits: int = 1
    tough: float = 0.0
    target: str = "single"
    charge: int = 0
    max_charge: int = 1
    trigger: str = "on_ally_action"   # on_ally_action / on_ally_ult / on_break / every_cycle
    per: int = 1
    counter: int = 0
    tag: str = "召唤物"
    element: str = ""
    note: str = ""


@dataclass
class Unit:
    name: str
    side: str                       # ally / enemy
    hp: float
    max_hp: float
    atk: float
    defense: float
    spd: float
    crit_rate: float = 0.0
    crit_dmg: float = 0.0
    break_eff: float = 0.0
    err: float = 0.0
    element: str = ""
    path: str = ""
    rarity: int = 5
    energy: float = 0.0
    energy_max: float = 120.0
    toughness: float = 0.0
    max_toughness: float = 0.0
    broken: bool = False
    av: float = 0.0
    buffs: List[Buff] = field(default_factory=list)
    summons: List[Summon] = field(default_factory=list)
    charges: Dict[str, float] = field(default_factory=dict)
    shield: float = 0.0
    dead: bool = False
    data: Dict[str, Any] = field(default_factory=dict)
    actions: int = 0
    ult_count: int = 0
    skill_count: int = 0
    basic_count: int = 0
    follow_count: int = 0
    break_count: int = 0
    damage_dealt: float = 0.0
    damage_taken: float = 0.0
    healed: float = 0.0
    # 角色特殊状态
    enhanced_basic: int = 0
    enhanced_mul: float = 0.0
    enhanced_tough: float = 0.0
    enhanced_tag: str = "强化普攻"
    ult_gate: int = 0
    ult_gate_name: str = ""
    elem_bonus: Dict[str, float] = field(default_factory=dict)
    extra_actions: int = 0
    taunt: bool = False
    death_save: int = 0
    revive_done: bool = False

    def stat(self, key: str) -> float:
        base_map = {
            "hp": self.max_hp, "atk": self.atk, "def": self.defense,
            "spd": self.spd, "crit_rate": self.crit_rate, "crit_dmg": self.crit_dmg,
            "break_eff": self.break_eff, "err": self.err,
        }
        mul = 0.0
        flat = 0.0
        for b in self.buffs:
            if not b.active or b.kind == "dot":
                continue
            if key in b.stats:
                mul += b.stats[key] * b.stacks
            if key + "_flat" in b.stats:
                flat += b.stats[key + "_flat"] * b.stacks
        return base_map.get(key, 0.0) * (1.0 + mul) + flat

    def stat_pct(self, key: str) -> float:
        """只取增益百分比合计（用于增伤等无面板基数的属性）"""
        total = 0.0
        for b in self.buffs:
            if not b.active or b.kind == "dot":
                continue
            total += b.stats.get(key, 0.0) * b.stacks
        return total

    def add_buff(self, b: Buff):
        # 同名同源刷新持续时间，避免重复叠加多份；叠层类按 max_stacks 累加
        for old in self.buffs:
            if old.active and old.name == b.name and old.owner == b.owner and old.kind == b.kind:
                if old.max_stacks > 1 or b.max_stacks > 1:
                    cap = max(old.max_stacks, b.max_stacks)
                    old.stacks = min(cap, old.stacks + b.stacks)
                    old.max_stacks = cap
                else:
                    old.stacks = b.stacks
                    old.max_stacks = b.max_stacks
                old.stats = dict(b.stats)
                old.duration_actions = b.duration_actions
                old.expire_av = b.expire_av
                old.dot_mul = b.dot_mul
                old.dot_element = b.dot_element
                old.dot_tough = b.dot_tough
                old.source_tag = b.source_tag
                old.applied_turn = b.applied_turn
                old.active = True
                return
        self.buffs.append(b)

    def eff_spd(self) -> float:
        return max(10.0, self.stat("spd"))

    def av_cost(self) -> float:
        return BASE_SPD_DIV / self.eff_spd()

    def alive(self) -> bool:
        return not self.dead and self.hp > 0


# ---------------------------------------------------------------- 战斗核心

class Mulberry32:
    """与 JS 引擎一致的伪随机数生成器（mulberry32），让 --roll-crit 跨引擎逐位可复现。"""
    def __init__(self, seed: int):
        self.a = int(seed or 0) & 0xFFFFFFFF

    def random(self) -> float:
        self.a = (self.a + 0x6D2B79F5) & 0xFFFFFFFF
        t = ((self.a ^ (self.a >> 15)) * (1 | self.a)) & 0xFFFFFFFF
        t = (((t + ((t ^ (t >> 7)) * (61 | t))) & 0xFFFFFFFF) ^ t) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0


class Battle:
    def __init__(self, allies: List[Unit], enemies: List[Unit], opts: Dict[str, Any]):
        self.allies = allies
        self.enemies = enemies
        self.opts = opts
        self.rng = Mulberry32(opts.get("seed", 42) or 42)
        self.clock = 0.0
        self.max_cycles = opts.get("cycles", 10)
        self.sp = opts.get("sp", 3)
        self.max_sp = opts.get("max_sp", 5)
        self.turn_serial = 0
        self._last_ally_action: Optional[Dict[str, Any]] = None
        self.last_targets: List[Unit] = []
        self.logs: List[str] = []
        self.dmg_by_source: Dict[str, Dict[str, float]] = {}
        self.total_damage = 0.0
        self.break_events = 0
        self.ult_events = 0
        self.sp_spent = 0
        self.sp_gained = 0
        self.result = "超时"
        self.enemy_weakness_extra: List[str] = opts.get("extra_weak", [])
        self.enemy_res_override = opts.get("enemy_res", None)
        self.enemy_def_override = opts.get("enemy_def", None)
        self.enemy_hp_scale = opts.get("enemy_hp_scale", 1.0)
        self.enemy_tough_scale = opts.get("enemy_tough_scale", 1.0)
        self.roll_crit = opts.get("roll_crit", False)
        self.verbosity = opts.get("log", "brief")
        self.memorize = {}   # 角色私有状态（如 clara 受击计数、dhil 点数等）
        self.target_cursor = 0
        self.counters = {
            "breaks": 0, "super_break_hits": 0, "super_break_damage": 0.0,
            "dot_ticks": 0, "dot_detonations": 0, "follow_ups": 0,
            "advances": 0, "ults": 0, "energy_given": 0.0,
            "buff_applied": 0, "debuff_applied": 0,
        }
        self.policy = opts.get("policy", None)   # 外部策略回调: fn(battle, unit) -> "basic"|"skill"|"ult"

    # -------- 日志
    def log(self, text: str, level: str = "brief"):
        if self.verbosity == "none":
            return
        if level == "full" and self.verbosity != "full":
            return
        cycle = int(self.clock // CYCLE_AV) + 1
        self.logs.append(f"[C{cycle:02d} AV {self.clock:6.1f}] {text}")

    # -------- 取目标
    def alive_enemies(self) -> List[Unit]:
        return [e for e in self.enemies if e.alive()]

    def alive_allies(self) -> List[Unit]:
        return [a for a in self.allies if a.alive()]

    def pick_target(self, target_mode: str, caster: Unit) -> List[Unit]:
        es = self.alive_enemies()
        if not es:
            return []
        if target_mode == "aoe":
            return es
        if target_mode == "blast":
            main = min(es, key=lambda e: e.hp / max(1, e.max_hp))
            others = [e for e in es if e is not main]
            return [main] + others[:min(2, len(others))]
        # 单体：优先弱点匹配，其次血量最低
        weak = [e for e in es if self.is_weak(e, caster.element)]
        pool = weak if weak else es
        return [min(pool, key=lambda e: e.hp / max(1, e.max_hp))]

    def is_weak(self, enemy: Unit, element: str) -> bool:
        if not element:
            return True
        weak = (enemy.data.get("weakness", [])
                + enemy.data.get("implanted", [])
                + self.enemy_weakness_extra)
        return element in weak or "全属性" in weak

    def advance(self, u: Unit, val: float):
        """行动提前：把下次行动值向当前时钟拉近 val 比例"""
        delta = max(0.0, u.av - self.clock)
        u.av = self.clock + delta * max(0.0, 1.0 - val)

    def delay(self, u: Unit, val: float):
        """行动延后：按自身行动值比例推后"""
        u.av += u.av_cost() * val

    def target_res(self, enemy: Unit, element: str) -> float:
        if self.enemy_res_override is not None:
            return self.enemy_res_override
        res_map = enemy.data.get("res", {})
        base = res_map.get(element, res_map.get("default", 0.0))
        return base + enemy.stat_pct("res")

    # -------- 伤害与削韧
    def calc_damage(self, atk_unit: Unit, target: Unit, mul: float,
                    tag: str, element: str = "", bonus: float = 0.0,
                    super_break_factor: float = 0.0, is_break_dmg: bool = False,
                    dot: bool = False) -> float:
        element = element or atk_unit.element
        # 攻击力区
        if dot:
            atk_val = atk_unit.atk * (1 + atk_unit.stat_pct("atk"))
        else:
            atk_val = atk_unit.stat("atk")
        # 防御区
        def_val = target.stat("def")
        if is_break_dmg:
            def_mul = 1.0
        else:
            def_level = target.data.get("level", ENEMY_BASE_LEVEL)
            if target.side == "ally":
                def_mul = 1.0 - def_val / (def_val + 200 + 10 * 80)
            else:
                def_mul = 1.0 - def_val / (def_val + 200 + 10 * def_level)
            def_mul = max(0.15, min(1.0, def_mul))
        # 增伤区
        is_super = bool(target.broken and super_break_factor > 0 and not is_break_dmg)
        dyn_dmg, dyn_crit, dyn_red = dynamic_effects(atk_unit, target, self, tag, dot, is_super)
        dmg_pct = (atk_unit.stat_pct("dmg") + atk_unit.stat_pct("elem_dmg_" + element)
                   + atk_unit.elem_bonus.get(element, 0.0) + bonus + dyn_dmg)
        if "普攻" in tag:
            dmg_pct += atk_unit.stat_pct("basic_dmg")
        if is_break_dmg:
            dmg_pct = 0.0   # 击破伤害不吃增伤，吃击破特攻与击破易伤
        dmg_mul = max(0.0, 1.0 + dmg_pct)
        # 暴击区
        if dot or is_break_dmg:
            crit_mul = 1.0
        else:
            cr = min(1.0, max(0.0, atk_unit.stat("crit_rate")))
            cd = max(0.0, atk_unit.stat("crit_dmg") + dyn_crit)
            if self.roll_crit:
                crit_mul = 1.0 + cd if self.rng.random() < cr else 1.0
            else:
                crit_mul = 1.0 + cr * cd
        # 抗性区（负抗收益减半）
        res = self.target_res(target, element) if target.side == "enemy" else 0.0
        res -= atk_unit.stat_pct("res_pen")
        if res < 0:
            res *= 0.5
        res_mul = max(0.05, 1.0 - res)
        # 易伤 / 受伤增加 / 减伤
        vuln = 1.0 + target.stat_pct("vuln")
        if "普攻" in tag:
            vuln += target.stat_pct("basic_vuln")
        taken = 1.0 + target.stat_pct("dmg_taken")
        if is_break_dmg:
            taken = 1.0 + target.stat_pct("break_vuln")
        tgt_red = 0.0
        if target.side == "ally":
            _, _, tgt_red = dynamic_effects(target, atk_unit, self, tag, False, False)
        reduction = min(0.9, max(0.0, target.stat_pct("dmg_reduction") + tgt_red))
        # 超击破：击破状态下把击破特攻转为增伤
        super_mul = 1.0 + atk_unit.stat("break_eff") * super_break_factor if is_super else 1.0
        # 击破伤害基数（简化：与等级/击破特攻挂钩）
        if is_break_dmg:
            base_break = 376.0 + 23.0 * ENEMY_BASE_LEVEL   # 约 2200
            raw = base_break * mul * (1.0 + atk_unit.stat("break_eff")) * res_mul * vuln * taken
        else:
            raw = (atk_val * mul * def_mul * dmg_mul * crit_mul
                   * res_mul * vuln * taken * super_mul * (1.0 - reduction))
        return max(0.0, raw)

    def apply_damage(self, atk_unit: Unit, target: Unit, mul: float,
                     tag: str, element: str = "", bonus: float = 0.0,
                     tough: float = 0.0, super_break_factor: float = 0.0,
                     is_break_dmg: bool = False, dot: bool = False,
                     can_break: bool = True) -> float:
        if not target.alive() or not atk_unit.alive():
            return 0.0
        element = element or atk_unit.element
        dmg = self.calc_damage(atk_unit, target, mul, tag, element, bonus,
                               super_break_factor, is_break_dmg, dot)
        # 护盾吸收
        if target.shield > 0 and not is_break_dmg:
            absorbed = min(target.shield, dmg)
            target.shield -= absorbed
            dmg -= absorbed
        if dot:
            self.counters["dot_ticks"] += 1
        sb_factor = super_break_factor if super_break_factor > 0 else atk_unit.data.get("super_break", 0.0)
        if target.broken and sb_factor > 0 and not is_break_dmg:
            self.counters["super_break_hits"] += 1
            self.counters["super_break_damage"] += dmg
        target.hp -= dmg
        target.damage_taken += dmg
        atk_unit.damage_dealt += dmg
        self.total_damage += dmg
        key = atk_unit.name
        self.dmg_by_source.setdefault(key, {})
        self.dmg_by_source[key][tag] = self.dmg_by_source[key].get(tag, 0.0) + dmg
        # 削韧
        if can_break and tough > 0 and target.side == "enemy" and not target.broken:
            self.apply_toughness(atk_unit, target, tough, element)
        # 击杀触发
        if target.side == "enemy" and not target.alive():
            self.run_mechs(atk_unit, "on_kill", killed=target)
        # 免死 / 复活
        if target.side == "ally" and not target.alive() and target.death_save > 0:
            target.death_save -= 1
            target.hp = target.max_hp * 0.25
            self.log(f"{target.name} 触发免死，恢复至 25% 生命", "full")
        # 受击触发（反击等）
        if target.side == "ally" and not dot and dmg > 0:
            self.on_ally_hit(target, atk_unit)
        return dmg

    def apply_toughness(self, atk_unit: Unit, target: Unit, tough: float, element: str):
        if not self.is_weak(target, element):
            return
        eff = tough * (1.0 + atk_unit.stat("break_eff"))
        if target.side == "enemy":
            eff *= (1.0 + atk_unit.stat_pct("break_efficiency") + target.stat_pct("break_vuln"))
        target.toughness -= eff
        if target.toughness <= 0 and not target.broken:
            target.toughness = 0
            target.broken = True
            target.break_count += 1
            atk_unit.break_count += 1
            self.delay(target, 0.25)
            self.break_events += 1
            self.counters["breaks"] += 1
            self.log(f"★ 弱点击破！{target.name}（{element}）被击破，推条 25%")
            # 击破伤害
            bmul = 1.0
            bmul *= (1.0 + atk_unit.stat_pct("break_dmg"))
            b_dmg = self.apply_damage(atk_unit, target, bmul, "击破伤害", element,
                                      is_break_dmg=True, can_break=False)
            self.log(f"  击破伤害 {fmt_num(b_dmg)}", "full")
            # 击破附加 DoT / 效果
            self.on_break(atk_unit, target, element)
            self.run_mechs(atk_unit, "on_break", breaker=atk_unit, broken_target=target)
            for a in self.alive_allies():
                self.run_mechs(a, "on_ally_break", breaker=atk_unit, broken_target=target)

    def add_buff(self, caster: Unit, target: Unit, b: Buff):
        if not target.alive():
            return
        b.applied_turn = self.turn_serial
        target.add_buff(b)
        if self.verbosity == "full":
            if b.kind == "dot":
                self.log(f"  {target.name} 获得 [{b.name}] 倍率{b.dot_mul:.2f}", "full")
            else:
                self.log(f"  {target.name} 获得 [{b.name}] {b.stats}", "full")

    def apply_mechanic(self, caster: Unit, m: Dict[str, Any],
                       targets: Optional[List[Unit]] = None,
                       extra: Optional[Dict[str, Any]] = None):
        """执行单个机制组件"""
        extra = extra or {}
        kind = m.get("kind", "buff")
        tsel = m.get("target", "self")
        src = targets if targets is not None else []
        if tsel == "self":
            tl = [caster]
        elif tsel == "allies":
            tl = self.alive_allies()
        elif tsel == "other_allies":
            tl = [u for u in self.alive_allies() if u is not caster]
        elif tsel == "enemies":
            tl = self.alive_enemies()
        elif tsel == "target":
            tl = src or self.last_targets or self.alive_enemies()[:1]
        elif tsel == "carry":
            others = [u for u in self.alive_allies() if u is not caster]
            dps = [u for u in others if u.data.get("ai", "dps") == "dps"]
            pool = dps or others
            if pool:
                best = pool[0]
                for u in pool[1:]:
                    if u.stat("atk") > best.stat("atk") + 1e-9:
                        best = u
                tl = [best]
            else:
                tl = []
        elif tsel == "lowest_hp_ally":
            aa = self.alive_allies()
            tl = [min(aa, key=lambda u: u.hp / u.max_hp)] if aa else []
        elif tsel == "taunt_ally":
            aa = [u for u in self.alive_allies() if u.taunt]
            tl = aa if aa else [min(self.alive_allies(), key=lambda u: u.hp / u.max_hp)] if self.alive_allies() else []
        else:
            tl = [caster]

        name = m.get("name", kind)
        stats = m.get("stats", {})
        dur = m.get("actions", None)
        dur_av = m.get("av", None)
        if dur is None and dur_av is None:
            dur = m.get("duration", 2)
        stacks = m.get("stacks", 1)
        max_stacks = m.get("max_stacks", stacks)

        if kind in ("buff", "debuff", "team_aura"):
            bkind = "debuff" if kind == "debuff" else "buff"
            self.counters["debuff_applied" if bkind == "debuff" else "buff_applied"] += len(tl)
            for t in tl:
                if tsel == "enemies" and bkind == "debuff":
                    # 敌方减益默认挂全体
                    pass
                self.add_buff(caster, t, Buff(
                    name=name, owner=caster.name, stats=dict(stats),
                    stacks=stacks, max_stacks=max_stacks, kind=bkind,
                    duration_actions=dur, expire_av=(self.clock + dur_av) if dur_av else None,
                    source_tag=m.get("tag", ""),
                ))
        elif kind == "dot":
            for t in tl:
                self.add_buff(caster, t, Buff(
                    name=name, owner=caster.name, stacks=1, max_stacks=m.get("max_stacks", 1),
                    kind="dot", duration_actions=dur or 2,
                    expire_av=(self.clock + dur_av) if dur_av else None,
                    dot_mul=m.get("mul", 0.3), dot_element=m.get("element", caster.element),
                    dot_tough=m.get("tough", 0.0), source_tag=m.get("tag", "持续伤害"),
                ))
        elif kind == "advance":
            self.counters["advances"] += len(tl)
            val = m.get("val", 0.0)
            for t in tl:
                self.advance(t, val)
                self.log(f"  {t.name} 行动提前 {pct(val)}", "full")
        elif kind == "delay":
            val = m.get("val", 0.0)
            for t in tl:
                self.delay(t, val)
                self.log(f"  {t.name} 行动延后 {pct(val)}", "full")
        elif kind == "sp":
            val = m.get("val", 1)
            before = self.sp
            self.sp = min(self.max_sp, max(0, self.sp + val))
            if self.sp > before:
                self.sp_gained += self.sp - before
            else:
                self.sp_spent += before - self.sp
            self.log(f"  战技点 {before} → {self.sp}", "full")
        elif kind == "sp_max":
            self.max_sp = min(12, self.max_sp + int(m.get("val", 1)))
            self.log(f"  战技点上限 → {self.max_sp}", "full")
        elif kind == "sp_set":
            self.sp = min(self.max_sp, max(0, int(m.get("val", 0))))
        elif kind == "energy":
            val = m.get("val", 0.0)
            self.counters["energy_given"] += val * len(tl)
            for t in tl:
                if t.side == "ally":
                    t.energy = min(t.energy_max, t.energy + val)
        elif kind == "heal":
            for t in tl:
                if not t.alive():
                    continue
                mul = m.get("mul", 0.0)
                flat = m.get("flat", 0.0)
                amt = (caster.stat("atk") * mul + flat) * (1.0 + caster.stat_pct("heal_bonus"))
                amt *= (1.0 + t.stat_pct("heal_taken"))
                actual = min(t.max_hp - t.hp, amt)
                t.hp += actual
                caster.healed += actual
                self.log(f"  {t.name} 回复 {fmt_num(actual)} 生命", "full")
        elif kind == "shield":
            for t in tl:
                amt = (caster.stat("atk") * m.get("mul", 0.0) + m.get("flat", 0.0))
                amt *= (1.0 + caster.stat_pct("shield_bonus"))
                t.shield += amt
                self.log(f"  {t.name} 获得护盾 {fmt_num(amt)}", "full")
        elif kind == "summon":
            for t in ([caster] if tsel == "self" else tl):
                if not t.alive():
                    continue
                sm = Summon(
                    name=m.get("summon_name", name), owner=t.name,
                    mul=m.get("mul", 0.0), hits=m.get("hits", 1),
                    tough=m.get("tough", 0.0), target=m.get("sm_target", "single"),
                    max_charge=m.get("max_charge", 1),
                    trigger=m.get("sm_trigger", "on_ally_action"),
                    per=m.get("per", 1), tag=m.get("tag", "召唤物"),
                    element=m.get("element", t.element), note=m.get("note", ""),
                )
                t.summons = [s for s in t.summons if s.name != sm.name]
                t.summons.append(sm)
                if m.get("tag", ""):
                    t.charges[m.get("tag", "")] = m.get("charge", 0)
                self.log(f"  召唤 {sm.name}（{sm.note}）", "full")
        elif kind == "charge":
            tag = m.get("tag", "层数")
            val = m.get("val", 1)
            caster.charges[tag] = caster.charges.get(tag, 0) + val
            cap = m.get("max", 999)
            caster.charges[tag] = min(cap, caster.charges[tag])
            if tag in ("残梦", "怨念"):
                caster.energy = min(caster.energy_max, caster.energy + val)
            self.log(f"  {caster.name} {tag}：{caster.charges[tag]:.0f}/{cap}", "full")
        elif kind == "ult_gate":
            caster.ult_gate = int(m.get("max", 9))
            caster.ult_gate_name = m.get("tag", "充能")
        elif kind == "enhance_basic":
            caster.enhanced_basic = int(m.get("val", 1))
            caster.enhanced_mul = m.get("mul", caster.enhanced_mul)
            caster.enhanced_tough = m.get("tough", caster.enhanced_tough)
            caster.enhanced_tag = m.get("tag", "强化普攻")
        elif kind == "extra_action":
            caster.extra_actions += int(m.get("val", 1))
            self.log(f"  {caster.name} 触发额外行动", "full")
        elif kind == "implant_weakness":
            elems = m.get("elements", [])
            for t in tl:
                if t.side == "enemy":
                    for e in elems:
                        if e not in t.data.setdefault("implanted", []):
                            t.data["implanted"].append(e)
                    self.log(f"  {t.name} 植入弱点：{','.join(elems)}", "full")
        elif kind == "dispel":
            for t in tl:
                t.buffs = [b for b in t.buffs if not (b.kind == "debuff" and (not m.get("only") or b.name in m["only"]))]
        elif kind == "death_save":
            caster.death_save += int(m.get("val", 1))
        elif kind == "taunt":
            caster.taunt = True
            self.apply_mechanic(caster, {"kind": "buff", "target": "self", "name": "嘲讽",
                                         "stats": {"dmg_reduction": m.get("dmg_reduction", 0.2)},
                                         "actions": m.get("actions", 2)})
        elif kind == "dot_detonate":
            self.counters["dot_detonations"] += len(tl)
            # 立即结算目标身上所有 DoT 剩余回合伤害
            for t in tl:
                for b in t.buffs:
                    if b.kind == "dot" and b.active:
                        owner = self.find_unit(b.owner)
                        if owner:
                            d = self.apply_damage(owner, t, b.dot_mul * max(1, b.stacks),
                                                  "引爆" + b.name, b.dot_element,
                                                  tough=b.dot_tough, dot=True, can_break=False)
                            self.log(f"  引爆 {b.name} → {t.name} {fmt_num(d)}", "full")
                        b.active = False
        elif kind == "follow_up":
            # 追加攻击：立即触发一次
            self.do_follow_up(caster, m, src)
        elif kind == "counter":
            pass  # 在 on_ally_hit 中处理
        elif kind == "revive":
            for t in tl:
                if not t.alive() and t.side == "ally":
                    t.dead = False
                    t.hp = t.max_hp * m.get("ratio", 0.5)
                    self.log(f"  {t.name} 被复活，恢复 {pct(m.get('ratio', 0.5))} 生命")
        elif kind == "custom":
            self.do_custom(caster, m, src, extra)

    def find_unit(self, name: str) -> Optional[Unit]:
        for u in self.allies + self.enemies:
            if u.name == name:
                return u
        return None

    def do_follow_up(self, caster: Unit, m: Dict[str, Any], src: Optional[List[Unit]] = None):
        es = self.alive_enemies()
        if not es:
            return
        mode = m.get("target", "single")
        if mode == "enemies" or mode == "aoe":
            tl = es
        elif mode == "blast":
            tl = self.pick_target("blast", caster)
        else:
            tl = src if src and src[0].alive() else self.pick_target("single", caster)
        hits = int(m.get("hits", 1))
        mul = m.get("mul", 0.0)
        tough = m.get("tough", 0.0)
        tag = m.get("tag", "追加攻击")
        sb = m.get("super_break", 0.0)
        for t in tl:
            for _ in range(hits):
                if not t.alive():
                    break
                d = self.apply_damage(caster, t, mul, tag, caster.element,
                                      tough=tough / max(1, hits), super_break_factor=sb)
                if self.verbosity == "full":
                    self.log(f"  {caster.name} {tag} → {t.name} {fmt_num(d)}", "full")
        caster.follow_count += 1
        self.counters["follow_ups"] += 1
        for sub in m.get("then", []):
            self.apply_mechanic(caster, sub, tl)

    def do_custom(self, caster: Unit, m: Dict[str, Any], src, extra):
        cid = m.get("id", "")
        if cid == "acheron_ult":
            # 黄泉终结技伤害按「怨念」层数递增
            stacks = min(9, int(caster.charges.get("怨念", 0)))
            bonus = m.get("per_stack", 0.15) * stacks
            for t in self.alive_enemies():
                d = self.apply_damage(caster, t, (m.get("mul") or 3.0) + bonus,
                                      "终结技", bonus=m.get("bonus_dmg", 0.0),
                                      tough=m.get("tough", 60))
                self.log(f"  {caster.name} 终结技（怨念{stacks}层）→ {t.name} {fmt_num(d)}", "full")
        elif cid == "firefly_ult":
            # 流萤终结技：延后敌人 + 进入强化状态
            for t in self.alive_enemies():
                self.delay(t, m.get("delay", 0.25))
                d = self.apply_damage(caster, t, (m.get("mul") or 1.4), "终结技",
                                      tough=m.get("tough", 40))
                self.log(f"  {caster.name} 终结技 → {t.name} {fmt_num(d)}", "full")
        elif cid == "kafka_ult":
            for t in self.alive_enemies():
                d = self.apply_damage(caster, t, m.get("mul", 1.2), "终结技",
                                      tough=m.get("tough", 30))
                self.apply_mechanic(caster, {"kind": "dot_detonate", "target": "target"}, [t])
        elif cid == "castorice_ult":
            # 遐蝶：召唤死龙，按新叶层数爆发
            stacks = caster.charges.get("新叶", 0)
            mul = (m.get("mul") or 2.0) + stacks * m.get("per_stack", 0.15)
            for t in self.alive_enemies():
                d = self.apply_damage(caster, t, mul, "终结技/死龙", tough=m.get("tough", 60))
                self.log(f"  {caster.name} 死龙吐息 → {t.name} {fmt_num(d)}", "full")
        elif cid == "phainon_ult":
            # 白厄：变身期间连续 8 段攻击
            for t in self.alive_enemies():
                for i in range(int(m.get("hits", 8))):
                    d = self.apply_damage(caster, t, (m.get("mul") or 0.8), "终结技/变身",
                                          tough=m.get("tough", 10) / 8)
                self.log(f"  {caster.name} 変身连击 → {t.name}", "full")
        elif cid == "jingyuan_summon":
            # 景元神君：按段数结算
            sm = next((s for s in caster.summons if s.name == "神君"), None)
            if not sm:
                return
            hits = min(10, max(1, sm.charge))
            sm.charge = 0
            for t in self.alive_enemies():
                for _ in range(hits):
                    if not t.alive():
                        break
                    self.apply_damage(caster, t, sm.mul, "神君", tough=sm.tough / hits)
            caster.follow_count += 1
            self.log(f"  神君降下 {hits} 段打击", "full")
        elif cid == "dhil_enhance":
            # 饮月：按点数强化普攻
            pts = int(caster.charges.get("逆鳞", 0))
            lvl = min(3, max(1, pts))
            mul = [0, 1.32, 2.16, 3.24][lvl]
            caster.charges["逆鳞"] = 0
            for t in self.pick_target("single", caster):
                d = self.apply_damage(caster, t, mul, f"普攻·{lvl}段", tough=30 * lvl)
                self.log(f"  {caster.name} {lvl}段强化普攻 → {t.name} {fmt_num(d)}", "full")
        elif cid == "bronya_basic_sp":
            # 布洛妮娅天赋「先人一步」：普攻后自身行动提前 30%（普攻回复 1 战技点由普攻通用逻辑结算）
            self.advance(caster, 0.3)
            self.log(f"  {caster.name} 先人一步：行动提前 30%", "full")
        elif cid == "asta_speed":
            n = int(caster.charges.get("蓄能", 0))
            if n > 0:
                for a in self.alive_allies():
                    self.add_buff(caster, a, Buff(
                        name="「蓄能」", owner=caster.name,
                        stats={"spd": 0.10 * n}, duration_actions=1))
        elif cid == "luocha_auto_heal":
            low = self.alive_allies()
            if low:
                t = min(low, key=lambda x: x.hp / x.max_hp)
                if t.hp < t.max_hp * 0.92:
                    self.apply_mechanic(caster, {"kind": "heal", "target": "lowest_hp_ally",
                                                 "mul": 0.65, "name": "自动治疗"})
        elif cid == "feixiao_ult":
            if caster.charges.get("飞黄", 0) >= 6:
                caster.charges["飞黄"] = 0
                for t in self.alive_enemies():
                    for _ in range(3):
                        self.apply_damage(caster, t, 1.4, "天击", tough=20)
                caster.follow_count += 1
                self.log(f"  {caster.name} 触发「天击」全体追加攻击", "brief")
        elif cid == "firefly_ult_real":
            # 真实机制：完全燃烧 + 强化普攻/战技 + 速度+60 + 行动提前100%
            self.advance(caster, 1.0)
            caster.charges["完全燃烧"] = 1
            self.add_buff(caster, caster, Buff("完全燃烧", caster.name,
                {"spd_flat": 60.0, "break_eff": 0.25, "break_dmg": 0.20,
                 "break_efficiency": 0.50, "dmg_reduction": 0.40},
                duration_actions=99, kind="buff"))
            caster.enhanced_basic = 3
            caster.enhanced_mul = 2.0
            caster.enhanced_tough = 15
            caster.enhanced_tag = "火萤Ⅳ型-底火斩击"
            for t in self.alive_enemies():
                self.delay(t, 0.25)
                self.apply_damage(caster, t, 1.5, "终结技·完全燃烧", tough=30)
        elif cid == "fugue_super_break":
            tgt = extra.get("broken_target")
            if tgt and tgt.alive():
                self.apply_damage(caster, tgt, 1.0, "超击破·云火昭",
                                  super_break_factor=1.0, can_break=False)
        elif cid == "ruanmei_break_dmg":
            tgt = extra.get("broken_target")
            if tgt and tgt.alive():
                self.apply_damage(caster, tgt, 1.2, "天赋·击破伤害", "冰",
                                  is_break_dmg=True, can_break=False)
        elif cid == "acheron_debuff_charge":
            caster.energy = min(caster.energy_max, caster.energy + 1)
            caster.charges["集真赤"] = min(99, caster.charges.get("集真赤", 0) + 1)
        elif cid == "acheron_ult_real":
            stacks = min(9, int(caster.charges.get("集真赤", 0)))
            caster.energy = 0.0
            caster.charges["残梦"] = 0
            caster.charges["集真赤"] = 0
            bonus = stacks * 0.12
            for t in self.alive_enemies():
                for _ in range(3):
                    self.apply_damage(caster, t, 0.24 + bonus / 3, "啼泽雨斩", tough=20 / 3)
                self.apply_damage(caster, t, 1.20 + bonus, "黄泉返渡", tough=20)
                self.add_buff(caster, t, Buff("「残梦」全抗降低", caster.name,
                    {"res": -0.20}, duration_actions=2, kind="debuff"))
        elif cid == "kafka_ult_real":
            for t in self.alive_enemies():
                self.apply_damage(caster, t, 0.80, "终结技", tough=20)
                self.add_buff(caster, t, Buff("触电", caster.name, {}, kind="dot",
                    duration_actions=2, dot_mul=2.90, dot_element="雷", source_tag="终结技"))
                self.apply_mechanic(caster, {"kind": "dot_detonate", "target": "target"}, [t])
        elif cid == "ailian_ult":
            # 艾莲终结技：群攻；对处于「咬痕」的敌人追加一段伤害
            for t in self.alive_enemies():
                self.apply_damage(caster, t, m.get("mul", 4.0), "终结技·欢迎来到冰河纪",
                                  tough=m.get("tough", 20))
                if t.alive() and any(b.active and b.name == "咬痕" for b in t.buffs):
                    self.apply_damage(caster, t, m.get("mark_mul", 2.4),
                                      "终结技·咬痕追加", tough=0, can_break=False)
        elif cid == "linghao_link":
            # 零号连线（艾莲 × 耀嘉音 同队连携）
            allies = self.alive_allies()
            ailian = next((a for a in allies if a.name == "艾莲"), None)
            astra = next((a for a in allies if a.name == "耀嘉音"), None)
            if caster.name == "耀嘉音":
                if ailian is not None:
                    for t in self.alive_enemies():
                        self.apply_damage(astra, t, 1.6, "零号连线·高歌，倾落华彩", tough=10)
                    for t in self.pick_target("single", ailian):
                        self.apply_damage(ailian, t, 1.0, "零号连线·利齿修剪法", tough=10)
                    for t in self.pick_target("blast", ailian):
                        self.apply_damage(ailian, t, 4.0, "零号连线·冰海潜游式", tough=10)
                    ailian.follow_count += 1
                    self.log("  零号连线：耀嘉音 + 艾莲连携攻击", "brief")
                else:
                    caster.energy = min(caster.energy_max, caster.energy + 40.0)
                    self.log("  耀嘉音单独作战：终结技额外恢复 40 点能量", "full")
            elif caster.name == "艾莲" and astra is not None:
                for t in self.pick_target("blast", caster):
                    self.apply_damage(caster, t, 4.0, "零号连线·冰海潜游式", tough=10)
                for t in self.pick_target("blast", astra):
                    self.apply_damage(astra, t, 1.8, "零号连线·共舞，跃动轻音", tough=10)
                astra.extra_actions += 1
                self.log("  零号连线：艾莲 + 耀嘉音连携攻击，耀嘉音获得额外回合", "brief")

    # -------- 触发钩子
    def run_mechs(self, unit: Unit, trigger: str, **extra):
        for m in unit.data.get("mechs", []):
            if m.get("trigger", "always") != trigger:
                continue
            if trigger == "on_ally_action" and m.get("kind") == "follow_up" and extra.get("attacked") is False:
                continue
            self.apply_mechanic(unit, m, extra=extra)

    def on_break(self, breaker: Unit, target: Unit, element: str):
        dot_map = {
            "火": ("灼烧", 0.32), "物理": ("裂伤", 0.30), "雷": ("感电", 0.26),
            "风": ("风化", 0.28), "冰": ("冻结", 0.0), "量子": ("纠缠", 0.24),
            "虚数": ("禁锢", 0.0),
        }
        nm, mul = dot_map.get(element, ("击破", 0.0))
        if mul > 0:
            self.add_buff(breaker, target, Buff(
                name=nm, owner=breaker.name, kind="dot", duration_actions=2,
                dot_mul=mul, dot_element=element, source_tag="击破",
            ))
        if element == "冰":
            self.delay(target, 0.15)
        if element == "虚数":
            self.delay(target, 0.15)

    def on_ally_hit(self, target: Unit, attacker: Unit):
        if not target.alive():
            return
        # 反击 / 受击触发
        for m in target.data.get("mechs", []):
            if m.get("trigger") == "on_hit_taken":
                self.apply_mechanic(target, m, [attacker])
        # 克拉拉：受击拉条 + 反击
        if target.data.get("counter_on_hit"):
            self.advance(target, target.data["counter_on_hit"])
            self.do_follow_up(target, {
                "mul": target.data.get("counter_mul", 0.8),
                "tag": "反击", "target": "single",
                "tough": target.data.get("counter_tough", 20),
            }, [attacker])
            self.log(f"  {target.name} 触发反击！", "full")

    def tick_buffs(self, unit: Unit, on_action: bool = True):
        keep = []
        for b in unit.buffs:
            if not b.active:
                continue
            if b.expire_av is not None and self.clock >= b.expire_av:
                continue
            if on_action and b.duration_actions is not None:
                if b.applied_turn == self.turn_serial:
                    keep.append(b)
                    continue
                b.duration_actions -= 1
                if b.duration_actions <= 0:
                    continue
            keep.append(b)
        unit.buffs = keep

    # -------- 战斗行动
    def take_action(self, unit: Unit):
        self.clock = max(self.clock, unit.av)
        self.turn_serial += 1
        if unit.side == "enemy":
            self.enemy_action(unit)
        else:
            self.ally_action(unit)
        self.finish_action(unit)

    def finish_action(self, unit: Unit):
        unit.actions += 1
        # 下次行动值（额外行动立即再动）
        if unit.extra_actions > 0:
            unit.extra_actions -= 1
            unit.av = self.clock
        else:
            unit.av = self.clock + unit.av_cost()
        self.tick_buffs(unit, on_action=True)
        # 召唤物行动
        for sm in list(unit.summons):
            if not unit.alive() or not self.alive_enemies():
                break
            sm.counter += 1
            if sm.trigger == "on_ally_action" and sm.counter % max(1, sm.per) == 0:
                self.trigger_summon(unit, sm)
            elif sm.trigger == "every_cycle" and sm.counter >= sm.per:
                self.trigger_summon(unit, sm)
                sm.counter = 0
        self.run_mechs(unit, "after_action")
        # 队友行动后的联动触发（协战追击、蓄层等）
        if unit.side == "ally" and self._last_ally_action and self._last_ally_action.get("actor") is unit:
            ctx = self._last_ally_action
            self._last_ally_action = None
            for a in self.alive_allies():
                if a is not unit:
                    self.run_mechs(a, "on_ally_action", caster=unit, kind=ctx.get("kind"), attacked=ctx.get("attacked"))

    def trigger_summon(self, owner: Unit, sm: Summon):
        if sm.name == "神君":
            sm.charge = min(10, sm.charge + 1)
            self.log(f"  神君蓄力 {sm.charge}/10", "full")
            if sm.charge >= 6:
                self.do_custom(owner, {"id": "jingyuan_summon"}, [], [])
            return
        tl = self.pick_target(sm.target, owner)
        for t in tl:
            for _ in range(sm.hits):
                if not t.alive():
                    break
                d = self.apply_damage(owner, t, sm.mul, sm.tag, sm.element,
                                      tough=sm.tough / max(1, sm.hits))
                if self.verbosity == "full":
                    self.log(f"  {sm.name} {sm.tag} → {t.name} {fmt_num(d)}", "full")
        owner.follow_count += 1

    def legal_actions(self, u: Unit) -> List[str]:
        """返回当前合法动作列表：basic / skill / ult"""
        acts = ["basic"]
        sp_field = u.data.get("skill", {}).get("sp", -1)
        cost = max(1, -sp_field) if sp_field < 0 else 0
        if self.sp >= cost and u.enhanced_basic <= 0:
            acts.append("skill")
        ult_ok = u.energy >= u.energy_max - 1e-6
        if ult_ok and u.ult_gate > 0:
            ult_ok = u.charges.get(u.ult_gate_name, 0) >= u.ult_gate
        if ult_ok:
            acts.append("ult")
        return acts

    def default_action(self, u: Unit) -> str:
        """内置启发式基线对应的动作（用于 RL 对比）"""
        ult_ok = u.energy >= u.energy_max - 1e-6
        if ult_ok and u.ult_gate > 0:
            ult_ok = u.charges.get(u.ult_gate_name, 0) >= u.ult_gate
        if ult_ok:
            return "ult"
        if u.enhanced_basic > 0:
            return "basic"
        return "skill" if self.choose_skill(u) else "basic"

    def apply_ally_choice(self, u: Unit, action: str):
        """执行指定动作；非法动作自动降级为普攻"""
        if not u.alive():
            return
        self.tick_buffs(u, on_action=False)
        self.last_targets = []
        dmg0 = self.total_damage
        self.run_mechs(u, "on_turn_start")
        legal = self.legal_actions(u)
        if action == "ult" and "ult" in legal:
            self.cast_ult(u)
            u.energy = 0.0
            u.ult_count += 1
            self.ult_events += 1
            self.counters["ults"] += 1
            self.after_skill_like(u, "ult")
            self._last_ally_action = {"actor": u, "kind": "ult", "attacked": self.total_damage > dmg0}
            return
        if action == "skill" and "skill" in legal:
            self.cast_skill(u)
            self.run_mechs(u, "on_skill")
            for a in self.alive_allies():
                if a is not u:
                    self.run_mechs(a, "on_ally_skill", caster=u)
            self.after_skill_like(u, "skill")
            self._last_ally_action = {"actor": u, "kind": "skill", "attacked": self.total_damage > dmg0}
            return
        enhanced = u.enhanced_basic > 0
        if enhanced:
            u.enhanced_basic -= 1
            self.cast_basic(u, enhanced=True)
            self.run_mechs(u, "on_basic")
            self.after_skill_like(u, "basic")
            self._last_ally_action = {"actor": u, "kind": "basic", "attacked": self.total_damage > dmg0}
            return
        self.cast_basic(u, enhanced=False)
        self.run_mechs(u, "on_basic")
        for a in self.alive_allies():
            if a is not u:
                self.run_mechs(a, "on_ally_basic", caster=u)
        self.after_skill_like(u, "basic")
        self._last_ally_action = {"actor": u, "kind": "basic", "attacked": self.total_damage > dmg0}

    def ally_action(self, u: Unit):
        if not u.alive():
            return
        if self.policy is not None:
            self.apply_ally_choice(u, self.policy(self, u))
            return
        self.apply_ally_choice(u, self.default_action(u))

    def after_skill_like(self, u: Unit, kind: str):
        self.run_mechs(u, "on_" + kind + "_after")
        for sm in list(u.summons):
            if sm.trigger == "on_ult" and kind == "ult":
                self.trigger_summon(u, sm)

    def choose_skill(self, u: Unit) -> bool:
        ai = u.data.get("ai", "dps")
        sp_field = u.data.get("skill", {}).get("sp", -1)
        # 约定：skill.sp 为负数表示消耗（-1=耗1点），0 表示不耗点，正数表示回点
        cost = max(1, -sp_field) if sp_field < 0 else 0
        if cost == 0:
            return True
        if ai == "support":
            buffs = [b for b in u.buffs if b.active and b.kind == "buff"]
            need = len(buffs) < u.data.get("desired_buffs", 1)
            if need and self.sp >= cost:
                return True
            if self.sp >= 5 and u.energy < u.energy_max:
                return True
            return False
        if ai == "healer":
            low = any(a.hp / a.max_hp < 0.72 for a in self.alive_allies())
            if low and self.sp >= cost:
                return True
            if self.sp >= 6:
                return True
            return False
        if ai == "tank":
            if u.shield < u.max_hp * 0.10 and self.sp >= cost:
                return True
            return False
        # dps / 其他
        if self.sp >= cost:
            if self.sp <= 1 and u.energy > u.energy_max * 0.7:
                return False
            return True
        return False

    def energy_gain(self, u: Unit, base: float):
        gain = base * (1.0 + u.stat("err"))
        u.energy = min(u.energy_max, u.energy + gain)

    def perform_hit(self, u: Unit, act: Dict[str, Any], tag: str):
        if act.get("mul", 1.0) <= 0 and int(act.get("hits", 1)) <= 1:
            self.log(f"{u.name} 使用{tag}（辅助）")
            return
        mode = act.get("target", "single")
        tl = self.pick_target(mode, u)
        if not tl:
            return
        hits = int(act.get("hits", 1))
        mul = act.get("mul", 1.0)
        tough = act.get("tough", 0.0)
        bonus = act.get("bonus", 0.0)
        sb = act.get("super_break", u.data.get("super_break", 0.0))
        element = act.get("element", u.element)
        total = 0.0
        for t in tl:
            for _ in range(hits):
                if not t.alive():
                    break
                d = self.apply_damage(u, t, mul / hits if hits > 1 and act.get("split", True) else mul,
                                      tag, element, bonus=bonus,
                                      tough=tough / hits, super_break_factor=sb)
                total += d
        who = ",".join(t.name for t in tl)
        if self.verbosity == "full":
            self.log(f"{u.name} 使用{tag} → {who}  {fmt_num(total)}")
        else:
            self.log(f"{u.name} 使用{tag} → {who}")
        self.last_targets = tl

    def cast_basic(self, u: Unit, enhanced: bool = False):
        act = u.data.get("basic", {})
        if enhanced:
            mul = u.enhanced_mul or act.get("mul", 1.0) * 1.6
            tough = u.enhanced_tough or act.get("tough", 30) * 1.5
            tag = u.enhanced_tag
            mode = u.data.get("enhanced_target", "single")
            self.perform_hit(u, {"mul": mul, "hits": act.get("hits", 1),
                                 "tough": tough, "target": mode}, tag)
        else:
            self.perform_hit(u, act, "普攻")
        sp_gain = 0 if (enhanced and u.data.get("enhanced_no_sp")) else act.get("sp", 1)
        before = self.sp
        self.sp = min(self.max_sp, self.sp + sp_gain)
        if self.sp > before:
            self.sp_gained += self.sp - before
        self.energy_gain(u, act.get("energy", 20))
        u.basic_count += 1

    def cast_skill(self, u: Unit):
        act = u.data.get("skill", {})
        if act.get("hp_cost_ratio"):
            u.hp = max(1.0, u.hp - u.max_hp * act["hp_cost_ratio"])
        self.perform_hit(u, act, "战技")
        sp_cost = act.get("sp", 1)
        before = self.sp
        self.sp = min(self.max_sp, max(0, self.sp + sp_cost))  # sp_cost 负数为消耗
        if self.sp < before:
            self.sp_spent += before - self.sp
        if act.get("fixed_energy"):
            u.energy = min(u.energy_max, u.energy + act["fixed_energy"])
        else:
            self.energy_gain(u, act.get("energy", 30))
        u.skill_count += 1

    def cast_ult(self, u: Unit):
        act = u.data.get("ult", {})
        gate_name = u.ult_gate_name
        cid = act.get("custom_id", "")
        if cid:
            self.do_custom(u, {"id": cid, **act}, [], {})
        else:
            self.perform_hit(u, act, "终结技")
        for m in act.get("mechs", []):
            self.apply_mechanic(u, m)
        self.run_mechs(u, "on_ult")
        for a in self.alive_allies():
            if a is not u:
                self.run_mechs(a, "on_ally_ult", caster=u)
        if gate_name:
            u.charges[gate_name] = 0
        self.log(f"  ★ {u.name} 释放终结技")

    def enemy_action(self, e: Unit):
        if not e.alive():
            return
        self.tick_buffs(e, on_action=False)
        self.tick_enemy_dots(e)
        if not e.alive():
            return
        aa = self.alive_allies()
        if not aa:
            return
        taunt = [a for a in aa if a.taunt]
        pool = taunt if taunt else aa
        self.target_cursor = (self.target_cursor + 1) % len(pool)
        t = pool[self.target_cursor]
        # 敌人伤害按其攻击力与技能倍率
        mul = e.data.get("skill_mul", 1.0)
        self.apply_damage(e, t, mul, "敌方攻击", e.data.get("element", ""),
                          can_break=False)
        self.log(f"{e.name} 攻击 {t.name}（{e.name} 剩余 {fmt_num(e.hp)} HP）", "full")
        if e.broken:
            e.broken = False
            e.toughness = e.max_toughness
            self.log(f"  {e.name} 韧性恢复", "full")

    # -------- 环境步进接口（供强化学习调用）
    def setup(self):
        """初始化行动值与开局光环"""
        for u in self.allies + self.enemies:
            u.av = u.av_cost() / (1.0 + u.data.get("start_advance", 0.0))
            self.run_mechs(u, "on_battle_start")
        for u in self.allies:
            self.run_mechs(u, "on_combat_start")
        self.log(f"战斗开始：{' / '.join(a.name for a in self.allies)} VS {' / '.join(e.name for e in self.enemies)}")

    def next_ally_decision(self) -> Optional[Unit]:
        """推进时钟到下一个我方决策点，自动结算其间敌方行动。返回角色或 None（战斗结束）"""
        max_steps = int(self.max_cycles * CYCLE_AV / 3) + 500
        for _ in range(max_steps):
            active = [u for u in self.allies + self.enemies if u.alive()]
            if not self.alive_enemies():
                self.result = "胜利"
                return None
            if not self.alive_allies():
                self.result = "失败"
                return None
            u = min(active, key=lambda x: (x.av, 0 if x.side == "ally" else 1))
            if u.av >= self.max_cycles * CYCLE_AV:
                self.result = "超时"
                return None
            if u.side == "enemy":
                self.take_action(u)
                continue
            self.clock = max(self.clock, u.av)
            self.tick_buffs(u, on_action=False)
            return u
        self.result = "超时"
        return None

    def step_ally_action(self, u: Unit, action: str) -> Dict[str, float]:
        """执行我方角色 u 的动作并推进行动条，返回本步增量统计"""
        d0, b0, u0 = self.total_damage, self.break_events, self.ult_events
        self.turn_serial += 1
        self.apply_ally_choice(u, action)
        self.finish_action(u)
        return {"damage": self.total_damage - d0,
                "breaks": self.break_events - b0,
                "ults": self.ult_events - u0}

    # -------- 主循环
    def run(self) -> Dict[str, Any]:
        self.setup()

        max_steps = int(self.max_cycles * CYCLE_AV / 3) + 200
        steps = 0
        while steps < max_steps:
            steps += 1
            active = [u for u in self.allies + self.enemies if u.alive()]
            if not active:
                break
            if not self.alive_enemies():
                self.result = "胜利"
                break
            if not self.alive_allies():
                self.result = "失败"
                break
            if self.clock > self.max_cycles * CYCLE_AV:
                self.result = "超时"
                break
            u = min(active, key=lambda x: (x.av, 0 if x.side == "ally" else 1))
            if u.av >= self.max_cycles * CYCLE_AV:
                self.result = "超时"
                break
            self.take_action(u)
        if self.result == "超时" and not self.alive_enemies():
            self.result = "胜利"
        return self.summary()

    def tick_enemy_dots(self, e: Unit):
        for b in list(e.buffs):
            if b.kind != "dot" or not b.active:
                continue
            owner = self.find_unit(b.owner)
            if owner:
                d = self.apply_damage(owner, e, b.dot_mul * max(1, b.stacks),
                                      "持续伤害·" + b.name, b.dot_element,
                                      dot=True, can_break=False)
                if self.verbosity == "full":
                    self.log(f"  {b.name} → {e.name} {fmt_num(d)}", "full")
            b.duration_actions = (b.duration_actions or 1) - 1
            if b.duration_actions <= 0:
                b.active = False

    def synergy_report(self) -> List[Dict[str, Any]]:
        """识别队伍中的机制联动组合并给出触发统计"""
        tags: Dict[str, List[str]] = {}
        for a in self.allies:
            for t in a.data.get("tags", []):
                tags.setdefault(t, []).append(a.name)
        total = max(1.0, self.total_damage)
        dot_dmg = sum(v for src in self.dmg_by_source.values()
                      for k, v in src.items() if ("持续" in k or "引爆" in k or "奥迹" in k))
        fu_keys = ("追加", "追击", "反击", "神君", "协奏", "协同", "天击", "提提", "衣匠",
                   "账账", "诠释", "追随", "门径", "余音", "裁决", "点赞", "笑谑", "卜算",
                   "月影", "迷思", "死龙", "变身")
        fu_dmg = sum(v for src in self.dmg_by_source.values()
                     for k, v in src.items() if any(x in k for x in fu_keys))
        c = self.counters
        out: List[Dict[str, Any]] = []

        def add(name, members, detail, share=None):
            out.append({"name": name, "members": list(dict.fromkeys(members)),
                        "detail": detail, "share": round(share, 1) if share is not None else None})

        if "super_break" in tags and "break_efficiency" in tags and "break_vuln" in tags:
            add("超击破闭环", tags["super_break"] + tags["break_efficiency"] + tags["break_vuln"],
                f"削韧效率→击破→击破易伤→超击破增伤；击破 {c['breaks']} 次，超击破命中 {c['super_break_hits']} 次",
                c["super_break_damage"] / total * 100)
        if "dot_applier" in tags and "dot_detonate" in tags:
            add("DoT 引爆闭环", tags["dot_applier"] + tags["dot_detonate"],
                f"叠层→引爆→再叠层；持续/引爆伤害 {fmt_num(dot_dmg)}，引爆 {c['dot_detonations']} 次",
                dot_dmg / total * 100)
        if len(tags.get("follow_up", [])) >= 2:
            add("追击协同", tags["follow_up"],
                f"多源追加攻击与召唤物协同；追击类触发 {c['follow_ups']} 次",
                fu_dmg / total * 100)
        if "advance" in tags and any(a.data.get("path") == "同谐" for a in self.allies):
            add("拉条增益窗口", tags["advance"],
                f"行动提前与增伤/暴伤覆盖主 C；拉条 {c['advances']} 次，增益施加 {c['buff_applied']} 次")
        if tags.get("energy_battery") and ("ult_gate" in tags or len(tags["energy_battery"]) >= 2):
            add("充能循环", tags["energy_battery"] + tags.get("ult_gate", []),
                f"充能拐支撑终结技节奏；全队回能 {fmt_num(c['energy_given'])}，终结技 {c['ults']} 次")
        if "def_down" in tags and "vuln" in tags:
            add("减防与易伤乘算", tags["def_down"] + tags["vuln"],
                f"防御区与易伤区独立乘算；施加负面 {c['debuff_applied']} 次")
        if "sp_generator" in tags and "sp_heavy" in tags:
            add("战技点经济", tags["sp_generator"] + tags["sp_heavy"],
                f"回点与耗点角色配对；消耗 {self.sp_spent} / 回复 {self.sp_gained}")
        return out

    def summary(self) -> Dict[str, Any]:
        cycles = self.clock / CYCLE_AV
        per_char = {}
        for a in self.allies:
            src = self.dmg_by_source.get(a.name, {})
            per_char[a.name] = {
                "total": round(a.damage_dealt, 1),
                "share": round(a.damage_dealt / max(1.0, self.total_damage) * 100, 2),
                "by_source": {k: round(v, 1) for k, v in sorted(src.items(), key=lambda x: -x[1])},
                "actions": a.actions, "skill": a.skill_count, "basic": a.basic_count,
                "ult": a.ult_count, "follow_up": a.follow_count, "breaks": a.break_count,
                "healed": round(a.healed, 1), "alive": a.alive(),
                "hp_left": round(a.hp, 1),
            }
        return {
            "result": self.result,
            "cycles": round(cycles, 2),
            "av": round(self.clock, 1),
            "total_damage": round(self.total_damage, 1),
            "dps_per_cycle": round(self.total_damage / max(0.1, cycles), 1),
            "break_events": self.break_events,
            "ult_events": self.ult_events,
            "sp_spent": self.sp_spent,
            "sp_gained": self.sp_gained,
            "enemies_remaining": [{"name": e.name, "hp": round(e.hp, 1),
                                   "max_hp": round(e.max_hp, 1)} for e in self.enemies if e.alive()],
            "characters": per_char,
            "synergy": self.synergy_report(),
            "counters": {k: round(v, 1) if isinstance(v, float) else v for k, v in self.counters.items()},
            "relics": {a.name: a.data.get("relics_used") for a in self.allies},
            "logs": self.logs,
        }


# ---------------------------------------------------------------- 数据装配

def build_index(db: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    idx = {}
    for k, v in db.items():
        idx[norm(k)] = v
        idx[norm(v.get("name", k))] = v
        for al in v.get("aliases", []):
            idx[norm(al)] = v
    return idx


def resolve_name(raw: str, idx: Dict[str, Dict[str, Any]], kind: str = "角色") -> str:
    q = norm(raw)
    if q in idx:
        return idx[q]["name"]
    # 包含匹配
    hits = list(dict.fromkeys(v["name"] for k, v in idx.items() if q and (q in k or k in q)))
    if len(hits) == 1:
        return hits[0]
    if len(hits) > 1:
        # 取最短（最贴近）
        return min(hits, key=len)
    raise ValueError(f"未找到{kind}：{raw}。可用 --list 查看全部名称。")


# 默认遗器/位面饰品换算：把角色白板面板折算成常见成品战斗面板
# 用户可在自定义 JSON 中给角色写 final_stats 直接指定成品面板，或用 --gear 调整倍率
DEFAULT_GEAR = {
    "atk_mult": 3.0, "atk_flat": 350,
    "hp_mult": 3.0, "hp_flat": 1200,
    "def_mult": 1.8, "def_flat": 250,
    "spd_flat": 22.0,
    "crit_rate": 0.62, "crit_dmg": 0.95,
    "break_eff": 0.25, "err": 0.0,
}
RELICS_DB = load_json(os.path.join(DATA_DIR, "relics.json"), {})


def dynamic_effects(unit: Unit, target: Optional[Unit], battle: "Battle",
                    tag: str, dot: bool, is_super_break: bool) -> Tuple[float, float, float]:
    """计算动态天赋/遗器增幅，返回 (增伤, 暴伤加成, 减伤加成)"""
    dmg_bonus = 0.0
    crit_bonus = 0.0
    reduction = 0.0
    rules = list(unit.data.get("dynamic", []))
    for r in rules:
        rid = r.get("id", "")
        v = r.get("bonus_dmg", r.get("val", r.get("per", 0.0)))
        if rid == "per_debuff":
            n = sum(1 for b in target.buffs if b.active and b.kind in ("debuff", "dot")) if target else 0
            dmg_bonus += v * n
        elif rid == "per_dot_stack":
            n = sum(b.stacks for b in target.buffs if b.active and b.kind == "dot") if target else 0
            dmg_bonus += v * n
        elif rid == "target_hp_below":
            if target and target.hp / max(1.0, target.max_hp) < r.get("threshold", 0.5):
                dmg_bonus += v
        elif rid == "self_hp_below":
            if unit.hp / max(1.0, unit.max_hp) < r.get("threshold", 0.5):
                dmg_bonus += v
        elif rid == "low_hp_atk":
            if unit.hp / max(1.0, unit.max_hp) < r.get("threshold", 0.5):
                dmg_bonus += v
        elif rid == "vs_broken":
            if target and (target.broken or is_super_break):
                dmg_bonus += v
        elif rid == "super_break_vs_broken":
            if is_super_break and target and target.broken:
                dmg_bonus += v
        elif rid == "vs_broken_super":
            if target and target.broken:
                dmg_bonus += v
        elif rid == "dot_bonus":
            if dot:
                dmg_bonus += v
        elif rid == "follow_up_bonus":
            if any(k in tag for k in ("追加", "追击", "反击", "神君", "协奏", "协同", "天击", "提提", "衣匠", "账账")):
                dmg_bonus += v
        elif rid == "ult_follow_crit_dmg":
            if any(k in tag for k in ("终结", "追加", "协同", "追击")):
                dmg_bonus += v
        elif rid == "crit_gate_ult_follow":
            if unit.stat("crit_rate") >= r.get("gate", 0.5) and any(k in tag for k in ("终结", "追加", "协同", "追击")):
                dmg_bonus += v
        elif rid == "basic_crit_dmg":
            if "普攻" in tag:
                dmg_bonus += v
        elif rid == "sp_crit_dmg":
            if "终结" in tag or "战技" in tag or "普攻" in tag:
                crit_bonus += v * battle.sp
        elif rid == "low_hp_reduction":
            if unit.hp / max(1.0, unit.max_hp) < r.get("threshold", 0.30):
                reduction += v
        elif rid == "per_charge":
            n = unit.charges.get(r.get("tag", ""), 0)
            dmg_bonus += v * n
        elif rid == "break_eff_to_dmg":
            dmg_bonus += v * unit.stat("break_eff")
        elif rid == "target_element_weak":
            if target and battle.is_weak(target, unit.element):
                dmg_bonus += v
        elif rid == "per_crit_rate_to_dmg":
            dmg_bonus += v * unit.stat("crit_rate")
        elif rid == "tag_dmg":
            tags = r.get("tags") or []
            hit = (not tags) or any(k in tag for k in tags)
            if hit and r.get("gate_stat"):
                hit = unit.stat(r.get("gate_stat")) >= r.get("gate", 0.0)
            if hit:
                dmg_bonus += v
        elif rid == "spd_gate_dmg":
            spd = unit.stat("spd")
            if spd >= r.get("t2", 160.0):
                dmg_bonus += r.get("b2", v)
            elif spd >= r.get("t1", 135.0):
                dmg_bonus += r.get("b1", v)
        elif rid == "atk_gate_dot":
            if dot:
                atk = unit.stat("atk")
                if atk >= r.get("t2", 3600.0):
                    dmg_bonus += r.get("b2", v)
                elif atk >= r.get("t1", 2400.0):
                    dmg_bonus += r.get("b1", v)
        elif rid == "energy_gate_dmg":
            dmg_bonus += min(r.get("max", 0.32), max(0.0, unit.energy_max - r.get("base", 200.0)) * r.get("per", 0.002))
        elif rid == "per_dot_stack_cap":
            n = sum(b.stacks for b in target.buffs if b.active and b.kind == "dot") if target else 0
            dmg_bonus += v * min(n, r.get("max", 3))
        elif rid == "atk_to_crit_dmg":
            steps = int(max(0.0, unit.stat("atk") - r.get("gate", 2000.0)) // r.get("step", 200.0))
            crit_bonus += min(r.get("max", 2.0), steps * r.get("per", 0.2))
    return dmg_bonus, crit_bonus, reduction


def apply_relics(d: Dict[str, Any], u: Unit, lc_stats: Dict[str, float],
                 relic_cfg: Dict[str, Any], scale: float) -> Dict[str, Any]:
    """按指定遗器套装与主副词条合成成品面板，并把套装机制注入角色数据"""
    sets = RELICS_DB.get("sets", {})
    mv = RELICS_DB.get("main_values", {})
    sub = dict(RELICS_DB.get("default_substats", {}))
    sub.update(relic_cfg.get("substats", {}))
    main = dict(relic_cfg.get("main", {}))
    if not main:
        path = d.get("path", "")
        if path in ("同谐", "丰饶", "存护"):
            main = {"body": "生命值%", "boots": "速度", "orb": "生命值%", "rope": "能量恢复"}
        else:
            main = {"body": "暴击率", "boots": "速度", "orb": "攻击力%", "rope": "能量恢复"}

    pct: Dict[str, float] = {}
    flat_atk = mv.get("攻击力固定", 311.0)
    flat_hp = mv.get("生命值固定", 705.0)
    flat_spd = 0.0
    key_map = {
        "攻击力%": "atk", "生命值%": "hp", "防御力%": "def",
        "暴击率": "crit_rate", "暴击伤害": "crit_dmg",
        "治疗加成": "heal_bonus", "击破特攻": "break_eff",
        "效果命中": "effect_hit", "属性增伤": "elem_dmg",
        "速度": "spd",
    }
    for slot, val in main.items():
        if val == "速度":
            flat_spd += mv.get("速度", 25.0)
        elif val == "能量恢复":
            pct["err"] = pct.get("err", 0.0) + mv.get("能量恢复", 0.194)
        elif val in key_map:
            k = key_map[val]
            pct[k] = pct.get(k, 0.0) + mv.get(val, 0.432)
    for k, v in sub.items():
        if k == "spd":
            flat_spd += v
        elif k in ("atk", "hp", "def", "crit_rate", "crit_dmg", "break_eff", "err",
                   "heal_bonus", "shield_bonus", "effect_hit"):
            pct[k] = pct.get(k, 0.0) + v
        elif k == "atk_flat":
            flat_atk += v
    # 行迹加成（角色自带，不占遗器词条）
    for k, v in (d.get("trace_stats") or {}).items():
        if k.startswith("elem_dmg_"):
            u.elem_bonus[k[9:]] = u.elem_bonus.get(k[9:], 0.0) + v
        elif k in ("atk", "hp", "def", "spd", "crit_rate", "crit_dmg", "break_eff", "err",
                   "heal_bonus", "shield_bonus", "effect_hit"):
            pct[k] = pct.get(k, 0.0) + v

    d.setdefault("dynamic", [])
    d.setdefault("mechs", [])
    conds: List[Dict[str, Any]] = []
    stat_keys = ("atk", "hp", "def", "spd", "crit_rate", "crit_dmg", "break_eff", "err",
                 "heal_bonus", "shield_bonus", "dmg_reduction", "effect_hit")
    entries = []
    if relic_cfg.get("4pc"):
        entries.append(("4pc", relic_cfg.get("4pc")))
    for extra in (relic_cfg.get("2x2") or []):
        entries.append(("2x2", extra))
    if relic_cfg.get("2pc"):
        entries.append(("2pc", relic_cfg.get("2pc")))
    for key, sname in entries:
        st = sets.get(sname)
        if not st:
            continue
        blocks = ["2pc"] + (["4pc"] if key == "4pc" else [])
        for bk in blocks:
            blk = st.get(bk, {})
            for k, v in blk.get("stats", {}).items():
                if k.startswith("elem_dmg_"):
                    u.elem_bonus[k[9:]] = u.elem_bonus.get(k[9:], 0.0) + v
                elif k in stat_keys:
                    pct[k] = pct.get(k, 0.0) + v
            for cd in blk.get("conditional", []):
                conds.append(copy.deepcopy(cd))
            for m in blk.get("mechs", []):
                d["mechs"].append(copy.deepcopy(m))
            for dr in blk.get("dynamic", []):
                d["dynamic"].append(copy.deepcopy(dr))
                if dr.get("id") == "effect_hit_to_break":
                    pct["break_eff"] = pct.get("break_eff", 0.0) + pct.get("effect_hit", 0.0) * dr.get("val", 0.5)
                elif dr.get("id") == "effect_hit_to_atk":
                    pct["atk"] = pct.get("atk", 0.0) + min(dr.get("cap", 0.25), pct.get("effect_hit", 0.0) * dr.get("val", 0.25))
        if pct.get("elem_dmg"):
            u.elem_bonus[d.get("element", "")] = u.elem_bonus.get(d.get("element", ""), 0.0) + pct["elem_dmg"]

    def _calc() -> Dict[str, Any]:
        return {
            "hp": (d.get("hp", 1200) + lc_stats.get("hp", 0.0) + flat_hp) * (1 + pct.get("hp", 0.0)) * scale,
            "atk": (d.get("atk", 650) + lc_stats.get("atk", 0.0) + flat_atk) * (1 + pct.get("atk", 0.0)) * scale,
            "def": (d.get("def", 500) + lc_stats.get("def", 0.0)) * (1 + pct.get("def", 0.0)) * scale,
            "spd": ((d.get("spd", 105) + flat_spd) * (1 + pct.get("spd", 0.0)) + lc_stats.get("spd_flat", 0.0)) * scale,
            "crit_rate": min(1.0, d.get("crit_rate", 0.05) + lc_stats.get("crit_rate", 0.0) + pct.get("crit_rate", 0.0)),
            "crit_dmg": d.get("crit_dmg", 0.50) + lc_stats.get("crit_dmg", 0.0) + pct.get("crit_dmg", 0.0),
            "break_eff": d.get("break_eff", 0.0) + lc_stats.get("break_eff", 0.0) + pct.get("break_eff", 0.0),
            "err": d.get("err", 0.0) + lc_stats.get("err", 0.0) + pct.get("err", 0.0),
            "heal_bonus": pct.get("heal_bonus", 0.0),
            "shield_bonus": pct.get("shield_bonus", 0.0),
            "dmg_reduction": pct.get("dmg_reduction", 0.0),
            "effect_hit": pct.get("effect_hit", 0.0),
        }

    out = _calc()
    applied = [False] * len(conds)
    for _ in range(4):
        changed = False
        for i, cd in enumerate(conds):
            if applied[i]:
                continue
            stat = cd.get("stat", "")
            if stat not in out:
                stat = key_map.get(stat, stat)
            cur = out.get(stat)
            if cur is None:
                continue
            ok = True
            if "gte" in cd:
                ok = ok and cur >= cd["gte"]
            if "gt" in cd:
                ok = ok and cur > cd["gt"]
            if "lte" in cd:
                ok = ok and cur <= cd["lte"]
            if "lt" in cd:
                ok = ok and cur < cd["lt"]
            if not ok:
                continue
            applied[i] = True
            changed = True
            for k, v in cd.get("stats", {}).items():
                if k.startswith("elem_dmg_"):
                    u.elem_bonus[k[9:]] = u.elem_bonus.get(k[9:], 0.0) + v
                elif k in stat_keys:
                    pct[k] = pct.get(k, 0.0) + v
        if not changed:
            break
        out = _calc()
    return out

def make_ally(data: Dict[str, Any], overrides: Dict[str, Any], lc: Optional[Dict[str, Any]]) -> Unit:
    d = copy.deepcopy(data)
    # 把写在 basic/skill/ult 里的 mechs 合并进顶层并补全触发时机
    all_mechs = list(d.get("mechs", []))
    for slot, trig in (("basic", "on_basic"), ("skill", "on_skill"), ("ult", "on_ult")):
        for m in d.get(slot, {}).get("mechs", []):
            nm = copy.deepcopy(m)
            nm.setdefault("trigger", trig)
            all_mechs.append(nm)
    d["mechs"] = all_mechs

    eidolon = overrides.get("eidolon", 0)
    level = overrides.get("level", 80)
    scale = 1.0 if level >= 80 else (0.85 + 0.15 * (level - 1) / 79)
    gear = overrides.get("gear", DEFAULT_GEAR)
    lc_stats = lc.get("stats", {}) if lc else {}
    final = d.get("final_stats", {})
    # 光锥机制
    if lc and lc.get("mechs"):
        d["mechs"] = d["mechs"] + list(lc["mechs"])

    def val(key, base_default, gear_formula):
        if key in final:
            return final[key] * scale
        return gear_formula(d.get(key, base_default) + lc_stats.get(key, 0.0)) * scale

    u = Unit(
        name=d["name"], side="ally",
        max_hp=val("hp", 1200, lambda x: x * gear["hp_mult"] + gear["hp_flat"]),
        hp=val("hp", 1200, lambda x: x * gear["hp_mult"] + gear["hp_flat"]),
        atk=val("atk", 650, lambda x: x * gear["atk_mult"] + gear["atk_flat"]),
        defense=val("def", 500, lambda x: x * gear["def_mult"] + gear["def_flat"]),
        spd=val("spd", 105, lambda x: x + gear["spd_flat"]) + lc_stats.get("spd_flat", 0.0),
        crit_rate=min(1.0, val("crit_rate", 0.05, lambda x: x + gear["crit_rate"])
                      + lc_stats.get("crit_rate", 0.0)),
        crit_dmg=val("crit_dmg", 0.50, lambda x: x + gear["crit_dmg"])
                 + lc_stats.get("crit_dmg", 0.0),
        break_eff=val("break_eff", 0.0, lambda x: x + gear["break_eff"])
                  + lc_stats.get("break_eff", 0.0),
        err=val("err", 0.0, lambda x: x + gear["err"]) + lc_stats.get("err", 0.0),
        energy_max=d.get("energy_max", 120.0),
        element=d.get("element", ""), path=d.get("path", ""),
        rarity=d.get("rarity", 5), data=d,
    )
    u.hp = u.max_hp
    # 遗器套装 + 主副词条成品面板（默认套用角色推荐遗器；--no-relic 可退回通用折算）
    relic_cfg = overrides.get("relics") or d.get("default_relics")
    if overrides.get("no_relic"):
        relic_cfg = None
    cp = d.get("custom_panel")
    if cp:
        d["relics_used"] = {"custom_panel": True}
        for key, attr in (("hp", "max_hp"), ("atk", "atk"), ("def", "defense"),
                          ("spd", "spd"), ("crit_rate", "crit_rate"), ("crit_dmg", "crit_dmg"),
                          ("break_eff", "break_eff"), ("err", "err"), ("energy_max", "energy_max")):
            if cp.get(key) is not None:
                setattr(u, attr, cp[key])
        u.hp = u.max_hp
        for slot in ("basic", "skill", "ult"):
            if cp.get(slot):
                for k, v in cp[slot].items():
                    d[slot][k] = v
    elif relic_cfg:
        d["relics_used"] = copy.deepcopy(relic_cfg)
        st = apply_relics(d, u, lc_stats, relic_cfg, scale)
        for k, attr in (("hp", "max_hp"), ("atk", "atk"), ("def", "defense"),
                        ("spd", "spd"), ("crit_rate", "crit_rate"), ("crit_dmg", "crit_dmg"),
                        ("break_eff", "break_eff"), ("err", "err")):
            setattr(u, attr, st[k])
        u.hp = u.max_hp
        if final:
            for k, attr in (("hp", "max_hp"), ("atk", "atk"), ("def", "defense"),
                            ("spd", "spd"), ("crit_rate", "crit_rate"), ("crit_dmg", "crit_dmg"),
                            ("break_eff", "break_eff"), ("err", "err")):
                if k in final:
                    setattr(u, attr, final[k] * scale)
            u.hp = u.max_hp
    # 星魂简化：每魂提供少量属性与机制增益
    if eidolon:
        u.atk *= (1.0 + 0.04 * min(6, eidolon))
        u.crit_dmg += 0.04 * min(6, eidolon)
        u.energy_max = max(100.0, u.energy_max - (3.0 if eidolon >= 3 else 0.0))
    # 开局自带充能/层数
    for k, v in d.get("initial_charges", {}).items():
        u.charges[k] = v
    u.death_save = int(d.get("death_save", 0))
    if d.get("counter_on_hit"):
        u.taunt = True
    return u


def make_enemy(data: Dict[str, Any], opts: Dict[str, Any]) -> Unit:
    d = copy.deepcopy(data)
    hp = d.get("hp", 300000) * opts.get("enemy_hp_scale", 1.0)
    tough = d.get("toughness", 240) * opts.get("enemy_tough_scale", 1.0)
    weak = list(d.get("weakness", []))
    if opts.get("weakness"):
        weak = opts["weakness"]
    d["weakness"] = weak
    if opts.get("enemy_def") is not None:
        d["defense"] = opts["enemy_def"]
    e = Unit(
        name=d["name"], side="enemy", max_hp=hp, hp=hp,
        atk=d.get("atk", 900), defense=d.get("defense", 1000),
        spd=d.get("spd", 100), element=d.get("element", "物理"),
        toughness=tough, max_toughness=tough, data=d,
    )
    return e


def print_help_text(db_c, db_e, db_l, n_relics=None):
    print("崩坏：星穹铁道 · 纯文本战斗模拟器（Python 命令行版 v" + APP_VERSION + "）")
    print("=" * 62)
    print("用法示例：")
    print('  python3 sim.py "流萤, 忘归人, 阮·梅, 灵砂"')
    print('  python3 sim.py "黄泉, 椒丘, 佩拉, 加拉赫" --enemy "砂金" --cycles 6')
    print('  python3 sim.py "希儿, 布洛妮娅, 停云, 白露" --log full --eidolon "希儿=6,布洛妮娅=1"')
    print('  python3 sim.py "流萤" --relic "流萤=荡除蠹灾的铁骑4+盗贼公国塔利亚2"')
    print('  python3 sim.py --list char        # 查看全部角色与核实状态')
    print('  python3 sim.py --list relic       # 查看 64 套遗器/位面饰品')
    print('  python3 sim.py "自定义角色" --custom my_data.json --json')
    print()
    print("常用参数：")
    print("  --enemy 名字          敌人名（默认：标准靶子，可用逗号指定多个）")
    print("  --cycles N            最大轮次（默认 10，1轮=150 AV）")
    print("  --hp N / --def N / --res N / --tough N / --weak 火,物理   覆盖敌人参数")
    print("  --eidolon 角色=6,...  指定星魂")
    print("  --lc 角色=光锥名,...  指定光锥（不带“角色=”则对全队生效）")
    print("  --log none|brief|full 战报详细度")
    print("  --json                输出 JSON 结果")
    print("  --list [char|enemy|lc|relic] 列出全部可用名称")
    print("  --print-char 角色名   打印该角色完整数据与机制（JSON）")
    print("  --dump                导出当前全角色数据为 JSON 模板")
    print("  --custom FILE         载入自定义角色/敌人/光锥 JSON（深度合并）")
    print("  --relic 角色=套装4+饰品2  指定遗器套装（内圈写“内圈名2”）与位面饰品")
    print("  --relic-main 角色=衣,鞋,球,绳  指定主词条")
    print("  --no-relic            关闭遗器，退回通用折算")
    print("  --seed N              随机种子（默认 42）")
    print("  --roll-crit           启用随机暴击（默认期望伤害）")
    print("  --policy FILE.pt      加载训练好的 RL 策略网络替代内置决策（仅 Python 版）")
    print("  --repeat N            同一配置重复模拟 N 次（seed 依次 +1）")
    print("  --batch FILE          批量任务文件（JSONL，每行一个任务 JSON）")
    print("  --jobs N              并行工作数（0=自动取 CPU 核数，默认 0；仅 --repeat/--batch 生效）")
    print("  --executor process|thread  并行后端（默认 process：多进程，绕过 GIL）")
    print("  --version             显示版本号")
    print()
    extra = f" · 遗器/位面饰品 {n_relics} 套" if n_relics else ""
    n_chars = sum(1 for k in db_c if not k.startswith("_"))
    print(f"已收录角色 {n_chars} 名{extra} · 敌人 {len(db_e)} 种 · 光锥 {len(db_l)} 种")


# ---------------------------------------------------------------- 战报渲染

def render_report(res: Dict[str, Any], allies: List[Unit], enemies: List[Unit],
                  opts: Dict[str, Any]) -> str:
    L = []
    L.append("=" * 68)
    L.append("崩坏：星穹铁道 · 战斗模拟结果（纯文本）")
    L.append("=" * 68)
    L.append("阵容：" + "  ".join(f"{a.name}[{a.element}/{a.path}]" for a in allies))
    L.append("敌人：" + "  ".join(f"{e.name}(HP {fmt_num(e.max_hp)}, 弱:{','.join(e.data.get('weakness', []))})"
                               for e in enemies))
    if opts.get("cycles"):
        L.append(f"设定：上限 {opts['cycles']} 轮 · 种子 {opts.get('seed', 42)} · "
                 f"{'随机暴击' if opts.get('roll_crit') else '暴击期望'}")
    if opts.get("log") != "none":
        L.append("-" * 68)
        L.append("战斗日志")
        L.append("-" * 68)
        L.extend(res["logs"])
    L.append("-" * 68)
    L.append("结果汇总")
    L.append("-" * 68)
    verdict = {"胜利": "✔ 胜利", "失败": "✘ 队伍全灭", "超时": "⏱ 轮次耗尽"}.get(res["result"], res["result"])
    L.append(f"结果：{verdict}    用时：{res['cycles']:.2f} 轮（AV {res['av']:.1f}）")
    L.append(f"总伤害：{fmt_num(res['total_damage'])}    每轮 DPS：{fmt_num(res['dps_per_cycle'])}")
    L.append(f"弱点击破：{res['break_events']} 次    终结技：{res['ult_events']} 次    "
             f"战技点：消耗 {res['sp_spent']} / 回复 {res['sp_gained']}")
    if res["enemies_remaining"]:
        rem = "；".join(f"{x['name']} 剩余 {fmt_num(x['hp'])}/{fmt_num(x['max_hp'])}"
                       for x in res["enemies_remaining"])
        L.append(f"敌人残余：{rem}")
    L.append("")
    L.append("伤害占比 / 行动统计")
    L.append(f"{'角色':<14}{'总伤害':>13}{'占比':>8}{'行动':>6}{'战技':>6}{'普攻':>6}{'终结':>6}{'追击':>6}{'治疗':>11}")
    for a in allies:
        c = res["characters"][a.name]
        L.append(f"{a.name:<14}{fmt_num(c['total']):>13}{c['share']:>7.1f}%"
                 f"{c['actions']:>6}{c['skill']:>6}{c['basic']:>6}{c['ult']:>6}"
                 f"{c['follow_up']:>6}{fmt_num(c['healed']):>11}")
    L.append("")
    syn = res.get("synergy", [])
    if syn:
        L.append("")
        L.append("机制协同分析")
        for item in syn:
            share = f" · 伤害占比 {item['share']}%" if item.get("share") is not None else ""
            L.append(f"  ◆ {item['name']} [{ ' '.join(item['members']) }]{share}")
            L.append(f"    {item['detail']}")
    L.append("")
    L.append("伤害来源拆分")
    for a in allies:
        c = res["characters"][a.name]
        if not c["by_source"]:
            continue
        parts = "  ".join(f"{k} {fmt_num(v)}({v / max(1, c['total']) * 100:.0f}%)"
                          for k, v in list(c["by_source"].items())[:6])
        L.append(f"  {a.name}：{parts}")
    L.append("=" * 68)
    return "\n".join(L)


# ---------------------------------------------------------------- CLI

def parse_kv_list(items: List[str]) -> Dict[str, str]:
    out = {}
    for it in items or []:
        if "=" in it:
            k, v = it.split("=", 1)
            out[k.strip()] = v.strip()
    return out


# ---------------------------------------------------------------- 并行批量

_DB_CACHE: Dict[str, Tuple[Any, Any, Any, Any]] = {}


def _get_dbs(custom_path: str = ""):
    """加载并缓存数据（fork 后子进程可复用父进程缓存，避免每个任务重复读 JSON）。"""
    key = custom_path or ""
    if key not in _DB_CACHE:
        db_c = load_json(os.path.join(DATA_DIR, "characters.json"), {})
        db_e = load_json(os.path.join(DATA_DIR, "enemies.json"), {})
        db_l = load_json(os.path.join(DATA_DIR, "lightcones.json"), {})
        rdb = load_json(os.path.join(DATA_DIR, "relics.json"), {})
        if custom_path:
            c = load_json(custom_path, {})
            db_c = deep_merge(db_c, c.get("characters", {}))
            db_e = deep_merge(db_e, c.get("enemies", {}))
            db_l = deep_merge(db_l, c.get("lightcones", {}))
        _DB_CACHE[key] = (db_c, db_e, db_l, rdb)
    return _DB_CACHE[key]


def _simulate(args, db_c, db_e, db_l, quiet: bool = False, want_report: bool = True):
    """按参数执行一场战斗，返回 (res, report_text, allies, enemies)。"""
    def warn(*a):
        if not quiet:
            print(*a, file=sys.stderr)

    idx_c, idx_e, idx_l = build_index(db_c), build_index(db_e), build_index(db_l)

    # 解析队伍
    names = [x.strip() for x in re.split(r"[,，、\s]+", args.team) if x.strip()]
    if len(names) > 4:
        warn(f"警告：队伍超过 4 人，仅取前 4 人：{names[:4]}")
        names = names[:4]
    resolved = [resolve_name(n, idx_c, "角色") for n in names]
    eidolons = parse_kv_list(args.eidolon)
    lc_map = parse_kv_list(args.lc)
    # 支持无 "=" 的单值光锥（应用到全体）
    for x in args.lc:
        if "=" not in x:
            for n in resolved:
                lc_map[n] = x

    relic_map = parse_kv_list(args.relic)
    main_map = parse_kv_list(args.relic_main)
    allies = []
    for n in resolved:
        ov = {"eidolon": int(eidolons.get(n, 0) or 0), "level": args.level,
              "no_relic": args.no_relic}
        if n in relic_map:
            rc = {}
            if idx_c[norm(n)].get("default_relics", {}).get("main"):
                rc["main"] = dict(idx_c[norm(n)]["default_relics"]["main"])
            for part in relic_map[n].split("+"):
                part = part.strip()
                if part.endswith("4"):
                    rc["4pc"] = part[:-1]
                elif part.endswith("2"):
                    rc["2pc"] = part[:-1]
                elif part:
                    rc.setdefault("2pc", part)
            ov["relics"] = rc
        if n in main_map:
            vals = [x.strip() for x in main_map[n].split(",") if x.strip()]
            ov.setdefault("relics", {})
            ov["relics"]["main"] = dict(zip(("body", "boots", "orb", "rope"), vals))
        lc_data = None
        if n in lc_map:
            lname = resolve_name(lc_map[n], idx_l, "光锥")
            lc_data = idx_l[norm(lname)]
            # 光锥按命途限制检查（放宽：提示而不阻断）
            if lc_data.get("path") and lc_data["path"] != idx_c[norm(n)].get("path"):
                warn(f"提示：光锥「{lname}」为{lc_data['path']}命途，与{n}命途不同（仍按数据生效）")
        allies.append(make_ally(idx_c[norm(n)], ov, lc_data))

    # 解析敌人
    if args.enemy:
        enames = [x.strip() for x in re.split(r"[,，、]+", args.enemy) if x.strip()]
        edatas = [copy.deepcopy(idx_e[norm(resolve_name(x, idx_e, "敌人"))]) for x in enames]
    else:
        edatas = [idx_e[norm("标准靶子")]]
    if args.hp is not None:
        total = sum(d.get("hp", 300000) for d in edatas)
        for d in edatas:
            d["hp"] = args.hp * d.get("hp", 300000) / total
    if args.tough is not None:
        for d in edatas:
            d["toughness"] = args.tough
    if args.edef is not None:
        for d in edatas:
            d["defense"] = args.edef
    if args.res is not None:
        for d in edatas:
            d["res"] = {e: args.res for e in ELEMENTS}
    eopts = {
        "cycles": args.cycles, "sp": args.sp, "seed": args.seed,
        "roll_crit": args.roll_crit, "log": args.log,
        "weakness": args.weak.split(",") if args.weak else None,
    }
    enemies = [make_enemy(d, eopts) for d in edatas]

    if args.policy:
        from gym_env import load_policy
        eopts["policy"] = load_policy(args.policy)
    battle = Battle(allies, enemies, eopts)
    res = battle.run()
    report = render_report(res, allies, enemies, vars(args)) if want_report else ""
    return res, report, allies, enemies


_BATCH_FIELDS = ("team", "enemy", "cycles", "hp", "edef", "res", "tough", "weak",
                 "sp", "level", "log", "seed", "no_relic", "roll_crit",
                 "eidolon", "lc", "relic", "relic_main", "policy")


def _load_batch_tasks(path: str) -> List[Dict[str, Any]]:
    """读取批量任务文件：JSONL（每行一个 JSON 对象），也接受 JSON 数组。"""
    with open(path, "r", encoding="utf-8") as f:
        text = f.read().strip()
    if not text:
        return []
    if text.startswith("["):
        data = json.loads(text)
        if not isinstance(data, list):
            raise ValueError("批量任务文件需为 JSON 数组或 JSONL")
        return [dict(x) for x in data]
    tasks = []
    for ln, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        try:
            obj = json.loads(line)
        except Exception as e:
            raise ValueError(f"第 {ln} 行不是合法 JSON：{e}")
        if not isinstance(obj, dict):
            raise ValueError(f"第 {ln} 行需为 JSON 对象")
        tasks.append(obj)
    return tasks


def _norm_task(base: Dict[str, Any], task: Dict[str, Any], idx: int) -> Dict[str, Any]:
    """把一条批量任务合并到默认参数上，返回可序列化的纯 dict。"""
    a = {k: v for k, v in base.items()
         if k not in ("batch", "jobs", "executor", "repeat", "list", "dump")}
    a["log"] = "none"
    a["tag"] = str(task.get("tag") or task.get("name") or f"#{idx + 1}")
    alias = {"def": "edef"}
    for raw_k, v in task.items():
        k = alias.get(raw_k, raw_k)
        if k == "tag" or k == "name":
            continue
        if k not in _BATCH_FIELDS:
            raise ValueError(f"任务 {a['tag']} 含未知字段：{raw_k}")
        a[k] = v
    for k in ("eidolon", "lc", "relic", "relic_main"):
        v = a.get(k) or []
        if isinstance(v, dict):
            v = [f"{kk}={vv}" for kk, vv in v.items()]
        elif isinstance(v, str):
            v = [x.strip() for x in re.split(r"[,，]+", v) if x.strip()]
        a[k] = [str(x) for x in v]
    if isinstance(a.get("team"), (list, tuple)):
        a["team"] = ", ".join(str(x) for x in a["team"])
    a["team"] = str(a.get("team") or "")
    a["enemy"] = str(a.get("enemy") or "")
    a["weak"] = str(a.get("weak") or "")
    a["cycles"] = float(a.get("cycles") if a.get("cycles") is not None else 10.0)
    a["sp"] = int(a.get("sp") if a.get("sp") is not None else 3)
    a["level"] = int(a.get("level") if a.get("level") is not None else 80)
    a["seed"] = int(a.get("seed") if a.get("seed") is not None else 42)
    a["no_relic"] = bool(a.get("no_relic", False))
    a["roll_crit"] = bool(a.get("roll_crit", False))
    a["log"] = str(a.get("log") or "none")
    a["policy"] = str(a.get("policy") or "")
    for k in ("hp", "edef", "res", "tough"):
        a[k] = None if a.get(k) in (None, "") else float(a[k])
    for k in ("json", "version", "help"):
        a[k] = False
    a["list"] = None
    a["print_char"] = ""
    a["custom"] = str(a.get("custom") or "")
    return a


def _run_one_task(payload: Dict[str, Any]) -> Dict[str, Any]:
    """worker 入口：执行单个任务，异常也转成结果返回（不中断整批）。"""
    ad = payload["args"]
    args = SimpleNamespace(**ad)
    t0 = time.perf_counter()
    try:
        db_c, db_e, db_l, _ = _get_dbs(payload.get("custom") or "")
        res, report, _, _ = _simulate(args, db_c, db_e, db_l, quiet=True,
                                       want_report=(args.log != "none"))
        item = {
            "index": payload["index"], "tag": ad.get("tag", ""), "seed": args.seed,
            "elapsed": time.perf_counter() - t0,
            "result": res.get("result"), "cycles": res.get("cycles"),
            "av": res.get("av"), "total_damage": res.get("total_damage"),
            "dps_per_cycle": res.get("dps_per_cycle"),
            "summary": res,
        }
        if args.log != "none":
            item["report"] = report
        return item
    except Exception as e:  # noqa: BLE001
        return {
            "index": payload["index"], "tag": ad.get("tag", ""), "seed": ad.get("seed", 0),
            "elapsed": time.perf_counter() - t0,
            "error": f"{type(e).__name__}: {e}",
        }


def _run_tasks(tasks: List[Dict[str, Any]], jobs: int, executor: str) -> List[Dict[str, Any]]:
    jobs = max(1, min(jobs, len(tasks)))
    if jobs == 1:
        return [_run_one_task(t) for t in tasks]
    Pool = ThreadPoolExecutor if executor == "thread" else ProcessPoolExecutor
    with Pool(max_workers=jobs) as ex:
        return list(ex.map(_run_one_task, tasks))


def _run_parallel(args, base: Dict[str, Any]) -> int:
    """--repeat / --batch 的入口：构建任务列表，并行模拟并输出结果。"""
    if args.batch and args.repeat > 1:
        print("错误：--batch 与 --repeat 不能同时使用", file=sys.stderr)
        return 2
    if args.repeat < 1:
        print("错误：--repeat 需 >= 1", file=sys.stderr)
        return 2

    raw_tasks: List[Dict[str, Any]] = []
    if args.batch:
        try:
            raw_tasks = _load_batch_tasks(args.batch)
        except Exception as e:  # noqa: BLE001
            print(f"错误：读取批量任务文件失败：{e}", file=sys.stderr)
            return 2
        if not raw_tasks:
            print("错误：批量任务文件为空", file=sys.stderr)
            return 2
    else:
        for i in range(args.repeat):
            raw_tasks.append({"seed": args.seed + i})

    tasks: List[Dict[str, Any]] = []
    for i, t in enumerate(raw_tasks):
        try:
            ta = _norm_task(base, t, i)
        except Exception as e:  # noqa: BLE001
            print(f"错误：第 {i + 1} 条任务无效：{e}", file=sys.stderr)
            return 2
        if not ta["team"]:
            print(f"错误：第 {i + 1} 条任务缺少队伍（team）", file=sys.stderr)
            return 2
        tasks.append({"index": i, "args": ta, "custom": args.custom or ""})

    auto_jobs = os.cpu_count() or 1
    jobs = args.jobs if args.jobs and args.jobs > 0 else auto_jobs
    jobs = max(1, min(jobs, len(tasks)))
    _get_dbs(args.custom or "")  # 主进程预热缓存；fork 后子进程直接继承

    t0 = time.perf_counter()
    results = _run_tasks(tasks, jobs, args.executor)
    wall = time.perf_counter() - t0

    if args.json:
        print(json.dumps(results, ensure_ascii=False, indent=2))
        return 0

    ok = [r for r in results if "error" not in r]
    total = len(results)
    for r in results:
        if "error" in r:
            print(f"[{r['index'] + 1}/{total}] {r['tag']} seed={r.get('seed')} 失败：{r['error']}")
        else:
            print(f"[{r['index'] + 1}/{total}] {r['tag']} seed={r['seed']} "
                  f"{r.get('result', '')} 轮次 {(r.get('cycles') or 0):.2f} "
                  f"伤害 {fmt_num(r.get('total_damage') or 0)} "
                  f"DPS {fmt_num(r.get('dps_per_cycle') or 0)}")
            if r.get("report"):
                print(r["report"])
    if ok:
        n = len(ok)
        avg = lambda key: sum(r.get(key) or 0 for r in ok) / n  # noqa: E731
        wins = sum(1 for r in ok if r.get("result") == "胜利")
        fails = sum(1 for r in ok if r.get("result") == "失败")
        timeouts = sum(1 for r in ok if r.get("result") == "超时")
        print("-" * 62)
        print(f"汇总：{total} 场（胜利 {wins} / 失败 {fails} / 超时 {timeouts}）"
              + (f"，失败 {total - n} 场" if total - n else ""))
        print(f"平均伤害 {fmt_num(avg('total_damage'))} · 平均 DPS {fmt_num(avg('dps_per_cycle'))} · "
              f"平均轮次 {avg('cycles'):.2f}")
    backend = "线程" if args.executor == "thread" else "进程"
    print(f"并行：{jobs} {backend} · {total} 场 · 墙钟 {wall:.3f}s "
          f"(平均 {wall / total * 1000:.2f} ms/场)")
    return 0

def main(argv=None):
    p = argparse.ArgumentParser(description="崩铁纯文本战斗模拟器", add_help=False)
    p.add_argument("team", nargs="?", default="", help="角色名列表，逗号/空格分隔")
    p.add_argument("--enemy", default="", help="敌人名，逗号分隔可多个")
    p.add_argument("--cycles", type=float, default=10.0)
    p.add_argument("--hp", type=float, default=None, help="覆盖敌人总血量")
    p.add_argument("--def", dest="edef", type=float, default=None, help="覆盖敌人防御")
    p.add_argument("--res", type=float, default=None, help="覆盖敌人全属性抗性")
    p.add_argument("--tough", type=float, default=None, help="覆盖敌人韧性")
    p.add_argument("--weak", default="", help="覆盖敌人弱点，如 火,物理")
    p.add_argument("--sp", type=int, default=3, help="初始战技点")
    p.add_argument("--eidolon", nargs="*", default=[], help="星魂，如 希儿=6")
    p.add_argument("--lc", nargs="*", default=[], help="光锥，如 希儿=于夜色中")
    p.add_argument("--level", type=int, default=80)
    p.add_argument("--log", choices=["none", "brief", "full"], default="brief")
    p.add_argument("--json", action="store_true", help="以 JSON 输出结果")
    p.add_argument("--list", choices=["char", "enemy", "lc", "relic"], nargs="?", const="char")
    p.add_argument("--custom", default="", help="自定义 JSON 数据路径")
    p.add_argument("--print-char", default="", help="打印某角色完整数据与机制（JSON）")
    p.add_argument("--dump", action="store_true", help="导出当前全角色数据为 JSON 模板")
    p.add_argument("--policy", default="", help="加载训练好的策略网络（.pt）替代内置决策")
    p.add_argument("--relic", nargs="*", default=[], help="指定遗器，如 流萤=荡除蠹灾的铁骑4+盗贼公国塔利亚2")
    p.add_argument("--relic-main", nargs="*", default=[], help="指定主词条，如 流萤=暴击率,速度,攻击力%,能量恢复")
    p.add_argument("--no-relic", action="store_true", help="关闭遗器套装，退回默认平均折算")
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--roll-crit", action="store_true")
    p.add_argument("--repeat", type=int, default=1, help="重复模拟 N 次（seed 依次 +1），配合 --jobs 并行")
    p.add_argument("--batch", default="", help="批量任务 JSONL 文件（每行一个任务 JSON）")
    p.add_argument("--jobs", type=int, default=0, help="并行工作数（0=自动=CPU 核数；仅 --repeat/--batch 生效）")
    p.add_argument("--executor", choices=["process", "thread"], default="process",
                   help="并行后端：process（默认，多进程绕过 GIL）或 thread")
    p.add_argument("--version", action="store_true", help="显示版本号")
    p.add_argument("--help", "-h", action="store_true")
    args, unknown = p.parse_known_args(argv)

    if args.version:
        print("starrail-sim " + APP_VERSION)
        return 0

    db_c = load_json(os.path.join(DATA_DIR, "characters.json"), {})
    db_e = load_json(os.path.join(DATA_DIR, "enemies.json"), {})
    db_l = load_json(os.path.join(DATA_DIR, "lightcones.json"), {})
    if args.custom:
        c = load_json(args.custom, {})
        db_c = deep_merge(db_c, c.get("characters", {}))
        db_e = deep_merge(db_e, c.get("enemies", {}))
        db_l = deep_merge(db_l, c.get("lightcones", {}))
        if not args.team:
            args.team = c.get("team", "")
        if not args.enemy and c.get("enemy"):
            args.enemy = c["enemy"]

    if not args.team and not args.list and not args.dump and not args.print_char:
        tf = os.path.join(BASE_DIR, "team.txt")
        if os.path.exists(tf):
            with open(tf, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if line and not line.startswith("#"):
                        args.team = line
                        break
    idx_c, idx_e, idx_l = build_index(db_c), build_index(db_e), build_index(db_l)

    if args.dump:
        print(json.dumps({k: v for k, v in db_c.items() if not k.startswith("_")},
                         ensure_ascii=False, indent=2))
        return 0
    if args.print_char:
        n = resolve_name(args.print_char, idx_c, "角色")
        print(json.dumps(idx_c[norm(n)], ensure_ascii=False, indent=2))
        return 0
    rdb_meta = load_json(os.path.join(DATA_DIR, "relics.json"), {})
    n_relics = len(rdb_meta.get("sets", {}))
    if args.help or (not args.team and not args.list):
        print_help_text(db_c, db_e, db_l, n_relics)
        return 0
    if args.list:
        if args.list == "char":
            for k, v in db_c.items():
                if k.startswith("_"): continue
                print(f"{v['name']:<18}{v.get('rarity',5)}★ {v.get('path',''):<4} {v.get('element',''):<4}  {v.get('precision',''):<10} {v.get('desc','')[:40]}")
        elif args.list == "enemy":
            for k, v in db_e.items():
                print(f"{v['name']:<24}HP {fmt_num(v.get('hp',0)):<10} 弱:{','.join(v.get('weakness',[]))}")
        elif args.list == "relic":
            for k, v in (rdb_meta.get("sets") or {}).items():
                typ = "内圈" if v.get("type") == "planar" else "外圈"
                desc = re.sub(r"\s+", " ", v.get("desc", ""))[:46]
                print(f"{v.get('name', k):<22}{typ:<6} {v.get('precision',''):<10} {desc}")
        else:
            for k, v in db_l.items():
                print(f"{v['name']:<24}{v.get('path','')}  {v.get('desc','')[:40]}")
        return 0

    if args.batch or args.repeat > 1:
        return _run_parallel(args, vars(args))

    res, report, allies, enemies = _simulate(args, db_c, db_e, db_l)
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        print(report)
    return 0


if __name__ == "__main__":
    sys.exit(main())
