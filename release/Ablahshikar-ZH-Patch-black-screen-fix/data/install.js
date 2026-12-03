// Ablahshikar 汉化安装脚本（玩家端）
// 作用：在玩家自己的游戏上，把同目录 translation.tsv 里的译文替换进游戏、注入中文字体、重新打包。
// 发布包里不含任何游戏文件：本脚本读取玩家已安装的 app.asar，改完写回，并留 app.asar.bak 备份。
// 纯 Node 实现，不联网、不下载任何东西。

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { createHash } = require('crypto');
const textLocations = require('./text-locations.json');

// ===== 配置 =====
const TITLE_FONT = 'font-title.ttf'; // 标题字体。想换 GB 印通表版，把这行改成 'font-title-alt.ttf'
const DIR = __dirname;
const TSV = path.join(DIR, 'translation.tsv');
const FONTS_DIR = path.join(DIR, 'fonts');
const HTML_PATH = 'game/builds/Ablahshikar.html';
const CSS_PATH = 'game/builds/fonts/fonts.css';
const FONT_FILES = [
  { file: TITLE_FONT, family: 'Cinzel' },
  { file: 'font-body.ttf', family: 'Cormorant Garamond' },
  { file: 'font-mono.ttf', family: 'IBM Plex Mono' },
];
const CJK = 'U+2E80-303F,U+31C0-31EF,U+3400-4DBF,U+4E00-9FFF,U+F900-FAFF,U+FE30-FE4F,U+FF00-FFEF,U+20000-323AF';
// ================

function fail(msg) { console.error('\n[操作失败] ' + msg); process.exit(1); }

function findSteamGame() {
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const steamPath = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-ItemProperty 'HKCU:\\Software\\Valve\\Steam').SteamPath",
  ], { encoding: 'utf8' }).trim();
  const libraries = fs.readFileSync(path.join(steamPath, 'steamapps', 'libraryfolders.vdf'), 'utf8');
  for (const [, value] of libraries.matchAll(/"path"\s*"([^"]+)"/g)) {
    const steamApps = path.join(value.replaceAll('\\\\', '\\'), 'steamapps');
    const manifestPath = path.join(steamApps, 'appmanifest_4952800.acf');
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = fs.readFileSync(manifestPath, 'utf8');
    const [, installDir] = manifest.match(/"installdir"\s*"([^"]+)"/);
    const gameDir = path.join(steamApps, 'common', installDir);
    if (fs.existsSync(path.join(gameDir, 'resources', 'app.asar'))) return gameDir;
  }
  fail('Steam 库里没有找到 Ablahshikar。可把游戏文件夹拖到此 BAT 上运行。');
}

function isPatched(archive) {
  const file = fs.openSync(archive, 'r');
  const prefix = Buffer.alloc(16);
  fs.readSync(file, prefix);
  const index = Buffer.alloc(prefix.readUInt32LE(12));
  fs.readSync(file, index);
  fs.closeSync(file);
  const header = JSON.parse(index.toString('utf8'));
  return Boolean(header.files.game?.files.builds?.files.fonts?.files['font-body.ttf']);
}

// ---------- asar 读写（标准格式：pickle 头 + JSON 文件表 + 数据区） ----------
function parseAsar(buf) {
  const headerPickleSize = buf.readUInt32LE(4);
  const jsonLen = buf.readUInt32LE(12);
  const header = JSON.parse(buf.toString('utf8', 16, 16 + jsonLen));
  const dataStart = 8 + headerPickleSize;
  return { header, dataStart };
}
function walk(node, prefix, out) {
  for (const [name, child] of Object.entries(node.files || {})) {
    const p = prefix ? prefix + '/' + name : name;
    if (child.files) walk(child, p, out);
    else out.push({ path: p, node: child });
  }
  return out;
}
function buildAsar(header, dataParts) {
  const json = JSON.stringify(header);
  const jsonBuf = Buffer.from(json, 'utf8');
  const payloadSize = 4 + jsonBuf.length + ((4 - (jsonBuf.length % 4)) % 4); // strlen 字段 + 补齐到 4 的字符串
  const headerPickleSize = 4 + payloadSize;
  const head = Buffer.alloc(8 + headerPickleSize);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(headerPickleSize, 4);
  head.writeUInt32LE(payloadSize, 8);
  head.writeUInt32LE(jsonBuf.length, 12);
  jsonBuf.copy(head, 16);
  return Buffer.concat([head, ...dataParts]);
}
function ensureDirNode(root, dirPath) {
  let node = root;
  for (const seg of dirPath.split('/')) {
    node.files = node.files || {};
    if (!node.files[seg]) node.files[seg] = { files: {} };
    node = node.files[seg];
  }
  return node;
}

