/* 把 src/ 下的模板、样式和脚本内联成单文件 index.html（可直接双击打开，无需服务器）。
 * 用法：node build.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(dir, 'src');
const tpl = fs.readFileSync(path.join(src, 'template.html'), 'utf8');
const css = fs.readFileSync(path.join(src, 'style.css'), 'utf8');
const js = ['data.js', 'sim.js', 'game.js', 'ui.js']
  .map((f) => `/* ===== ${f} ===== */\n` + fs.readFileSync(path.join(src, f), 'utf8'))
  .join('\n');
if (!tpl.includes('/*@CSS@*/') || !tpl.includes('/*@JS@*/')) throw new Error('模板缺少占位符');
const out = tpl.replace('/*@CSS@*/', () => css).replace('/*@JS@*/', () => js);
const target = path.join(dir, 'index.html');
fs.writeFileSync(target, out);
console.log('已生成', target, (out.length / 1024).toFixed(1) + ' KB');
