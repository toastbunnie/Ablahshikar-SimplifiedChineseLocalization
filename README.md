# Ablahshikar 简体中文汉化补丁

《Ablahshikar》（Samekh Meryuiet 开发）是一部回合制打捞生存 CRPG：驾驶一艘濒临解体的战舰航行于万烛海之上，拆解敌舰的器官，拼凑自己的船。本补丁为其简体中文汉化。

本补丁采用安装器方式：**补丁包里不含任何游戏文件**，安装脚本会在你自己的电脑上读取你已购买的正版游戏，就地完成汉化，并自动备份原版。

## 下载

当前为 **v1.0.2 正式版**：全部可译文本已译完（剧情、序章、结局、界面、日志、成就、物品与历史文本）。

- [下载补丁包 v1.0.2（正式版）](https://github.com/toastbunnie/Ablahshikar-SimplifiedChineseLocalization/releases/download/v1.0.2/Ablahshikar-ZH-Patch.zip)
- [全部版本](https://github.com/toastbunnie/Ablahshikar-SimplifiedChineseLocalization/releases)

仓库里是源码：补丁包在 `patch/`（`patch/translation.tsv` 为全部 6,773 条文本），`docs/` 有译名表和制作说明，`tools/` 是打包与构建脚本。

## 适用平台

Steam 原生版 Ablahshikar 0.86.0，Windows x64。补丁自带安装运行库。

## 安装方法

1. 关闭游戏，将 ZIP 解压到任意文件夹。
2. 双击 `安装汉化.bat`。安装器会从 Steam 库找到游戏并备份原版。
3. 看到「安装完成」后，从 Steam 启动游戏。

也可以把 Steam 的「浏览本地文件」打开的游戏文件夹拖到 `安装汉化.bat` 上，手动指定位置。

## 卸载方法

关闭游戏后，双击解压目录里的 `卸载汉化.bat`，即可用安装时的备份还原。手动指定目录的安装也可将同一个游戏文件夹拖到卸载脚本上。

## 注意事项

- Steam 更新游戏后，可用适配新版的补丁再次安装。安装器会备份当前的新版游戏文件。
- 本补丁完全免费，禁止用于任何商业用途
- 本补丁为玩家自制汉化，与原作者 Samekh Meryuiet 无关。请支持正版

## 制作

- 汉化：Toastbunnie（兔司）
- 中文字体：标题 京华老宋体 LT 原版铅字字形（特里王；免费商用、可嵌入软件，字体文件禁止修改）；正文 霞鹜致宋（落霞孤鹜，OFL 1.1）；终端 缝合像素字体 12px（TakWolf 等，OFL 1.1）
