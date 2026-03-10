/**
 * TaskPilot VS Code Extension
 * Main entry point — registers all commands and activates the sidebar.
 */

import * as vscode from 'vscode';
import { TaskPilotSidebarProvider } from './sidebar';

// Extension state
let sidebarProvider: TaskPilotSidebarProvider | undefined;
let mainPanel: vscode.WebviewPanel | undefined;

export function activate(context: vscode.ExtensionContext) {
  console.log('[TaskPilot] Extension activating...');

  // ── Register sidebar webview provider ──────────────────────────────────────
  sidebarProvider = new TaskPilotSidebarProvider(context);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      'taskpilotSidebar',
      sidebarProvider,
      { webviewOptions: { retainContextWhenHidden: true } }
    )
  );

  // ── Command: taskpilot.decompose ───────────────────────────────────────────
  // Opens the TaskPilot main panel (full webview)
  const decomposeCmd = vscode.commands.registerCommand('taskpilot.decompose', () => {
    openMainPanel(context);
    mainPanel?.webview.postMessage({ type: 'focusInput' });
  });

  // ── Command: taskpilot.openPanel ──────────────────────────────────────────
  // Opens (or reveals) the full TaskPilot webview panel
  const openPanelCmd = vscode.commands.registerCommand('taskpilot.openPanel', () => {
    openMainPanel(context);
  });

  // ── Command: taskpilot.decomposeSelection ─────────────────────────────────
  // Reads the selected text in the active editor and prefills the TaskPilot input
  const decomposeSelectionCmd = vscode.commands.registerCommand(
    'taskpilot.decomposeSelection',
    () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showWarningMessage('TaskPilot: 请先在编辑器中选中需求文本');
        return;
      }

      const selection = editor.selection;
      const selectedText = editor.document.getText(selection);

      if (!selectedText.trim()) {
        vscode.window.showWarningMessage('TaskPilot: 选中的内容为空');
        return;
      }

      openMainPanel(context);

      // Send selected text to the webview after a short delay to ensure panel is ready
      setTimeout(() => {
        mainPanel?.webview.postMessage({
          type: 'fillInput',
          text: selectedText,
          autoDecompose: false,
        });
      }, 300);
    }
  );

  context.subscriptions.push(decomposeCmd, openPanelCmd, decomposeSelectionCmd);

  console.log('[TaskPilot] Extension activated successfully');
}

export function deactivate() {
  mainPanel?.dispose();
  console.log('[TaskPilot] Extension deactivated');
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Opens the main TaskPilot webview panel (or reveals it if already open).
 */
function openMainPanel(context: vscode.ExtensionContext): void {
  if (mainPanel) {
    mainPanel.reveal(vscode.ViewColumn.One);
    return;
  }

  mainPanel = vscode.window.createWebviewPanel(
    'taskpilotMain',
    'TaskPilot',
    vscode.ViewColumn.One,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [
        vscode.Uri.joinPath(context.extensionUri, 'media'),
      ],
    }
  );

  mainPanel.webview.html = getMainPanelHtml(context, mainPanel.webview);

  // Handle messages coming from the webview
  mainPanel.webview.onDidReceiveMessage(
    (message) => handleWebviewMessage(message, mainPanel!.webview, context),
    undefined,
    context.subscriptions
  );

  mainPanel.onDidDispose(
    () => { mainPanel = undefined; },
    undefined,
    context.subscriptions
  );
}

/**
 * Handles messages sent from either the sidebar or main panel webview.
 * All LLM API calls are routed through the extension host (not the webview)
 * to keep API keys secure and avoid CORS issues.
 */
