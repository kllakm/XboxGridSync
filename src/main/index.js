const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');

const config = require('./config');
const vault = require('./vault');
const scanner = require('./scanner');
const artResolver = require('./artResolver');
const injector = require('./injector');
const watcher = require('./watcher');
const scheduler = require('./scheduler');
const tray = require('./tray');
const updater = require('./updater');
const diagnostics = require('./diagnostics');
const steamBridge = require('./steamBridge');

// Capture console logs into a sanitized ring buffer for diagnostic report exports
diagnostics.initLogCapture();

// 1. Check for CLI headless flags (--restore-silent or --headless)
const isSilentRestore = process.argv.includes('--restore-silent') || process.argv.includes('--headless');

function appendSchedulerLog(message) {
  try {
    const logPath = path.join(config.baseDir, 'scheduler.log');
    if (!fs.existsSync(config.baseDir)) {
      fs.mkdirSync(config.baseDir, { recursive: true });
    }
    const line = `[${new Date().toISOString()}] ${message}`;
    let lines = [];
    if (fs.existsSync(logPath)) {
      lines = fs.readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean);
    }
    lines.push(line);
    if (lines.length > 100) {
      lines = lines.slice(lines.length - 100);
    }
    fs.writeFileSync(logPath, lines.join('\n') + '\n', 'utf8');
  } catch (e) {}
}

