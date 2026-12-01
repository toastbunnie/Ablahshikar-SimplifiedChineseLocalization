// Ablahshikar 文本提取脚本 v2（只读，不会修改游戏文件）
// 在 v1 基础上：额外捞取数据对象里的 键:"文本" 值，并自动过滤代码/CSS/图标噪音、分类输出
// 用法：放到 Ablahshikar.html 同一个文件夹，在该文件夹打开 CMD，运行：node extract-text2.js
// 结果：同目录生成 strings2.txt

const fs = require('fs');
const path = require('path');

const target = process.argv[2] || path.join(__dirname, 'Ablahshikar.html');
if (!fs.existsSync(target)) {
  console.error('找不到 Ablahshikar.html，请把本脚本放到它同一个文件夹里再运行。');
  process.exit(1);
}

console.log('正在读取文件（约 195 MB，请稍等）...');
const html = fs.readFileSync(target, 'utf8');
console.log('文件总字符数：', html.length);

const junkRe = /(position:|z-index|pointer-events|<path|<rect|\/>|fillStyle|createLinearGradient|=>|const |let |return |function\(|var\(--|calc\(|rgba\(|display:|background:|border:|width:|height:|margin:|padding:|font-|<mask|url\(|getElementById|querySelector|addEventListener|Math\.|parseInt|JSON\.|\.length)/;

function looksLikeText(s) {
  const t = s.trim();
  if (t.length < 2) return false;
  if (/^[A-Za-z0-9+/=]{40,}$/.test(t)) return false;
  if (/^(var|let|const|function|return|if|else|for|while|new|typeof)\b/.test(t)) return false;
  if (junkRe.test(t)) return false;
  if (!/[A-Za-z]/.test(t)) return false;
  const letters = (t.match(/[A-Za-z ]/g) || []).length;
  if (letters / t.length < 0.55) return false;
  if (!/ /.test(t) && !/^[A-Z][a-z]+$/.test(t) && !/^[A-Z][A-Z /&-]+$/.test(t)) return false;
  return true;
}

const found = new Map(); // text -> {count, kind}
function add(s, kind) {
  if (!looksLikeText(s)) return;
  if (!found.has(s)) found.set(s, { count: 0, kind });
  found.get(s).count++;
}

// 第一路：所有引号字符串字面量
const re1 = /(["'`])((?:\\.|(?!\1)[^\\]){1,1500})\1/g;
let m;
while ((m = re1.exec(html)) !== null) add(m[2], 'LITERAL');

// 第二路：数据对象里的 键:"值"（物品名、事件标题、日志正文多藏在这里）
const re2 = /["']?([A-Za-z_][A-Za-z0-9_]*)["']?\s*:\s*"((?:\\.|[^"\\]){2,4000})"/g;
while ((m = re2.exec(html)) !== null) add(m[2], 'DATA:' + m[1]);

const rows = [...found.entries()];
let words = 0;
for (const [s] of rows) words += (s.match(/[A-Za-z']+/g) || []).length;

const out = rows.map(([s, info], i) =>
  `${i + 1}\t${info.kind}\t${info.count}\t${s.replace(/\t/g, ' ').replace(/\r?\n/g, '\\n')}`
).join('\n');

const outPath = path.join(__dirname, 'strings2.txt');
fs.writeFileSync(outPath, out, 'utf8');

console.log('--- 结果 ---');
console.log('干净文本条数：', rows.length);
console.log('英文单词总数（约）：', words);
console.log('已写入：', outPath);
