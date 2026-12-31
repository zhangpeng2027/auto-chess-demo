/* 极无双自走棋 试玩 Demo —— 战斗模拟引擎（策划案 §05）
 * 固定步长 0.05s 的确定性模拟：自动移动、普攻、怒气、唯一主动技能、类型被动、Frenzy。
 * 不依赖浏览器：后台假人对战与 Node 无头测试共用同一份代码。 */
(function (root) {
  'use strict';
  var JZ = root.JZ;
  var COLS = JZ.COLS, ROWS = JZ.ROWS, DT = JZ.DT;
  var MAX_TICKS = Math.round(JZ.BATTLE_TIME / DT);

  var key = function (c, r) { return c + ',' + r; };
  JZ.key = key;

  /* ---------- 蜂巢格（尖顶、奇数行右移半格） ---------- */
  var NEIGH_EVEN = [[1, 0], [-1, 0], [-1, -1], [0, -1], [-1, 1], [0, 1]];
  var NEIGH_ODD = [[1, 0], [-1, 0], [0, -1], [1, -1], [0, 1], [1, 1]];
  function neighbors(c, r) {
    var d = (r & 1) ? NEIGH_ODD : NEIGH_EVEN, out = [];
    for (var i = 0; i < 6; i++) {
      var nc = c + d[i][0], nr = r + d[i][1];
      if (nc >= 0 && nc < COLS && nr >= 0 && nr < ROWS) out.push([nc, nr]);
    }
    return out;
  }
  function hexDist(c1, r1, c2, r2) {
    var x1 = c1 - ((r1 - (r1 & 1)) >> 1), z1 = r1;
    var x2 = c2 - ((r2 - (r2 & 1)) >> 1), z2 = r2;
    var dx = x1 - x2, dz = z1 - z2, dy = -dx - dz;
    return Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
  }
  function mirrorCell(c, r) { return { c: COLS - 1 - c, r: ROWS - 1 - r }; }
  JZ.neighbors = neighbors;
  JZ.hexDist = hexDist;
  JZ.mirrorCell = mirrorCell;
  JZ.mirrorLineup = function (list) {
    return list.map(function (u) { var m = mirrorCell(u.c, u.r); return { heroId: u.heroId, star: u.star, c: m.c, r: m.r }; });
  };

  /* 预计算：每格的邻格下标表；寻敌用的复用缓冲区（单线程、不重入） */
  var NCELL = COLS * ROWS;
  var NEIGH_IDX = [];
  for (var ci = 0; ci < NCELL; ci++) {
    NEIGH_IDX.push(neighbors(ci % COLS, (ci / COLS) | 0).map(function (n) { return n[0] + n[1] * COLS; }));
  }
  var _stamp = new Int32Array(NCELL), _dist = new Int16Array(NCELL), _par = new Int16Array(NCELL);
  var _queue = new Int16Array(NCELL), _stampId = 0;
  var cellOf = function (u) { return u.c + u.r * COLS; };

  /* ---------- 单位 ---------- */
  function makeUnit(b, side, idx, spec) {
    var hero = JZ.HERO_BY_ID[spec.heroId];
    var st = JZ.baseStats(hero.cost, spec.star);
    /* 该单位生效的加成 = 全局事件（双方同等） + 所属阵营羁绊（只对本国生效） */
    var ev = {};
    var k, fmods = (b.facEv[side] || {})[hero.faction];
    for (k in b.ev) ev[k] = (ev[k] || 0) + b.ev[k];
    for (k in fmods) ev[k] = (ev[k] || 0) + fmods[k];
    var maxHp = Math.round(st[2] * (1 + (ev.hp || 0)));
    var u = {
      uid: side * 100 + idx, side: side, idx: idx,
      heroId: hero.id, name: hero.id, cost: hero.cost, star: spec.star, faction: hero.faction,
      type: hero.type, template: hero.template,
      baseAtk: st[0] * (1 + (ev.atk || 0)), baseDef: st[1] * (1 + (ev.def || 0)), maxHp: maxHp, hp: maxHp,
      layers: [],                 // 护盾层 {amt, t}；t=Infinity 为被动常驻
      rage: 0, rageMul: 1 + (ev.rage || 0),
      crit: JZ.CRIT + (ev.crit || 0), critDmg: JZ.CRIT_DMG + (ev.critDmg || 0), dodge: JZ.DODGE,
      regen: ev.regen || 0,
      c: spec.c, r: spec.r, mc: spec.c, mr: spec.r, moving: false, moveT: 0,
      atkCd: 0.25, atkAnimT: -9, lungeX: 0, lungeY: 0, hitT: -9,
      castT: 0, cast: null, stunT: 0, target: -1,
      firstAtk: true, wanren: 0, ggs: null,
      atkBuffs: [], defDown: 0, defDownT: 0,
      dead: false, deathT: 0, lastHitT: -99,
      dmgDealt: 0, healDone: 0, kills: 0
    };
    if (ev.initRage) addRage(u, ev.initRage);       // 阵营羁绊：开局怒气
    b.occ[cellOf(u)] = u;
    return u;
  }

  function initPassive(b, u) {
    if (u.type === '护国盾') u.layers.push({ amt: Math.round(u.maxHp * 0.2), t: Infinity });
    if (u.type === '鬼谷子') {
      var kinds = ['攻击', '防御', '暴击', '怒气'];
      var k = kinds[Math.floor(b.rng() * 4)];
      u.ggs = k;
      if (k === '攻击') u.atkBuffs.push({ pct: 0.15, t: Infinity });
      else if (k === '防御') u.baseDef *= 1.15;
      else if (k === '暴击') u.crit += 0.15;
      else u.rageMul += 0.15;
      b.fire('passive', { uid: u.uid, text: '鬼谷子：' + k + ' +15%' });
    }
  }

  function atkOf(u) {
    var s = u.wanren;
    for (var i = 0; i < u.atkBuffs.length; i++) s += u.atkBuffs[i].pct;
    return u.baseAtk * (1 + s);
  }
  function defOf(u) { return u.baseDef * (u.defDownT > 0 ? 1 - u.defDown : 1); }
  function shieldOf(u) { var s = 0; for (var i = 0; i < u.layers.length; i++) s += u.layers[i].amt; return s; }
  function addRage(u, v) { u.rage = Math.min(JZ.RAGE_MAX, u.rage + v); }
  function lowestHpRatio(list) {
    var best = list[0];
    for (var i = 1; i < list.length; i++) if (list[i].hp / list[i].maxHp < best.hp / best.maxHp) best = list[i];
    return best;
  }
  JZ.unitAtk = atkOf; JZ.unitDef = defOf; JZ.unitShield = shieldOf;

  /* ---------- 战斗 ---------- */
  function Battle(cfg) {
    this.time = 0; this.tick = 0; this.done = false; this.result = null; this.frenzy = false;
    this.rng = JZ.mulberry32((cfg.seed >>> 0) || 1);
    this.ev = cfg.event ? cfg.event.mods : {};
    /* 按双方入场阵容分别计算羁绊（同名主将只计 1 次），供 makeUnit 与界面使用 */
    this.syn = { 0: [], 1: [] };
    this.facEv = { 0: {}, 1: {} };
    for (var s = 0; s < 2; s++) {
      var syn = JZ.factionSynergy(s === 0 ? cfg.allies : cfg.enemies);
      this.syn[s] = syn.active;
      var m = {}, list = syn.active;
      for (var ai = 0; ai < list.length; ai++) m[list[ai].faction] = list[ai].mods;   // 每国一个激活档
      this.facEv[s] = m;
    }
    this.emit = null;
    this.units = [];
    this.occ = new Array(NCELL).fill(null);
    var self = this;
    var add = function (side, list) {
      (list || []).forEach(function (s, i) { self.units.push(makeUnit(self, side, i, s)); });
    };
    add(0, cfg.allies);
    add(1, cfg.enemies);
    for (var i = 0; i < this.units.length; i++) initPassive(this, this.units[i]);
  }
  Battle.prototype.fire = function (type, data) {
    if (this.emit) this.emit(type, data, this.time, this);
  };
  Battle.prototype.byUid = function (uid) {
    for (var i = 0; i < this.units.length; i++) if (this.units[i].uid === uid) return this.units[i];
    return null;
  };

  /* 自动索敌：可到达的最近敌将，等距按固定顺序 */
  Battle.prototype.findTarget = function (u) {
    var occ = this.occ, id = ++_stampId, qi = 0, qn = 0;
    var start = cellOf(u), i, j, n;
    _stamp[start] = id; _dist[start] = 0; _par[start] = -1; _queue[qn++] = start;
    while (qi < qn) {                                  // BFS：只走空格
      var cur = _queue[qi++], d = _dist[cur] + 1;
      n = NEIGH_IDX[cur];
      for (i = 0; i < n.length; i++) {
        var ni = n[i];
        if (_stamp[ni] === id || occ[ni]) continue;
        _stamp[ni] = id; _dist[ni] = d; _par[ni] = cur; _queue[qn++] = ni;
      }
    }
    var best = null, bestD = Infinity, bestK = null;
    for (j = 0; j < this.units.length; j++) {
      var e = this.units[j];
      if (e.dead || e.side === u.side) continue;
      var ed = Infinity, ek = -1;
      n = NEIGH_IDX[cellOf(e)];
      for (i = 0; i < n.length; i++) {
        if (_stamp[n[i]] !== id) continue;
        var dd = _dist[n[i]] + 1;
        if (dd < ed) { ed = dd; ek = n[i]; }
      }
      if (ed < bestD) { bestD = ed; best = e; bestK = ek; }
    }
    if (!best) return null;
    var firstStep = null;
    if (bestK !== start) {                            // 沿父指针回溯到第一步
      var kk = bestK, prev = _par[kk];
      while (prev !== -1 && prev !== start) { kk = prev; prev = _par[kk]; }
      firstStep = [kk % COLS, (kk / COLS) | 0];
    }
    return { unit: best, dist: bestD, firstStep: firstStep };
  };

  Battle.prototype.validEnemy = function (u, uid) {
    var e = uid >= 0 ? this.byUid(uid) : null;
    if (e && !e.dead && e.side !== u.side) return e;
    var t = this.findTarget(u);
    return t ? t.unit : null;
  };

  /* 伤害 = max(1, 攻击 × (1 − 防御 / (防御 + 200)) × 技能倍率) */
  Battle.prototype.damage = function (src, dst, mult, kind) {
    if (dst.dead) return null;
    if (kind === 'basic' && this.rng() < dst.dodge) {
      this.fire('dodge', { src: src.uid, dst: dst.uid });
      return { dodged: true, dmg: 0, crit: false };
    }
    var atk = atkOf(src), def = defOf(dst);
    var dmg = Math.max(1, atk * (1 - def / (def + 200)) * mult);
    var crit = this.rng() < src.crit;
    if (crit) dmg *= src.critDmg;
    if (dst.type === '护国盾' && dst.hp < dst.maxHp * 0.5) dmg *= 0.8;      // 护国盾：低血减伤
    dmg = Math.max(1, Math.round(dmg));
    var rest = dmg, absorbed = 0;
    for (var i = 0; i < dst.layers.length && rest > 0; i++) {
      var a = Math.min(dst.layers[i].amt, rest);
      dst.layers[i].amt -= a; rest -= a; absorbed += a;
    }
    dst.layers = dst.layers.filter(function (L) { return L.amt > 0.01; });
    dst.hp -= rest;
    dst.lastHitT = this.time;
    src.dmgDealt += dmg;
    if (dst.hp <= 0) { dst.hp = 0; dst.dead = true; dst.deathT = this.time; dst.castT = 0; dst.cast = null; this.occ[cellOf(dst)] = null; }
    this.fire('damage', { src: src.uid, dst: dst.uid, dmg: dmg, absorbed: absorbed, crit: crit, kind: kind, dead: dst.dead });
    if (dst.dead) {
      src.kills++;
      this.fire('death', { uid: dst.uid, by: src.uid });
      for (var j = 0; j < this.units.length; j++) {                             // 万人敌：己方每阵亡 1 名，攻击 +8%
        var al = this.units[j];
        if (!al.dead && al.side === dst.side && al.type === '万人敌' && al.wanren < 0.4 - 1e-9) {
          al.wanren = Math.min(0.4, al.wanren + 0.08);
          this.fire('passive', { uid: al.uid, text: '万人敌：攻击 +8%' });
        }
      }
    }
    return { dodged: false, dmg: dmg, crit: crit };
  };

  Battle.prototype.basicAttack = function (u, e) {
    u.atkCd = this.frenzy ? JZ.ATK_INTERVAL / 2 : JZ.ATK_INTERVAL;
    u.atkAnimT = this.time;
    var first = u.type === '一骑讨' && u.firstAtk;
    this.fire('attack', { src: u.uid, dst: e.uid, first: first });
    var r = this.damage(u, e, first ? 2 : 1, 'basic');
    if (r && !r.dodged) {
      u.firstAtk = false;
      addRage(u, 10 * u.rageMul);                                              // 普攻有效命中 +10
      if (first) { e.defDown = 0.2; e.defDownT = 3; this.fire('passive', { uid: u.uid, text: '一骑讨：破防 −20%' }); }
    }
  };

  Battle.prototype.startCast = function (u, tgt) {
    u.rage = 0;                                                                // 开始施放即扣 100，不保留溢出
    u.castT = JZ.CAST_TIME;
    u.cast = { template: u.template, target: tgt ? tgt.unit.uid : -1 };
    this.fire('cast', { uid: u.uid, template: u.template, target: u.cast.target });
  };

  Battle.prototype.applySkill = function (u, cast) {
    if (u.dead) return;
    var self = this;
    var allies = this.units.filter(function (x) { return x.side === u.side && !x.dead; });
    var enemies = this.units.filter(function (x) { return x.side !== u.side && !x.dead; });
    var targets = [];
    switch (cast.template) {
      case '单体爆发': {
        var e1 = this.validEnemy(u, cast.target);
        if (!e1) { this.fire('castFail', { uid: u.uid }); return; }
        targets = [e1];
        this.damage(u, e1, 3, 'skill');
        break;
      }
      case '范围伤害': {
        var e2 = this.validEnemy(u, cast.target);
        if (!e2) { this.fire('castFail', { uid: u.uid }); return; }
        targets = enemies.slice().sort(function (a, b) {
          return hexDist(e2.c, e2.r, a.c, a.r) - hexDist(e2.c, e2.r, b.c, b.r) || a.idx - b.idx;
        }).slice(0, 3);
        targets.forEach(function (x) { self.damage(u, x, 1.5, 'skill'); });
        break;
      }
      case '治疗': {
        var a1 = lowestHpRatio(allies);
        var amount = Math.round(atkOf(u) * 2);
        var real = Math.max(0, Math.min(amount, a1.maxHp - a1.hp));
        a1.hp += real; u.healDone += real;
        targets = [a1];
        this.fire('heal', { src: u.uid, dst: a1.uid, amount: Math.round(real) });
        break;
      }
      case '护盾': {
        var a2 = lowestHpRatio(allies);
        var amt = Math.round(atkOf(u) * 2.5);
        a2.layers.push({ amt: amt, t: 6 });
        targets = [a2];
        this.fire('shield', { src: u.uid, dst: a2.uid, amount: amt });
        break;
      }
      case '控制': {
        var e3 = this.validEnemy(u, cast.target);
        if (!e3) { this.fire('castFail', { uid: u.uid }); return; }
        targets = [e3];
        this.damage(u, e3, 1.2, 'skill');
        if (!e3.dead) { e3.stunT = 1.5; this.fire('stun', { uid: e3.uid, by: u.uid }); }
        break;
      }
      case '增益': {
        targets = allies;
        allies.forEach(function (a) { a.atkBuffs.push({ pct: 0.2, t: 6 }); });
        this.fire('buff', { src: u.uid, targets: allies.map(function (a) { return a.uid; }) });
        break;
      }
    }
    this.fire('skill', { uid: u.uid, template: cast.template, targets: targets.map(function (x) { return x.uid; }) });
  };

  Battle.prototype.updateUnit = function (u, dt) {
    var t = this.time, i;
    if (u.stunT > 0) u.stunT = Math.max(0, u.stunT - dt);
    for (i = u.atkBuffs.length - 1; i >= 0; i--) {
      var bf = u.atkBuffs[i];
      if (bf.t !== Infinity) { bf.t -= dt; if (bf.t <= 0) u.atkBuffs.splice(i, 1); }
    }
    if (u.defDownT > 0) { u.defDownT -= dt; if (u.defDownT <= 0) u.defDown = 0; }
    for (i = u.layers.length - 1; i >= 0; i--) {
      var L = u.layers[i];
      if (L.t !== Infinity) { L.t -= dt; if (L.t <= 0) { u.layers.splice(i, 1); this.fire('shieldEnd', { uid: u.uid }); } }
    }
    if (u.atkCd > 0) u.atkCd -= dt;
    if (u.regen > 0 && u.hp < u.maxHp) u.hp = Math.min(u.maxHp, u.hp + u.maxHp * u.regen * dt);   // 灵兽
    if (t - u.lastHitT <= 1.0) addRage(u, 5 * u.rageMul * dt);                  // 受击每秒 +5
    if (u.stunT > 0) {                                                         // 硬控：打断施法（不退怒），等待解除
      if (u.castT > 0) { u.castT = 0; u.cast = null; this.fire('castCancel', { uid: u.uid }); }
      return;
    }
    if (u.castT > 0) {
      u.castT -= dt;
      if (u.castT <= 0) { var c = u.cast; u.cast = null; u.castT = 0; this.applySkill(u, c); }
      return;
    }
    if (u.moving) { u.moveT -= dt; if (u.moveT <= 0) { u.moving = false; u.moveT = 0; } return; }
    var tgt = null;
    if (u.target >= 0) {                              // 已贴身的当前目标无需重新寻路
      var cur = this.byUid(u.target);
      if (cur && !cur.dead && hexDist(u.c, u.r, cur.c, cur.r) === 1) tgt = { unit: cur, dist: 1, firstStep: null };
    }
    if (!tgt) tgt = this.findTarget(u);
    var needsEnemy = u.template === '单体爆发' || u.template === '范围伤害' || u.template === '控制';
    if (u.rage >= JZ.RAGE_MAX && (tgt || !needsEnemy)) { this.startCast(u, tgt); return; }
    if (!tgt) return;
    u.target = tgt.unit.uid;
    if (tgt.dist === 1) {
      if (u.atkCd <= 0) this.basicAttack(u, tgt.unit);
    } else if (tgt.firstStep) {
      this.occ[cellOf(u)] = null;
      u.mc = u.c; u.mr = u.r; u.c = tgt.firstStep[0]; u.r = tgt.firstStep[1];
      this.occ[cellOf(u)] = u;
      u.moving = true; u.moveT = JZ.MOVE_TIME;
      this.fire('move', { uid: u.uid });
    }
  };

  Battle.prototype.step = function () {
    if (this.done) return;
    this.tick++;
    this.time = this.tick * DT;
    if (!this.frenzy && this.time >= JZ.FRENZY_AT - 1e-9) { this.frenzy = true; this.fire('frenzy', {}); }
    var order = (this.tick & 1) ? this.units : this.units.slice().reverse();    // 交替先手，避免固定顺序偏差
    for (var i = 0; i < order.length; i++) if (!order[i].dead) this.updateUnit(order[i], DT);
    var a = 0, e = 0;
    for (var j = 0; j < this.units.length; j++) if (!this.units[j].dead) { if (this.units[j].side === 0) a++; else e++; }
    if (a === 0 || e === 0 || this.tick >= MAX_TICKS) {
      this.done = true;
      this.result = {
        winner: (a === 0 && e === 0) ? -1 : (a === 0 ? 1 : (e === 0 ? 0 : -1)),
        remaining: a === 0 ? e : a,
        timeout: a > 0 && e > 0,
        time: this.time
      };
      this.fire('end', this.result);
    }
  };

  Battle.prototype.run = function () { while (!this.done) this.step(); return this.result; };

  JZ.Battle = Battle;
  JZ.MOVE_TIME = JZ.MOVE_TIME;
})(typeof window !== 'undefined' ? window : globalThis);
