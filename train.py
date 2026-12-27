#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
崩铁战斗策略 AI 训练脚本
训练流程：行为克隆（BC）模仿内置启发式 → 批量 REINFORCE 微调（可带精英轨迹回放）
          → 精英搜索（进化策略，在历史最佳策略附近扰动挑选更高伤害的策略）。
默认目标为「伤害优先」（最大化总伤害），也可用 --objective speed 切回速杀。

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


def select_action(net, obs, mask, device, deterministic=False, epsilon=0.0, rng=None):
    logits = logits_masked(net, obs, mask, device)
    probs = F.softmax(logits, dim=-1)
    mask_np = (np.asarray(mask) > 0.5)
    legal = np.flatnonzero(mask_np)
    if deterministic:
        a = int(torch.argmax(probs, dim=-1).item())
    else:
        if rng is None:
            rng = np.random.default_rng()
        # 以 epsilon 概率随机变招（覆盖探索），否则按当前策略分布采样
        if epsilon > 0 and len(legal) > 0 and rng.random() < epsilon:
            a = int(legal[int(rng.integers(len(legal)))])
        else:
            p = probs.detach().cpu().numpy().astype(np.float64)
            p = np.where(mask_np, p, 0.0)
            s = p.sum()
            if s <= 0:
                a = int(legal[0]) if len(legal) else 0
            else:
                a = int(rng.choice(len(p), p=p / s))
    # ε-greedy 行为策略：(1-ε)π + ε·均匀（仅合法动作）；对其求梯度可保证探索样本不偏离策略梯度
    if epsilon > 0 and len(legal) > 0:
        m_t = torch.as_tensor(mask_np.astype(np.float32), dtype=torch.float32, device=device)
        peff = (1.0 - epsilon) * probs + (epsilon / len(legal)) * m_t
        logp = torch.log(peff[a] + 1e-12)
    else:
        logp = torch.log(probs[a] + 1e-12)
    ent = -(probs * torch.log(probs + 1e-12)).sum()
    return a, logp, ent


def rollout(env: StarRailEnv, net=None, deterministic=False, device="cpu",
            baseline=False, seed=None, collect=False, epsilon=0.0,
            rng=None) -> Dict[str, float]:
    """跑完整一局；collect=True 时收集轨迹用于策略梯度"""
    obs, _ = env.reset(seed=seed)
    if rng is None:
        rng = np.random.default_rng(seed if seed is not None else None)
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
            a, logp, ent = select_action(net, obs, mask, device, deterministic,
                                         epsilon=epsilon, rng=rng)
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


def bc_pretrain(net, env: StarRailEnv, n_episodes: int, epochs: int = 100,
                seed0: int = 1000, device: str = "cpu", epsilon: float = 0.0,
                lr: float = 3e-3, anchor_episodes: int = 2):
    """行为克隆：用内置启发式动作监督预训练策略。
    epsilon > 0 时带覆盖探索：按概率执行随机合法动作，但监督标签仍是基线动作，
    让多局采样覆盖不同状态，而不是反复跑同一条确定性轨迹。
    同时加入基线确定性轨迹作为锚点样本，并在锚点一致率达标后提前结束，
    保证 BC 结束时策略能精确复现内置启发式（再在此基础上搜索更高伤害）。"""
    cov_o, cov_a, cov_m = [], [], []
    for i in range(n_episodes):
        obs, _ = env.reset(seed=seed0 + i)
        ep_rng = np.random.default_rng(seed0 + i)
        done = False
        steps = 0
        while not done and steps < 400:
            steps += 1
            a = env.baseline_action()
            mask = env.legal_action_mask()
            cov_o.append(obs); cov_a.append(a); cov_m.append(mask)
            a_exec = a
            if epsilon > 0 and ep_rng.random() < epsilon:
                legal = np.flatnonzero(mask > 0.5)
                if len(legal) > 1:
                    a_exec = int(legal[ep_rng.integers(len(legal))])
            obs, _, done, _, _ = env.step(a_exec)
    anc_o, anc_a, anc_m = [], [], []
    for j in range(max(0, anchor_episodes)):
        obs, _ = env.reset(seed=seed0 + 500 + j)
        done = False
        steps = 0
        while not done and steps < 400:
            steps += 1
            a = env.baseline_action()
            mask = env.legal_action_mask()
            anc_o.append(obs); anc_a.append(a); anc_m.append(mask)
            obs, _, done, _, _ = env.step(a)
    # 锚点样本重复 3 次：确保基线确定性路径上的动作被牢牢拟合
    obs_l = cov_o + anc_o * 3
    act_l = cov_a + anc_a * 3
    mask_l = cov_m + anc_m * 3
    O = torch.as_tensor(np.asarray(obs_l), dtype=torch.float32, device=device)
    A = torch.as_tensor(act_l, dtype=torch.long, device=device)
    M = torch.as_tensor(np.asarray(mask_l), dtype=torch.float32, device=device)
    n = len(act_l)
    if n == 0:
        return 0, 0
    opt_bc = torch.optim.Adam(net.parameters(), lr=lr)
    has_anchor = len(anc_a) > 0
    if has_anchor:
        Oa = torch.as_tensor(np.asarray(anc_o), dtype=torch.float32, device=device)
        Aa = torch.as_tensor(anc_a, dtype=torch.long, device=device)
        Ma = torch.as_tensor(np.asarray(anc_m), dtype=torch.float32, device=device)
    epochs_done = 0
    for ep in range(epochs):
        perm = torch.randperm(n, device=device)
        for idx in perm.split(128):
            logits = net(O[idx]).masked_fill(M[idx] < 0.5, -1e9)
            loss = F.cross_entropy(logits, A[idx])
            opt_bc.zero_grad()
            loss.backward()
            opt_bc.step()
        epochs_done = ep + 1
        if has_anchor and ep >= 8:
            with torch.no_grad():
                la = net(Oa).masked_fill(Ma < 0.5, -1e9)
                acc = float((la.argmax(dim=-1) == Aa).float().mean().item())
            if acc >= 0.999:
                break
    return n, epochs_done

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


