/* 崩铁战斗模拟器 · 并行批量模拟 Worker（每个 Web Worker 是一个独立计算线程） */
self.window = self;
importScripts('data.js', 'engine.js');

function pickSummary(s) {
  var chars = {};
  var src = (s && s.characters) || {};
  Object.keys(src).forEach(function (k) {
    var c = src[k] || {};
    chars[k] = { total: c.total || 0, share: c.share || 0 };
  });
  return {
    result: s.result, cycles: s.cycles, av: s.av,
    total_damage: s.total_damage, dps_per_cycle: s.dps_per_cycle,
    break_events: s.break_events, ult_events: s.ult_events,
    sp_spent: s.sp_spent, sp_gained: s.sp_gained,
    enemies_left: (s.enemies_remaining || []).length,
    characters: chars
  };
}

self.onmessage = function (ev) {
  var msg = ev.data || {};
  if (msg.type !== 'run') return;
  try {
    var cfg = msg.cfg || {};
    cfg.log = 'none';
    var out = self.SRSim.simulate(cfg);
    self.postMessage({ id: msg.id, ok: true, summary: pickSummary(out.summary) });
  } catch (e) {
    self.postMessage({ id: msg.id, ok: false, error: String((e && e.message) || e) });
  }
};
