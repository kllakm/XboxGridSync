const fs = require('fs');
const path = require('path');
const os = require('os');
const injector = require('./injector');
const config = require('./config');
const vault = require('./vault');

const PROVIDER_DIRS = ['steam', 'epic', 'gog', 'ea', 'ubi', 'bnet'];
const PROVIDER_LAUNCHERS = new Set(['STEAM', 'EPIC', 'GOG', 'EA', 'UBISOFT', 'BNET']);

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

          // Stage 2: Inject immediately if Xbox App is closed, otherwise defer until exit
          if (!xboxRunning && !this.isXboxAppRunning()) {
            try {
              injector.injectGame(game, { skipCacheClear: true });
              injected++;
            } catch (injErr) {
              deferred++;
              this.scheduleDeferredRestore('new_game_installed');
              console.warn(`[Watcher] Could not immediately inject "${game.title}", deferred:`, injErr.message);
            }
          } else {
            deferred++;
            this.scheduleDeferredRestore('new_game_installed');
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
    const enabled = config.get('watchEnabled') || config.get('autoSyncNewGames');
    if (!enabled) {
      console.log('[Watcher] Periodic artwork shield & auto-sync are disabled in config.');
      return;
    }

    this.stop(); // ensure clean state

    console.log('[Watcher] Starting handle-free periodic artwork shield (30s interval, zero directory locks).');
    this.pollTimer = setInterval(async () => {
      if (this.isRestoring) return;
      if (injector.lastWriteTime && (Date.now() - injector.lastWriteTime < 8000)) return;

      // Always run fast statSync check for newly installed games (Stage 1 Vault save is safe even while Xbox App is open)
      if (config.get('autoSyncNewGames')) {
        await this.syncNewlyInstalledGames({ reason: 'periodic_new_game_check', forceCheck: false });
      }

      if (!config.get('watchEnabled') || !config.get('autoRestore')) return;
      if (this.isXboxAppRunning()) return;
      this.executeSilentRestore('periodic_shield_check');
    }, 30000);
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

    if (this.isXboxAppRunning()) {
      console.log(`[Watcher] Xbox PC App is currently active — deferring artwork restore (${reason}) until XboxPcApp.exe closes.`);
      this.scheduleDeferredRestore(reason);
      return { deferred: true, total: 0, restored: 0 };
    }

    if (this.deferTimer) {
      clearInterval(this.deferTimer);
      this.deferTimer = null;
    }
    this.pendingRestoreReason = null;
    this.isRestoring = true;

    try {
      // 0A. Flush any queued CustomLibraryManagement.manifest imagePath updates while Xbox App is closed
      if (typeof injector.flushPendingManifestUpdates === 'function') {
        await injector.flushPendingManifestUpdates();
      }

      // 0B. Pick up newly installed Steam/launcher games when auto-sync is enabled
      if (config.get('autoSyncNewGames')) {
        await this.syncNewlyInstalledGames({
          reason,
          forceCheck: reason === 'cli_restore' || reason === 'new_game_installed'
        });
      }

      // 1. Verify if ANY active vaulted covers are missing, overwritten (size mismatch), or need manifest imagePath updates
      const entries = vault.getAllVaultEntries();
      if (!entries || entries.length === 0) {
        return { total: 0, restored: 0 };
      }

      let needsRestoreCount = 0;
      for (const entry of entries) {
        if (!injector.isGameActiveInXboxApp(entry)) {
          continue;
        }

        const liveMatch = typeof injector.findLiveClmShortcutMatch === 'function'
          ? injector.findLiveClmShortcutMatch(entry)
          : null;
        if (liveMatch && liveMatch.needsManifestUpdate) {
          needsRestoreCount++;
          continue;
        }

        const expectedPath = liveMatch ? liveMatch.imagePath : injector.resolveTargetImagePath(entry);
        if (!expectedPath) {
          continue;
        }

        const parentDir = path.dirname(expectedPath);
        const isClmImagesDir = path.resolve(parentDir).toLowerCase() === path.resolve(injector.clmImagesDir).toLowerCase();
        if (!fs.existsSync(parentDir) && !(isClmImagesDir && fs.existsSync(injector.altCustomLibraryDir))) {
          continue;
        }

        if (!fs.existsSync(expectedPath)) {
          needsRestoreCount++;
          continue;
        }

        try {
          const diskStat = fs.statSync(expectedPath);
          const vaultStat = entry.coverPath && fs.existsSync(entry.coverPath) ? fs.statSync(entry.coverPath) : null;
          if (vaultStat && Math.abs(diskStat.size - vaultStat.size) > 64) {
            needsRestoreCount++;
          }
        } catch (e) {}
      }

      if (needsRestoreCount === 0) {
        return { total: entries.length, restored: 0 };
      }

      console.log(`[Watcher] Detected ${needsRestoreCount} missing or overwritten covers. Shielding and restoring from Vault...`);
      const result = await injector.restoreAllFromVault({ onlyMissing: true });

      if (result.restored > 0 && this.onRestoreCallback) {
        this.onRestoreCallback({ reason, result, timestamp: new Date().toISOString() });
      }
      return result;
    } catch (err) {
      console.error('[Watcher] Error during auto-restore:', err.message);
      return { total: 0, restored: 0, error: err.message };
    } finally {
      this.isRestoring = false;
    }
  }
}

module.exports = new BackgroundWatcher();
