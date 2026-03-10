# 贡献指南

感谢你对 TaskPilot 的关注！以下是参与贡献的方式。

## 提交 Issue

- 描述你遇到的问题或功能建议
- 附上操作系统、Electron 版本等环境信息
- 如果是 Bug，请附上复现步骤

## 提交 Pull Request

1. Fork 本仓库
2. 创建你的功能分支 (`git checkout -b feature/amazing-feature`)
3. 提交修改 (`git commit -m 'Add amazing feature'`)
4. 推送到分支 (`git push origin feature/amazing-feature`)
5. 创建 Pull Request

## 代码规范

- 使用 2 空格缩进
- 注释使用中文
- 变量命名使用 camelCase
- CSS 类名使用 BEM 或 kebab-case

## 开发环境

```bash
node >= 18
npm >= 9
```

## 项目结构

```
taskpilot/
├── main.js           # Electron 主进程
├── preload.js        # IPC 桥接
├── src/
│   ├── index.html    # 主界面
│   ├── style.css     # 样式
│   └── app.js        # 应用逻辑
├── package.json
├── LICENSE           # AGPL-3.0
└── README.md
```
