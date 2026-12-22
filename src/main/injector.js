const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const vault = require('./vault');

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
    this.wcfWebViewCacheDir = path.join(
      this.packagePath,
      'LocalState',
      'wcf.data',
      'webview.data',
      'EBWebView',
      'Default',
      'Cache'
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
    this.lastWriteTime = 0;
  }

  _hasRunningUiProcess(stdout) {
    if (!stdout) return false;
    const outLower = stdout.toLowerCase();
    return outLower.includes('xboxpcapp.exe') || outLower.includes('xboxpcappce.exe');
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

  getRunningXboxProcesses() {
    try {
      const { spawnSync } = require('child_process');
      const targets = ['XboxPcApp.exe', 'XboxPcAppCE.exe'];
      const res = spawnSync('tasklist.exe', ['/FO', 'CSV', '/NH'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 3000
      });
      if (!res.stdout) return [];
      const outLower = res.stdout.toLowerCase();
      return targets.filter(t => outLower.includes(t.toLowerCase())).map(t => t.replace(/\.exe$/i, ''));
    } catch (err) {
      return [];
    }
  }

  terminateXboxProcesses() {
    console.log('[Injector] Closing Xbox App UI processes...');
    try {
      const { spawnSync } = require('child_process');
      spawnSync('taskkill.exe', [
        '/F',
        '/IM', 'XboxPcApp.exe',
        '/IM', 'Xbox.exe',
        '/IM', 'XboxPcAppCE.exe'
      ], { stdio: 'ignore', windowsHide: true });
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async terminateXboxProcessesAsync() {
    console.log('[Injector] Closing Xbox App UI processes (async)...');
    return new Promise((resolve) => {
      const { execFile } = require('child_process');
      execFile('taskkill.exe', [
        '/F',
        '/IM', 'XboxPcApp.exe',
        '/IM', 'Xbox.exe',
        '/IM', 'XboxPcAppCE.exe'
      ], { windowsHide: true }, () => {
        resolve({ success: true });
      });
    });
  }

  async waitForXboxUiExit(timeoutMs = 2500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const running = await this.isXboxAppRunningAsync();
      if (!running) return true;
      await new Promise(r => setTimeout(r, 150));
    }
    return !(await this.isXboxAppRunningAsync());
  }

  async restartXboxApp() {
    console.log('[Injector] Refreshing Xbox PC App UI & artwork cache safely...');
    try {
      await this.terminateXboxProcessesAsync();
      await this.waitForXboxUiExit(2500);
      await this.clearImageCache({ allowWebViewHttpCache: true });
      await new Promise(r => setTimeout(r, 300));
      spawn('cmd.exe', ['/c', 'start', 'xbox:'], {
        detached: true,
        stdio: 'ignore'
      }).unref();
      return { success: true, message: 'Xbox PC App refreshed safely (Gaming Services untouched).' };
    } catch (err) {
      console.error('[Injector] Error restarting Xbox App:', err.message);
      return { success: false, error: err.message };
    }
  }

  // Only create Xbox Grid Sync's own backup directory — NEVER create folders inside Microsoft.GamingApp_8wekyb3d8bbwe
  ensureDirectories() {
    if (!fs.existsSync(this.backupsDir)) {
      fs.mkdirSync(this.backupsDir, { recursive: true });
    }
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

    // 2. Purge Edge WebView2 HTTP Cache only when explicitly requested and UI is closed
    if (allowWebViewHttpCache) {
      const webViewDirs = [
        this.ebWebViewCacheDir,
        this.wcfWebViewCacheDir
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

  // Locate an existing shortcut manifest file in ExternalAppShortcut for a game
  findShortcutManifest(game) {
    if (!game || !fs.existsSync(this.externalShortcutDir)) return null;
    try {
      if (game.shortcutManifestPath && fs.existsSync(game.shortcutManifestPath)) {
        return game.shortcutManifestPath;
      }
      const cleanTitle = (game.title || '').toLowerCase().trim();
      const origId = String(game.originalId || game.id || '').toLowerCase().trim();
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
          const pId = String(sParsed.id || '').toLowerCase().trim();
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

  // Never mutate Xbox App manifest/shortcut JSON files — Xbox App owns those files exclusively
  updateShortcutManifestIcon() {
    console.log('[Injector] Read-only manifest policy: skipping ExternalAppShortcut JSON mutation.');
  }

  updateCustomManifestGame() {
    console.log('[Injector] Read-only manifest policy: skipping CustomLibraryManagement.manifest mutation.');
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

  // Find a live shortcut/custom entry across CustomLibraryManagement and ExternalAppShortcut
  // so re-added shortcuts with brand-new UUIDs after an Xbox App reset are matched automatically.
  findLiveClmShortcutMatch(game) {
    if (!game) return null;
    const targetTitle = (game.title || '').toLowerCase().trim();
    const targetTitleNorm = targetTitle.replace(/[^a-z0-9]/g, '');
    const targetInstall = (game.installPath || '').toLowerCase().trim().replace(/\\/g, '/');
    const targetExec = (game.executableName || '').toLowerCase().trim();
    const targetCombined = (targetInstall && targetExec)
      ? path.join(game.installPath, game.executableName).toLowerCase().replace(/\\/g, '/')
      : targetInstall;
    const origId = String(game.originalId || '').toLowerCase().trim();
    const gameId = String(game.id || '').toLowerCase().trim();
    const safeId = vault.sanitizeIdentifier(game.id || game.title);

    // 1. Check CustomLibraryManagement manifests (native LocalState first, then ThirdPartyLibraries)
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
            entries = root.gameCache.games;
          } else if (Array.isArray(root.gameCache)) {
            entries = root.gameCache;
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
            const itemRawId = String(item._mapKey || item.id || '').trim();
            const itemKey = itemRawId.toLowerCase();
            const itemTitle = (item.title || item.name || item.displayName || '').toLowerCase().trim();
            const itemTitleNorm = itemTitle.replace(/[^a-z0-9]/g, '');
            const itemInstall = (item.installLocation || item.installPath || '').toLowerCase().trim().replace(/\\/g, '/');
            const itemExec = (item.executableName || '').toLowerCase().trim();
            const itemCombined = (itemInstall && itemExec)
              ? path.join(item.installLocation || item.installPath, item.executableName).toLowerCase().replace(/\\/g, '/')
              : itemInstall;

            const isMatch = (itemKey && (itemKey === origId || itemKey === gameId || itemKey === safeId || `shortcut_${itemKey}` === gameId)) ||
                            (targetTitle && itemTitle === targetTitle) ||
                            (targetTitleNorm && targetTitleNorm.length >= 2 && itemTitleNorm === targetTitleNorm) ||
                            (targetInstall && itemInstall && (itemInstall === targetInstall || itemCombined === targetInstall || itemInstall === targetCombined || itemCombined === targetCombined));

            if (isMatch) {
              const normalized = this.normalizeXboxImagePath(item.imagePath || item.iconPath, dir);
              if (normalized) {
                return { imagePath: normalized, liveId: itemRawId || safeId, manifestDir: dir };
              }
              const keyName = vault.sanitizeIdentifier(itemRawId || safeId);
              const existingCandidates = [
                path.join(dir, 'images', `${keyName}.png`),
                path.join(this.clmImagesDir, `${keyName}.png`),
                path.join(dir, `${keyName}.png`)
              ];
              const found = existingCandidates.find(c => fs.existsSync(c));
              if (found) {
                return { imagePath: found, liveId: itemRawId || safeId, manifestDir: dir };
              }
              const fallbackPath = fs.existsSync(this.clmImagesDir)
                ? path.join(this.clmImagesDir, `${keyName}.png`)
                : path.join(dir, `${keyName}.png`);
              return { imagePath: fallbackPath, liveId: itemRawId || safeId, manifestDir: dir };
            }
          }
        } catch (e) {}
      }
    }

    // 2. Check ExternalAppShortcut manifests
    const shortcutManifest = this.findShortcutManifest(game);
    if (shortcutManifest && fs.existsSync(shortcutManifest)) {
      try {
        const sRaw = fs.readFileSync(shortcutManifest, 'utf8').trim().replace(/^\uFEFF/, '');
        const sParsed = JSON.parse(sRaw);
        const sId = String(sParsed.id || path.parse(shortcutManifest).name).trim();
        const normalized = this.normalizeXboxImagePath(sParsed.iconPath || sParsed.imagePath, this.externalShortcutDir);
        if (normalized) {
          return { imagePath: normalized, liveId: sId, manifestDir: this.externalShortcutDir };
        }
        const safeShortcutId = vault.sanitizeIdentifier(`shortcut_${sId}`);
        return {
          imagePath: path.join(this.externalShortcutDir, `${safeShortcutId}.png`),
          liveId: sId,
          manifestDir: this.externalShortcutDir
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

  // Resolve the exact filesystem path that Xbox App expects for a game cover (live-manifest-first for shortcuts)
  resolveTargetImagePath(game) {
    const launcher = (game.launcher || 'custom').toLowerCase();
    const safeId = vault.sanitizeIdentifier(game.id);
    const cachedTarget = typeof game.targetImagePath === 'string' ? game.targetImagePath : '';

    const isCustomOrShortcut = launcher === 'shortcut' ||
                               launcher === 'custom' ||
                               game.source === 'xbox_shortcut' ||
                               game.source === 'user_custom' ||
                               game.source === 'custom_manifest' ||
                               cachedTarget.includes('CustomLibraryManagement') ||
                               cachedTarget.includes('ExternalAppShortcut');

    // Always resolve custom/shortcut apps against live Xbox App manifests FIRST
    // so re-added shortcuts with brand-new UUIDs after an Xbox App reset are updated immediately.
    if (isCustomOrShortcut) {
      const activeClmPath = this.resolveClmActiveThumbnailPath(game);
      if (activeClmPath) {
        return activeClmPath;
      }
    }

    if (cachedTarget) {
      const normalized = this.normalizeXboxImagePath(cachedTarget, null);
      if (normalized) {
        return normalized;
      }
      if (isCustomOrShortcut) {
        return path.join(
          game.source === 'xbox_shortcut' || launcher === 'shortcut' ? this.externalShortcutDir : this.customLibraryDir,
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

  // Inject a single game cover from Vault into Xbox App WITHOUT touching any manifest, JSON, .bak, or .new files inside the Xbox package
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

    // Never create directories inside Microsoft.GamingApp_8wekyb3d8bbwe
    if (!fs.existsSync(targetDir)) {
      throw new Error(`Xbox App target directory does not exist yet: ${targetDir}`);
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

    // 1. Store backup inside %APPDATA%\XboxGridSync\Backups (NEVER litter .bak files inside Xbox App folders)
    const backupPath = path.join(this.backupsDir, `${vault.sanitizeIdentifier(game.id)}.bak`);
    if (!fs.existsSync(backupPath) && fs.existsSync(targetImagePath)) {
      try {
        fs.copyFileSync(targetImagePath, backupPath);
        console.log(`[Injector] Backed up original artwork to ${backupPath}`);
      } catch (e) {
        console.warn('[Injector] Could not create backup in AppData:', e.message);
      }
    }

    // 2. Write ONLY the primary target image (plus _v2.png / .jpg ONLY if those files already exist)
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
    } catch (writeErr) {
      if (this.isXboxAppRunning()) {
        throw new Error('Artwork file is currently locked by Xbox PC App. Click "Refresh Xbox App" to apply.');
      }
      throw writeErr;
    }

    // 3. For custom/shortcut apps ONLY: update mirror inside LocalState\CustomLibraryManagement\images if it already exists
    if (isCustomOrShortcut && fs.existsSync(this.clmImagesDir)) {
      const mirrorRawId = (liveMatch && liveMatch.liveId) || game.originalId;
      if (mirrorRawId) {
        const safeMirrorId = vault.sanitizeIdentifier(mirrorRawId);
        const mirrorPng = path.join(this.clmImagesDir, `${safeMirrorId}.png`);
        if (mirrorPng.toLowerCase() !== targetImagePath.toLowerCase()) {
          try {
            this.writeFileWithRetry(mirrorPng, coverBuffer);
            fs.utimesSync(mirrorPng, now, now);
          } catch (e) {}
        }
        const mirrorV2 = path.join(this.clmImagesDir, `${safeMirrorId}_v2.png`);
        if (fs.existsSync(mirrorV2) && mirrorV2.toLowerCase() !== targetImagePath.toLowerCase()) {
          try {
            this.writeFileWithRetry(mirrorV2, coverBuffer);
            fs.utimesSync(mirrorV2, now, now);
          } catch (e) {}
        }
      }
    }

    // 4. Purge loose non-DB thumbnail files from ImageCache (unless part of a batch that clears once at the end)
    if (!skipCacheClear) {
      this.clearImageCache().catch(() => {});
    }

    console.log(`[Injector] Successfully injected artwork for "${game.title}" -> ${targetImagePath}`);
    return {
      success: true,
      injectedPath: targetImagePath,
      gameId: game.id,
      title: game.title
    };
  }

  // Inject all games that exist in the Vault
  async injectAll(games) {
    this.ensureDirectories();
    const results = {
      total: 0,
      succeeded: 0,
      failed: 0,
      errors: []
    };

    for (const game of games) {
      if (vault.hasCover(game)) {
        results.total++;
        try {
          this.injectGame(game, { skipCacheClear: true });
          results.succeeded++;
        } catch (err) {
          results.failed++;
          results.errors.push({ gameId: game.id, title: game.title, error: err.message });
          console.error(`[Injector] Failed to inject "${game.title}":`, err.message);
        }
        await new Promise(r => setImmediate(r));
      }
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

    // If Xbox App has no manifest on disk for this provider, allow restore as safe fallback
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

  // Restore games from Vault directory entries (surgical when onlyMissing=true, handles re-added shortcuts & overwritten covers)
  async restoreAllFromVault(options = {}) {
    const { onlyMissing = false } = (typeof options === 'object' && options !== null) ? options : {};
    this.ensureDirectories();
    this.lastWriteTime = Date.now();

    const entries = vault.getAllVaultEntries();
    console.log(`[Injector] Checking ${entries.length} Vault entries for Xbox App restore (onlyMissing=${onlyMissing})...`);
    let restored = 0;

    for (const entry of entries) {
      try {
        if (vault.hasCover(entry.gameId)) {
          const gameStub = {
            id: entry.gameId,
            title: entry.title,
            launcher: entry.launcher,
            appId: entry.appId,
            originalId: entry.originalId || null,
            source: entry.source || ((entry.launcher || '').toLowerCase() === 'shortcut' ? 'xbox_shortcut' : null),
            installPath: entry.installPath || '',
            executableName: entry.executableName || '',
            shortcutManifestPath: entry.shortcutManifestPath || null,
            targetImagePath: entry.targetImagePath || null
          };

          if (!this.isGameActiveInXboxApp(gameStub)) {
            console.log(`[Injector] Skipping restore for removed/uninstalled Xbox App title "${gameStub.title}" (${gameStub.id})`);
            continue;
          }

          const expectedPath = this.resolveTargetImagePath(gameStub);
          if (!expectedPath || !fs.existsSync(path.dirname(expectedPath))) {
            continue;
          }

          if (onlyMissing) {
            try {
              if (fs.existsSync(expectedPath)) {
                const diskStat = fs.statSync(expectedPath);
                const vaultCoverPath = vault.getCoverPath(entry.gameId);
                const vaultStat = fs.existsSync(vaultCoverPath) ? fs.statSync(vaultCoverPath) : null;
                const sizeMatches = vaultStat ? Math.abs(diskStat.size - vaultStat.size) <= 64 : diskStat.size > 500;
                if (sizeMatches) {
                  continue;
                }
              }
            } catch (e) {}
          }

          this.injectGame(gameStub, { skipCacheClear: true });
          restored++;
        }
      } catch (err) {
        console.warn(`[Injector] Failed restoring ${entry.gameId}:`, err.message);
      }
      await new Promise(r => setImmediate(r));
    }

    if (restored > 0) {
      await this.clearImageCache();
    }
    console.log(`[Injector] Restored ${restored}/${entries.length} covers.`);
    return { total: entries.length, restored };
  }
}

module.exports = new XboxAppInjector();