if (isSilentRestore) {
  app.whenReady().then(async () => {
    console.log('[CLI] Running in silent auto-restore mode...');
    appendSchedulerLog(`CLI restore started (args=${process.argv.slice(1).join(' ')})`);
    try {
      if (!config.get('autoRestore') && !config.get('autoSyncNewGames') && config.get('steamBridgeEnabled') === false) {
        console.log('[CLI] Auto-restore, auto-sync, and Steam bridge are all disabled in config — exiting cleanly.');
        appendSchedulerLog('Skipped: autoRestore, autoSyncNewGames, and steamBridgeEnabled are all disabled.');
      } else {
        vault.init();
        const result = await watcher.executeSilentRestore('cli_restore');
        watcher.stop();
        const bridgeInfo = result && result.steamBridge && result.steamBridge.rebuilt
          ? ` steamBridge=rebuilt(${result.steamBridge.apps} apps, ${result.steamBridge.patched} patched)`
          : '';
        if (result && result.skipped && !bridgeInfo) {
          console.log('[CLI] Silent restore skipped.');
          appendSchedulerLog('Skipped by watcher (already running or disabled).');
        } else {
          const restoredList = Array.isArray(result.restoredTitles) && result.restoredTitles.length > 0
            ? ` restored=[${result.restoredTitles.join(', ')}]`
            : '';
          const failedList = Array.isArray(result.failedTitles) && result.failedTitles.length > 0
            ? ` failed=[${result.failedTitles.map(f => `${f.title}: ${f.error}`).join('; ')}]`
            : '';
          const msg = `Restored ${result.restored}/${result.total} cover(s) (xboxRunning=${!!result.xboxRunning}, autoRefreshed=${!!result.autoRefreshed}).${bridgeInfo}${restoredList}${failedList}`;
          console.log(`[CLI] Silent restore complete: ${msg}`);
          appendSchedulerLog(msg);
          if (result && result.autoRefreshed) {
            // Allow detached xbox: relaunch to dispatch cleanly before exiting
            await new Promise(r => setTimeout(r, 1200));
          }
        }
      }
    } catch (err) {
      console.error('[CLI] Error during silent restore:', err.message);
      appendSchedulerLog(`Error: ${err.message}`);
    }
    app.exit(0);
  });
} else {
// 2. High-DPI display awareness & crisp text rendering
app.commandLine.appendSwitch('enable-features', 'OverlayScrollbar,Accelerated2dCanvas');
app.commandLine.appendSwitch('force-color-profile', 'srgb');
app.commandLine.appendSwitch('enable-gamepad-button-axis-events');
app.setAppUserModelId('Xbox Grid Sync');

function getPersistentExePath() {
  return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
}

function ensureStartMenuShortcut() {
  if (process.platform !== 'win32') return false;
  try {
    const programsPath = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    if (!fs.existsSync(programsPath)) return false;

    const officialShortcut = path.join(programsPath, 'Xbox Grid Sync.lnk');
    const legacyPortableShortcut = path.join(programsPath, 'XboxGridSync-portable.lnk');

    // Clean up legacy portable shortcut if it was created
    if (fs.existsSync(legacyPortableShortcut)) {
      try { fs.unlinkSync(legacyPortableShortcut); } catch (e) {}
    }

    const targetExe = getPersistentExePath();
    if (!process.env.PORTABLE_EXECUTABLE_FILE && /\\appdata\\local\\temp\\/i.test(targetExe)) {
      console.log('[StartMenu] Skipping Start Menu shortcut for ephemeral %TEMP% executable.');
      return false;
    }

    shell.writeShortcutLink(officialShortcut, 'replace', {
      target: targetExe,
      cwd: path.dirname(targetExe),
      description: 'Xbox Grid Sync',
      appUserModelId: 'Xbox Grid Sync',
      icon: targetExe,
      iconIndex: 0
    });
    return true;
  } catch (err) {
    console.warn('[StartMenu] Could not ensure shortcut:', err.message);
    return false;
  }
}

let _isHandheldCached = null;
function isHandheldDevice() {
  if (_isHandheldCached !== null) return _isHandheldCached;
  if (process.platform !== 'win32') {
    _isHandheldCached = false;
    return false;
  }
  const { spawnSync } = require('child_process');

  // 1. Windows 11 Handheld DeviceForm registry (0x2e = 46 decimal)
  try {
    const res = spawnSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\OEM', '/v', 'DeviceForm'], { encoding: 'utf8', windowsHide: true });
    if (res.status === 0) {
      const match = res.stdout.match(/DeviceForm\s+REG_DWORD\s+(0x[0-9a-fA-F]+|\d+)/i);
      if (match) {
        const val = parseInt(match[1], 16);
        if (val === 0x2e || val === 46) {
          _isHandheldCached = true;
          return true;
        }
      }
    }
  } catch (e) {}

  // 2. Hardware / BIOS Product Name match for known handheld models (ROG Ally, Legion Go, Claw, etc.)
  try {
    const biosRes = spawnSync('reg', ['query', 'HKLM\\HARDWARE\\DESCRIPTION\\System\\BIOS', '/v', 'SystemProductName'], { encoding: 'utf8', windowsHide: true });
    if (biosRes.status === 0) {
      const out = biosRes.stdout.toLowerCase();
      if (
        out.includes('rog ally') ||
        out.includes('rc71l') ||
        out.includes('rc72l') ||
        out.includes('legion go') ||
        out.includes('claw') ||
        out.includes('ayaneo') ||
        out.includes('gpd') ||
        out.includes('onexplayer') ||
        out.includes('aokzoe') ||
        out.includes('steam deck')
      ) {
        _isHandheldCached = true;
        return true;
      }
    }
  } catch (e) {}

  _isHandheldCached = false;
  return false;
}

// 3. Single Instance Lock
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let updateCheckInterval = null;

function createWindow() {
  // Handheld & Exclusive Fullscreen Experience (FSE) Initialization
  const isHandheld = isHandheldDevice();
  const fseConfig = config.get('fseDefault');
  const shouldStartFse = fseConfig !== undefined ? !!fseConfig : isHandheld;

  const windowOpts = {
    width: 1120,
    height: 760,
    minWidth: 850,
    minHeight: 600,
    frame: false,
    show: false,
    fullscreen: shouldStartFse,
    backgroundColor: '#090b0e',
    icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  };

  mainWindow = new BrowserWindow(windowOpts);

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    const startMinimized = config.get('startMinimized');
    if (!startMinimized) {
      mainWindow.show();
      mainWindow.focus();
      if (mainWindow.webContents) {
        mainWindow.webContents.focus();
      }
    }
  });

  mainWindow.on('enter-full-screen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:fseChanged', true);
    }
  });

  mainWindow.on('leave-full-screen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:fseChanged', false);
    }
  });

  // Handle minimize to tray
  mainWindow.on('close', (event) => {
    if (!app.isQuitting && config.get('closeToTray')) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  // Setup System Tray
  tray.init(mainWindow, {
    onSyncAll: async () => {
      mainWindow.webContents.send('sync:triggerAll');
    }
  });

  // Setup background watcher restore & new-game auto-sync callbacks
  watcher.setRestoreCallback((info) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('watcher:autoRestore', info);
    }
  });
  watcher.setNewGamesCallback((info) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('watcher:newGamesSynced', info);
    }
  });

  watcher.start();

  // Defer Task Scheduler, Steam bridge & Start Menu shortcut checks to background so window startup never blocks
  setTimeout(() => {
    try {
      if (config.get('steamBridgeEnabled') !== false) {
        steamBridge.ensureAppInfo();
      }
      if (config.get('taskSchedulerEnabled')) {
        if (!scheduler.isRegistered()) {
          scheduler.register(getPersistentExePath(), { allowElevation: false });
        } else if (typeof scheduler.upgradeExistingTaskIfNeeded === 'function') {
          scheduler.upgradeExistingTaskIfNeeded(getPersistentExePath());
        }
      }
      ensureStartMenuShortcut();
    } catch (e) {}
  }, 2500);
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  createWindow();

  // Periodic background update check every 4 hours for long-running tray sessions
  // (Initial startup check is driven reliably by the renderer after listeners are attached.)
  if (updateCheckInterval) clearInterval(updateCheckInterval);
  updateCheckInterval = setInterval(async () => {
    try {
      const updateInfo = await updater.checkUpdate({ force: true });
      if (updateInfo && updateInfo.updateAvailable && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('app:updateAvailable', updateInfo);
      }
    } catch (e) {
      console.warn('[Index] Periodic update check warning:', e.message);
    }
  }, 4 * 60 * 60 * 1000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else if (mainWindow) {
      mainWindow.show();
    }
  });
});

