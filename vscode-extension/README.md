# TaskPilot — AI Task Decomposer for VS Code

> 将复杂项目拆解为 AI 可执行任务，直接在 VS Code 中完成。

[![Version](https://img.shields.io/visual-studio-marketplace/v/taskpilot.taskpilot)](https://marketplace.visualstudio.com/items?itemName=taskpilot.taskpilot)
[![Downloads](https://img.shields.io/visual-studio-marketplace/d/taskpilot.taskpilot)](https://marketplace.visualstudio.com/items?itemName=taskpilot.taskpilot)
[![License](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

---

## 功能概览

TaskPilot 是一款 VS Code 插件，帮助你把模糊的项目想法拆解为清晰、可立即派发给 AI Agent 的任务清单。

| 功能 | 说明 |
|------|------|
| **侧边栏拆解器** | 在 Activity Bar 中常驻，随时输入需求、一键拆解 |
| **完整面板** | 打开独立 Webview 面板，支持流式输出和完整任务树 |
| **选中文本拆解** | 右键菜单选中代码注释/需求文档，直接拆解 |
| **LLM 代理** | 所有 API 调用经由扩展宿主，API Key 安全保存在 VS Code 设置中 |
| **多模型支持** | 支持 DeepSeek / OpenAI / Claude (via proxy) / 本地 Ollama 等 |

---

## 截图

> _Screenshots placeholder — add actual screenshots after building_

```
┌──────────────────────────────────────────┐
│  🚀 TaskPilot              AI 任务拆解器  │
├──────────────────────────────────────────┤
│  项目需求                                 │
│  ┌────────────────────────────────────┐   │
│  │ 我要做一个跨境电商独立站...         │   │
│  └────────────────────────────────────┘   │
│  [详细拆解 ▼]  [⚡ AI 拆解]  [清空]        │
├──────────────────────────────────────────┤
│  任务清单  (8)                             │
│  ■ 品牌视觉设计        🤖 Midjourney  3h  │
│  ■ Shopify 建站        🤖 Cursor      8h  │
│  ■ AI 智能客服部署     🤖 Dify        4h  │
│  ■ 社媒矩阵搭建        🤖 ChatGPT     6h  │
│  ...                                      │
└──────────────────────────────────────────┘
```

---

## 安装

### 方法一：从 VS Code 扩展市场安装

1. 打开 VS Code
2. 按 `Ctrl+Shift+X` / `Cmd+Shift+X` 打开扩展面板
3. 搜索 **"TaskPilot"**
4. 点击 **安装**

### 方法二：从 VSIX 安装

```bash
# 下载最新 .vsix 文件
code --install-extension taskpilot-0.1.0.vsix
```

### 方法三：从源码构建

```bash
git clone https://github.com/taskpilot/vscode-extension
cd vscode-extension
npm install
npm run compile
# 在 VS Code 中按 F5 启动扩展开发宿主
```

---

## 配置

在 VS Code 设置中（`Ctrl+,` → 搜索 "taskpilot"）配置以下项：

| 配置项 | 类型 | 默认值 | 说明 |
|--------|------|--------|------|
| `taskpilot.apiBaseUrl` | string | `https://api.deepseek.com` | LLM API Base URL（OpenAI 兼容格式） |
| `taskpilot.apiKey` | string | `""` | API Key（安全存储，不会泄露到 Webview） |
| `taskpilot.model` | string | `deepseek-chat` | 使用的模型名称 |
| `taskpilot.decompositionDepth` | enum | `detailed` | 默认拆解深度：`simple` / `detailed` / `deep` |
| `taskpilot.enableTeamMode` | boolean | `false` | 启用团队协作功能 |

### 支持的 LLM 服务

```jsonc
// DeepSeek（推荐，性价比高）
"taskpilot.apiBaseUrl": "https://api.deepseek.com",
"taskpilot.model": "deepseek-chat",

// OpenAI
"taskpilot.apiBaseUrl": "https://api.openai.com",
"taskpilot.model": "gpt-4o",

// 本地 Ollama
"taskpilot.apiBaseUrl": "http://localhost:11434",
"taskpilot.model": "llama3.1",

// LM Studio
"taskpilot.apiBaseUrl": "http://localhost:1234",
"taskpilot.model": "local-model"
```

---

## 使用指南

### 基础用法：侧边栏

1. 点击 Activity Bar 中的 **TaskPilot 图标（✓）**
2. 在文本框中输入项目需求
3. 选择拆解深度（快速 / 详细 / 深度）
4. 点击 **⚡ AI 拆解**
5. 点击任意任务卡片，即可将该任务的 Prompt 复制到剪贴板

### 命令面板

| 命令 | 快捷键 | 说明 |
|------|--------|------|
| `TaskPilot: 拆解任务` | `Ctrl+Shift+T` | 打开 TaskPilot 面板并聚焦输入框 |
| `TaskPilot: 打开面板` | — | 打开完整 Webview 面板 |
| `TaskPilot: 拆解选中内容` | `Ctrl+Shift+D` | 将编辑器选中文本填入 TaskPilot 并拆解 |

### 右键菜单

在编辑器中选中任意文本 → 右键 → **TaskPilot: 拆解选中内容**

---

## 路线图

- [x] v0.1 — 基础侧边栏 + 主面板 + 选中文本拆解
- [ ] v0.2 — 流式输出支持（Streaming SSE）
- [ ] v0.3 — 保存任务到工作区文件 (`.taskpilot/tasks.json`)
- [ ] v0.4 — 工作区分析（读取 package.json / README 自动丰富上下文）
- [ ] v0.5 — 团队模式（与 TaskPilot Web 同步任务状态）
- [ ] v1.0 — 完整 Kanban 视图、任务状态跟踪、Git commit 关联

---

## 问题反馈

- GitHub Issues: https://github.com/taskpilot/vscode-extension/issues
- 邮件：cyxhappy9858@163.com

---

## 许可证

MIT © TaskPilot Team
