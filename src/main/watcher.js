const fs = require('fs');
const path = require('path');
const os = require('os');
const injector = require('./injector');
const config = require('./config');
const vault = require('./vault');
const steamBridge = require('./steamBridge');

const PROVIDER_DIRS = ['steam', 'epic', 'gog', 'ea', 'ubi', 'bnet'];
const PROVIDER_LAUNCHERS = new Set(['STEAM', 'EPIC', 'GOG', 'EA', 'UBISOFT', 'BNET']);
const HEADLESS_REFRESH_COOLDOWN_MS = 10 * 60 * 1000;

class BackgroundWatcher {
  constructor() {
    this.localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    this.targetDir = path.join(
      this.localAppData,
      'Packages',
      'Microsoft.GamingApp_8wekyb3d8bbwe',
      'LocalState',
      'ThirdPartyLibraries'
    );
    this.customLibraryDir = path.join(this.targetDir, 'CustomLibraryManagement');
    this.pollTimer = null;
    this.debounceTimer = null;
    this.deferTimer = null;
    this.pendingRestoreReason = null;
    this.isRestoring = false;
    this.isSyncingNewGames = false;
    this.lastManifestSignatures = new Map();
    this.failedAutoSyncIds = new Set();
    this.onRestoreCallback = null;
    this.onNewGamesCallback = null;
  }

  _getHeadlessRefreshMarkerPath() {
    return path.join(config.baseDir, 'last_headless_refresh.txt');
  }

  _canHeadlessRefresh() {
    try {
      const marker = this._getHeadlessRefreshMarkerPath();
      if (!fs.existsSync(marker)) return true;
      const ts = parseInt(fs.readFileSync(marker, 'utf8').trim(), 10);
      if (!Number.isFinite(ts) || ts <= 0) return true;
      return (Date.now() - ts) >= HEADLESS_REFRESH_COOLDOWN_MS;
    } catch (e) {
      return true;
    }
  }

  _recordHeadlessRefresh() {
    try {
      if (!fs.existsSync(config.baseDir)) {
        fs.mkdirSync(config.baseDir, { recursive: true });
      }
      fs.writeFileSync(this._getHeadlessRefreshMarkerPath(), String(Date.now()), 'utf8');
    } catch (e) {}
  }

  isXboxAppRunning() {
    return injector.isXboxAppRunning();
  }

  scheduleDeferredRestore(reason = 'deferred_restore') {
    this.pendingRestoreReason = reason;
    if (this.deferTimer) {
      return;
    }

    this.deferTimer = setInterval(() => {
      if (!config.get('autoRestore') && !config.get('autoSyncNewGames')) {
        clearInterval(this.deferTimer);
        this.deferTimer = null;
        this.pendingRestoreReason = null;
        console.log('[Watcher] Auto-restore and auto-sync disabled — cancelled deferred restore.');
        return;
      }

      if (this.isXboxAppRunning()) {
        return;
      }

      clearInterval(this.deferTimer);
      this.deferTimer = null;
      const nextReason = this.pendingRestoreReason || 'deferred_restore';
      this.pendingRestoreReason = null;
      console.log(`[Watcher] Xbox PC App closed — executing deferred artwork restore (${nextReason}).`);
      this.executeSilentRestore(nextReason);
    }, 15000);
  }

  setRestoreCallback(cb) {
    this.onRestoreCallback = cb;
  }

  setNewGamesCallback(cb) {
    this.onNewGamesCallback = cb;
  }

  // Ultra-lightweight statSync() check (<0.1ms when unchanged) across third-party launcher manifests
  _getProviderManifestSignatures() {
    const signatures = new Map();
    let changed = false;

    for (const prov of PROVIDER_DIRS) {
      const provDir = path.join(this.targetDir, prov);
      const candidates = [
        path.join(provDir, `${prov}.manifest`),
        path.join(provDir, `${prov}.json`)
      ];
      for (const mPath of candidates) {
        try {
          if (!fs.existsSync(mPath)) continue;
          const st = fs.statSync(mPath);
          const sig = `${Math.floor(st.mtimeMs)}:${st.size}`;
          signatures.set(mPath, sig);
          if (this.lastManifestSignatures.get(mPath) !== sig) {
            changed = true;
          }
        } catch (e) {}
      }
    }

    return { changed, signatures };
  }

  _isSkippedByUser(game, skippedSet) {
    if (!skippedSet || skippedSet.size === 0 || !game) return false;
    const candidates = [
      game.id,
      game.originalId,
      vault.resolveVaultKey(game)
    ].filter(Boolean).map((v) => String(v).trim().toLowerCase());
    return candidates.some((c) => skippedSet.has(c));
  }

