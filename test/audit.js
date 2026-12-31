/* 布局与绘制审计（无法目视截图时用）：真实浏览器里摆一个满盘局面，检查
 * 1) DOM 文本是否溢出 / 面板是否被裁切；2) 棋盘与棋子是否真的画到了画布上（读像素）；
 * 3) 标签与血条在相邻蜂巢格之间是否互相遮挡（几何计算）。
 * 用法：node test/audit.js */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path'), http = require('http');

const CHROME = process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9334;
const root = path.join(__dirname, '..');
const profile = path.join(root, '.chrome-profile-audit');
fs.mkdirSync(profile, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJSON = (url) => new Promise((res, rej) => {
  http.get(url, (r) => { let s = ''; r.on('data', (d) => (s += d)); r.on('end', () => { try { res(JSON.parse(s)); } catch (e) { rej(e); } }); }).on('error', rej);
});

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl); this.id = 0; this.cbs = new Map(); this.problems = [];
    this.ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id && this.cbs.has(d.id)) { const c = this.cbs.get(d.id); this.cbs.delete(d.id); d.error ? c.rej(new Error(d.error.message)) : c.res(d.result); }
      else if (d.method === 'Runtime.exceptionThrown') this.problems.push('exception: ' + (d.params.exceptionDetails.exception && d.params.exceptionDetails.exception.description || d.params.exceptionDetails.text));
      else if (d.method === 'Runtime.consoleAPICalled' && (d.params.type === 'error' || d.params.type === 'warning')) this.problems.push('console.' + d.params.type + ': ' + d.params.args.map((a) => a.value || a.description).join(' '));
    };
  }
  open() { return new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; }); }
  send(method, params) { const id = ++this.id; return new Promise((res, rej) => { this.cbs.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params: params || {} })); }); }
  async ev(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('evaluate failed: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    return r.result.value;
  }
  async mouse(type, x, y, extra) { await this.send('Input.dispatchMouseEvent', Object.assign({ type, x, y, button: 'none', buttons: 0 }, extra || {})); }
  async click(x, y) {
    await this.mouse('mouseMoved', x, y);
    await this.mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 });
    await this.mouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: 1 });
  }
}

