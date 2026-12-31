# HarmonyOS EhViewer / 鸿蒙 EhViewer

HarmonyOS EhViewer 是一个面向 HarmonyOS 7 及以上系统的 E-Hentai 浏览器，使用 ArkTS、ArkUI 原生开发，遵循鸿蒙设计规范，界面优雅，适配多种设备和屏幕比例。

未签名HAP安装包获取：[Releases](https://github.com/MinamiJogen/HarmonyOS-EhViewer/releases)

> 项目完全免费，仅供学习交流使用，不提供任何 VPN、代理、网络加速、绕过访问限制或类似服务，请在遵守所在地法律法规与目标站点规则的前提下使用。有问题欢迎在 [Issues](../../issues) 留言。

关键词：HarmonyOS EhViewer、鸿蒙 EhViewer、EhViewer on HamonyOS

## 功能

### 特色功能
- 遵循鸿蒙设计规范的优雅界面和动效
- 在折叠屏展开或平板宽屏下，独特的 UI 适配
- 本地大模型翻译和嵌字！现已支持 PLaMo 3 Translate 0.8B 和混元 HY-MT1.5-1.8B
- Grok 画廊精翻 Beta！完整的上下文 / 作者信息 / 作品信息，翻译更一致，更准确🤩（需自备 Grok API Key）

### 完备的基础功能
- E-Hentai 插画、漫画等资源浏览
- Web 登录与 Cookie 登录
- 后台下载 / 文件导入导出
- 精美且功能完备的阅读器
- 收藏、本地收藏、搜索历史和快捷搜索
- 标签翻译、标签搜索与关键词联想
- 阅读进度记录、继续阅读和重新阅读入口
- App 锁定、面容/指纹/锁屏密码验证与后台预览保护
- 留言 / 点赞 / 拉黑等互动功能
- 基本功能对齐安卓 EhViewer 🎉

## 界面展示


### 手机竖屏

<p align="center">
  <img src="docs/screenshots/single-search-waterfall.jpg" alt="手机竖屏搜索结果瀑布流" width="15%">
  <img src="docs/screenshots/single-detail.jpg" alt="手机竖屏画廊详情" width="15%">
  <img src="docs/screenshots/single-reader.jpg" alt="连续条漫与阅读控制面板" width="15%">
  <img src="docs/screenshots/single-translation-before.jpg" alt="本地翻译前的日文原图" width="15%">
  <img src="docs/screenshots/single-translation-after.jpg" alt="同一页经本地翻译和中文嵌字后的效果" width="15%">
  <img src="docs/screenshots/single-grok-beta.jpg" alt="Grok 画廊精翻 Beta 提示窗口" width="15%">
</p>

<p align="center">
  <sub>搜索瀑布流 · 画廊详情 · 连续条漫 · 日文原图 · 本地翻译效果 · Grok 精翻 Beta</sub>
</p>

### 双折叠屏

<p align="center">
  <img src="docs/screenshots/dual-search-waterfall.jpg" alt="双折叠屏搜索结果瀑布流" width="30%">
  <img src="docs/screenshots/dual-detail.jpg" alt="双折叠屏并排显示搜索结果与画廊详情" width="30%">
  <img src="docs/screenshots/dual-reader.jpg" alt="双折叠屏双页阅读" width="30%">
</p>

<p align="center">
  <sub>搜索瀑布流 · 列表与详情双栏浏览 · 双页阅读</sub>
</p>

### 三折叠屏 / 平板

<p align="center">
  <img src="docs/screenshots/wide-search-waterfall.jpg" alt="宽屏搜索结果瀑布流" width="30%">
  <img src="docs/screenshots/wide-detail.jpg" alt="宽屏同时显示搜索结果、画廊详情与预览" width="30%">
  <img src="docs/screenshots/wide-reader.jpg" alt="三折叠屏和平板双页阅读与沉浸光感控制面板" width="30%">
</p>

<p align="center">
  <sub>宽屏瀑布流 · 列表、详情与预览三栏浏览 · 双页阅读</sub>
</p>

### 下载与文件管理

<p align="center">
  <img src="docs/screenshots/single-download-active.jpg" alt="手机竖屏下载任务与进度控制" width="15%">
  <img src="docs/screenshots/single-background-download.jpg" alt="手机竖屏后台下载通知" width="15%">
  <img src="docs/screenshots/single-download-completed.jpg" alt="手机竖屏已下载画廊与文件管理入口" width="15%">
  <img src="docs/screenshots/wide-system-file-manager.jpg" alt="系统文件管理中浏览已下载的画廊图片" width="45.84%">
</p>

<p align="center">
  <sub>下载进度 · 后台下载通知 · 已下载画廊 · 系统文件管理</sub>
</p>


## 更新记录

### 1.2.0 (2026-12-31) 新年重磅更新 🎉 功能基本对齐

#### 功能更新
> 该版本新增功能多，部分功能开发者并不常用，可能存在测试疏漏或者设计不合理的问题，欢迎大家在 issue 进行反馈！

- 新增**本地漫画翻译**，支持自动嵌字和补译。现已支持 PLaMo 3 Translate 0.8B 和混元 HY-MT1.5-1.8B。
- **Grok 画廊精翻 Beta**，完整的上下文 / 作者信息 / 作品信息，翻译更一致，更准确！
- 阅读器新增**双页阅读和连续条漫**，支持自定义预设、按书记忆、拖动进度条预览缩略图，以及单页收藏、书签和备注。可用键盘、鼠标滚轮和手柄翻页。
- 新增自动裁边和图像增强，可调节亮度、对比度、曝光和锐化。
- 部分设备支持超分辨率和 SDR 转 HDR。
- **离线书架**支持续读、自动连读、搜索、分组、标签和批量管理。可修复缺页、检查画廊新版，更新时保留旧版并复用同画质的相同页面。
- 支持导入 ZIP、CBZ 和图片文件夹，导出 CBZ。新增 JSON 备份与恢复、部分 Android EhViewer 数据库导入和 Wi-Fi 直连迁移。
- 折叠屏与平板新增**可调宽度的双栏和三栏布局**。支持独立阅读窗口和跨设备在线阅读接续。
- 完善以图搜图，支持拖入图片和搜索相似封面。可在应用内发表、编辑自己的评论，在瀑布流查看收藏、下载和阅读进度。
- 长按桌面图标可直达搜索、下载、收藏和历史，支持从其他应用接收画廊链接。

> Grok 精翻需上传图片并使用自备的 API Key，费用由 Grok 另行收取。

#### 优化与修复

- 私密浏览时暂停保存搜索记录、浏览历史和阅读进度。下载通知默认隐藏画廊名称和错误详情。
- 浏览历史、本地收藏、书签和快捷搜索的列表上限分别提高至 10,000 条。
- 优化沉浸光感、深色模式和页面转场，修复原图阅读误用压缩图缓存、快速切换搜索时旧结果覆盖新结果等问题。


### 1.1.3 (2026-12-29)

#### 功能更新

- 阅读器新增图片缩放功能，支持双指缩放、双击放大或还原，放大后可拖动查看细节。
- 折叠屏展开或使用平板时，支持双指缩放瀑布流，调整每行显示的列数。
- 高级筛选设置会自动保存，重启应用后仍然保留。

#### 问题修复

- 修复阅读器翻页时，已加载的图片偶尔会重新加载的问题。
- 修复画廊详情和“全部预览”中预览图挤在左侧、横竖图高度不一致及末行图片过大的问题。
- 修复底部导航栏遮挡瀑布流、大屏下“我的”页面背景未铺满、高级筛选模糊效果异常等界面问题。

### 1.1.2 (2026-12-01)

- 修复添加下载后偶发需要手动开始、重新进入“下载中”后任务细节误报中断的问题。
- 已下载画廊直接使用本地页图作为封面，第一页缺失或损坏时会尝试后续页。
- 新增 GitHub 版本检查，首页可查看更新说明、前往更新或忽略当前版本。“我的”页面支持手动检查更新。
- 标签翻译优先从 EhTagTranslation/Database 更新，离线时使用缓存或内置词库，同一英文标签可保留多个中文译名。
- 优化详情页进入“全部预览”的加载和过渡动画，调整首条评论的位置，收藏夹选择器改用主题色。
- 搜索历史和标签联想、评分、Torrent 和 Archive / H@H 面板改用沉浸光感组件，修复阅读器顶部按钮的异常阴影。

### 1.1.0 (2026-10-08)

- 适配HarmonyOS 7 (API 26)全新沉浸光感外观，UI更精致，动画更流畅。
- 新增原图下载功能，点击下载后可选择下载原图或压缩图。
- 新增外部访问已下载画廊的功能，可在系统“文件管理“中访问已下载的画廊，直接查看/分享图片，更便捷。

### 1.0.7 (2026-09-09)

- 修复搜索联想偶发不弹出、需要再次点击搜索框的问题。
- 修复屏蔽规则启停及刷新生效问题，无需重启应用。
- 使用鸿蒙原生组件重排设置、我的、书签、标签及屏蔽管理等页面。
- 优化下载中页面的分组列表、进度展示和暂停、继续、重试操作。

### 1.0.6 (2026-07-01)

- 排行榜支持更多分类的连续加载，画廊类排行榜使用瀑布流展示并标注排名。
- 优化排行榜顶部筛选区、加载态和空状态位置，避免被标题栏遮挡。
- 关注页改为登录后使用，新增关注 Tag 管理半模态弹窗，支持联想添加、本次添加、本次删除和恢复。
- 修复关注页空内容、已关注标签读取、以及 `/watched` 页面需要网页会话 `sk` 状态时无法解析内容的问题。
- 优化折叠屏比例切换时排行榜画廊瀑布流的布局稳定性。
- 移除搜索页高级筛选弹窗底部的生成网址显示。

### 1.0.5 (2026-06-30)

- 更新下载页为“已下载 / 下载中”双页签，已下载支持瀑布流展示，下载中保留任务列表和进度控制。
- 修复下载状态恢复、进度条、暂停任务统计、通知更新和通知点击回到下载中页面的问题。
- 优化未登录和游客模式：收藏页、详情页默认只使用本地收藏，云端收藏夹登录后才显示。
- 修复登录提醒关闭行为，点击游客模式或弹窗外部不再刷新回首页，里站未登录时自动切回外站。
- 优化下载历史加载态、本地账号缓存保留、瀑布流弹性滚动和登录弹窗图标显示。
- 移除正式界面的模拟器调试代理入口，保留系统代理能力。

### 1.0.3 (2026-06-24)

- 新增“我的 - 设置 - 隐私保护”，支持锁定 App，进入前台时使用面容、指纹或锁屏密码验证，默认关闭。
- 新增后台预览隐私保护开关，默认开启。
- 详情页会根据阅读器退出时页码显示“继续阅读”和“从 xx 页”，并提供重新阅读入口。
- 整理 ArkTS 文件结构，拆分隐私、设置解析、阅读进度和通用工具模块。

### 1.0.1 (2026-06-22)

- 修复搜索联想和历史记录浮层位置异常、滚动后不可见或遮挡底部导航的问题。
- 修复搜索页刚打开、从详情页返回瀑布流时联想/历史框误自动弹出的问题。
- 修复点击联想或历史记录后继续输入，需要再次点击搜索框才会出现下一轮联想的问题。
- 修复从详情页返回瀑布流时回到顶部，而不是恢复到原位置的问题。
- 修复详情页点击标签进入搜索后，标签格式与联想标签不一致、高级筛选项不生效的问题。
- 优化瀑布流分页加载和底部导航区域的滚动留白表现。

## 安装与构建

可以在 [Releases](../../releases) 页面直接下载安装包，并使用 [HoKit](https://github.com/yabi-zzh/HoKit) 进行安装。

也可以从源码自行构建。本项目使用 HarmonyOS / DevEco Studio 工程结构，需要安装 HarmonyOS 26.0.0（API 26）或更高版本 SDK。目标 API 与最低兼容 API 均为 26，应用启用系统沉浸光感材质。

```sh
hvigor assembleHap --mode module -p module=entry@default -p product=default -p buildMode=release -p properties.enableSignTask=false --no-daemon
python3 tests/check-release-hap.py
```

发布前请确认检查脚本通过。脚本会核对版本、Release 模式和未签名包结构，检查源码映射、本机路径与测试代码标记，并打印文件的 SHA-256。

未签名 HAP 的默认输出位置

```text
entry/build/default/outputs/default/entry-default-unsigned.hap
```

公开仓库不包含签名配置、证书、密钥或本地构建凭据。自行安装时，请使用自己的 HarmonyOS 签名材料。

## 声明

- 本项目不是 E-Hentai、ExHentai 或 EhViewer 官方项目。
- 本项目不托管、不分发、不代理任何 E-Hentai / ExHentai 内容。
- 本项目不内置、不提供、不推荐任何 VPN 或代理服务。
- 使用者应自行确认所在地法律法规、目标站点规则及账号使用风险。

## 致谢

本项目的灵感来自 [seven332/EhViewer](https://github.com/seven332/EhViewer)，并参考了 [xiaojieonly/Ehviewer_CN_SXJ](https://github.com/xiaojieonly/Ehviewer_CN_SXJ) 的功能形态与使用体验。

标签翻译与关键词联想从 [EhTagTranslation/Database 的 release 分支](https://github.com/EhTagTranslation/Database/tree/release) 更新。无法访问上游时，优先使用最近一次成功更新的本地缓存。随包词库合并了 [xiaojieonly/EhTagTranslation](https://github.com/xiaojieonly/EhTagTranslation) 与 [Mapaler/EhViewer](https://github.com/Mapaler/EhViewer) 的译文，去除相同标签和译名的重复组合，保留同一标签的不同译名。

感谢上述项目及其贡献者对 E-Hentai 浏览器生态的长期维护。

## 许可

本项目源码采用 [Apache License 2.0](LICENSE) 开源。

内置标签翻译数据 `entry/src/main/resources/rawfile/tag-translations-zh-rCN` 及其在线更新数据遵循其上游数据源声明的 [CC-BY-NC-SA-3.0](https://creativecommons.org/licenses/by-nc-sa/3.0/) 协议；相关数据仅可在该协议允许的范围内使用。
