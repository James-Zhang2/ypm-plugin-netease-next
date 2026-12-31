# 网易云音乐 for YesPlayMusic

[English](README.en.md) · 简体中文

> **AI 协作声明**：本项目最初由 [limnea](https://github.com/limnea) 提出需求并发布，初版代码、文档和图标由 [Claude Code](https://claude.com/claude-code)（Anthropic 的 AI 编程助手）生成。当前 v0.3.0 由 [James-Zhang2](https://github.com/James-Zhang2) 在原版基础上借助 AI 编程助手继续改进并维护。代码对照 YesPlayMusic v3.0.0 的源码写成，并做过自动化与真实接口测试（范围见[测试情况](#测试情况)），但仍可能有错误，使用风险自负。

[YesPlayMusic](https://github.com/qier222/YesPlayMusic) 3.0 的**第三方**网易云音乐音乐源插件，基于 [limnea/ypm-plugin-netease](https://github.com/limnea/ypm-plugin-netease) 改进。YesPlayMusic 3.0 本身不带任何在线音乐服务，装上这个插件后可以登录网易云账号，继续用你的歌单、红心歌曲和收藏的专辑。

这不是官方插件，与网易公司、YesPlayMusic 作者均无关。

## 安装

1. 打开 YesPlayMusic → **设置 → 插件 → 安装插件**，粘贴：

   ```
   github.com/James-Zhang2/ypm-plugin-netease
   ```

2. 安装前应用会列出插件要的权限和提供的功能，确认后点「安装」。
3. 右键左下角头像（或在 **设置 → 插件 → 音乐来源** 里）切换到「网易云音乐」。

也可以下载 [Release](https://github.com/James-Zhang2/ypm-plugin-netease/releases) 里的 zip，解压后用「从本地文件夹安装…」。

需要 YesPlayMusic 3.0.0 或更新的版本。

## 登录

点左下角头像 → 登录，用网易云音乐 App 扫码并在手机上确认。

如果扫码被网易云的风控拦截：在浏览器里登录 [music.163.com](https://music.163.com/)，按 F12 → Application → Cookies，复制 `MUSIC_U` 的值，粘贴到 **设置 → 插件 → 网易云音乐 → ⋯ → 插件设置…** 的 Cookie 一栏，再点一次登录。填了 Cookie 就优先用它；这时退出登录只是在本地停用它，不会把浏览器里的登录踢掉。

登录状态只保存在本机的插件数据目录里（`plugin-data/netease/`），除了发给网易云自己的服务器，不会发到别处。

## 功能

- **首页**：每日推荐、私人 FM、推荐歌单、新歌、新碟、排行榜
- **发现**：按分类浏览歌单，全部排行榜
- **搜索**：单曲、专辑、歌手、歌单，搜索联想和热搜
- **音乐库**：我喜欢的音乐、收藏的专辑、创建和收藏的歌单、最近播放
- **歌单**：创建、重命名、删除，加歌、删歌，收藏别人的歌单
- **专辑和歌手页**：收藏专辑、关注歌手，歌手的热门歌曲、全部专辑和相似歌手
- **播放**：标准 / 极高 / 无损三档音质，歌词和翻译（支持 YRC 逐字歌词），相似歌曲，私人 FM 的「不喜欢」
- **评论**：热门和最新评论，发评论、回复、点赞
- **个人主页**：等级、关注和粉丝数、累计听歌、最近一周最常听的歌
- 播放后上报听歌记录
- 界面文案有简体中文、繁体中文和英文

## 权限

| 权限 | 用途 |
| --- | --- |
| 网络：`interface.music.163.com` | 网易云音乐客户端接口。插件只访问这一个主机。 |

插件不启动本机程序，不读写插件目录以外的文件。封面图和音频由 YesPlayMusic 自己从网易云的 CDN 下载。

## 已知限制

- **不解锁任何内容**。没有版权（灰色）的歌、要单独购买的数字专辑放不了；VIP 歌曲需要你的账号本身是会员。只能试听片段的歌会直接标成不可播放。
- 歌手页的专辑接口比较慢，专辑多的歌手要等几秒；最多显示 200 张。
- YesPlayMusic 的歌单拖动排序（`movePlaylistTrack`）、播客没有实现。
- 网易云的接口不是公开接口，随时可能变化或加强风控，届时插件可能失效。

## 测试情况

在 YesPlayMusic 3.0.0（Windows）和一个真实的网易云账号上测试：

- **测过**：扫码登录、账号信息、歌单列表和歌单详情、我喜欢的音乐（完整翻页）、收藏的专辑、专辑页、歌手页、最近播放、个人主页、首页（含每日推荐）、私人 FM、三档音质的播放地址、歌词（含 YRC 逐字歌词）、评论列表、搜索、热搜、搜索联想、排行榜。
- **只按接口文档实现、没有逐项实测**：会改动账号的操作——红心、收藏专辑、关注歌手、收藏歌单、创建 / 重命名 / 删除歌单、加歌删歌、发评论、点赞评论、FM 不喜欢、听歌记录上报。

遇到问题欢迎提 [issue](https://github.com/James-Zhang2/ypm-plugin-netease/issues)。

## 开发

```
index.js          插件本体（一个 ES 模块，导出的函数名就是应用调用的操作名）
plugin.json       清单：权限、设置项、侧边栏
locales/          界面文案的翻译
test/             在 Node 里模拟应用的 host 环境来跑插件
tools/            生成图标的脚本
```

不需要构建。改完 `index.js` 后把文件放进应用的插件目录，在 **设置 → 插件** 里点「重新加载」。

```sh
node test/harness.mjs                                # 列出插件导出的函数
node test/harness.mjs search '{"query":"海屿你"}'     # 不登录，调一个函数看返回值
node test/live.mjs                                   # 用应用里已登录的状态跑一遍只读接口，只打印返回值的结构
node test/check-locales.mjs                          # 检查翻译表有没有缺漏
```

实现上的几点说明：

- 请求走网易云 PC 客户端的 eapi 接口，加密用应用提供的 `host.crypto`（md5 + AES-ECB），不带任何第三方库。
- 应用的[插件文档](https://github.com/qier222/YesPlayMusic/blob/main/docs/plugins.md)和实际行为有一处不同：3.0.0 的音乐库页要求 `savedAlbums` 返回纯数组，返回文档里说也可以的 `{ albums, more }` 会报类型错误。
- 网易云用 id `0` 表示「没有这个歌手 / 专辑」，插件把它转成空串，免得应用生成打不开的链接。

## 来源与致谢

本项目是原版 [ypm-plugin-netease](https://github.com/limnea/ypm-plugin-netease) 的改进版，原作者为 [limnea](https://github.com/limnea)。原版的代码、文档、图标、测试与工具脚本均依 MIT 许可发布；本仓库保留了原版的版权与许可声明，v0.3.0 的修改与新增内容同样以 MIT 许可发布。

## 免责声明

- 本项目是个人学习和研究用途的非官方第三方插件，与网易公司没有任何关系。「网易云音乐」是网易公司的商标。
- 插件不提供、不存储任何音乐内容，所有数据都来自你自己的网易云账号能访问的内容。请支持正版，遵守网易云音乐的用户协议。
- 如果权利人认为本项目不妥，请提 issue，会及时处理。

## 协议

[MIT](LICENSE)。原版版权归 ypm-plugin-netease contributors 所有，v0.3.0 起的修改由 James-Zhang2 维护。