  // Detect newly installed Steam/Epic/GOG/EA/Ubisoft/Battle.net games added to Xbox App manifests.
  // Stage 1: Always downloads & saves best 1:1 cover into Vault (safe even while Xbox App is running).
  // Stage 2: Injects into ThirdPartyLibraries immediately if Xbox App is closed, or defers until close.
  async syncNewlyInstalledGames({ reason = 'periodic', forceCheck = false } = {}) {
    if (!config.get('autoSyncNewGames')) {
      return { checked: false, added: 0, injected: 0, deferred: 0, titles: [] };
    }
    if (this.isSyncingNewGames) {
      return { checked: false, skipped: true, added: 0, injected: 0, deferred: 0, titles: [] };
    }

    const { changed, signatures } = this._getProviderManifestSignatures();
    if (!forceCheck && !changed) {
      return { checked: false, added: 0, injected: 0, deferred: 0, titles: [] };
    }

    this.isSyncingNewGames = true;
    try {
      const scanner = require('./scanner');
      const artResolver = require('./artResolver');

      const localIndexes = scanner.buildLocalEnrichmentIndices();
      const rawGames = scanner.scanXboxAppRegistry(localIndexes);
      const skippedSet = new Set(
        (config.get('skippedAutoSyncIds') || []).map((v) => String(v).trim().toLowerCase()).filter(Boolean)
      );

      const candidates = [];
      const seenIds = new Set();

      for (const game of rawGames) {
        const launcher = String(game.launcher || '').toUpperCase();
        if (!PROVIDER_LAUNCHERS.has(launcher)) continue;
        if (seenIds.has(game.id)) continue;
        seenIds.add(game.id);

        if (vault.hasCover(game)) continue;
        if (this._isSkippedByUser(game, skippedSet)) continue;
        if (this.failedAutoSyncIds.has(game.id)) continue;

        candidates.push(game);
      }

      if (candidates.length === 0) {
        this.lastManifestSignatures = signatures;
        return { checked: true, added: 0, injected: 0, deferred: 0, titles: [] };
      }

      console.log(`[Watcher] Detected ${candidates.length} newly installed game(s) (${reason}). Fetching best 1:1 covers...`);

      const xboxRunning = this.isXboxAppRunning();
      let added = 0;
      let injected = 0;
      let deferred = 0;
      const titles = [];

      for (const game of candidates) {
        try {
          // Resolve clean title before searching artwork
          if (scanner.isGenericTitle(game.title)) {
            let resolvedTitle = null;
            if (game.launcher === 'STEAM' && game.appId && localIndexes.steam.has(game.appId)) {
              resolvedTitle = localIndexes.steam.get(game.appId).title;
            } else if (game.launcher === 'EPIC') {
              resolvedTitle = await scanner.resolveEpicGameName(game.externalPlatformId, game.namespace, localIndexes.epic);
            } else if (game.launcher === 'UBISOFT') {
              resolvedTitle = await scanner.getUbisoftGameName(game.externalPlatformId);
            } else if (game.launcher === 'GOG') {
              resolvedTitle = await scanner.resolveGOGGameName(game.externalPlatformId, localIndexes.gog);
            }
            if (resolvedTitle) {
              game.title = resolvedTitle.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
            }
          }

          // Stage 1: Resolve & save master cover into Vault (safe even while Xbox App is open)
          await artResolver.resolveArtwork(game, { ignorePreselected: true });
          added++;
          titles.push(game.title || game.id);

          // Stage 2: Inject cover PNG immediately (safe for ThirdPartyLibraries even while Xbox App is running);
          // defer only if the file is actively locked or needs a manifest flush.
          try {
            const injRes = injector.injectGame(game, { skipCacheClear: true });
            injected++;
            if (injRes && injRes.manifestUpdatePending) {
              this.scheduleDeferredRestore('pending_manifest_flush');
            }
          } catch (injErr) {
            deferred++;
            this.scheduleDeferredRestore('new_game_installed');
            console.warn(`[Watcher] Could not immediately inject "${game.title}", deferred:`, injErr.message);
          }
        } catch (err) {
          this.failedAutoSyncIds.add(game.id);
          console.warn(`[Watcher] Auto-sync failed for "${game.title}" (${game.id}):`, err.message);
        }

        await new Promise(r => setImmediate(r));
      }

      this.lastManifestSignatures = signatures;

      if (injected > 0) {
        await injector.clearImageCache();
      }

      if (added > 0) {
        console.log(`[Watcher] Auto-sync complete: ${added} vaulted, ${injected} injected, ${deferred} deferred.`);
        if (this.onNewGamesCallback) {
          this.onNewGamesCallback({
            reason,
            added,
            injected,
            deferred,
            titles,
            timestamp: new Date().toISOString()
          });
        }
      }

      return { checked: true, added, injected, deferred, titles };
    } catch (err) {
      console.error('[Watcher] Error during auto-sync for new games:', err.message);
      return { checked: true, added: 0, injected: 0, deferred: 0, titles: [], error: err.message };
    } finally {
      this.isSyncingNewGames = false;
    }
  }