// ---------- 译文与字体 ----------
function readTranslations() {
  const lines = fs.readFileSync(TSV, 'utf8').split(/\r?\n/);
  const entries = [];
  for (const line of lines.slice(1)) {
    const [id, kind, , en, value] = line.split('\t');
    const zh = value?.trim();
    if (zh && zh !== en && kind !== 'CODE') entries.push({ id, kind, en, zh });
  }
  return entries.sort((a, b) => b.en.length - a.en.length);
}

function escapeRegex(text) {
  return text.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
}

function quoteTranslation(zh, quote, realNewline) {
  let text = zh.replace(/\\n/g, realNewline ? '\n' : '\\n');
  text = text.replaceAll(quote, '\\' + quote);
  if (quote.charCodeAt(0) === 96) text = text.replace(/\$\{/g, match => '\\' + match);
  return quote + text + quote;
}

function replaceEntry(html, { kind, en, zh }) {
  const forms = [
    { text: en.replace(/\\n/g, '\n').replace(/\\t/g, '\t'), real: true },
    { text: en, real: false },
  ];
  const field = kind.startsWith('DATA:') ? escapeRegex(kind.slice(5)) : '';
  for (const form of forms) {
    if (field) {
      const quoted = '"' + form.text + '"';
      if (!html.includes(quoted)) continue;
      const prefix = '([,{]\\s*(?:"' + field + '"|\\x27' + field + '\\x27|' + field + ')\\s*:\\s*)';
      const pattern = new RegExp(prefix + escapeRegex(quoted), 'g');
      const value = quoteTranslation(zh, '"', form.real);
      const replaced = html.replace(pattern, (_, matchPrefix) => matchPrefix + value);
      if (replaced !== html) return replaced;
      continue;
    }
    for (const quote of ['"', "'", String.fromCharCode(96)]) {
      const needle = quote + form.text + quote;
      if (html.includes(needle)) return html.split(needle).join(quoteTranslation(zh, quote, form.real));
    }
  }
  return html;
}

function escapePrologueSource(text) {
  return text.replace(/['\\]/g, '\\$&');
}

function prologueLiteral(text, quote) {
  let escaped = JSON.stringify(text).slice(1, -1);
  if (quote === "'") escaped = escaped.replace(/\\"/g, '"').replace(/'/g, "\\'");
  return escapePrologueSource(quote + escaped + quote);
}

function patchPrologue(html, entries, applied) {
  const prologueEntries = entries.filter(({ kind }) => kind.startsWith('PROLOGUE') || kind === 'DATA:text');
  if (!prologueEntries.length) return html;
  // 序幕是内嵌文档，台词的引号要同时经过外层文档字符串和内层脚本。
  return html.replace(/(const PROLOGUE_HTML=)('(?:\\[\s\S]|[^'\\])*')/, (whole, prefix, original) => {
    let source = original;
    for (const { id, kind, en, zh } of prologueEntries) {
      const before = source;
      const translated = zh.replaceAll('\\n', '\n');
      if (kind === 'PROLOGUE:label') {
        const attribute = translated.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
        const escaped = escapePrologueSource(escapePrologueSource(attribute).replaceAll('\n', '\\n'));
        source = source.replace('aria-label="' + en + '"', () => 'aria-label="' + escaped + '"');
      } else {
        for (const quote of ['"', "'"]) {
          const originalLiteral = prologueLiteral(en.replaceAll('\\n', '\n'), quote);
          const translatedLiteral = prologueLiteral(translated, quote).replaceAll('<', '\\\\u003c');
          for (const call of ['F', 'Q']) {
            source = source.replaceAll(call + '(' + originalLiteral + ',', () => call + '(' + translatedLiteral + ',');
          }
        }
      }
      if (source !== before) applied.add(id);
    }
    if (source === original) return whole;
    const face = '@font-face{font-family:AblahPrologue;src:url("fonts/font-body.ttf");unicode-range:' + CJK + ';}';
    source = source.replace('</style>', face + '</style>')
      .replace(/(font-family:\s*)Georgia/g, '$1AblahPrologue,Georgia');
    return prefix + source;
  });
}

function escapeDisplayMarkup(text) {
  return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function templateText(text) {
  return JSON.stringify(text).slice(1, -1).replace(/[\x60]|\$\{/g, match => '\\' + match).replaceAll('<', '\\u003c');
}

function renderLocatedText(html, site, text) {
  const [, , format, document, context] = site;
  const wrap = value => document ? escapePrologueSource(value) : value;
  if (format === 'html') return wrap(escapeDisplayMarkup(text));
  if (format === 'html-js') {
    const escaped = escapeDisplayMarkup(text).replaceAll('\\', '\\\\').replaceAll('\n', '\\n');
    return wrap(context.charCodeAt(0) === 96 ? escaped.replace(/[\x60]|\$\{/g, match => '\\' + match) : escaped);
  }
  if (format === 'js') return wrap(JSON.stringify(text).replaceAll('<', '\\u003c'));
  const tick = String.fromCharCode(96);
  const parts = text.split(/(\{\{\d+\}\})/g);
  return tick + parts.map((part, i) => {
    if (i % 2 === 0) return wrap(templateText(part));
    const [start, end] = context[Number(part.slice(2, -2)) - 1];
    return html.slice(start, end);
  }).join('') + tick;
}

function patchLocatedText(html, entries, applied) {
  const located = entries.filter(({ id }) => textLocations.entries[id]);
  if (!located.length || createHash('sha256').update(html).digest('hex') !== textLocations.sourceSha256) return html;
  const edits = [];
  const embedded = new Set();
  for (const { id, zh } of located) {
    const sites = textLocations.entries[id];
    const expected = sites.find(([, , format, , slots]) => format === 'template' && slots)?.[4].length ?? 0;
    const tokens = zh.match(/\{\{\d+\}\}/g) ?? [];
    if (tokens.length !== expected || tokens.some(token => !/^\{\{[1-9]\d*\}\}$/.test(token)) ||
        new Set(tokens).size !== expected || tokens.some(token => Number(token.slice(2, -2)) > expected)) continue;
    for (const site of sites) {
      const [start, end, , document] = site;
      edits.push([start, end, renderLocatedText(html, site, zh.replaceAll('\\n', '\n'))]);
      if (document) embedded.add(document);
    }
    applied.add(id);
  }
  for (const document of embedded) {
    const position = textLocations.documents[document];
    const families = document === 'ending' ? ['Georgia'] : ['Book', 'Inscription', 'Rosarivo'];
    const faces = families.map(family =>
      '@font-face{font-family:' + family + ';src:url("fonts/font-body.ttf");unicode-range:' + CJK + ';}'
    ).join('');
    edits.push([position, position, faces]);
  }
  let cursor = 0;
  const parts = [];
  for (const [start, end, text] of edits.sort((a, b) => a[0] - b[0])) {
    parts.push(html.slice(cursor, start), text);
    cursor = end;
  }
  return parts.join('') + html.slice(cursor);
}

function patchHtml(html, entries, onProgress) {
  const applied = new Set();
  html = patchLocatedText(html, entries, applied);
  html = patchPrologue(html, entries, applied);
  const queue = entries.filter(entry => entry.kind === 'LITERAL' || entry.kind.startsWith('DATA:') ||
    (entry.kind === 'UI' && !textLocations.entries[entry.id]));
  let done = 0;
  for (const entry of queue) {
    const replaced = replaceEntry(html, entry);
    if (replaced !== html) {
      html = replaced;
      applied.add(entry.id);
    }
    done++;
    if (onProgress) onProgress(done, queue.length, applied.size);
  }
  return { html, applied: applied.size, notFound: entries.filter(entry => !applied.has(entry.id)) };
}

function patchFontCss(css) {
  const faces = [];
  for (const [rule, family] of css.matchAll(/@font-face\s*\{\s*font-family:\s*['"]([^'"]+)['"][^}]*\}/g)) {
    const font = FONT_FILES.find(font => font.family === family);
    if (font) {
      const chinese = rule.replace(/url\([^)]*\)/, 'url("' + font.file + '")');
      faces.push(chinese.replace('}', '  unicode-range: ' + CJK + ';\n}'));
    }
  }
  return css + '\n' + faces.join('\n') + '\n';
}

// ---------- 主流程 ----------
function main() {
  const [, , action, gamePath] = process.argv;
  const resources = path.join(gamePath || findSteamGame(), 'resources');
  const asarPath = path.join(resources, 'app.asar');
  const bakPath = path.join(resources, 'app.asar.bak');
  if (!fs.existsSync(asarPath)) fail('游戏目录里找不到 resources\\app.asar：' + resources);
  const patched = isPatched(asarPath);
  if (action === 'uninstall') {
    if (!patched) {
      console.log('当前游戏包是原版。');
      return;
    }
    fs.renameSync(bakPath, asarPath);
    console.log('已还原原版。');
    return;
  }
  const source = patched ? bakPath : asarPath;
  console.log('游戏目录：' + path.dirname(resources));

  console.log('1/4 读取游戏包...');
  const buf = fs.readFileSync(source);
  const { header, dataStart } = parseAsar(buf);
  const files = walk(header, '', []);
  const byPath = new Map(files.map(f => [f.path, f]));
  if (!byPath.has(HTML_PATH)) fail('游戏包里找不到 ' + HTML_PATH + '，版本可能不对，已中止（原文件未动）。');
  const readFile = p => { const f = byPath.get(p); return buf.subarray(dataStart + Number(f.node.offset), dataStart + Number(f.node.offset) + f.node.size); };

  console.log('2/4 替换译文并加入字体样式...');
  const entries = readTranslations();
  console.log(' 已填译文 ' + entries.length + ' 条。这一步要逐条查找替换，是最慢的一步（通常几分钟），会持续打印进度；只要进度在动就没卡住。');
  const startedAt = Date.now();
  let lastPrint = 0;
  const res = patchHtml(readFile(HTML_PATH).toString('utf8'), entries, (done, total, appliedCount) => {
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
  console.log(' 已填译文 ' + entries.length + ' 条，成功替换 ' + res.applied + ' 条，未找到 ' + res.notFound.length + ' 条');

  console.log('3/4 重新打包...');
  const newData = new Map();
  newData.set(HTML_PATH, Buffer.from(res.html, 'utf8'));
  newData.set(CSS_PATH, Buffer.from(patchFontCss(readFile(CSS_PATH).toString('utf8')), 'utf8'));
  for (const { file } of FONT_FILES) {
    newData.set('game/builds/fonts/' + file, fs.readFileSync(path.join(FONTS_DIR, file)));
  }
  for (const [p, data] of newData) {
    if (byPath.has(p)) { const f = byPath.get(p); f.node.size = data.length; f.replaced = data; }
    else {
      const dir = p.split('/').slice(0, -1).join('/');
      const base = p.split('/').pop();
      const dirNode = ensureDirNode(header, dir);
      const node = { size: data.length, offset: '0' };
      dirNode.files[base] = node;
      files.push({ path: p, node, replaced: data });
    }
  }
  const parts = [];
  let offset = 0;
  for (const f of files) {
    if (f.node.unpacked) continue; // 解包外置的文件不在包内，保持原样
    const data = f.replaced || readFile(f.path);
    f.node.offset = String(offset);
    f.node.size = data.length;
    if (f.replaced) delete f.node.integrity; // 内容已变，旧校验值作废
    parts.push(data);
    offset += data.length;
  }
  const out = buildAsar(header, parts);
  const tmpPath = path.join(resources, 'app.asar.new');
  fs.writeFileSync(tmpPath, out);
  console.log('4/4 安装汉化...');
  if (!patched) fs.copyFileSync(asarPath, bakPath);
  fs.renameSync(tmpPath, asarPath);

  const report = [
    'Ablahshikar 汉化安装报告',
    '时间：' + new Date().toLocaleString(),
    '已填译文：' + entries.length + ' 条',
    '成功替换：' + res.applied + ' 条',
    '未找到原文：' + res.notFound.length + ' 条',
    '字体：' + FONT_FILES.map(({ file }) => file).join(', '),
    '原版备份：app.asar.bak',
    '',
    '--- 未找到原文的条目（id + 英文开头）---',
    ...res.notFound.map(e => e.id + '\t' + e.en.slice(0, 80)),
  ].join('\n');
  fs.writeFileSync(path.join(DIR, 'install-report.txt'), report, 'utf8');
  console.log('\n安装完成！启动游戏即可。详情见 install-report.txt');
}

if (require.main === module) main();
module.exports = { FONT_FILES, readTranslations, patchHtml, patchFontCss, findSteamGame };
