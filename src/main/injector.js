const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const vault = require('./vault');

const XBOX_BACKGROUND_SERVERS = new Set(['xboxpcappft.exe', 'xboxpcappadminserver.exe']);

class XboxAppInjector {
  constructor() {
    this.localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    this.packagePath = path.join(
      this.localAppData,
      'Packages',
      'Microsoft.GamingApp_8wekyb3d8bbwe'
    );
    this.customLibraryDir = path.join(
      this.packagePath,
      'LocalState',
      'ThirdPartyLibraries',
      'CustomLibraryManagement'
    );
    this.altCustomLibraryDir = path.join(
      this.packagePath,
      'LocalState',
      'CustomLibraryManagement'
    );
    this.clmImagesDir = path.join(
      this.packagePath,
      'LocalState',
      'CustomLibraryManagement',
      'images'
    );
    this.externalShortcutDir = path.join(
      this.packagePath,
      'LocalState',
      'ExternalAppShortcut'
    );
    this.thirdPartyDir = path.join(
      this.packagePath,
      'LocalState',
      'ThirdPartyLibraries'
    );
    this.imageCacheDir = path.join(
      this.packagePath,
      'LocalCache',
      'ImageCache'
    );
    this.ebWebViewCacheDir = path.join(
      this.packagePath,
      'LocalState',
      'EBWebView',
      'Default',
      'Cache'
    );
    this.ebWebViewGpuCacheDir = path.join(
      this.packagePath,
      'LocalState',
      'EBWebView',
      'Default',
      'GPUCache'
    );
    this.ebWebViewSwCacheDir = path.join(
      this.packagePath,
      'LocalState',
      'EBWebView',
      'Default',
      'Service Worker',
      'CacheStorage'
    );
    this.wcfWebViewCacheDir = path.join(
      this.packagePath,
      'LocalState',
      'wcf.data',
      'webview.data',
      'EBWebView',
      'Default',
      'Cache'
    );
    this.wcfWebViewGpuCacheDir = path.join(
      this.packagePath,
      'LocalState',
      'wcf.data',
      'webview.data',
      'EBWebView',
      'Default',
      'GPUCache'
    );
    this.wcfWebViewSwCacheDir = path.join(
      this.packagePath,
      'LocalState',
      'wcf.data',
      'webview.data',
      'EBWebView',
      'Default',
      'Service Worker',
      'CacheStorage'
    );
    this.clmManifestPath = path.join(
      this.customLibraryDir,
      'CustomLibraryManagement.manifest'
    );
    this.altClmManifestPath = path.join(
      this.altCustomLibraryDir,
      'CustomLibraryManagement.manifest'
    );
    this.backupsDir = path.join(vault.baseDir, 'Backups');
    this.manifestBackupsDir = path.join(this.backupsDir, 'Manifests');
    this.backupIndexPath = path.join(this.backupsDir, 'backup_index.json');
    this.originalManifestPathsFile = path.join(this.backupsDir, 'original_manifest_paths.json');
    this.pendingManifestUpdatesPath = path.join(vault.baseDir, 'pending_manifest_updates.json');
    this.lastWriteTime = 0;
  }