  // Handle-free periodic polling: NEVER holds a recursive fs.watch directory handle inside Microsoft.GamingApp_8wekyb3d8bbwe
  start() {
    const enabled = config.get('watchEnabled') || config.get('autoSyncNewGames') || config.get('steamBridgeEnabled') !== false;
    if (!enabled) {
      console.log('[Watcher] Periodic artwork shield, auto-sync & Steam bridge are disabled in config.');
      return;
    }

    this.stop(); // ensure clean state

    console.log('[Watcher] Starting handle-free periodic artwork shield (15s interval, zero directory locks).');
    this.pollTimer = setInterval(async () => {
      if (this.isRestoring) return;

      // Step 0: Keep legacy Steam appcache/appinfo.vdf rebuilt when Steam uses sharded files (<0.1ms when unchanged)
      if (config.get('steamBridgeEnabled') !== false) {
        try { steamBridge.ensureAppInfo(); } catch (e) {}
      }

      if (injector.lastWriteTime && (Date.now() - injector.lastWriteTime < 8000)) return;

      // Always run fast statSync check for newly installed games (Stage 1 Vault save is safe even while Xbox App is open)
      if (config.get('autoSyncNewGames')) {
        await this.syncNewlyInstalledGames({ reason: 'periodic_new_game_check', forceCheck: false });
      }

      if (!config.get('watchEnabled') || !config.get('autoRestore')) return;
      this.executeSilentRestore('periodic_shield_check');
    }, 15000);
  }

