# Folio

Folio 是一个在本机运行的写作工作台：写 LaTeX 论文、记 Markdown 笔记、读 PDF 文献，都在同一个窗口里完成。当前版本 1.0.3，支持 macOS 和 Windows。

## 项目介绍

写论文时，真正打断思路的往往是小事：切到另一个窗口看 PDF、为一条交叉引用翻遍文件、等编译结束才发现公式少了一个括号、把文献笔记和正文放在两个软件里。Folio 把这些事放回编辑器里，让人尽量停留在写作本身。

几条做法贯穿整个项目：

- **本地优先。** 文档就是你磁盘上的文件夹，编译用你自己的 TeX 发行版，不需要账号，断网也能写。AI 和 Overleaf 同步由你主动开启才会联网；检查更新只从 GitHub 读取版本信息，可以在设置里关掉。
- **源码和结果并排。** 左边写源码，右边看 PDF，两边用 SyncTeX 互相定位；输入时公式、图片、表格会就地浮出预览，不必等整篇编译。
- **写作和阅读在一起。** LaTeX 项目、Markdown 笔记和 PDF 文献共用一个窗口；笔记和正文引用的是同一份 `.bib` 文献库。
- **AI 可控。** AI 能用哪些上下文、改动是否写进文稿，都要经过你确认；它不会在后台悄悄改文件。
- **外观有个性。** 三套主题各有配色、特效和开场动画，而不是同一套界面换个颜色。

## 能做什么

### LaTeX 写作