(async () => {
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,900', 'about:blank'], { stdio: 'ignore' });
  let cdp = null, bad = 0;
  const fail = (msg) => { bad++; console.log('  ✗ ' + msg); };
  const ok = (msg) => console.log('  ✓ ' + msg);
  try {
    let targets = null;
    for (let i = 0; i < 60 && !targets; i++) { await sleep(250); try { targets = await getJSON(`http://127.0.0.1:${PORT}/json/list`); } catch (_) { } }
    if (!targets) throw new Error('Chrome 调试端口未就绪');
    cdp = new CDP(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: 'file:///' + path.join(root, 'index.html').replace(/\\/g, '/') + '?seed=7' });
    await sleep(1200);
    const rectOf = (sel) => cdp.ev('(function(){var e=document.querySelector(' + JSON.stringify(sel) + ');var r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()');
    let r = await rectOf('.event-card'); await cdp.click(r.x, r.y); await sleep(150);
    r = await rectOf('#ev-go'); await cdp.click(r.x, r.y); await sleep(300);

    /* 摆一个满盘局面：6 名上阵（前后两排错位）+ 3 名备战席 */
    const setup = await cdp.ev(`(function(){
      var g = JZDemo.getGame(), p = g.human;
      g.round = 7;                       // 临时按 6 人口摆满盘局面
      p.gold = 200;
      var cells = [[2,4],[3,4],[1,5],[4,5],[2,6],[5,4]];
      var n = 0;
      for (var k = 0; k < 40 && n < 9; k++) {
        for (var i = 0; i < 5 && n < 9; i++) {
          if (!p.shop[i]) continue;
          var res = g.buy(p, i);
          if (!res.ok) continue;
          if (n < 6 && res.unit.loc === 'bench') g.moveUnit(p, res.unit, { type: 'hex', c: cells[n][0], r: cells[n][1] });
          n++;
        }
      }
      return { board: g.boardCount(p), bench: p.bench.filter(Boolean).length, gold: p.gold };
    })()`);
    await sleep(400);
    console.log('局面：上阵 ' + setup.board + '、备战 ' + setup.bench);

    /* ---- 1. DOM 溢出 ---- */
    const dom = await cdp.ev(`(function(){
      var out = { page: [document.documentElement.scrollWidth, innerWidth, document.documentElement.scrollHeight, innerHeight], overflow: [], clipped: [], hud: [document.getElementById('hud').scrollWidth, document.getElementById('hud').clientWidth] };
      document.querySelectorAll('.c-name,.c-stats,.chiph,.pl-info,.pl-top,.d-row,.d-stats,.tg,.chip,.res-line').forEach(function (e) {
        if (e.scrollWidth > e.clientWidth + 1) out.overflow.push(e.className + ' «' + e.textContent.slice(0, 14) + '» ' + e.scrollWidth + '>' + e.clientWidth);
      });
      document.querySelectorAll('#shop-list .card').forEach(function (card, n) {
        var prev = null;
        Array.prototype.forEach.call(card.children, function (ch) {
          var r = ch.getBoundingClientRect();
          if (prev && r.top < prev.bottom - 0.5) out.overflow.push('商店卡#' + n + ' 内部重叠：' + prev.className + ' / ' + ch.className);
          prev = r;
        });
      });
      ['players', 'shop', 'detail', 'pool'].forEach(function (id) { var e = document.getElementById(id); out.clipped.push(id + ':' + e.scrollHeight + '/' + e.clientHeight); });
      var c = document.getElementById('board').getBoundingClientRect(), s = document.getElementById('stage').getBoundingClientRect();
      out.canvas = [Math.round(c.width), Math.round(c.height), Math.round(s.width), Math.round(s.height)];
      return out;
    })()`);
    if (dom.page[0] > dom.page[1] + 1 || dom.page[2] > dom.page[3] + 1) fail('页面出现滚动条 ' + dom.page.join('/')); else ok('页面无滚动条');
    if (dom.hud[0] > dom.hud[1] + 1) fail('顶栏溢出 ' + dom.hud.join('>')); else ok('顶栏完整');
    if (dom.overflow.length) dom.overflow.forEach((o) => fail('文本溢出 ' + o)); else ok('商店卡 / 牌库 / 玩家行 / 详情文本均无溢出');
    const clipped = dom.clipped.filter((s) => { const [id, v] = s.split(':'); const [a, b] = v.split('/').map(Number); return id !== 'pool' && a > b + 1; });
    if (clipped.length) fail('面板内容被裁切 ' + clipped.join(' ')); else ok('玩家 / 商店 / 详情面板完整（牌库 ' + dom.clipped.find((s) => s.startsWith('pool')) + '）');
    if (dom.canvas[0] > dom.canvas[2] || dom.canvas[1] > dom.canvas[3]) fail('棋盘超出舞台 ' + dom.canvas.join('×')); else ok('棋盘 ' + dom.canvas[0] + '×' + dom.canvas[1] + ' 完整放进舞台 ' + dom.canvas[2] + '×' + dom.canvas[3]);

    /* ---- 2. 画布像素 ---- */
    const px = await cdp.ev(`(function(){
      var cv = document.getElementById('board'), c = cv.getContext('2d'), G = JZDemo.geo, R = G.R, dpr = cv.width / G.cw;
      function at(x, y) { var d = c.getImageData(Math.round(x * dpr), Math.round(y * dpr), 1, 1).data; return [d[0], d[1], d[2], d[3]]; }
      var own = 0, ene = 0, blank = 0;
      for (var r = 0; r < 8; r++) for (var col = 0; col < 6; col++) { var p = JZDemo.hexCenter(col, r), d = at(p.x + 0.74 * R, p.y); if (d[3] < 100) blank++; else if (r >= 4 ? d[2] > d[0] : d[0] > d[2]) { if (r >= 4) own++; else ene++; } }
      var g = JZDemo.getGame(), units = [], bad = 0, labelMiss = 0;
      g.unitsOf(g.human).forEach(function (u) {
        var p = u.loc === 'board' ? JZDemo.hexCenter(u.c, u.r) : JZDemo.benchCenter(u.slot), f = u.loc === 'board' ? 1 : 0.92;
        var h = at(p.x - 0.22 * R * f, p.y + (u.loc === 'board' ? 0 : 0.03 * R) - 0.3 * R * f), mx = Math.max(h[0], h[1], h[2]), mn = Math.min(h[0], h[1], h[2]);
        if (mx < 90 || mx - mn < 35) bad++;
        var white = 0;
        for (var dx = -0.6; dx <= 0.6; dx += 0.012) { var t = at(p.x + dx * R, p.y + (u.loc === 'board' ? 0 : 0.03 * R) + 0.5 * R * f); if (t[0] > 180 && t[1] > 180 && t[2] > 180) white++; }
        if (!white) labelMiss++;
        units.push(u.heroId);
      });
      var benchOk = 0, sellOk = 0;
      for (var i = 0; i < 6; i++) { var bp = JZDemo.benchCenter(i), bd = at(bp.x - 0.55 * R, bp.y - 0.55 * R); if (bd[3] > 10 && bd[2] > bd[0]) benchOk++; }
      var sd = at(G.sellX + 0.2 * R, G.benchY + 0.2 * R); if (sd[3] > 10 && sd[0] > sd[2]) sellOk++;
      return { own: own, ene: ene, blank: blank, n: units.length, bad: bad, labelMiss: labelMiss, benchOk: benchOk, sellOk: sellOk };
    })()`);
    if (px.blank || px.own !== 24 || px.ene !== 24) fail('蜂巢格着色异常 ' + JSON.stringify(px)); else ok('48 个蜂巢格全部绘制：己方 24 格偏蓝、敌方 24 格偏红');
    if (px.bad) fail(px.bad + ' 个棋子头部颜色异常（未画出）'); else ok(px.n + ' 个棋子（棋盘 + 备战席）头部均已绘制');
    if (px.labelMiss) fail(px.labelMiss + ' 个棋子名字未绘制'); else ok('棋子名字标签均已绘制');
    if (px.benchOk !== 6) fail('备战席格子只画出 ' + px.benchOk + '/6'); else ok('备战席 6 个格子均已绘制');
    if (!px.sellOk) fail('出售区未绘制'); else ok('出售区已绘制');

    /* ---- 3. 标签 / 血条几何 ---- */
    const geoChk = await cdp.ev(`(function(){
      var G = JZDemo.geo, R = G.R, cv = document.getElementById('board'), c = cv.getContext('2d');
      var font = Math.max(10, Math.round(0.27 * R)) + 'px "Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif';
      c.font = font;
      var widest = 0, who = '';
      JZ.HEROES.forEach(function (h) { var w = c.measureText(h.id).width; if (w > widest) { widest = w; who = h.id; } });
      return { R: R, hexW: G.W, widest: widest, who: who, barW: 1.3 * R, nameH: 0.27 * R, barTop: 0.84 * R, nameBottom: 0.5 * R + 0.135 * R, pieceBottom: 0.69 * R, rowGap: 1.5 * R };
    })()`);
    if (geoChk.widest > geoChk.hexW - 0.08 * geoChk.R) fail('最长名字「' + geoChk.who + '」宽 ' + geoChk.widest.toFixed(1) + 'px，接近格宽 ' + geoChk.hexW.toFixed(1) + 'px，同排相邻会相碰');
    else ok('最长名字「' + geoChk.who + '」宽 ' + geoChk.widest.toFixed(1) + 'px < 格宽 ' + geoChk.hexW.toFixed(1) + 'px（R=' + geoChk.R.toFixed(1) + '）');
    const lowerBarsTop = geoChk.rowGap - geoChk.barTop;           // 下一行棋子的血条顶边，相对本行格心
    if (lowerBarsTop < geoChk.nameBottom) fail('下一行血条会压到本行名字：' + lowerBarsTop.toFixed(3) + ' < ' + geoChk.nameBottom.toFixed(3));
    else ok('下一行血条顶边 y=' + lowerBarsTop.toFixed(3) + 'R 在本行名字底边 y=' + geoChk.nameBottom.toFixed(3) + 'R 之下，不遮挡');
    if (geoChk.barW >= geoChk.hexW) fail('血条宽度超过格宽'); else ok('血条宽 ' + geoChk.barW.toFixed(1) + 'px < 格宽 ' + geoChk.hexW.toFixed(1) + 'px');

    /* ---- 4. 战斗中的血条像素 + 结算浮层位置 ---- */
    r = await rectOf('#btn-main'); await cdp.click(r.x, r.y); await sleep(1800);
    const bar = await cdp.ev(`(function(){
      var cv = document.getElementById('board'), c = cv.getContext('2d'), G = JZDemo.geo, R = G.R, dpr = cv.width / G.cw, hb = JZDemo.getGame().humanBattle();
      if (!hb) return { err: 'no battle' };
      var u = hb.battle.units.filter(function (x) { return !x.dead && x.side === 0; })[0];
      if (!u) return { err: 'no ally' };
      var p = JZDemo.hexCenter(u.c, u.r), d = c.getImageData(Math.round((p.x - 0.5 * R) * dpr), Math.round((p.y - 0.775 * R) * dpr), 1, 1).data;
      return { rgb: [d[0], d[1], d[2]], name: u.name, hp: u.hp, max: u.maxHp, t: hb.battle.time };
    })()`);
    if (bar.err) fail('战斗血条检查失败：' + bar.err);
    else if (!(bar.rgb[1] > 150 && bar.rgb[0] < 140)) fail('己方血条不是绿色：' + JSON.stringify(bar));
    else ok('战斗中血条已绘制（' + bar.name + ' 生命 ' + Math.round(bar.hp) + '/' + bar.max + '，t=' + bar.t.toFixed(1) + 's）');
    r = await rectOf('#btn-main'); await cdp.click(r.x, r.y); await sleep(500);
    const ov = await cdp.ev(`(function(){
      var res = document.getElementById('result').getBoundingClientRect(), c = document.getElementById('board').getBoundingClientRect(), G = JZDemo.geo;
      return { top: res.top - c.top, bottom: res.bottom - c.top, benchTop: G.benchY, left: res.left - c.left, right: res.right - c.left, cw: G.cw, text: document.getElementById('result').innerText.replace(/\\s+/g, ' ') };
    })()`);
    if (ov.bottom > ov.benchTop) fail('结算浮层压住了备战席：底 ' + ov.bottom.toFixed(0) + ' > 备战席顶 ' + ov.benchTop.toFixed(0));
    else ok('结算浮层位于棋盘上半场（底边 ' + ov.bottom.toFixed(0) + 'px < 备战席顶 ' + ov.benchTop.toFixed(0) + 'px），不挡备战席');

    if (cdp.problems.length) { cdp.problems.forEach((p) => fail('页面报错 ' + p)); } else ok('页面无报错');
    console.log(bad ? '审计发现 ' + bad + ' 处问题' : '审计通过');
  } catch (e) {
    console.error('审计中断：' + (e && e.stack || e));
    bad++;
  } finally {
    try { cdp && cdp.ws.close(); } catch (_) { }
    try { chrome.kill(); } catch (_) { }
    await sleep(400);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (_) { }
    process.exit(bad ? 1 : 0);
  }
})();
