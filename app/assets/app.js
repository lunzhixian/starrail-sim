/* 崩铁战斗模拟器 · 图形化界面 + 手动战斗体验 */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const chars = Object.keys(window.SR_CHARACTERS || {})
    .filter(k => !k.startsWith('_'))
    .map(k => window.SR_CHARACTERS[k])
    .sort((a, b) => (b.rarity - a.rarity) || a.name.localeCompare(b.name, 'zh-CN'));
  const enemies = Object.keys(window.SR_ENEMIES || {}).map(k => window.SR_ENEMIES[k]);
  const RELICS = window.SR_RELICS || {};
  const SETS = RELICS.sets || {};
  const PRESETS = [
    { name: '超击破', team: ['流萤', '忘归人', '阮·梅', '灵砂'] },
    { name: '黄泉', team: ['黄泉', '椒丘', '佩拉', '加拉赫'] },
    { name: '希儿拉条', team: ['希儿', '布洛妮娅', '花火', '白露'] },
    { name: 'DoT', team: ['卡芙卡', '黑天鹅', '椒丘', '藿藿'] },
    { name: '大黑塔', team: ['大黑塔', '那刻夏', '缇宝', '灵砂'] },
    { name: '景元神君', team: ['景元', '停云', '阮·梅', '藿藿'] },
    { name: '追击', team: ['飞霄', '托帕&账账', '砂金', '知更鸟'] },
    { name: '记忆', team: ['阿格莱雅', '昔涟', '星期日', '风堇'] }
  ];
  const ELEM_COLOR = {
    '物理': '#d8b4a0', '火': '#ff7b54', '冰': '#7ad7f0', '雷': '#c792ff',
    '风': '#7ee0a8', '量子': '#9fa8ff', '虚数': '#e8c27a'
  };
  const SHORT = {'荡除蠹灾的铁骑':'铁骑','盗贼公国塔利亚':'塔利亚','停转的萨尔索图':'萨尔索图',
    '生命的翁瓦克':'翁瓦克','骇域漫游的信使':'信使','云无留迹的过客':'过客',
    '苍穹战线格拉默':'格拉默','无名浪客的遗痕':'浪客','多流形弦月':'弦月',
    '净庭教宗的圣骑士':'圣骑士','筑城者的贝洛伯格':'贝洛伯格','泛银河商业公司':'公司'};
  const shortName = n => SHORT[n] || (n || '').slice(0, 4);
  const col = el => ELEM_COLOR[el] || '#9fa8ff';

  let team = ['流萤', '忘归人', '阮·梅', '灵砂'];
  let relicOverrides = {};
  let customPanels = {};
  let activeSlot = 0, relicSlot = 0;
  let lastReport = '';
  let MB = null;   // 手动战斗状态

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmt(n) { return Math.round(n || 0).toLocaleString('en-US'); }
  function clampPct(v) { return Math.max(0, Math.min(100, Math.round(v * 1000) / 10)); }
  function findChar(name) {
    return window.SR_CHARACTERS[Object.keys(window.SR_CHARACTERS).find(k =>
      window.SRSim.norm(k) === window.SRSim.norm(name))] || {};
  }
  function elemDot(el) { return '<span class="dot" style="background:' + col(el) + '"></span>'; }

  function switchPage(p) {
    document.querySelectorAll('nav button').forEach(b => b.className = b.dataset.page === p ? 'on' : '');
    document.querySelectorAll('.page').forEach(s => s.className = 'page' + (s.id === 'page-' + p ? ' on' : ''));
    window.scrollTo(0, 0);
  }

  function renderSlots() {
    $('slots').innerHTML = team.map((name, i) => {
      const c = findChar(name);
      const rc = relicOverrides[name] || c.default_relics || {};
      const rtxt = (rc['2x2'] && rc['2x2'].length)
        ? rc['2x2'].map(shortName).join('2 + ') + '2 + ' + shortName(rc['2pc']) + '2'
        : (rc['4pc'] ? shortName(rc['4pc']) + '4 + ' + shortName(rc['2pc']) + '2' : (rc['2pc'] ? shortName(rc['2pc']) + '2' : ''));
      const vbadge = customPanels[name] ? ['自定义', 'var(--accent)'] : (c.verified
        ? (c.skill_verified ? ['已核实', 'var(--win)'] : ['配装核实', 'var(--win)']) : ['估算', 'var(--muted)']);
      return '<div class="slot" data-i="' + i + '">' +
        '<span class="idx">槽位 ' + (i + 1) + '</span>' +
        (name ? '<span class="del" data-del="' + i + '">×</span>' : '') +
        '<div class="nm">' + (name ? elemDot(c.element) : '') + esc(name || '＋ 点击选择') +
        (name ? '<span class="tag2" style="font-size:9px;padding:1px 4px;color:' + vbadge[1] + '">' + vbadge[0] + '</span>' : '') + '</div>' +
        '<div class="meta">' + esc(c.element || '') + ' / ' + esc(c.path || '') +
        (c.rarity ? ' · ' + c.rarity + '★' : '') + '</div>' +
        (rtxt ? '<div class="rel">' + esc(rtxt) + '</div>' : '') +
        (name ? '<span class="rbtn" data-rel="' + i + '">遗器</span>' : '') + '</div>';
    }).join('');
    document.querySelectorAll('.slot').forEach(el => {
      el.addEventListener('click', e => {
        if (e.target.dataset.del !== undefined) {
          const nm = team[Number(e.target.dataset.del)];
          team[Number(e.target.dataset.del)] = '';
          delete relicOverrides[nm];
          renderSlots(); return;
        }
        if (e.target.dataset.rel !== undefined) {
          relicSlot = Number(e.target.dataset.rel);
          openRelicPicker(); return;
        }
        activeSlot = Number(el.dataset.i);
        openPicker();
      });
    });
  }

  function renderPresets() {
    $('presets').innerHTML = PRESETS.map((p, i) =>
      '<div class="chip" data-p="' + i + '">' + esc(p.name) + '</div>').join('');
    document.querySelectorAll('[data-p]').forEach(el => {
      el.addEventListener('click', () => {
        team = PRESETS[Number(el.dataset.p)].team.slice();
        renderSlots(); $('err').textContent = '';
      });
    });
  }
  function renderEnemies() {
    $('enemy').innerHTML = enemies.map(e =>
      '<option value="' + esc(e.name) + '">' + esc(e.name) + '（HP ' + fmt(e.hp) + '）</option>').join('');
    $('enemy').value = '标准靶子';
  }
  function renderCharList(q) {
    const key = (q || '').trim().toLowerCase();
    const list = chars.filter(c => !key ||
      c.name.toLowerCase().indexOf(key) >= 0 ||
      (c.element || '').indexOf(key) >= 0 ||
      (c.path || '').indexOf(key) >= 0 ||
      (c.desc || '').indexOf(key) >= 0);
    $('charList').innerHTML = list.map(c =>
      '<div class="citem" data-n="' + esc(c.name) + '"><div>' +
      '<div class="cn">' + esc(c.name) + '</div>' +
      '<div class="cd">' + esc(c.desc || '').slice(0, 44) + '</div></div>' +
      '<span class="tag2">' + esc(c.rarity) + '★ ' + esc(c.element) + '·' + esc(c.path) + '</span></div>'
    ).join('') || '<div style="color:var(--muted);padding:16px;text-align:center">无匹配角色</div>';
    document.querySelectorAll('.citem').forEach(el => {
      el.addEventListener('click', () => {
        team[activeSlot] = el.dataset.n;
        renderSlots(); closePicker();
      });
    });
  }
  function openPicker() { $('picker').classList.add('show'); $('search').value = ''; renderCharList(''); $('search').focus(); }
  function closePicker() { $('picker').classList.remove('show'); }

  function openRelicPicker() {
    const nm = team[relicSlot];
    if (!nm) return;
    $('rpName').textContent = nm;
    const c = findChar(nm);
    const rc = relicOverrides[nm] || c.default_relics || {};
    const setOpts = (sel, list, val) => {
      $(sel).innerHTML = list.map(x => '<option value="' + esc(x) + '">' + esc(x || '（不启用 · 按 4 件套生效）') + '</option>').join('');
      if (val !== undefined && val !== null && list.indexOf(val) >= 0) $(sel).value = val;
    };
    const relList = Object.keys(SETS).filter(k => SETS[k].type === 'relic');
    const has2x2 = !!(rc['2x2'] && rc['2x2'].length);
    setOpts('rp4', relList, has2x2 ? rc['2x2'][0] : rc['4pc']);
    setOpts('rp2x', [''].concat(relList), has2x2 ? rc['2x2'][1] : '');
    setOpts('rp2', Object.keys(SETS).filter(k => SETS[k].type === 'planar'), rc['2pc']);
    const mo = RELICS.main_options || {};
    const main = rc.main || {};
    setOpts('rpm0', mo.body || [], main.body);
    setOpts('rpm1', mo.boots || [], main.boots);
    setOpts('rpm2', mo.orb || [], main.orb);
    setOpts('rpm3', mo.rope || [], main.rope);
    $('relicPicker').classList.add('show');
  }
  function closeRelicPicker() { $('relicPicker').classList.remove('show'); }

  function num(id) {
    const v = ($(id).value || '').trim();
    return v === '' ? null : Number(v);
  }
  function readCfg() {
    const names = team.filter(Boolean);
    if (!names.length) throw new Error('请至少选择 1 名角色');
    if (names.length > 4) throw new Error('队伍最多 4 人');
    const cfg = {
      team: names, enemy: $('enemy').value,
      hp: num('hp'), defense: num('def'), res: num('res'), toughness: num('tough'),
      weakness: ($('weak').value || '').split(/[,，]/).map(s => s.trim()).filter(Boolean),
      cycles: num('cycles') || 10, sp: num('sp'), seed: num('seed') || 42,
      log: $('log').value, eidolons: {}, relics: {}, custom: null, custom_panels: customPanels
    };
    for (const nm of names) cfg.relics[nm] = relicOverrides[nm] || findChar(nm).default_relics;
    (($('eidolons').value || '').split(/[,，]/)).forEach(part => {
      const kv = part.trim().split('=');
      if (kv.length === 2 && kv[0].trim()) cfg.eidolons[kv[0].trim()] = Number(kv[1]) || 0;
    });
    const ct = ($('custom').value || '').trim();
    if (ct) cfg.custom = JSON.parse(ct);
    return cfg;
  }

  function buildBattle(cfg) {
    const S = window.SRSim;
    let C = window.SR_CHARACTERS, E = window.SR_ENEMIES, L = window.SR_LIGHTCONES;
    if (cfg.custom) {
      C = S.deepMerge(C, cfg.custom.characters || {});
      E = S.deepMerge(E, cfg.custom.enemies || {});
      L = S.deepMerge(L, cfg.custom.lightcones || {});
    }
    if (cfg.custom_panels) {
      const patch = {};
      for (const nm of Object.keys(cfg.custom_panels)) patch[nm] = { custom_panel: cfg.custom_panels[nm] };
      C = S.deepMerge(C, patch);
    }
    const idxC = S.buildIndex(C), idxE = S.buildIndex(E), idxL = S.buildIndex(L);
    const names = cfg.team.map(n => S.resolveName(n, idxC, '角色'));
    const allies = names.map(n => {
      let lc = null;
      if (cfg.lightcones && cfg.lightcones[n]) lc = idxL[S.norm(S.resolveName(cfg.lightcones[n], idxL, '光锥'))];
      return S.makeAlly(idxC[S.norm(n)], {
        eidolon: (cfg.eidolons || {})[n] || 0, level: 80, lc,
        relics: (cfg.relics || {})[n] || null
      });
    });
    const ename = S.resolveName(cfg.enemy || '标准靶子', idxE, '敌人');
    const edata = Object.assign({}, idxE[S.norm(ename)]);
    if (cfg.hp !== null && cfg.hp !== undefined) edata.hp = Number(cfg.hp);
    if (cfg.defense !== null && cfg.defense !== undefined) edata.defense = Number(cfg.defense);
    if (cfg.toughness !== null && cfg.toughness !== undefined) edata.toughness = Number(cfg.toughness);
    if (cfg.weakness && cfg.weakness.length) edata.weakness = cfg.weakness.slice();
    const opts = { cycles: cfg.cycles || 10, sp: cfg.sp !== null && cfg.sp !== undefined ? cfg.sp : 3,
      seed: cfg.seed || 42, log: cfg.log || 'brief', roll_crit: false,
      enemy_res: (cfg.res !== null && cfg.res !== undefined) ? Number(cfg.res) : null };
    return new S.Battle(allies, [S.makeEnemy(edata, opts)], opts);
  }

  // ---------------- 手动战斗 ----------------
  function stopAuto() {
    if (MB && MB.timer) { clearInterval(MB.timer); MB.timer = null; }
    $('mAuto').textContent = '自动托管';
  }
  function startManual() {
    try {
      const cfg = readCfg();
      stopAuto();
      const battle = buildBattle(cfg);
      battle.setup();
      MB = { battle, cfg, current: battle.nextAllyDecision(), timer: null };
      switchPage('manual');
      renderManual();
    } catch (e) { $('err').textContent = '启动失败：' + e.message; switchPage('setup'); }
  }
  function manualStep(action) {
    if (!MB || !MB.current) return;
    MB.battle.stepAllyAction(MB.current, action);
    MB.current = MB.battle.nextAllyDecision();
    if (!MB.current) stopAuto();
    renderManual();
  }
  function renderManual() {
    if (!MB) { $('mLog').textContent = '点击「▶ 亲自体验」开始战斗'; return; }
    const b = MB.battle, u = MB.current;
    const cycle = Math.floor(b.clock / 150) + 1;
    $('mTop').innerHTML = '<div class="btop"><span>第 <b style="color:var(--accent)">' + cycle +
      '</b> 轮 · AV ' + b.clock.toFixed(1) + '</span><span class="spdots">战技点 ' +
      Array.from({length:7}, (_, i) => '<i class="' + (i < b.sp ? 'on' : '') + '"></i>').join('') +
      '</span><span>总伤 ' + fmt(b.total_damage) + '</span></div>';
    const e = b.enemies[0];
    if (e) {
      const weak = (e.data.weakness || []).concat(e.data.implanted || []);
      const ebuf = e.buffs.filter(x => x.active && x.kind !== 'dot').map(x => x.name);
      $('mEnemy').innerHTML = '<div class="enemybox ' + (e.broken ? 'broken' : '') + '">' +
        '<div class="ename"><span>' + esc(e.name) +
        (e.broken ? ' <span class="tag" style="color:var(--accent)">已击破</span>' : '') + '</span>' +
        '<span style="font-size:12px;color:var(--muted)">' + fmt(Math.max(0, e.hp)) + ' / ' + fmt(e.max_hp) + '</span></div>' +
        '<div class="hpbar"><div class="bar"><i style="width:' + clampPct(e.hp / e.max_hp) + '%"></i></div></div>' +
        '<div class="toughbar"><div class="bar"><i style="width:' + clampPct(e.toughness / Math.max(1, e.max_toughness)) + '%"></i></div></div>' +
        '<div class="mini" style="font-size:10px;color:var(--muted);margin-top:3px">韧性 ' +
        fmt(e.toughness) + ' / ' + fmt(e.max_toughness) + (ebuf.length ? ' · 负面：' + esc(ebuf.join('、')) : '') + '</div>' +
        '<div class="weak">弱点：' + weak.map(w => '<span class="' + (u && u.element === w ? 'hit' : '') +
          '">' + elemDot(w) + ' ' + esc(w) + '</span>').join('') + '</div></div>';
    }
    const order = b.allies.concat(b.enemies).filter(x => x.alive()).slice().sort((a, c) => a.av - c.av);
    $('mTimeline').innerHTML = order.map(x => {
      const wait = Math.max(0, x.av - b.clock);
      const prog = Math.round((1 - Math.min(1, wait / Math.max(1, x.avCost()))) * 100);
      const now = u && x === u;
      return '<div class="tlcol ' + (now ? 'now' : '') + '"><div>' + esc(x.name.slice(0, 4)) + '</div>' +
        '<div class="tlbar"><i style="height:' + Math.max(8, prog) + '%"></i></div></div>';
    }).join('');
    $('mUnits').innerHTML = b.allies.map(a => {
      const bfs = a.buffs.filter(x => x.active && x.kind === 'buff').map(x => x.name);
      const tag = a.enhanced_basic > 0 ? '强化普攻' : (a.ult_gate > 0 ? a.ult_gate_name + ' ' +
        Math.floor(a.charges[a.ult_gate_name] || 0) + '/' + a.ult_gate : '');
      return '<div class="ucard ' + (u && a === u ? 'now' : '') + (a.alive() ? '' : ' dead') + '">' +
        '<div class="un">' + elemDot(a.element) + esc(a.name) +
        (tag ? '<span class="tag">' + esc(tag) + '</span>' : '') + '</div>' +
        '<div class="mini"><span>HP</span><span>' + fmt(a.hp) + ' / ' + fmt(a.max_hp) + '</span></div>' +
        '<div class="bar"><i style="width:' + clampPct(a.hp / a.max_hp) + '%;background:linear-gradient(90deg,#57c991,#8ee0b5)"></i></div>' +
        '<div class="mini"><span>能量</span><span>' + fmt(a.energy) + ' / ' + fmt(a.energy_max) + '</span></div>' +
        '<div class="epbar bar"><i style="width:' + clampPct(a.energy / a.energy_max) + '%"></i></div>' +
        (bfs.length ? '<div class="mini"><span style="color:var(--accent)">' + esc(bfs.slice(0, 2).join('、')) + '</span></div>' : '') +
        '</div>';
    }).join('');
    if (!u) {
      $('mActs').innerHTML = '';
      renderManualResult();
    } else {
      $('mResult').style.display = 'none';
      const legal = b.legalActions(u);
      const sf = u.data.skill && u.data.skill.sp !== undefined ? u.data.skill.sp : -1;
      const cost = sf < 0 ? -sf : (sf > 0 ? '+' + sf : '0');
      const ultLabel = u.ult_gate > 0 ?
        (Math.floor(u.charges[u.ult_gate_name] || 0) + '/' + u.ult_gate + ' 层') :
        (fmt(u.energy) + '/' + fmt(u.energy_max));
      $('mActs').innerHTML =
        '<div class="act ' + (legal.indexOf('basic') < 0 ? 'dis' : '') + '" data-a="basic">' +
          '<div class="at">普攻</div><div class="ad">回 1 点 · +20 能量</div></div>' +
        '<div class="act ' + (legal.indexOf('skill') < 0 ? 'dis' : '') + '" data-a="skill">' +
          '<div class="at">' + (u.enhanced_basic > 0 ? '战技(锁定)' : '战技') + '</div>' +
          '<div class="ad">' + (cost === '0' ? '不耗点' : '耗 ' + cost + ' 点') + ' · +30 能量</div></div>' +
        '<div class="act ult ' + (legal.indexOf('ult') < 0 ? 'dis' : '') + '" data-a="ult">' +
          '<div class="at">终结技</div><div class="ad">' + ultLabel + '</div></div>';
      document.querySelectorAll('#mActs .act').forEach(el => {
        el.addEventListener('click', () => {
          if (el.className.indexOf('dis') >= 0 || !MB || !MB.current) return;
          manualStep(el.dataset.a);
        });
      });
    }
    const lines = b.logs.slice(-60);
    $('mLog').innerHTML = lines.map(l => {
      const cls = l.indexOf('★') >= 0 ? 'hi' : (l.indexOf('攻击') >= 0 ? 'bad' : '');
      return '<div class="' + cls + '">' + esc(l) + '</div>';
    }).join('') || '战斗开始';
    $('mLog').scrollTop = $('mLog').scrollHeight;
  }

  function renderManualResult() {
    const s = MB.battle.summary();
    const cl = s.result === '胜利' ? 'win' : (s.result === '失败' ? 'lose' : 'timeout');
    const word = { '胜利': '✔ 胜利', '失败': '✘ 队伍全灭', '超时': '⏱ 轮次耗尽' }[s.result];
    $('mResult').style.display = 'block';
    $('mResult').innerHTML = '<div class="banner ' + cl + '"><div class="big">' + word +
      '</div><div class="sub">用时 ' + s.cycles.toFixed(2) + ' 轮 · 总伤害 ' + fmt(s.total_damage) +
      ' · 每轮 DPS ' + fmt(s.dps_per_cycle) + '</div></div>' +
      '<div class="kpis"><div class="kpi"><div class="v">' + fmt(s.total_damage) +
      '</div><div class="k">总伤害</div></div><div class="kpi"><div class="v">' + s.break_events +
      '</div><div class="k">弱点击破</div></div><div class="kpi"><div class="v">' + s.ult_events +
      '</div><div class="k">终结技</div></div></div>' +
      '<div class="row"><button class="btn2" id="mAgain">再来一局</button>' +
      '<button class="btn2" id="mToResult">查看完整战报</button></div>';
    $('mAgain').addEventListener('click', startManual);
    $('mToResult').addEventListener('click', () => {
      const rep = window.SRSim.renderReport(s, MB.battle.allies, MB.battle.enemies, MB.cfg);
      renderAutoResult(s, s.logs, MB.cfg, rep);
      switchPage('result');
    });
  }

  // ---------------- 一键模拟与图表 ----------------
  function runAuto() {
    $('err').textContent = '';
    try {
      const cfg = readCfg();
      const out = window.SRSim.simulate(cfg);
      renderAutoResult(out.summary, out.summary.logs, cfg, out.render());
      switchPage('result');
    } catch (e) { $('err').textContent = '模拟失败：' + e.message; switchPage('setup'); }
  }
  function renderAutoResult(r, logs, cfg, report) {
    lastReport = report || '';
    $('resCard').style.display = 'block';
    const status = r.result === '胜利' ? 'win' : (r.result === '失败' ? 'lose' : 'timeout');
    const word = { '胜利': '✔ 胜利', '失败': '✘ 队伍全灭', '超时': '⏱ 轮次耗尽' }[r.result] || r.result;
    $('banner').className = 'banner ' + status;
    $('banner').innerHTML = '<div class="big">' + word + '</div><div class="sub">' +
      '用时 ' + r.cycles.toFixed(2) + ' 轮（AV ' + r.av.toFixed(1) + '） · 敌人 ' + esc(cfg.enemy) + '</div>';
    $('kpis').innerHTML = [
      ['总伤害', fmt(r.total_damage)], ['每轮 DPS', fmt(r.dps_per_cycle)],
      ['弱点击破', r.break_events + ' 次'], ['终结技', r.ult_events + ' 次'],
      ['战技点耗/回', r.sp_spent + ' / ' + r.sp_gained], ['敌方状态', r.enemies_remaining.length ? '未清除' : '已清场']
    ].map(x => '<div class="kpi"><div class="v">' + x[1] + '</div><div class="k">' + x[0] + '</div></div>').join('');

    $('dmgChart').innerHTML = Object.keys(r.characters).map(name => {
      const c = r.characters[name], ch = findChar(name);
      return '<div style="margin-bottom:7px"><div style="display:flex;justify-content:space-between;font-size:11px">' +
        '<span>' + elemDot(ch.element) + ' ' + esc(name) + '</span>' +
        '<span>' + fmt(c.total) + ' <b style="color:var(--accent)">' + c.share.toFixed(1) + '%</b></span></div>' +
        '<div class="bar"><i style="width:' + clampPct(c.total / Math.max(1, r.total_damage)) +
        '%;background:' + col(ch.element) + '"></i></div></div>';
    }).join('');

    const axisW = 640, maxAV = Math.max(150, r.av);
    const yByName = {};
    Object.keys(r.characters).forEach((n, i) => { yByName[n] = 26 + i * 24; });
    const pts = [];
    for (const line of (logs || [])) {
      const m = /^\[C\d+ AV\s+([\d.]+)\]\s+([^\s]+)\s+使用/.exec(line);
      if (m && yByName[m[2]] !== undefined) pts.push([Number(m[1]), m[2]]);
    }
    let svg = '<svg viewBox="0 0 ' + axisW + ' ' + (30 + Object.keys(yByName).length * 24) +
      '" style="width:100%;background:#10141d;border:1px solid var(--line);border-radius:8px">';
    for (let c = 0; c <= Math.ceil(maxAV / 150); c++) {
      const x = 46 + (c * 150 / maxAV) * (axisW - 60);
      svg += '<line x1="' + x + '" y1="14" x2="' + x + '" y2="' +
        (24 + Object.keys(yByName).length * 24) + '" stroke="#2d3649" stroke-width="1"/>' +
        '<text x="' + (x + 2) + '" y="11" fill="#96a3bc" font-size="9">C' + (c + 1) + '</text>';
    }
    for (const name of Object.keys(yByName)) {
      svg += '<text x="4" y="' + (yByName[name] + 3) + '" fill="#cfd8ea" font-size="10">' +
        esc(name.slice(0, 4)) + '</text>';
    }
    for (const [av, name] of pts) {
      const x = 46 + (av / maxAV) * (axisW - 60);
      svg += '<circle cx="' + x.toFixed(1) + '" cy="' + yByName[name] + '" r="4" fill="' +
        col(findChar(name).element) + '" opacity="0.9"/>';
    }
    svg += '</svg>';
    $('avChart').innerHTML = svg;

    let html = '<table><tr><th>角色</th><th>总伤害</th><th>占比</th><th>行动</th><th>战技</th><th>普攻</th><th>终结</th><th>追击</th></tr>';
    for (const name of Object.keys(r.characters)) {
      const c = r.characters[name];
      html += '<tr><td>' + esc(name) + '</td><td>' + fmt(c.total) + '</td><td>' + c.share.toFixed(1) + '%</td>' +
        '<td>' + c.actions + '</td><td>' + c.skill + '</td><td>' + c.basic + '</td>' +
        '<td>' + c.ult + '</td><td>' + c.follow_up + '</td></tr>';
    }
    html += '</table><div class="label" style="margin-top:10px">伤害来源拆分</div>';
    for (const name of Object.keys(r.characters)) {
      const c = r.characters[name];
      const parts = Object.keys(c.by_source).slice(0, 6).map(k =>
        esc(k) + ' ' + fmt(c.by_source[k]) + '(' + Math.round(c.by_source[k] / Math.max(1, c.total) * 100) + '%)');
      if (parts.length) html += '<div style="font-size:11px;color:var(--muted);padding:3px 0"><b style="color:var(--fg)">' +
        esc(name) + '</b>：' + parts.join('　') + '</div>';
    }
    $('paneSum').innerHTML = html;
    $('paneSyn').innerHTML = (r.synergy || []).length ? r.synergy.map(x =>
      '<div class="syn"><b>◆ ' + esc(x.name) +
      (x.share !== null && x.share !== undefined ? '　<span style="color:var(--accent2)">伤害占比 ' + x.share + '%</span>' : '') +
      '</b><div class="d">参与：' + esc(x.members.join(' / ')) + '</div><div class="d">' + esc(x.detail) + '</div></div>').join('')
      : '<div style="color:var(--muted);padding:10px">该阵容未识别到成体系的机制联动。</div>';
    $('logText').textContent = (logs || []).length ? logs.join('\n') : '（当前设置为不输出日志）';
    $('rawText').textContent = lastReport;
  }
  function switchTab(which) {
    ['Sum', 'Syn', 'Log', 'Raw'].forEach(k => {
      $('tab' + k).className = 'tab' + (k === which ? ' on' : '');
      $('pane' + k).style.display = k === which ? 'block' : 'none';
    });
  }

  // 事件绑定
  document.querySelectorAll('nav button').forEach(b => b.addEventListener('click', () => switchPage(b.dataset.page)));
  $('goManualBtn').addEventListener('click', startManual);
  $('runBtn').addEventListener('click', runAuto);
  $('mRestart').addEventListener('click', startManual);
  $('mBack').addEventListener('click', () => { stopAuto(); switchPage('setup'); });
  $('mAuto').addEventListener('click', () => {
    if (!MB || !MB.current) { startManual(); return; }
    if (MB.timer) { stopAuto(); return; }
    $('mAuto').textContent = '暂停托管';
    MB.timer = setInterval(() => {
      if (!MB || !MB.current) { stopAuto(); return; }
      manualStep(MB.battle.defaultAction(MB.current));
    }, 320);
  });
  $('copyBtn').addEventListener('click', () => {
    if (!lastReport) return;
    const ta = document.createElement('textarea');
    ta.value = lastReport; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); $('copyBtn').textContent = '已复制'; }
    catch (e) { $('copyBtn').textContent = '复制失败'; }
    document.body.removeChild(ta);
    setTimeout(() => { $('copyBtn').textContent = '复制战报'; }, 1500);
  });
  ['Sum', 'Syn', 'Log', 'Raw'].forEach(k => $('tab' + k).addEventListener('click', () => switchTab(k)));
  $('closePicker').addEventListener('click', closePicker);
  $('search').addEventListener('input', e => renderCharList(e.target.value));
  $('picker').addEventListener('click', e => { if (e.target.id === 'picker') closePicker(); });
  $('closeRelic').addEventListener('click', closeRelicPicker);
  $('relicPicker').addEventListener('click', e => { if (e.target.id === 'relicPicker') closeRelicPicker(); });
  $('rpReset').addEventListener('click', () => { delete relicOverrides[team[relicSlot]]; closeRelicPicker(); renderSlots(); });
  $('rpSave').addEventListener('click', () => {
    const main = { body: $('rpm0').value, boots: $('rpm1').value, orb: $('rpm2').value, rope: $('rpm3').value };
    const second = $('rp2x').value;
    relicOverrides[team[relicSlot]] = second
      ? { '4pc': '', '2x2': [$('rp4').value, second], '2pc': $('rp2').value, main: main }
      : { '4pc': $('rp4').value, '2pc': $('rp2').value, main: main };
    closeRelicPicker(); renderSlots();
  });

  // ---------------- 面板编辑器 ----------------
  const PANEL_FIELDS = ['hp','atk','def','spd','cr','cd','be','err','emax',
    'bmul','smul','umul','bt','st','ut','be1','se','uc'];
  function pval(id) {
    const v = ($(id).value || '').trim();
    return v === '' ? null : Number(v);
  }
  function panelChar() { return $('ppChar').value || team.find(Boolean) || ''; }
  function loadPanelForm() {
    const nm = panelChar();
    if (!nm) return;
    const c = findChar(nm);
    const cp = customPanels[nm];
    $('ppEnable').checked = !!cp;
    const bg = c.build_guide || {};
    const gtxt = bg.version ? '<br>攻略：' + esc(bg.version) + (bg.build ? ' · ' + esc(bg.build) : '') +
        ' · ' + esc(bg.plan || '') + (bg.cone ? '<br>推荐光锥：' + esc(String(bg.cone).slice(0, 120)) : '') : '';
    $('ppStatus').innerHTML = c.verified
      ? '<span style="color:var(--win)">✔ ' + (c.skill_verified ? '已核实（技能 + 配装）' : '配装已核实（技能为估算）') +
        '</span><br>配装来源：' + esc(c.source_url || '') +
        (c.skill_source_url ? '<br>技能来源：' + esc(c.skill_source_url) : '') +
        (c.base_source_url ? '<br>白板来源：' + esc(c.base_source_url) : '') + gtxt +
        '<br>' + esc(c.data_note || '')
      : '<span style="color:var(--warn)">△ 参考近似</span> · 配装沿用默认（攻略未收录），可自行填写游戏内真实面板覆盖' +
        '<br>' + esc((c.data_note || '').slice(0, 160));
    let src = cp;
    if (!src) {
      const u = window.SRSim.makeAlly(JSON.parse(JSON.stringify(c)),
        { eidolon: 0, level: 80, relics: relicOverrides[nm] || c.default_relics });
      src = {
        hp: Math.round(u.max_hp), atk: Math.round(u.atk), def: Math.round(u.defense),
        spd: Math.round(u.spd * 10) / 10,
        cr: Math.round(u.crit_rate * 1000) / 10, cd: Math.round(u.crit_dmg * 1000) / 10,
        be: Math.round(u.break_eff * 1000) / 10, err: Math.round(u.err * 1000) / 10,
        emax: u.energy_max,
        bmul: Math.round((c.basic.mul || 1) * 1000) / 10,
        smul: Math.round((c.skill.mul || 1) * 1000) / 10,
        umul: Math.round((c.ult.mul || 1) * 1000) / 10,
        bt: c.basic.tough, st: c.skill.tough, ut: c.ult.tough,
        be1: c.basic.energy, se: c.skill.energy, uc: u.energy_max
      };
    }
    for (const k of PANEL_FIELDS) $('p_' + k).value = (src && src[k] !== undefined && src[k] !== null) ? src[k] : '';
  }
  function openPanelPicker() {
    const names = team.filter(Boolean);
    if (!names.length) { $('err').textContent = '请先选择角色'; return; }
    $('ppChar').innerHTML = names.map(n => {
      const cc = findChar(n);
      return '<option value="' + esc(n) + '">' + esc(n) +
        (cc.skill_verified ? '（已核实）' : (cc.verified ? '（配装核实）' : '（估算）')) + '</option>';
    }).join('');
    loadPanelForm();
    $('panelPicker').classList.add('show');
  }
  function closePanelPicker() { $('panelPicker').classList.remove('show'); }
  $('openPanelBtn').addEventListener('click', openPanelPicker);
  $('closePanel').addEventListener('click', closePanelPicker);
  $('panelPicker').addEventListener('click', e => { if (e.target.id === 'panelPicker') closePanelPicker(); });
  $('ppChar').addEventListener('change', loadPanelForm);
  $('ppLoad').addEventListener('click', loadPanelForm);
  $('ppClear').addEventListener('click', () => { delete customPanels[panelChar()]; loadPanelForm(); renderSlots(); });
  $('ppSave').addEventListener('click', () => {
    const nm = panelChar();
    const get = k => pval('p_' + k);
    const cp = {
      hp: get('hp'), atk: get('atk'), def: get('def'), spd: get('spd'),
      crit_rate: get('cr') !== null ? get('cr') / 100 : null,
      crit_dmg: get('cd') !== null ? get('cd') / 100 : null,
      break_eff: get('be') !== null ? get('be') / 100 : null,
      err: get('err') !== null ? get('err') / 100 : null,
      energy_max: get('emax'),
      basic: {}, skill: {}, ult: {}
    };
    if (get('bmul') !== null) cp.basic.mul = get('bmul') / 100;
    if (get('smul') !== null) cp.skill.mul = get('smul') / 100;
    if (get('umul') !== null) cp.ult.mul = get('umul') / 100;
    if (get('bt') !== null) cp.basic.tough = get('bt');
    if (get('st') !== null) cp.skill.tough = get('st');
    if (get('ut') !== null) cp.ult.tough = get('ut');
    if (get('be1') !== null) cp.basic.energy = get('be1');
    if (get('se') !== null) cp.skill.energy = get('se');
    if (get('uc') !== null) cp.energy_max = get('uc');
    customPanels[nm] = cp;
    closePanelPicker(); renderSlots();
  });

  function renderSrcInfo() {
    const all = chars.length;
    const built = chars.filter(c => c.verified);
    const skilled = chars.filter(c => c.skill_verified);
    const rest = all - built.length;
    $('srcInfo').innerHTML =
      '<b style="color:var(--win)">配装与面板已核实 ' + built.length + ' / ' + all + ' 名</b>：80 级白板与行迹来自 BWIKI 角色页；' +
      '默认遗器（外圈/内圈、主词条、副词条）与毕业面板来自法拉拉《星穹铁道角色养成推荐》' +
      '（<span style="color:var(--accent2);word-break:break-all">https://b23.tv/00ZYLZd</span>）。<br>' +
      '<b style="color:var(--win)">技能数据已核实 ' + skilled.length + ' / ' + all + ' 名</b>：' +
      skilled.map(c => '<span style="color:var(--accent2)">' + esc(c.name) + '</span>').join('、') +
      '（技能倍率与机制来自 BWIKI 角色页，其余 ' + (all - skilled.length) + ' 名技能数值仍为参数化估算）。<br>' +
      (rest ? '<span style="color:var(--warn)">攻略未收录配装 ' + rest + ' 名</span>：' +
        esc(chars.filter(c => !c.verified).map(c => c.name).join('、')) + '，沿用默认推荐（白板仍按 BWIKI 核实）。<br>' : '') +
      '可在「面板编辑」中查看每名角色的攻略来源与推荐光锥，也可自行填写面板与技能倍率覆盖。';
  }

  // ---------------- 并行批量模拟（Web Worker 多线程） ----------------
  let batchState = null;

  function pickSummary(s) {
    const chars = {};
    const src = (s && s.characters) || {};
    Object.keys(src).forEach(k => {
      const c = src[k] || {};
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

  function autoJobs() {
    const cores = Number(navigator.hardwareConcurrency) || 4;
    return Math.max(1, Math.min(8, cores));
  }

  function renderBatch(state, elapsed, cancelled) {
    const idxs = [];
    for (let i = 0; i < state.total; i++) if (state.results[i]) idxs.push(i);
    const sec = Math.max(elapsed, 0.001);
    $('bBar').style.width = (state.total ? state.done / state.total * 100 : 0) + '%';
    $('bProgTxt').textContent = (cancelled ? '已停止：完成 ' : '完成：') + state.done + ' / ' + state.total +
      ' 场' + (state.fail ? '（失败 ' + state.fail + ' 场）' : '') +
      ' · 用时 ' + sec.toFixed(2) + ' s · ' + (state.done / sec).toFixed(0) + ' 场/秒 · ' +
      (state.fallback ? '主线程顺序（回退）' : (state.usedWorkers || state.jobs) + ' 线程');
    if (state.firstError) $('bErr').textContent = '部分任务失败：' + state.firstError;
    if (!idxs.length) {
      $('bResCard').style.display = 'none';
      $('bRunsCard').style.display = 'none';
      return;
    }
    const rs = idxs.map(i => state.results[i]);
    const n = rs.length;
    const sum = fn => rs.reduce((a, r) => a + (fn(r) || 0), 0);
    const avgDmg = sum(r => r.total_damage) / n;
    const dmgMax = Math.max.apply(null, rs.map(r => r.total_damage || 0));
    const dmgMin = Math.min.apply(null, rs.map(r => r.total_damage || 0));
    const avgCycles = sum(r => r.cycles) / n;
    const avgDps = sum(r => r.dps_per_cycle) / n;
    const wins = rs.filter(r => r.result === '胜利').length;
    const loses = rs.filter(r => r.result === '失败').length;
    const timeouts = rs.filter(r => r.result === '超时').length;

    let html = '<div class="kpis">' + [
      ['胜率', (wins / n * 100).toFixed(1) + '%'],
      ['平均总伤', fmt(avgDmg)],
      ['最高总伤', fmt(dmgMax)],
      ['最低总伤', fmt(dmgMin)],
      ['平均轮次', avgCycles.toFixed(2)],
      ['平均 DPS', fmt(avgDps)]
    ].map(x => '<div class="kpi"><div class="v">' + x[1] + '</div><div class="k">' + x[0] + '</div></div>').join('') +
      '</div><div style="font-size:11px;color:var(--muted);margin:0 0 8px">胜利 ' + wins + ' 场 · 全灭 ' + loses +
      ' 场 · 超时 ' + timeouts + ' 场 · 平均弱点击破 ' + (sum(r => r.break_events) / n).toFixed(2) +
      ' 次 · 平均终结技 ' + (sum(r => r.ult_events) / n).toFixed(2) + ' 次</div>';

    const names = Object.keys(rs[0].characters || {});
    const avgByChar = {};
    names.forEach(nm => {
      avgByChar[nm] = rs.reduce((a, r) => a + (((r.characters || {})[nm] || {}).total || 0), 0) / n;
    });
    names.sort((a, b) => avgByChar[b] - avgByChar[a]);
    html += '<label class="label">角色平均伤害（' + n + ' 场）</label>';
    names.forEach(nm => {
      const c = findChar(nm);
      const share = avgDmg > 0 ? avgByChar[nm] / avgDmg * 100 : 0;
      html += '<div style="margin-bottom:7px"><div style="display:flex;justify-content:space-between;font-size:11px">' +
        '<span>' + elemDot(c.element) + ' ' + esc(nm) + '</span><span>' + fmt(avgByChar[nm]) +
        ' <b style="color:var(--accent)">' + share.toFixed(1) + '%</b></span></div>' +
        '<div class="bar"><i style="width:' + clampPct(share) + '%;background:' + col(c.element) + '"></i></div></div>';
    });
    $('bRes').innerHTML = html;

    const rows = idxs.map(i => ({ i, r: state.results[i] }))
      .sort((a, b) => (b.r.total_damage || 0) - (a.r.total_damage || 0)).slice(0, 20);
    let rt = '<table><tr><th>#</th><th>种子</th><th>结果</th><th>轮次</th><th>总伤害</th></tr>';
    rows.forEach(x => {
      rt += '<tr><td>' + (x.i + 1) + '</td><td>' + (state.seedBase + x.i) + '</td><td>' + esc(x.r.result) +
        '</td><td>' + (x.r.cycles || 0).toFixed(2) + '</td><td>' + fmt(x.r.total_damage) + '</td></tr>';
    });
    rt += '</table>';
    $('bRuns').innerHTML = rt;
    $('bResCard').style.display = 'block';
    $('bRunsCard').style.display = 'block';
  }

  function startBatch() {
    if (batchState && batchState.running) return;
    $('bErr').textContent = '';
    let cfg, total, jobs;
    try {
      cfg = readCfg();
      total = Math.floor(Number($('bN').value));
      if (!isFinite(total) || total < 1) throw new Error('模拟场数需为 >= 1 的整数');
      if (total > 5000) throw new Error('单次最多 5000 场，请分批运行');
      const jv = String($('bJobs').value || '').trim();
      jobs = jv === '' ? autoJobs() : Math.floor(Number(jv));
      if (!isFinite(jobs) || jobs < 1) throw new Error('线程数需为 >= 1 的整数');
      jobs = Math.max(1, Math.min(16, jobs, total));
    } catch (e) {
      $('bErr').textContent = '启动失败：' + e.message;
      return;
    }
    const crit = $('bCrit').checked;
    const seedBase = Number(cfg.seed) || 42;
    const taskCfg = i => Object.assign({}, cfg, { seed: seedBase + i, log: 'none', roll_crit: crit });
    const token = { cancelled: false };
    const state = batchState = {
      token, total, done: 0, ok: 0, fail: 0, results: new Array(total),
      t0: performance.now(), seedBase, jobs, workers: [], running: true,
      finished: false, fallback: false, firstError: ''
    };
    $('bRun').disabled = true;
    $('bStop').disabled = false;
    $('bResCard').style.display = 'none';
    $('bRunsCard').style.display = 'none';
    $('bProg').style.display = 'block';
    $('bBar').style.width = '0%';
    $('bProgTxt').textContent = '准备中… 0 / ' + total + ' 场';
    switchPage('batch');

    const queue = [];
    for (let i = 0; i < total; i++) queue.push(i);

    const progress = () => {
      if (!state.running) return;
      const sec = (performance.now() - state.t0) / 1000;
      $('bBar').style.width = (state.done / total * 100) + '%';
      $('bProgTxt').textContent = '已完成 ' + state.done + ' / ' + total + ' 场（' +
        Math.floor(state.done / total * 100) + '%） · ' + (state.usedWorkers || jobs) + ' 线程 · ' +
        sec.toFixed(2) + ' s';
    };
    const finish = () => {
      if (state.finished) return;
      state.finished = true;
      state.running = false;
      const elapsed = (performance.now() - state.t0) / 1000;
      state.workers.forEach(w => { try { w.terminate(); } catch (e) {} });
      state.workers = [];
      $('bRun').disabled = false;
      $('bStop').disabled = true;
      renderBatch(state, elapsed, token.cancelled);
    };
    state.finish = finish;

    const record = (i, msg) => {
      if (!state.running || state.results[i] !== undefined) return;
      state.done++;
      if (msg && msg.ok) { state.results[i] = msg.summary; state.ok++; }
      else {
        state.results[i] = null; state.fail++;
        if (!state.firstError) state.firstError = (msg && msg.error) || '未知错误';
      }
      progress();
      if (state.done >= total) finish();
    };

    // 无 Web Worker 环境（例如桌面浏览器直接打开 file://）时回退主线程分片执行
    let localIdx = 0;
    const localNext = () => {
      if (!state.running) return;
      if (localIdx >= total) { finish(); return; }
      const i = localIdx++;
      try {
        const out = window.SRSim.simulate(taskCfg(i));
        record(i, { ok: true, summary: pickSummary(out.summary) });
      } catch (e) { record(i, { ok: false, error: String((e && e.message) || e) }); }
      if (state.running && localIdx < total) setTimeout(localNext, 0);
      else if (state.running) finish();
    };
    const fallback = reason => {
      if (state.fallback || state.finished) return;
      state.fallback = true;
      state.workers.forEach(w => { try { w.terminate(); } catch (e) {} });
      state.workers = [];
      $('bProgTxt').textContent = 'Web Worker 不可用（' + reason + '），回退主线程顺序执行…';
      setTimeout(localNext, 0);
    };

    const dispatch = w => {
      if (token.cancelled || !state.running || !queue.length) return;
      const i = queue.shift();
      w._task = i;
      try { w.postMessage({ type: 'run', id: i, cfg: taskCfg(i) }); }
      catch (e) {
        w._task = null;
        record(i, { ok: false, error: String((e && e.message) || e) });
        dispatch(w);
      }
    };
    const spawn = () => {
      let w;
      try { w = new Worker('worker.js'); }
      catch (e) { return { error: String((e && e.message) || e) }; }
      w.onmessage = ev => {
        if (!state.running) return;
        const m = ev.data || {};
        w._task = null;
        record(m.id, m);
        if (state.running && queue.length) dispatch(w);
      };
      w.onerror = ev => {
        if (!state.running) return;
        const why = (ev && ev.message) || 'Worker 脚本加载失败';
        if (w._task !== null && w._task !== undefined) { queue.unshift(w._task); w._task = null; }
        try { w.terminate(); } catch (e2) {}
        state.workers = state.workers.filter(x => x !== w);
        if (state.done === 0) { fallback(why); return; }
        state.respawn = (state.respawn || 0) + 1;
        if (state.respawn > 16) { fallback('Worker 反复出错'); return; }
        if (queue.length) {
          const r = spawn();
          if (r && !r.error) { state.workers.push(r); dispatch(r); }
          else fallback((r && r.error) || 'Web Worker 不可用');
        } else if (state.done >= total) finish();
      };
      return w;
    };

    const created = [];
    for (let k = 0; k < jobs; k++) {
      const w = spawn();
      if (!w || w.error) {
        if (k === 0) fallback((w && w.error) || 'Web Worker 不可用');
        break;
      }
      created.push(w);
    }
    if (!created.length) return;
    state.workers = created;
    state.usedWorkers = created.length;
    created.forEach(w => dispatch(w));
  }

  renderSlots(); renderPresets(); renderEnemies(); renderSrcInfo();
  $('bRun').addEventListener('click', startBatch);
  $('bStop').addEventListener('click', () => {
    if (!batchState || !batchState.running) return;
    batchState.token.cancelled = true;
    batchState.finish();
  });
  window.__SR_APP__ = {
    run: runAuto, startManual, manualStep, switchPage, stopAuto, startBatch,
    getTeam: () => team, setTeam: t => { team = t.slice(); renderSlots(); },
    getReport: () => lastReport, getBattle: () => MB && MB.battle,
    getCustomPanels: () => customPanels, openPanelPicker,
    getBatch: () => batchState
  };
})();