app.on('before-quit', () => {
  app.isQuitting = true;
  if (updateCheckInterval) {
    clearInterval(updateCheckInterval);
    updateCheckInterval = null;
  }
  watcher.stop();
  tray.destroy();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !config.get('closeToTray')) {
    app.quit();
  }
});

// ==========================================
// IPC HANDLERS
// ==========================================

// 0. App Info
ipcMain.handle('app:version', () => app.getVersion());

ipcMain.handle('app:openTouchKeyboard', async () => {
  try {
    const tabTip = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Common Files', 'microsoft shared', 'ink', 'TabTip.exe');
    if (fs.existsSync(tabTip)) {
      await shell.openPath(tabTip);
    }

    // Invoke Windows 11 ITipInvocation::Toggle(GetDesktopWindow()) so the Touch/Gamepad keyboard actually opens even when TabTip is already running in background
    const psScript = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WinTip {
  [ComImport, Guid("4ce576fa-83dc-4f88-951c-9d0782b4e376")]
  class UIHostNoLaunch {}
  [ComImport, Guid("37c994e7-432b-4834-a2f7-dce1f13b834b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ITipInvocation { void Toggle(IntPtr hwnd); }
  [DllImport("user32.dll")]
  static extern IntPtr GetDesktopWindow();
  public static void Show() {
    var tip = (ITipInvocation)new UIHostNoLaunch();
    tip.Toggle(GetDesktopWindow());
  }
}
"@
[WinTip]::Show()
`;
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    const { execFile } = require('child_process');
    execFile('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], { windowsHide: true }, () => {});
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// 1. Scanner
ipcMain.handle('scanner:scanAll', async (event, options) => {
  return await scanner.scanAll(options);
});

ipcMain.handle('scanner:getCachedLibrary', () => {
  return scanner.getCachedLibrary();
});

// 2. Artwork Resolution & Injection
ipcMain.handle('art:resolve', async (event, game, options = {}) => {
  try {
    // Manual sync clears any previous "Restore Original" skip flag
    if (typeof config.removeSkippedAutoSyncId === 'function') {
      config.removeSkippedAutoSyncId(game.id);
      config.removeSkippedAutoSyncId(vault.resolveVaultKey(game));
    }
    const resolveResult = await artResolver.resolveArtwork(game, options);
    // Inject directly to Xbox App
    const injectResult = injector.injectGame(game);
    const coverUrl = vault.getCoverAsDataUrl(game);

    return {
      success: true,
      gameId: game.id,
      coverUrl,
      source: resolveResult.source,
      injectedPath: injectResult.injectedPath,
      manifestUpdatePending: !!injectResult.manifestUpdatePending
    };
  } catch (err) {
    console.error(`[IPC] Error resolving ${game.title}:`, err.message);
    return { success: false, gameId: game.id, error: err.message };
  }
});

ipcMain.handle('art:resolveAll', async (event, games, options = {}) => {
  const results = [];
  const total = games.length;

  for (let i = 0; i < games.length; i++) {
    const game = games[i];
    try {
      event.sender.send('sync:progress', {
        current: i + 1,
        total,
        currentGame: game.title,
        status: 'resolving'
      });

      const resolveResult = await artResolver.resolveArtwork(game, options);
      const injectResult = injector.injectGame(game, { skipCacheClear: true });
      const coverUrl = vault.getCoverAsDataUrl(game);

      results.push({
        success: true,
        gameId: game.id,
        coverUrl,
        source: resolveResult.source,
        title: game.title,
        manifestUpdatePending: !!injectResult.manifestUpdatePending
      });
    } catch (err) {
      results.push({
        success: false,
        gameId: game.id,
        error: err.message,
        title: game.title
      });
    }
    // Yield to Electron main process event loop between games to prevent "Not Responding"
    await new Promise(r => setImmediate(r));
  }

  // Clear Xbox image cache asynchronously once at the end of batch sync
  injector.clearImageCache().catch(() => {});

  event.sender.send('sync:progress', {
    current: total,
    total,
    currentGame: 'Completed',
    status: 'done'
  });

  return results;
});

ipcMain.handle('art:searchAlternatives', async (event, title, appId, gameMeta = null) => {
  return await artResolver.searchAlternatives(title, appId, gameMeta);
});

ipcMain.handle('art:hasOriginalBackup', async (event, game) => {
  return injector.hasOriginalBackup(game);
});

ipcMain.handle('art:restoreOriginal', async (event, game) => {
  return await injector.restoreOriginalCover(game);
});

ipcMain.handle('art:applyCustomCover', async (event, gameId, dataUrlOrPath, metadata = {}) => {
  try {
    let buffer;
    if (dataUrlOrPath.startsWith('data:')) {
      const base64Data = dataUrlOrPath.replace(/^data:image\/\w+;base64,/, '');
      buffer = Buffer.from(base64Data, 'base64');
    } else if (dataUrlOrPath.startsWith('http://') || dataUrlOrPath.startsWith('https://')) {
      buffer = await artResolver.downloadBuffer(dataUrlOrPath);
    } else if (fs.existsSync(dataUrlOrPath)) {
      buffer = fs.readFileSync(dataUrlOrPath);
    } else {
      throw new Error('Invalid image source provided.');
    }

    const existingMeta = vault.getMetadata(gameId) || {};
    const targetImagePath = metadata.targetImagePath || existingMeta.targetImagePath || null;

    const gameObj = {
      id: gameId,
      title: metadata.title || existingMeta.title || gameId,
      launcher: metadata.launcher || existingMeta.launcher || 'CUSTOM',
      targetImagePath,
      installPath: metadata.installPath || existingMeta.installPath || '',
      originalId: metadata.originalId || existingMeta.originalId || null,
      source: metadata.source || existingMeta.source || 'user_custom',
      shortcutManifestPath: metadata.shortcutManifestPath || existingMeta.shortcutManifestPath || null,
      vaultKey: metadata.vaultKey || existingMeta.vaultKey || null,
      ...metadata
    };

    // Manual override clears any previous "Restore Original" skip flag
    if (typeof config.removeSkippedAutoSyncId === 'function') {
      config.removeSkippedAutoSyncId(gameObj.id);
      config.removeSkippedAutoSyncId(vault.resolveVaultKey(gameObj));
    }

    vault.saveCover(gameObj, buffer, {
      ...gameObj,
      source: 'manual_override',
      appliedAt: new Date().toISOString()
    });

    // Inject to Xbox App
    const injectResult = injector.injectGame(gameObj);

    const coverUrl = vault.getCoverAsDataUrl(gameObj);
    return {
      success: true,
      coverUrl,
      manifestUpdatePending: !!injectResult.manifestUpdatePending
    };
  } catch (err) {
    console.error(`[IPC] Error applying custom cover to ${gameId}:`, err.message);
    return { success: false, error: err.message };
  }
});

// 3. Xbox App Controls
ipcMain.handle('xbox:restart', async () => {
  return await injector.restartXboxApp();
});

ipcMain.handle('xbox:status', async () => {
  return {
    running: await injector.isXboxAppRunningAsync(),
    processes: injector.getRunningXboxProcesses()
  };
});

ipcMain.handle('xbox:terminate', async () => {
  return await injector.terminateXboxProcessesAsync();
});

ipcMain.handle('xbox:restoreVault', async () => {
  return await injector.restoreAllFromVault();
});

ipcMain.handle('xbox:undoAll', async () => {
  return await injector.undoAllXboxChanges();
});

ipcMain.handle('diagnostics:export', async () => {
  return await diagnostics.exportDiagnosticReport({
    appVersion: app.getVersion(),
    isHandheld: isHandheldDevice()
  });
});

ipcMain.handle('vault:cleanOrphans', async () => {
  return vault.cleanOrphanedVaultFolders();
});

ipcMain.handle('vault:clearAll', async () => {
  watcher.stop();
  const vaultResult = vault.clearAllData();
  const xboxResult = vault.clearXboxAppCache();
  scanner.saveCachedLibrary([]);
  // Restart watcher after clearing
  if (config.get('watchEnabled') || config.get('autoSyncNewGames')) watcher.start();
  return {
    success: true,
    removedCovers: vaultResult.removedCovers,
    removedXboxFiles: xboxResult.removedFiles
  };
});

ipcMain.handle('vault:clearXboxCache', async () => {
  watcher.stop();
  const result = vault.clearXboxAppCache();
  if (config.get('watchEnabled') || config.get('autoSyncNewGames')) watcher.start();
  return {
    success: true,
    removedFiles: result.removedFiles
  };
});

ipcMain.handle('shell:openVault', async () => {
  shell.openPath(vault.vaultDir);
  return true;
});

ipcMain.handle('shell:openExternal', async (event, url) => {
  if (url && (url.startsWith('https://') || url.startsWith('http://'))) {
    shell.openExternal(url);
    return true;
  }
  return false;
});

// 4. Configuration
ipcMain.handle('config:get', async () => {
  return config.get();
});

ipcMain.handle('config:set', async (event, newSettings) => {
  const updated = config.set(newSettings);
  if (typeof newSettings.steamBridgeEnabled !== 'undefined') {
    if (updated.steamBridgeEnabled !== false) steamBridge.ensureAppInfo();
    else steamBridge.undo();
  }
  if (
    typeof newSettings.watchEnabled !== 'undefined' ||
    typeof newSettings.autoSyncNewGames !== 'undefined' ||
    typeof newSettings.steamBridgeEnabled !== 'undefined'
  ) {
    if (updated.watchEnabled || updated.autoSyncNewGames || updated.steamBridgeEnabled !== false) watcher.start();
    else watcher.stop();
  }
  tray.updateContextMenu();
  return updated;
});

ipcMain.handle('games:addCustom', async (event, game) => {
  return config.addCustomGame(game);
});

ipcMain.handle('games:removeCustom', async (event, gameId) => {
  return config.removeCustomGame(gameId);
});

ipcMain.handle('games:deleteCustomGame', async (event, game) => {
  return vault.deleteCustomGame(game);
});

// 5. File Dialogs
ipcMain.handle('dialog:selectExecutable', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Game Executable or Shortcut',
    filters: [
      { name: 'Executables and Shortcuts', extensions: ['exe', 'lnk', 'url'] },
      { name: 'All Files', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (!res.canceled && res.filePaths.length > 0) {
    const filePath = res.filePaths[0];
    const parsed = path.parse(filePath);
    return {
      filePath,
      name: parsed.name,
      ext: parsed.ext
    };
  }
  return null;
});

ipcMain.handle('art:fetchAsDataUrl', async (event, urlOrPath) => {
  try {
    if (!urlOrPath) return null;
    if (urlOrPath.startsWith('data:')) return urlOrPath;
    if (fs.existsSync(urlOrPath)) {
      const buf = fs.readFileSync(urlOrPath);
      const ext = path.extname(urlOrPath).toLowerCase().replace('.', '') || 'png';
      const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : (ext === 'webp' ? 'image/webp' : 'image/png');
      return `data:${mime};base64,${buf.toString('base64')}`;
    }
    const buf = await artResolver.downloadBuffer(urlOrPath);
    return `data:image/png;base64,${buf.toString('base64')}`;
  } catch (err) {
    console.error(`[IPC] Failed to fetch image as data URL:`, err.message);
    throw err;
  }
});

ipcMain.handle('dialog:selectImage', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Custom Artwork Image (1:1 square recommended)',
    filters: [
      { name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'avif'] },
      { name: 'All Files', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (!res.canceled && res.filePaths.length > 0) {
    const filePath = res.filePaths[0];
    try {
      const buf = fs.readFileSync(filePath);
      const ext = path.extname(filePath).toLowerCase().replace('.', '') || 'png';
      const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : (ext === 'webp' ? 'image/webp' : 'image/png');
      const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
      return { filePath, dataUrl };
    } catch (e) {
      return { filePath, dataUrl: null };
    }
  }
  return null;
});

// 6. Windows Task Scheduler
ipcMain.handle('scheduler:status', async () => {
  return {
    registered: scheduler.isRegistered(),
    enabled: config.get('taskSchedulerEnabled')
  };
});

ipcMain.handle('scheduler:setEnabled', async (event, enabled, allowElevation = false) => {
  if (enabled) {
    return scheduler.register(getPersistentExePath(), { allowElevation });
  } else {
    return scheduler.unregister({ allowElevation });
  }
});

ipcMain.handle('app:createStartShortcut', async () => {
  const success = ensureStartMenuShortcut();
  return {
    success,
    message: success ? 'Shortcut "Xbox Grid Sync" created in Windows Start Menu.' : 'Could not create Start Menu shortcut.'
  };
});

ipcMain.handle('scheduler:test', async () => {
  return scheduler.testTrigger();
});

ipcMain.handle('scheduler:openGui', async () => {
  return scheduler.openTaskSchedulerGui();
});

// 7. Window Controls
ipcMain.handle('window:minimize', () => {
  if (mainWindow) mainWindow.minimize();
});

ipcMain.handle('window:maximize', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
  } else {
    mainWindow.maximize();
  }
});

ipcMain.handle('window:close', () => {
  if (!mainWindow) return;
  if (config.get('closeToTray')) {
    mainWindow.hide();
  } else {
    app.quit();
  }
});

// 8. Exclusive Fullscreen Experience (FSE)
ipcMain.handle('window:toggleFse', () => {
  if (!mainWindow) return false;
  const isFull = mainWindow.isFullScreen();
  mainWindow.setFullScreen(!isFull);
  return !isFull;
});

ipcMain.handle('window:isFse', () => {
  return mainWindow ? mainWindow.isFullScreen() : false;
});

ipcMain.handle('system:isHandheld', () => {
  return isHandheldDevice();
});

// 9. GitHub Auto-Update Detection
ipcMain.handle('updater:check', async (event, force = false) => {
  return await updater.checkUpdate({ force });
});

ipcMain.handle('updater:download', async (event, url) => {
  if (url && (url.startsWith('https://') || url.startsWith('http://'))) {
    shell.openExternal(url);
    return true;
  }
  return false;
});
} // end GUI mode else

