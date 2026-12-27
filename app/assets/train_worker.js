/* 崩铁战斗模拟器 · 策略训练采样 Worker
 * 每个 Web Worker 是一个独立计算线程：加载数据与引擎后，按给定权重并行跑若干局并回传轨迹。
 * 消息：
 *   { type:'job', jobId, mode:'bc'|'rl'|'eval_base'|'eval_policy', cfg, weights, seeds:[...], epsilon }
 * 返回：
 *   { jobId, ok:true, episodes:[...] } 或 { jobId, ok:false, error }
 */
self.window = self;
importScripts('data.js', 'engine.js', 'rl.js');

self.onmessage = function (ev) {
  var msg = ev.data || {};
  if (msg.type !== 'job') return;
  try {
    var R = self.SRRL;
    var env = R.makeEnv(msg.cfg);
    var w = msg.weights ? Float64Array.from(msg.weights) : null;
    var eps = Number(msg.epsilon) || 0;
    var out = [];
    for (var i = 0; i < msg.seeds.length; i++) {
      var seed = msg.seeds[i];
      if (msg.mode === 'bc') {
        out.push(R.rollout(env, null, { seed: seed, baseline: true, coverage: true, epsilon: eps, collect: true }));
      } else if (msg.mode === 'rl') {
        out.push(R.rollout(env, w, { seed: seed, deterministic: false, epsilon: eps, collect: true }));
      } else if (msg.mode === 'eval_base') {
        out.push(R.rollout(env, null, { seed: seed, baseline: true, deterministic: true, collect: false }));
      } else {
        out.push(R.rollout(env, w, { seed: seed, deterministic: true, collect: false }));
      }
    }
    self.postMessage({ jobId: msg.jobId, ok: true, episodes: out });
  } catch (e) {
    self.postMessage({ jobId: msg.jobId, ok: false, error: String((e && e.message) || e) });
  }
};