  _extractProcessNames(stdout) {
    if (!stdout) return [];
    const names = [];
    const lines = String(stdout).split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const m = trimmed.match(/^"([^"]+)"/);
      if (m && m[1]) {
        names.push(m[1]);
      }
    }
    return names;
  }

  _isXboxUiProcessName(name) {
    if (!name) return false;
    const lower = name.toLowerCase();
    if (lower === 'xbox.exe') return true;
    return lower.startsWith('xboxpcapp') && lower.endsWith('.exe') && !XBOX_BACKGROUND_SERVERS.has(lower);
  }

  _hasRunningUiProcess(stdout) {
    if (!stdout) return false;
    const names = this._extractProcessNames(stdout);
    if (names.length > 0) {
      return names.some((n) => this._isXboxUiProcessName(n));
    }
    // Fallback for plain text output
    const lower = String(stdout).toLowerCase();
    return /\bxboxpcapp(?!ft\.exe|adminserver\.exe)[a-z0-9_-]*\.exe\b/i.test(lower) || /\bxbox\.exe\b/i.test(lower);
  }

  _hasRunningFtProcess(stdout) {
    if (!stdout) return false;
    const names = this._extractProcessNames(stdout);
    if (names.length > 0) {
      return names.some((n) => n.toLowerCase() === 'xboxpcappft.exe');
    }
    return /\bxboxpcappft\.exe\b/i.test(String(stdout));
  }

  isXboxAppRunning() {
    try {
      const { spawnSync } = require('child_process');
      const res = spawnSync('tasklist.exe', ['/FO', 'CSV', '/NH'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 3000
      });
      return this._hasRunningUiProcess(res.stdout);
    } catch (err) {
      return false;
    }
  }

  async isXboxAppRunningAsync() {
    return new Promise((resolve) => {
      const { execFile } = require('child_process');
      execFile('tasklist.exe', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 3000 }, (err, stdout) => {
        if (err || !stdout) return resolve(false);
        resolve(this._hasRunningUiProcess(stdout));
      });
    });
  }

  isXboxFtRunning() {
    try {
      const { spawnSync } = require('child_process');
      const res = spawnSync('tasklist.exe', ['/FO', 'CSV', '/NH'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 3000
      });
      return this._hasRunningFtProcess(res.stdout);
    } catch (err) {
      return false;
    }
  }

  async isXboxFtRunningAsync() {
    return new Promise((resolve) => {
      const { execFile } = require('child_process');
      execFile('tasklist.exe', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 3000 }, (err, stdout) => {
        if (err || !stdout) return resolve(false);
        resolve(this._hasRunningFtProcess(stdout));
      });
    });
  }

  getRunningXboxProcesses() {
    try {
      const { spawnSync } = require('child_process');
      const res = spawnSync('tasklist.exe', ['/FO', 'CSV', '/NH'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 3000
      });
      if (!res.stdout) return [];
      const found = new Set();
      for (const name of this._extractProcessNames(res.stdout)) {
        if (this._isXboxUiProcessName(name) || name.toLowerCase() === 'xboxpcappft.exe') {
          found.add(name.replace(/\.exe$/i, ''));
        }
      }
      return Array.from(found);
    } catch (err) {
      return [];
    }
  }

  stopXboxFtProcess() {
    try {
      const { spawnSync } = require('child_process');
      spawnSync('taskkill.exe', ['/F', '/IM', 'XboxPcAppFT.exe'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 4000
      });
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async stopXboxFtProcessAsync() {
    return new Promise((resolve) => {
      const { execFile } = require('child_process');
      execFile('taskkill.exe', ['/F', '/IM', 'XboxPcAppFT.exe'], { windowsHide: true, timeout: 4000 }, () => {
        resolve({ success: true });
      });
    });
  }

  terminateXboxProcesses() {
    console.log('[Injector] Closing Xbox App UI & FT processes...');
    try {
      const { spawnSync } = require('child_process');
      spawnSync('taskkill.exe', [
        '/F',
        '/IM', 'XboxPcApp.exe',
        '/IM', 'Xbox.exe',
        '/IM', 'XboxPcAppCE.exe',
        '/IM', 'XboxPcAppFeO.exe',
        '/IM', 'XboxPcAppFT.exe'
      ], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async terminateXboxProcessesAsync() {
    console.log('[Injector] Closing Xbox App UI & FT processes (async)...');
    return new Promise((resolve) => {
      const { execFile } = require('child_process');
      execFile('taskkill.exe', [
        '/F',
        '/IM', 'XboxPcApp.exe',
        '/IM', 'Xbox.exe',
        '/IM', 'XboxPcAppCE.exe',
        '/IM', 'XboxPcAppFeO.exe',
        '/IM', 'XboxPcAppFT.exe'
      ], { windowsHide: true, timeout: 5000 }, () => {
        resolve({ success: true });
      });
    });
  }

  // Stop ONLY msedgewebview2.exe processes belonging to Microsoft.GamingApp_8wekyb3d8bbwe
  // (never use taskkill /T, which would also kill apps/games launched from the Xbox App).
  async terminateXboxWebView2Async() {
    return new Promise((resolve) => {
      const { execFile } = require('child_process');
      const psCmd = "Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | Where-Object { $_.CommandLine -like '*Microsoft.GamingApp_8wekyb3d8bbwe*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
      execFile('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', psCmd], {
        windowsHide: true,
        timeout: 4000
      }, () => {
        resolve({ success: true });
      });
    });
  }

  async waitForXboxUiExit(timeoutMs = 2500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const uiRunning = await this.isXboxAppRunningAsync();
      const ftRunning = await this.isXboxFtRunningAsync();
      if (!uiRunning && !ftRunning) return true;
      await new Promise(r => setTimeout(r, 150));
    }
    return !(await this.isXboxAppRunningAsync());
  }

  async waitForXboxFtExit(timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!(await this.isXboxFtRunningAsync())) return true;
      await new Promise(r => setTimeout(r, 120));
    }
    return !(await this.isXboxFtRunningAsync());
  }

  async launchXboxApp() {
    let launched = false;
    try {
      const expProc = spawn('explorer.exe', ['xbox:'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      expProc.on('error', () => {});
      expProc.unref();
      launched = true;
    } catch (e) {}

    if (!launched) {
      try {
        const cmdProc = spawn('cmd.exe', ['/c', 'start', '', 'xbox:'], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true
        });
        cmdProc.on('error', () => {});
        cmdProc.unref();
      } catch (e) {}
    }

    await new Promise(r => setTimeout(r, 500));
    return launched;
  }

  async restartXboxApp() {
    console.log('[Injector] Refreshing Xbox PC App UI & artwork cache safely...');
    try {
      await this.terminateXboxProcessesAsync();
      await this.waitForXboxUiExit(3500);
      await this.terminateXboxWebView2Async();
      // Allow Xbox WebView2 processes to fully release file locks on EBWebView HTTP cache files
      await new Promise(r => setTimeout(r, 350));
      await this.flushPendingManifestUpdates();
      await this.clearImageCache({ allowWebViewHttpCache: true });
      await new Promise(r => setTimeout(r, 400));
      await this.launchXboxApp();
      return { success: true, message: 'Xbox PC App refreshed safely (Gaming Services untouched).' };
    } catch (err) {
      console.error('[Injector] Error restarting Xbox App:', err.message);
      return { success: false, error: err.message };
    }
  }

  // Create Xbox Grid Sync's own backup directories inside %APPDATA%\XboxGridSync
  ensureDirectories() {
    if (!fs.existsSync(this.backupsDir)) {
      fs.mkdirSync(this.backupsDir, { recursive: true });
    }
    if (!fs.existsSync(this.manifestBackupsDir)) {
      fs.mkdirSync(this.manifestBackupsDir, { recursive: true });
    }
  }

  _readJsonFile(filePath, fallback) {
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf8').trim().replace(/^\uFEFF/, '');
        if (raw) return JSON.parse(raw);
      }
    } catch (e) {}
    return fallback;
  }

  _writeJsonFileAtomic(filePath, data) {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  }

  getBackupIndex() {
    return this._readJsonFile(this.backupIndexPath, {});
  }

  _recordBackupIndex(safeKey, entry) {
    this.ensureDirectories();
    const index = this.getBackupIndex();
    if (!index[safeKey]) {
      index[safeKey] = entry;
      this._writeJsonFileAtomic(this.backupIndexPath, index);
    }
  }

  getOriginalManifestPaths() {
    return this._readJsonFile(this.originalManifestPathsFile, {});
  }

  _recordOriginalManifestPath(manifestPath, entryKey, originalImagePath, meta = {}) {
    this.ensureDirectories();
    const map = this.getOriginalManifestPaths();
    const key = `${manifestPath.toLowerCase()}::${String(entryKey).toLowerCase()}`;
    if (!map[key]) {
      map[key] = {
        manifestPath,
        entryKey,
        originalImagePath: originalImagePath !== undefined && originalImagePath !== null ? String(originalImagePath) : '',
        title: meta.title || null,
        gameId: meta.gameId || null,
        savedAt: new Date().toISOString()
      };
      this._writeJsonFileAtomic(this.originalManifestPathsFile, map);
    }
  }

  getPendingManifestUpdates() {
    const data = this._readJsonFile(this.pendingManifestUpdatesPath, []);
    return Array.isArray(data) ? data : [];
  }

  queuePendingManifestUpdate({ manifestPath, entryKey, imagePath, previousImagePath = null, title = null, gameId = null, isRevert = false }) {
    if (!manifestPath || !entryKey) return;
    const queue = this.getPendingManifestUpdates();
    const normManifest = manifestPath.toLowerCase();
    const normEntry = String(entryKey).toLowerCase();
    const filtered = queue.filter(
      (item) => !(String(item.manifestPath || '').toLowerCase() === normManifest && String(item.entryKey || '').toLowerCase() === normEntry)
    );
    filtered.push({
      manifestPath,
      entryKey,
      imagePath: imagePath !== undefined && imagePath !== null ? String(imagePath) : '',
      previousImagePath: previousImagePath || null,
      title,
      gameId,
      isRevert: !!isRevert,
      queuedAt: new Date().toISOString()
    });
    this._writeJsonFileAtomic(this.pendingManifestUpdatesPath, filtered);
  }

  _backupManifestFile(manifestPath) {
    if (!fs.existsSync(manifestPath)) return;
    this.ensureDirectories();
    const isApps = manifestPath.toLowerCase().includes(path.join('localstate', 'customlibrarymanagement').toLowerCase());
    const prefix = isApps ? 'CustomApps' : 'CustomGames';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupFile = path.join(this.manifestBackupsDir, `${prefix}_${stamp}.manifest`);
    fs.copyFileSync(manifestPath, backupFile);

    // Keep last 10 backups per manifest type
    try {
      const files = fs.readdirSync(this.manifestBackupsDir)
        .filter((f) => f.startsWith(`${prefix}_`) && f.endsWith('.manifest'))
        .sort()
        .reverse();
      for (const oldFile of files.slice(10)) {
        try { fs.unlinkSync(path.join(this.manifestBackupsDir, oldFile)); } catch (e) {}
      }
    } catch (e) {}
  }

  _findManifestEntryObject(root, entryKey) {
    if (!root || !root.gameCache) return null;
    const targetRaw = String(entryKey || '').trim();
    const targetLower = targetRaw.toLowerCase();
    const targetNoBraces = targetLower.replace(/[{}]/g, '');

    if (Array.isArray(root.gameCache.games)) {
      return root.gameCache.games.find((it) => {
        if (!it || typeof it !== 'object') return false;
        const idLower = String(it.id || '').toLowerCase().trim();
        return idLower === targetLower || idLower.replace(/[{}]/g, '') === targetNoBraces;
      }) || null;
    }

    if (Array.isArray(root.gameCache)) {
      return root.gameCache.find((it) => {
        if (!it || typeof it !== 'object') return false;
        const idLower = String(it.id || '').toLowerCase().trim();
        return idLower === targetLower || idLower.replace(/[{}]/g, '') === targetNoBraces;
      }) || null;
    }

    if (typeof root.gameCache === 'object') {
      for (const [k, v] of Object.entries(root.gameCache)) {
        if (k === 'version' || !v || typeof v !== 'object') continue;
        const kLower = k.toLowerCase().trim();
        const idLower = String(v.id || '').toLowerCase().trim();
        if (
          kLower === targetLower ||
          kLower.replace(/[{}]/g, '') === targetNoBraces ||
          idLower === targetLower ||
          idLower.replace(/[{}]/g, '') === targetNoBraces
        ) {
          return v;
        }
      }
    }

    return null;
  }

  // Safely flush queued CustomLibraryManagement.manifest imagePath updates.
  // Strictly refuses to write while any Xbox App UI process is running, and stops XboxPcAppFT.exe first so memory state doesn't overwrite disk.
  async flushPendingManifestUpdates() {
    const queue = this.getPendingManifestUpdates();
    if (queue.length === 0) {
      return { flushed: 0, deferred: false };
    }

    if (await this.isXboxAppRunningAsync()) {
      console.log(`[Injector] Xbox PC App is active — keeping ${queue.length} manifest update(s) queued until exit.`);
      return { flushed: 0, deferred: true };
    }

    if (await this.isXboxFtRunningAsync()) {
      console.log('[Injector] Stopping XboxPcAppFT.exe before updating custom shortcut manifest...');
      await this.stopXboxFtProcessAsync();
      await this.waitForXboxFtExit(2000);
    }

    const byManifest = new Map();
    for (const item of queue) {
      if (!item || !item.manifestPath || !item.entryKey) continue;
      const mPath = item.manifestPath;
      if (!byManifest.has(mPath)) byManifest.set(mPath, []);
      byManifest.get(mPath).push(item);
    }

    let flushed = 0;
    const remaining = [];

    for (const [manifestPath, updates] of byManifest.entries()) {
      if (!fs.existsSync(manifestPath)) {
        continue; // Manifest removed (e.g. app reset)
      }

      let tmpPath = null;
      try {
        const raw = fs.readFileSync(manifestPath, 'utf8').trim().replace(/^\uFEFF/, '');
        if (!raw) {
          remaining.push(...updates);
          continue;
        }
        const root = JSON.parse(raw);
        let modified = false;

        for (const u of updates) {
          const entry = this._findManifestEntryObject(root, u.entryKey);
          if (!entry) {
            continue; // Entry no longer in manifest; drop from queue
          }
          if (!u.isRevert && !/xgs-custom-/i.test(String(entry.imagePath || ''))) {
            this._recordOriginalManifestPath(manifestPath, u.entryKey, entry.imagePath, {
              title: u.title || entry.title,
              gameId: u.gameId
            });
          }
          if (entry.imagePath !== u.imagePath) {
            entry.imagePath = u.imagePath;
            modified = true;
          }
          flushed++;
        }

        if (modified) {
          this._backupManifestFile(manifestPath);
          tmpPath = `${manifestPath}.xgstmp`;
          fs.writeFileSync(tmpPath, JSON.stringify(root, null, 2), 'utf8');
          fs.renameSync(tmpPath, manifestPath);
          tmpPath = null;
          console.log(`[Injector] Safely updated imagePath in ${manifestPath}`);
        }
      } catch (err) {
        console.warn(`[Injector] Failed updating manifest ${manifestPath}:`, err.message);
        if (tmpPath && fs.existsSync(tmpPath)) {
          try { fs.unlinkSync(tmpPath); } catch (e) {}
        }
        remaining.push(...updates);
      }
    }

    this._writeJsonFileAtomic(this.pendingManifestUpdatesPath, remaining);
    return { flushed, deferred: false, remaining: remaining.length };
  }

  // Safely clear loose non-database thumbnail files inside LocalCache\ImageCache
  // (and optionally WebView2 HTTP Cache when UI is closed).
  // Never terminates processes and never deletes SQLite DBs, AsyncCache.db, or WebView2 Code Cache.
  async clearImageCache(options = {}) {
    const allowWebViewHttpCache = (typeof options === 'object' && options !== null) ? !!options.allowWebViewHttpCache : false;
    const running = await this.isXboxAppRunningAsync();

    // 1. Purge loose thumbnail files only (ALWAYS skip SQLite database files whether running or closed)
    try {
      if (fs.existsSync(this.imageCacheDir)) {
        const files = await fs.promises.readdir(this.imageCacheDir);
        const dbPattern = /\.(db|db-wal|db-shm|sqlite|sqlite3|journal|lock)$/i;
        for (const file of files) {
          if (dbPattern.test(file) || /^imagecache\.db/i.test(file)) {
            continue;
          }
          try {
            await fs.promises.unlink(path.join(this.imageCacheDir, file));
          } catch (e) {}
        }
      }
    } catch (err) {
      console.warn('[Injector] Could not purge ImageCache:', err.message);
    }

    if (running) {
      return;
    }

    // 2. Purge Edge WebView2 HTTP/GPU/Service Worker image caches only when explicitly requested and UI is closed
    // (Preserves SQLite DBs, Code Cache, Local Storage, IndexedDB, Cookies, and Login Data.)
    if (allowWebViewHttpCache) {
      const webViewDirs = [
        this.ebWebViewCacheDir,
        this.wcfWebViewCacheDir,
        this.ebWebViewGpuCacheDir,
        this.wcfWebViewGpuCacheDir,
        this.ebWebViewSwCacheDir,
        this.wcfWebViewSwCacheDir
      ];
      for (const wDir of webViewDirs) {
        if (fs.existsSync(wDir)) {
          try {
            const files = await fs.promises.readdir(wDir);
            for (const f of files) {
              try {
                const fullF = path.join(wDir, f);
                await fs.promises.rm(fullF, { recursive: true, force: true });
              } catch (e) {}
            }
          } catch (e) {}
        }
      }
    }
  }

  // Normalize msgamecatalog-local://, file:///, relative, or absolute Xbox image paths into a local filesystem path
  normalizeXboxImagePath(rawPath, manifestDir = null) {
    if (!rawPath || typeof rawPath !== 'string') return null;
    let cleaned = rawPath.trim();
    if (!cleaned) return null;

    if (/^msgamecatalog-local:\/\/image\//i.test(cleaned)) {
      let subPath = cleaned.replace(/^msgamecatalog-local:\/\/image\//i, '').split(/[?#]/)[0];
      try { subPath = decodeURIComponent(subPath); } catch (e) {}
      cleaned = path.join(this.packagePath, 'LocalState', subPath.replace(/\//g, path.sep));
    } else if (/^file:\/\//i.test(cleaned)) {
      try {
        const { fileURLToPath } = require('url');
        cleaned = fileURLToPath(cleaned.split(/[?#]/)[0]);
      } catch (e) {
        cleaned = cleaned.replace(/^file:\/\/\//i, '').split(/[?#]/)[0].replace(/\//g, path.sep);
      }
    } else if (!path.isAbsolute(cleaned) && manifestDir) {
      cleaned = path.resolve(manifestDir, cleaned);
    }

    const lower = cleaned.toLowerCase();
    if (lower.endsWith('.exe') || lower.endsWith('.ico')) {
      return null;
    }
    return cleaned;
  }

  _customImageFileName(rawId) {
    const alnum = String(rawId || 'app').replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'app';
    return `xgs-custom-${alnum}.png`;
  }

  // Locate an existing shortcut manifest file in ExternalAppShortcut for a game
  findShortcutManifest(game) {
    if (!game || !fs.existsSync(this.externalShortcutDir)) return null;
    try {
      if (game.shortcutManifestPath && fs.existsSync(game.shortcutManifestPath)) {
        return game.shortcutManifestPath;
      }
      const cleanTitle = (game.title || '').toLowerCase().trim();
      const origId = String(game.originalId || game.id || '').toLowerCase().trim().replace(/[{}]/g, '');
      const safeId = vault.sanitizeIdentifier(game.id || game.title).toLowerCase();
      const targetInstallPath = (game.installPath || '').toLowerCase().trim().replace(/\\/g, '/');

      const files = fs.readdirSync(this.externalShortcutDir);
      for (const sFile of files) {
        if (!sFile.endsWith('.json') && !sFile.endsWith('.manifest')) continue;
        const fullSPath = path.join(this.externalShortcutDir, sFile);
        try {
          const sRaw = fs.readFileSync(fullSPath, 'utf8').trim().replace(/^\uFEFF/, '');
          if (!sRaw) continue;
          const sParsed = JSON.parse(sRaw);
          if (sParsed.isDeleted || sParsed.deleted || sParsed.disabled || sParsed.enabled === false) {
            continue;
          }
          const pId = String(sParsed.id || '').toLowerCase().trim().replace(/[{}]/g, '');
          const pTitle = String(sParsed.title || sParsed.name || '').toLowerCase().trim();
          const pTarget = String(sParsed.targetPath || sParsed.installPath || sParsed.executablePath || '').toLowerCase().trim().replace(/\\/g, '/');

          if ((pId && (pId === origId || pId === safeId || `shortcut_${pId}` === safeId)) ||
              (cleanTitle && pTitle === cleanTitle) ||
              (targetInstallPath && pTarget && pTarget === targetInstallPath)) {
            return fullSPath;
          }
        } catch (e) {}
      }
    } catch (e) {}
    return null;
  }

  // Write file with retry logic without busy-wait blocking the main thread
  writeFileWithRetry(filePath, buffer, maxRetries = 2) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        fs.writeFileSync(filePath, buffer);
        return true;
      } catch (err) {
        if (attempt === maxRetries) {
          throw err;
        }
      }
    }
    return false;
  }

  // Find a live shortcut/custom entry across CustomLibraryManagement (Apps & Games) and ExternalAppShortcut
  // so newly added or re-added shortcuts (even with empty imagePath or new UUIDs) are matched reliably.
  findLiveClmShortcutMatch(game) {
    if (!game) return null;
    const targetTitle = (game.title || '').toLowerCase().trim();
    const targetTitleNorm = targetTitle.replace(/[^a-z0-9]/g, '');
    const targetInstall = (game.installPath || '').toLowerCase().trim().replace(/\\/g, '/');
    const targetExec = (game.executableName || '').toLowerCase().trim();
    const targetCombined = (targetInstall && targetExec && !targetExec.includes('!'))
      ? path.join(game.installPath, game.executableName).toLowerCase().replace(/\\/g, '/')
      : targetInstall;
    const origId = String(game.originalId || '').toLowerCase().trim().replace(/[{}]/g, '');
    const gameId = String(game.id || '').toLowerCase().trim().replace(/[{}]/g, '');
    const safeId = vault.sanitizeIdentifier(game.id || game.title);
    const entryKeyHint = String(game.manifestEntryKey || '').toLowerCase().trim().replace(/[{}]/g, '');

    // 1. Check CustomLibraryManagement manifests (Apps under LocalState first, then Games under ThirdPartyLibraries)
    const candidateDirs = [this.altCustomLibraryDir, this.customLibraryDir];
    for (const dir of candidateDirs) {
      const manifestCandidates = [
        path.join(dir, 'CustomLibraryManagement.manifest'),
        path.join(dir, 'CustomLibraryManagement.json')
      ];

      for (const mPath of manifestCandidates) {
        if (!fs.existsSync(mPath)) continue;
        try {
          const raw = fs.readFileSync(mPath, 'utf8').trim().replace(/^\uFEFF/, '');
          if (!raw) continue;
          const root = JSON.parse(raw);
          if (!root || !root.gameCache) continue;

          let entries = [];
          if (Array.isArray(root.gameCache.games)) {
            entries = root.gameCache.games.map((v) => ({ ...v, _mapKey: v && v.id }));
          } else if (Array.isArray(root.gameCache)) {
            entries = root.gameCache.map((v) => ({ ...v, _mapKey: v && v.id }));
          } else if (typeof root.gameCache === 'object') {
            for (const [k, v] of Object.entries(root.gameCache)) {
              if (k === 'version') continue;
              if (v && typeof v === 'object') entries.push({ ...v, _mapKey: k });
            }
          }

          for (const item of entries) {
            if (item.isDeleted || item.deleted || item.hidden || item.disabled || item.enabled === false ||
                item.status === 'deleted' || item.status === 'removed' ||
                item.state === 'deleted' || item.state === 'uninstalled' || item.isInstalled === false) {
              continue;
            }
            const entryKey = String(item._mapKey || item.id || '').trim();
            const itemRawId = String(item.id || item._mapKey || '').trim();
            const itemKey = entryKey.toLowerCase().replace(/[{}]/g, '');
            const itemIdNorm = itemRawId.toLowerCase().replace(/[{}]/g, '');
            const itemTitle = (item.title || item.name || item.displayName || '').toLowerCase().trim();
            const itemTitleNorm = itemTitle.replace(/[^a-z0-9]/g, '');
            const itemInstall = (item.installLocation || item.installPath || '').toLowerCase().trim().replace(/\\/g, '/');
            const itemExec = (item.executableName || '').toLowerCase().trim();
            const itemCombined = (itemInstall && itemExec && !itemExec.includes('!'))
              ? path.join(item.installLocation || item.installPath, item.executableName).toLowerCase().replace(/\\/g, '/')
              : itemInstall;

            const isIdMatch = (entryKeyHint && (itemKey === entryKeyHint || itemIdNorm === entryKeyHint)) ||
              (itemKey && (itemKey === origId || itemKey === gameId || itemKey === safeId || `shortcut_${itemKey}` === gameId)) ||
              (itemIdNorm && (itemIdNorm === origId || itemIdNorm === gameId || `shortcut_${itemIdNorm}` === gameId));

            const isMatch = isIdMatch ||
              (targetTitle && itemTitle === targetTitle) ||
              (targetTitleNorm && targetTitleNorm.length >= 2 && itemTitleNorm === targetTitleNorm) ||
              (targetInstall && itemInstall && (itemInstall === targetInstall || itemCombined === targetInstall || itemInstall === targetCombined || itemCombined === targetCombined)) ||
              (targetExec && targetExec.includes('!') && itemExec === targetExec);

            if (isMatch) {
              const currentManifestImagePath = typeof item.imagePath === 'string' ? item.imagePath : (typeof item.iconPath === 'string' ? item.iconPath : '');
              const previousImagePath = this.normalizeXboxImagePath(currentManifestImagePath, dir);
              const dedicatedName = this._customImageFileName(itemRawId || entryKey || safeId);
              const dedicatedPath = path.join(this.clmImagesDir, dedicatedName);

              // Check if manifest already points at our dedicated xgs-custom-* cover
              const alreadyPointsToOwn = previousImagePath && /^xgs-custom-/i.test(path.basename(previousImagePath));
              const imagePath = alreadyPointsToOwn ? previousImagePath : dedicatedPath;
              const needsManifestUpdate = !alreadyPointsToOwn || !currentManifestImagePath;

              return {
                imagePath,
                previousImagePath,
                liveId: itemRawId || entryKey || safeId,
                entryKey: entryKey || itemRawId,
                manifestDir: dir,
                manifestPath: mPath,
                currentManifestImagePath,
                needsManifestUpdate,
                isClmManifest: true
              };
            }
          }
        } catch (e) {}
      }
    }

    // 2. Check ExternalAppShortcut manifests (read-only lookup)
    const shortcutManifest = this.findShortcutManifest(game);
    if (shortcutManifest && fs.existsSync(shortcutManifest)) {
      try {
        const sRaw = fs.readFileSync(shortcutManifest, 'utf8').trim().replace(/^\uFEFF/, '');
        const sParsed = JSON.parse(sRaw);
        const sId = String(sParsed.id || path.parse(shortcutManifest).name).trim();
        const normalized = this.normalizeXboxImagePath(sParsed.iconPath || sParsed.imagePath, this.externalShortcutDir);
        if (normalized) {
          return {
            imagePath: normalized,
            previousImagePath: normalized,
            liveId: sId,
            entryKey: sId,
            manifestDir: this.externalShortcutDir,
            manifestPath: null,
            currentManifestImagePath: sParsed.iconPath || sParsed.imagePath || '',
            needsManifestUpdate: false,
            isClmManifest: false
          };
        }
        const safeShortcutId = vault.sanitizeIdentifier(`shortcut_${sId}`);
        return {
          imagePath: path.join(this.externalShortcutDir, `${safeShortcutId}.png`),
          previousImagePath: null,
          liveId: sId,
          entryKey: sId,
          manifestDir: this.externalShortcutDir,
          manifestPath: null,
          currentManifestImagePath: '',
          needsManifestUpdate: false,
          isClmManifest: false
        };
      } catch (e) {}
    }

    return null;
  }

  // Resolves the exact active thumbnail cache path registered in CustomLibraryManagement or ExternalAppShortcut
  resolveClmActiveThumbnailPath(game) {
    const match = this.findLiveClmShortcutMatch(game);
    return match ? match.imagePath : null;
  }

  // Resolve a third-party provider entry's live imagePath from ThirdPartyLibraries\<prov>\<prov>.manifest (or .json)
  // only when it resolves inside this.packagePath (never remote URLs or .exe/.ico).
  findLiveProviderImagePath(game) {
    if (!game) return null;
    const launcher = (game.launcher || '').toLowerCase();
    const provMap = {
      steam: 'steam',
      epic: 'epic',
      gog: 'gog',
      ubi: 'ubi',
      ubisoft: 'ubi',
      ea: 'ea',
      bnet: 'bnet'
    };
    const provDirName = provMap[launcher];
    if (!provDirName) return null;

    const provDir = path.join(this.thirdPartyDir, provDirName);
    const manifestCandidates = [
      path.join(provDir, `${provDirName}.manifest`),
      path.join(provDir, `${provDirName}.json`)
    ];

    const candidateIds = new Set();
    const rawIds = [game.appId, game.originalId, game.externalPlatformId, game.id, game.gameId].filter(Boolean);
    for (const r of rawIds) {
      const s = String(r).toLowerCase().trim();
      if (!s) continue;
      candidateIds.add(s);
      candidateIds.add(s.replace(/^(steam|epic|gog|ubi|ea|bnet)[_:]/, ''));
    }
    if (candidateIds.size === 0) return null;

    const pkgPrefix = path.resolve(this.packagePath).toLowerCase() + path.sep;

    for (const mPath of manifestCandidates) {
      if (!fs.existsSync(mPath)) continue;
      try {
        const raw = fs.readFileSync(mPath, 'utf8').trim().replace(/^\uFEFF/, '');
        if (!raw) continue;
        const root = JSON.parse(raw);
        if (!root || !root.gameCache) continue;

        let entries = [];
        if (Array.isArray(root.gameCache.games)) {
          entries = root.gameCache.games.map((v) => ({ ...v, _mapKey: v && v.id }));
        } else if (Array.isArray(root.gameCache)) {
          entries = root.gameCache.map((v) => ({ ...v, _mapKey: v && v.id }));
        } else if (typeof root.gameCache === 'object') {
          for (const [k, v] of Object.entries(root.gameCache)) {
            if (k === 'version') continue;
            if (v && typeof v === 'object') entries.push({ ...v, _mapKey: k });
          }
        }

        for (const item of entries) {
          const itemIds = [item.id, item._mapKey].filter(Boolean).map((v) => String(v).toLowerCase().trim());
          const matched = itemIds.some((idVal) => {
            if (candidateIds.has(idVal)) return true;
            const stripped = idVal.replace(/^(steam|epic|gog|ubi|ea|bnet)[_:]/, '');
            return candidateIds.has(stripped);
          });
          if (!matched) continue;
          const rawImg = typeof item.imagePath === 'string' ? item.imagePath : '';
          if (!rawImg || /^https?:\/\//i.test(rawImg.trim())) continue;
          const normalized = this.normalizeXboxImagePath(rawImg, provDir);
          if (normalized && path.resolve(normalized).toLowerCase().startsWith(pkgPrefix)) {
            return normalized;
          }
        }
      } catch (e) {}
    }

    return null;
  }

  // Resolve the exact filesystem path that Xbox App expects for a game cover (live-manifest-first)
  resolveTargetImagePath(game) {
    const launcher = (game.launcher || 'custom').toLowerCase();
    const safeId = vault.sanitizeIdentifier(game.id || game.gameId);
    const cachedTarget = typeof game.targetImagePath === 'string' ? game.targetImagePath : '';

    const isCustomOrShortcut = launcher === 'shortcut' ||
                               launcher === 'custom' ||
                               game.source === 'xbox_shortcut' ||
                               game.source === 'user_custom' ||
                               game.source === 'custom_manifest' ||
                               cachedTarget.includes('CustomLibraryManagement') ||
                               cachedTarget.includes('ExternalAppShortcut');

    if (isCustomOrShortcut) {
      const activeClmPath = this.resolveClmActiveThumbnailPath(game);
      if (activeClmPath) {
        return activeClmPath;
      }
    } else {
      const liveProviderPath = this.findLiveProviderImagePath(game);
      if (liveProviderPath) {
        return liveProviderPath;
      }
    }

    if (cachedTarget) {
      const normalized = this.normalizeXboxImagePath(cachedTarget, null);
      if (normalized) {
        return normalized;
      }
      if (isCustomOrShortcut) {
        return path.join(
          game.source === 'xbox_shortcut' || launcher === 'shortcut' ? this.externalShortcutDir : this.clmImagesDir,
          `${safeId}.png`
        );
      }
    }

    if (launcher === 'steam') {
      const appId = game.appId || safeId.replace(/^steam_/i, '');
      return path.join(this.thirdPartyDir, 'steam', `steam_${appId}.png`);
    }
    if (launcher === 'epic') {
      const epicId = game.originalId ? game.originalId.replace(/:/g, '_') : safeId;
      return path.join(this.thirdPartyDir, 'epic', epicId.startsWith('epic_') ? `${epicId}.png` : `epic_${epicId}.png`);
    }
    if (launcher === 'gog') {
      const gogId = game.appId || safeId.replace(/^gog_/i, '');
      return path.join(this.thirdPartyDir, 'gog', `gog_${gogId}.png`);
    }
    if (launcher === 'ubi' || launcher === 'ubisoft') {
      const ubiId = game.appId || safeId.replace(/^ubi_/i, '');
      return path.join(this.thirdPartyDir, 'ubi', `ubi_${ubiId}.png`);
    }
    if (launcher === 'ea') {
      const eaId = game.appId || safeId.replace(/^ea_/i, '');
      return path.join(this.thirdPartyDir, 'ea', `ea_${eaId}.png`);
    }
    if (launcher === 'shortcut' || game.source === 'xbox_shortcut') {
      return path.join(this.externalShortcutDir, `${safeId}.png`);
    }

    return path.join(this.customLibraryDir, `${safeId}.png`);
  }

  // Inject a single game cover from Vault into Xbox App.
  // For custom shortcut entries in CustomLibraryManagement, writes dedicated xgs-custom-<id>.png
  // and safely updates entry.imagePath (immediately if Xbox App is closed, or queued until exit/refresh).
  injectGame(game, options = {}) {
    const { skipCacheClear = false } = options;
    if (!vault.hasCover(game)) {
      throw new Error(`Vault does not contain a cover for game: ${game.title} (${game.id})`);
    }

    this.ensureDirectories();
    this.lastWriteTime = Date.now();

    const launcher = (game.launcher || '').toLowerCase();
    const isCustomOrShortcut = launcher === 'shortcut' ||
                               launcher === 'custom' ||
                               game.source === 'xbox_shortcut' ||
                               game.source === 'user_custom' ||
                               game.source === 'custom_manifest' ||
                               (typeof game.targetImagePath === 'string' && (
                                 game.targetImagePath.includes('CustomLibraryManagement') ||
                                 game.targetImagePath.includes('ExternalAppShortcut')
                               ));

    const liveMatch = isCustomOrShortcut ? this.findLiveClmShortcutMatch(game) : null;
    const coverBuffer = vault.getCoverBuffer(game);
    const targetImagePath = liveMatch ? liveMatch.imagePath : this.resolveTargetImagePath(game);
    const targetDir = path.dirname(targetImagePath);

    // Allow creating ONLY LocalState\CustomLibraryManagement\images when its parent exists
    if (!fs.existsSync(targetDir)) {
      const isClmImagesDir = path.resolve(targetDir).toLowerCase() === path.resolve(this.clmImagesDir).toLowerCase();
      if (isClmImagesDir && fs.existsSync(this.altCustomLibraryDir)) {
        fs.mkdirSync(this.clmImagesDir, { recursive: true });
      } else {
        throw new Error(`Xbox App target directory does not exist yet: ${targetDir}`);
      }
    }

    // Prepare JPEG buffer variant only if target or existing sibling is a JPEG
    const basePathWithoutExt = targetImagePath.replace(/\.(png|jpg|jpeg)$/i, '');
    const pngPath = `${basePathWithoutExt}.png`;
    const v2Path = `${basePathWithoutExt}_v2.png`;
    const jpgPath = `${basePathWithoutExt}.jpg`;
    const targetIsJpg = /\.(jpg|jpeg)$/i.test(targetImagePath);
    const needsJpg = targetIsJpg || fs.existsSync(jpgPath);

    let jpgBuffer = coverBuffer;
    if (needsJpg) {
      try {
        const vaultCoverPath = vault.getCoverPath(game);
        const vaultJpgPath = vaultCoverPath ? path.join(path.dirname(vaultCoverPath), 'cover.jpg') : null;
        let loadedCachedJpg = false;
        if (vaultJpgPath && fs.existsSync(vaultJpgPath)) {
          const rawJpg = fs.readFileSync(vaultJpgPath);
          if (rawJpg.length > 4 && rawJpg[0] === 0xFF && rawJpg[1] === 0xD8) {
            jpgBuffer = rawJpg;
            loadedCachedJpg = true;
          }
        }
        if (!loadedCachedJpg) {
          const { nativeImage } = require('electron');
          const nImg = nativeImage.createFromBuffer(coverBuffer);
          if (!nImg.isEmpty()) {
            jpgBuffer = nImg.toJPEG(95);
            if (vaultJpgPath) {
              try { fs.writeFileSync(vaultJpgPath, jpgBuffer); } catch (e) {}
            }
          }
        }
      } catch (e) {
        jpgBuffer = coverBuffer;
      }
    }

    // 1. Store original backup inside %APPDATA%\XboxGridSync\Backups (never litter .bak files inside Xbox App folders)
    const safeKey = vault.sanitizeIdentifier(game.vaultKey || game.id || game.title);
    const backupPath = path.join(this.backupsDir, `${safeKey}.bak`);
    const backupSource = (liveMatch && liveMatch.previousImagePath && fs.existsSync(liveMatch.previousImagePath))
      ? liveMatch.previousImagePath
      : (fs.existsSync(targetImagePath) ? targetImagePath : null);

    if (!fs.existsSync(backupPath) && backupSource) {
      try {
        fs.copyFileSync(backupSource, backupPath);
        this._recordBackupIndex(safeKey, {
          gameId: game.id,
          vaultKey: game.vaultKey || safeKey,
          title: game.title,
          launcher: game.launcher,
          originalTargetPath: backupSource,
          backupFile: backupPath,
          savedAt: new Date().toISOString()
        });
        console.log(`[Injector] Backed up original artwork to ${backupPath}`);
      } catch (e) {
        console.warn('[Injector] Could not create backup in AppData:', e.message);
      }
    }

    // 2. Write primary target image (plus _v2.png / .jpg ONLY if those files already exist)
    const now = new Date();
    try {
      this.writeFileWithRetry(targetImagePath, targetIsJpg ? jpgBuffer : coverBuffer);
      fs.utimesSync(targetImagePath, now, now);

      if (!targetIsJpg && fs.existsSync(v2Path)) {
        this.writeFileWithRetry(v2Path, coverBuffer);
        fs.utimesSync(v2Path, now, now);
      }
      if (!targetIsJpg && fs.existsSync(jpgPath)) {
        this.writeFileWithRetry(jpgPath, jpgBuffer);
        fs.utimesSync(jpgPath, now, now);
      }
      if (targetIsJpg && fs.existsSync(pngPath)) {
        this.writeFileWithRetry(pngPath, coverBuffer);
        fs.utimesSync(pngPath, now, now);
      }

      // If a custom shortcut previously pointed to an existing PNG/JPG inside CustomLibraryManagement, update it in place too
      if (
        liveMatch &&
        liveMatch.isClmManifest &&
        liveMatch.previousImagePath &&
        liveMatch.previousImagePath.toLowerCase() !== targetImagePath.toLowerCase() &&
        liveMatch.previousImagePath.toLowerCase().includes('customlibrarymanagement') &&
        fs.existsSync(liveMatch.previousImagePath)
      ) {
        const prevIsJpg = /\.(jpg|jpeg)$/i.test(liveMatch.previousImagePath);
        try {
          this.writeFileWithRetry(liveMatch.previousImagePath, prevIsJpg ? jpgBuffer : coverBuffer);
          fs.utimesSync(liveMatch.previousImagePath, now, now);
        } catch (e) {}
      }
    } catch (writeErr) {
      if (this.isXboxAppRunning()) {
        throw new Error('Artwork file is currently locked by Xbox PC App. Click "Refresh Xbox App" to apply.');
      }
      throw writeErr;
    }

    // 3. Queue/apply CustomLibraryManagement.manifest imagePath update when needed (for empty or non-custom imagePath)
    let manifestUpdatePending = false;
    if (liveMatch && liveMatch.isClmManifest && liveMatch.manifestPath && liveMatch.needsManifestUpdate) {
      this.queuePendingManifestUpdate({
        manifestPath: liveMatch.manifestPath,
        entryKey: liveMatch.entryKey,
        imagePath: targetImagePath,
        previousImagePath: liveMatch.previousImagePath,
        title: game.title,
        gameId: game.id
      });

      if (!this.isXboxAppRunning()) {
        // Apply asynchronously in background-safe manner or trigger immediately when caller awaits
        this._flushPendingSyncIfClosed();
      } else {
        manifestUpdatePending = true;
      }
    }

    // 4. Purge loose non-DB thumbnail files from ImageCache (unless part of a batch that clears once at the end)
    if (!skipCacheClear) {
      this.clearImageCache().catch(() => {});
    }

    console.log(`[Injector] Successfully injected artwork for "${game.title}" -> ${targetImagePath}${manifestUpdatePending ? ' (manifest update queued until Xbox App closes/refreshes)' : ''}`);
    return {
      success: true,
      injectedPath: targetImagePath,
      gameId: game.id,
      title: game.title,
      manifestUpdatePending
    };
  }

  _flushPendingSyncIfClosed() {
    if (this.isXboxAppRunning()) return;
    if (this.isXboxFtRunning()) {
      this.stopXboxFtProcess();
    }
    const queue = this.getPendingManifestUpdates();
    if (queue.length === 0) return;

    const byManifest = new Map();
    for (const item of queue) {
      if (!item || !item.manifestPath || !item.entryKey) continue;
      if (!byManifest.has(item.manifestPath)) byManifest.set(item.manifestPath, []);
      byManifest.get(item.manifestPath).push(item);
    }

    const remaining = [];
    for (const [manifestPath, updates] of byManifest.entries()) {
      if (!fs.existsSync(manifestPath)) continue;
      let tmpPath = null;
      try {
        const raw = fs.readFileSync(manifestPath, 'utf8').trim().replace(/^\uFEFF/, '');
        if (!raw) {
          remaining.push(...updates);
          continue;
        }
        const root = JSON.parse(raw);
        let modified = false;
        for (const u of updates) {
          const entry = this._findManifestEntryObject(root, u.entryKey);
          if (!entry) continue;
          if (!u.isRevert && !/xgs-custom-/i.test(String(entry.imagePath || ''))) {
            this._recordOriginalManifestPath(manifestPath, u.entryKey, entry.imagePath, {
              title: u.title || entry.title,
              gameId: u.gameId
            });
          }
          if (entry.imagePath !== u.imagePath) {
            entry.imagePath = u.imagePath;
            modified = true;
          }
        }
        if (modified) {
          this._backupManifestFile(manifestPath);
          tmpPath = `${manifestPath}.xgstmp`;
          fs.writeFileSync(tmpPath, JSON.stringify(root, null, 2), 'utf8');
          fs.renameSync(tmpPath, manifestPath);
          tmpPath = null;
          console.log(`[Injector] Immediately updated imagePath in ${manifestPath}`);
        }
      } catch (err) {
        console.warn(`[Injector] Deferred manifest update for ${manifestPath}:`, err.message);
        if (tmpPath && fs.existsSync(tmpPath)) {
          try { fs.unlinkSync(tmpPath); } catch (e) {}
        }
        remaining.push(...updates);
      }
    }
    this._writeJsonFileAtomic(this.pendingManifestUpdatesPath, remaining);
  }

  // Inject all games that exist in the Vault
  async injectAll(games) {
    this.ensureDirectories();
    const results = {
      total: 0,
      succeeded: 0,
      failed: 0,
      manifestUpdatePending: false,
      errors: []
    };

    for (const game of games) {
      if (vault.hasCover(game)) {
        results.total++;
        try {
          const res = this.injectGame(game, { skipCacheClear: true });
          results.succeeded++;
          if (res.manifestUpdatePending) results.manifestUpdatePending = true;
        } catch (err) {
          results.failed++;
          results.errors.push({ gameId: game.id, title: game.title, error: err.message });
          console.error(`[Injector] Failed to inject "${game.title}":`, err.message);
        }
        await new Promise(r => setImmediate(r));
      }
    }

    if (!(await this.isXboxAppRunningAsync())) {
      await this.flushPendingManifestUpdates();
    }
    await this.clearImageCache();
    return results;
  }

  // Verify whether a vaulted game/shortcut still exists in the Xbox PC App's active manifests
  isGameActiveInXboxApp(entry) {
    if (!entry) return false;
    const launcher = (entry.launcher || '').toLowerCase();
    const isCustomOrShortcut = launcher === 'shortcut' ||
                               launcher === 'custom' ||
                               entry.source === 'xbox_shortcut' ||
                               entry.source === 'custom_manifest' ||
                               entry.source === 'user_custom';

    if (isCustomOrShortcut) {
      return !!(this.findShortcutManifest(entry) || this.resolveClmActiveThumbnailPath(entry));
    }

    const provMap = {
      steam: 'steam',
      epic: 'epic',
      gog: 'gog',
      ubi: 'ubi',
      ubisoft: 'ubi',
      ea: 'ea',
      bnet: 'bnet'
    };
    const provDirName = provMap[launcher];
    if (!provDirName) {
      return !!(this.findShortcutManifest(entry) || this.resolveClmActiveThumbnailPath(entry));
    }

    const provDir = path.join(this.thirdPartyDir, provDirName);
    const manifestCandidates = [
      path.join(provDir, `${provDirName}.manifest`),
      path.join(provDir, `${provDirName}.json`)
    ].filter(p => fs.existsSync(p));

    if (manifestCandidates.length === 0) return true;

    const candidateIds = new Set();
    const rawIds = [entry.appId, entry.originalId, entry.gameId, entry.id].filter(Boolean);
    for (const r of rawIds) {
      const s = String(r).toLowerCase().trim();
      if (!s) continue;
      candidateIds.add(s);
      candidateIds.add(s.replace(/^(steam|epic|gog|ubi|ea|bnet)[_:]/, ''));
    }
    if (candidateIds.size === 0) return true;

    for (const mPath of manifestCandidates) {
      try {
        const raw = fs.readFileSync(mPath, 'utf8').toLowerCase();
        for (const cid of candidateIds) {
          if (cid && raw.includes(cid)) {
            return true;
          }
        }
      } catch (e) {
        return true;
      }
    }

    return false;
  }

  // Inspect a single vaulted game's on-disk target cover and _v2.png / .jpg siblings
  // to detect missing files, overwritten defaults (even same-size), pending manifest updates,
  // and recent external writes (for settle debouncing).
  getCoverRestoreStatus(entry) {
    const result = {
      active: false,
      expectedPath: null,
      liveMatch: null,
      needsImageRestore: false,
      needsManifestUpdate: false,
      recentlyModified: false,
      reason: null
    };
    if (!entry) return result;

    if (!this.isGameActiveInXboxApp(entry)) {
      return result;
    }
    result.active = true;

    const launcher = (entry.launcher || '').toLowerCase();
    const isCustomOrShortcut = launcher === 'shortcut' ||
                               launcher === 'custom' ||
                               entry.source === 'xbox_shortcut' ||
                               entry.source === 'custom_manifest' ||
                               entry.source === 'user_custom';

    const liveMatch = isCustomOrShortcut ? this.findLiveClmShortcutMatch(entry) : null;
    result.liveMatch = liveMatch;
    if (liveMatch && liveMatch.needsManifestUpdate) {
      result.needsManifestUpdate = true;
    }

    const expectedPath = liveMatch ? liveMatch.imagePath : this.resolveTargetImagePath(entry);
    result.expectedPath = expectedPath;
    if (!expectedPath) return result;

    const parentDir = path.dirname(expectedPath);
    const isClmImagesDir = path.resolve(parentDir).toLowerCase() === path.resolve(this.clmImagesDir).toLowerCase();
    if (!fs.existsSync(parentDir) && !(isClmImagesDir && fs.existsSync(this.altCustomLibraryDir))) {
      return result;
    }

    const vaultCoverPath = entry.coverPath && fs.existsSync(entry.coverPath)
      ? entry.coverPath
      : vault.getCoverPath(entry.gameId || entry.id || entry);
    if (!vaultCoverPath || !fs.existsSync(vaultCoverPath)) {
      return result;
    }

    const vaultStat = fs.statSync(vaultCoverPath);
    const basePathWithoutExt = expectedPath.replace(/\.(png|jpg|jpeg)$/i, '');
    const v2Path = `${basePathWithoutExt}_v2.png`;
    const jpgPath = `${basePathWithoutExt}.jpg`;
    const targetIsJpg = /\.(jpg|jpeg)$/i.test(expectedPath);

    const nowMs = Date.now();
    const ownWriteRecent = !!(this.lastWriteTime && (nowMs - this.lastWriteTime < 8000));
    const checkRecentlyModified = (filePath) => {
      if (ownWriteRecent || !filePath) return false;
      try {
        if (!fs.existsSync(filePath)) return false;
        const st = fs.statSync(filePath);
        return (nowMs - st.mtimeMs) < 5000;
      } catch (e) {
        return false;
      }
    };

    const provMap = { steam: 'steam', epic: 'epic', gog: 'gog', ubi: 'ubi', ubisoft: 'ubi', ea: 'ea', bnet: 'bnet' };
    const provDirName = provMap[launcher];
    if (provDirName) {
      const provDir = path.join(this.thirdPartyDir, provDirName);
      if (checkRecentlyModified(path.join(provDir, `${provDirName}.manifest`)) ||
          checkRecentlyModified(path.join(provDir, `${provDirName}.json`))) {
        result.recentlyModified = true;
      }
    }

    const vaultBufCache = { png: null, jpg: null };
    const getVaultPngBuf = () => {
      if (!vaultBufCache.png) {
        try { vaultBufCache.png = fs.readFileSync(vaultCoverPath); } catch (e) {}
      }
      return vaultBufCache.png;
    };
    const getVaultJpgBuf = () => {
      if (vaultBufCache.jpg !== null) return vaultBufCache.jpg;
      const vaultJpgPath = path.join(path.dirname(vaultCoverPath), 'cover.jpg');
      if (fs.existsSync(vaultJpgPath)) {
        try {
          const buf = fs.readFileSync(vaultJpgPath);
          // Only treat cover.jpg as a JPEG cache if it actually starts with JPEG magic bytes (FF D8)
          if (buf.length > 4 && buf[0] === 0xFF && buf[1] === 0xD8) {
            vaultBufCache.jpg = buf;
            return vaultBufCache.jpg;
          }
        } catch (e) {}
      }
      vaultBufCache.jpg = false;
      return false;
    };

    const fileDiffersFromVaultBuf = (diskPath, expectedBuf, expectedSize) => {
      const diskStat = fs.statSync(diskPath);
      if (Math.abs(diskStat.size - expectedSize) > 64) {
        return true;
      }
      if (expectedBuf) {
        const diskBuf = fs.readFileSync(diskPath);
        if (diskBuf.length !== expectedBuf.length || Buffer.compare(diskBuf, expectedBuf) !== 0) {
          return true;
        }
      }
      return false;
    };

    // 1. Primary expectedPath check
    let primaryStat = null;
    if (!fs.existsSync(expectedPath)) {
      result.needsImageRestore = true;
      result.reason = 'missing_primary';
    } else {
      try {
        primaryStat = fs.statSync(expectedPath);
        if (checkRecentlyModified(expectedPath)) result.recentlyModified = true;
        if (targetIsJpg) {
          const vJpg = getVaultJpgBuf();
          if (vJpg) {
            if (fileDiffersFromVaultBuf(expectedPath, vJpg, vJpg.length)) {
              result.needsImageRestore = true;
              result.reason = 'mismatch_primary_jpg';
            }
          } else if (primaryStat.mtimeMs > vaultStat.mtimeMs + 2000 && !ownWriteRecent) {
            result.needsImageRestore = true;
            result.reason = 'newer_primary_jpg';
          }
        } else {
          if (Math.abs(primaryStat.size - vaultStat.size) > 64) {
            result.needsImageRestore = true;
            result.reason = 'size_mismatch_primary';
          } else {
            const vPng = getVaultPngBuf();
            if (vPng && fileDiffersFromVaultBuf(expectedPath, vPng, vPng.length)) {
              result.needsImageRestore = true;
              result.reason = 'bytes_mismatch_primary';
            }
          }
        }
      } catch (e) {}
    }

    // 2. Sibling _v2.png check (Xbox App ImageComponentHelper reads _v2.png when present)
    if (!targetIsJpg && fs.existsSync(v2Path)) {
      try {
        if (checkRecentlyModified(v2Path)) result.recentlyModified = true;
        if (!result.needsImageRestore) {
          const v2Stat = fs.statSync(v2Path);
          if (Math.abs(v2Stat.size - vaultStat.size) > 64) {
            result.needsImageRestore = true;
            result.reason = 'size_mismatch_v2';
          } else {
            const vPng = getVaultPngBuf();
            if (vPng && fileDiffersFromVaultBuf(v2Path, vPng, vPng.length)) {
              result.needsImageRestore = true;
              result.reason = 'bytes_mismatch_v2';
            }
          }
        }
      } catch (e) {}
    }

    // 3. Sibling .jpg check
    if (!targetIsJpg && fs.existsSync(jpgPath)) {
      try {
        const jpgStat = fs.statSync(jpgPath);
        if (checkRecentlyModified(jpgPath)) result.recentlyModified = true;
        if (!result.needsImageRestore) {
          const vJpg = getVaultJpgBuf();
          if (vJpg) {
            if (fileDiffersFromVaultBuf(jpgPath, vJpg, vJpg.length)) {
              result.needsImageRestore = true;
              result.reason = 'mismatch_sibling_jpg';
            }
          } else if (primaryStat && jpgStat.mtimeMs > primaryStat.mtimeMs + 2000 && jpgStat.mtimeMs > vaultStat.mtimeMs + 2000) {
            result.needsImageRestore = true;
            result.reason = 'newer_sibling_jpg';
          }
        }
      } catch (e) {}
    }

    return result;
  }

  // Return deduplicated active Vault entries keyed by resolved expectedPath on disk.
  // When multiple Vault folders map to the same Xbox App cover file, the newest entry wins
  // so stale duplicates can never ping-pong overwrite a user's chosen cover.
  getActiveRestoreEntries() {
    const entries = vault.getAllVaultEntries();
    const byTarget = new Map();

    const getEntryTimestamp = (entry) => {
      if (entry && entry.savedAt) {
        const parsed = Date.parse(entry.savedAt);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
      if (entry && entry.coverPath && fs.existsSync(entry.coverPath)) {
        try {
          return fs.statSync(entry.coverPath).mtimeMs;
        } catch (e) {}
      }
      return 0;
    };

    for (const entry of entries) {
      if (!vault.hasCover(entry.gameId)) continue;
      const gameStub = {
        id: entry.id || entry.gameId,
        gameId: entry.gameId,
        title: entry.title,
        launcher: entry.launcher,
        appId: entry.appId,
        originalId: entry.originalId || null,
        source: entry.source || ((entry.launcher || '').toLowerCase() === 'shortcut' ? 'xbox_shortcut' : null),
        installPath: entry.installPath || '',
        executableName: entry.executableName || '',
        shortcutManifestPath: entry.shortcutManifestPath || null,
        manifestEntryKey: entry.manifestEntryKey || null,
        targetImagePath: entry.targetImagePath || null,
        coverPath: entry.coverPath || null
      };

      const status = this.getCoverRestoreStatus(gameStub);
      if (!status.active || !status.expectedPath) continue;

      const targetKey = path.resolve(status.expectedPath).toLowerCase();
      const ts = getEntryTimestamp(entry);
      const existing = byTarget.get(targetKey);
      if (!existing || ts > existing.ts) {
        byTarget.set(targetKey, { entry, gameStub, status, ts });
      }
    }

    return Array.from(byTarget.values());
  }

  // Restore games from Vault directory entries (surgical when onlyMissing=true, deduplicated so newest cover wins)
  async restoreAllFromVault(options = {}) {
    const { onlyMissing = false, skipManifestFlush = false } = (typeof options === 'object' && options !== null) ? options : {};
    this.ensureDirectories();
    this.lastWriteTime = Date.now();

    const activeEntries = this.getActiveRestoreEntries();
    console.log(`[Injector] Checking ${activeEntries.length} active Vault entries for Xbox App restore (onlyMissing=${onlyMissing})...`);
    let restored = 0;
    const restoredTitles = [];
    const failedTitles = [];
    let manifestUpdatePending = false;
    const xboxRunning = await this.isXboxAppRunningAsync();

    for (const { entry, gameStub, status } of activeEntries) {
      try {
        if (onlyMissing && !status.needsImageRestore && (!status.needsManifestUpdate || xboxRunning)) {
          if (status.needsManifestUpdate && xboxRunning) {
            manifestUpdatePending = true;
          }
          continue;
        }

        const res = this.injectGame(gameStub, { skipCacheClear: true });
        if (res.manifestUpdatePending) manifestUpdatePending = true;
        restored++;
        restoredTitles.push(gameStub.title || gameStub.id);
      } catch (err) {
        failedTitles.push({ title: entry.title || entry.gameId, error: err.message });
        console.warn(`[Injector] Failed restoring ${entry.gameId}:`, err.message);
      }
      await new Promise(r => setImmediate(r));
    }

    if (!skipManifestFlush && !xboxRunning) {
      await this.flushPendingManifestUpdates();
    }
    if (restored > 0) {
      await this.clearImageCache();
    }
    console.log(`[Injector] Restored ${restored}/${activeEntries.length} covers.`);
    return { total: activeEntries.length, restored, manifestUpdatePending, restoredTitles, failedTitles };
  }

  // Check whether an original cover backup (or Vault entry) exists for a game
  hasOriginalBackup(game) {
    if (!game) return false;
    const candidates = [
      game.vaultKey,
      game.id,
      game.originalId,
      vault.resolveVaultKey(game)
    ].filter(Boolean).map((c) => vault.sanitizeIdentifier(c));

    for (const key of candidates) {
      if (fs.existsSync(path.join(this.backupsDir, `${key}.bak`))) {
        return true;
      }
    }

    const origManifests = this.getOriginalManifestPaths();
    const liveMatch = this.findLiveClmShortcutMatch(game);
    if (liveMatch && liveMatch.manifestPath && liveMatch.entryKey) {
      const mKey = `${liveMatch.manifestPath.toLowerCase()}::${String(liveMatch.entryKey).toLowerCase()}`;
      if (origManifests[mKey]) return true;
    }

    return vault.hasCover(game);
  }

  // Restore a single game's original Xbox App cover & revert manifest imagePath if changed
  async restoreOriginalCover(game) {
    if (!game) return { success: false, error: 'No game specified' };

    const candidates = [
      game.vaultKey,
      vault.resolveVaultKey(game),
      game.id,
      game.originalId
    ].filter(Boolean).map((c) => vault.sanitizeIdentifier(c));

    let restoredBackup = false;
    const backupIndex = this.getBackupIndex();
    const liveMatch = this.findLiveClmShortcutMatch(game);
    const targetPath = this.resolveTargetImagePath(game);

    for (const key of candidates) {
      const bakPath = path.join(this.backupsDir, `${key}.bak`);
      if (fs.existsSync(bakPath)) {
        const destPath = (backupIndex[key] && backupIndex[key].originalTargetPath) || targetPath;
        if (destPath && fs.existsSync(path.dirname(destPath))) {
          try {
            fs.copyFileSync(bakPath, destPath);
            restoredBackup = true;
          } catch (e) {
            console.warn(`[Injector] Could not restore backup for ${game.title}:`, e.message);
          }
        }
        try { fs.unlinkSync(bakPath); } catch (e) {}
        break;
      }
    }

    // Revert manifest imagePath if we previously pointed this shortcut to xgs-custom-*.png
    let manifestUpdatePending = false;
    if (liveMatch && liveMatch.manifestPath && liveMatch.entryKey) {
      const origMap = this.getOriginalManifestPaths();
      const mapKey = `${liveMatch.manifestPath.toLowerCase()}::${String(liveMatch.entryKey).toLowerCase()}`;
      if (origMap[mapKey]) {
        const origImagePath = origMap[mapKey].originalImagePath || '';
        this.queuePendingManifestUpdate({
          manifestPath: liveMatch.manifestPath,
          entryKey: liveMatch.entryKey,
          imagePath: origImagePath,
          title: game.title,
          gameId: game.id,
          isRevert: true
        });
        if (await this.isXboxAppRunningAsync()) {
          manifestUpdatePending = true;
        } else {
          await this.flushPendingManifestUpdates();
        }
        delete origMap[mapKey];
        this._writeJsonFileAtomic(this.originalManifestPathsFile, origMap);
      }

      // Remove our xgs-custom-*.png file if it exists
      if (liveMatch.imagePath && /^xgs-custom-/i.test(path.basename(liveMatch.imagePath)) && fs.existsSync(liveMatch.imagePath)) {
        try { fs.unlinkSync(liveMatch.imagePath); } catch (e) {}
      }
    }

    // Remove Vault entry so Update Shield won't re-inject it
    if (typeof vault.removeCover === 'function') {
      vault.removeCover(game);
    }

    // Record this title so Auto-Sync Newly Installed Games respects the manual revert
    try {
      const config = require('./config');
      if (typeof config.addSkippedAutoSyncId === 'function') {
        if (game.id) config.addSkippedAutoSyncId(game.id);
        const vKey = vault.resolveVaultKey(game);
        if (vKey) config.addSkippedAutoSyncId(vKey);
      }
    } catch (e) {}

    await this.clearImageCache();
    return { success: true, restoredBackup, manifestUpdatePending };
  }

  // Global "Undo Everything": restore all original Xbox App covers, revert manifest imagePaths, and disable Update Shield (preserves Vault)
  async undoAllXboxChanges() {
    let restoredCovers = 0;
    let revertedManifests = 0;
    let manifestUpdatePending = false;

    // 1. Disable watcher, scheduler, and auto-restore in config
    try {
      const config = require('./config');
      const watcher = require('./watcher');
      const scheduler = require('./scheduler');
      watcher.stop();
      try { scheduler.unregister(); } catch (e) {}
      config.set({
        autoRestore: false,
        watchEnabled: false,
        taskSchedulerEnabled: false,
        steamBridgeEnabled: false
      });
      try { require('./steamBridge').undo(); } catch (e) {}
    } catch (e) {}

    // 2. Restore all recorded .bak files back to their original Xbox App paths
    const backupIndex = this.getBackupIndex();
    for (const [key, info] of Object.entries(backupIndex)) {
      if (!info || !info.backupFile || !info.originalTargetPath) continue;
      if (fs.existsSync(info.backupFile) && fs.existsSync(path.dirname(info.originalTargetPath))) {
        try {
          fs.copyFileSync(info.backupFile, info.originalTargetPath);
          restoredCovers++;
        } catch (e) {
          console.warn(`[Injector] Undo failed restoring ${info.originalTargetPath}:`, e.message);
        }
      }
    }

    // 3. Revert all recorded manifest imagePaths
    const origMap = this.getOriginalManifestPaths();
    const origEntries = Object.values(origMap);
    for (const item of origEntries) {
      if (!item || !item.manifestPath || !item.entryKey) continue;
      this.queuePendingManifestUpdate({
        manifestPath: item.manifestPath,
        entryKey: item.entryKey,
        imagePath: item.originalImagePath || '',
        title: item.title,
        gameId: item.gameId,
        isRevert: true
      });
      revertedManifests++;
    }

    if (origEntries.length > 0) {
      if (await this.isXboxAppRunningAsync()) {
        manifestUpdatePending = true;
      } else {
        await this.flushPendingManifestUpdates();
      }
    }

    // 4. Delete xgs-custom-*.png files created by Xbox Grid Sync inside CustomLibraryManagement\images
    if (fs.existsSync(this.clmImagesDir)) {
      try {
        const files = fs.readdirSync(this.clmImagesDir);
        for (const f of files) {
          if (/^xgs-custom-/i.test(f)) {
            try { fs.unlinkSync(path.join(this.clmImagesDir, f)); } catch (e) {}
          }
        }
      } catch (e) {}
    }

    // 5. Clear backup tracking files (Vault remains intact)
    if (!manifestUpdatePending) {
      this._writeJsonFileAtomic(this.originalManifestPathsFile, {});
    }

    await this.clearImageCache();
    console.log(`[Injector] Undo complete: ${restoredCovers} covers restored, ${revertedManifests} manifest entries reverted (pending=${manifestUpdatePending}).`);
    return {
      success: true,
      restoredCovers,
      revertedManifests,
      manifestUpdatePending
    };
  }
}

module.exports = new XboxAppInjector();
