/* 极无双自走棋 试玩 Demo —— 界面层：蜂巢格棋盘绘制、拖拽、商店、牌库、战报 */
(function () {
  'use strict';
  var JZ = window.JZ, H = JZ.HERO_BY_ID, TYPES = JZ.TYPES, TPLS = JZ.TEMPLATES;
  var FONT = '"Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif';
  var TAU = Math.PI * 2;

  function $(s) { return document.querySelector(s); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function stars(n) { return '★'.repeat(n); }
  function shade(hex, amt) {
    var n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    var f = function (v) { return Math.max(0, Math.min(255, Math.round(amt >= 0 ? v + (255 - v) * amt : v * (1 + amt)))); };
    return 'rgb(' + f(r) + ',' + f(g) + ',' + f(b) + ')';
  }

  var game = null, speed = 1, viewPid = -1, selected = null, hover = null, drag = null;
  var fx = [], pending = [], acc = 0, lastTs = 0, uiClock = 0, partialShown = false, detailTimer = 0, toastTimer = 0;
  var canvas = $('#board'), ctx = canvas.getContext('2d'), geo = {}, dpr = 1;

  /* ================= 几何 ================= */
  function layout() {
    var stage = $('#stage');
    var aw = Math.max(320, stage.clientWidth - 12), ah = Math.max(420, stage.clientHeight - 12);
    var R = Math.max(20, Math.min(64, Math.min(aw / 12.2, ah / 16.1)));
    geo.R = R; geo.W = Math.sqrt(3) * R; geo.pad = 0.35 * R; geo.top = 0.95 * R;
    geo.cw = 12.2 * R; geo.ch = 16.1 * R;
    geo.benchY = geo.top + 12.5 * R + 0.75 * R;
    geo.slot = 1.55 * R; geo.gap = 0.15 * R;
    geo.sellX = geo.pad + JZ.BENCH_SLOTS * (geo.slot + geo.gap);
    dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(geo.cw * dpr); canvas.height = Math.round(geo.ch * dpr);
    canvas.style.width = geo.cw + 'px'; canvas.style.height = geo.ch + 'px';
  }
  function hexCenter(c, r) { return { x: geo.pad + geo.W * (c + 0.5 * (r & 1) + 0.5), y: geo.top + 1.5 * geo.R * r + geo.R }; }
  function benchCenter(i) { return { x: geo.pad + i * (geo.slot + geo.gap) + geo.slot / 2, y: geo.benchY + geo.slot / 2 }; }
  function roundRect(x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function hexPath(x, y, r) {
    ctx.beginPath();
    for (var i = 0; i < 6; i++) {
      var a = Math.PI / 180 * (60 * i - 30), px = x + r * Math.cos(a), py = y + r * Math.sin(a);
      if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    }
    ctx.closePath();
  }

  /* ================= 查询 ================= */
  function curBattle() {
    if (!game || (game.phase !== 'battle' && game.phase !== 'result')) return null;
    var hb = game.humanBattle();
    return hb && hb.battle.units.length ? hb : null;
  }
  function viewedPid() {
    var hm = game.humanMatch();
    if (viewPid >= 0 && game.players[viewPid].alive) return viewPid;
    return hm ? hm.opp : -1;
  }
  function viewedPlayer() { var id = viewedPid(); return id >= 0 ? game.players[id] : null; }
  function canDrag(u) { return game.phase === 'prep' || (game.phase === 'battle' && u.loc === 'bench'); }
  function canSell(u) { return game.phase === 'prep' || (game.phase === 'battle' && u.loc === 'bench'); }
  function sameRef(a, b) {
    if (!a || !b) return a === b;
    if (a.kind !== b.kind) return false;
    return a.kind === 'hero' ? a.id === b.id : (a.u || a.bu).uid === (b.u || b.bu).uid;
  }
  function validRef(r) {
    if (!r) return null;
    if (r.kind === 'hero') return r;
    if (r.kind === 'own') return game.findUnit(game.human, r.u.uid) ? r : null;
    if (r.kind === 'opp') return game.findUnit(r.p, r.u.uid) ? r : null;
    if (r.kind === 'battle') return curBattle() && !r.bu.dead ? r : null;
    return null;
  }
  function hitTest(p) {
    if (p.y >= geo.benchY && p.y <= geo.benchY + geo.slot) {
      if (p.x >= geo.sellX && p.x <= geo.sellX + geo.slot) return { type: 'sell' };
      for (var i = 0; i < JZ.BENCH_SLOTS; i++) {
        var x0 = geo.pad + i * (geo.slot + geo.gap);
        if (p.x >= x0 && p.x <= x0 + geo.slot) return { type: 'bench', i: i };
      }
    }
    var best = null, bd = geo.R * geo.R;
    for (var r = 0; r < JZ.ROWS; r++) {
      for (var c = 0; c < JZ.COLS; c++) {
        var hc = hexCenter(c, r), dx = p.x - hc.x, dy = p.y - hc.y, d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = { type: 'hex', c: c, r: r }; }
      }
    }
    return best;
  }
  function unitAt(pt) {
    var t = hitTest(pt), u, src;
    if (!t) return null;
    if (t.type === 'bench') { u = game.human.bench[t.i]; return u ? { kind: 'own', u: u } : null; }
    if (t.type !== 'hex') return null;
    var hb = curBattle();
    if (hb) {
      for (var i = 0; i < hb.battle.units.length; i++) {
        u = hb.battle.units[i];
        if (!u.dead && u.c === t.c && u.r === t.r) return { kind: 'battle', bu: u };
      }
      return null;
    }
    if (t.r >= JZ.OWN_ROW_FROM) { u = game.human.board[JZ.key(t.c, t.r)]; return u ? { kind: 'own', u: u } : null; }
    var vp = viewedPlayer();
    if (vp) { src = JZ.mirrorCell(t.c, t.r); u = vp.board[JZ.key(src.c, src.r)]; return u ? { kind: 'opp', p: vp, u: u } : null; }
    return null;
  }
  function unitPos(u) {
    var p, k, e;
    if (u.moving) {
      var a = hexCenter(u.mc, u.mr), b = hexCenter(u.c, u.r);
      k = 1 - Math.max(0, u.moveT - acc) / JZ.MOVE_TIME; k = k < 0 ? 0 : k > 1 ? 1 : k; e = k * k * (3 - 2 * k);
      p = { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e };
    } else p = hexCenter(u.c, u.r);
    var age = uiClock - u.atkAnimT;
    if (age >= 0 && age < 0.24) {
      var off = Math.sin(Math.PI * age / 0.24) * 0.3 * geo.R;
      p.x += u.lungeX * off; p.y += u.lungeY * off;
    }
    return p;
  }
  function ringFor(kind, u) {
    if (hover && hover.kind === kind && hover.u === u) return 'rgba(255,255,255,0.85)';
    if (selected && selected.kind === kind && selected.u === u) return '#ffd76a';
    return null;
  }
  function dropOk(t) {
    if (!t || t.type !== 'hex' || t.r < JZ.OWN_ROW_FROM) return false;
    var p = game.human, other = p.board[JZ.key(t.c, t.r)];
    var cap = JZ.popCap(p);
    if (drag.source === 'canvas' && drag.unit.loc === 'board') return true;
    return !!other || game.boardCount(p) < cap;
  }

  /* ================= 绘制 ================= */
  function drawPiece(x, y, hero, star, o) {
    o = o || {};
    var R = geo.R * (o.scale || 1), fc = JZ.FACTION_COLORS[hero.faction], cc = JZ.COST_COLORS[hero.cost];
    var alpha = o.alpha === undefined ? 1 : o.alpha;
    ctx.save();
    ctx.globalAlpha = alpha;
    if (o.side === 1) {
      ctx.fillStyle = 'rgba(239,91,85,0.30)';
      ctx.beginPath(); ctx.ellipse(x, y + 0.47 * R, 0.8 * R, 0.31 * R, 0, 0, TAU); ctx.fill();
    }
    if (o.ring) {
      ctx.strokeStyle = o.ring; ctx.lineWidth = Math.max(2, 0.08 * R);
      ctx.beginPath(); ctx.ellipse(x, y + 0.47 * R, 0.74 * R, 0.27 * R, 0, 0, TAU); ctx.stroke();
    }
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.beginPath(); ctx.ellipse(x, y + 0.56 * R, 0.6 * R, 0.19 * R, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = '#1a2132';
    ctx.beginPath(); ctx.ellipse(x, y + 0.47 * R, 0.58 * R, 0.22 * R, 0, 0, TAU); ctx.fill();
    ctx.lineWidth = Math.max(1.5, 0.07 * R); ctx.strokeStyle = cc; ctx.stroke();
    var g = ctx.createLinearGradient(x - 0.42 * R, 0, x + 0.42 * R, 0);
    g.addColorStop(0, shade(fc, -0.28)); g.addColorStop(0.42, shade(fc, 0.14)); g.addColorStop(1, shade(fc, -0.38));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x - 0.42 * R, y + 0.42 * R);
    ctx.bezierCurveTo(x - 0.45 * R, y + 0.05 * R, x - 0.2 * R, y - 0.02 * R, x - 0.15 * R, y - 0.12 * R);
    ctx.lineTo(x + 0.15 * R, y - 0.12 * R);
    ctx.bezierCurveTo(x + 0.2 * R, y - 0.02 * R, x + 0.45 * R, y + 0.05 * R, x + 0.42 * R, y + 0.42 * R);
    ctx.quadraticCurveTo(x, y + 0.54 * R, x - 0.42 * R, y + 0.42 * R);
    ctx.closePath(); ctx.fill();
    ctx.lineWidth = Math.max(1, 0.035 * R); ctx.strokeStyle = 'rgba(0,0,0,0.5)'; ctx.stroke();
    var hy = y - 0.3 * R, hr = 0.3 * R;
    var hg = ctx.createRadialGradient(x - 0.1 * R, hy - 0.12 * R, 0.02 * R, x, hy, hr);
    hg.addColorStop(0, shade(fc, 0.5)); hg.addColorStop(1, shade(fc, -0.08));
    ctx.fillStyle = hg; ctx.beginPath(); ctx.arc(x, hy, hr, 0, TAU); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.5)'; ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.font = 'bold ' + Math.round(0.34 * R) + 'px ' + FONT;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,0.7)'; ctx.shadowBlur = 2;
    ctx.fillText(hero.char, x, hy + 0.02 * R);
    ctx.shadowBlur = 0;
    if (o.flash > 0) {
      ctx.globalAlpha = alpha * o.flash * 0.75; ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(x, hy, hr, 0, TAU); ctx.fill();
      ctx.beginPath(); ctx.ellipse(x, y + 0.18 * R, 0.36 * R, 0.3 * R, 0, 0, TAU); ctx.fill();
      ctx.globalAlpha = alpha;
    }
    /* 星级徽章在头右上角、名字压在底座上：相邻行错位时互不遮挡，头顶留给战斗血条 */
    var bx = x + 0.3 * R, by = y - 0.46 * R, br = 0.15 * R;
    ctx.fillStyle = star === 3 ? '#ff9d2e' : (star === 2 ? '#ffd76a' : '#cfd6e6');
    if (star === 3) { ctx.shadowColor = '#ff9d2e'; ctx.shadowBlur = 8; }
    ctx.beginPath(); ctx.arc(bx, by, br, 0, TAU); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = Math.max(1, 0.03 * R); ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.stroke();
    ctx.fillStyle = '#1a1405'; ctx.font = 'bold ' + Math.max(8, Math.round(0.21 * R)) + 'px ' + FONT;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(star), bx, by + 0.01 * R);
    ctx.font = Math.max(10, Math.round(0.27 * R)) + 'px ' + FONT;
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(8,10,18,0.92)'; ctx.strokeText(hero.id, x, y + 0.5 * R);
    ctx.fillStyle = o.side === 1 ? '#ffd2cd' : '#f1f3f8';
    ctx.fillText(hero.id, x, y + 0.5 * R);
    ctx.restore();
  }

  function drawBars(x, y, u) {
    var R = geo.R, w = 1.3 * R, h = 0.13 * R, x0 = x - w / 2, y0 = y - 0.84 * R;
    var sh = JZ.unitShield(u), total = Math.max(u.maxHp, u.hp + sh);
    ctx.fillStyle = 'rgba(0,0,0,0.7)'; ctx.fillRect(x0 - 1, y0 - 1, w + 2, h + 2);
    var hw = w * u.hp / total, sw = w * sh / total;
    ctx.fillStyle = u.side === 0 ? '#4fd08a' : '#ef5b55'; ctx.fillRect(x0, y0, hw, h);
    ctx.fillStyle = '#e8eefc'; ctx.fillRect(x0 + hw, y0, sw, h);
    var y1 = y0 + h + 0.02 * R, h2 = 0.07 * R;
    ctx.fillStyle = 'rgba(0,0,0,0.7)'; ctx.fillRect(x0 - 1, y1 - 1, w + 2, h2 + 2);
    ctx.fillStyle = u.rage >= JZ.RAGE_MAX ? '#fff3a0' : '#f2b84b'; ctx.fillRect(x0, y1, w * u.rage / JZ.RAGE_MAX, h2);
  }

  function drawBoard() {
    var R = geo.R, c, r, p, own;
    var dragging = !!(drag && drag.active);
    ctx.fillStyle = 'rgba(8,11,20,0.5)';
    roundRect(geo.pad - 0.2 * R, geo.top - 0.12 * R, 6.5 * geo.W + 0.4 * R, 12.5 * R + 0.24 * R, 0.4 * R); ctx.fill();
    for (r = 0; r < JZ.ROWS; r++) {
      for (c = 0; c < JZ.COLS; c++) {
        p = hexCenter(c, r); own = r >= JZ.OWN_ROW_FROM;
        hexPath(p.x, p.y, R * 0.96);
        ctx.fillStyle = own ? 'rgba(79,143,224,' + (dragging ? 0.22 : 0.13) + ')' : 'rgba(239,91,85,0.10)';
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = own ? 'rgba(120,170,240,' + (dragging ? 0.8 : 0.42) + ')' : 'rgba(239,120,110,0.34)';
        ctx.stroke();
      }
    }
    if (dragging && drag.target && drag.target.type === 'hex') {
      var t = drag.target, tp = hexCenter(t.c, t.r), ok = dropOk(t);
      hexPath(tp.x, tp.y, R * 0.96);
      ctx.fillStyle = ok ? 'rgba(72,184,122,0.55)' : 'rgba(239,91,85,0.5)'; ctx.fill();
      ctx.lineWidth = 2.5; ctx.strokeStyle = ok ? '#7ff0b0' : '#ff8a84'; ctx.stroke();
    }
  }

  function drawBench() {
    var R = geo.R, i, p = game.human, cap = JZ.popCap(p);
    var active = drag && drag.active, fromCanvas = active && drag.source === 'canvas';
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    ctx.font = Math.max(10, Math.round(0.27 * R)) + 'px ' + FONT; ctx.fillStyle = '#8b95ad';
    ctx.fillText('备战席 ' + p.bench.filter(Boolean).length + '/' + JZ.BENCH_SLOTS + '（从棋盘拖回此处可下阵）', geo.pad, geo.benchY - 0.32 * R);
    ctx.textAlign = 'right'; ctx.fillStyle = '#8fc1ff';
    ctx.fillText('已上阵 ' + game.boardCount(p) + '/' + cap, geo.cw - geo.pad, geo.benchY - 0.32 * R);
    for (i = 0; i < JZ.BENCH_SLOTS; i++) {
      roundRect(geo.pad + i * (geo.slot + geo.gap), geo.benchY, geo.slot, geo.slot, 0.2 * R);
      ctx.fillStyle = (active && drag.target && drag.target.type === 'bench' && drag.target.i === i) ? 'rgba(72,184,122,0.45)' : 'rgba(79,143,224,0.10)';
      ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(120,170,240,0.4)'; ctx.stroke();
    }
    var hot = fromCanvas && drag.target && drag.target.type === 'sell';
    roundRect(geo.sellX, geo.benchY, geo.slot, geo.slot, 0.2 * R);
    ctx.fillStyle = hot ? 'rgba(239,91,85,0.6)' : 'rgba(239,91,85,0.12)'; ctx.fill();
    ctx.lineWidth = hot ? 2.5 : 1; ctx.strokeStyle = hot ? '#ff8a84' : 'rgba(239,120,110,0.5)'; ctx.stroke();
    ctx.textAlign = 'center'; ctx.fillStyle = hot ? '#fff' : '#ff9a94';
    ctx.font = 'bold ' + Math.round(0.36 * R) + 'px ' + FONT;
    ctx.fillText('出售', geo.sellX + geo.slot / 2, geo.benchY + geo.slot * (fromCanvas ? 0.38 : 0.5));
    if (fromCanvas) {
      var h = H[drag.unit.heroId];
      ctx.font = Math.max(10, Math.round(0.27 * R)) + 'px ' + FONT; ctx.fillStyle = '#ffd76a';
      ctx.fillText('+' + JZ.sellPrice(h.cost, drag.unit.star) + ' 金', geo.sellX + geo.slot / 2, geo.benchY + geo.slot * 0.68);
    }
    for (i = 0; i < JZ.BENCH_SLOTS; i++) {
      var u = p.bench[i];
      if (!u) continue;
      var cp = benchCenter(i);
      drawPiece(cp.x, cp.y + 0.03 * R, H[u.heroId], u.star, { scale: 0.92, alpha: fromCanvas && drag.unit === u ? 0.3 : 1, ring: ringFor('own', u) });
    }
  }

  function drawPrepUnits() {
    var vp = viewedPlayer(), p = game.human, fromCanvas = drag && drag.active && drag.source === 'canvas';
    if (vp) {
      game.unitsOf(vp).forEach(function (u) {
        if (u.loc !== 'board') return;
        var m = JZ.mirrorCell(u.c, u.r), c = hexCenter(m.c, m.r);
        drawPiece(c.x, c.y, H[u.heroId], u.star, { side: 1, ring: ringFor('opp', u) });
      });
    }
    game.unitsOf(p).forEach(function (u) {
      if (u.loc !== 'board') return;
      var c = hexCenter(u.c, u.r);
      drawPiece(c.x, c.y, H[u.heroId], u.star, { alpha: fromCanvas && drag.unit === u ? 0.3 : 1, ring: ringFor('own', u) });
    });
  }

  function drawBattle(b) {
    var R = geo.R, i, u, p;
    for (i = 0; i < b.units.length; i++) {
      u = b.units[i];
      if (!u.dead) continue;
      var age = uiClock - u.deathT;
      if (age > 0.7) continue;
      p = unitPos(u);
      drawPiece(p.x, p.y, H[u.heroId], u.star, { side: u.side, alpha: Math.max(0, 1 - age / 0.7) * 0.8 });
    }
    for (i = 0; i < b.units.length; i++) {
      u = b.units[i];
      if (u.dead) continue;
      p = unitPos(u);
      var ring = null;
      if (hover && hover.kind === 'battle' && hover.bu === u) ring = 'rgba(255,255,255,0.85)';
      else if (selected && selected.kind === 'battle' && selected.bu === u) ring = '#ffd76a';
      if (u.castT > 0) ring = TPLS[u.template].color;
      drawPiece(p.x, p.y, H[u.heroId], u.star, { side: u.side, ring: ring, flash: Math.max(0, 1 - (uiClock - u.hitT) / 0.16) });
      drawBars(p.x, p.y, u);
      if (u.stunT > 0) {
        ctx.font = 'bold ' + Math.round(0.3 * R) + 'px ' + FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.8)'; ctx.strokeText('眩晕', p.x, p.y - 1.12 * R);
        ctx.fillStyle = '#f0d24a'; ctx.fillText('眩晕', p.x, p.y - 1.12 * R);
      }
    }
  }

  function drawFx() {
    var R = geo.R, i, f, age, k, p, w;
    for (i = fx.length - 1; i >= 0; i--) {
      f = fx[i]; age = uiClock - f.t0;
      if (age < 0) continue;
      if (age > f.dur) { fx.splice(i, 1); continue; }
      k = age / f.dur;
      ctx.save();
      if (f.type === 'text') {
        ctx.globalAlpha = k < 0.7 ? 1 : (1 - k) / 0.3;
        ctx.font = 'bold ' + Math.round(f.size * 0.36 * R) + 'px ' + FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.8)';
        var yy = f.y - k * 0.9 * R;
        ctx.strokeText(f.text, f.x, yy); ctx.fillStyle = f.color; ctx.fillText(f.text, f.x, yy);
      } else if (f.type === 'ring') {
        ctx.globalAlpha = 1 - k; ctx.strokeStyle = f.color; ctx.lineWidth = Math.max(2, 0.1 * R);
        ctx.beginPath(); ctx.ellipse(f.x, f.y, (f.r0 + (f.r1 - f.r0) * k) * R, (f.r0 + (f.r1 - f.r0) * k) * R * 0.45, 0, 0, TAU); ctx.stroke();
      } else if (f.type === 'line') {
        ctx.globalAlpha = 1 - k; ctx.strokeStyle = f.color; ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(2, 0.14 * R * (1 - k * 0.6));
        ctx.beginPath(); ctx.moveTo(f.x1, f.y1); ctx.lineTo(f.x2, f.y2); ctx.stroke();
      } else if (f.type === 'tag') {
        if (f.unit.dead) { ctx.restore(); continue; }
        p = unitPos(f.unit);
        ctx.globalAlpha = k < 0.75 ? 1 : (1 - k) / 0.25;
        ctx.font = 'bold ' + Math.max(10, Math.round(0.3 * R)) + 'px ' + FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        w = ctx.measureText(f.text).width + 0.3 * R;
        roundRect(p.x - w / 2, p.y - 1.71 * R, w, 0.42 * R, 0.2 * R);
        ctx.fillStyle = f.color; ctx.fill();
        ctx.fillStyle = '#14100a'; ctx.fillText(f.text, p.x, p.y - 1.5 * R);
      } else if (f.type === 'banner') {
        ctx.globalAlpha = k < 0.12 ? k / 0.12 : (k > 0.75 ? (1 - k) / 0.25 : 1);
        ctx.fillStyle = 'rgba(239,91,85,0.85)'; ctx.fillRect(0, geo.top + 5.6 * R, geo.cw, 1.3 * R);
        ctx.fillStyle = '#fff'; ctx.font = 'bold ' + Math.round(0.6 * R) + 'px ' + FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(f.text, geo.cw / 2, geo.top + 6.25 * R);
      }
      ctx.restore();
    }
  }

  function drawCaption(hb) {
    var R = geo.R, y = 0.48 * R;
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    ctx.font = 'bold ' + Math.round(0.33 * R) + 'px ' + FONT;
    if (hb) {
      var opp = game.players[hb.b], b = hb.battle;
      ctx.fillStyle = '#ff9a94';
      ctx.fillText('敌方 · ' + opp.name + (hb.kind === 'mirror' ? ' 的镜像' : ''), geo.pad, y);
      ctx.textAlign = 'right'; ctx.fillStyle = b.frenzy ? '#ff6b5e' : '#cfd6e6';
      ctx.fillText((b.frenzy ? 'Frenzy！攻速 ×2 · ' : '') + Math.max(0, JZ.BATTLE_TIME - b.time).toFixed(1) + 's', geo.cw - geo.pad, y);
      var bw = geo.cw - 2 * geo.pad, by = 0.8 * R, bh = Math.max(3, 0.08 * R), fz = (JZ.BATTLE_TIME - JZ.FRENZY_AT) / JZ.BATTLE_TIME;
      ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fillRect(geo.pad, by, bw, bh);
      ctx.fillStyle = 'rgba(255,107,94,0.42)'; ctx.fillRect(geo.pad + bw * (1 - fz), by, bw * fz, bh);
      ctx.fillStyle = b.frenzy ? '#ff6b5e' : '#e8c36a'; ctx.fillRect(geo.pad, by, bw * (1 - b.time / JZ.BATTLE_TIME), bh);
    } else {
      var vp = viewedPlayer(), hm = game.humanMatch(), txt = '敌方半场', col = '#ff9a94';
      if (vp) {
        var isOpp = !!(hm && hm.opp === vp.id);
        txt = (isOpp ? '本回合对手 · ' : '侦察 · ') + vp.name + (isOpp && hm.kind === 'mirror' ? ' 的镜像' : '');
        col = isOpp ? '#ff9a94' : '#d9c8ff';
      }
      ctx.fillStyle = col; ctx.fillText(txt, geo.pad, y);
      ctx.textAlign = 'right'; ctx.font = Math.max(10, Math.round(0.27 * R)) + 'px ' + FONT; ctx.fillStyle = '#8b95ad';
      var tip = game.phase === 'prep' ? '拖拽布阵 · 点「开始战斗」开战' : (game.phase === 'result' ? '点「下一回合」继续' : '');
      ctx.fillText(tip, geo.cw - geo.pad, y);
    }
  }

  function render() {
    if (!geo.R || !game) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, geo.cw, geo.ch);
    var hb = curBattle();
    drawBoard();
    drawBench();
    if (hb) drawBattle(hb.battle); else drawPrepUnits();
    if (fx.length) drawFx();
    drawCaption(hb);
  }

  /* ================= 战斗事件 → 表现 ================= */
  function handleEvent(ev, hb, quiet) {
    var b = hb.battle, d = ev.data, t = ev.t, R = geo.R;
    var U = function (uid) { return b.byUid(uid); };
    var nm = function (u) { return '<span class="' + (u.side === 0 ? 'lg-a' : 'lg-e') + '">' + u.name + (u.star > 1 ? ' ' + stars(u.star) : '') + '</span>'; };
    var text = function (x, y, s, color, size) { if (!quiet) fx.push({ type: 'text', x: x, y: y, text: s, color: color, size: size || 1, t0: t, dur: 0.9 }); };
    var ring = function (u, color, r1) { if (quiet) return; var p = unitPos(u); fx.push({ type: 'ring', x: p.x, y: p.y + 0.3 * R, color: color, r0: 0.3, r1: r1 || 1.0, t0: t, dur: 0.5 }); };
    var tag = function (u, s, color, dur) { if (!quiet) fx.push({ type: 'tag', unit: u, text: s, color: color, t0: t, dur: dur || 0.9 }); };
    var line = function (a, c, color) { if (quiet) return; var pa = unitPos(a), pc = unitPos(c); fx.push({ type: 'line', x1: pa.x, y1: pa.y - 0.2 * R, x2: pc.x, y2: pc.y - 0.2 * R, color: color, t0: t, dur: 0.3 }); };
    var pos, u, i;
    switch (ev.type) {
      case 'attack':
        var s = U(d.src), e = U(d.dst), ps = unitPos(s), pe = unitPos(e), dx = pe.x - ps.x, dy = pe.y - ps.y, len = Math.hypot(dx, dy) || 1;
        s.lungeX = dx / len; s.lungeY = dy / len; s.atkAnimT = t;
        if (d.first) tag(s, '一骑讨', '#e8833a');
        break;
      case 'damage':
        var dst = U(d.dst); pos = unitPos(dst); dst.hitT = t;
        text(pos.x + (Math.random() - 0.5) * 0.5 * R, pos.y - 0.5 * R, '-' + d.dmg, d.kind === 'skill' ? '#ff9a6b' : (d.crit ? '#ffd84a' : '#ffffff'), d.crit ? 1.25 : (d.kind === 'skill' ? 1.1 : 0.95));
        if (d.crit) text(pos.x, pos.y - 0.95 * R, '暴击', '#ffd84a', 0.8);
        break;
      case 'dodge': u = U(d.dst); pos = unitPos(u); text(pos.x, pos.y - 0.6 * R, '闪避', '#9fd3ff', 0.9); break;
      case 'cast': u = U(d.uid); tag(u, d.template, TPLS[d.template].color, 0.8); log('[' + t.toFixed(1) + 's] ' + nm(u) + ' 释放 <span class="lg-s">' + d.template + '</span>'); break;
      case 'skill':
        u = U(d.uid);
        for (i = 0; i < d.targets.length; i++) {
          var tg = U(d.targets[i]);
          if (!tg) continue;
          if (d.template === '单体爆发' || d.template === '范围伤害' || d.template === '控制') line(u, tg, TPLS[d.template].color);
          else ring(tg, TPLS[d.template].color, 1.0);
        }
        if (d.template === '范围伤害' && d.targets.length) { var c0 = U(d.targets[0]); if (c0) { pos = unitPos(c0); if (!quiet) fx.push({ type: 'ring', x: pos.x, y: pos.y + 0.3 * R, color: TPLS[d.template].color, r0: 0.4, r1: 2.6, t0: t, dur: 0.45 }); } }
        break;
      case 'heal': u = U(d.dst); pos = unitPos(u); text(pos.x, pos.y - 0.7 * R, '+' + d.amount, '#5fd08a', 1.05); ring(u, '#5fd08a', 0.9); break;
      case 'shield': u = U(d.dst); pos = unitPos(u); text(pos.x, pos.y - 0.7 * R, '护盾 +' + d.amount, '#8fc7ff', 0.95); ring(u, '#6fb7ff', 0.9); break;
      case 'stun': u = U(d.uid); tag(u, '眩晕 1.5s', '#f0d24a', 1.2); break;
      case 'buff': for (i = 0; i < d.targets.length; i++) ring(U(d.targets[i]), '#f2b84b', 0.9); break;
      case 'death': u = U(d.uid); log('[' + t.toFixed(1) + 's] ' + nm(u) + ' 阵亡'); break;
      case 'frenzy': if (!quiet) fx.push({ type: 'banner', text: 'Frenzy！全体攻速 ×2', t0: t, dur: 1.6 }); log('[' + t.toFixed(1) + 's] <span class="lg-s">进入 Frenzy：全体攻速 ×2</span>'); break;
      case 'end':
        log('[' + t.toFixed(1) + 's] 战斗结束：' + (d.winner === 0 ? '<span class="lg-a">我方胜</span>，剩余 ' + d.remaining + ' 名' : (d.winner === 1 ? '<span class="lg-e">敌方胜</span>，剩余 ' + d.remaining + ' 名' : '平局' + (d.timeout ? '（30 秒到时）' : ''))));
        break;
    }
  }
  function drain(quiet) {
    if (!pending.length) return;
    var list = pending, hb = game.humanBattle();
    pending = [];
    if (!hb) return;
    for (var i = 0; i < list.length; i++) {
      var ev = list[i];
      if (quiet && ev.type !== 'cast' && ev.type !== 'death' && ev.type !== 'end' && ev.type !== 'frenzy') continue;
      handleEvent(ev, hb, quiet);
    }
  }

  /* ================= DOM 刷新 ================= */
  function log(html) {
    var box = $('#log-body'), d = document.createElement('div');
    d.innerHTML = html;
    box.appendChild(d);
    while (box.childNodes.length > 120) box.removeChild(box.firstChild);
    box.scrollTop = box.scrollHeight;
  }
  function toast(msg) {
    var t = $('#toast');
    t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, 2400);
  }
  function refreshHud() {
    var h = game.human, r = Math.max(1, game.round);
    var names = { event: '开局事件', prep: '准备阶段', battle: '战斗阶段', result: '回合结算', over: '对局结束' };
    $('#hud-round').innerHTML = '回合 <b>' + r + '</b>' + (game.round >= JZ.GUARANTEE_ROUND ? ' · 保底阶段' : ' / 10') + ' · 基础扣血 ' + JZ.baseDamage(r);
    $('#hud-phase').textContent = names[game.phase];
    $('#hud-hp').textContent = Math.max(0, h.hp);
    $('#hud-gold').textContent = h.gold;
    $('#hud-pop').textContent = game.boardCount(h) + ' / ' + JZ.popCap(h);
    var maxed = h.level >= JZ.MAX_POP;
    $('#hud-xp').innerHTML = '人口等级 <b>' + h.level + '</b>' + (maxed ? ' · MAX' : ' · 经验 ' + h.xp + '/' + JZ.XP_NEED[h.level]);
    var bx = $('#btn-xp');
    bx.textContent = maxed ? '人口已满' : '升人口·' + JZ.XP_BUY_COST + '金';
    bx.disabled = !(game.phase === 'prep' && h.alive && !maxed && h.gold >= JZ.XP_BUY_COST);
    $('#hud-event').textContent = game.event ? '全局事件 ' + game.event.name + '：' + game.event.desc : '全局事件 待投票';
  }
  function refreshMain() {
    var b = $('#btn-main'), t = '', dis = false;
    switch (game.phase) {
      case 'event': t = '请先投票'; dis = true; break;
      case 'prep': t = '开始战斗'; break;
      case 'battle': t = '跳过战斗'; break;
      case 'result': t = game.over ? '查看结算' : (!game.human.alive ? '快进到结束' : '下一回合'); break;
      case 'over': t = '再来一局'; break;
    }
    b.textContent = t; b.disabled = dis;
  }
  function refreshPlayers() {
    var hm = game.humanMatch(), mir = game.pairing && game.pairing.mirror, html = '';
    var viewing = curBattle() ? -1 : viewedPid();
    game.players.forEach(function (p) {
      var tags = [];
      if (!p.alive) tags.push('<span class="tag dead">第 ' + p.elimRound + ' 回合淘汰 · 第 ' + p.place + ' 名</span>');
      else {
        if (hm && hm.opp === p.id) tags.push('<span class="tag opp">' + (hm.kind === 'mirror' ? '镜像对手' : '本回合对手') + '</span>');
        if (mir && mir.owner === 0 && mir.challenger === p.id) tags.push('<span class="tag mir">挑战你的镜像</span>');
      }
      html += '<div class="pl' + (p.isHuman ? ' me' : '') + (p.alive ? '' : ' out') + (viewing === p.id ? ' viewing' : '') + '" data-pid="' + p.id + '">' +
        '<div class="pl-top"><span class="pl-name">' + esc(p.name) + '</span>' + tags.join('') + '</div>' +
        '<div class="pl-hp"><i style="width:' + Math.max(0, Math.min(100, p.hp / JZ.START_HP * 100)) + '%"></i><span>' + Math.max(0, p.hp) + '</span></div>' +
        '<div class="pl-info">上阵 ' + game.boardCount(p) + '/' + JZ.popCap(p) + ' · 备战 ' + p.bench.filter(Boolean).length + ' · 胜 ' + p.wins + (p.mirrorWins ? ' · 镜像胜 ' + p.mirrorWins : '') + '</div></div>';
    });
    $('#players-list').innerHTML = html;
    $('#players-sub').textContent = '点击可侦察阵容';
  }
  function ownText(id) {
    var mine = game.unitsOf(game.human).filter(function (u) { return u.heroId === id; });
    if (!mine.length) return '';
    var copies = mine.reduce(function (s, u) { return s + JZ.starCopies(u.star); }, 0);
    return '你已拥有 ' + mine.map(function (u) { return stars(u.star); }).join('+') + '（' + copies + '/4 张）';
  }
  function refreshPool() {
    var html = '', total = 0;
    [1, 2, 3, 4].forEach(function (cost) {
      var hs = JZ.HEROES.filter(function (h) { return h.cost === cost; });
      var stock = hs.reduce(function (s, h) { return s + game.pool[h.id]; }, 0), max = hs.length * JZ.COST_COPIES[cost];
      total += stock;
      html += '<div class="pg-title"><span class="coin c' + cost + '">' + cost + '</span>费 · 每将 ' + JZ.COST_COPIES[cost] + ' 份 <span style="margin-left:auto">' + stock + '/' + max + '</span></div><div class="pg-items">';
      hs.forEach(function (h) {
        var left = game.pool[h.id];
        var mine = game.unitsOf(game.human).filter(function (u) { return u.heroId === h.id; });
        var top = mine.reduce(function (m, u) { return Math.max(m, u.star); }, 0);
        html += '<div class="chiph' + (left === 0 ? ' empty' : '') + (mine.length ? ' own' : '') + '" data-hero="' + h.id + '" title="' + h.id + ' · ' + h.type + ' · ' + h.template + ' · 牌库剩余 ' + left + '/' + JZ.COST_COPIES[cost] + (mine.length ? ' · ' + ownText(h.id) : '') + '">' +
          '<span class="n">' + h.id + '</span><span>' + (top && h.id.length <= 3 ? '<span class="s">' + stars(top) + '</span> ' : '') + '<span class="c">' + left + '</span></span></div>';
      });
      html += '</div>';
    });
    $('#pool-list').innerHTML = html;
    $('#pool-sub').textContent = '全房共享 · 剩余 ' + total + ' / ' + game.poolTotal + ' 张';
  }
  function synChip(a) {
    return '<span class="syn-chip" style="border-color:' + a.color + '" title="' + a.name + '（' + a.tierN + ' 人）：' + a.desc + '">' +
      '<i style="background:' + a.color + '"></i><b>' + a.faction + '</b>' + a.desc + '</span>';
  }
  /* 阵营羁绊行：色标 + 人数进度 + 档位点 + 效果说明（激活高亮 / 未激活灰显） */
  function synFacRow(fac, n) {
    var fb = JZ.FACTION_BONUSES[fac], color = JZ.FACTION_COLORS[fac];
    var cur = null, next = null;
    fb.tiers.forEach(function (t) { if (n >= t.n) cur = t; else if (!next) next = t; });
    var pips = fb.tiers.map(function (t) { return '<i class="pip' + (n >= t.n ? ' on' : '') + '"></i>'; }).join('');
    var cnt = next ? n + '<i>/' + next.n + '</i>' : n + '<i>MAX</i>';
    var eff = cur ? '<span class="feff">' + cur.desc + '</span>'
                  : '<span class="feff dim">差 ' + (next.n - n) + ' 人：' + next.desc + '</span>';
    var tip = fb.name + '：' + fb.tiers.map(function (t) { return t.n + ' 人 ' + t.desc; }).join(' / ') + '（只对该国主将生效）';
    return '<div class="syn-fac' + (cur ? ' on' : '') + '" style="border-left-color:' + color + '" title="' + tip + '">' +
      '<span class="fname" style="color:' + color + '">' + fb.name + '</span>' +
      '<span class="fcnt">' + cnt + '</span><span class="pips">' + pips + '</span>' + eff + '</div>';
  }
  function refreshSyn() {
    var html = '', sub = '';
    var hb = curBattle();
    if (hb) {
      var b = hb.battle;
      var row = function (label, list, cls) {
        return '<div class="syn-row"><span class="syn-side ' + cls + '">' + label + '</span>' +
          (list.length ? list.map(synChip).join('') : '<span class="syn-none">无激活羁绊</span>') + '</div>';
      };
      html = row('我方', b.syn ? b.syn[0] : [], 'a') + row('敌方', b.syn ? b.syn[1] : [], 'e');
      sub = '双方激活的阵营羁绊';
    } else {
      var syn = JZ.factionSynergy(game.lineup(game.human));
      var rows = [];
      ['蜀', '魏', '吴', '群'].forEach(function (fac) {
        var n = syn.counts[fac] || 0;
        if (n) rows.push(synFacRow(fac, n));
      });
      html = rows.length ? rows.join('') : '<div class="syn-none">上阵同国主将达 2 人可激活羁绊</div>';
      var hint = [];
      ['蜀', '魏', '吴', '群'].forEach(function (fac) {
        var n = syn.counts[fac] || 0;
        if (!n) return;
        var tiers = JZ.FACTION_BONUSES[fac].tiers, next = null;
        for (var i = 0; i < tiers.length; i++) if (tiers[i].n > n) { next = tiers[i]; break; }
        if (next) hint.push(fac + ' ' + n + '/' + next.n);
      });
      sub = hint.length ? '距下一档：' + hint.join('　') : (syn.active.length ? '已激活全部档位' : '上阵同国主将激活羁绊');
    }
    $('#syn-list').innerHTML = html;
    $('#syn-sub').textContent = sub;
  }
  function refreshShop() {
    var p = game.human, html = '';
    for (var i = 0; i < JZ.SHOP_SLOTS; i++) {
      var id = p.shop[i];
      if (!id) { html += '<div class="card empty">空</div>'; continue; }
      var h = H[id], st = JZ.baseStats(h.cost, 1), chk = game.canBuy(p, i);
      var foot, fcls;
      if (!chk.ok) { foot = game.pool[id] <= 0 ? '已售罄' : (p.gold < h.cost ? '金币不足' : '备战席已满'); fcls = 'no'; }
      else if (chk.twin) { foot = '可合成 ' + stars(chk.twin.star + 1) + ' · 返 1 金'; fcls = 'merge'; }
      else { foot = '点击或拖拽购买'; fcls = 'ok'; }
      html += '<div class="card cost' + h.cost + (chk.ok ? ' ok' : ' no') + (chk.ok && chk.twin ? ' merge' : '') + '" data-slot="' + i + '" data-hero="' + h.id + '">' +
        '<div class="c-head"><span class="coin c' + h.cost + '">' + h.cost + '</span><span class="c-name">' + h.id + '</span></div>' +
        '<div class="c-tags"><span class="tg" style="background:' + TYPES[h.type].color + '">' + h.type + '</span><span class="tg tpl">' + h.template + '</span></div>' +
        '<div class="c-stats">攻' + st[0] + ' 防' + st[1] + ' 血' + st[2] + '</div>' +
        '<div class="c-foot ' + fcls + '">' + foot + '</div></div>';
    }
    $('#shop-list').innerHTML = html;
  }
  function heroInfo(h, star) {
    var st = JZ.baseStats(h.cost, star);
    return '<div class="d-head"><span class="coin c' + h.cost + '">' + h.cost + '</span><span class="d-name">' + h.id + '</span><span class="d-star">' + stars(star) + '</span>' +
      '<span class="d-fac" style="background:' + JZ.FACTION_COLORS[h.faction] + '">' + h.faction + '</span></div>' +
      '<div class="d-stats"><span>攻击 <b>' + st[0] + '</b></span><span>防御 <b>' + st[1] + '</b></span><span>生命 <b>' + st[2] + '</b></span></div>' +
      '<div class="d-row"><span class="tg" style="background:' + TYPES[h.type].color + '">' + h.type + '</span>' + TYPES[h.type].desc + '</div>' +
      '<div class="d-row"><span class="tg tpl">' + h.template + '</span>' + TPLS[h.template].desc + '</div>';
  }
  function refreshDetail() {
    hover = validRef(hover); selected = validRef(selected);
    var d = hover || selected, box = $('#detail-body'), html, h, u;
    if (!d) html = '<div class="empty">鼠标悬停或点击主将 / 商店卡 / 牌库条目查看详情</div>';
    else if (d.kind === 'hero') {
      h = H[d.id];
      html = heroInfo(h, 1) + '<div class="d-foot"><span>牌库剩余 ' + game.pool[h.id] + ' / ' + JZ.COST_COPIES[h.cost] + ' 张' + (ownText(h.id) ? ' · ' + ownText(h.id) : '') + '</span></div>';
    } else if (d.kind === 'own') {
      u = d.u; h = H[u.heroId];
      html = heroInfo(h, u.star) + '<div class="d-foot"><span>出售价 ' + JZ.sellPrice(h.cost, u.star) + ' 金 · 占牌库 ' + JZ.starCopies(u.star) + ' 张</span>' +
        (canSell(u) ? '<button class="btn small danger sell-btn">出售 +' + JZ.sellPrice(h.cost, u.star) + '</button>' : '<span>战斗阶段场上已锁定</span>') + '</div>';
    } else if (d.kind === 'opp') {
      u = d.u; h = H[u.heroId];
      html = heroInfo(h, u.star) + '<div class="d-foot"><span>' + esc(d.p.name) + ' 的主将 · 出售价 ' + JZ.sellPrice(h.cost, u.star) + ' 金</span></div>';
    } else {
      u = d.bu; h = H[u.heroId];
      html = heroInfo(h, u.star) + '<div class="d-live"><span>生命 <b>' + Math.ceil(u.hp) + '/' + u.maxHp + '</b></span><span>护盾 <b>' + Math.round(JZ.unitShield(u)) + '</b></span><span>怒气 <b>' + Math.floor(u.rage) + '</b></span>' +
        '<span>攻击 <b>' + Math.round(JZ.unitAtk(u)) + '</b></span><span>防御 <b>' + Math.round(JZ.unitDef(u)) + '</b></span><span>已造成伤害 <b>' + u.dmgDealt + '</b></span></div>' +
        (u.ggs ? '<div class="d-row">鬼谷子触发：' + u.ggs + ' +15%</div>' : '');
    }
    box.innerHTML = html;
  }
  function refreshAll() { refreshHud(); refreshMain(); refreshPlayers(); refreshSyn(); refreshPool(); refreshShop(); refreshDetail(); }

  /* ================= 弹窗 ================= */
  function openModal(html) { var m = $('#modal'); m.innerHTML = html; m.classList.remove('hidden'); }
  function closeModal() { var m = $('#modal'); m.classList.add('hidden'); m.innerHTML = ''; }
  function showEventModal() {
    var es = game.eventState;
    openModal('<div class="modal-card"><h2>开局事件 · 三选一</h2><p class="sub">从六线事件池随机抽三个候选，全房间投票选一个；buff 对四名玩家同等生效（策划案 §06）</p>' +
      '<div class="event-list">' + es.candidates.map(function (e, i) {
        return '<button class="event-card" data-i="' + i + '"><div class="ev-name">' + e.name + '</div><div class="ev-tag">' + e.tag + '</div><div class="ev-desc">' + e.desc + '</div><div class="ev-votes"></div></button>';
      }).join('') + '</div>' +
      '<div class="modal-foot"><span class="hint">点击一张事件卡投票（3 名假人会同时投票，平票在并列项中随机）</span><button class="btn primary hidden" id="ev-go">进入第 1 回合</button></div></div>');
    var cards = $('#modal').querySelectorAll('.event-card');
    Array.prototype.forEach.call(cards, function (b) {
      b.addEventListener('click', function () {
        if (es.resolved) return;
        var r = game.voteEvent(+b.dataset.i);
        Array.prototype.forEach.call(cards, function (c, i) {
          c.classList.toggle('chosen', i === r.chosen);
          c.classList.toggle('dim', i !== r.chosen);
          var vs = [];
          r.votes.forEach(function (v, p) { if (v === i) vs.push(game.players[p].name); });
          c.querySelector('.ev-votes').textContent = (vs.length ? '投票：' + vs.join('、') : '无人投票') + '（' + r.count[i] + ' 票）';
        });
        $('#ev-go').classList.remove('hidden');
        refreshHud();
      });
    });
    $('#ev-go').addEventListener('click', function () { closeModal(); game.startRound(); afterRoundStart(); });
  }
  function confirmModal(text, onYes) {
    openModal('<div class="modal-card" style="width:460px"><h2>请确认</h2><p class="sub" style="margin-bottom:0">' + text + '</p>' +
      '<div class="modal-foot"><button class="btn" id="cf-no">取消</button><button class="btn primary" id="cf-yes">确定</button></div></div>');
    $('#cf-no').addEventListener('click', closeModal);
    $('#cf-yes').addEventListener('click', function () { closeModal(); onYes(); });
  }
  function showHelp() {
    openModal('<div class="modal-card help"><h2>规则速览与操作说明</h2><p class="sub">数值与规则均取自《极无双自走棋玩法策划案 V1.8》</p>' +
      '<h4>操作</h4><ul>' +
      '<li><kbd>点击商店卡</kbd> 购买，主将进入备战席（同名同星自动合成，返 1 金；买一张整店换手）。</li>' +
      '<li><kbd>拖拽商店卡</kbd> 到棋盘 / 备战席：购买并直接落位。</li>' +
      '<li><kbd>拖拽</kbd> 备战席主将 → 蜂巢格：上阵；棋盘内拖拽：调整站位（落在其他主将上则互换）；棋盘 → 备战席：下阵。</li>' +
      '<li>拖到棋盘右下 <kbd>出售</kbd> 区，或选中后点详情里的「出售」按钮：出售（一星 c−1 / 二星 2c−1 / 三星 4c−1）。</li>' +
      '<li>点玩家列表可侦察其他玩家的阵容；点右上 <kbd>开始战斗</kbd> 推进回合，战斗可调速或跳过。</li></ul>' +
      '<h4>流程</h4><ul><li>开局事件投票 → 准备（买 / 卖 / 合成 / 布阵）→ 自动战斗（1v1）→ 扣血结算 → 下一回合；活到最后者胜。</li>' +
      '<li>4 人时 3 回合为一个配对周期；剩 3 人时一人打另一人的镜像（镜像胜负只对挑战者结算）。</li>' +
      '<li>第 10 回合开始时仍不止一人 → 保底阶段，每回合基础扣血 20，直到只剩一人。</li></ul>' +
      '<h4>经济</h4><ul><li>金币按 5/6/7/7/8/8/9/9/10/10 发放（共 79），跨回合保留；无利息、无手动刷新、无锁店。</li>' +
      '<li>全房共享牌库 130 张：1 费 6 将 ×8、2 费 5 将 ×6、3 费 8 将 ×4、4 费 5 将 ×4；卖出按份数回到牌库。</li>' +
      '<li>人口靠等级：每回合免费 +2 经验，准备阶段可花 4 金买 4 经验（顶栏「升人口」按钮）；升级即人口上限 +1，1→6 级逐级需 2/4/6/8/10 经验；开战时场上未满会从备战席自动补位。</li></ul>' +
      '<h4>阵营羁绊</h4><ul><li>棋盘上的同国主将（同名只计 1 次）人数达标即激活，加成只对该国主将生效，备战席不计入：' +
      '<b>蜀</b> 2/4 人 攻击 +12%/+25%；<b>魏</b> 2/4 人 防御 +15%/+30%、4 人另加生命 +10%；' +
      '<b>吴</b> 2/3 人 怒气获取 +30%/+60%、3 人另加开局怒气 30；<b>群</b> 2/4 人 暴击 +8%/+15%、4 人另加暴击伤害 +40%。</li></ul>' +
      '<h4>战斗</h4><ul><li>伤害 = max(1, 攻击 × (1 − 防御/(防御+200)) × 倍率)；暴击 10%（×1.5）、闪避 5%、普攻间隔 0.8 秒。</li>' +
      '<li>怒气满 100 自动释放唯一主动技能；普攻命中 +10、受击每秒 +5。第 20 秒起 Frenzy：攻速 ×2。</li>' +
      '<li>败方扣血 = 回合基础扣血（4/4/5/5/6/6/7/7/8/8）+ ceil(胜方剩余主将数 / 2)；平局双方各扣基础值。</li></ul>' +
      '<div class="modal-foot"><button class="btn primary" id="hp-ok">知道了</button></div></div>');
    $('#hp-ok').addEventListener('click', closeModal);
  }
  function showGameOver() {
    var rk = game.ranking || game.players.slice().sort(function (a, b) { return a.place - b.place || b.hp - a.hp; });
    var me = game.human;
    var head = me.place === 1 ? '吃鸡！第 1 名' : '对局结束 · 你获得第 ' + me.place + ' 名';
    var rows = rk.map(function (p) {
      return '<tr class="' + (p.isHuman ? 'me' : '') + '"><td>' + p.place + '</td><td>' + esc(p.name) + '</td><td>' +
        (p.alive ? '剩余生命 ' + Math.max(0, p.hp) : '第 ' + p.elimRound + ' 回合淘汰') + '</td><td>' + p.wins + ' 胜 ' + p.losses + ' 负' + (p.draws ? ' ' + p.draws + ' 平' : '') +
        '</td><td>' + p.dmgDealt + '</td><td>' + p.threeStars + '</td></tr>';
    }).join('');
    openModal('<div class="modal-card"><h2>' + head + '</h2><p class="sub">共 ' + game.round + ' 回合' + (game.round >= JZ.GUARANTEE_ROUND ? ' · 第 10 回合起进入保底阶段（基础扣血 20）' : '') +
      ' · 全局事件：' + (game.event ? game.event.name + '（' + game.event.desc + '）' : '—') + '</p>' +
      '<table class="rank"><tr><th>名次</th><th>玩家</th><th>结果</th><th>战绩</th><th>累计造成统帅伤害</th><th>合成三星</th></tr>' + rows + '</table>' +
      '<div class="modal-foot"><button class="btn" id="go-close">留在本局查看</button><button class="btn primary" id="go-again">再来一局</button></div></div>');
    $('#go-again').addEventListener('click', function () { closeModal(); newGame(); });
    $('#go-close').addEventListener('click', closeModal);
  }

  /* ================= 结算浮层 ================= */
  function itemText(it) {
    var A = game.players[it.a], B = game.players[it.b];
    if (it.kind === 'real') {
      if (it.winner === -1) return A.name + ' 与 ' + B.name + ' 平局' + (it.timeout ? '（30 秒到时）' : '（同归于尽）') + '，各扣 <b>' + it.dmg + '</b>';
      var W = game.players[it.winner], L = game.players[it.loser];
      return W.name + ' 胜 ' + L.name + '：' + L.name + ' 扣血 <b>' + it.dmg + '</b>（基础 ' + it.base + ' + 胜方剩余 ' + it.remaining + ' 名 → ' + it.extra + '）';
    }
    if (it.winner === -1) return A.name + ' 挑战 ' + B.name + ' 的镜像：平局，' + A.name + ' 扣 <b>' + it.dmg + '</b>';
    if (it.winner === it.a) return A.name + ' 挑战 ' + B.name + ' 的镜像：镜像胜（不计胜场）';
    return A.name + ' 挑战 ' + B.name + ' 的镜像：镜像胜，' + A.name + ' 扣血 <b>' + it.dmg + '</b>（基础 ' + it.base + ' + 剩余 ' + it.remaining + ' 名 → ' + it.extra + '）';
  }
  function myTitle(it) {
    if (it.kind === 'real') return it.winner === 0 ? ['胜利', 'win'] : (it.winner === -1 ? ['平局', 'draw'] : ['失败', 'lose']);
    if (it.a === 0) return it.winner === 0 ? ['镜像战 · 胜利', 'win'] : (it.winner === -1 ? ['镜像战 · 平局', 'draw'] : ['镜像战 · 失败', 'lose']);
    return ['你的镜像被挑战', 'draw'];
  }
  function myLine(it) {
    var opp = game.players[it.a === 0 ? it.b : it.a];
    if (it.kind === 'real') {
      if (it.winner === 0) return opp.name + ' 扣血 ' + it.dmg + '（基础 ' + it.base + ' + 我方剩余 ' + it.remaining + ' 名 → ' + it.extra + '）';
      if (it.winner === -1) return '双方各扣 ' + it.dmg + (it.timeout ? '（30 秒到时未分胜负）' : '（同时间片全灭）');
      return '你扣血 ' + it.dmg + '（基础 ' + it.base + ' + 对手剩余 ' + it.remaining + ' 名 → ' + it.extra + '）';
    }
    if (it.a === 0) {
      if (it.winner === 0) return '你击败了 ' + opp.name + ' 的镜像（镜像胜不计胜场）';
      if (it.winner === -1) return '你扣血 ' + it.dmg;
      return '你扣血 ' + it.dmg + '（基础 ' + it.base + ' + 镜像剩余 ' + it.remaining + ' 名 → ' + it.extra + '）';
    }
    return opp.name + ' 挑战你的镜像：' + (it.winner === it.b ? '镜像胜' : (it.winner === -1 ? '平局' : '挑战者胜')) + '，你不受影响';
  }
  function showResult(res, partial) {
    var box = $('#result'), mine = null, others = [], html = '';
    res.items.forEach(function (it) { if (it.a === 0 || it.b === 0) mine = it; else others.push(it); });
    if (mine) { var tt = myTitle(mine); html += '<div class="res-title ' + tt[1] + '">' + tt[0] + '</div><div class="res-line">' + myLine(mine) + '</div>'; }
    else html += '<div class="res-title draw">回合结算</div>';
    var sub = [];
    others.forEach(function (it) { sub.push(itemText(it)); });
    if (partial) sub.push('另一组战斗仍在进行…');
    else {
      res.eliminated.forEach(function (id) { var p = game.players[id]; sub.push(p.name + ' 被淘汰（当前第 ' + p.place + ' 名）'); });
      if (res.guarantee) sub.push('保底阶段：每回合基础扣血 20');
    }
    if (sub.length) html += '<div class="res-sub">' + sub.join('<br>') + '</div>';
    box.innerHTML = html; box.classList.remove('hidden');
  }
  function provisionalItem() {
    var hb = game.humanBattle();
    if (!hb || !hb.done) return null;
    var r = hb.battle.result, base = JZ.baseDamage(game.round), extra = Math.ceil(r.remaining / 2);
    if (hb.kind === 'real') {
      if (r.winner === -1) return { kind: 'real', a: 0, b: hb.b, winner: -1, dmg: base, base: base, extra: 0, remaining: 0, timeout: r.timeout };
      return { kind: 'real', a: 0, b: hb.b, winner: r.winner === 0 ? 0 : hb.b, loser: r.winner === 0 ? hb.b : 0, dmg: base + extra, base: base, extra: extra, remaining: r.remaining, timeout: false };
    }
    if (r.winner === -1) return { kind: 'mirror', a: 0, b: hb.b, winner: -1, dmg: base, base: base, extra: 0, remaining: 0, timeout: r.timeout };
    if (r.winner === 0) return { kind: 'mirror', a: 0, b: hb.b, winner: 0, dmg: 0, base: base, extra: 0, remaining: r.remaining, timeout: false };
    return { kind: 'mirror', a: 0, b: hb.b, winner: hb.b, dmg: base + extra, base: base, extra: extra, remaining: r.remaining, timeout: false };
  }

  /* ================= 流程 ================= */
  function afterRoundStart() {
    viewPid = -1; selected = null; hover = null; fx = []; pending = []; acc = 0; partialShown = false;
    $('#result').classList.add('hidden');
    var hm = game.humanMatch(), msg = '第 ' + game.round + ' 回合：获得 ' + JZ.goldFor(game.round) + ' 金币';
    if (hm) msg += ' · 本回合对手：' + game.players[hm.opp].name + (hm.kind === 'mirror' ? ' 的镜像' : '');
    if (game.round === JZ.GUARANTEE_ROUND) msg += ' · 进入保底阶段（基础扣血 20）';
    log('<span class="lg-m">—— ' + msg + ' ——</span>');
    refreshAll();
    toast(msg);
  }
  function startBattle() {
    if (!game.beginBattle()) return;
    acc = 0; fx = []; pending = []; partialShown = false; hover = null;
    $('#result').classList.add('hidden');
    log('<span class="lg-m">—— 第 ' + game.round + ' 回合战斗开始 ——</span>');
    refreshAll();
  }
  function onBattlesDone() {
    if (game.phase !== 'battle') return;
    var res = game.settle();
    acc = 0;
    showResult(res, false);
    refreshAll();
  }
  function onMain() {
    if (!game) return;
    switch (game.phase) {
      case 'prep':
        if (!game.unitsOf(game.human).length) { confirmModal('你没有任何主将，开战将直接判负。确定开始战斗吗？', startBattle); return; }
        startBattle();
        break;
      case 'battle':
        game.stepBattles(1e9); drain(true); onBattlesDone();
        break;
      case 'result':
        if (game.over) { game.finish(); refreshAll(); showGameOver(); }
        else if (!game.human.alive) { game.fastForward(); refreshAll(); showGameOver(); }
        else { game.nextRound(); afterRoundStart(); }
        break;
      case 'over': newGame(); break;
    }
  }
  function newGame(seed) {
    if (seed === undefined) { var m = /[?&]seed=(\d+)/.exec(location.search); seed = m ? parseInt(m[1], 10) : undefined; }
    game = new JZ.Game({ seed: seed });
    game.onBattleEvent = function (bt, type, data, t) { if (bt.a === 0 || bt.b === 0) pending.push({ type: type, data: data, t: t }); };
    viewPid = -1; selected = null; hover = null; drag = null; fx = []; pending = []; acc = 0; partialShown = false;
    hideGhost();
    $('#result').classList.add('hidden');
    $('#log-body').innerHTML = '';
    showEventModal();
    refreshAll();
  }

  /* ================= 拖拽 ================= */
  function showGhost(hero, star) {
    var g = $('#ghost');
    g.querySelector('.g-piece').textContent = hero.char;
    g.querySelector('.g-piece').style.background = JZ.FACTION_COLORS[hero.faction];
    g.querySelector('.g-piece').style.borderColor = JZ.COST_COLORS[hero.cost];
    g.querySelector('.g-name').textContent = hero.id + ' ' + stars(star);
    g.classList.remove('hidden');
  }
  function moveGhost(x, y) { var g = $('#ghost'); g.style.left = x + 'px'; g.style.top = y + 'px'; }
  function hideGhost() { $('#ghost').classList.add('hidden'); }
  function canvasPoint(e) { var r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  function doSell(u) {
    var r = game.sell(game.human, u);
    if (!r.ok) { toast(r.reason); return; }
    toast('已出售 ' + H[u.heroId].id + ' ' + stars(u.star) + '，获得 ' + r.price + ' 金');
    selected = null; hover = null;
    refreshAll();
  }
  function clickBuy(slot) {
    if (game.phase !== 'prep' && game.phase !== 'battle') { toast('当前阶段不能购买'); return; }
    var r = game.buy(game.human, slot);
    if (!r.ok) { toast(r.reason); return; }
    selected = { kind: 'own', u: r.unit };
    toast(r.merged ? '合成 ' + r.hero.id + ' ' + stars(r.unit.star) + '，返还 1 金' : '购入 ' + r.hero.id + '，已放入备战席');
    refreshAll();
  }
  function buyTo(slot, t) {
    var r = game.buy(game.human, slot);
    if (!r.ok) { toast(r.reason); return; }
    var u = r.unit;
    if (u.loc === 'bench') {
      var m = game.moveUnit(game.human, u, t);
      if (!m.ok) toast('已购入备战席（' + m.reason + '）');
    }
    selected = { kind: 'own', u: game.findUnit(game.human, u.uid) || u };
    refreshAll();
  }

  canvas.addEventListener('pointerdown', function (e) {
    if (e.button !== 0 || !game) return;
    var hit = unitAt(canvasPoint(e));
    selected = hit; refreshDetail();
    if (hit && hit.kind === 'own' && canDrag(hit.u)) {
      drag = { source: 'canvas', unit: hit.u, sx: e.clientX, sy: e.clientY, active: false, target: null };
      try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* 忽略 */ }
    }
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!game) return;
    var pt = canvasPoint(e);
    if (drag && drag.source === 'canvas') {
      if (!drag.active && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 5) { drag.active = true; showGhost(H[drag.unit.heroId], drag.unit.star); }
      if (drag.active) { moveGhost(e.clientX, e.clientY); drag.target = hitTest(pt); }
      return;
    }
    var hit = unitAt(pt);
    if (!sameRef(hit, hover)) { hover = hit; refreshDetail(); }
    canvas.style.cursor = hit && hit.kind === 'own' && canDrag(hit.u) ? 'grab' : 'default';
  });
  canvas.addEventListener('pointerup', function (e) {
    if (!drag || drag.source !== 'canvas') return;
    var d = drag, t = hitTest(canvasPoint(e));
    drag = null; hideGhost();
    if (!d.active) return;
    if (!t) { refreshAll(); return; }
    if (t.type === 'sell') { doSell(d.unit); return; }
    var r = game.moveUnit(game.human, d.unit, t);
    if (!r.ok) toast(r.reason);
    selected = { kind: 'own', u: d.unit };
    refreshAll();
  });
  canvas.addEventListener('pointercancel', function () { if (drag && drag.source === 'canvas') { drag = null; hideGhost(); } });
  canvas.addEventListener('pointerleave', function () { if (!drag && hover && hover.kind !== 'hero') { hover = null; refreshDetail(); } });

  $('#shop-list').addEventListener('pointerdown', function (e) {
    if (e.button !== 0 || !game) return;
    var card = e.target.closest('.card');
    if (!card || !card.dataset.slot) return;
    if (game.phase !== 'prep' && game.phase !== 'battle') { toast('当前阶段不能购买'); return; }
    drag = { source: 'shop', slot: +card.dataset.slot, sx: e.clientX, sy: e.clientY, active: false, target: null };
  });
  window.addEventListener('pointermove', function (e) {
    if (!drag || drag.source !== 'shop') return;
    if (!drag.active && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 6) {
      var id = game.human.shop[drag.slot];
      if (!id) { drag = null; return; }
      drag.active = true; showGhost(H[id], 1);
    }
    if (drag.active) {
      moveGhost(e.clientX, e.clientY);
      var r = canvas.getBoundingClientRect();
      drag.target = (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom)
        ? hitTest({ x: e.clientX - r.left, y: e.clientY - r.top }) : null;
    }
  });
  window.addEventListener('pointerup', function (e) {
    if (!drag || drag.source !== 'shop') return;
    var d = drag; drag = null; hideGhost();
    if (!d.active) { clickBuy(d.slot); return; }
    if (!d.target) { if (e.target === canvas) toast('拖到己方蜂巢格或备战席即可购买'); return; }
    if (d.target.type === 'sell') { toast('拖到己方蜂巢格或备战席即可购买'); return; }
    buyTo(d.slot, d.target);
  });
  function heroHover(container) {
    container.addEventListener('pointerover', function (e) {
      var el = e.target.closest('[data-hero]');
      if (el && (!hover || hover.kind !== 'hero' || hover.id !== el.dataset.hero)) { hover = { kind: 'hero', id: el.dataset.hero }; refreshDetail(); }
    });
    container.addEventListener('pointerout', function () { if (hover && hover.kind === 'hero') { hover = null; refreshDetail(); } });
  }
  heroHover($('#shop-list')); heroHover($('#pool-list'));

  $('#players-list').addEventListener('click', function (e) {
    var el = e.target.closest('.pl');
    if (!el) return;
    var pid = +el.dataset.pid;
    if (pid === 0 || !game.players[pid].alive) return;
    viewPid = (viewPid === pid) ? -1 : pid;
    refreshPlayers();
    toast(viewPid >= 0 ? '正在侦察 ' + game.players[pid].name + ' 的阵容（再点一次恢复为本回合对手）' : '已恢复为本回合对手');
  });
  $('#detail-body').addEventListener('click', function (e) {
    if (e.target.closest('.sell-btn') && selected && selected.kind === 'own') doSell(selected.u);
  });
  $('#btn-main').addEventListener('click', onMain);
  $('#btn-xp').addEventListener('click', function () {
    var p = game.human, r = game.buyXp(p);
    if (!r.ok) { toast(r.reason); return; }
    toast(r.leveled ? '⬆ 人口升至 ' + r.level + '！（上限 ' + JZ.popCap(p) + ' 人）' : '经验 +4（' + p.level + ' 级 · ' + p.xp + '/' + JZ.XP_NEED[p.level] + '）');
    refreshAll();
  });
  $('#btn-help').addEventListener('click', showHelp);
  $('#speed').addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    speed = +b.dataset.s;
    Array.prototype.forEach.call(this.querySelectorAll('button'), function (x) { x.classList.toggle('on', x === b); });
  });
  window.addEventListener('resize', layout);

  /* ================= 主循环 ================= */
  function frame(ts) {
    var dt = Math.min(0.1, (ts - lastTs) / 1000 || 0);
    lastTs = ts;
    if (game && game.phase === 'battle') {
      acc += dt * speed;
      var n = 0;
      while (acc >= JZ.DT && n < 60) { game.stepBattles(1); acc -= JZ.DT; n++; drain(false); }
      if (n >= 60) acc = 0;
      var hb = game.humanBattle();
      uiClock = hb ? hb.battle.time + acc : uiClock + dt * speed;
      if (game.allBattlesDone()) onBattlesDone();
      else if (hb && hb.done && !partialShown) {
        var it = provisionalItem();
        if (it) { partialShown = true; showResult({ items: [it], eliminated: [], guarantee: false }, true); }
      }
      detailTimer += dt;
      if (detailTimer > 0.15) { detailTimer = 0; if ((hover && hover.kind === 'battle') || (selected && selected.kind === 'battle')) refreshDetail(); }
    } else {
      uiClock += dt * speed;
    }
    render();
    requestAnimationFrame(frame);
  }

  /* 调试 / 自动化测试入口 */
  window.JZDemo = {
    getGame: function () { return game; },
    geo: geo, hexCenter: hexCenter, benchCenter: benchCenter,
    newGame: newGame, startBattle: startBattle, onMain: onMain
  };

  layout();
  newGame();
  requestAnimationFrame(frame);
})();