def elite_update(net, opt, elite, device):
    """自模仿精英回放：对历史高回报轨迹中排名靠前的一半动作做一次监督学习（CE）。"""
    if not elite:
        return
    top = elite[:max(1, (len(elite) + 1) // 2)]
    obs_l, mask_l, act_l = [], [], []
    for _, traj in top:
        for t in traj:
            obs_l.append(t[0]); mask_l.append(t[1]); act_l.append(t[2])
    if not act_l:
        return
    O = torch.as_tensor(np.asarray(obs_l), dtype=torch.float32, device=device)
    M = torch.as_tensor(np.asarray(mask_l), dtype=torch.float32, device=device)
    A = torch.as_tensor(act_l, dtype=torch.long, device=device)
    logits = net(O).masked_fill(M < 0.5, -1e9)
    loss = F.cross_entropy(logits, A)
    opt.zero_grad()
    loss.backward()
    nn.utils.clip_grad_norm_(net.parameters(), 1.0)
    opt.step()


def policy_score(env, net, device, seeds):
    """确定性策略在给定种子上的平均奖励/总伤/胜率（不跑基线，用于精英搜索）。"""
    rs = [rollout(env, net, deterministic=True, device=device, seed=s) for s in seeds]
    n = max(1, len(rs))
    return (sum(x["reward"] for x in rs) / n,
            sum(x["damage"] for x in rs) / n,
            sum(x["win"] for x in rs) / n)


def es_phase(net, env, device, args, best, save_best):
    """精英搜索（进化策略）：在历史最佳策略附近做高斯扰动，只保留评估分数更高的候选。"""
    iters = max(0, args.es_iters)
    if iters <= 0:
        return
    pop = max(1, args.es_pop)
    seeds = [9000 + i for i in range(max(1, args.es_eval_n))]
    if best.get("state") is not None:
        net.load_state_dict(best["state"])
    rng = np.random.default_rng(args.seed + 999)
    sigma = max(1e-4, args.es_sigma)
    best_state = {k: v.detach().clone() for k, v in net.state_dict().items()}
    best_r, best_d, best_w = policy_score(env, net, device, seeds)
    print(f"精英搜索：初始 奖励{best_r:.3f} 总伤{best_d:.0f} 胜率{best_w*100:.0f}%", flush=True)
    for it in range(1, iters + 1):
        improved = False
        for _ in range(pop):
            cand = {}
            with torch.no_grad():
                for name, p in best_state.items():
                    noise = torch.tensor(rng.normal(0.0, sigma, size=tuple(p.shape)),
                                          dtype=p.dtype, device=p.device)
                    cand[name] = p + noise
            net.load_state_dict(cand)
            r, d, w = policy_score(env, net, device, seeds)
            if r > best_r + 1e-9:
                best_r, best_d, best_w = r, d, w
                best_state = {k: v.detach().clone() for k, v in cand.items()}
                improved = True
        net.load_state_dict(best_state)
        if not improved:
            sigma = max(0.005, sigma * 0.85)
        print(f"[精英 {it}/{iters}] 最佳 奖励{best_r:.3f} 总伤{best_d:.0f} 胜率{best_w*100:.0f}% 扰动{sigma:.3f}",
              flush=True)
    net.load_state_dict(best_state)


def main():
    p = argparse.ArgumentParser(description="崩铁战斗策略 AI 训练")
    p.add_argument("--team", default="流萤, 忘归人, 阮·梅, 灵砂")
    p.add_argument("--enemy", default="标准靶子")
    p.add_argument("--cycles", type=float, default=10.0)
    p.add_argument("--objective", choices=["damage", "speed"], default="damage",
                   help="训练目标：damage=最大化总伤害（默认），speed=速杀通关")
    p.add_argument("--hp", type=float, default=None)
    p.add_argument("--custom", default="")
    p.add_argument("--episodes", type=int, default=1200, help="RL 微调总局数")
    p.add_argument("--bc-episodes", type=int, default=40, help="行为克隆预热局数（0=跳过）")
    p.add_argument("--batch", type=int, default=16, help="每批更新局数")
    p.add_argument("--eval-every", type=int, default=200)
    p.add_argument("--eval-n", type=int, default=10)
    p.add_argument("--lr", type=float, default=3e-4, help="RL 阶段学习率")
    p.add_argument("--bc-lr", type=float, default=3e-3, help="BC 预热学习率")
    p.add_argument("--elite-k", type=int, default=8, help="精英轨迹回放缓冲大小（0=关闭）")
    p.add_argument("--es-iters", type=int, default=10, help="精英搜索轮数（0=跳过）")
    p.add_argument("--es-pop", type=int, default=4, help="每轮精英搜索候选数")
    p.add_argument("--es-eval-n", type=int, default=8, help="精英候选评估局数")
    p.add_argument("--es-sigma", type=float, default=0.05, help="精英搜索权重扰动强度")
    p.add_argument("--gamma", type=float, default=0.99)
    p.add_argument("--entropy", type=float, default=0.01)
    p.add_argument("--explore", type=float, default=0.3,
                   help="训练时每步随机变招的探索率（0=纯策略采样；BC 与 RL 均生效）")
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
                      hp=args.hp, custom=args.custom or None, verbosity="none",
                      objective=args.objective)
    net = PolicyNet().to(device)
    if args.policy:
        net.load_state_dict(torch.load(args.policy, map_location=device))
    opt = torch.optim.Adam(net.parameters(), lr=args.lr)

    best = {"reward": -1e9, "state": None}
    def save_best():
        best["state"] = {k: v.detach().clone() for k, v in net.state_dict().items()}
        if args.save:
            torch.save(best["state"], args.save)

    def print_eval(tag):
        ev = evaluate(env, net, device, n=args.eval_n)
        b, q = ev["baseline"], ev["policy"]
        mark = ""
        if q["reward"] > best["reward"]:
            best["reward"] = q["reward"]
            save_best()
            mark = "  ★ 保存最优"
        dp = (q["damage"] / b["damage"] - 1) * 100 if b["damage"] > 0 else 0.0
        print(f"{tag} 基线: 胜率{b['win']*100:3.0f}% 轮次{b['cycles']:.2f} 总伤{b['damage']:.0f} 奖励{b['reward']:.2f} | "
              f"策略: 胜率{q['win']*100:3.0f}% 轮次{q['cycles']:.2f} 总伤{q['damage']:.0f} 奖励{q['reward']:.2f} "
              f"(总伤{dp:+.1f}%){mark}", flush=True)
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

    print(f"场景：{args.team} VS {args.enemy} · {args.cycles} 轮 · 探索率 {args.explore:g} · 目标 {args.objective}")
    t0 = time.time()
    if args.bc_episodes:
        n, ep_used = bc_pretrain(net, env, args.bc_episodes, device=device,
                                 epsilon=max(0.0, min(1.0, args.explore)),
                                 lr=args.bc_lr)
        print(f"BC 预热完成：{n} 个决策样本，{ep_used} 轮，用时 {time.time()-t0:.1f}s", flush=True)
        opt = torch.optim.Adam(net.parameters(), lr=args.lr)
        print_eval("BC后")
    if args.bc_only:
        if args.save and best["reward"] <= -1e9:
            torch.save(net.state_dict(), args.save)
        return

    batch = max(1, args.batch)
    n_batches = max(1, args.episodes // batch)
    next_eval = args.eval_every
    elite = []
    for bi in range(1, n_batches + 1):
        eps = []
        for k in range(batch):
            ep_id = args.seed + 100000 + (bi - 1) * batch + k
            eps.append(rollout(env, net, deterministic=False, device=device,
                               seed=ep_id, collect=True, epsilon=args.explore))
        batch_update(net, opt, [e["traj"] for e in eps], args.gamma, args.entropy, device)
        if args.elite_k > 0:
            for e in eps:
                elite.append((e["reward"], e["traj"]))
            elite.sort(key=lambda x: x[0], reverse=True)
            del elite[args.elite_k:]
            elite_update(net, opt, elite, device)
        done_ep = bi * batch
        if done_ep >= next_eval or bi == n_batches:
            next_eval = done_ep + args.eval_every
            print(f"[{done_ep:>5}/{args.episodes}] RL 用时 {time.time()-t0:5.1f}s | ", end="")
            print_eval("RL  ")
    if args.es_iters > 0:
        es_phase(net, env, device, args, best, save_best)
        print_eval("精英后")
    if args.save:
        if best["state"] is not None:
            torch.save(best["state"], args.save)
        else:
            torch.save(net.state_dict(), args.save)
        print(f"最优策略已保存到 {args.save}（评估奖励 {best['reward']:.2f}，用时 {time.time()-t0:.1f}s）")


if __name__ == "__main__":
    main()
