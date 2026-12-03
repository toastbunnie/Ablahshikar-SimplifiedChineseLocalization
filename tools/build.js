// Ablahshikar 汉化补丁构建脚本
// 作用：读 translation.tsv → 把译文替换进游戏的 Ablahshikar.html → 注入中文字体 → 重新打包 app.asar
// 只读源文件：所有产物都写到 dist 文件夹，不动你的解包原件，也不动游戏本体。

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { FONT_FILES, readTranslations, patchHtml, patchFontCss } = require('../patch/install');

// ===== 配置（如有需要改这里）=====
const APP_DIR = 'D:\\ablahshikar-unpacked'; // 解包出来的 app 根目录（里面有 game 文件夹的那一层）
const KIT_DIR = path.join(path.dirname(__dirname), 'patch');
const TSV = path.join(KIT_DIR, 'translation.tsv');
const FONTS_DIR = path.join(KIT_DIR, 'fonts');
const OUT_DIR = path.join(KIT_DIR, 'dist');
const OUT_APP = path.join(OUT_DIR, 'app');
const HTML_REL = path.join('game', 'builds', 'Ablahshikar.html');
const FONTS_REL = path.join('game', 'builds', 'fonts');
// =================================

function fail(msg) { console.error('' + msg); process.exit(1); }
if (!fs.existsSync(APP_DIR)) fail('找不到解包目录：' + APP_DIR + '（请在 tools/build.js 顶部修改 APP_DIR）');
if (!fs.existsSync(TSV)) fail('找不到 translation.tsv（应位于 patch 文件夹）');

// 1) 复制一份 app 出来，在副本上改
console.log('1/5 复制游戏文件到 dist\\app...');
fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.cpSync(APP_DIR, OUT_APP, { recursive: true });

const htmlPath = path.join(OUT_APP, HTML_REL);
if (!fs.existsSync(htmlPath)) fail('解包目录里找不到 game\\builds\\Ablahshikar.html，请确认 APP_DIR 填对了');
const html = fs.readFileSync(htmlPath, 'utf8');

// 2) 替换译文并加入字体样式
console.log('2/5 替换译文并加入字体样式...');
const entries = readTranslations();
const startedAt = Date.now();
let lastPrint = 0;
const { html: patched, applied, notFound } = patchHtml(html, entries, (done, total, appliedCount) => {
  const now = Date.now();
  const tty = Boolean(process.stdout.isTTY);
  if (done !== total && now - lastPrint < (tty ? 100 : 3000)) return;
  lastPrint = now;
  const pct = Math.floor((done / total) * 100);
  const bar = '#'.repeat(Math.round(pct / 4)).padEnd(25, '-');
  const elapsed = Math.round((now - startedAt) / 1000);
  const eta = done > 0 ? Math.round((now - startedAt) / done * (total - done) / 1000) : 0;
  const line = '  替换进度：[' + bar + '] ' + pct + '% ' + done + '/' + total + '，已替换 ' + appliedCount +
    ' 条，已用时 ' + elapsed + ' 秒' + (done === total ? '' : '，预计还剩 ' + eta + ' 秒');
  if (tty) process.stdout.write('\r' + line + '   ' + (done === total ? '\n' : ''));
  else console.log(line);
});
console.log(' 成功替换：', applied, '；未找到原文：', notFound.length);

// 3) 写入本地构建目录
console.log('3/5 写入汉化文件...');
const fontsDir = path.join(OUT_APP, FONTS_REL);
const cssPath = path.join(fontsDir, 'fonts.css');
fs.writeFileSync(cssPath, patchFontCss(fs.readFileSync(cssPath, 'utf8')));
for (const { file } of FONT_FILES) {
  fs.copyFileSync(path.join(FONTS_DIR, file), path.join(fontsDir, file));
}
fs.writeFileSync(htmlPath, patched);

// 4) 重新打包 app.asar
console.log('4/5 打包 app.asar（文件大，要等一会儿）...');
let packed = true;
try {
  execSync(`npx @electron/asar pack "${OUT_APP}" "${path.join(OUT_DIR, 'app.asar')}"`, { stdio: 'inherit' });
} catch (e) {
  packed = false;
  console.log(' asar 打包失败。dist\\app 文件夹还在，可以用"文件夹安装法"（见制作说明）。');
}

// 5) 写构建报告
console.log('5/5 写构建报告...');
const report = [
  'Ablahshikar 汉化构建报告',
  '时间：' + new Date().toLocaleString(),
  '已填译文：' + entries.length + ' 条',
  '成功替换：' + applied + ' 条',
  '未找到原文：' + notFound.length + ' 条（多半是原文在游戏更新后变了，或这条本来就是代码碎片）',
  'asar 打包：' + (packed ? '成功，见 dist\\app.asar' : '失败，见 dist\\app 文件夹'),
  '字体：' + FONT_FILES.map(({ file }) => file).join(', '),
  '',
  '--- 未找到原文的条目（id + 英文开头）---',
  ...notFound.map(e => e.id + '\t' + e.en.slice(0, 80)),
].join('\n');
fs.writeFileSync(path.join(OUT_DIR, 'build-report.txt'), report, 'utf8');

console.log('完成！产物在 dist 文件夹，详情看 dist\\build-report.txt');
