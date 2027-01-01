/* 无头回归测试：4 个假人跑完整局，校验规则不变量与节奏指标。
 * 用法：node test/headless.js [局数] */
'use strict';
const path = require('path');
const src = path.join(__dirname, '..', 'src');
require(path.join(src, 'data.js'));
require(path.join(src, 'sim.js'));
require(path.join(src, 'game.js'));
const JZ = globalThis.JZ, H = JZ.HERO_BY_ID;

const N = parseInt(process.argv[2] || '300', 10);
let fail = 0;
function check(cond, msg) { if (!cond) { fail++; if (fail < 20) console.error('  ✗ ' + msg); } }

function invariants(g, tag) {
  let owned = 0;
  for (const p of g.players) {
    check(p.gold >= 0, `${tag} 金币为负 ${p.name} ${p.gold}`);
    check(p.bench.filter(Boolean).length <= 6, `${tag} 备战席超限`);
    check(g.boardCount(p) <= JZ.popCap(p), `${tag} 上阵超人口 ${p.name} ${g.boardCount(p)} > ${JZ.popCap(p)}`);
    check(p.level >= 1 && p.level <= JZ.MAX_POP && p.xp >= 0, `${tag} 等级/经验非法 ${p.name} lv${p.level} xp${p.xp}`);
    const seen = new Set();
    for (const u of g.unitsOf(p)) {
      check(u.loc === 'bench' || (u.r >= 4 && u.r < 8 && u.c >= 0 && u.c < 6), `${tag} 棋子越界`);
      if (u.loc === 'bench') check(p.bench[u.slot] === u, `${tag} 备战席索引错位`);
      else check(p.board[JZ.key(u.c, u.r)] === u, `${tag} 棋盘索引错位`);
      const k = u.heroId + u.star;
      check(!(seen.has(k) && u.star < 3), `${tag} 存在未合成的同名同星 ${p.name} ${k}`);
      seen.add(k);
      owned += JZ.starCopies(u.star);
    }
  }
  let pool = 0;
  for (const h of JZ.HEROES) { check(g.pool[h.id] >= 0, `${tag} 牌库为负 ${h.id}`); pool += g.pool[h.id]; }
  check(pool + owned === g.poolTotal, `${tag} 牌库不守恒 pool=${pool} owned=${owned}`);
}

const stat = { rounds: [], guarantee: 0, draws: 0, battles: 0, timeouts: 0, battleTime: [], three: { 1: 0, 2: 0, 3: 0, 4: 0 }, wins: [0, 0, 0, 0], castTpl: {}, typeSeen: {}, hpLoss: [] };

for (let n = 0; n < N; n++) {
  const g = new JZ.Game({ seed: 1000 + n });
  g.players[0].isHuman = false;                       // 4 个假人
  g.voteEvent(0);
  let guard = 0;
  while (!g.over && guard++ < 40) {
    g.startRound();
    invariants(g, `seed${n} r${g.round} prep`);
    g.beginBattle();
    for (const bt of g.battles) {
      const b = bt.battle;
      b.emit = (type, d) => {
        if (type === 'cast') stat.castTpl[d.template] = (stat.castTpl[d.template] || 0) + 1;
      };
      for (const u of b.units) stat.typeSeen[u.type] = 1;
    }
    g.stepBattles(1e9);
    const res = g.settle();
    for (const bt of g.battles) {
      const r = bt.battle.result;
      stat.battles++;
      if (r.winner === -1) stat.draws++;
      if (r.timeout) stat.timeouts++;
      stat.battleTime.push(r.time);
    }
    for (const it of res.items) if (it.dmg) stat.hpLoss.push(it.dmg);
    invariants(g, `seed${n} r${g.round} result`);
    if (g.over) break;
  }
  check(g.over, `seed${n} 未结束`);
  const alive = g.players.filter(p => p.alive);
  check(alive.length <= 1, `seed${n} 结束时多人存活`);
  const first = g.players.filter(p => p.place === 1);
  check(first.length >= 1, `seed${n} 无第一名`);
  first.forEach(p => stat.wins[p.id]++);
  stat.rounds.push(g.round);
  if (g.round >= 10) stat.guarantee++;
  for (const p of g.players) for (const u of g.unitsOf(p)) if (u.star === 3) stat.three[H[u.heroId].cost]++;
}

const avg = a => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const sorted = stat.rounds.slice().sort((a, b) => a - b);
console.log(`局数 ${N}，失败断言 ${fail}`);
console.log(`平均结束回合 ${avg(stat.rounds).toFixed(2)}，P50 ${sorted[Math.floor(N * 0.5)]}，P90 ${sorted[Math.floor(N * 0.9)]}，进入保底阶段 ${(stat.guarantee / N * 100).toFixed(1)}%`);
console.log(`战斗场次 ${stat.battles}，平局 ${(stat.draws / stat.battles * 100).toFixed(1)}%，超时 ${(stat.timeouts / stat.battles * 100).toFixed(1)}%，平均战斗时长 ${avg(stat.battleTime).toFixed(1)}s`);
console.log(`各假人吃鸡率 ${stat.wins.map(w => (w / N * 100).toFixed(1) + '%').join(' / ')}`);
console.log(`三星数量/局 1费 ${(stat.three[1] / N).toFixed(2)}  2费 ${(stat.three[2] / N).toFixed(2)}  3费 ${(stat.three[3] / N).toFixed(2)}  4费 ${(stat.three[4] / N).toFixed(2)}`);
console.log(`技能模板触发次数 ${JSON.stringify(stat.castTpl)}`);
console.log(`类型覆盖 ${Object.keys(stat.typeSeen).join('、')}`);
process.exit(fail ? 1 : 0);
