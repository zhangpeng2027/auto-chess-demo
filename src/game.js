/* 极无双自走棋 试玩 Demo —— 对局规则：经济、共享牌库、商店、合成、配对、镜像、结算、假人 AI
 * 对应策划案 §01/§02/§04/§06/§08。不依赖浏览器。 */
(function (root) {
  'use strict';
  var JZ = root.JZ, H = JZ.HERO_BY_ID;
  var key = JZ.key;

  function lexLess(a, b) { for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; }
  function pk(a, b) { return a < b ? a + '-' + b : b + '-' + a; }
  function perfectMatchings(ids) {
    if (!ids.length) return [[]];
    var out = [], first = ids[0];
    for (var i = 1; i < ids.length; i++) {
      var rest = ids.slice(1).filter(function (_, j) { return j !== i - 1; });
      perfectMatchings(rest).forEach(function (m) { out.push([[first, ids[i]]].concat(m)); });
    }
    return out;
  }
  var FRONT = { '护国盾': 0, '万人敌': 1, '一骑讨': 1, '鬼谷子': 2 };

  function Game(opts) {
    opts = opts || {};
    this.seed = (opts.seed === undefined ? (Date.now() & 0x7fffffff) : opts.seed) >>> 0;
    this.rng = JZ.mulberry32(this.seed);
    this.round = 0;
    this.phase = 'event';                       // event → prep → battle → result → … → over
    this.pool = {};
    var self = this;
    JZ.HEROES.forEach(function (h) { self.pool[h.id] = JZ.COST_COPIES[h.cost]; });
    this.poolTotal = JZ.poolTotal();
    var names = ['你', '假人·甲', '假人·乙', '假人·丙'];
    var personas = [null, '猛攻', '合成', '均衡'];
    this.players = names.map(function (n, i) {
      return {
        id: i, name: n, isHuman: i === 0, persona: personas[i],
        hp: JZ.START_HP, gold: 0, alive: true, level: 1, xp: 0,
        bench: [null, null, null, null, null, null], board: {}, shop: [null, null, null, null, null],
        wins: 0, losses: 0, draws: 0, dmgDealt: 0,
        mirrorCount: 0, mirrorWins: 0, mirrorLosses: 0,
        lastOpp: -1, lastRealOpp: -1, elimRound: 0, place: 0, bought: 0, threeStars: 0
      };
    });
    this.human = this.players[0];
    this.uidSeq = 1;
    this.met = {};                              // 本周期内已交手记录 'a-b' → 回合
    this.pairing = null;
    this.event = null;
    this.eventState = null;
    this.battles = [];
    this.lastResults = null;
    this.over = false;
    this.ranking = null;
    this.onBattleEvent = null;
    this.startEventPhase();
  }

  /* ================= 开局事件 ================= */
  Game.prototype.startEventPhase = function () {
    var pool = JZ.EVENTS.slice(), cands = [];
    while (cands.length < 3) cands.push(pool.splice(Math.floor(this.rng() * pool.length), 1)[0]);
    var votes = this.players.map(function () { return -1; });
    for (var i = 1; i < this.players.length; i++) votes[i] = Math.floor(this.rng() * 3);
    this.eventState = { candidates: cands, votes: votes, count: null, chosen: -1, resolved: false };
    this.phase = 'event';
  };
  Game.prototype.voteEvent = function (idx) {
    var es = this.eventState;
    if (es.resolved) return es;
    es.votes[0] = idx;
    var count = [0, 0, 0];
    es.votes.forEach(function (v) { if (v >= 0) count[v]++; });
    var max = Math.max.apply(null, count);
    var tied = [0, 1, 2].filter(function (i) { return count[i] === max; });   // 平票仅在并列项中随机
    es.chosen = tied[Math.floor(this.rng() * tied.length)];
    es.count = count; es.resolved = true;
    this.event = es.candidates[es.chosen];
    return es;
  };

  /* ================= 牌库 / 商店 ================= */
  Game.prototype.tierStock = function (cost) {
    var s = 0;
    for (var i = 0; i < JZ.HEROES.length; i++) if (JZ.HEROES[i].cost === cost) s += this.pool[JZ.HEROES[i].id];
    return s;
  };
  Game.prototype.pickFromTier = function (cost) {
    var d, c, cand, tier = 0;
    if (this.tierStock(cost) > 0) tier = cost;
    else {
      for (d = 1; d <= 3 && !tier; d++) {             // 无货时顺延到最近有货费用
        cand = [];
        if (cost - d >= 1 && this.tierStock(cost - d) > 0) cand.push(cost - d);
        if (cost + d <= 4 && this.tierStock(cost + d) > 0) cand.push(cost + d);
        if (cand.length) tier = cand[Math.floor(this.rng() * cand.length)];
      }
    }
    if (!tier) return null;                           // 四档都空：该格为空，不补牌
    var x = this.rng() * this.tierStock(tier);
    for (var i = 0; i < JZ.HEROES.length; i++) {
      c = JZ.HEROES[i];
      if (c.cost !== tier) continue;
      x -= this.pool[c.id];
      if (x < 0) return c.id;
    }
    return null;
  };
  /* 生成 5 格商店：先抽费用，再在该费用仍有库存的主将中按份数等概率抽取 */
  Game.prototype.rollShop = function (p) {
    var odds = JZ.shopOdds(Math.max(1, this.round)), shop = [];
    for (var i = 0; i < JZ.SHOP_SLOTS; i++) {
      var x = this.rng() * 100, cost = 4, acc = 0;
      for (var c = 0; c < 4; c++) { acc += odds[c]; if (x < acc) { cost = c + 1; break; } }
      shop.push(this.pickFromTier(cost));
    }
    p.shop = shop;
  };

  /* ================= 单位查询 ================= */
  Game.prototype.unitsOf = function (p) {
    var out = [];
    Object.keys(p.board).forEach(function (k) { out.push(p.board[k]); });
    out.sort(function (a, b) { return a.r - b.r || a.c - b.c; });
    for (var i = 0; i < p.bench.length; i++) if (p.bench[i]) out.push(p.bench[i]);
    return out;
  };
  Game.prototype.boardCount = function (p) { return Object.keys(p.board).length; };
  Game.prototype.findUnit = function (p, uid) {
    var all = this.unitsOf(p);
    for (var i = 0; i < all.length; i++) if (all[i].uid === uid) return all[i];
    return null;
  };
  Game.prototype.lineup = function (p) {
    var out = [];
    Object.keys(p.board).forEach(function (k) { var u = p.board[k]; out.push({ heroId: u.heroId, star: u.star, c: u.c, r: u.r }); });
    out.sort(function (a, b) { return a.r - b.r || a.c - b.c; });
    return out;
  };
  Game.prototype.removeUnit = function (p, u) {
    if (u.loc === 'bench') { if (p.bench[u.slot] === u) p.bench[u.slot] = null; }
    else { var k = key(u.c, u.r); if (p.board[k] === u) delete p.board[k]; }
  };
  Game.prototype.locate = function (u) { return u.loc === 'board' ? { type: 'hex', c: u.c, r: u.r } : { type: 'bench', i: u.slot }; };
  Game.prototype.place = function (p, u, t) {
    this.removeUnit(p, u);
    if (t.type === 'hex') { u.loc = 'board'; u.c = t.c; u.r = t.r; p.board[key(t.c, t.r)] = u; }
    else { u.loc = 'bench'; u.slot = t.i; p.bench[t.i] = u; }
  };
  Game.prototype.findTwin = function (p, heroId, star, allowBoard) {
    var all = this.unitsOf(p);
    for (var i = 0; i < all.length; i++) {
      var u = all[i];
      if (u.heroId === heroId && u.star === star && u.star < 3 && (allowBoard || u.loc === 'bench')) return u;
    }
    return null;
  };

  /* ================= 购买 / 合成 / 出售 ================= */
  Game.prototype.canBuy = function (p, slot) {
    var id = p.shop[slot];
    if (!id) return { ok: false, reason: '这一格是空的' };
    var h = H[id];
    if (this.pool[id] <= 0) return { ok: false, reason: '牌库中「' + h.id + '」已被买空' };
    if (p.gold < h.cost) return { ok: false, reason: '金币不足（需要 ' + h.cost + '，当前 ' + p.gold + '）' };
    var twin = this.findTwin(p, id, 1, this.phase !== 'battle');   // 战斗阶段只处理备战席内部合成
    if (!twin && p.bench.indexOf(null) < 0) return { ok: false, reason: '备战席已满，先出售或合成腾出空位' };
    return { ok: true, hero: h, twin: twin };
  };
  Game.prototype.buy = function (p, slot) {
    var chk = this.canBuy(p, slot);
    if (!chk.ok) return chk;
    var h = chk.hero, unit;
    p.gold -= h.cost; this.pool[h.id]--; p.bought++;
    if (chk.twin) {
      unit = chk.twin; unit.star++; p.gold += JZ.MERGE_REFUND;
      if (unit.star === 3) p.threeStars++;
    } else {
      unit = { uid: this.uidSeq++, heroId: h.id, star: 1, loc: 'bench', slot: p.bench.indexOf(null), c: 0, r: 0 };
      p.bench[unit.slot] = unit;
    }
    this.rollShop(p);                                              // 买一张换一手：整店刷新
    var merges = this.autoMerge(p, this.phase !== 'battle');
    if (merges.length) unit = this.findUnit(p, merges[merges.length - 1].keep) || unit;
    return { ok: true, unit: unit, merged: !!chk.twin, merges: merges, hero: h };
  };
  /* 同名同星自动合并；优先保留场上的，其次备战席。每次合成返还 1 金 */
  Game.prototype.autoMerge = function (p, allowBoard) {
    var merges = [], self = this;
    for (var guard = 0; guard < 24; guard++) {
      var all = this.unitsOf(p).filter(function (u) { return u.star < 3 && (allowBoard || u.loc === 'bench'); });
      var found = null;
      for (var i = 0; i < all.length && !found; i++) {
        for (var j = i + 1; j < all.length; j++) {
          if (all[i].heroId === all[j].heroId && all[i].star === all[j].star) { found = [all[i], all[j]]; break; }
        }
      }
      if (!found) break;
      var keep = found[0], eat = found[1];
      self.removeUnit(p, eat);
      keep.star++; p.gold += JZ.MERGE_REFUND;
      if (keep.star === 3) p.threeStars++;
      merges.push({ keep: keep.uid, eat: eat.uid, heroId: keep.heroId, star: keep.star });
    }
    return merges;
  };
  Game.prototype.sell = function (p, u) {
    if (this.phase === 'battle' && u.loc !== 'bench') return { ok: false, reason: '战斗阶段只能出售备战席主将' };
    if (this.phase !== 'prep' && this.phase !== 'battle') return { ok: false, reason: '当前阶段不能出售' };
    var h = H[u.heroId], price = JZ.sellPrice(h.cost, u.star);
    this.removeUnit(p, u);
    p.gold += price;
    this.pool[h.id] += JZ.starCopies(u.star);                    // 卖出按份数回到共享牌库
    return { ok: true, price: price };
  };

  /* ================= 等级/经验（买人口） ================= */
  Game.prototype.grantXp = function (p, amt) {
    p.xp += amt;
    while (p.level < JZ.MAX_POP && p.xp >= JZ.XP_NEED[p.level]) { p.xp -= JZ.XP_NEED[p.level]; p.level++; }
    if (p.level >= JZ.MAX_POP) p.xp = 0;
    return p.level;
  };
  Game.prototype.buyXp = function (p) {
    if (this.phase !== 'prep') return { ok: false, reason: '只能准备阶段购买经验' };
    if (!p.alive) return { ok: false, reason: '已出局' };
    if (p.level >= JZ.MAX_POP) return { ok: false, reason: '已达最高人口' };
    if (p.gold < JZ.XP_BUY_COST) return { ok: false, reason: '金币不足' };
    p.gold -= JZ.XP_BUY_COST;
    var before = p.level;
    this.grantXp(p, JZ.XP_BUY_GAIN);
    return { ok: true, level: p.level, leveled: p.level > before };
  };

  /* ================= 站位 ================= */
  Game.prototype.moveUnit = function (p, u, t) {
    if (this.phase === 'battle' && u.loc !== 'bench') return { ok: false, reason: '战斗阶段场上站位已锁定' };
    if (this.phase !== 'prep' && this.phase !== 'battle') return { ok: false, reason: '当前阶段不能调整站位' };
    var other, from;
    if (t.type === 'hex') {
      if (t.r < JZ.OWN_ROW_FROM || t.r >= JZ.ROWS || t.c < 0 || t.c >= JZ.COLS) return { ok: false, reason: '只能部署在己方半场（下 4 行）' };
      other = p.board[key(t.c, t.r)];
      if (other === u) return { ok: true };
      var cap = JZ.popCap(p);
      if (u.loc === 'bench' && !other && this.boardCount(p) >= cap) return { ok: false, reason: '上阵人数已达上限（' + cap + '/' + cap + '）' };
      from = this.locate(u);
      this.place(p, u, t);
      if (other) this.place(p, other, from);
      return { ok: true, swapped: !!other };
    }
    if (t.type === 'bench') {
      if (t.i < 0 || t.i >= JZ.BENCH_SLOTS) return { ok: false, reason: '无效格子' };
      other = p.bench[t.i];
      if (other === u) return { ok: true };
      from = this.locate(u);
      this.place(p, u, t);
      if (other) this.place(p, other, from);
      return { ok: true, swapped: !!other };
    }
    return { ok: false, reason: '无效目标' };
  };
  /* 开战自动补位：备战席右→左，己方最后一排（最远离敌人）右→左的空位，一次补位 */
  Game.prototype.autoFill = function (p) {
    var cap = JZ.popCap(p), n = this.boardCount(p);
    for (var i = JZ.BENCH_SLOTS - 1; i >= 0 && n < cap; i--) {
      var u = p.bench[i];
      if (!u) continue;
      var done = false;
      for (var r = JZ.ROWS - 1; r >= JZ.OWN_ROW_FROM && !done; r--) {
        for (var c = JZ.COLS - 1; c >= 0 && !done; c--) {
          if (!p.board[key(c, r)]) { this.place(p, u, { type: 'hex', c: c, r: r }); n++; done = true; }
        }
      }
    }
  };

  /* ================= 配对（§2.7 / §2.8） ================= */
  Game.prototype.makePairing = function () {
    var self = this;
    var alive = this.players.filter(function (p) { return p.alive; }).map(function (p) { return p.id; });
    var metOf = function (a, b) { return self.met[pk(a, b)] || 0; };
    var pairs = [], mirror = null;
    if (alive.length >= 4) {
      var matchings = perfectMatchings(alive);
      var ok = matchings.filter(function (m) { return m.every(function (pr) { return !metOf(pr[0], pr[1]); }); });
      if (!ok.length) { this.met = {}; ok = matchings; }                      // 周期内全部交手过 → 新周期
      var noRepeat = ok.filter(function (m) {
        return m.every(function (pr) { return self.players[pr[0]].lastRealOpp !== pr[1]; });
      });
      if (noRepeat.length) ok = noRepeat;                                      // 优先避免与上一回合相同的对手
      var m2 = ok[Math.floor(this.rng() * ok.length)];
      m2.forEach(function (pr) { pairs.push(pr); });
    } else if (alive.length === 3) {
      var cand = [[alive[0], alive[1]], [alive[0], alive[2]], [alive[1], alive[2]]];
      var ok3 = cand.filter(function (pr) { return !metOf(pr[0], pr[1]); });
      if (!ok3.length) { this.met = {}; ok3 = cand; }
      var best = null, bestS = null;
      ok3.forEach(function (pr) {
        var c = alive.find(function (x) { return x !== pr[0] && x !== pr[1]; });
        var s = [self.players[c].mirrorCount, metOf(pr[0], pr[1]), self.rng()];   // 镜像次数少者优先承担镜像 → 最久未交手 → 随机
        if (!bestS || lexLess(s, bestS)) { bestS = s; best = [pr[0], pr[1], c]; }
      });
      pairs.push([best[0], best[1]]);
      var c2 = best[2];
      var owners = alive.filter(function (x) { return x !== c2; });
      var pref = owners.filter(function (o) { return o !== self.players[c2].lastOpp; });
      var pickFrom = pref.length ? pref : owners;
      mirror = { challenger: c2, owner: pickFrom[Math.floor(this.rng() * pickFrom.length)] };
    } else if (alive.length === 2) {
      pairs.push([alive[0], alive[1]]);
    }
    this.pairing = { pairs: pairs, mirror: mirror, alive: alive };
    return this.pairing;
  };
  Game.prototype.humanMatch = function () {
    var pr = this.pairing;
    if (!pr) return null;
    for (var i = 0; i < pr.pairs.length; i++) {
      var a = pr.pairs[i][0], b = pr.pairs[i][1];
      if (a === 0 || b === 0) return { kind: 'real', opp: a === 0 ? b : a };
    }
    if (pr.mirror && pr.mirror.challenger === 0) return { kind: 'mirror', opp: pr.mirror.owner };
    if (pr.mirror && pr.mirror.owner === 0) return { kind: 'mirrored', opp: pr.mirror.challenger };
    return null;
  };

  /* ================= 回合流程 ================= */
  Game.prototype.startRound = function () {
    this.round++;
    var gold = JZ.goldFor(this.round), self = this;
    this.players.forEach(function (p) {
      if (!p.alive) return;
      p.gold += gold;
      self.grantXp(p, JZ.XP_FREE);                                 // 每回合免费经验
    });
    if (this.round === 1) this.players.forEach(function (p) { self.rollShop(p); });
    this.pairing = this.makePairing();
    this.battles = [];
    this.lastResults = null;
    this.players.forEach(function (p) { if (p.alive && !p.isHuman) self.botPrep(p); });   // 假人先完成准备
    this.players.forEach(function (p) { if (p.alive) self.autoMerge(p, true); });        // 延后的合成在准备阶段开始时统一处理
    this.phase = 'prep';
    return this.pairing;
  };

  Game.prototype.beginBattle = function () {
    if (this.phase !== 'prep') return false;
    var self = this;
    this.players.forEach(function (p) { if (p.alive) self.autoFill(p); });
    var pr = this.pairing;
    this.battles = [];
    var mk = function (bt, lineA, lineB) {
      var battle = new JZ.Battle({
        allies: lineA, enemies: JZ.mirrorLineup(lineB), event: self.event,
        seed: Math.floor(self.rng() * 4294967296)
      });
      battle.emit = function (type, data, t, b) { if (self.onBattleEvent) self.onBattleEvent(bt, type, data, t, b); };
      bt.battle = battle;
      self.battles.push(bt);
    };
    pr.pairs.forEach(function (pair) {
      var a = pair[0], b = pair[1];
      if (b === 0) { var tmp = a; a = b; b = tmp; }                 // 玩家固定为下方（side 0）
      mk({ kind: 'real', a: a, b: b, done: false }, self.lineup(self.players[a]), self.lineup(self.players[b]));
      self.met[pk(a, b)] = self.round;
      self.players[a].lastOpp = b; self.players[b].lastOpp = a;
      self.players[a].lastRealOpp = b; self.players[b].lastRealOpp = a;
    });
    if (pr.mirror) {
      var c = pr.mirror.challenger, o = pr.mirror.owner;
      mk({ kind: 'mirror', a: c, b: o, done: false }, self.lineup(self.players[c]), self.lineup(self.players[o]));
      self.players[c].lastOpp = o;
      self.players[c].mirrorCount++;
    }
    this.phase = 'battle';
    return true;
  };

  Game.prototype.stepBattles = function (n) {
    for (var i = 0; i < this.battles.length; i++) {
      var bt = this.battles[i], k = 0;
      while (!bt.battle.done && k < n) { bt.battle.step(); k++; }
      if (bt.battle.done) bt.done = true;
    }
  };
  Game.prototype.humanBattle = function () {
    for (var i = 0; i < this.battles.length; i++) if (this.battles[i].a === 0 || this.battles[i].b === 0) return this.battles[i];
    return null;
  };
  Game.prototype.allBattlesDone = function () {
    for (var i = 0; i < this.battles.length; i++) if (!this.battles[i].done) return false;
    return true;
  };

  /* 结算：败方扣血 = 本回合基础扣血 + ceil(胜方场上剩余主将数 / 2)；平局双方各扣基础扣血 */
  Game.prototype.settle = function () {
    if (this.phase !== 'battle' || !this.allBattlesDone()) return null;
    var self = this;
    var base = JZ.baseDamage(this.round);
    var res = { round: this.round, base: base, items: [], eliminated: [], guarantee: this.round >= JZ.GUARANTEE_ROUND };
    var preHp = {};
    this.players.forEach(function (p) { preHp[p.id] = p.hp; });
    this.battles.forEach(function (bt) {
      var r = bt.battle.result, A = self.players[bt.a], B = self.players[bt.b];
      if (bt.kind === 'real') {
        if (r.winner === -1) {
          A.hp -= base; B.hp -= base; A.draws++; B.draws++;
          res.items.push({ kind: 'real', a: bt.a, b: bt.b, winner: -1, dmg: base, base: base, extra: 0, remaining: 0, timeout: r.timeout });
        } else {
          var W = r.winner === 0 ? A : B, L = r.winner === 0 ? B : A;
          var extra = Math.ceil(r.remaining / 2), dmg = base + extra;
          L.hp -= dmg; W.wins++; L.losses++; W.dmgDealt += dmg;
          res.items.push({ kind: 'real', a: bt.a, b: bt.b, winner: W.id, loser: L.id, dmg: dmg, base: base, extra: extra, remaining: r.remaining, timeout: false });
        }
      } else {                                                       // 镜像：只对挑战者结算，镜像主不扣血不记胜
        if (r.winner === -1) {
          A.hp -= base; A.mirrorLosses++;
          res.items.push({ kind: 'mirror', a: bt.a, b: bt.b, winner: -1, dmg: base, base: base, extra: 0, remaining: 0, timeout: r.timeout });
        } else if (r.winner === 0) {
          A.mirrorWins++;
          res.items.push({ kind: 'mirror', a: bt.a, b: bt.b, winner: bt.a, dmg: 0, base: base, extra: 0, remaining: r.remaining, timeout: false });
        } else {
          var ex = Math.ceil(r.remaining / 2), dm = base + ex;
          A.hp -= dm; A.mirrorLosses++;
          res.items.push({ kind: 'mirror', a: bt.a, b: bt.b, winner: bt.b, dmg: dm, base: base, extra: ex, remaining: r.remaining, timeout: false });
        }
      }
    });
    var newly = this.players.filter(function (p) { return p.alive && p.hp <= 0; });
    var survivors = this.players.filter(function (p) { return p.alive && p.hp > 0; });
    if (newly.length) {
      if (!survivors.length) {
        /* 同归于尽：先比未截断生命，再比开战前生命；都相同则并列（§2.6） */
        var cmp = function (x, y) { return (y.hp - x.hp) || (preHp[y.id] - preHp[x.id]); };
        newly.sort(function (x, y) { return cmp(x, y) || (newly.length > 2 ? ((y.wins - x.wins) || (y.dmgDealt - x.dmgDealt)) : 0); });
        var place = 1;
        newly.forEach(function (p, i) {
          if (i > 0 && cmp(p, newly[i - 1]) !== 0) place = i + 1;
          p.alive = false; p.elimRound = self.round; p.place = place;
        });
        this.over = true;
      } else {
        /* 正常淘汰：同回合淘汰按 扣血前生命 → 累计胜场 → 累计造成统帅伤害 排序 */
        newly.sort(function (x, y) { return (preHp[x.id] - preHp[y.id]) || (x.wins - y.wins) || (x.dmgDealt - y.dmgDealt); });
        newly.forEach(function (p, i) { p.alive = false; p.elimRound = self.round; p.place = survivors.length + 1 + i; });
        if (survivors.length === 1) { survivors[0].place = 1; this.over = true; }
      }
      res.eliminated = newly.map(function (p) { return p.id; });
    }
    this.lastResults = res;
    this.phase = 'result';
    return res;
  };

  Game.prototype.nextRound = function () {
    if (this.phase !== 'result') return false;
    if (this.over) { this.finish(); return false; }
    this.startRound();
    return true;
  };
  Game.prototype.finish = function () {
    this.phase = 'over';
    this.ranking = this.players.slice().sort(function (a, b) { return a.place - b.place || b.hp - a.hp; });
    return this.ranking;
  };
  /* 玩家淘汰后：把剩余回合在后台快进到底 */
  Game.prototype.fastForward = function () {
    var guard = 0;
    while (!this.over && guard++ < 60) {
      this.startRound(); this.beginBattle(); this.stepBattles(1e9); this.settle();
    }
    return this.finish();
  };

  /* ================= 假人 AI ================= */
  Game.prototype.unitValue = function (u) { return H[u.heroId].cost * JZ.starCopies(u.star); };
  Game.prototype.botPrep = function (p) {
    var cap = JZ.popCap(p), self = this;
    while (p.gold >= JZ.XP_BUY_COST + 4 && p.level < JZ.MAX_POP) {  // 存 4 金余量时优先升人口
      if (!this.buyXp(p).ok) break;
    }
    for (var guard = 0; guard < 40; guard++) {
      var owned = this.unitsOf(p), n1 = {}, n2 = {};
      owned.forEach(function (u) { if (u.star === 1) n1[u.heroId] = 1; else if (u.star === 2) n2[u.heroId] = 1; });
      var best = -1, bestScore = 0;
      for (var i = 0; i < JZ.SHOP_SLOTS; i++) {
        var id = p.shop[i];
        if (!id) continue;
        var h = H[id];
        if (h.cost > p.gold || this.pool[id] <= 0) continue;
        var merge = !!n1[id], score = h.cost * 10;
        if (merge) score += 22;
        if (merge && n2[id]) score += 30;
        if (p.persona === '猛攻') score += h.cost * 4;
        if (p.persona === '合成' && (n1[id] || n2[id])) score += 15;
        if (!merge && h.cost === 1 && owned.length >= cap + 1) continue;      // 不买用不上的 1 费
        if (score > bestScore) { bestScore = score; best = i; }
      }
      if (best < 0) break;
      var bid = p.shop[best];
      if (!n1[bid] && p.bench.indexOf(null) < 0 && !this.botMakeRoom(p, H[bid].cost)) break;
      if (!this.buy(p, best).ok) break;
    }
    while (p.gold >= JZ.XP_BUY_COST && p.level < JZ.MAX_POP) {      // 购物后剩余金币全部投入经验
      if (!this.buyXp(p).ok) break;
    }
    this.botDeploy(p);
    void self;
  };
  Game.prototype.botMakeRoom = function (p, cost) {
    var weak = null;
    for (var i = 0; i < p.bench.length; i++) {
      var u = p.bench[i];
      if (u && (!weak || this.unitValue(u) < this.unitValue(weak))) weak = u;
    }
    if (!weak || this.unitValue(weak) >= cost) return false;
    return this.sell(p, weak).ok;
  };
  Game.prototype.botDeploy = function (p) {
    var cap = JZ.popCap(p), self = this;
    var all = this.unitsOf(p);
    all.sort(function (a, b) { return self.unitValue(b) - self.unitValue(a) || H[b.heroId].cost - H[a.heroId].cost || a.uid - b.uid; });
    var chosen = all.slice(0, cap);
    chosen.sort(function (a, b) { return FRONT[H[a.heroId].type] - FRONT[H[b.heroId].type] || self.unitValue(b) - self.unitValue(a) || a.uid - b.uid; });
    var flip = p.id % 2 === 0;
    var cols = flip ? [3, 2, 4, 1, 5, 0] : [2, 3, 1, 4, 0, 5];
    var rowOf = { 0: 4, 1: 5, 2: 6 };                                       // 盾在前排，战在中排，谋在后排
    p.board = {};
    all.forEach(function (u) { u.loc = 'bench'; });
    var used = {};
    chosen.forEach(function (u) {
      var row = rowOf[FRONT[H[u.heroId].type]], c = -1;
      for (var i = 0; i < cols.length; i++) { var k = row + ':' + cols[i]; if (!used[k]) { used[k] = 1; c = cols[i]; break; } }
      if (c < 0) { for (var r = 4; r < JZ.ROWS && c < 0; r++) for (var j = 0; j < cols.length && c < 0; j++) { var k2 = r + ':' + cols[j]; if (!used[k2]) { used[k2] = 1; c = cols[j]; row = r; } } }
      u.loc = 'board'; u.c = c; u.r = row;
    });
    var bi = 0;
    all.forEach(function (u) {
      if (u.loc === 'board') { p.board[key(u.c, u.r)] = u; }
      else { u.loc = 'bench'; u.slot = bi; p.bench[bi++] = u; }
    });
    for (var x = bi; x < JZ.BENCH_SLOTS; x++) p.bench[x] = null;
  };

  JZ.Game = Game;
})(typeof window !== 'undefined' ? window : globalThis);
