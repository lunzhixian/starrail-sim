#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
崩铁战斗策略 AI 训练脚本
两阶段：行为克隆（BC）模仿内置启发式 → 批量 REINFORCE 以「速杀」为目标微调。

用法：
  python3 train.py --episodes 1200 --save policy.pt
  python3 train.py --eval-only --policy policy.pt --show-battle
"""

import argparse
import random
import time
from typing import Dict, List

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.distributions import Categorical

from gym_env import ACTIONS, OBS_DIM, StarRailEnv, make_battle_policy


class PolicyNet(nn.Module):
    def __init__(self, obs_dim: int = OBS_DIM, hidden: int = 64, n_act: int = 3):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(obs_dim, hidden), nn.ReLU(),
            nn.Linear(hidden, hidden), nn.ReLU(),
            nn.Linear(hidden, n_act),
        )

    def forward(self, x):
        return self.net(x)


def logits_masked(net, obs, mask, device):
    o = torch.as_tensor(obs, dtype=torch.float32, device=device)
    m = torch.as_tensor(mask, dtype=torch.float32, device=device)
    return net(o).masked_fill(m < 0.5, -1e9)


def select_action(net, obs, mask, device, deterministic=False):
    logits = logits_masked(net, obs, mask, device)
    probs = F.softmax(logits, dim=-1)
    dist = Categorical(probs)
    a = dist.sample() if not deterministic else torch.argmax(probs, dim=-1)
    return int(a.item()), dist.log_prob(a), dist.entropy()


def rollout(env: StarRailEnv, net=None, deterministic=False, device="cpu",
            baseline=False, seed=None, collect=False) -> Dict[str, float]:
    """跑完整一局；collect=True 时收集轨迹用于策略梯度"""
    obs, _ = env.reset(seed=seed)
    traj = []
    total_reward = 0.0
    done = False
    steps = 0
    while not done and steps < 400:
        steps += 1
        mask = env.legal_action_mask()
        if baseline:
            a = env.baseline_action()
            logp = ent = None
        else:
            a, logp, ent = select_action(net, obs, mask, device, deterministic)
        if collect:
            traj.append((obs, mask, a, logp, ent))
        obs, r, done, truncated, info = env.step(a)
        total_reward += r
        if collect:
            traj[-1] = (traj[-1][0], traj[-1][1], traj[-1][2], traj[-1][3], traj[-1][4], r)
    s = env.battle.summary()
    return {
        "reward": total_reward,
        "damage": s["total_damage"],
        "cycles": s["cycles"],
        "win": 1.0 if s["result"] == "胜利" else 0.0,
        "steps": steps,
        "traj": traj if collect else [],
    }


def bc_pretrain(net, opt, env: StarRailEnv, n_episodes: int, epochs: int = 12,
                seed0: int = 1000, device: str = "cpu"):
    """行为克隆：用内置启发式动作监督预训练策略"""
    obs_l, act_l, mask_l = [], [], []
    for i in range(n_episodes):
        obs, _ = env.reset(seed=seed0 + i)
        done = False
        steps = 0
        while not done and steps < 400:
            steps += 1
            a = env.baseline_action()
            obs_l.append(obs)
            act_l.append(a)
            mask_l.append(env.legal_action_mask())
            obs, _, done, _, _ = env.step(a)
    O = torch.as_tensor(np.asarray(obs_l), dtype=torch.float32, device=device)
    A = torch.as_tensor(act_l, dtype=torch.long, device=device)
    M = torch.as_tensor(np.asarray(mask_l), dtype=torch.float32, device=device)
    n = len(act_l)
    for _ in range(epochs):
        perm = torch.randperm(n, device=device)
        for idx in perm.split(128):
            logits = net(O[idx]).masked_fill(M[idx] < 0.5, -1e9)
            loss = F.cross_entropy(logits, A[idx])
            opt.zero_grad()
            loss.backward()
            opt.step()
    return n


def evaluate(env: StarRailEnv, net, device, n: int = 10, seed0: int = 9000) -> Dict[str, Dict[str, float]]:
    out = {}
    for label, use_base in (("baseline", True), ("policy", False)):
        rs = [rollout(env, net, deterministic=True, device=device,
                      baseline=use_base, seed=seed0 + i) for i in range(n)]
        wins = [x for x in rs if x["win"] > 0]
        out[label] = {
            "damage": float(np.mean([x["damage"] for x in rs])),
            "cycles": float(np.mean([x["cycles"] for x in rs])),
            "win_cycles": float(np.mean([x["cycles"] for x in wins])) if wins else float(env.cycles),
            "win": float(np.mean([x["win"] for x in rs])),
            "reward": float(np.mean([x["reward"] for x in rs])),
        }
    return out


def discount(rewards: List[float], gamma: float) -> List[float]:
    out, g = [], 0.0
    for r in reversed(rewards):
        g = r + gamma * g
        out.append(g)
    return list(reversed(out))


def batch_update(net, opt, episodes, gamma, entropy_coef, device):
    """批量 REINFORCE：用整批回报的均值/标准差做优势标准化"""
    logps, ents, advantages = [], [], []
    all_returns = []
    for traj in episodes:
        G = discount([t[5] for t in traj], gamma)
        all_returns.extend(G)
        for t, g in zip(traj, G):
            logps.append(t[3])
            ents.append(t[4])
            advantages.append(g)
    if not logps:
        return 0.0
    adv = torch.as_tensor(advantages, dtype=torch.float32, device=device)
    adv = (adv - adv.mean()) / (adv.std() + 1e-6)
    loss = -(torch.stack(logps) * adv).mean() - entropy_coef * torch.stack(ents).mean()
    opt.zero_grad()
    loss.backward()
    nn.utils.clip_grad_norm_(net.parameters(), 1.0)
    opt.step()
    return float(loss.item())


def main():
    p = argparse.ArgumentParser(description="崩铁战斗策略 AI 训练")
    p.add_argument("--team", default="流萤, 忘归人, 阮·梅, 灵砂")
    p.add_argument("--enemy", default="标准靶子")
    p.add_argument("--cycles", type=float, default=10.0)
    p.add_argument("--hp", type=float, default=None)
    p.add_argument("--custom", default="")
    p.add_argument("--episodes", type=int, default=1200, help="RL 微调总局数")
    p.add_argument("--bc-episodes", type=int, default=40, help="行为克隆预热局数（0=跳过）")
    p.add_argument("--batch", type=int, default=16, help="每批更新局数")
    p.add_argument("--eval-every", type=int, default=200)
    p.add_argument("--eval-n", type=int, default=10)
    p.add_argument("--lr", type=float, default=3e-4)
    p.add_argument("--gamma", type=float, default=0.99)
    p.add_argument("--entropy", type=float, default=0.01)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--save", default="policy.pt")
    p.add_argument("--policy", default="")
    p.add_argument("--eval-only", action="store_true")
    p.add_argument("--bc-only", action="store_true", help="只做行为克隆，不跑RL微调")
    p.add_argument("--show-battle", action="store_true", help="用训练策略打一局并输出文本战报")
    args = p.parse_args()

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    random.seed(args.seed)
    device = "cpu"
    team = [x.strip() for x in args.team.replace("，", ",").split(",") if x.strip()]
    env = StarRailEnv(team=team, enemy=args.enemy, cycles=args.cycles,
                      hp=args.hp, custom=args.custom or None, verbosity="none")
    net = PolicyNet().to(device)
    if args.policy:
        net.load_state_dict(torch.load(args.policy, map_location=device))
    opt = torch.optim.Adam(net.parameters(), lr=args.lr)

    best = {"reward": -1e9}
    def print_eval(tag):
        ev = evaluate(env, net, device, n=args.eval_n)
        b, q = ev["baseline"], ev["policy"]
        mark = ""
        if args.save and q["reward"] > best["reward"]:
            best["reward"] = q["reward"]
            torch.save(net.state_dict(), args.save)
            mark = "  ★ 保存最优"
        print(f"{tag} 基线: 胜率{b['win']*100:3.0f}% 轮次{b['cycles']:.2f} 奖励{b['reward']:.2f} | "
              f"策略: 胜率{q['win']*100:3.0f}% 轮次{q['cycles']:.2f} 奖励{q['reward']:.2f}{mark}", flush=True)
        return ev

    if args.eval_only or args.show_battle:
        print_eval("评估")
        if args.show_battle:
            from sim import build_index, make_ally, make_enemy, norm, resolve_name, Battle, render_report
            idx_c = build_index(env.db_c)
            idx_e = build_index(env.db_e)
            allies = [make_ally(idx_c[norm(resolve_name(n, idx_c, "角色"))],
                                {"eidolon": 0, "level": 80}, None) for n in team]
            e = make_enemy(dict(idx_e[norm(resolve_name(args.enemy, idx_e, "敌人"))]),
                           {"cycles": args.cycles, "sp": 3, "seed": args.seed})
            b = Battle(allies, [e], {"cycles": args.cycles, "sp": 3, "seed": args.seed,
                                     "log": "brief", "policy": make_battle_policy(net, device)})
            b.run()
            print(render_report(b.summary(), b.allies, b.enemies,
                                {"cycles": args.cycles, "log": "brief", "seed": args.seed}))
        return

    print(f"场景：{args.team} VS {args.enemy} · {args.cycles} 轮")
    t0 = time.time()
    if args.bc_episodes:
        n = bc_pretrain(net, opt, env, args.bc_episodes, device=device)
        print(f"BC 预热完成：{n} 个决策样本，用时 {time.time()-t0:.1f}s", flush=True)
        print_eval("BC后")
    if args.bc_only:
        if args.save and best["reward"] <= -1e9:
            torch.save(net.state_dict(), args.save)
        return

    batch = max(1, args.batch)
    n_batches = max(1, args.episodes // batch)
    next_eval = args.eval_every
    for bi in range(1, n_batches + 1):
        eps = []
        for k in range(batch):
            ep_id = args.seed + 100000 + (bi - 1) * batch + k
            eps.append(rollout(env, net, deterministic=False, device=device,
                               seed=ep_id, collect=True))
        batch_update(net, opt, [e["traj"] for e in eps], args.gamma, args.entropy, device)
        done_ep = bi * batch
        if done_ep >= next_eval or bi == n_batches:
            next_eval = done_ep + args.eval_every
            print(f"[{done_ep:>5}/{args.episodes}] RL 用时 {time.time()-t0:5.1f}s | ", end="")
            print_eval("RL  ")
    if args.save:
        print(f"最优策略已保存到 {args.save}（评估奖励 {best['reward']:.2f}）")


if __name__ == "__main__":
    main()
