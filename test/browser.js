/* 浏览器端到端测试：用无头 Chrome（DevTools 协议）真实点击 / 拖拽，跑完整局。
 * 用法：node test/browser.js [截图目录] */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path'), http = require('http'), assert = require('assert');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9333;
const root = path.join(__dirname, '..');
const shots = path.resolve(process.argv[2] || path.join(root, 'test', 'shots'));
const profile = path.join(root, '.chrome-profile');
fs.mkdirSync(shots, { recursive: true });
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
      else if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') this.problems.push('log: ' + d.params.entry.text);
    };
  }
  open() { return new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; }); }
  send(method, params) { const id = ++this.id; return new Promise((res, rej) => { this.cbs.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params: params || {} })); }); }
  async ev(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('evaluate failed: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    return r.result.value;
  }
  async shot(name) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, name), Buffer.from(r.data, 'base64'));
  }
  async mouse(type, x, y, extra) { await this.send('Input.dispatchMouseEvent', Object.assign({ type, x, y, button: 'none', buttons: 0 }, extra || {})); }
  async click(x, y) {
    await this.mouse('mouseMoved', x, y);
    await this.mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 });
    await this.mouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: 1 });
  }
  async drag(x1, y1, x2, y2) {
    await this.mouse('mouseMoved', x1, y1);
    await this.mouse('mousePressed', x1, y1, { button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 8; i++) { await this.mouse('mouseMoved', x1 + (x2 - x1) * i / 8, y1 + (y2 - y1) * i / 8, { button: 'left', buttons: 1 }); await sleep(25); }
    await this.mouse('mouseReleased', x2, y2, { button: 'left', buttons: 0, clickCount: 1 });
    await sleep(120);
  }
}

