const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // Discovery & Library
  getAppVersion: () => ipcRenderer.invoke('app:version'),
  scanAll: (options) => ipcRenderer.invoke('scanner:scanAll', options),
  getCachedLibrary: () => ipcRenderer.invoke('scanner:getCachedLibrary'),

  // Artwork & Sync
  resolveArtwork: (game, options) => ipcRenderer.invoke('art:resolve', game, options),
  resolveAll: (games, options) => ipcRenderer.invoke('art:resolveAll', games, options),
  searchAlternatives: (title, appId, gameMeta = null) => ipcRenderer.invoke('art:searchAlternatives', title, appId, gameMeta),
  fetchImageAsDataUrl: (urlOrPath) => ipcRenderer.invoke('art:fetchAsDataUrl', urlOrPath),
  applyCustomCover: (gameId, dataUrlOrPath, metadata) =>
    ipcRenderer.invoke('art:applyCustomCover', gameId, dataUrlOrPath, metadata),
  hasOriginalBackup: (game) => ipcRenderer.invoke('art:hasOriginalBackup', game),
  restoreOriginalCover: (game) => ipcRenderer.invoke('art:restoreOriginal', game),

  // Xbox App Injection & Repair
  restartXboxApp: () => ipcRenderer.invoke('xbox:restart'),
  getXboxProcessStatus: () => ipcRenderer.invoke('xbox:status'),
  terminateXboxProcesses: () => ipcRenderer.invoke('xbox:terminate'),
  restoreVaultToXbox: () => ipcRenderer.invoke('xbox:restoreVault'),
  undoAllXboxChanges: () => ipcRenderer.invoke('xbox:undoAll'),
  exportDiagnostics: () => ipcRenderer.invoke('diagnostics:export'),
  cleanOrphanedVaultFolders: () => ipcRenderer.invoke('vault:cleanOrphans'),
  clearAllData: () => ipcRenderer.invoke('vault:clearAll'),
  clearXboxCache: () => ipcRenderer.invoke('vault:clearXboxCache'),
  openVaultFolder: () => ipcRenderer.invoke('shell:openVault'),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),

  // Updates & Maintenance
  checkForUpdates: (force = false) => ipcRenderer.invoke('updater:check', force),
  downloadUpdate: (url) => ipcRenderer.invoke('updater:download', url),
  onUpdateAvailable: (callback) => {
    const handler = (event, data) => callback(data);
    ipcRenderer.on('app:updateAvailable', handler);
    return () => ipcRenderer.removeListener('app:updateAvailable', handler);
  },

  // Config & Custom Games
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (settings) => ipcRenderer.invoke('config:set', settings),
  addCustomGame: (game) => ipcRenderer.invoke('games:addCustom', game),
  removeCustomGame: (gameId) => ipcRenderer.invoke('games:removeCustom', gameId),
  deleteCustomGame: (game) => ipcRenderer.invoke('games:deleteCustomGame', game),
  selectExecutableFile: () => ipcRenderer.invoke('dialog:selectExecutable'),
  selectImageFile: () => ipcRenderer.invoke('dialog:selectImage'),

  // Task Scheduler & Watcher
  getSchedulerStatus: () => ipcRenderer.invoke('scheduler:status'),
  setSchedulerEnabled: (enabled, allowElevation = false) => ipcRenderer.invoke('scheduler:setEnabled', enabled, allowElevation),
  testSchedulerTrigger: () => ipcRenderer.invoke('scheduler:test'),
  openTaskSchedulerGui: () => ipcRenderer.invoke('scheduler:openGui'),
  createStartShortcut: () => ipcRenderer.invoke('app:createStartShortcut'),

  // Window Controls & Fullscreen (FSE)
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  maximizeWindow: () => ipcRenderer.invoke('window:maximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  toggleFse: () => ipcRenderer.invoke('window:toggleFse'),
  isFse: () => ipcRenderer.invoke('window:isFse'),
  isHandheld: () => ipcRenderer.invoke('system:isHandheld'),
  openTouchKeyboard: () => ipcRenderer.invoke('app:openTouchKeyboard'),
  onFseChanged: (callback) => {
    const handler = (event, isFse) => callback(isFse);
    ipcRenderer.on('window:fseChanged', handler);
    return () => ipcRenderer.removeListener('window:fseChanged', handler);
  },

  // Event Listeners from Main Process
  onSyncProgress: (callback) => {
    const handler = (event, data) => callback(data);
    ipcRenderer.on('sync:progress', handler);
    return () => ipcRenderer.removeListener('sync:progress', handler);
  },
  onAutoRestoreEvent: (callback) => {
    const handler = (event, data) => callback(data);
    ipcRenderer.on('watcher:autoRestore', handler);
    return () => ipcRenderer.removeListener('watcher:autoRestore', handler);
  },
  onNewGamesSynced: (callback) => {
    const handler = (event, data) => callback(data);
    ipcRenderer.on('watcher:newGamesSynced', handler);
    return () => ipcRenderer.removeListener('watcher:newGamesSynced', handler);
  },
  onConfigChanged: (callback) => {
    const handler = (event, data) => callback(data);
    ipcRenderer.on('config:changed', handler);
    return () => ipcRenderer.removeListener('config:changed', handler);
  }
});