async function handleWebviewMessage(
  message: { type: string; [key: string]: unknown },
  webview: vscode.Webview,
  context: vscode.ExtensionContext
): Promise<void> {
  const config = vscode.workspace.getConfiguration('taskpilot');

  switch (message.type) {
    case 'callLLM': {
      // Route API call through extension host
      const apiBaseUrl = config.get<string>('apiBaseUrl', 'https://api.deepseek.com');
      const apiKey     = config.get<string>('apiKey', '');
      const model      = config.get<string>('model', 'deepseek-chat');

      if (!apiKey) {
        webview.postMessage({
          type: 'llmError',
          requestId: message.requestId,
          error: '请在设置中配置 TaskPilot API Key (taskpilot.apiKey)',
        });
        return;
      }

      try {
        const response = await fetch(`${apiBaseUrl}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages: message.messages,
            temperature: 0.7,
            max_tokens: 4096,
          }),
        });

        if (!response.ok) {
          const errText = await response.text();
          webview.postMessage({
            type: 'llmError',
            requestId: message.requestId,
            error: `HTTP ${response.status}: ${errText}`,
          });
          return;
        }

        const data = await response.json() as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = data.choices?.[0]?.message?.content ?? '';
        webview.postMessage({
          type: 'llmResult',
          requestId: message.requestId,
          content,
        });
      } catch (err) {
        webview.postMessage({
          type: 'llmError',
          requestId: message.requestId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      break;
    }

    case 'getConfig': {
      webview.postMessage({
        type: 'config',
        apiBaseUrl: config.get<string>('apiBaseUrl'),
        model:      config.get<string>('model'),
        hasApiKey:  !!(config.get<string>('apiKey')),
        depth:      config.get<string>('decompositionDepth'),
        teamMode:   config.get<boolean>('enableTeamMode'),
      });
      break;
    }

    case 'openSettings': {
      vscode.commands.executeCommand('workbench.action.openSettings', 'taskpilot');
      break;
    }

    case 'showInfo': {
      vscode.window.showInformationMessage(String(message.text ?? ''));
      break;
    }

    case 'showError': {
      vscode.window.showErrorMessage(String(message.text ?? ''));
      break;
    }

    case 'copyToClipboard': {
      await vscode.env.clipboard.writeText(String(message.text ?? ''));
      webview.postMessage({ type: 'clipboardOk', requestId: message.requestId });
      break;
    }
  }
}

/**
 * Returns the HTML for the main (full-tab) webview panel.
 * The actual UI is loaded from src/webview.html embedded as a string,
 * with all VS Code-specific nonce/CSP headers injected.
 */
function getMainPanelHtml(
  context: vscode.ExtensionContext,
  webview: vscode.Webview
): string {
  const nonce = getNonce();
  const cspSource = webview.cspSource;

  // In production, you'd load webview.html from disk using:
  //   const htmlPath = vscode.Uri.joinPath(context.extensionUri, 'src', 'webview.html');
  //   const html = fs.readFileSync(htmlPath.fsPath, 'utf8');
  // For the skeleton we return an inline bootstrap that loads the full UI.
  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="vscode">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none';
             style-src ${cspSource} 'unsafe-inline';
             script-src 'nonce-${nonce}';
             img-src ${cspSource} https: data:;
             connect-src https:;">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>TaskPilot</title>
  <style>
    /* Use VS Code's own theme variables */
    body {
      font-family: var(--vscode-font-family, sans-serif);
      font-size: var(--vscode-font-size, 13px);
      background: var(--vscode-editor-background);
      color: var(--vscode-editor-foreground);
      padding: 0; margin: 0;
    }
    .tp-panel { padding: 16px; max-width: 720px; margin: 0 auto; }
    .tp-title { font-size: 18px; font-weight: 700; margin-bottom: 4px; }
    .tp-subtitle { font-size: 12px; opacity: 0.6; margin-bottom: 16px; }
    textarea {
      width: 100%; min-height: 120px; resize: vertical;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 4px; padding: 10px; font-size: 13px;
      font-family: inherit; box-sizing: border-box;
    }
    textarea:focus { outline: 1px solid var(--vscode-focusBorder); }
    button.primary {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border: none; border-radius: 4px;
      padding: 8px 16px; font-size: 13px; cursor: pointer; margin-top: 8px;
    }
    button.primary:hover { background: var(--vscode-button-hoverBackground); }
    .output {
      margin-top: 16px; padding: 12px;
      background: var(--vscode-editor-inactiveSelectionBackground, rgba(255,255,255,0.05));
      border-radius: 4px; font-size: 12px; white-space: pre-wrap;
      min-height: 80px; display: none;
    }
    .output.visible { display: block; }
    .status { font-size: 11px; opacity: 0.6; margin-top: 6px; }
  </style>
</head>
<body>
  <div class="tp-panel">
    <div class="tp-title">🚀 TaskPilot</div>
    <div class="tp-subtitle">将复杂项目拆解为 AI 可执行任务</div>
    <textarea id="ideaInput" placeholder="输入你的项目需求...&#10;&#10;例：我要做一个跨境电商独立站，需要品牌设计、建站、AI客服、社媒运营全套方案"></textarea>
    <br>
    <button class="primary" onclick="decompose()">⚡ AI 拆解</button>
    <button class="primary" style="margin-left:8px;background:var(--vscode-button-secondaryBackground,#444);color:var(--vscode-button-secondaryForeground,#fff)" onclick="openSettings()">⚙ 设置</button>
    <div class="output" id="outputArea"></div>
    <div class="status" id="statusArea"></div>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    let requestCounter = 0;
    const pendingRequests = new Map();

    // Listen for messages from extension host
    window.addEventListener('message', event => {
      const msg = event.data;
      switch (msg.type) {
        case 'llmResult': {
          const cb = pendingRequests.get(msg.requestId);
          if (cb) { cb(null, msg.content); pendingRequests.delete(msg.requestId); }
          break;
        }
        case 'llmError': {
          const cb = pendingRequests.get(msg.requestId);
          if (cb) { cb(msg.error, null); pendingRequests.delete(msg.requestId); }
          break;
        }
        case 'fillInput': {
          document.getElementById('ideaInput').value = msg.text || '';
          if (msg.autoDecompose) decompose();
          break;
        }
        case 'focusInput': {
          document.getElementById('ideaInput').focus();
          break;
        }
        case 'config': {
          setStatus('已配置模型: ' + (msg.model || '') + (msg.hasApiKey ? ' · API Key ✓' : ' · ⚠ 未设置 API Key'));
          break;
        }
      }
    });

    function callLLM(messages) {
      return new Promise((resolve, reject) => {
        const requestId = ++requestCounter;
        pendingRequests.set(requestId, (err, content) => {
          if (err) reject(new Error(err));
          else resolve(content);
        });
        vscode.postMessage({ type: 'callLLM', requestId, messages });
      });
    }

    function openSettings() {
      vscode.postMessage({ type: 'openSettings' });
    }

    function setStatus(text) {
      document.getElementById('statusArea').textContent = text;
    }

    async function decompose() {
      const idea = document.getElementById('ideaInput').value.trim();
      if (!idea) { setStatus('请输入项目需求'); return; }

      const outputEl = document.getElementById('outputArea');
      outputEl.textContent = '🧠 AI 正在分析...';
      outputEl.classList.add('visible');
      setStatus('');

      const systemPrompt = \`你是一个专业的项目管理专家，擅长将复杂项目拆解为清晰的任务列表。
请将用户的项目需求拆解为具体可执行的任务清单，每个任务需要包含：
1. 任务名称（简洁明确）
2. 任务描述（具体说明要做什么）
3. 推荐工具/Agent
4. 估计工时

用 Markdown 格式输出，每个任务用 ## 标题。\`;

      try {
        const content = await callLLM([
          { role: 'system', content: systemPrompt },
          { role: 'user', content: idea }
        ]);
        outputEl.textContent = content;
        setStatus('✓ 拆解完成');
      } catch (err) {
        outputEl.textContent = '错误：' + err.message;
        setStatus('请在设置中配置 API Key');
      }
    }

    // Request config on load
    vscode.postMessage({ type: 'getConfig' });
  </script>
</body>
</html>`;
}

function getNonce(): string {
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from({ length: 32 }, () =>
    possible[Math.floor(Math.random() * possible.length)]
  ).join('');
}
