/**
 * TaskPilot VS Code Extension
 * Sidebar Webview Provider — renders TaskPilot UI in the activity bar sidebar.
 */

import * as vscode from 'vscode';

export class TaskPilotSidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'taskpilotSidebar';

  private _view?: vscode.WebviewView;

  constructor(private readonly _context: vscode.ExtensionContext) {}

  /**
   * Called by VS Code when the view becomes visible.
   */
  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void | Thenable<void> {
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this._context.extensionUri, 'media'),
      ],
    };

    webviewView.webview.html = this._getHtml(webviewView.webview);

    // Route messages from the sidebar webview
    webviewView.webview.onDidReceiveMessage(
      async (message) => this._handleMessage(message, webviewView.webview),
      undefined,
      this._context.subscriptions
    );

    // Notify the webview when the extension config changes
    vscode.workspace.onDidChangeConfiguration(
      (e) => {
        if (e.affectsConfiguration('taskpilot')) {
          this._sendConfig(webviewView.webview);
        }
      },
      undefined,
      this._context.subscriptions
    );
  }

  /**
   * Post a message to the sidebar webview (callable from extension.ts).
   */
  public postMessage(message: unknown): void {
    this._view?.webview.postMessage(message);
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  private async _handleMessage(
    message: { type: string; [key: string]: unknown },
    webview: vscode.Webview
  ): Promise<void> {
    const config = vscode.workspace.getConfiguration('taskpilot');

    switch (message.type) {
      case 'callLLM': {
        const apiBaseUrl = config.get<string>('apiBaseUrl', 'https://api.deepseek.com');
        const apiKey     = config.get<string>('apiKey', '');
        const model      = config.get<string>('model', 'deepseek-chat');

        if (!apiKey) {
          webview.postMessage({
            type: 'llmError',
            requestId: message.requestId,
            error: '请先在设置中填写 API Key (taskpilot.apiKey)',
          });
          return;
        }

        try {
          const res = await fetch(`${apiBaseUrl}/v1/chat/completions`, {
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

          if (!res.ok) {
            const text = await res.text();
            webview.postMessage({
              type: 'llmError',
              requestId: message.requestId,
              error: `HTTP ${res.status}: ${text}`,
            });
            return;
          }

          const data = await res.json() as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          webview.postMessage({
            type: 'llmResult',
            requestId: message.requestId,
            content: data.choices?.[0]?.message?.content ?? '',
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
        this._sendConfig(webview);
        break;
      }

      case 'openSettings': {
        vscode.commands.executeCommand('workbench.action.openSettings', 'taskpilot');
        break;
      }

      case 'openMainPanel': {
        vscode.commands.executeCommand('taskpilot.openPanel');
        break;
      }

      case 'copyToClipboard': {
        await vscode.env.clipboard.writeText(String(message.text ?? ''));
        webview.postMessage({ type: 'clipboardOk', requestId: message.requestId });
        break;
      }
    }
  }

  private _sendConfig(webview: vscode.Webview): void {
    const cfg = vscode.workspace.getConfiguration('taskpilot');
    webview.postMessage({
      type: 'config',
      apiBaseUrl: cfg.get<string>('apiBaseUrl'),
      model:      cfg.get<string>('model'),
      hasApiKey:  !!(cfg.get<string>('apiKey')),
      depth:      cfg.get<string>('decompositionDepth'),
      teamMode:   cfg.get<boolean>('enableTeamMode'),
    });
  }

  /**
   * Returns the sidebar panel HTML.
   * Sidebar is compact — just input + quick decompose + result tree.
   */
  private _getHtml(webview: vscode.Webview): string {
    const nonce = getNonce();
    const csp = webview.cspSource;

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none';
             style-src ${csp} 'unsafe-inline';
             script-src 'nonce-${nonce}';
             img-src ${csp} data:;
             connect-src https:;">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>TaskPilot</title>
  <style>
    body {
      font-family: var(--vscode-font-family, sans-serif);
      font-size: var(--vscode-font-size, 12px);
      background: var(--vscode-sideBar-background, transparent);
      color: var(--vscode-sideBar-foreground, inherit);
      padding: 8px;
      margin: 0;
    }
    .tp-header {
      display: flex; align-items: center; gap: 6px;
      margin-bottom: 10px; font-weight: 600; font-size: 13px;
    }
    textarea {
      width: 100%; min-height: 80px; resize: vertical;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 4px; padding: 6px; font-size: 12px;
      font-family: inherit; box-sizing: border-box;
    }
    textarea:focus { outline: 1px solid var(--vscode-focusBorder); }
    .btn-row { display: flex; gap: 6px; margin: 6px 0; }
    button {
      flex: 1; background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border: none; border-radius: 3px; padding: 5px 8px;
      font-size: 11px; cursor: pointer;
    }
    button:hover { background: var(--vscode-button-hoverBackground); }
    button.secondary {
      background: var(--vscode-button-secondaryBackground, #444);
      color: var(--vscode-button-secondaryForeground, #fff);
    }
    .task-tree { margin-top: 8px; }
    .task-item {
      padding: 6px 8px; margin-bottom: 4px;
      background: var(--vscode-list-hoverBackground, rgba(255,255,255,0.04));
      border-radius: 3px; border-left: 2px solid var(--vscode-focusBorder, #007acc);
      font-size: 11px; cursor: pointer;
    }
    .task-item:hover { background: var(--vscode-list-activeSelectionBackground); }
    .task-name { font-weight: 600; }
    .task-agent { opacity: 0.6; font-size: 10px; margin-top: 2px; }
    .status { font-size: 10px; opacity: 0.55; margin-top: 4px; }
    .expand-link {
      font-size: 10px; color: var(--vscode-textLink-foreground, #4ec9b0);
      cursor: pointer; text-decoration: underline; display: block;
      margin-top: 6px; text-align: center;
    }
    .no-key-warn {
      background: var(--vscode-inputValidation-warningBackground, rgba(255,200,0,0.1));
      border: 1px solid var(--vscode-inputValidation-warningBorder, rgba(255,200,0,0.4));
      border-radius: 3px; padding: 6px 8px; font-size: 11px; margin-bottom: 8px;
      display: none;
    }
    .no-key-warn.visible { display: block; }
  </style>
</head>
<body>
  <div class="tp-header">🚀 TaskPilot</div>

  <div class="no-key-warn" id="noKeyWarn">
    ⚠ 未配置 API Key，<span class="expand-link" style="display:inline" onclick="openSettings()">点击配置</span>
  </div>

  <textarea id="ideaInput" placeholder="输入项目需求..."></textarea>

  <div class="btn-row">
    <button onclick="decompose()">⚡ 拆解</button>
    <button class="secondary" onclick="openFullPanel()">⬜ 完整面板</button>
  </div>

  <div class="task-tree" id="taskTree"></div>
  <div class="status" id="statusEl"></div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    let reqCount = 0;
    const pending = new Map();

    window.addEventListener('message', e => {
      const msg = e.data;
      if (msg.type === 'llmResult') {
        const cb = pending.get(msg.requestId);
        if (cb) { cb(null, msg.content); pending.delete(msg.requestId); }
      } else if (msg.type === 'llmError') {
        const cb = pending.get(msg.requestId);
        if (cb) { cb(msg.error); pending.delete(msg.requestId); }
      } else if (msg.type === 'config') {
        document.getElementById('noKeyWarn').classList.toggle('visible', !msg.hasApiKey);
      } else if (msg.type === 'clipboardOk') {
        setStatus('✓ 已复制');
      }
    });

    function callLLM(messages) {
      return new Promise((resolve, reject) => {
        const id = ++reqCount;
        pending.set(id, (err, content) => err ? reject(new Error(err)) : resolve(content));
        vscode.postMessage({ type: 'callLLM', requestId: id, messages });
      });
    }

    function openSettings() { vscode.postMessage({ type: 'openSettings' }); }
    function openFullPanel() { vscode.postMessage({ type: 'openMainPanel' }); }
    function setStatus(t) { document.getElementById('statusEl').textContent = t; }

    async function decompose() {
      const idea = document.getElementById('ideaInput').value.trim();
      if (!idea) { setStatus('请输入需求'); return; }
      setStatus('🧠 AI 分析中...');
      document.getElementById('taskTree').innerHTML = '';

      const sys = '你是项目管理专家，请将用户项目需求拆解为任务列表，用JSON数组格式输出，每项包含name、description、agent字段，只输出JSON，不要其他文字。';
      try {
        const raw = await callLLM([
          { role: 'system', content: sys },
          { role: 'user', content: idea }
        ]);
        let tasks = [];
        try {
          const match = raw.match(/\\[.*\\]/s);
          tasks = match ? JSON.parse(match[0]) : [];
        } catch { tasks = []; }
        renderTasks(tasks, raw);
        setStatus('✓ 已拆解 ' + tasks.length + ' 个任务');
      } catch (err) {
        setStatus('错误：' + err.message);
      }
    }

    function renderTasks(tasks, raw) {
      const tree = document.getElementById('taskTree');
      if (!tasks.length) {
        tree.innerHTML = '<pre style="font-size:10px;white-space:pre-wrap;opacity:0.8">' + escHtml(raw.slice(0, 600)) + '</pre>';
        return;
      }
      tree.innerHTML = '';
      tasks.slice(0, 8).forEach(t => {
        const div = document.createElement('div');
        div.className = 'task-item';
        div.innerHTML =
          '<div class="task-name">' + escHtml(t.name || '') + '</div>' +
          (t.agent ? '<div class="task-agent">🤖 ' + escHtml(t.agent) + '</div>' : '');
        div.onclick = () => {
          const text = t.name + '\\n' + (t.description || '');
          vscode.postMessage({ type: 'copyToClipboard', requestId: ++reqCount, text });
        };
        tree.appendChild(div);
      });
      if (tasks.length > 8) {
        const more = document.createElement('span');
        more.className = 'expand-link';
        more.textContent = '+ ' + (tasks.length - 8) + ' 更多任务 → 完整面板查看';
        more.onclick = openFullPanel;
        tree.appendChild(more);
      }
    }

    function escHtml(s) {
      return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    }

    // Request config on load
    vscode.postMessage({ type: 'getConfig' });
  </script>
</body>
</html>`;
  }
}

function getNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from({ length: 32 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}
