// 打包发布包：把安装器 + 译文 + 字体 + 说明压成 Ablahshikar-ZH-Patch.zip
// 纯 Node 实现（自带 zip 写入），不经过命令行传文件名，避免中文文件名乱码。
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { FONT_FILES } = require('../patch/install');

const DIR = path.dirname(__dirname);
const PKG = path.join(DIR, 'patch'); // 补丁包文件所在目录；README.md 在仓库根目录，单独处理
const OUT = path.join(DIR, 'release', 'Ablahshikar-ZH-Patch.zip');
// [仓库里的源路径, 压缩包里的路径, 种类]：根目录只留玩家要点的脚本和说明，其余收进 data 文件夹。
// 种类为 'bat' 的文件在打包时把 install.js 和 node.exe 的路径改成 data 下的。
const FILES = [
  ['安装汉化.bat', '安装汉化.bat', 'bat'],
  ['卸载汉化.bat', '卸载汉化.bat', 'bat'],
  ['README.md', 'README.md'],
  ['install.js', 'data/install.js'],
  ['translation.tsv', 'data/translation.tsv'],
  ['text-locations.json', 'data/text-locations.json'],
  ['runtime/node.exe', 'data/runtime/node.exe'],
  ['runtime/LICENSE-node.txt', 'data/runtime/LICENSE-node.txt'],
  ['fonts/LICENSE-fusion-pixel.txt', 'data/fonts/LICENSE-fusion-pixel.txt'],
  ...FONT_FILES.map(({ file }) => ['fonts/' + file, 'data/fonts/' + file]),
];

// CRC32
const crcTable = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function dosTime(d) {
  const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() >> 1) & 31);
  const date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  return { time, date };
}

function main() {
  const entries = [];
  for (const [src, dest, kind] of FILES) {
    const full = src === 'README.md' ? path.join(DIR, src) : path.join(PKG, src);
    if (!fs.existsSync(full)) { console.error('缺文件：' + src); process.exit(1); }
    entries.push({ full, rel: dest, kind });
  }

  const chunks = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    let data = fs.readFileSync(e.full);
    if (e.kind === 'bat') {
      data = Buffer.from(data.toString('utf8')
        .replace('%~dp0runtime\\node.exe', '%~dp0data\\runtime\\node.exe')
        .replace('%~dp0install.js', '%~dp0data\\install.js'), 'utf8');
    }
    const nameBuf = Buffer.from(e.rel, 'utf8');
    const crc = crc32(data);
    let body = zlib.deflateRawSync(data, { level: 9 });
    let method = 8;
    if (body.length >= data.length) { body = data; method = 0; }
    const st = fs.statSync(e.full);
    const { time, date } = dosTime(st.mtime);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8 文件名标志
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(time, 10);
    lh.writeUInt16LE(date, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    chunks.push(lh, nameBuf, body);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(time, 12);
    ch.writeUInt16LE(date, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += 30 + nameBuf.length + body.length;
    console.log('  + ' + e.rel + '  (' + data.length + ' 字节)');
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, Buffer.concat([...chunks, centralBuf, eocd]));
  console.log('\n打包完成：release/Ablahshikar-ZH-Patch.zip（' + entries.length + ' 个文件）');
}
main();
