# Ablahshikar 简体中文汉化制作包

这个仓库用于维护《Ablahshikar》（阿布拉之猎）的简体中文译文、字体、安装器和发布包。制作与测试以 Steam Windows x64 版 0.86.0 为基准。

## 从哪里开始

- **改译文**。在 [翻译工作表](patch/translation.tsv) 按英文原文或 ID 找到条目，编辑最后一列 `zh`。保存时保持 UTF-8 和制表符分隔，保留 `{{1}}` 等占位符。
- **查译名**。参考 [术语表](docs/GLOSSARY.md) 和 [译名总表](docs/译名总表.md)。
- **翻航行手册**。按 [待译单](docs/航行手册待译.md) 对照工作表中的 ID 6910–6967。
- **构建与排查**。查阅 [制作说明](docs/制作说明.md)，其中记录了字体配置、定点替换、打包和复测流程。

## 目录

| 路径 | 用途 |
|---|---|
| `patch/` | 翻译工作表、文本定位表、安装脚本、玩家说明、字体和运行库 |
| `docs/` | 制作说明、术语和待译原文 |
| `tools/` | 发布 ZIP 构建、测试包构建和原文抽取脚本 |
| `reports/` | 历史扫描摘要及明细 |
| `release/` | 构建好的玩家补丁 ZIP |

## 生成玩家补丁

运行 [一键打包.bat](patch/一键打包.bat)，生成 `release/Ablahshikar-ZH-Patch.zip`。ZIP 根目录的 `README.md` 来自 [玩家安装说明](patch/README.md)。

直接安装可使用 [仓库中的补丁 ZIP](release/Ablahshikar-ZH-Patch.zip)。早期发布见 [GitHub Releases](https://github.com/toastbunnie/Ablahshikar-SimplifiedChineseLocalization/releases)。

最新版 1.7 下载：[Ablahshikar-ZH-Patch.zip](https://github.com/toastbunnie/Ablahshikar-SimplifiedChineseLocalization/releases/download/1.7/Ablahshikar-ZH-Patch.zip)
