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
const BOOT_TEXT_FONT = 'font-body.ttf'; // 启动画面的中文字形，可改用包内的 font-mono.ttf
const BOOT_TEXT_SIZE = 'clamp(20px, min(1.85vw, 3.3vh), 68px)';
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
    const fragmentWidth = '#stage{--fragment-default-width:min(46vw,760px)}' +
      '@media (max-width:900px){#stage{--fragment-default-width:78vw}}';
    // glyph-word is an unbreakable box. Keep CJK glyphs with adjacent punctuation,
    // while letting the existing renderer wrap between those boxes.
    const tokens = String.raw`const tokens=text.match(/[“‘（《【「『]*\p{Script=Han}[，。！？；：、…—）】》」』”’]*|[^\s\p{Script=Han}“‘（《【「『]+|\s+|[^\s]/gu)||[];`;
    const shellWidth = 'shell.style.maxWidth="min("+(f.maxWidth||"var(--fragment-default-width)")+", calc(100vw - "+f.x+"vw - clamp(20px, 2vw, 44px)))";';
    source = source.replace('</style>', face + fragmentWidth + '</style>')
      .replace(escapePrologueSource(String.raw`const tokens=text.match(/\S+|\s+/g)||[];`), () => escapePrologueSource(tokens))
      .replace('f.maxWidth&&(shell.style.maxWidth=f.maxWidth);', () => escapePrologueSource(shellWidth))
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
  if (format === 'padded-js') {
    const [prefix, suffix] = context;
    return wrap(JSON.stringify(prefix + text + suffix).replaceAll('<', '\\u003c'));
  }
  if (format === 'js-fragment') {
    const [start, end] = site;
    const source = JSON.parse(html.slice(start, end));
    const padded = source.match(/^\s*/)[0] + text + source.match(/\s*$/)[0];
    return wrap(JSON.stringify(padded).replaceAll('<', '\\u003c'));
  }
  const tick = String.fromCharCode(96);
  const [slots, prefix, suffix] = format !== 'template' ? context : [context, '', ''];
  const parts = (prefix + text + suffix).split(/(\{\{\d+\}\})/g);
  const delimiter = format === 'template-fragment' ? '' : tick;
  return delimiter + parts.map((part, i) => {
    if (i % 2 === 0) return wrap(templateText(part));
    const [start, end] = slots[Number(part.slice(2, -2)) - 1];
    const source = html.slice(start, end);
    return format !== 'template' ? '$' + '{' + source + '}' : source;
  }).join('') + delimiter;
}

