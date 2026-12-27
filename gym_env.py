#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
崩铁战斗策略强化学习环境（Gymnasium 风格 API，无需安装 gymnasium）
每个 step = 我方一名角色的一次行动决策（普攻 / 战技 / 终结技）；
其间的敌方行动、DoT、召唤物等由引擎自动结算。
"""

import json
import os
import random
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from sim import (
    BASE_DIR, DATA_DIR, Battle, build_index, deep_merge, load_json, make_ally,
    make_enemy, norm, render_report, resolve_name,
)

OBS_DIM = 40
ACTIONS = ["basic", "skill", "ult"]
ACT_TO_IDX = {a: i for i, a in enumerate(ACTIONS)}


def build_obs(battle: Battle, unit) -> np.ndarray:
    """把当前决策点编码成固定长度 40 维向量"""
    f: List[float] = []
    enemies = battle.alive_enemies()
    allies = battle.alive_allies()
    main = (battle.pick_target("single", unit)[0] if enemies else None)
    e_max_hp = max(1.0, sum(e.max_hp for e in battle.enemies))

    # 0-11 当前行动角色
    f.append(unit.hp / max(1.0, unit.max_hp))
    f.append(unit.stat("atk") / 4000.0)
    f.append(unit.eff_spd() / 160.0)
    f.append(unit.energy / max(1.0, unit.energy_max))
    f.append(min(1.0, unit.stat("crit_rate")))
    f.append(unit.stat("crit_dmg") / 2.0)
    f.append(unit.stat("break_eff") / 2.0)
    f.append(1.0 if unit.enhanced_basic > 0 else 0.0)
    f.append(1.0 if "ult" in battle.legal_actions(unit) else 0.0)
    f.append(min(1.0, unit.charges.get(unit.ult_gate_name, 0) / max(1, unit.ult_gate))
             if unit.ult_gate > 0 else 0.0)
    f.append(min(1.0, sum(1 for b in unit.buffs if b.active and b.kind == "buff") / 10.0))
    f.append(unit.shield / max(1.0, unit.max_hp))

    # 12-14 全局
    f.append(battle.sp / 7.0)
    f.append(min(1.0, battle.clock / max(1.0, battle.max_cycles * 150.0)))
    f.append(len(allies) / 4.0)

    # 15-27 主目标与敌方整体
    if main:
        f.append(main.hp / max(1.0, main.max_hp))
        f.append(main.toughness / max(1.0, main.max_toughness))
        f.append(1.0 if main.broken else 0.0)
        f.append(1.0 if battle.is_weak(main, unit.element) else 0.0)
        f.append(max(-0.5, min(1.0, battle.target_res(main, unit.element))) / 0.5)
        f.append(min(1.0, max(0.0, main.stat_pct("vuln"))))
        f.append(min(1.0, max(0.0, -main.stat_pct("def"))))
        f.append(min(1.0, sum(1 for b in main.buffs if b.active and b.kind == "dot") / 10.0))
        f.append(main.atk / 2000.0)
        f.append(main.eff_spd() / 150.0)
    else:
        f.extend([0.0] * 10)
    f.append(len(enemies) / 4.0)
    f.append(sum(e.hp for e in enemies) / e_max_hp)
    f.append(1.0 if any(e.broken for e in enemies) else 0.0)

    # 28-35 队友聚合
    if allies:
        f.append(sum(a.hp / max(1.0, a.max_hp) for a in allies) / len(allies))
        f.append(sum(a.energy / max(1.0, a.energy_max) for a in allies) / len(allies))
        f.append(max(a.energy / max(1.0, a.energy_max) for a in allies))
        f.append(min(a.hp / max(1.0, a.max_hp) for a in allies))
        f.append(min(1.0, sum(sum(1 for b in a.buffs if b.active and b.kind == "buff")
                              for a in allies) / 20.0))
        f.append(min(1.0, max(0.0, unit.stat_pct("dmg"))))
        f.append(min(1.0, max(0.0, unit.stat_pct("crit_dmg"))))
        f.append(min(1.0, max(0.0, unit.stat_pct("break_eff"))))
    else:
        f.extend([0.0] * 8)

    # 36-39 历史与偏置
    f.append(1.0 if battle.ult_events > 0 else 0.0)
    f.append(min(1.0, battle.ult_events / 10.0))
    f.append(1.0 if battle.sp >= 6 else 0.0)
    f.append(1.0)
    assert len(f) == OBS_DIM, len(f)
    return np.asarray(f, dtype=np.float32)


class StarRailEnv:
    """单个战斗场景的 RL 环境。"""

    def __init__(
        self,
        team: Optional[List[str]] = None,
        enemy: Optional[str] = None,
        cycles: float = 10.0,
        seed: int = 42,
        hp: Optional[float] = None,
        defense: Optional[float] = None,
        res: Optional[float] = None,
        toughness: Optional[float] = None,
        weakness: Optional[List[str]] = None,
        custom: Optional[str] = None,
        eidolons: Optional[Dict[str, int]] = None,
        lightcones: Optional[Dict[str, str]] = None,
        verbosity: str = "none",
        objective: str = "damage",
    ):
        self.team = team or ["流萤", "忘归人", "阮·梅", "灵砂"]
        self.enemy = enemy or "标准靶子"
        self.cycles = cycles
        self.objective = objective if objective in ("damage", "speed") else "damage"
        self.seed = seed
        self.hp = hp
        self.defense = defense
        self.res = res
        self.toughness = toughness
        self.weakness = weakness
        self.custom = custom
        self.eidolons = eidolons or {}
        self.lightcones = lightcones or {}
        self.verbosity = verbosity
        self._load_databases()
        self.battle: Optional[Battle] = None
        self.current_unit = None
        self.total_enemy_hp = 1.0
        self.last_av = 0.0
        self.steps = 0

    def _load_databases(self):
        self.db_c = load_json(os.path.join(DATA_DIR, "characters.json"), {})
        self.db_e = load_json(os.path.join(DATA_DIR, "enemies.json"), {})
        self.db_l = load_json(os.path.join(DATA_DIR, "lightcones.json"), {})
        if self.custom:
            c = load_json(self.custom, {})
            self.db_c = deep_merge(self.db_c, c.get("characters", {}))
            self.db_e = deep_merge(self.db_e, c.get("enemies", {}))
            self.db_l = deep_merge(self.db_l, c.get("lightcones", {}))
        self.idx_c = build_index(self.db_c)
        self.idx_e = build_index(self.db_e)
        self.idx_l = build_index(self.db_l)

    def reset(self, seed: Optional[int] = None) -> Tuple[np.ndarray, Dict[str, Any]]:
        if seed is not None:
            self.seed = seed
        names = [resolve_name(n, self.idx_c, "角色") for n in self.team]
        allies = []
        for n in names:
            lc = None
            if n in self.lightcones:
                ln = resolve_name(self.lightcones[n], self.idx_l, "光锥")
                lc = self.idx_l[norm(ln)]
            allies.append(make_ally(self.idx_c[norm(n)],
                                    {"eidolon": self.eidolons.get(n, 0), "level": 80}, lc))
        ename = resolve_name(self.enemy, self.idx_e, "敌人")
        edata = dict(self.idx_e[norm(ename)])
        if self.hp is not None:
            edata["hp"] = self.hp
        if self.defense is not None:
            edata["defense"] = self.defense
        if self.toughness is not None:
            edata["toughness"] = self.toughness
        if self.weakness is not None:
            edata["weakness"] = list(self.weakness)
        opts = {
            "cycles": self.cycles, "sp": 3, "seed": self.seed,
            "roll_crit": False, "log": self.verbosity,
        }
        if self.res is not None:
            opts["enemy_res"] = self.res
        enemies = [make_enemy(edata, opts)]
        self.battle = Battle(allies, enemies, opts)
        self.battle.setup()
        self.total_enemy_hp = max(1.0, sum(e.max_hp for e in enemies))
        self.last_av = 0.0
        self.steps = 0
        self.current_unit = self.battle.next_ally_decision()
        if self.current_unit is None:
            return np.zeros(OBS_DIM, dtype=np.float32), {"done": True, "result": self.battle.result}
        return build_obs(self.battle, self.current_unit), {"done": False, "unit": self.current_unit.name}

    def legal_action_mask(self) -> np.ndarray:
        if self.battle is None or self.current_unit is None:
            return np.ones(3, dtype=np.float32)
        legal = self.battle.legal_actions(self.current_unit)
        return np.asarray([1.0 if a in legal else 0.0 for a in ACTIONS], dtype=np.float32)

    def baseline_action(self) -> int:
        if self.battle is None or self.current_unit is None:
            return 0
        return ACT_TO_IDX[self.battle.default_action(self.current_unit)]

    def step(self, action: int) -> Tuple[np.ndarray, float, bool, bool, Dict[str, Any]]:
        if self.battle is None:
            raise RuntimeError("请先调用 reset()")
        if self.current_unit is None:
            obs = np.zeros(OBS_DIM, dtype=np.float32)
            return obs, 0.0, True, True, {"result": self.battle.result, "summary": self.battle.summary()}

        a = ACTIONS[int(action)] if 0 <= int(action) < 3 else "basic"
        delta = self.battle.step_ally_action(self.current_unit, a)
        self.steps += 1
        av_delta = max(0.0, self.battle.clock - self.last_av)
        self.last_av = self.battle.clock

        # ---- 奖励设计 ----
        if self.objective == "speed":
            # 旧版速杀目标
            reward = 0.3 * delta["damage"] / self.total_enemy_hp   # 伤害引导
            reward += 0.05 * delta["breaks"]                       # 弱点击破
            reward -= 0.01 * (av_delta / 150.0)                    # 时间成本
        else:
            # 伤害优先：每造成 100% 敌方血量伤害记 1 分，击破少量引导，时间成本极小；
            # 击杀只给 0.2 奖励，避免速度奖励盖过输出手法差异。
            reward = delta["damage"] / self.total_enemy_hp
            reward += 0.02 * delta["breaks"]
            reward -= 0.002 * (av_delta / 150.0)
        if a == "ult" and delta["ults"] == 0:
            reward -= 0.05                                     # 非法动作惩罚

        terminated = False
        truncated = False
        self.current_unit = self.battle.next_ally_decision()
        if self.current_unit is None:
            terminated = True
            if self.objective == "speed":
                if self.battle.result == "胜利":
                    speed_bonus = max(0.0, (self.cycles - self.battle.clock / 150.0) / max(1.0, self.cycles))
                    reward += 4.0 + 3.0 * speed_bonus
                elif self.battle.result == "失败":
                    reward -= 3.0
                else:
                    hp_left = sum(e.hp for e in self.battle.enemies) / self.total_enemy_hp
                    reward -= 1.5 + 1.0 * hp_left
            else:
                if self.battle.result == "胜利":
                    reward += 0.2
                elif self.battle.result == "失败":
                    reward -= 0.5
        obs = (build_obs(self.battle, self.current_unit)
               if self.current_unit is not None else np.zeros(OBS_DIM, dtype=np.float32))
        info = {
            "damage": delta["damage"],
            "breaks": delta["breaks"],
            "result": self.battle.result if terminated else "",
            "summary": self.battle.summary() if terminated else None,
        }
        return obs, float(reward), terminated, truncated, info

    def render(self) -> str:
        if self.battle is None:
            return "环境尚未 reset"
        return render_report(self.battle.summary(), self.battle.allies,
                             self.battle.enemies, {"cycles": self.cycles, "log": "brief"})


def make_battle_policy(net, device="cpu"):
    """把训练好的策略网络包装成 sim.Battle 可用的回调，便于输出文本战报"""
    import torch
    import torch.nn.functional as F

    def policy(battle: Battle, unit):
        obs = torch.as_tensor(build_obs(battle, unit), dtype=torch.float32, device=device).unsqueeze(0)
        mask = torch.as_tensor(
            [1.0 if a in battle.legal_actions(unit) else 0.0 for a in ACTIONS],
            dtype=torch.float32, device=device).unsqueeze(0)
        with torch.no_grad():
            logits = net(obs)
            logits = logits.masked_fill(mask < 0.5, -1e9)
            a = int(torch.argmax(F.softmax(logits, dim=-1), dim=-1).item())
        return ACTIONS[a]
    return policy


def load_policy(path: str, device: str = "cpu"):
    """加载训练好的策略网络，返回 sim.Battle 可直接使用的 policy 回调"""
    import torch
    from train import PolicyNet
    net = PolicyNet().to(device)
    net.load_state_dict(torch.load(path, map_location=device))
    net.eval()
    return make_battle_policy(net, device)
