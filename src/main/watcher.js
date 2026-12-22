const fs = require('fs');
const path = require('path');
const os = require('os');
const injector = require('./injector');
const config = require('./config');
const vault = require('./vault');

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
    this.onRestoreCallback = null;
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
      if (!config.get('autoRestore')) {
        clearInterval(this.deferTimer);
        this.deferTimer = null;
        this.pendingRestoreReason = null;
        console.log('[Watcher] Auto-restore disabled — cancelled deferred artwork restore.');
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

  // Handle-free periodic polling: NEVER holds a recursive fs.watch directory handle inside Microsoft.GamingApp_8wekyb3d8bbwe
  start() {
    const enabled = config.get('watchEnabled');
    if (!enabled) {
      console.log('[Watcher] Periodic artwork shield is disabled in config.');
      return;
    }

    this.stop(); // ensure clean state

    console.log('[Watcher] Starting handle-free periodic artwork shield (30s interval, zero directory locks).');
    this.pollTimer = setInterval(() => {
      if (!config.get('autoRestore')) return;
      if (this.isRestoring) return;
      if (injector.lastWriteTime && (Date.now() - injector.lastWriteTime < 8000)) return;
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
      // 0. Flush any queued CustomLibraryManagement.manifest imagePath updates while Xbox App is closed
      if (typeof injector.flushPendingManifestUpdates === 'function') {
        await injector.flushPendingManifestUpdates();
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
        // All active covers intact; do NOT rewrite and do NOT spam toasts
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