function patchLocatedText(html, entries, applied, hasOriginalLocations) {
  const located = entries.filter(({ id }) => textLocations.entries[id]);
  if (!located.length || !hasOriginalLocations) return html;
  const edits = [];
  const embedded = new Set();
  for (const { id, zh } of located) {
    const sites = textLocations.entries[id];
    const template = sites.find(([, , format]) => format === 'template' || format === 'located-template' || format === 'template-fragment');
    const expected = template && template[2] !== 'template' ? template[4][0].length : template?.[4].length ?? 0;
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

const LEGACY_COMPANY_NAMES = [
  ['黄铜肢', 'Brass Limb'],
  ['愠索', 'Sullen Cord'],
  ['旋羽之人', 'Men of the Vane'],
  ['赤足之犬', 'Dogs Without Shoes'],
  ['第四自由佣兵团', 'Fourth Free'],
];

function patchVoyageWording(html, entries, applied) {
  const labels = entries.filter(({ kind, id }) => kind === 'DISPLAY:log' || kind === 'DISPLAY:calendar' ||
    Number(id) === 5449 || (Number(id) >= 3027 && Number(id) <= 3036));
  if (!labels.length) return html;
  const display = JSON.stringify(labels.map(({ en, zh }) => [en, zh])).replaceAll('<', '\\u003c');
  const helpers = `
const voyageDisplayLabels = new Map(${display});
function voyageDisplayLabel(value) {
  return voyageDisplayLabels.get(value) ?? value;
}
function voyageDateLabel(template, fallback, time) {
  const text = voyageDisplayLabels.get(template);
  if (!text) return fallback;
  const month = CALENDAR_MONTHS.findIndex(entry => entry.name === time.monthName) + 1;
  return text.replace('{{1}}', month).replace('{{2}}', time.day).replace('{{3}}', time.glass);
}
function isVoyageResumeLog(line) {
  const template = voyageDisplayLabels.get("Under the grace of stars and tides, your voyage restarts at hourglass {{1}} with what you possessed then. Do try not to ruin it this time, eh?");
  const prefix = template?.split('{{1}}', 1)[0];
  return !!prefix && line.startsWith('• ' + prefix);
}
function addVoyageResumeLog(text) {
  if (logLines[0] !== '• ' + text) addLog(text);
}
function localizeWatchLine(line) {
  return String(line ?? '').replace(/Engine starving\\.(?: Hull -(\\d+), Boiler -(\\d+)\\.)?$/, (original, hull, boiler) => {
    const english = hull === undefined ? 'Engine starving.' : 'Engine starving. Hull -{{1}}, Boiler -{{2}}.';
    const wording = voyageDisplayLabels.get(english);
    return wording ? wording.replace('{{1}}', hull ?? '').replace('{{2}}', boiler ?? '') : original;
  });
}
`;
  const anchors = [
    ['function watchSlateWording(s){', helpers + 'function watchSlateWording(s){'],
    ['const shown=physicalLogLinesForPanel();', 'const shown=physicalLogLinesForPanel().filter((line, i, lines) => line !== lines[i-1] || !isVoyageResumeLog(line)).map(localizeWatchLine);'],
    ['const raw0=String(logLines[0]||', 'const raw0=String(localizeWatchLine(logLines[0])||'],
    ['${currentTrouble.title}: ${currentTrouble.short}', '${escapeHtml(voyageDisplayLabel(currentTrouble?.title ?? ""))}：${escapeHtml(voyageDisplayLabel(currentTrouble?.short ?? ""))}'],
    ['companyDefs[n].habit}${companyPressureR25(n)}', '(companyDefs[n]?.habit ?? "")}${companyPressureR25(n)}'],
    ['if(run&&restoreVoyageState(run))return addLog(', 'if(run&&restoreVoyageState(run))return addVoyageResumeLog('],
    ['return`${ordinal(t.day)} of ${t.monthName}, ${ordinal(t.glass)} Glass`',
      'return voyageDateLabel("{{2}} of {{1}}, {{3}} Glass",`${ordinal(t.day)} of ${t.monthName}, ${ordinal(t.glass)} Glass`,t)'],
    ['return`${ordinal(t.day)} of ${t.monthName}`',
      'return voyageDateLabel("{{2}} of {{1}}",`${ordinal(t.day)} of ${t.monthName}`,t)'],
  ];
  if (anchors.some(([anchor]) => !html.includes(anchor))) return html;
  for (const [anchor, replacement] of anchors) html = html.replace(anchor, () => replacement);
  html = html.replace(/(function larderPanelHtml\(\)\{[^\x60]*return\x60)( · [^\x60]*\$\{r\.rations\}<\/span>)\x60/,
    (_, start, label) => start + ' <span class="zh-hud-resource">' + label.trimStart() + '</span>`');
  for (const { id, kind } of labels) if (kind === 'DISPLAY:log' || kind === 'DISPLAY:calendar') applied.add(id);
  return html;
}

function watchEventRules(entries) {
  const eventFields = {
    5479: ['heading'],
    5502: ['depth', 'hazard'],
    7811: ['resources'],
    7812: ['optionalResources'],
    7914: ['nest'],
  };
  return entries.filter(({ id }) => Object.hasOwn(eventFields, id)).flatMap(({ id, en, zh }) =>
    [...new Set([en, zh])].map(template => {
      const slots = [];
      const pattern = template.split(/(\{\{\d+\}\})/).map((fragment, index) => {
        if (index % 2 === 0) return escapeRegex(fragment).replace(/\s+/g, template === zh ? '\\s*' : '\\s+');
        const slot = Number(fragment.slice(2, -2));
        slots.push([slot, eventFields[id][slot - 1]]);
        return '(.*?)';
      }).join('');
      return { pattern: '^' + pattern + '$', slots, translation: zh };
    })
  );
}

function localizeWatchEvent(text) {
  const depths = {
    shallow: '浅水', deep: '深水', mud: '淤泥下', abyssal: '深渊', company: '佣兵团',
    'fuel water': '燃油水域', 'green glass': '绿玻璃水域', 'murder fall': '凶潮',
    cinder: '余烬水域', red: '赤潮', 'scavenger-water': '食腐者水域', wrong: '异常水域',
  };
  const nestMaterials = { 'fish-gut': '鱼肠', rope: '绳索', leather: '皮革', shot: '弹丸', wadding: '炮絮' };
  const resourceNames = { fuel: '燃料', rope: '绳索', scrap: '废料' };

  for (const { pattern, slots, translation } of watchEventPatterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const values = new Map(slots.map(([slot, field], index) => {
      const raw = match[index + 1].trim();
      const key = raw.toLowerCase();
      if (field === 'heading') return [slot, watchEventHeadings.get(raw.toUpperCase()) ?? raw];
      if (field === 'depth') return [slot, Object.hasOwn(depths, key) ? depths[key] : raw];
      if (field === 'hazard') return [slot, watchEventHazards.get(key) ?? raw];
      if (field === 'nest') return [slot, Object.hasOwn(nestMaterials, key) ? nestMaterials[key] : raw];
      const resources = raw.replace(/[.。]$/, '').split(/[,，、]\s*/).map(item =>
        item.replace(/^(fuel|rope|scrap)\s*(?=\+\s*(?:<\s*)?\d)/i, word => resourceNames[word.trim().toLowerCase()] + ' ')
      ).join('、');
      return [slot, field === 'optionalResources' && resources ? resources + '。' : resources];
    }));
    return translation.replace(/\{\{(\d+)\}\}/g, (slot, index) => values.get(Number(index)) ?? slot);
  }
  return text;
}


function patchScreenWording(html, entries, applied) {
  const labels = entries.filter(({ kind }) => kind === 'DISPLAY:screen');
  if (!labels.length) return html;
  const warrant = new Map(entries.filter(({id}) => id === '7791' || id === '7792').map(({id, zh}) => [id, escapeDisplayMarkup(zh)]));
  const crewNames = entries.filter(({ id, kind }) => kind === 'DATA:name' && Number(id) >= 4840 && Number(id) <= 4855);
  const salvageSections = entries.filter(({ id }) => id === '2970' || id === '2971');
  const savedLabels = entries.filter(({ id }) => ['597', '1622', '2477', '2478', '2479', '4544', '7049'].includes(id));
  const sectionLabels = JSON.stringify(Object.fromEntries(salvageSections.map(({ en, zh }) => [en, zh])));
  const values = JSON.stringify([...crewNames, ...savedLabels, ...labels].map(({ en, zh }) => [en, zh])).replaceAll('<', '\\u003c');
  const watchEvents = watchEventRules(entries);
  const headingLabels = entries.filter(({kind}) => kind === 'DISPLAY:heading');
  const hazardLabels = entries.filter(({kind, id}) =>
    kind === 'DATA:hazard' || ['1726', '7817'].includes(id)
  );
  const helpers = [
    'const watchEventPatterns=' + JSON.stringify(watchEvents) + '.map(rule=>({...rule,pattern:new RegExp(rule.pattern,"i")}));',
    'const watchEventHeadings=new Map(' + JSON.stringify(headingLabels.map(({en, zh}) => [en, zh])) + ');',
    'const watchEventHazards=new Map(' + JSON.stringify(hazardLabels.map(({en, zh}) => [en.toLowerCase(), zh])) + ');',
    localizeWatchEvent.toString(),
    'const screenLabels=new Map(' + values + ');',
    'function screenLabel(value){return screenLabels.get(value)??value}',
    'function crewDisplayName(value){return screenLabel(value).toUpperCase()}',
    'function localizedCrewStatus(value){return value.split(" // ").map(screenLabel).join(" // ")}',
    'function localizedWarrantTitle(value){return String(value??"").replace(/^(?:WARRANT OF |通缉令归属)\\s*(.*)$/,(_,name)=>"通缉令归属："+screenLabel(name))}',
    'function localizedDamageCause(value){return screenLabel(String(value??"").replace(/^(?:Fourth Free patrol)(?= |[\\u3400-\\u9fff]|$)/,screenLabel).replace(/ (guided impact|gunfire|collision)$/,(_,kind)=>" "+screenLabel(kind)).trim())}',
    'function localizedWarrantCause(value){const match=/^Hull failed after (.+)\\. Flood mark: (.+)\\.$/.exec(value);return match?"船体因"+localizedDamageCause(match[1])+"失效。进水："+match[2]+"。":localizedDamageCause(value)}',
    'function localizedScreenLog(line){return String(line??"").replace(/^(•\\s*)?(.*)$/,(_,prefix="",body)=>{',
    ' const event=localizeWatchEvent(body.trimEnd());',
    ' if(event!==body.trimEnd())return prefix+event;',
    ' const repair=/^Vault is full of cobwebs\\. Need (\\d+) iron to rebuild her\\.$/.exec(body);',
    ' if(repair)return prefix+screenLabel("Vault is full of cobwebs. Need {{1}} iron to rebuild her.").replace("{{1}}",repair[1]);',
    ' const fire=/^(.+) (fires(?: and hits)?)\\.$/i.exec(body.trimEnd());',
    ' if(fire)return prefix+screenLabel("{{1}} "+fire[2].toLowerCase()+".").replace("{{1}}",()=>fire[1]);',
    ' const text=body.trimEnd(),label=screenLabel(text);',
    ' return prefix+(label===text?body:label).replace(/^Fourth Free patrol(?=\\s*\\/\\/)/,screenLabel).replace(/(卡弗鸟啃光了)一片 [Ff]ish 浅滩/,(_,intro)=>intro+"一处浅滩的"+screenLabel("Fish")).replace(/^(传声管截获。概率)([^.]+)\\.$/,(_,intro,name)=>intro+"："+(companyDisplayNames.get(name)??name)+"。");',
    '})}',
    '',
  ].join('\n');
  const anchors = [
    ['function renderFatalDossier(){', helpers + 'function renderFatalDossier(){'],
    ['const shown=physicalLogLinesForPanel().filter((line, i, lines) => line !== lines[i-1] || !isVoyageResumeLog(line)).map(localizeWatchLine);',
      'const shown=physicalLogLinesForPanel().filter((line, i, lines) => line !== lines[i-1] || !isVoyageResumeLog(line)).map(localizeWatchLine).map(localizedScreenLog);'],
    ['const raw0=String(localizeWatchLine(logLines[0])||', 'const raw0=String(localizedScreenLog(localizeWatchLine(logLines[0]))||'],
    ['raw1=String(logLines[1]||', 'raw1=String(localizedScreenLog(localizeWatchLine(logLines[1]))||'],
    ['&gt; ${escapeHtml(l)}</div>', '&gt; ${escapeHtml(screenLabel(l))}</div>', 'function renderFatalLog(){'],
    ['${escapeHtml(cause)}</div>', '${escapeHtml(localizedDamageCause(cause))}</div>', 'function renderFatalLog(){'],
    ['${escapeHtml(cause)}</div>', '${escapeHtml(localizedDamageCause(cause))}</div>', 'function renderWarrantSummary(r){'],
    ['${escapeHtml(r.cause)}</p>', '${escapeHtml(localizedWarrantCause(r.cause))}</p>', 'function renderDeathWarrant(r,open=!1){'],
    ['[blank mounting racks]', (warrant.get('7791') || '[安装架空置]'), 'function renderDeathWarrant(r,open=!1){'],
    ['Uninstalled salvage aboard: ', (warrant.get('7792') || '船上未安装的打捞物：'), 'function renderDeathWarrant(r,open=!1){'],
    ['${escapeHtml(r.title)}', '${escapeHtml(localizedWarrantTitle(r.title))}', 'function renderDeathWarrant(r,open=!1){'],
    ['${escapeHtml(r.title)}', '${escapeHtml(localizedWarrantTitle(r.title))}', 'function renderWarrantSummary(r){'],
    ['${escapeHtml(deathWarrant.title)}', '${escapeHtml(localizedWarrantTitle(deathWarrant.title))}'],
    ['stamp.textContent=`${t.monthName}${ordinal(t.day)}，${ordinal(t.glass)}沙漏`',
      'stamp.textContent=formatDiegeticStamp(actualTurn)'],
    ['${strong?`[${status}]`:"CREW"}', '${strong?`[${escapeHtml(localizedCrewStatus(status))}]`:screenLabel("CREW")}'],
    ['${p.name.toUpperCase()}${p.pendingContactRequest', '${escapeHtml(crewDisplayName(p.name))}${p.pendingContactRequest', 'function renderRoster(){'],
    ['p.name.toUpperCase()}`,document.getElementById("personStatus")', 'crewDisplayName(p.name)}`,document.getElementById("personStatus")'],
    ['${zoneLabel(p.zone)}</span>', '${escapeHtml(screenLabel(zoneLabel(p.zone)))}</span>', 'function renderRoster(){'],
    ['${displayStatus(p)} ]', '${localizedCrewStatus(displayStatus(p))} ]'],
    ['const stateText=labels[status.reason]||status.reason', 'const stateText=screenLabel(labels[status.reason]||status.reason)', 'function e24Battery('],
    ['[o.section]||part.sourceEntity', '[o.section]||(' + sectionLabels + ')[o.section]||part.sourceEntity', 'function formatPartFound(part){'],
    ['Wager five the \'+e.name+" sinks! Snags "+5*quayBoardOdds(e,port)+". / 1 hourglass',
      '押 5 份废料赌\'+escapeHtml(screenLabel(e.name))+"沉没。可赢 "+5*quayBoardOdds(e,port)+" 份废料。 / 1 沙漏'],
  ];
  const legend = 'function armamentariumConditionHtml(){';
  for (const [en, marker] of [
    ['fire', '<span class="warn">*</span>'],
    ['toxic fog', '<span class="contam">!</span>'],
    ['tar-sludge', '<span class="rust">=</span>'],
    ['red brine', '<span class="bad">~</span>'],
    ['verdigris sweat', '<span class="contam">¶</span>'],
  ]) {
    anchors.push([marker + ' ' + en + "'", marker + " '+escapeHtml(screenLabel(" + JSON.stringify(en) + '))', legend]);
  }
  anchors.push(['"; steam"', 'escapeHtml(screenLabel("steam"))', legend]);
  for (const [anchor, replacement, scope] of anchors) {
    const from = scope ? html.indexOf(scope) : 0;
    const at = from < 0 ? -1 : html.indexOf(anchor, from);
    if (at < 0 || (scope && at - from > 3600)) throw new Error('找不到界面文本位置：' + anchor);
    html = html.slice(0, at) + replacement + html.slice(at + anchor.length);
  }
  for (const { id } of labels) applied.add(id);
  for (const id of warrant.keys()) applied.add(id);
  // The berth wager button is replaced by the render hook above.
  if (entries.some(({ id }) => id === '7803')) applied.add('7803');
  for (const { id } of salvageSections) applied.add(id);
  for (const { id } of savedLabels) if (id === '7049' || id === '4544') applied.add(id);
  return html;
}

function patchCompanyNames(html, entries, applied) {
  const names = entries.filter(entry => entry.kind === 'COMPANY');
  if (!names.length) return html;

  const toScript = value => JSON.stringify(value).replaceAll('<', '\\u003c');
  const helpers = `
const companyDisplayNames = new Map(${toScript(names.map(({ en, zh }) => [en, zh]))});
const legacyCompanyIds = new Map(${toScript(LEGACY_COMPANY_NAMES)});
function canonicalCompanyId(value) {
  return legacyCompanyIds.get(value) ?? value;
}
function normalizeCompanyCounts(counts) {
  const normalized = { ...counts };
  for (const [oldId, id] of legacyCompanyIds) {
    if (!Object.hasOwn(normalized, oldId)) continue;
    normalized[id] = (Number(normalized[id]) || 0) + (Number(normalized[oldId]) || 0);
    delete normalized[oldId];
  }
  return normalized;
}
function restoreCompanyIds(state) {
  if (Array.isArray(state.activeCompanies)) {
    state.activeCompanies = [...new Set(state.activeCompanies.map(canonicalCompanyId))];
  }
  if (state.currentTrouble) state.currentTrouble.company = canonicalCompanyId(state.currentTrouble.company);
  for (const entity of state.entities || []) {
    if (entity?.company) entity.company = canonicalCompanyId(entity.company);
  }
  if (Array.isArray(state.world?.pactSore)) {
    state.world.pactSore = [...new Set(state.world.pactSore.map(canonicalCompanyId))];
  }
  if (state.world?.pactSunk) state.world.pactSunk = normalizeCompanyCounts(state.world.pactSunk);
}
`;
  const anchors = [
    ['const companyDefs=', helpers + 'const companyDefs='],
    ['repairFixedPorts(),rc6ChartMarks=[],entities=state.entities||[]', 'repairFixedPorts(),restoreCompanyIds(state),rc6ChartMarks=[],entities=state.entities||[]'],
    ['grudges:Object.assign({},raw.grudges||{})', 'grudges:normalizeCompanyCounts(raw.grudges)'],
    ['activeCompanies.map(n=>`<span class="warn">\${n}</span>', 'activeCompanies.map(n=>`<span class="warn">\${escapeHtml(companyDisplayNames.get(n) ?? n)}</span>'],
  ];
  if (anchors.some(([anchor]) => !html.includes(anchor))) return html;
  for (const [anchor, replacement] of anchors) html = html.replace(anchor, () => replacement);
  for (const { id } of names) applied.add(id);
  return html;
}

function patchSavedShipNames(html, entries) {
  const names = entries.filter(({ id }) => Number(id) >= 3842 && Number(id) <= 3847);
  if (!names.length) return html;

  // Saved voyages can carry the English labels. Translate them when drawing the HUD.
  const labels = JSON.stringify(names.map(({ en, zh }) => [en, zh])).replaceAll('<', '\\u003c');
  const anchors = [
    ['function compLine(k){', 'const shipHudNames=new Map(' + labels +
      ');function shipHudName(name){return shipHudNames.get(name)??name}function compLine(k){'],
    ['<span class="ship-body-label">${escapeHtml(c.name)}</span>', '<span class="ship-body-label">${escapeHtml(shipHudName(c.name))}</span>'],
    ['${ship[k].name}</button>', '${escapeHtml(shipHudName(ship[k].name))}</button>'],
    ['<b class="ship-nameplate">${player.name}</b>', '<b class="ship-nameplate">${escapeHtml(shipHudName(player.name))}</b>'],
  ];
  if (anchors.some(([anchor]) => !html.includes(anchor))) return html;
  for (const [anchor, replacement] of anchors) html = html.replace(anchor, () => replacement);
  return html;
}

function patchDisplayLabels(html, entries, applied) {
  const groups = [
    {
      kind: 'DISPLAY:fort',
      map: 'zhFortStates',
      before: 'function drawUI(){',
      anchors: [
        ['forts.map(f=>f.state).join("/")', 'forts.map(f=>zhFortStates.get(f.state)??f.state).join("/")'],
      ],
    },
    {
      kind: 'DISPLAY:heading',
      map: 'zhCompassHeadings',
      before: 'function drawTopSlate(){',
      anchors: [
        ['+DIRS[player.dir].name+" · [ "+formatDiegeticStamp(turn)',
          '+(zhCompassHeadings.get(DIRS[player.dir].name)??DIRS[player.dir].name)+" · [ "+formatDiegeticStamp(turn)'],
      ],
    },
    {
      kind: 'DISPLAY:winch',
      map: 'zhWinchStatuses',
      before: 'function summary(){if(!active)return"";if(notice&&now()<noticeUntil)return notice;const r=current()',
      anchors: [
        ['if(notice&&now()<noticeUntil)return notice;const r=current()',
          'if(notice&&now()<noticeUntil)return zhWinchStatuses.get(notice)??notice;const r=current()'],
        ['c.fillText(`${st} · ', 'c.fillText(`${zhWinchStatuses.get(st)??st} · '],
      ],
    },
  ];
  for (const { kind, map, before, anchors } of groups) {
    const labels = entries.filter(entry => entry.kind === kind);
    if (!labels.length) continue;
    const needles = [before, ...anchors.map(([anchor]) => anchor)];
    if (needles.some(anchor => {
      const start = html.indexOf(anchor);
      return start < 0 || html.indexOf(anchor, start + anchor.length) >= 0;
    })) continue;
    const values = JSON.stringify(labels.map(({ en, zh }) => [en, zh])).replaceAll('<', '\\u003c');
    html = html.replace(before, () => `const ${map}=new Map(${values});` + before);
    for (const [anchor, replacement] of anchors) html = html.replace(anchor, () => replacement);
    for (const { id } of labels) applied.add(id);
  }
  return html;
}

// Localize text at the renderer so saved values and command IDs stay stable.
function patchConfirmedWording(html, entries, applied) {
  const labels = entries.filter(({kind}) => kind === 'DISPLAY:confirmed');
  if (!labels.length) return html;
  const values = JSON.stringify(labels.map(({en,zh}) => [en,zh])).replaceAll('<', '\\u003c');
  const helpers = [
    'const confirmedLabels = new Map(' + values + ');',
    'function confirmedLabel(en){return confirmedLabels.get(en)??en}',
    'function confirmedFormat(en,...args){return confirmedLabel(en).replace(/\\{\\{(\\d+)\\}\\}/g,(_,index)=>args[index-1])}',
    '',
  ].join('\n');
  const tick = String.fromCharCode(96);
  const edits = [
    ['function quayBoardNote(){', helpers + 'function quayBoardNote(){'],
    ['${cut} of ${total} deeds recorded', '${confirmedFormat("{{1}} of {{2}} deeds recorded",cut,total)}'],
    ['<span>${k.toUpperCase()}</span><span class="bar">','<span>${confirmedLabel(k.toUpperCase())}</span><span class="bar">'],
    ['<b>${k.toUpperCase()}</b><br>${markLabel(k,p.marks[k])}', '<b>${confirmedLabel(k.toUpperCase())}</b><br>${confirmedLabel(markLabel(k,p.marks[k]))}'],
    ['out.push(' + tick + '${l} ${d>0?', 'out.push(' + tick + '${confirmedLabel(l)} ${d>0?'],
    ['[${String(t).replaceAll("_"," ").replaceAll("-"," ")}]','[${confirmedLabel(String(t).replaceAll("_"," ").replaceAll("-"," "))}]'],
    ['document.getElementById("zoneStatus").textContent=db.zoneEffects[p.zone]?.stallTurns?' + tick + '${zoneLabel(p.zone)} // STALLED' + tick + ':zoneLabel(p.zone)',
      'document.getElementById("zoneStatus").textContent=db.zoneEffects[p.zone]?.stallTurns?' + tick + '${confirmedLabel(zoneLabel(p.zone))} // 停滞' + tick + ':confirmedLabel(zoneLabel(p.zone))'],
    ['escapeHtml(label.toLowerCase())','escapeHtml(confirmedLabel(label.toLowerCase()))'],
    ['escapeHtml(label.join(" // "))','escapeHtml(confirmedLabel(label.join(" // ")))'],
    ['<strong>${cost}</strong> scrap</span>','<strong>${cost}</strong> 废料</span>'],
    ["${hours===1?\"hourglass\":\"hourglasses\"}", "沙漏"],
    ['KNOWN\\n${known.join("\\n")}', '${confirmedLabel("KNOWN")}\\n${known.join("\\n")}'],
    ['className="cargoDossierLabel",l.textContent=label', 'className="cargoDossierLabel",l.textContent=confirmedLabel(label)'],
    ['meta:"[ STOWED ]"', 'meta:confirmedLabel("[ STOWED ]")'],
    ['return canAssignCrewPost(p)&&out.push("POST"),out.push("ISSUE")',
      'return canAssignCrewPost(p)&&out.push(confirmedLabel("POST")),out.push(confirmedLabel("ISSUE"))'],
    ['containmentOptions(p).length&&out.push("CONTAIN")', 'containmentOptions(p).length&&out.push(confirmedLabel("CONTAIN"))'],
    ['isDetained(p)&&out.push("RELEASE")', 'isDetained(p)&&out.push(confirmedLabel("RELEASE"))'],
  ];
  const open = '<span class="muted" data-port-note="berth">';
  const close = '</span><br>';
  const wager = 'Take a look at that scrawl! The {{1}}. Bookie gives {{2}} to 1 she meets the bosom in {{3}} glasses. Wharf-scum swear they spotted her {{4}} out {{5}}. Place a wager, eh?';
  const ticket = 'Our five rides on the {{1}}! Give it {{2}} glasses to founder and line our pockets with {{3}}. Let the void take her!';
  edits.push(
    ["return'" + open + "Take a look at that scrawl! The '+e.name+\". Bookie gives \"+quayBoardOdds(e,port)+\" to 1 she meets the bosom in \"+quayBoardPort(port).run+\" glasses. Wharf-scum swear they spotted her \"+(dist(at.x,at.y,e.x,e.y)<=16?\"a short run\":\"well\")+\" out \"+quayBearing(at,e)+\". Place a wager, eh?" + close + '"',
      'return ' + JSON.stringify(open) + '+confirmedFormat(' + JSON.stringify(wager) + ',escapeHtml(e.name),quayBoardOdds(e,port),quayBoardPort(port).run,confirmedLabel(dist(at.x,at.y,e.x,e.y)<=16?"a short run":"well"),confirmedLabel(quayBearing(at,e)))+' + JSON.stringify(close)],
    ["return'" + open + "Our five rides on the '+t.name+\"! Give it \"+Math.max(0,t.until-turn)+\" glasses to founder and line our pockets with \"+t.pay+\". Let the void take her!" + close + '"',
      'return ' + JSON.stringify(open) + '+confirmedFormat(' + JSON.stringify(ticket) + ',escapeHtml(t.name),Math.max(0,t.until-turn),t.pay)+' + JSON.stringify(close)],
  );
  edits.push([open + "Slate is bare. Bah, cowards the lot of them." + close, open + "赌板上空空如也。呸，全是一群胆小鬼。" + close]);
  if (!html.includes(edits[0][0])) return html;
  for (const [needle, replacement] of edits) html = html.replace(needle, () => replacement);
  for (const {id} of labels) applied.add(id);
  for (const id of ["7798","7800","7802","7797","7799","7801"]) {
    if (entries.some(entry => entry.id === id)) applied.add(id);
  }
  return html;
}

// Preserve the ends of packed assets so legacy replacements can still match
// adjacent text. Restore their payloads verbatim before writing the archive.
function compactAssets(html, entries) {
  const edge = Math.max(4096, ...entries.map(({en}) => en.length + 8));
  const marker = '\uE000\uE001';
  if (html.includes(marker)) return {html, restore: value => value};
  const data = [];
  const compact = html.replace(/[A-Za-z0-9+/]+/g, run => {
    if (run.length <= 2 * edge) return run;
    const index = data.push(run.slice(edge, -edge)) - 1;
    return run.slice(0, edge) + marker + index + marker + run.slice(-edge);
  });
  return {
    html: compact,
    restore: value => value.replace(/\uE000\uE001(\d+)\uE000\uE001/g, (_, index) => data[Number(index)]),
  };
}


function normalizePersonnelCommand(raw) {
  const command = raw.normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();
  const issue = /^(?:配发毛毯|配发|发放毛毯)\s+(.+)$/.exec(command);
  return personnelAliases.get(command) ?? (issue ? 'ISSUE ' + issue[1] : command);
}

function displayPersonnelCommand(raw) {
  const [verb, ...selection] = String(raw).split('\n');
  const key = normalizePersonnelCommand(verb);
  const label = personnelLabels.get(key) ??
    (key.startsWith('ISSUE ') ? '配发 ' + verb.trim().slice(verb.trim().indexOf(' ') + 1) : verb);
  return [label, ...selection].join('\n');
}

function displayPersonnelOption(value) {
  const labels = {
    'TROOP CAGE': '囚笼',
    ANCHOR: '锚固点',
    UNKNOWN: '未知',
    TEMPORARY: '临时',
    'NOT RELEASABLE': '当前无法释放',
    'INVALID POST': '无效岗位',
  };
  return String(value ?? '').replace(/\b(?:ISSUED|BROUGHT|LAST):/g, word =>
    ({'ISSUED:': '已配发：', 'BROUGHT:': '带上船者：', 'LAST:': '上次持有者：'})[word]
  ).split(' // ').map(part => {
    const words = part.replaceAll('_', ' ');
    return labels[words] ?? confirmedLabel(screenLabel(words));
  }).join(' // ');
}

function displayPersonnelError(message) {
  const unavailable = 'UNAVAILABLE // ';
  return message.startsWith(unavailable) ? '不可用 // ' + displayPersonnelOption(message.slice(unavailable.length)) : message;
}

// Localize display values after loading, including prose already assembled in a save.
function localizePersonnelText(value) {
  return String(value ?? '').replace(personnelTermPattern, term =>
    personnelTerms.get(term.toLowerCase()) ?? term);
}

function displayPersonnelLabel(value) {
  const words = String(value ?? '').replaceAll('_', ' ');
  const label = confirmedLabel(screenLabel(words.toUpperCase()));
  return label === words.toUpperCase() ? localizePersonnelText(words) : label;
}

function patchPersonnelCommands(html, original, entries, applied) {
  const scope = (source, start, end) => {
    const from = source.indexOf(start);
    const to = from < 0 ? -1 : source.indexOf(end, from + start.length);
    if (to < 0) throw new Error('找不到船员指令代码：' + start);
    return source.slice(from, to);
  };
  const edit = (start, end, transform) => {
    const before = scope(html, start, end);
    html = html.replace(before, () => transform(before));
  };
  const replace = (body, before, after) => {
    if (!body.includes(before)) throw new Error('找不到船员指令位置：' + before);
    return body.replace(before, () => after);
  };

  const commandNames = scope(original, 'function commandNameForAction(', 'function feedOptions(');
  const knownCommands = scope(original, 'const KNOWN_COMMAND_FORMS=', 'function rememberCommand(');
  const actionIds = /\bconst all=(\[[^\]]+\])/.exec(
    scope(original, 'function availableActionIds(', 'function canAssignCrewPost(')
  )[1];
  const submit = 'function submitCommand(';
  const afterSubmit = 'document.getElementById("rosterPrev").onclick';
  const branch = /\[[^\[\]\r\n]+\]\.includes\(cmd\)/g;
  const originalBranches = scope(original, submit, afterSubmit).match(branch);

  const aliases = {
    HEADPAT: ['HEADPAT'],
    WATER: ['W'],
    FEED: ['F', 'HAND-FEED', 'HAND FEED'],
    'EXAMINE ORAL': ['E ORAL', 'ORAL'],
    'EXAMINE FRACTURE': ['E FRACTURE', 'FRACTURE'],
    CLEAN: ['CLEANING', 'FORCED CLEANING'],
    WORK: ['WORK CONTACT', 'CORRECT STANCE'],
    TRAUMA: ['TRAUMA PROBING'],
    RESPIRATORY: ['RESPIRATORY RESTRAINT'],
    SUBMERGE: ['SUBMERSION'],
    'GRAFT POLYP': ['GRAFT', 'POLYP', 'POLYP GRAFT'],
    'FOUL DOSE': ['FOUL'],
    'GLASS THROAT': ['GLASS'],
    SENSORY: ['SENSORY INFECTION'],
    'RECLAIM BLANKET': ['RECLAIM'],
    CONTAIN: ['RESTRAIN'],
    'DESPERATE BREAKOUT': ['BREAKOUT'],
    CUT: ['C', 'SCRAP', 'CUT FOR SCRAP'],
    YES: ['Y'],
    NO: ['N'],
    EXAMINE: ['E'],
    ESC: ['ESCAPE'],
    'GET THEM OFF THE TABLE': ['OFF', 'GET OFF', 'GET THEM OFF'],
  };
  const personnelTerms = entries.filter(({ kind }) => kind === 'DISPLAY:personnel-term');
  const termPairs = personnelTerms.map(({ en, zh }) => [en.toLowerCase(), zh]);
  const termAlternatives = termPairs.map(([en]) => en).sort((a, b) => b.length - a.length)
    .map(escapeRegex).join('|');
  const termPattern = '(?<![\\p{Script=Latin}\\d])(?:' + termAlternatives + ')(?![\\p{Script=Latin}\\d])';
  const normalize = [
    'const personnelTerms = new Map(' + JSON.stringify(termPairs) + ');',
    'const personnelTermPattern = new RegExp(' + JSON.stringify(termPattern) + ',"giu");',
    localizePersonnelText.toString(),
    displayPersonnelLabel.toString(),
    'const personnelLabels = new Map([' + actionIds + '.map(id=>[commandNameForAction(id),actionLabel(id)]),',
    '  [["POST",confirmedLabel("POST")],["ISSUE",confirmedLabel("ISSUE")],',
    '   ["RECLAIM BLANKET","收回毛毯"],["CONTAIN",confirmedLabel("CONTAIN")],',
    '   ["RELEASE",confirmedLabel("RELEASE")],["DESPERATE BREAKOUT","孤注一掷越狱"],',
    '   ["YES","是"],["COMMIT","确认"],["NO","否"],["GET THEM OFF THE TABLE","把人抬下手术台"],',
    '   ["EXAMINE","检视"],["ESC","取消"]]].flat());',
    'const personnelAliases = new Map([...personnelLabels].map(([command,label])=>[label,command]));',
    'for(const [alias,command] of [["配发毛毯","ISSUE"],["发放毛毯","ISSUE"],["拆作废料","CUT"],["切断","CUT"]]) personnelAliases.set(alias,command);',
    'for(const [command,aliases] of Object.entries(' + JSON.stringify(aliases) + ')) {',
    '  for(const alias of aliases) personnelLabels.set(alias,personnelLabels.get(command));',
    '}',
    normalizePersonnelCommand.toString(),
    displayPersonnelCommand.toString(),
    displayPersonnelOption.toString(),
    displayPersonnelError.toString(),
    'function normalizeCommand(raw){return normalizePersonnelCommand(raw)}',
    knownCommands,
  ].join('\n');
  edit('function normalizeCommand(', 'function rememberCommand(', () => normalize);
  edit('function commandNameForAction(', 'function feedOptions(', () => commandNames);
  edit('function feedOptions(', 'function promptOptions(', body => replace(
    replace(body, 'kind:"口粮"', 'kind:"RATION"'), 'kind:"战利品"', 'kind:"SPOIL"'
  ));
  edit(submit, afterSubmit, body => {
    if (body.match(branch)?.length !== originalBranches.length) throw new Error('船员指令分支数量不符');
    let index = 0;
    return replace(body.replace(branch, () => originalBranches[index++]), '${suggestion}？', '${displayPersonnelCommand(suggestion)}？');
  });
  edit('function responseText(', 'function addContactHistory(', body => {
    body = replace(body, '${r.command}', '${displayPersonnelCommand(r.command)}');
    return replace(body, 'r.scene||"",r.main||"",r.ambient||""',
      'localizePersonnelText(r.scene),localizePersonnelText(r.main),localizePersonnelText(r.ambient)');
  });
  edit('function unavailable(', 'function commandNameForAction(', body =>
    replace(body, 'UNAVAILABLE // ${msg}', '不可用 // ${displayPersonnelOption(msg)}'));
  edit('function renderActions(', 'function renderAppendix(', body => {
    body = replace(body, '.textContent=ui.commandError||""', '.textContent=displayPersonnelError(ui.commandError||"")');
    body = replace(body, '${ui.commandPrompt.parent}', '${displayPersonnelCommand(ui.commandPrompt.parent)}');
    body = replace(body, '${o.label}', '${localizePersonnelText(displayPersonnelOption(o.label))}');
    body = replace(body, '${o.sublabel}', '${displayPersonnelOption(o.sublabel)}');
    return body;
  });
  edit('function finishDisengageLock(', 'function appendixCombatPlace(', body => {
    body = replace(body, 'cmd!=="Y"&&cmd!=="YES"', 'cmd!=="Y"&&cmd!=="YES"&&cmd!=="COMMIT"');
    return replace(body, '需要撤离确认 // 输入 Y 或 YES', '需要撤离确认 // 输入「确认」或 Y');
  });
  edit('function contactHistoryText(', 'function assembledCurrentResponse(', body => {
    body = replace(body, '${entry.command}', '${displayPersonnelCommand(entry.command)}');
    body = replace(body, 'entry.scene||"",entry.main||"",entry.ambient||""',
      'localizePersonnelText(entry.scene),localizePersonnelText(entry.main),localizePersonnelText(entry.ambient)');
    body = replace(body, 'cmd.textContent=e.command', 'cmd.textContent=displayPersonnelCommand(e.command)');
    body = replace(body, 'TURN ${sequence}', '第 ${sequence} 次干预');
    return replace(body, 'e.scene||"",e.main||"",e.ambient||""',
      'localizePersonnelText(e.scene),localizePersonnelText(e.main),localizePersonnelText(e.ambient)');
  });
  edit('function renderDossier(){const p=selectedPerson();', 'function actionAvailable(', body => {
    body = replace(body, '${p.origin}', '${escapeHtml(displayPersonnelLabel(p.origin))}');
    body = replace(body, '${p.nature}', '${escapeHtml(displayPersonnelLabel(p.nature))}');
    body = replace(body, 'const known=personnelKnownLines(p)', 'const known=personnelKnownLines(p).map(localizePersonnelText)');
    return replace(body, 'confirmedLabel(String(t).replaceAll("_"," ").replaceAll("-"," "))',
      'displayPersonnelLabel(String(t).replaceAll("-"," "))');
  });
  edit('function appendixCombatPlace(', 'function showView(', body => {
    body = replace(body, 'zone.toLowerCase().replaceAll("_"," ")', 'displayPersonnelLabel(zone)');
    body = replace(body, '||!/^[A-Z]+(?:_[A-Z]+)*$/.test(zone)', '');
    body = replace(body, '"grapeshot"', '"霰弹"');
    body = replace(body, '"chain shot"', '"链弹"');
    body = replace(body, '"Wounded"', '"受伤"');
    body = replace(body, '" by "+cause', '"，致伤原因："+cause');
    body = replace(body, '"Killed in action"', '"阵亡"');
    body = body.replaceAll('${e.from}', '${displayPersonnelLabel(e.from)}')
      .replaceAll('${e.to}', '${displayPersonnelLabel(e.to)}')
      .replaceAll('${e.zone}', '${displayPersonnelLabel(e.zone)}')
      .replaceAll('generation ${e.generation}', '第 ${e.generation} 代');
    body = replace(body, '${e.mark.toUpperCase()} ${markLabel(e.mark,e.to)}',
      '${displayPersonnelLabel(e.mark)} ${displayPersonnelLabel(markLabel(e.mark,e.to))}');
    body = replace(body, '${e.tag}', '${displayPersonnelLabel(e.tag)}');
    body = replace(body, '${e.condition}', '${displayPersonnelLabel(e.condition.replaceAll("-"," "))}');
    body = replace(body, '${displayPersonnelLabel(e.from)} → CREW', '${displayPersonnelLabel(e.from)} → 船员');
    return replace(body, 'RELEASED // ', '已解除关押 // ');
  });
  edit('function renderAppendix(', 'function cargoSelectableEntries(', body => {
    body = replace(replace(body, '?"HISTORY":', '?"履历":'), '?"KILLED IN ACTION":', '?"战死":');
    body = replace(body, 'p?p.name.toUpperCase()', 'p?crewDisplayName(p.name)');
    body = replace(body, 'known=personnelKnownLines(subject)', 'known=personnelKnownLines(subject).map(localizePersonnelText)');
    return replace(body, ':e.type,body=formatAppendix(e)',
      ':displayPersonnelLabel(e.type),body=localizePersonnelText(formatAppendix(e))');
  });
  edit('function cargoSelectableEntries(', 'function ensureCargoSelection(', body =>
    replace(replace(body, '[ ISSUED: ', '[ 已配发：'), '[ STOWED', '[ 已入舱'));
  edit('function assignCrewPost(', 'function availableCommandLabels(', body => {
    body = replace(body, 'POST ASSIGNED // ', '已分派岗位 // ');
    return body.replaceAll('zone.replaceAll("_"," ")', 'displayPersonnelOption(zone)');
  });
  edit('addEventListener("keydown",e=>{const input=e.currentTarget;', 'if(selectedPerson()?.pendingTermination', body =>
    body + 'if(e.isComposing||e.keyCode===229)return;');
  for (const { id } of personnelTerms) applied.add(id);
  return html;
}


function patchHtml(html, entries, onProgress) {
  const hasOriginalLocations = createHash('sha256').update(html).digest('hex') === textLocations.sourceSha256;
  const original = html;
  const applied = new Set();
  html = patchLocatedText(html, entries, applied, hasOriginalLocations);
  html = patchPrologue(html, entries, applied);
  const assets = compactAssets(html, entries);
  html = assets.html;
  const locationOnly = new Set(textLocations.locationOnly);
  const queue = entries.filter(entry => !locationOnly.has(entry.id) &&
    (entry.kind === 'LITERAL' || entry.kind.startsWith('DATA:') ||
      (entry.kind === 'UI' && Number(entry.id) < (textLocations.locatedOnlyFrom ?? Infinity) && !textLocations.entries[entry.id])));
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
  html = patchCompanyNames(html, entries, applied);
  html = patchSavedShipNames(html, entries);
  html = patchDisplayLabels(html, entries, applied);
  html = patchVoyageWording(html, entries, applied);
  html = patchScreenWording(html, entries, applied);
  html = patchConfirmedWording(html, entries, applied);
  if (hasOriginalLocations) html = patchPersonnelCommands(html, original, entries, applied);
  const covered = new Set();
  const internal = hasOriginalLocations ? textLocations.internalOnly ?? {} : {};
  if (hasOriginalLocations) {
    for (const [id, owners] of Object.entries(textLocations.coveredBy ?? {})) {
      if (!applied.has(id) && owners.every(owner => applied.has(owner))) covered.add(id);
    }
  }
  return {
    html: assets.restore(html),
    applied: applied.size,
    covered: entries.filter(entry => covered.has(entry.id)),
    internal: entries.filter(entry => !applied.has(entry.id) && !covered.has(entry.id) && Object.hasOwn(internal, entry.id)),
    notFound: entries.filter(entry => !applied.has(entry.id) && !covered.has(entry.id) && !Object.hasOwn(internal, entry.id)),
  };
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
  return css + '\n' + faces.join('\n') + `
@font-face {
  font-family: AblahBootCjk;
  src: url("${BOOT_TEXT_FONT}");
  unicode-range: ${CJK};
}
#bootOverlay #bootText {
  font-family: AblahBootCjk, RunholdyBoot, serif;
  font-size: ${BOOT_TEXT_SIZE};
}
.zh-hud-resource {
  white-space: nowrap;
}
`;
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
  console.log(' 已填译文 ' + entries.length + ' 条，成功替换 ' + res.applied + ' 条，已由其他译文覆盖 ' + res.covered.length + ' 条，内部标识 ' + res.internal.length + ' 条，待核对 ' + res.notFound.length + ' 条');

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
    '已由其他译文覆盖：' + res.covered.length + ' 条',
    '内部标识：' + res.internal.length + ' 条',
    '待核对：' + res.notFound.length + ' 条',
    '字体：' + FONT_FILES.map(({ file }) => file).join(', '),
    '原版备份：app.asar.bak',
    '',
    '--- 已由其他译文覆盖的条目（id + 英文开头）---',
    ...res.covered.map(e => e.id + '\t' + e.en.slice(0, 80)),
    '',
    '--- 内部标识（id + 用途）---',
    ...res.internal.map(e => e.id + '\t' + textLocations.internalOnly[e.id]),
    '',
    '--- 待核对条目（id + 英文开头）---',
    ...res.notFound.map(e => e.id + '\t' + e.en.slice(0, 80)),
  ].join('\n');
  fs.writeFileSync(path.join(DIR, 'install-report.txt'), report, 'utf8');
  console.log('\n安装完成！启动游戏即可。详情见 install-report.txt');
}

if (require.main === module) main();
module.exports = { FONT_FILES, readTranslations, patchHtml, patchFontCss, findSteamGame };
