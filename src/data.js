/* 极无双自走棋 试玩 Demo —— 数据与规则常量（对应《极无双自走棋玩法策划案 V1.8》）
 * 所有数值均取自策划案；本文件不依赖浏览器，可在 Node 中直接加载做无头模拟。 */
(function (root) {
  'use strict';
  var JZ = root.JZ = root.JZ || {};

  /* ---------- 棋盘 ---------- */
  JZ.COLS = 6;            // 6 列
  JZ.ROWS = 8;            // 8 行（错位蜂巢格）
  JZ.OWN_ROW_FROM = 4;    // 己方部署区 = 行 4-7；敌方 = 行 0-3

  /* ---------- 经济 ---------- */
  JZ.SHOP_SLOTS = 5;
  JZ.BENCH_SLOTS = 6;
  JZ.MAX_POP = 6;
  JZ.START_HP = 30;
  JZ.GOLD_CURVE = [5, 6, 7, 7, 8, 8, 9, 9, 10, 10];   // 合计 79 金
  JZ.BASE_DMG = [4, 4, 5, 5, 6, 6, 7, 7, 8, 8];        // 回合基础扣血
  JZ.GUARANTEE_ROUND = 10;                            // 第 10 回合起进入保底阶段
  JZ.GUARANTEE_DMG = 20;                              // 保底阶段每回合基础扣血
  JZ.MERGE_REFUND = 1;                                // 每次合成返还 1 金

  /* ---------- 等级/经验（买人口） ---------- */
  JZ.XP_FREE = 2;                                     // 每回合免费获得的经验
  JZ.XP_BUY_COST = 4;                                 // 购买一次经验的价格
  JZ.XP_BUY_GAIN = 4;                                 // 每次购买获得的经验
  JZ.XP_NEED = [0, 2, 4, 6, 8, 10];                   // 从等级 i 升到 i+1 所需经验（索引 = 当前等级）

  /* ---------- 共享卡池：每名主将的份数（1 费 8 / 2 费 6 / 3 费 4 / 4 费 4，共 130 张） ---------- */
  JZ.COST_COPIES = { 1: 8, 2: 6, 3: 4, 4: 4 };

  /* ---------- 商店费用概率（按“生成时所在轮次”） ---------- */
  JZ.SHOP_ODDS = [
    { max: 2, p: [60, 30, 10, 0] },
    { max: 4, p: [45, 35, 17, 3] },
    { max: 6, p: [35, 35, 20, 10] },
    { max: 99, p: [30, 32, 25, 13] }
  ];

  /* ---------- 基础属性：同费同星完全相同 [攻, 防, 血] ---------- */
  JZ.BASE_STATS = {
    1: [[50, 25, 600], [100, 50, 1200], [200, 100, 2400]],
    2: [[65, 32, 750], [130, 64, 1500], [260, 128, 3000]],
    3: [[80, 40, 900], [160, 80, 1800], [320, 160, 3600]],
    4: [[100, 50, 1100], [200, 100, 2200], [400, 200, 4400]]
  };

  /* ---------- 战斗常量 ---------- */
  JZ.DT = 0.05;              // 模拟步长（秒）
  JZ.ATK_INTERVAL = 0.8;     // 普攻间隔
  JZ.MOVE_TIME = 0.4;        // 移动一格耗时
  JZ.CAST_TIME = 0.4;        // 技能前摇
  JZ.BATTLE_TIME = 30;       // 战斗上限
  JZ.FRENZY_AT = 20;         // 最后 10 秒 Frenzy
  JZ.CRIT = 0.10; JZ.CRIT_DMG = 1.5; JZ.DODGE = 0.05;
  JZ.RAGE_MAX = 100;

  /* ---------- 四种类型被动 ---------- */
  JZ.TYPES = {
    '一骑讨': { color: '#e8833a', short: '骑', desc: '首次普攻造成 200% 伤害，并使目标防御 −20%，持续 3 秒' },
    '护国盾': { color: '#5b9bd5', short: '盾', desc: '开局获得 20% 最大生命护盾；生命低于 50% 时受到伤害 −20%' },
    '万人敌': { color: '#d9534f', short: '敌', desc: '己方每阵亡 1 名主将，自身攻击 +8%（上限 +40%）' },
    '鬼谷子': { color: '#a585e0', short: '谋', desc: '开局随机获得 攻击 / 防御 / 暴击 / 怒气 之一 +15%，持续整场' }
  };

  /* ---------- 六个主动模板（满怒自动释放） ---------- */
  JZ.TEMPLATES = {
    '单体爆发': { color: '#ff7a59', desc: '对当前目标造成 300% 攻击伤害' },
    '范围伤害': { color: '#ff9d3c', desc: '对最多 3 名敌人造成 150% 攻击伤害' },
    '治疗': { color: '#5fd08a', desc: '为生命比例最低的友军回复 200% 攻击的生命' },
    '护盾': { color: '#6fb7ff', desc: '为自身或最低生命友军提供 250% 攻击的护盾，持续 6 秒' },
    '控制': { color: '#f0d24a', desc: '对当前目标造成 120% 攻击伤害并眩晕 1.5 秒' },
    '增益': { color: '#f2b84b', desc: '全体友军攻击 +20%，持续 6 秒' }
  };

  /* ---------- 六线开局事件（全局 buff，对所有玩家同等生效） ---------- */
  JZ.EVENTS = [
    { id: 'shengqi', name: '圣器', tag: '进攻', desc: '全体攻击 +10%', mods: { atk: 0.10 } },
    { id: 'shenqi', name: '神器', tag: '防守', desc: '全体防御 +15%', mods: { def: 0.15 } },
    { id: 'bingzhen', name: '兵阵', tag: '容错', desc: '全体生命 +12%', mods: { hp: 0.12 } },
    { id: 'xinyuan', name: '心源', tag: '爆发', desc: '全体暴击率 +5%、暴击伤害 +10%', mods: { crit: 0.05, critDmg: 0.10 } },
    { id: 'xinghun', name: '星魂', tag: '技能节奏', desc: '全体怒气获取 +20%', mods: { rage: 0.20 } },
    { id: 'lingshou', name: '灵兽', tag: '续航', desc: '全体每秒回复 1% 最大生命', mods: { regen: 0.01 } }
  ];

  /* ---------- 第一阶段 24 将入池名单（国别 / 类型 / 费用 / 推荐模板，见附录一至四） ---------- */
  JZ.HEROES = [
    // 1 费 ×6，每将 8 份
    { id: '关平', faction: '蜀', type: '万人敌', cost: 1, template: '范围伤害' },
    { id: '刘舞婵', faction: '蜀', type: '鬼谷子', cost: 1, template: '控制' },
    { id: '夏侯惇', faction: '魏', type: '一骑讨', cost: 1, template: '单体爆发' },
    { id: '董卓', faction: '群', type: '护国盾', cost: 1, template: '护盾' },
    { id: '张苞', faction: '蜀', type: '护国盾', cost: 1, template: '护盾' },
    { id: '许褚', faction: '魏', type: '护国盾', cost: 1, template: '护盾' },
    // 2 费 ×5，每将 6 份
    { id: '马超', faction: '蜀', type: '一骑讨', cost: 2, template: '单体爆发' },
    { id: '貂蝉', faction: '群', type: '一骑讨', cost: 2, template: '控制' },
    { id: '孟获', faction: '群', type: '护国盾', cost: 2, template: '护盾' },
    { id: '曹操', faction: '魏', type: '万人敌', cost: 2, template: '范围伤害' },
    { id: '大乔', faction: '吴', type: '万人敌', cost: 2, template: '治疗' },
    // 3 费 ×8，每将 4 份
    { id: '张飞', faction: '蜀', type: '一骑讨', cost: 3, template: '单体爆发' },
    { id: '无双·貂蝉', faction: '群', type: '一骑讨', cost: 3, template: '控制' },
    { id: '典韦', faction: '魏', type: '护国盾', cost: 3, template: '护盾' },
    { id: '赵云', faction: '蜀', type: '万人敌', cost: 3, template: '范围伤害' },
    { id: '孙坚', faction: '吴', type: '万人敌', cost: 3, template: '范围伤害' },
    { id: '吕布', faction: '群', type: '万人敌', cost: 3, template: '范围伤害' },
    { id: '诸葛亮', faction: '蜀', type: '鬼谷子', cost: 3, template: '范围伤害' },
    { id: '郭嘉', faction: '魏', type: '鬼谷子', cost: 3, template: '增益' },
    // 4 费 ×5，每将 4 份
    { id: '影·甘宁', faction: '吴', type: '一骑讨', cost: 4, template: '单体爆发' },
    { id: '神·曹仁', faction: '魏', type: '护国盾', cost: 4, template: '护盾' },
    { id: '灵·黄月英', faction: '蜀', type: '万人敌', cost: 4, template: '范围伤害' },
    { id: '仙·荀彧', faction: '魏', type: '鬼谷子', cost: 4, template: '增益' },
    { id: '月·蔡文姬', faction: '群', type: '鬼谷子', cost: 4, template: '治疗' }
  ];
  JZ.HERO_BY_ID = {};
  JZ.HEROES.forEach(function (h) { h.char = h.id.charAt(0); JZ.HERO_BY_ID[h.id] = h; });

  JZ.FACTION_COLORS = { '蜀': '#3fa66b', '魏': '#4a7fd6', '吴': '#d6554a', '群': '#c9a23f' };
  JZ.COST_COLORS = { 1: '#9aa4b2', 2: '#4caf7a', 3: '#4f8fe0', 4: '#b06ae0' };

  /* ---------- 阵营羁绊：上场（棋盘）同国主将人数达标即激活，加成只对该国主将生效 ---------- */
  JZ.FACTION_BONUSES = {
    '蜀': { name: '蜀汉·五虎', tiers: [
      { n: 2, desc: '蜀将攻击 +12%', mods: { atk: 0.12 } },
      { n: 4, desc: '蜀将攻击 +25%', mods: { atk: 0.25 } }
    ] },
    '魏': { name: '曹魏·铁壁', tiers: [
      { n: 2, desc: '魏将防御 +15%', mods: { def: 0.15 } },
      { n: 4, desc: '魏将防御 +30%、生命 +10%', mods: { def: 0.30, hp: 0.10 } }
    ] },
    '吴': { name: '东吴·英魂', tiers: [
      { n: 2, desc: '吴将怒气获取 +30%', mods: { rage: 0.30 } },
      { n: 3, desc: '吴将怒气获取 +60%、开局怒气 +30', mods: { rage: 0.60, initRage: 30 } }
    ] },
    '群': { name: '乱世·群雄', tiers: [
      { n: 2, desc: '群将暴击率 +8%', mods: { crit: 0.08 } },
      { n: 4, desc: '群将暴击率 +15%、暴击伤害 +40%', mods: { crit: 0.15, critDmg: 0.40 } }
    ] }
  };
  /* 计算阵容的羁绊：同名主将（不同星级）只计 1 次；返回各国上阵人数与已激活的最高档列表 */
  JZ.factionSynergy = function (lineup) {
    var counts = {}, seen = {};
    (lineup || []).forEach(function (sp) {
      var h = JZ.HERO_BY_ID[sp.heroId];
      if (!h || seen[sp.heroId]) return;
      seen[sp.heroId] = 1;
      counts[h.faction] = (counts[h.faction] || 0) + 1;
    });
    var active = [];
    for (var fac in JZ.FACTION_BONUSES) {
      var fb = JZ.FACTION_BONUSES[fac], n = counts[fac] || 0, tier = null;
      for (var i = 0; i < fb.tiers.length; i++) if (n >= fb.tiers[i].n) tier = fb.tiers[i];
      if (tier) active.push({ faction: fac, name: fb.name, color: JZ.FACTION_COLORS[fac], count: n, tierN: tier.n, desc: tier.desc, mods: tier.mods });
    }
    return { counts: counts, active: active };
  };

  /* ---------- 规则小工具 ---------- */
  JZ.goldFor = function (round) { return JZ.GOLD_CURVE[Math.min(round, JZ.GOLD_CURVE.length) - 1]; };
  JZ.baseDamage = function (round) { return round >= JZ.GUARANTEE_ROUND ? JZ.GUARANTEE_DMG : JZ.BASE_DMG[round - 1]; };
  JZ.popCap = function (p) { return Math.min(p && p.level ? p.level : 1, JZ.MAX_POP); };
  JZ.shopOdds = function (round) {
    for (var i = 0; i < JZ.SHOP_ODDS.length; i++) if (round <= JZ.SHOP_ODDS[i].max) return JZ.SHOP_ODDS[i].p;
    return JZ.SHOP_ODDS[JZ.SHOP_ODDS.length - 1].p;
  };
  JZ.baseStats = function (cost, star) { return JZ.BASE_STATS[cost][star - 1]; };
  JZ.starCopies = function (star) { return Math.pow(2, star - 1); };                       // 1★=1 张，2★=2 张，3★=4 张
  JZ.sellPrice = function (cost, star) { return cost * JZ.starCopies(star) - 1; };        // c−1 / 2c−1 / 4c−1
  JZ.poolTotal = function () { return JZ.HEROES.reduce(function (s, h) { return s + JZ.COST_COPIES[h.cost]; }, 0); };

  /* ---------- 可复现随机数 ---------- */
  JZ.mulberry32 = function (a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);
