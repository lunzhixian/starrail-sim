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

  // ---------------- 策略训练（强化学习：BC 行为克隆 + REINFORCE） ----------------
  const RL_ACTIONS = ['basic', 'skill', 'ult'];
  const RL_KEY_MODELS = 'srsim.train.models.v1';
  const RL_KEY_DRAFT = 'srsim.train.draft.v1';
  const TR = { state: null, pool: null, delArm: '', delTimer: null };

  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function autoTrainJobs() {
    const cores = Number(navigator.hardwareConcurrency) || 4;
    return Math.max(1, Math.min(4, cores - 1));
  }
  function yield0() { return new Promise(res => setTimeout(res, 0)); }
  function loadModels() {
    try {
      const raw = localStorage.getItem(RL_KEY_MODELS);
      const o = raw ? JSON.parse(raw) : {};
      return (o && typeof o === 'object') ? o : {};
    } catch (e) { return {}; }
  }
  function saveModels(models) {
    try { localStorage.setItem(RL_KEY_MODELS, JSON.stringify(models)); return true; }
    catch (e) {
      $('tErr').textContent = '保存失败：本地存储空间不足或不可用（' + ((e && e.message) || e) + '）';
      return false;
    }
  }
  function removeDraft() {
    try { localStorage.removeItem(RL_KEY_DRAFT); } catch (e) {}
    TR.draft = null;
    renderDraft();
  }
  function loadDraft() {
    try {
      const raw = localStorage.getItem(RL_KEY_DRAFT);
      TR.draft = raw ? JSON.parse(raw) : null;
    } catch (e) { TR.draft = null; }
    renderDraft();
  }

  // ---- 采样线程池：每个 Worker 独立加载引擎与数据，主线程汇总轨迹并更新网络 ----
  function makePool(n) {
    const slots = [];
    for (let i = 0; i < n; i++) {
      try {
        const w = new Worker('train_worker.js');
        slots.push({ w, dead: false });
      } catch (e) { break; }
    }
    let seq = 1;
    function postOne(slot, payload) {
      return new Promise((resolve, reject) => {
        const id = seq++;
        const onMsg = ev => {
          const m = ev.data || {};
          if (m.jobId !== id) return;
          cleanup();
          if (m.ok) resolve(m.episodes); else reject(new Error(m.error || '采样失败'));
        };
        const onErr = ev => {
          cleanup();
          slot.dead = true;
          try { slot.w.terminate(); } catch (e2) {}
          reject(new Error((ev && ev.message) || 'Worker 出错'));
        };
        function cleanup() {
          slot.w.removeEventListener('message', onMsg);
          slot.w.removeEventListener('error', onErr);
        }
        slot.w.addEventListener('message', onMsg);
        slot.w.addEventListener('error', onErr);
        slot.w.postMessage(Object.assign({ type: 'job', jobId: id }, payload));
      });
    }
    const pool = {
      size: n,
      slots: slots,
      alive() { return slots.filter(s => !s.dead); },
      dispose() { slots.forEach(s => { try { s.w.terminate(); } catch (e) {} }); slots.length = 0; },
      async runJob(weights, cfg, seeds, mode, opt) {
        const epsilon = opt && opt.epsilon !== undefined ? Number(opt.epsilon) || 0 : 0;
        const live = slots.filter(s => !s.dead);
        if (!live.length) return runInline(weights, cfg, seeds, mode, epsilon);
        const nchunk = Math.max(1, Math.min(live.length, seeds.length));
        const chunks = [];
        for (let i = 0; i < nchunk; i++) chunks.push([]);
        for (let i = 0; i < seeds.length; i++) chunks[i % nchunk].push(seeds[i]);
        const results = await Promise.all(chunks.map(async (chunk, idx) => {
          if (!chunk.length) return [];
          try {
            return await postOne(live[idx], { weights: weights || null, cfg: cfg, seeds: chunk, mode: mode, epsilon: epsilon });
          } catch (e) {
            // 某个 Worker 异常时由主线程兜底，保证训练/评估不中断
            return runInline(weights, cfg, chunk, mode, epsilon);
          }
        }));
        return [].concat.apply([], results);
      }
    };
    return pool;
  }

  function runInline(weights, cfg, seeds, mode, epsilon) {
    const R = window.SRRL;
    if (!R) throw new Error('rl.js 未加载');
    const env = R.makeEnv(cfg);
    const w = weights ? Float64Array.from(weights) : null;
    const eps = Number(epsilon) || 0;
    const out = [];
    for (let i = 0; i < seeds.length; i++) {
      const seed = seeds[i];
      if (mode === 'bc') out.push(R.rollout(env, null, { seed: seed, baseline: true, coverage: true, epsilon: eps, collect: true }));
      else if (mode === 'rl') out.push(R.rollout(env, w, { seed: seed, deterministic: false, epsilon: eps, collect: true }));
      else if (mode === 'eval_base') out.push(R.rollout(env, null, { seed: seed, baseline: true, deterministic: true, collect: false }));
      else out.push(R.rollout(env, w, { seed: seed, deterministic: true, collect: false }));
    }
    return Promise.resolve(out);
  }

  function ensurePool() {
    let n;
    const raw = String($('tJobs').value || '').trim();
    if (raw === '') n = autoTrainJobs();
    else {
      n = Math.floor(Number(raw));
      if (!isFinite(n) || n < 1) throw new Error('线程数需为 >= 1 的整数');
      n = Math.min(8, n);
    }
    if (TR.pool && TR.pool.size === n) return TR.pool;
    // 训练进行中不重建线程池（避免打断正在采样的 Worker）
    if (TR.pool && TR.state && TR.state.running) return TR.pool;
    if (TR.pool) TR.pool.dispose();
    TR.pool = makePool(n);
    return TR.pool;
  }

  // ---- 训练状态与检查点 ----
  function packArr(arr) { return Array.from(arr, v => Number(v.toPrecision(9))); }
  function newTrainState(cfg, hyper) {
    const R = window.SRRL;
    return {
      cfg: cfg, hyper: hyper,
      weights: R.initWeights(hyper.seed),
      adam: { m: new Float64Array(R.NPARAM), v: new Float64Array(R.NPARAM), t: 0 },
      grad: new Float64Array(R.NPARAM),
      scratch: R.makeScratch(),
      bcDone: false, bcPct: 0, bcSamples: 0,
      episodesDone: 0, nextEval: hyper.evalEvery || 100,
      history: [], lastEval: null, lastBatch: null,
      bestWeights: null, bestEval: null,
      esDone: 0, esBestScore: -1e9, esSigma: hyper.esSigma !== undefined ? hyper.esSigma : 0.05,
      elite: [],
      phase: 'idle', running: false, paused: false, stop: false, loaded: false,
      waiters: [], elapsed: 0, t0: 0, sessionStart: 0, threads: 0,
      createdAt: Date.now(), name: ''
    };
  }
  function stateFromCheckpoint(ck) {
    const R = window.SRRL;
    if (!ck || !ck.weights || !ck.cfg) throw new Error('模型数据不完整');
    if (ck.weights.length !== R.NPARAM) throw new Error('模型权重维度不符（需要 ' + R.NPARAM + ' 个参数）');
    const hyper = Object.assign({
      episodes: 600, bcEpisodes: 40, batch: 16, evalEvery: 100, evalN: 10,
      lr: 0.0003, entropy: 0.01, explore: 0.3, objective: 'damage', gamma: 0.99, seed: 42,
      esIters: 10, esPop: 4, esEvalN: 8, esSigma: 0.05, eliteK: 8
    }, ck.hyper || {});
    if (!hyper.objective) hyper.objective = (ck.cfg && ck.cfg.objective) || 'damage';
    if (ck.cfg.seed !== undefined && ck.hyper === undefined) hyper.seed = Number(ck.cfg.seed) || 42;
    const state = newTrainState(JSON.parse(JSON.stringify(ck.cfg)), hyper);
    state.cfg.objective = hyper.objective === 'speed' ? 'speed' : 'damage';
    state.weights = Float64Array.from(ck.weights);
    const ad = ck.adam || {};
    if (ad.m && ad.v && ad.m.length === R.NPARAM && ad.v.length === R.NPARAM) {
      state.adam = { m: Float64Array.from(ad.m), v: Float64Array.from(ad.v), t: Number(ad.t) || 0 };
    }
    const pg = ck.progress || {};
    state.bcDone = !!pg.bcDone;
    state.episodesDone = Number(pg.episodesDone) || 0;
    state.esDone = Number(pg.esDone) || 0;
    if (!state.bcDone) {
      // BC 预热未完成：从初始权重重新预热（预热很快）
      state.weights = R.initWeights(hyper.seed);
      state.adam = { m: new Float64Array(R.NPARAM), v: new Float64Array(R.NPARAM), t: 0 };
      state.episodesDone = 0;
      state.esDone = 0;
    }
    state.history = Array.isArray(ck.history) ? ck.history.slice(-60) : [];
    state.lastEval = ck.lastEval || null;
    if (Array.isArray(ck.bestWeights) && ck.bestWeights.length === R.NPARAM) {
      state.bestWeights = Float64Array.from(ck.bestWeights);
    } else {
      state.bestWeights = Float64Array.from(state.weights);
    }
    state.bestEval = ck.bestEval || state.lastEval || null;
    state.esBestScore = ck.esBestScore !== undefined && ck.esBestScore !== null ? Number(ck.esBestScore) : -1e9;
    state.esSigma = ck.esSigma !== undefined && ck.esSigma !== null ? Number(ck.esSigma) : (hyper.esSigma || 0.05);
    state.nextEval = state.episodesDone + (hyper.evalEvery || 100);
    state.loaded = true;
    state.name = ck.name || '';
    state.createdAt = ck.createdAt || Date.now();
    return state;
  }
  function makeCheckpoint(state) {
    return {
      v: 1,
      name: state.name || '',
      createdAt: state.createdAt || Date.now(),
      savedAt: Date.now(),
      cfg: state.cfg,
      hyper: state.hyper,
      progress: { bcDone: !!state.bcDone, episodesDone: state.episodesDone || 0, esDone: state.esDone || 0 },
      weights: packArr(state.weights),
      bestWeights: packArr(state.bestWeights || state.weights),
      bestEval: state.bestEval || null,
      esBestScore: state.esBestScore,
      esSigma: state.esSigma,
      adam: { m: packArr(state.adam.m), v: packArr(state.adam.v), t: state.adam.t },
      lastEval: state.lastEval || null,
      history: (state.history || []).slice(-60)
    };
  }
  function saveDraft(state) {
    try {
      localStorage.setItem(RL_KEY_DRAFT, JSON.stringify(makeCheckpoint(state)));
      TR.draft = null;
      try { TR.draft = JSON.parse(localStorage.getItem(RL_KEY_DRAFT) || 'null'); } catch (e2) {}
    } catch (e) {}
  }

  function stopClock(state) {
    if (state.t0) { state.elapsed += performance.now() - state.t0; state.t0 = 0; }
  }
  function activeMs(state) {
    return state.elapsed + (state.t0 ? performance.now() - state.t0 : 0);
  }
  function pauseGate(state) {
    if (!state.paused || state.stop) return Promise.resolve();
    return new Promise(res => state.waiters.push(res));
  }
  function wakeTrain(state) {
    const ws = state.waiters;
    state.waiters = [];
    ws.forEach(f => f());
  }
  function threadsText(state) {
    const alive = TR.pool ? TR.pool.alive().length : 0;
    return alive > 0 ? alive + ' 线程' : '主线程';
  }

  // ---- 训练超参 ----
  function readTrainHyper() {
    const intv = (id, name, min, max) => {
      const v = Math.floor(Number($(id).value));
      if (!isFinite(v) || v < min || v > max) throw new Error(name + ' 需为 ' + min + '–' + max + ' 的整数');
      return v;
    };
    const numv = (id, name, min, max) => {
      const v = Number($(id).value);
      if (!isFinite(v) || v < min || v > max) throw new Error(name + ' 需在 ' + min + '–' + max + ' 之间');
      return v;
    };
    return {
      episodes: intv('tN', '训练局数', 1, 100000),
      bcEpisodes: intv('tBC', '预热局数', 0, 2000),
      batch: intv('tBatch', '批大小', 1, 256),
      evalEvery: intv('tEvalEvery', '评估间隔', 1, 100000),
      evalN: intv('tEvalN', '评估局数', 1, 100),
      lr: numv('tLR', '学习率', 0.000001, 1),
      entropy: numv('tEnt', '熵系数', 0, 1),
      explore: numv('tExplore', '每局探索率', 0, 1),
      objective: ($('tObjective').value === 'speed' ? 'speed' : 'damage'),
      esIters: intv('tESIters', '精英搜索轮数', 0, 200),
      esPop: intv('tESPop', '精英候选数', 1, 32),
      esEvalN: intv('tESEvalN', '精英评估局数', 1, 100),
      esSigma: numv('tESSigma', '精英扰动强度', 0.0001, 2),
      eliteK: 8
    };
  }
  function fillTrainForm(hyper) {
    $('tN').value = hyper.episodes || 600;
    $('tBC').value = hyper.bcEpisodes !== undefined ? hyper.bcEpisodes : 40;
    $('tBatch').value = hyper.batch || 16;
    $('tEvalEvery').value = hyper.evalEvery || 100;
    $('tEvalN').value = hyper.evalN || 10;
    $('tLR').value = hyper.lr || 0.0003;
    $('tEnt').value = hyper.entropy !== undefined ? hyper.entropy : 0.01;
    $('tExplore').value = hyper.explore !== undefined ? hyper.explore : 0.3;
    $('tObjective').value = hyper.objective === 'speed' ? 'speed' : 'damage';
    $('tESIters').value = hyper.esIters !== undefined ? hyper.esIters : 10;
    $('tESPop').value = hyper.esPop || 4;
    $('tESEvalN').value = hyper.esEvalN || 8;
    $('tESSigma').value = hyper.esSigma !== undefined ? hyper.esSigma : 0.05;
  }
  function updateTrainButtons() {
    const st = TR.state;
    const running = !!(st && st.running);
    const paused = running && st.paused;
    $('tStart').disabled = running;
    $('tPause').disabled = !running || paused;
    $('tResume').disabled = !(paused || (st && !running && st.loaded));
    $('tStop').disabled = !running;
    $('tSave').disabled = !st || (running && !st.bcDone);
  }

  function renderTrainProgress(state, note) {
    if (!state) return;
    $('tProg').style.display = 'block';
    const H = state.hyper || {};
    const total = Math.max(1, H.episodes || 1);
    const sec = activeMs(state) / 1000;
    let pct, text;
    if (state.phase === 'bc' && !state.bcDone) {
      pct = Math.min(9, (state.bcPct || 0) * 9);
      text = (note || 'BC 预热') + ' · 样本 ' + (state.bcSamples || 0) + ' · ' + threadsText(state) + ' · 用时 ' + sec.toFixed(2) + ' s';
    } else if (state.phase === 'es') {
      const tgt = Math.max(1, H.esIters || 1);
      pct = 90 + 10 * Math.min(1, (state.esDone || 0) / tgt);
      text = (note || '精英搜索') + ' ' + (state.esDone || 0) + ' / ' + tgt + ' 轮 · 当前最佳' +
        (state.bestEval && state.bestEval.policy ? ' 平均总伤 ' + fmt(state.bestEval.policy.damage) + ' / 奖励 ' + Number(state.bestEval.policy.reward).toFixed(3) : '') +
        ' · ' + threadsText(state) + ' · 用时 ' + sec.toFixed(2) + ' s';
    } else {
      pct = 9 + 81 * Math.min(1, (state.episodesDone || 0) / total);
      const done = Math.max(0, state.episodesDone - (state.sessionStart || 0));
      const sp = sec > 0.05 ? (done / sec).toFixed(0) : '0';
      text = (note || '') + ' ' + (state.episodesDone || 0) + ' / ' + total + ' 局 · 批 ' + (H.batch || 16) + ' · ' +
        threadsText(state) + ' · 用时 ' + sec.toFixed(2) + ' s · ' + sp + ' 局/秒';
      if (state.lastBatch) {
        text += ' · 近批奖励 ' + state.lastBatch.reward.toFixed(2) + ' · 胜率 ' + (state.lastBatch.win * 100).toFixed(0) + '%';
        if (state.lastBatch.distinct !== undefined) {
          text += ' · 手法 ' + state.lastBatch.distinct + '/' + state.lastBatch.total + ' 种';
        }
      }
    }
    const prefix = state.paused ? '已暂停 · ' : (state.phase === 'done' ? '训练完成 · ' : (state.phase === 'stopped' ? '已停止 · ' : ''));
    $('tBar').style.width = pct.toFixed(1) + '%';
    $('tProgTxt').textContent = prefix + text;
  }

  function renderEvalCard(ev, title, history) {
    $('tEvalCard').style.display = 'block';
    if (title) $('tEvalTitle').textContent = title;
    const b = ev.baseline, p = ev.policy;
    const cell = (v, k) => '<div class="evc"><span>' + k + '</span><b>' + v + '</b></div>';
    $('tEval').innerHTML =
      '<div style="font-size:11px;color:var(--muted)">基线（内置启发式）</div>' +
      '<div class="evrow">' + cell((b.win * 100).toFixed(0) + '%', '胜率') + cell(b.cycles.toFixed(2), '平均轮次') +
      cell(b.win_cycles.toFixed(2), '通关轮次') + cell(fmt(b.damage), '平均总伤') + cell(b.reward.toFixed(2), '平均奖励') + '</div>' +
      '<div style="font-size:11px;color:var(--accent);margin-top:7px">训练策略（确定性）</div>' +
      '<div class="evrow">' + cell((p.win * 100).toFixed(0) + '%', '胜率') + cell(p.cycles.toFixed(2), '平均轮次') +
      cell(p.win_cycles.toFixed(2), '通关轮次') + cell(fmt(p.damage), '平均总伤') + cell(p.reward.toFixed(2), '平均奖励') + '</div>' +
      (function () {
        const dp = b.damage > 0 ? (p.damage / b.damage - 1) * 100 : 0;
        const rp = b.reward !== 0 ? (p.reward - b.reward) : 0;
        return '<div style="font-size:11px;margin-top:6px;color:' + (dp >= 0 ? '#8ee0b5' : '#ff9b9b') + '">相对基线：平均总伤 ' +
          (dp >= 0 ? '+' : '') + dp.toFixed(1) + '% · 平均奖励 ' + (rp >= 0 ? '+' : '') + rp.toFixed(3) + '</div>';
      })();
    const hist = history || [];
    if (hist.length) {
      let h = '<label class="label">评估历史</label><table><tr><th>阶段</th><th>局数</th><th>策略奖励</th><th>基线奖励</th><th>胜率</th><th>轮次</th></tr>';
      for (const r of hist.slice(-8).reverse()) {
        h += '<tr><td>' + esc(r.tag) + '</td><td>' + r.ep + '</td><td>' + Number(r.policy.reward).toFixed(2) + '</td><td>' +
          Number(r.baseline.reward).toFixed(2) + '</td><td>' + (Number(r.policy.win) * 100).toFixed(0) + '%</td><td>' +
          Number(r.policy.cycles).toFixed(2) + '</td></tr>';
      }
      h += '</table>';
      $('tHist').innerHTML = h;
    } else $('tHist').innerHTML = '';
  }

  function aggregateEval(base, pol, cfg) {
    const agg = eps => {
      const n = Math.max(1, eps.length);
      const mean = fn => eps.reduce((a, e) => a + fn(e), 0) / n;
      const wins = eps.filter(e => e.win > 0);
      return {
        win: mean(e => e.win),
        cycles: mean(e => e.cycles),
        win_cycles: wins.length ? wins.reduce((a, e) => a + e.cycles, 0) / wins.length : (Number(cfg.cycles) || 10),
        damage: mean(e => e.damage),
        reward: mean(e => e.reward)
      };
    };
    return { baseline: agg(base), policy: agg(pol) };
  }

  async function evalPhase(state, tag) {
    const n = Math.max(1, state.hyper.evalN || 10);
    const seeds = [];
    for (let i = 0; i < n; i++) seeds.push(9000 + i);
    const base = await TR.pool.runJob(null, state.cfg, seeds, 'eval_base');
    const pol = await TR.pool.runJob(state.weights, state.cfg, seeds, 'eval_policy');
    const ev = aggregateEval(base, pol, state.cfg);
    state.lastEval = ev;
    const bestRew = state.bestEval && state.bestEval.policy ? Number(state.bestEval.policy.reward) : -1e9;
    if (Number(ev.policy.reward) > bestRew + 1e-12) {
      state.bestEval = { baseline: ev.baseline, policy: ev.policy };
      state.bestWeights = Float64Array.from(state.weights);
    }
    state.history.push({ tag: tag, ep: state.episodesDone, baseline: ev.baseline, policy: ev.policy });
    if (state.history.length > 200) state.history.splice(0, state.history.length - 200);
    renderEvalCard(ev, '最近评估（' + tag + ' · ' + state.episodesDone + ' 局）', state.history);
    return ev;
  }

  // ---- 行为克隆预热 ----
  async function bcPhase(state) {
    const R = window.SRRL;
    const H = state.hyper;
    const totalBc = H.bcEpisodes || 0;
    if (totalBc <= 0) { state.bcPct = 1; return; }
    const bcEps = H.explore !== undefined ? Number(H.explore) || 0 : 0.3;
    const samples = [];
    const anchor = [];
    const chunk = 8;
    for (let i = 0; i < totalBc; i += chunk) {
      await pauseGate(state);
      if (state.stop) return;
      const seeds = [];
      for (let k = i; k < Math.min(totalBc, i + chunk); k++) seeds.push(H.seed + 1000 + k);
      state.bcPct = 0.3 * (Math.min(totalBc, i + chunk) / totalBc);
      renderTrainProgress(state, 'BC 预热采样 ' + Math.min(totalBc, i + chunk) + '/' + totalBc);
      const eps = await TR.pool.runJob(null, state.cfg, seeds, 'bc', { epsilon: bcEps });
      for (const ep of eps) for (const stp of (ep.traj || [])) samples.push(stp);
    }
    // 追加基线确定性轨迹作为锚点：确保 BC 至少能稳定复现内置启发式，再从基线上做搜索提升
    const anchorSeeds = [H.seed + 500, H.seed + 501];
    const anchorEps = await TR.pool.runJob(null, state.cfg, anchorSeeds, 'bc', { epsilon: 0 });
    for (const ep of anchorEps) for (const stp of (ep.traj || [])) anchor.push(stp);
    for (const stp of anchor) { samples.push(stp); samples.push(stp); }
    const n = samples.length;
    state.bcSamples = n;
    if (!n) { state.bcPct = 1; return; }
    const epochs = 100, mb = 128;
    const bcLr = 0.003;
    const rng = R.mulberry32((H.seed + 7777) >>> 0);
    const order = new Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    function anchorAcc() {
      if (!anchor.length) return 1;
      let ok = 0;
      for (const stp of anchor) {
        if (R.selectAction(state.weights, stp.o, stp.m, true, null, 0).a === stp.a) ok += 1;
      }
      return ok / anchor.length;
    }
    for (let ep = 0; ep < epochs; ep++) {
      for (let i = n - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const t = order[i]; order[i] = order[j]; order[j] = t;
      }
      for (let off = 0; off < n; off += mb) {
        await pauseGate(state);
        if (state.stop) return;
        const end = Math.min(n, off + mb);
        const inv = 1 / (end - off);
        const grad = state.grad;
        grad.fill(0);
        for (let q = off; q < end; q++) {
          const stp = samples[order[q]];
          R.addCEGrad(state.weights, grad, stp.o, stp.m, stp.a, inv, state.scratch);
        }
        R.adamStep(state.weights, grad, state.adam, bcLr, 0);
      }
      state.bcPct = 0.3 + 0.7 * (ep + 1) / epochs;
      renderTrainProgress(state, 'BC 预热训练 epoch ' + (ep + 1) + '（基线一致率 ' + (anchorAcc() * 100).toFixed(1) + '%）');
      if (ep >= 8 && anchorAcc() >= 0.999) {
        state.bcPct = 1;
        break;
      }
      await yield0();
    }
  }

  // ---- REINFORCE 批量更新 ----
  function applyPolicyStep(state, eps) {
    const R = window.SRRL;
    const gamma = state.hyper.gamma !== undefined ? state.hyper.gamma : 0.99;
    const items = [];
    for (const ep of eps) {
      const tr = ep.traj || [];
      const G = new Array(tr.length);
      let g = 0;
      for (let t = tr.length - 1; t >= 0; t--) { g = tr[t].r + gamma * g; G[t] = g; }
      for (let t = 0; t < tr.length; t++) items.push({ o: tr[t].o, m: tr[t].m, a: tr[t].a, adv: G[t] });
    }
    const T = items.length;
    if (!T) return;
    let mean = 0;
    for (const it of items) mean += it.adv;
    mean /= T;
    let va = 0;
    for (const it of items) va += (it.adv - mean) * (it.adv - mean);
    va /= T;
    const std = Math.sqrt(va);
    const grad = state.grad;
    grad.fill(0);
    const advW = 1 / (T * (std + 1e-6));
    const entW = state.hyper.entropy / T;
    const explore = state.hyper.explore !== undefined ? Number(state.hyper.explore) || 0 : 0.3;
    for (const it of items) {
      R.addPolicyGrad(state.weights, grad, it.o, it.m, it.a, (it.adv - mean) * advW, entW, state.scratch, explore);
    }
    R.adamStep(state.weights, grad, state.adam, state.hyper.lr, 1.0);
    // 自模仿精英回放：把历史高回报轨迹中排名靠前的一半动作用监督学习再巩固一遍，
    // 降低蒙特卡洛策略梯度的方差，并把随机探索碰巧走出的高伤害手法固化进策略。
    const elite = state.elite || [];
    if (elite.length) {
      const top = elite.slice(0, Math.max(1, Math.ceil(elite.length / 2)));
      const sm = [];
      for (const e of top) for (const stp of (e.traj || [])) sm.push(stp);
      if (sm.length) {
        const inv = 1 / sm.length;
        grad.fill(0);
        for (const stp of sm) R.addCEGrad(state.weights, grad, stp.o, stp.m, stp.a, inv, state.scratch);
        R.adamStep(state.weights, grad, state.adam, state.hyper.lr, 1.0);
      }
    }
  }

  async function scoreWeights(state, weights, seeds) {
    const eps = await TR.pool.runJob(weights, state.cfg, seeds, 'eval_policy');
    let r = 0, d = 0, w = 0;
    for (const e of eps) { r += e.reward; d += e.damage; w += e.win; }
    const n = Math.max(1, eps.length);
    return { reward: r / n, damage: d / n, win: w / n };
  }

  // 精英搜索（进化策略）：在历史最佳策略附近做高斯扰动，用确定性评估挑选更高伤害的策略。
  // 与策略梯度互补：策略梯度负责大范围探索，精英搜索负责在好策略附近精细爬山；
  // 只有评估分数严格超过历史最佳时才接受候选，因此训练结果不会比基线差。
  async function esPhase(state) {
    const R = window.SRRL;
    const H = state.hyper || {};
    const target = Math.max(0, Math.floor(H.esIters || 0));
    if (!target) return;
    const evalN = Math.max(1, Math.min(50, Math.floor(H.esEvalN || 8)));
    const pop = Math.max(1, Math.min(32, Math.floor(H.esPop || 4)));
    const seeds = [];
    for (let i = 0; i < evalN; i++) seeds.push(9000 + i);
    if (!state.bestWeights) state.bestWeights = Float64Array.from(state.weights);
    state.weights = Float64Array.from(state.bestWeights);
    if (!(state.esBestScore > -1e8)) {
      state.esBestScore = (await scoreWeights(state, state.bestWeights, seeds)).reward;
    }
    while ((state.esDone || 0) < target) {
      await pauseGate(state);
      if (state.stop) return;
      const it = state.esDone || 0;
      const sigma = state.esSigma !== undefined ? state.esSigma : (H.esSigma || 0.05);
      const rng = R.mulberry32((((H.seed || 42) * 131 + it * 997 + 17) >>> 0));
      let improved = false;
      for (let k = 0; k < pop; k++) {
        await pauseGate(state);
        if (state.stop) return;
        const cand = R.perturbWeights(state.bestWeights, sigma, rng);
        renderTrainProgress(state, '精英搜索第 ' + (it + 1) + ' 轮候选 ' + (k + 1) + '/' + pop);
        const sc = await scoreWeights(state, cand, seeds);
        if (sc.reward > state.esBestScore + 1e-9) {
          state.esBestScore = sc.reward;
          state.bestWeights = cand;
          improved = true;
        }
      }
      if (!improved) state.esSigma = Math.max(0.005, sigma * 0.85);
      state.esDone = it + 1;
      state.weights = Float64Array.from(state.bestWeights);
      if (improved) await evalPhase(state, '精英搜索');
      saveDraft(state);
      renderTrainProgress(state);
      await yield0();
    }
    state.weights = Float64Array.from(state.bestWeights);
  }

  async function runTrain(state) {
    state.running = true;
    state.paused = false;
    state.stop = false;
    state.loaded = false;
    state.elapsed = 0;
    state.sessionStart = state.episodesDone || 0;
    state.t0 = performance.now();
    $('tErr').textContent = '';
    $('tMsg').textContent = '';
    updateTrainButtons();
    try {
      await ensurePool();
      if (state.phase === 'idle' || state.phase === 'stopped') state.phase = 'init';
      renderTrainProgress(state, '准备中');
      if (!state.bcDone && state.hyper.bcEpisodes > 0) {
        state.phase = 'bc';
        await bcPhase(state);
        if (state.stop) { saveDraft(state); finishTrainStop(state); return; }
        state.bcDone = true;
        await evalPhase(state, 'BC后');
        saveDraft(state);
      }
      state.phase = 'rl';
      while (state.episodesDone < state.hyper.episodes) {
        await pauseGate(state);
        if (state.stop) break;
        const remain = state.hyper.episodes - state.episodesDone;
        const batch = Math.max(1, Math.min(state.hyper.batch || 16, remain));
        const seeds = [];
        for (let k = 0; k < batch; k++) seeds.push(state.hyper.seed + 100000 + state.episodesDone + k);
        state.threads = TR.pool ? TR.pool.alive().length : 0;
        renderTrainProgress(state, '采样中');
        const eps = await TR.pool.runJob(state.weights, state.cfg, seeds, 'rl', { epsilon: state.hyper.explore });
        if (state.stop) break;
        // 维护全局精英轨迹缓冲（按单局回报排序），供自模仿回放使用
        if (!state.elite) state.elite = [];
        for (const ep of eps) state.elite.push({ reward: ep.reward, traj: ep.traj });
        state.elite.sort((a, b) => b.reward - a.reward);
        const K = Math.max(0, Math.floor(state.hyper.eliteK || 8));
        if (state.elite.length > K) state.elite.length = K;
        applyPolicyStep(state, eps);
        state.episodesDone += batch;
        const sigs = new Set(eps.map(e => (e.traj || []).map(t => t.a).join('')));
        state.lastBatch = {
          reward: eps.reduce((a, e) => a + e.reward, 0) / eps.length,
          win: eps.reduce((a, e) => a + e.win, 0) / eps.length,
          cycles: eps.reduce((a, e) => a + e.cycles, 0) / eps.length,
          distinct: sigs.size,
          total: eps.length
        };
        if (state.episodesDone >= state.nextEval || state.episodesDone >= state.hyper.episodes) {
          state.nextEval = state.episodesDone + (state.hyper.evalEvery || 100);
          renderTrainProgress(state, '评估中');
          await evalPhase(state, 'RL');
          saveDraft(state);
        }
        renderTrainProgress(state);
        await yield0();
      }
      if (state.stop) { saveDraft(state); finishTrainStop(state); return; }
      // 精英搜索：在已有策略附近继续寻找更高伤害的出招方式（可设 0 轮跳过）
      if ((state.esDone || 0) < Math.max(0, Math.floor(state.hyper.esIters || 0))) {
        state.phase = 'es';
        await esPhase(state);
        if (state.stop) { saveDraft(state); finishTrainStop(state); return; }
      }
      // 保存/导出时总是使用历史最佳策略，而不是最后一批可能退化的权重
      if (state.bestWeights) state.weights = Float64Array.from(state.bestWeights);
      if (state.hyper.esIters > 0 && state.episodesDone > 0) {
        await evalPhase(state, '最终最佳');
      }
      state.phase = 'done';
      state.running = false;
      stopClock(state);
      autoSaveFinished(state);
      renderTrainProgress(state);
      updateTrainButtons();
    } catch (e) {
      state.running = false;
      state.phase = 'stopped';
      stopClock(state);
      $('tErr').textContent = '训练失败：' + ((e && e.message) || e);
      renderTrainProgress(state);
      updateTrainButtons();
    }
  }

  function finishTrainStop(state) {
    state.running = false;
    state.paused = false;
    state.phase = 'stopped';
    state.loaded = true;
    stopClock(state);
    updateTrainButtons();
    renderTrainProgress(state, '进度已存为草稿');
    loadDraft();
  }

  function startTrainFromScratch() {
    if (TR.state && TR.state.running) return;
    $('tErr').textContent = '';
    $('tMsg').textContent = '';
    let st;
    try {
      const cfg = JSON.parse(JSON.stringify(readCfg()));
      cfg.log = 'none';
      const h = readTrainHyper();
      h.gamma = 0.99;
      h.seed = Number(cfg.seed) || 42;
      cfg.objective = h.objective;
      st = newTrainState(cfg, h);
      ensurePool();
    } catch (e) {
      $('tErr').textContent = '无法开始训练：' + e.message;
      return;
    }
    TR.state = st;
    runTrain(st);
  }

  function pauseTrain() {
    const st = TR.state;
    if (!st || !st.running || st.paused) return;
    st.paused = true;
    stopClock(st);
    saveDraft(st);
    loadDraft();
    updateTrainButtons();
    renderTrainProgress(st);
    $('tMsg').textContent = '已暂停并保存草稿，可随时点「继续」恢复训练。';
  }

  function resumeTrain() {
    const st = TR.state;
    if (!st) return;
    $('tErr').textContent = '';
    $('tMsg').textContent = '';
    const applyForm = () => {
      const h = readTrainHyper();
      const H = st.hyper;
      if (st.bcDone) {
        H.episodes = Math.max(h.episodes, st.episodesDone);
        H.batch = h.batch;
        H.evalEvery = h.evalEvery;
        H.evalN = h.evalN;
        H.lr = h.lr;
        H.entropy = h.entropy;
        H.explore = h.explore;
        H.objective = h.objective;
        H.esIters = h.esIters;
        H.esPop = h.esPop;
        H.esEvalN = h.esEvalN;
        H.esSigma = h.esSigma;
      } else {
        H.bcEpisodes = h.bcEpisodes;
        H.batch = h.batch;
        H.evalEvery = h.evalEvery;
        H.evalN = h.evalN;
        H.lr = h.lr;
        H.entropy = h.entropy;
        H.explore = h.explore;
        H.objective = h.objective;
        H.esIters = h.esIters;
        H.esPop = h.esPop;
        H.esEvalN = h.esEvalN;
        H.esSigma = h.esSigma;
      }
      st.esSigma = h.esSigma;
      st.cfg.objective = h.objective;
    };
    try { applyForm(); ensurePool(); }
    catch (e) { $('tErr').textContent = '继续失败：' + e.message; return; }
    if (st.running && st.paused) {
      st.paused = false;
      st.t0 = performance.now();
      wakeTrain(st);
      updateTrainButtons();
      renderTrainProgress(st);
      return;
    }
    if (!st.running && st.loaded) {
      if (st.bcDone && st.episodesDone >= st.hyper.episodes && (st.esDone || 0) >= (st.hyper.esIters || 0)) {
        $('tErr').textContent = '该模型已完成当前训练局数（' + st.episodesDone + ' 局）与精英搜索，请把「训练局数」或「精英搜索轮数」调大后再继续';
        return;
      }
      st.loaded = false;
      st.nextEval = st.episodesDone + (st.hyper.evalEvery || 100);
      runTrain(st);
    }
  }

  function stopTrain() {
    const st = TR.state;
    if (!st || !st.running) return;
    st.stop = true;
    st.paused = false;
    wakeTrain(st);
    $('tMsg').textContent = '正在停止…';
  }

  function autoModelName(st) {
    const team = (st.cfg.team || []).join('/');
    return team + ' vs ' + (st.cfg.enemy || '') + ' · ' + (st.episodesDone || 0) + '局';
  }

  function saveCurrentModel() {
    const st = TR.state;
    $('tErr').textContent = '';
    $('tMsg').textContent = '';
    if (!st) { $('tErr').textContent = '还没有模型：请先开始训练，或从模型列表点「继续训练」载入'; return; }
    if (st.running && !st.bcDone) { $('tErr').textContent = 'BC 预热尚未完成，请稍候再保存'; return; }
    const models = loadModels();
    const base = ($('tName').value || '').trim() || autoModelName(st);
    let key = base, i = 2;
    while (models[key]) key = base + ' (' + (i++) + ')';
    st.name = key;
    models[key] = makeCheckpoint(st);
    if (!saveModels(models)) return;
    $('tName').value = '';
    renderModelList();
    $('tMsg').textContent = '已保存模型「' + key + '」到本机。';
  }

  function autoSaveFinished(state) {
    const models = loadModels();
    let key = state.name && models[state.name] ? state.name : '';
    if (!key) {
      const base = '完成 ' + (state.cfg.team || []).join('/') + ' vs ' + (state.cfg.enemy || '');
      key = base;
      let i = 2;
      while (models[key]) key = base + ' (' + (i++) + ')';
    }
    state.name = key;
    models[key] = makeCheckpoint(state);
    if (saveModels(models)) {
      removeDraft();
      renderModelList();
      $('tMsg').textContent = '训练完成，已自动保存为模型「' + key + '」。';
    } else {
      saveDraft(state);
    }
  }

  function renderModelList() {
    const models = loadModels();
    const keys = Object.keys(models);
    if (!keys.length) {
      $('tModels').innerHTML = '<div style="font-size:11px;color:var(--muted);line-height:1.7">还没有保存的模型。训练中或结束后点「保存当前模型」即可存到本机，之后可继续训练、评估或查看策略战报。</div>';
      return;
    }
    keys.sort((a, b) => (models[b].savedAt || 0) - (models[a].savedAt || 0));
    let html = '';
    for (const k of keys) {
      const ck = models[k];
      const ev = ck.lastEval && ck.lastEval.policy;
      const pg = ck.progress || {};
      const armed = TR.delArm === k;
      html += '<div class="modelrow">' +
        '<div style="display:flex;justify-content:space-between;gap:6px;align-items:baseline">' +
        '<b style="font-size:12.5px;word-break:break-all">' + esc(k) + '</b>' +
        '<span class="tag2">' + (pg.episodesDone || 0) + '/' + ((ck.hyper || {}).episodes || '?') + ' 局</span></div>' +
        '<div class="cd">' + esc((ck.cfg.team || []).join(' / ')) + ' vs ' + esc(ck.cfg.enemy || '') + '</div>' +
        '<div class="cd">' + fmtTime(ck.savedAt) +
        (ev ? ' · 策略奖励 ' + Number(ev.reward).toFixed(2) + ' · 胜率 ' + (Number(ev.win) * 100).toFixed(0) + '%' : '') + '</div>' +
        '<div class="mbtns">' +
        '<button class="btn3" data-m="resume" data-k="' + esc(k) + '">继续训练</button>' +
        '<button class="btn3" data-m="eval" data-k="' + esc(k) + '">评估</button>' +
        '<button class="btn3" data-m="battle" data-k="' + esc(k) + '">策略战报</button>' +
        '<button class="btn3" data-m="export" data-k="' + esc(k) + '">导出</button>' +
        '<button class="btn3 danger" data-m="del" data-k="' + esc(k) + '">' + (armed ? '确认删除？' : '删除') + '</button>' +
        '</div></div>';
    }
    $('tModels').innerHTML = html;
  }

  function renderDraft() {
    const box = $('tDraft');
    const d = TR.draft;
    if (!d || !d.cfg || (TR.state && TR.state.running)) { box.style.display = 'none'; box.innerHTML = ''; return; }
    box.style.display = 'block';
    const pg = d.progress || {};
    box.innerHTML = '<div class="syn" style="margin-bottom:10px"><b>检测到未完成的训练草稿</b>' +
      '<div class="d">' + esc((d.cfg.team || []).join(' / ')) + ' vs ' + esc(d.cfg.enemy || '') + ' · 已完成 ' +
      (pg.episodesDone || 0) + '/' + ((d.hyper || {}).episodes || 0) + ' 局' +
      (pg.bcDone ? '' : '（BC 预热未完成）') + ' · 保存于 ' + fmtTime(d.savedAt) + '</div>' +
      '<div class="mbtns"><button class="btn3" data-draft="resume">继续训练</button>' +
      '<button class="btn3 danger" data-draft="discard">丢弃草稿</button></div></div>';
  }

  function loadCheckpointForResume(ck, fromDraft) {
    if (TR.state && TR.state.running) {
      $('tErr').textContent = '当前有训练在运行，请先暂停或停止后再切换模型';
      return;
    }
    let st;
    try { st = stateFromCheckpoint(ck); }
    catch (e) { $('tErr').textContent = '载入失败：' + e.message; return; }
    TR.state = st;
    fillTrainForm(st.hyper);
    $('tErr').textContent = '';
    $('tMsg').textContent = fromDraft
      ? '已载入草稿（已完成 ' + st.episodesDone + ' 局），点「继续」恢复训练。'
      : '已载入模型「' + (st.name || '未命名') + '」（已完成 ' + st.episodesDone + ' 局），可调整参数后点「继续」续训。';
    renderTrainProgress(st, '已载入 · ' + (st.name || '草稿'));
    if (st.lastEval) renderEvalCard(st.lastEval, '模型：' + (st.name || '草稿') + ' · 历史评估', st.history);
    updateTrainButtons();
    switchPage('train');
  }

  function deleteModelByKey(key) {
    const models = loadModels();
    delete models[key];
    if (saveModels(models)) {
      if (TR.delArm === key) TR.delArm = '';
      renderModelList();
      $('tMsg').textContent = '已删除模型「' + key + '」。';
      if (TR.state && TR.state.name === key && !TR.state.running) {
        TR.state = null;
        updateTrainButtons();
      }
    }
  }

  function exportModelByKey(key) {
    const models = loadModels();
    const ck = models[key];
    if (!ck) return;
    const js = JSON.stringify(ck);
    const det = $('tJson').closest ? $('tJson').closest('details') : null;
    if (det) det.open = true;
    $('tJson').value = js;
    $('tMsg').textContent = '已把「' + key + '」的 JSON 填入下方文本框（可复制保存，或点「下载 JSON 文件」）。';
    try { $('tJson').focus(); $('tJson').select(); } catch (e) {}
  }

  function downloadModelJson() {
    const txt = ($('tJson').value || '').trim();
    if (!txt) { $('tErr').textContent = '文本框为空：先点某个模型的「导出」，或把模型 JSON 粘贴进来'; return; }
    try {
      const blob = new Blob([txt], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'starrail-policy-' + Date.now() + '.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) {} }, 3000);
      $('tMsg').textContent = '已尝试下载 JSON 文件；若浏览器/WebView 不支持下载，请直接复制文本框内容。';
    } catch (e) {
      $('tErr').textContent = '下载失败：' + ((e && e.message) || e) + '（可复制文本框内容）';
    }
  }

  function importModelFromText() {
    $('tErr').textContent = '';
    $('tMsg').textContent = '';
    const txt = ($('tJson').value || '').trim();
    if (!txt) { $('tErr').textContent = '请先把模型 JSON 粘贴到文本框'; return; }
    let ck;
    try { ck = JSON.parse(txt); } catch (e) { $('tErr').textContent = 'JSON 解析失败：' + e.message; return; }
    if (!ck || !ck.weights || !ck.cfg) { $('tErr').textContent = '不是有效的模型 JSON（缺少 weights 或 cfg）'; return; }
    if (ck.weights.length !== window.SRRL.NPARAM) {
      $('tErr').textContent = '模型权重数量不符：需要 ' + window.SRRL.NPARAM + '，实际 ' + ck.weights.length;
      return;
    }
    const models = loadModels();
    const base = (ck.name || '导入模型').trim() || '导入模型';
    let key = base, i = 2;
    while (models[key]) key = base + ' (' + (i++) + ')';
    ck.name = key;
    models[key] = ck;
    if (!saveModels(models)) return;
    $('tJson').value = '';
    renderModelList();
    $('tMsg').textContent = '已导入模型「' + key + '」。';
  }

  async function evalModelByKey(key) {
    const models = loadModels();
    const ck = models[key];
    if (!ck) return;
    $('tErr').textContent = '';
    $('tMsg').textContent = '正在评估「' + key + '」…';
    try {
      const n = Math.max(1, Math.min(50, Math.floor(Number($('tEvalN').value)) || 10));
      const pool = ensurePool();
      const seeds = [];
      for (let i = 0; i < n; i++) seeds.push(9000 + i);
      const w = Float64Array.from(ck.weights);
      const base = await pool.runJob(null, ck.cfg, seeds, 'eval_base');
      const pol = await pool.runJob(w, ck.cfg, seeds, 'eval_policy');
      const ev = aggregateEval(base, pol, ck.cfg);
      renderEvalCard(ev, '模型：' + key + ' · 评估 ' + n + ' 局', null);
      $('tMsg').textContent = '评估完成：' + key;
    } catch (e) {
      $('tErr').textContent = '评估失败：' + ((e && e.message) || e);
      $('tMsg').textContent = '';
    }
  }

  function battleModelByKey(key) {
    const models = loadModels();
    const ck = models[key];
    if (!ck) return;
    $('tErr').textContent = '';
    try {
      const R = window.SRRL;
      const cfg = JSON.parse(JSON.stringify(ck.cfg));
      cfg.log = 'brief';
      const w = Float64Array.from(ck.weights);
      const battle = buildBattle(cfg);
      battle.setup();
      let u = battle.nextAllyDecision(), steps = 0;
      while (u && steps < 400) {
        steps += 1;
        const obs = R.buildObs(battle, u);
        let maskBits = 0;
        const legal = battle.legalActions(u);
        for (const a of legal) maskBits |= 1 << RL_ACTIONS.indexOf(a);
        const act = R.selectAction(w, obs, maskBits, true, null).a;
        battle.stepAllyAction(u, RL_ACTIONS[act]);
        u = battle.nextAllyDecision();
      }
      const res = battle.summary();
      $('tBattle').textContent = window.SRSim.renderReport(res, battle.allies, battle.enemies, cfg);
      $('tBattleCard').style.display = 'block';
      $('tMsg').textContent = '已用模型「' + key + '」按确定性策略生成战报。';
      try { $('tBattleCard').scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {}
    } catch (e) {
      $('tErr').textContent = '生成战报失败：' + ((e && e.message) || e);
    }
  }

  renderSlots(); renderPresets(); renderEnemies(); renderSrcInfo();
  $('bRun').addEventListener('click', startBatch);
  $('bStop').addEventListener('click', () => {
    if (!batchState || !batchState.running) return;
    batchState.token.cancelled = true;
    batchState.finish();
  });

  // 训练策略页事件
  $('tStart').addEventListener('click', startTrainFromScratch);
  $('tPause').addEventListener('click', pauseTrain);
  $('tResume').addEventListener('click', resumeTrain);
  $('tStop').addEventListener('click', stopTrain);
  $('tSave').addEventListener('click', saveCurrentModel);
  $('tImport').addEventListener('click', importModelFromText);
  $('tDownload').addEventListener('click', downloadModelJson);
  $('tModels').addEventListener('click', e => {
    const btn = e.target.closest ? e.target.closest('button[data-m]') : null;
    if (!btn) return;
    const k = btn.getAttribute('data-k');
    const act = btn.getAttribute('data-m');
    if (act === 'resume') {
      const models = loadModels();
      if (models[k]) loadCheckpointForResume(models[k], false);
    } else if (act === 'eval') {
      evalModelByKey(k);
    } else if (act === 'battle') {
      battleModelByKey(k);
    } else if (act === 'export') {
      exportModelByKey(k);
    } else if (act === 'del') {
      if (TR.delArm === k) { deleteModelByKey(k); }
      else {
        TR.delArm = k;
        renderModelList();
        if (TR.delTimer) clearTimeout(TR.delTimer);
        TR.delTimer = setTimeout(() => { TR.delArm = ''; renderModelList(); }, 4000);
      }
    }
  });
  $('tDraft').addEventListener('click', e => {
    const btn = e.target.closest ? e.target.closest('button[data-draft]') : null;
    if (!btn) return;
    const act = btn.getAttribute('data-draft');
    if (act === 'resume') {
      if (TR.draft) loadCheckpointForResume(TR.draft, true);
    } else if (act === 'discard') {
      if (TR.state && TR.state.running) return;
      removeDraft();
      $('tMsg').textContent = '已丢弃草稿。';
    }
  });
  loadModels();
  loadDraft();
  renderModelList();
  updateTrainButtons();

  window.__SR_APP__ = {
    run: runAuto, startManual, manualStep, switchPage, stopAuto, startBatch,
    getTeam: () => team, setTeam: t => { team = t.slice(); renderSlots(); },
    getReport: () => lastReport, getBattle: () => MB && MB.battle,
    getCustomPanels: () => customPanels, openPanelPicker,
    getBatch: () => batchState,
    trainStart: startTrainFromScratch, trainPause: pauseTrain, trainResume: resumeTrain, trainStop: stopTrain,
    trainSave: saveCurrentModel, getTrain: () => TR.state, getModels: loadModels,
    trainLoad: loadCheckpointForResume, trainEvalModel: evalModelByKey, trainBattleModel: battleModelByKey
  };
})();
