# Folio

Folio 是一个在本机运行的写作工作台：写 LaTeX 论文、记 Markdown 笔记、读 PDF 文献，都在同一个窗口里完成。

## 能做什么

- **LaTeX 写作**：源码与 PDF 并排，SyncTeX 双向定位；输入时公式、图片、TikZ、表格会浮出预览；编译的中间文件统一放进 `.latex_cache/`。
- **Markdown 笔记**：左边写、右边看；`[[双链]]`、反向链接和笔记库，类似 Obsidian 的用法。
- **PDF 阅读**：独立的文献阅读器，支持搜索、目录、高亮和批注。读文献不影响编译后的预览。
- **插入与整理**：图片、表格、代码块和伪代码都用弹窗插入；一键整理缩进、空行和章节分隔，并保护公式与代码。
- **项目与版本**：本地快照随时可回看和恢复；Git 面板查看改动并提交。
- **Overleaf**：免费账号也能用，可以实时直连云端项目，也可以下载为离线副本。
- **AI**：Ask 和 Agent。用哪些上下文、改不改文稿由你决定；Agent 调用本机的 Codex 或 Claude Code。
- **两种外观**：Claude（暖纸色，默认）和 Apple（macOS 原生风格，跟随系统强调色），各有日间和夜间模式。

## 安装

```bash
npm install
npm run app:mac
```

这条命令会构建、签名，并把 `Folio.app` 装进「应用程序」。重新安装前请先退出正在运行的 Folio。

编译文档需要本机 TeX 发行版（如 [MacTeX](https://tug.org/mactex/)）。Folio 会自动查找 `/Library/TeX/texbin`，也可以在「设置 → 宏包与 TeX 环境」里指定路径。

## 开发

技术栈：Electron、Monaco Editor、Vite、PDF.js，加上系统自带的 TeX 工具链。

```bash
npm start      # 构建并以开发模式运行
npm test       # 单元测试
```

开发模式的设置保存在 `~/Library/Application Support/Folio-dev`，和安装版的 `Folio` 文件夹互不影响。

## 许可

MIT License，见 [LICENSE](LICENSE)。依赖的许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