- 源码与 PDF 并排，SyncTeX 双向定位；编译的中间文件统一放进 `.latex_cache/`，项目目录保持干净。
- 输入时公式、图片、TikZ、表格浮出预览；编辑区拖窄时长行自动换行（Alt+Z 切换）。
- 支持 `% !TeX program = xelatex` 和 `% !TeX root = ../main.tex`：在章节文件里也能直接编译整篇文档。
- **轻量编译**：自动编译只跑一遍引擎、不跑文献，编号沿用上次完整编译；可选草稿图片，图多的文档更快。点「编译」仍是完整编译。
- **跳转与导航**：⌘/Ctrl+点击 `\ref`、`\cite`、`\input`、`\usepackage` 跳到标签、文献条目、文件或宏包文档；`\begin`/`\end` 改一个另一个跟着改；书签按项目保存，跟着内容移动。
- **章节结构**：整节连同子节升降级（按文档类判断有没有 `\chapter`）；在大纲里拖动章节重新排序。
- **报错看得懂**：编译错误和警告附中文解释，缺宏包、命令拼错、正文里的 &、中文用错引擎等常见问题一键修复。
- **引用检查**：`\ref`、`\cite` 指向不存在的键、重复的 `\label`、没人引用的标签都会标出来；F2 可在整个项目里重命名标签。
- **语法与拼写检查**：基于 LTeX+（LanguageTool），支持一键采纳建议、加入词典、关闭规则。中文段落不检查。
- **修订模式**：记录改动并写成 `changes` 宏包的 `\added`、`\deleted`、`\replaced` 标记，之后逐条或一次性接受、拒绝；也能加批注。
- **表格编辑**：插入、删除、移动列，加行，对齐 `&`；支持 tabular、tabularx、longtable、tblr 和 amsmath 矩阵。
- **可视化模式**：光标不在的行把 `\alpha` 显示成 α、`\textbf{x}` 显示成粗体、`\section{…}` 显示成标题；光标所在行仍是源码，文件本身不变。
- **数学片段**：在公式里输入 `//` 得到 `\frac{}{}`，`@a` 得到 `\alpha`，`x2` 得到 `x_2`，用法类似 Obsidian 的 LaTeX Suite。
- **手写识别**：在画板上画出符号，找到对应的 LaTeX 命令，完全离线。
- **数学符号与矩阵**：左侧「数学符号」面板按分类列出、可筛选；矩阵向导设好行列、括号和填充方式，实时预览后插入，Tab 逐格填写。
- **字数统计**：只算读者读到的正文，汉字按字、英文按词，公式、图、表单独计数，并按章节列出。
- **PDF 放大镜**：在 PDF 上按住 ⌥/Alt，鼠标处放大查看细节。
- **交换图**：内置 [quiver](https://github.com/varkor/quiver)，画好后插入 tikz-cd 代码，之后还能重新打开编辑。
- **插入与整理**：图片、表格、代码块和伪代码都用弹窗插入；一键整理缩进、空行和章节分隔，并保护公式与代码。

### 笔记与阅读

- **Markdown 笔记**：左边写、右边看；`[[双链]]`、反向链接和笔记库，类似 Obsidian 的用法。
- **笔记里的引用**：用 Pandoc 写法 `[@key]`、`[@a; @b]`、`[@key, p. 12]` 引用项目的 `.bib`，按 GB/T 7714—2015 顺序编码制编号，并在文末生成参考文献表。
- **笔记导出**：一篇笔记导出成 PDF（与阅读视图一致，带页码和书签）或 Word（公式可编辑）。
- **PDF 阅读**：独立的文献阅读器，支持搜索、目录、高亮和批注；读文献不影响编译后的预览。
- **文件树**：默认隐藏 `.aux`、`.log` 等编译残留和打不开的文件，需要时可以显示全部。

### 项目、协作与 AI

- **项目与版本**：本地快照随时可回看和恢复；Git 面板查看改动并提交。
- **Overleaf**：免费账号也能用，可以实时直连云端项目，也可以下载为离线副本。
- **导出 Word**：左侧「导出」面板通过 pandoc 生成 `.docx`，编号、交叉引用和参考文献与编译出的 PDF 一致，公式在 Word 里可以继续编辑。
- **更新**：在「设置 → 关于」检查、下载并安装新版本，安装包按 GitHub 记录的 SHA-256 核对后才会安装。
- **AI**：Ask 和 Agent。用哪些上下文、改不改文稿由你决定；Agent 调用本机的 Codex 或 Claude Code。

### 外观

三套主题，各有日间和夜间模式：

- **Claude**（默认）：暖纸色背景，适合长时间阅读和写作。
- **Apple**：macOS 原生风格，跟随系统强调色；鼠标划过控件时有柔和的光晕。
- **Gemini**：Google 产品色，语法高亮在明暗背景上都保持足够对比度。

每套主题有自己的特效和开场动画：Apple 是玻璃高光，Gemini 是流动的渐变光，Claude 是暖光与纸纹；编译时 PDF 四周会亮起对应的光。不喜欢动效可以在「设置 → 外观与主题」里改成「柔和」或「关闭特效」。

## 安装

### macOS

```bash
npm install
npm run app:mac
```

这条命令会构建、签名，并把 `Folio.app` 装进「应用程序」。重新安装前请先退出正在运行的 Folio。

本地构建没有正式签名，每次重装后第一次启动，系统可能会问 Folio 能否访问钥匙串里的 "Folio Safe Storage"（用来加密保存 AI 密钥），选「始终允许」即可。

### Windows

运行安装包 `Folio-Setup-1.0.3.exe`：

- 安装包没有签名，SmartScreen 会提示「Windows 已保护你的电脑」，点「更多信息 → 仍要运行」。
- 程序装在 Program Files，为所有用户安装，会请求管理员权限。
- 已经装了旧版本时，直接运行新安装包即可覆盖升级；设置和最近项目保存在 `%APPDATA%\Folio`，升级不会丢失。
- 请通过安装包安装，不要单独复制 `Folio.exe` 运行：它离开安装目录里的其他文件就无法启动。

在 Mac 上构建 Windows 安装包：

```bash
npm run dist:win
```

安装包输出到 `release/`。

### TeX 发行版

编译文档需要本机 TeX 发行版：macOS 用 [MacTeX](https://tug.org/mactex/)，Windows 用 [TeX Live](https://tug.org/texlive/) 或 [MiKTeX](https://miktex.org/)。Folio 会自动查找常见安装位置，也可以在「设置 → 宏包与 TeX 环境」里指定路径。中文文档建议用 XeLaTeX 编译。

### 语法检查（可选）

语法检查需要 [LTeX+](https://github.com/ltex-plus/ltex-ls-plus)。下载对应平台、自带 Java 的 `ltex-ls-plus` 发布包，解压到 Folio 数据目录下的 `tools` 文件夹，文件夹名形如 `ltex-ls-plus-18.5.1`：

- macOS：`~/Library/Application Support/Folio/tools`
- Windows：`%APPDATA%\Folio\tools`

在「设置 → 编辑器与交互 → 英文语法与拼写（LTeX+）」里可以看到是否识别成功。

## 使用说明

详细用法见 [用户指南](docs/USER-GUIDE.md) 和 [文件、PDF 与外部工具工作流](docs/file-workflow.md)。

## 开发

技术栈：Electron、Monaco Editor、Vite、PDF.js，加上系统自带的 TeX 工具链。

```bash
npm start      # 构建并以开发模式运行
npm test       # 单元测试
```

开发模式的设置保存在 `~/Library/Application Support/Folio-dev`，和安装版的 `Folio` 文件夹互不影响。

## 许可

MIT License，见 [LICENSE](LICENSE)。Folio 由 TeXora（MIT）发展而来，原作者的版权声明保留在 LICENSE 中。依赖和内置组件的许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