  stop() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
      console.log('[Watcher] Periodic artwork shield stopped.');
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.deferTimer) {
      clearInterval(this.deferTimer);
      this.deferTimer = null;
    }
    this.pendingRestoreReason = null;
  }

  async executeSilentRestore(reason = 'unknown') {
    if (this.isRestoring) {
      return { skipped: true, total: 0, restored: 0 };
    }

    const xboxRunning = this.isXboxAppRunning();
    if (!xboxRunning && this.deferTimer) {
      clearInterval(this.deferTimer);
      this.deferTimer = null;
      this.pendingRestoreReason = null;
    }

    this.isRestoring = true;

    try {
      // 0. Ensure Steam compatibility bridge appinfo.vdf is present before checking/restoring covers
      let steamBridgeResult = null;
      if (config.get('steamBridgeEnabled') !== false) {
        try {
          steamBridgeResult = steamBridge.ensureAppInfo();
        } catch (sbErr) {
          console.warn('[Watcher] Steam bridge check warning:', sbErr.message);
        }
      }

      // 0A. Flush queued CustomLibraryManagement.manifest imagePath updates ONLY while Xbox App UI is closed.
      if (!xboxRunning) {
        if (typeof injector.flushPendingManifestUpdates === 'function') {
          await injector.flushPendingManifestUpdates();
        }
      } else if (typeof injector.getPendingManifestUpdates === 'function' && injector.getPendingManifestUpdates().length > 0) {
        this.scheduleDeferredRestore('pending_manifest_flush');
      }

      // 0B. Pick up newly installed Steam/launcher games when auto-sync is enabled
      if (config.get('autoSyncNewGames')) {
        await this.syncNewlyInstalledGames({
          reason,
          forceCheck: reason === 'cli_restore' || reason === 'new_game_installed'
        });
      }

      // Respect autoRestore toggle (manual / explicit reasons still run)
      const isExplicitReason = reason === 'new_game_installed';
      if (!config.get('autoRestore') && !isExplicitReason) {
        return { skipped: true, total: 0, restored: 0, steamBridge: steamBridgeResult };
      }

      // 1. Inspect active vaulted covers (including _v2.png / .jpg siblings) for missing or overwritten artwork
      const entries = vault.getAllVaultEntries();
      if (!entries || entries.length === 0) {
        return { total: 0, restored: 0, steamBridge: steamBridgeResult };
      }

      const inspectEntries = () => {
        let needsImageRestoreCount = 0;
        let needsManifestOnlyCount = 0;
        let anyRecentlyModified = false;

        for (const entry of entries) {
          const status = injector.getCoverRestoreStatus(entry);
          if (!status.active) continue;
          if (status.recentlyModified) anyRecentlyModified = true;
          if (status.needsImageRestore) {
            needsImageRestoreCount++;
          } else if (status.needsManifestUpdate) {
            needsManifestOnlyCount++;
          }
        }
        return { needsImageRestoreCount, needsManifestOnlyCount, anyRecentlyModified };
      };

      let scan = inspectEntries();

      // Settle window: if Steam/Xbox App wrote to manifests or covers within the last 5s,
      // wait 6s so it finishes writing default icons before we restore Vault covers.
      if (scan.needsImageRestoreCount > 0 && scan.anyRecentlyModified && reason !== 'post_settle_restore') {
        if (reason === 'cli_restore') {
          console.log('[Watcher] Detected active Xbox/Steam icon write — waiting 6s for writes to settle...');
          await new Promise(r => setTimeout(r, 6000));
          scan = inspectEntries();
        } else {
          if (this.debounceTimer) clearTimeout(this.debounceTimer);
          console.log(`[Watcher] Detected active Xbox/Steam write (${scan.needsImageRestoreCount} cover(s)) — deferring 6s to settle.`);
          this.debounceTimer = setTimeout(() => {
            this.debounceTimer = null;
            this.executeSilentRestore('post_settle_restore');
          }, 6000);
          return { settling: true, total: entries.length, restored: 0 };
        }
      }

      // NEVER close/reopen the Xbox PC App from the live GUI watcher.
      // Only headless Task Scheduler runs (cli_restore) may close-before-restore, gated by a 10-minute cooldown.
      const shouldCloseAndRefresh =
        reason === 'cli_restore' &&
        xboxRunning &&
        !!config.get('autoRefreshXboxApp') &&
        scan.needsImageRestoreCount > 0 &&
        this._canHeadlessRefresh();

      const needsImmediateManifestFlush = !xboxRunning && scan.needsManifestOnlyCount > 0;
      if (scan.needsImageRestoreCount === 0 && !needsImmediateManifestFlush && !shouldCloseAndRefresh) {
        if (xboxRunning && scan.needsManifestOnlyCount > 0) {
          this.scheduleDeferredRestore('pending_manifest_flush');
        }
        return { total: entries.length, restored: 0, steamBridge: steamBridgeResult };
      }

      let result;
      let autoRefreshed = false;

      if (shouldCloseAndRefresh) {
        // Close Xbox PC App UI + ONLY Xbox's own WebView2 processes FIRST so Home-page recent tiles release locks
        console.log(`[Watcher] Closing Xbox PC App before restoring ${scan.needsImageRestoreCount} cover(s) and refreshing caches...`);
        try {
          await injector.terminateXboxProcessesAsync();
          await injector.waitForXboxUiExit(3500);
          if (typeof injector.terminateXboxWebView2Async === 'function') {
            await injector.terminateXboxWebView2Async();
          }
          await new Promise(r => setTimeout(r, 350));
          result = await injector.restoreAllFromVault({
            onlyMissing: true,
            skipManifestFlush: false
          });
          await injector.clearImageCache({ allowWebViewHttpCache: true });
          this._recordHeadlessRefresh();
          await new Promise(r => setTimeout(r, 400));
        } finally {
          // Always relaunch Xbox PC App cleanly even if restore encountered an error
          await injector.launchXboxApp();
          autoRefreshed = true;
        }
      } else {
        console.log(`[Watcher] Detected ${scan.needsImageRestoreCount} missing/overwritten cover(s) (xboxRunning=${xboxRunning}). Restoring from Vault...`);
        result = await injector.restoreAllFromVault({
          onlyMissing: true,
          skipManifestFlush: xboxRunning
        });
      }

      if (result.manifestUpdatePending || (!autoRefreshed && xboxRunning && typeof injector.getPendingManifestUpdates === 'function' && injector.getPendingManifestUpdates().length > 0)) {
        this.scheduleDeferredRestore('pending_manifest_flush');
      }

      if (result.restored > 0 && this.onRestoreCallback) {
        this.onRestoreCallback({
          reason,
          result,
          xboxRunning,
          autoRefreshed,
          timestamp: new Date().toISOString()
        });
      }
      return { ...result, xboxRunning, autoRefreshed, steamBridge: steamBridgeResult };
    } catch (err) {
      console.error('[Watcher] Error during auto-restore:', err.message);
      return { total: 0, restored: 0, error: err.message };
    } finally {
      this.isRestoring = false;
    }
  }
}

module.exports = new BackgroundWatcher();
