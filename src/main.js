const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');

// Data persistence path
const userDataPath = app.getPath('userData');
const configPath = path.join(userDataPath, 'config.json');
const tasksPath = path.join(userDataPath, 'tasks.json');
const licensePath = path.join(userDataPath, 'license.json');

function loadJSON(filePath, fallback = {}) {
  try {
    if (fs.existsSync(filePath)) return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) { console.error('Load error:', e); }
  return fallback;
}

function saveJSON(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 750,
    minWidth: 800,
    minHeight: 600,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: '#0f0f0f',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

// ===== IPC Handlers =====

// Config
ipcMain.handle('config:get', () => loadJSON(configPath, {
  llm: { baseUrl: '', apiKey: '', model: 'deepseek-chat' },
  license: { key: '', tier: 'free', expiresAt: null }
}));
ipcMain.handle('config:set', (_, config) => { saveJSON(configPath, config); return true; });

// Tasks
ipcMain.handle('tasks:getAll', () => loadJSON(tasksPath, []));
ipcMain.handle('tasks:save', (_, tasks) => { saveJSON(tasksPath, tasks); return true; });

// License
ipcMain.handle('license:get', () => loadJSON(licensePath, { key: '', tier: 'free', activated: false }));
ipcMain.handle('license:save', (_, data) => { saveJSON(licensePath, data); return true; });
ipcMain.handle('license:verify', async (_, key) => {
  // Gumroad license verification
  try {
    const config = loadJSON(configPath, {});
    const productId = config.gumroadProductId || '';
    const res = await fetch('https://api.gumroad.com/v2/licenses/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `product_id=${productId}&license_key=${key}&increment_uses_count=false`
    });
    const data = await res.json();
    if (data.success) {
      const tier = data.purchase?.variants ? 'pro' : 'standard';
      const licenseData = { key, tier, activated: true, email: data.purchase?.email, activatedAt: new Date().toISOString() };
      saveJSON(licensePath, licenseData);
      return { success: true, ...licenseData };
    }
    return { success: false, error: 'Invalid license key' };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// LLM API call (streaming)
ipcMain.handle('llm:call', async (_, { messages, config }) => {
  try {
    const res = await fetch(`${config.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey}`
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature: 0.7,
        max_tokens: 4096
      })
    });
    const data = await res.json();
    return { success: true, content: data.choices?.[0]?.message?.content || '' };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// LLM Streaming call — uses SSE, sends chunks back to renderer via event
ipcMain.handle('llm:callStream', async (event, { messages, config: cfg }) => {
  try {
    const res = await fetch(`${cfg.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${cfg.apiKey}`
      },
      body: JSON.stringify({
        model: cfg.model, messages, temperature: 0.7, max_tokens: 4096, stream: true
      })
    });
    if (!res.ok) {
      const errText = await res.text();
      return { success: false, error: `HTTP ${res.status}: ${errText}` };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullContent = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data: ')) continue;
        const data = trimmed.slice(6);
        if (data === '[DONE]') {
          mainWindow.webContents.send('llm:stream-done', fullContent);
          return { success: true, content: fullContent };
        }
        try {
          const parsed = JSON.parse(data);
          const delta = parsed.choices?.[0]?.delta?.content || '';
          if (delta) {
            fullContent += delta;
            mainWindow.webContents.send('llm:stream-chunk', delta, fullContent);
          }
        } catch (e) { /* skip parse errors */ }
      }
    }
    mainWindow.webContents.send('llm:stream-done', fullContent);
    return { success: true, content: fullContent };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// Open external URL
ipcMain.handle('shell:openExternal', (_, url) => shell.openExternal(url));
