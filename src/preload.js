const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // Config
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (config) => ipcRenderer.invoke('config:set', config),
  
  // Tasks
  getAllTasks: () => ipcRenderer.invoke('tasks:getAll'),
  saveTasks: (tasks) => ipcRenderer.invoke('tasks:save', tasks),
  
  // License
  getLicense: () => ipcRenderer.invoke('license:get'),
  saveLicense: (data) => ipcRenderer.invoke('license:save', data),
  verifyLicense: (key) => ipcRenderer.invoke('license:verify', key),
  
  // LLM (non-streaming)
  callLLM: (params) => ipcRenderer.invoke('llm:call', params),

  // LLM (streaming via SSE)
  callLLMStream: async ({ messages, config, onChunk, onDone, onError, signal }) => {
    // Listen for stream events from main process
    const chunkHandler = (_event, delta, fullContent) => onChunk(delta, fullContent);
    const doneHandler = (_event, fullContent) => {
      ipcRenderer.removeListener('llm:stream-chunk', chunkHandler);
      ipcRenderer.removeListener('llm:stream-done', doneHandler);
      onDone(fullContent);
    };
    ipcRenderer.on('llm:stream-chunk', chunkHandler);
    ipcRenderer.on('llm:stream-done', doneHandler);

    // Handle abort
    if (signal) {
      signal.addEventListener('abort', () => {
        ipcRenderer.removeListener('llm:stream-chunk', chunkHandler);
        ipcRenderer.removeListener('llm:stream-done', doneHandler);
        onDone('');
      });
    }

    const result = await ipcRenderer.invoke('llm:callStream', { messages, config });
    if (!result.success) {
      ipcRenderer.removeListener('llm:stream-chunk', chunkHandler);
      ipcRenderer.removeListener('llm:stream-done', doneHandler);
      onError(result.error);
    }
  },
  
  // Shell
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url)
});