(async () => {
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,900', 'about:blank'], { stdio: 'ignore' });
  let cdp = null, exitCode = 0;
  const done = (code) => { exitCode = code; try { cdp && cdp.ws.close(); } catch (_) { } try { chrome.kill(); } catch (_) { } };
  try {
    let targets = null;
    for (let i = 0; i < 60 && !targets; i++) { await sleep(250); try { targets = await getJSON(`http://127.0.0.1:${PORT}/json/list`); } catch (_) { } }
    if (!targets) throw new Error('Chrome 调试端口未就绪');
    const page = targets.find((t) => t.type === 'page');
    cdp = new CDP(page.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Log.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const url = 'file:///' + path.join(root, 'index.html').replace(/\\/g, '/') + '?seed=20261222';
    await cdp.send('Page.navigate', { url });
    await sleep(1500);

    const G = (expr) => cdp.ev('(function(){var g=JZDemo.getGame();return ' + expr + '})()');
    const state = () => G('({phase:g.phase,round:g.round,gold:g.human.gold,hp:g.human.hp,board:g.boardCount(g.human),bench:g.human.bench.map(function(u){return u?u.heroId+"@"+u.star:null}),shop:g.human.shop.slice(),cap:JZ.popCap(Math.max(1,g.round)),over:g.over,alive:g.human.alive})');
    const rectOf = (sel) => cdp.ev('(function(){var e=document.querySelector(' + JSON.stringify(sel) + ');if(!e)return null;var r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height}})()');
    const pt = (expr) => cdp.ev('(function(){var r=document.getElementById("board").getBoundingClientRect(),p=' + expr + ';return {x:r.left+p.x,y:r.top+p.y}})()');
    const hex = (c, r) => pt('JZDemo.hexCenter(' + c + ',' + r + ')');
    const bench = (i) => pt('JZDemo.benchCenter(' + i + ')');
    const sellPt = () => pt('({x:JZDemo.geo.sellX+JZDemo.geo.slot/2,y:JZDemo.geo.benchY+JZDemo.geo.slot/2})');
    const unitAtBoard = (c, r) => G('(g.human.board[JZ.key(' + c + ',' + r + ')]||null)&&g.human.board[JZ.key(' + c + ',' + r + ')].heroId');
    const mainBtn = () => cdp.ev('document.getElementById("btn-main").textContent');
    const step = (msg) => console.log('  ✓ ' + msg);

    /* ---- 1. 开局事件 ---- */
    let s = await state();
    assert.strictEqual(s.phase, 'event');
    await cdp.shot('01-event.png');
    let r = await rectOf('.event-card');
    await cdp.click(r.x, r.y);
    await sleep(200);
    r = await rectOf('#ev-go');
    await cdp.click(r.x, r.y);
    await sleep(300);
    s = await state();
    assert.strictEqual(s.phase, 'prep'); assert.strictEqual(s.round, 1); assert.strictEqual(s.gold, 5); assert.strictEqual(s.cap, 1);
    step('开局事件投票 → 第 1 回合准备阶段（5 金、1 人口）');
    await cdp.shot('02-prep.png');

    /* ---- 2. 点击商店卡购买 → 备战席 ---- */
    const shopBefore = s.shop.join(',');
    r = await rectOf('.card.ok');
    await cdp.click(r.x, r.y);
    await sleep(200);
    s = await state();
    assert.strictEqual(s.bench.filter(Boolean).length, 1, '买卡后备战席应有 1 名主将');
    assert.ok(s.gold < 5, '金币应减少');
    assert.notStrictEqual(s.shop.join(','), shopBefore, '购买后整店应换手');
    step('点击商店卡购买：进入备战席，金币扣除，整店换手（剩余 ' + s.gold + ' 金）');

    /* ---- 3. 备战席 → 棋盘 ---- */
    let b = await bench(0), h = await hex(2, 5);
    await cdp.drag(b.x, b.y, h.x, h.y);
    s = await state();
    assert.strictEqual(s.board, 1); assert.ok(await unitAtBoard(2, 5), '主将应落在 (2,5)');
    assert.strictEqual(s.bench.filter(Boolean).length, 0);
    step('备战席拖到蜂巢格 (2,5)：上阵成功');
    await cdp.shot('03-onboard.png');

    /* ---- 4. 棋盘内换位 ---- */
    let h2 = await hex(4, 6);
    await cdp.drag(h.x, h.y, h2.x, h2.y);
    s = await state();
    assert.ok(await unitAtBoard(4, 6), '主将应移动到 (4,6)'); assert.strictEqual(await unitAtBoard(2, 5), null);
    step('棋盘内拖拽：(2,5) → (4,6) 站位调整成功');

    /* ---- 5. 棋盘 → 备战席 ---- */
    b = await bench(3);
    await cdp.drag(h2.x, h2.y, b.x, b.y);
    s = await state();
    assert.strictEqual(s.board, 0); assert.strictEqual(s.bench.filter(Boolean).length, 1); assert.ok(s.bench[3], '主将应在备战席第 4 格');
    step('棋盘拖回备战席第 4 格：下阵成功');

    /* ---- 6. 拖回棋盘，准备开战 ---- */
    h = await hex(3, 4);
    await cdp.drag(b.x, b.y, h.x, h.y);
    s = await state();
    assert.strictEqual(s.board, 1);
    step('再次拖上棋盘 (3,4)');

    /* ---- 7. 开始战斗 ---- */
    r = await rectOf('#btn-main');
    assert.strictEqual(await mainBtn(), '开始战斗');
    await cdp.click(r.x, r.y);
    await sleep(2500);
    s = await state();
    assert.strictEqual(s.phase, 'battle');
    await cdp.shot('04-battle.png');
    step('点「开始战斗」进入战斗阶段');
    r = await rectOf('#btn-main');
    await cdp.click(r.x, r.y);            // 跳过战斗
    await sleep(400);
    s = await state();
    assert.strictEqual(s.phase, 'result');
    assert.ok(await cdp.ev('!document.getElementById("result").classList.contains("hidden")'), '应显示结算浮层');
    await cdp.shot('05-result.png');
    step('点「跳过战斗」直接结算：' + (await cdp.ev('document.getElementById("result").innerText.replace(/\\s+/g," ")')));

    /* ---- 8. 下一回合；拖商店卡直购；出售；人口上限 ---- */
    r = await rectOf('#btn-main');
    await cdp.click(r.x, r.y);
    await sleep(300);
    s = await state();
    assert.strictEqual(s.phase, 'prep'); assert.strictEqual(s.round, 2); assert.strictEqual(s.cap, 2);
    step('第 2 回合开始（人口上限 2）');
    // 先买一张到备战席，再拖一张到棋盘
    const buyOne = async () => { const q = await rectOf('.card.ok'); if (!q) return false; await cdp.click(q.x, q.y); await sleep(200); return true; };
    const before = await state();
    r = await rectOf('.card.ok');
    const heroBought = await cdp.ev('JZ.HERO_BY_ID[' + JSON.stringify(before.shop.filter(Boolean)[0]) + '].id');
    void heroBought;
    // 拖商店卡到棋盘
    const cardSel = '.card.ok';
    let card = await cdp.ev('(function(){var e=document.querySelector(' + JSON.stringify(cardSel) + ');if(!e)return null;var r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,hero:e.dataset.hero,slot:+e.dataset.slot}})()');
    assert.ok(card, '应有买得起的商店卡');
    const pre = await state();
    h = await hex(1, 5);
    await cdp.drag(card.x, card.y, h.x, h.y);
    s = await state();
    assert.ok(s.gold < pre.gold, '拖卡购买应扣金币');
    const landed = await unitAtBoard(1, 5);
    if (!s.bench.filter(Boolean).length) assert.ok(landed, '拖卡应直接落在 (1,5)');
    step('商店卡拖到棋盘 (1,5)：购买并直接落位 → ' + (landed || '（备战席）'));
    await buyOne();
    s = await state();
    await cdp.shot('06-round2.png');
    // 出售：把备战席第一格拖到出售区
    const idx = s.bench.findIndex(Boolean);
    if (idx >= 0) {
      const goldBefore = s.gold;
      b = await bench(idx); const sp = await sellPt();
      await cdp.drag(b.x, b.y, sp.x, sp.y);
      s = await state();
      assert.strictEqual(s.bench[idx], null, '出售后备战席该格应为空');
      assert.ok(s.gold >= goldBefore, '出售不应扣金币');
      step('拖到「出售」区：出售成功（' + goldBefore + ' → ' + s.gold + ' 金）');
    }

    /* ---- 9. 自动打到结束 ---- */
    let guard = 0;
    while (guard++ < 40) {
      s = await state();
      if (s.phase !== 'prep') break;
      for (let i = 0; i < 4; i++) if (!(await buyOne())) break;
      r = await rectOf('#btn-main');
      await cdp.click(r.x, r.y); await sleep(150);              // 开始战斗
      r = await rectOf('#btn-main');
      await cdp.click(r.x, r.y); await sleep(250);              // 跳过
      s = await state();
      assert.strictEqual(s.phase, 'result');
      if (s.round === 5) await cdp.shot('07-round5-result.png');
      r = await rectOf('#btn-main');
      const label = await mainBtn();
      await cdp.click(r.x, r.y); await sleep(250);
      if (label === '查看结算' || label === '快进到结束') break;
    }
    s = await state();
    assert.strictEqual(s.phase, 'over', '对局应结束');
    assert.ok(await cdp.ev('!document.getElementById("modal").classList.contains("hidden")'), '应显示结算弹窗');
    await cdp.shot('08-gameover.png');
    step('对局结束：第 ' + s.round + ' 回合，名次 ' + (await G('g.human.place')) + '，结算弹窗已弹出');

    /* ---- 10. 小屏布局 + 再来一局 ---- */
    r = await rectOf('#go-again');
    await cdp.click(r.x, r.y);
    await sleep(300);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 650, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    r = await rectOf('.event-card'); await cdp.click(r.x, r.y); await sleep(150);
    r = await rectOf('#ev-go'); await cdp.click(r.x, r.y); await sleep(400);
    await cdp.shot('09-small-1366x650.png');
    const fit = await cdp.ev('(function(){var c=document.getElementById("board").getBoundingClientRect(),s=document.getElementById("stage").getBoundingClientRect();return {cw:Math.round(c.width),ch:Math.round(c.height),sw:Math.round(s.width),sh:Math.round(s.height),scroll:document.documentElement.scrollHeight>innerHeight||document.documentElement.scrollWidth>innerWidth}})()');
    assert.ok(fit.cw <= fit.sw && fit.ch <= fit.sh, '棋盘应完整放进舞台');
    step('再来一局 + 1366×650 小屏：棋盘 ' + fit.cw + '×' + fit.ch + '，无溢出');

    if (cdp.problems.length) { console.error('页面报错：\n' + cdp.problems.join('\n')); exitCode = 1; }
    else console.log('页面无报错（0 个异常 / console.error）');
    console.log(exitCode ? '测试失败' : '全部通过');
  } catch (e) {
    console.error('测试失败：' + (e && e.stack || e));
    if (cdp) try { await cdp.shot('zz-failure.png'); } catch (_) { }
    if (cdp && cdp.problems.length) console.error('页面报错：\n' + cdp.problems.join('\n'));
    exitCode = 1;
  } finally {
    done(exitCode);
    await sleep(500);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (_) { }
    process.exit(exitCode);
  }
})();
