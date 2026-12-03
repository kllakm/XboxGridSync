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
    this.watcher = null;
    this.debounceTimer = null;
    this.deferTimer = null;
    this.pendingRestoreReason = null;
    this.isRestoring = false;
    this.onRestoreCallback = null;
  }

  isXboxAppRunning() {
    try {
      const { spawnSync } = require('child_process');
      const res = spawnSync('tasklist', ['/FI', 'IMAGENAME eq XboxPcApp.exe', '/NH'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 3000
      });
      return !!(res.stdout && res.stdout.toLowerCase().includes('xboxpcapp.exe'));
    } catch (err) {
      return false;
    }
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

  start() {
    const enabled = config.get('watchEnabled');
    if (!enabled) {
      console.log('[Watcher] File watcher is disabled in config.');
      return;
    }

    try {
      if (!fs.existsSync(this.targetDir)) {
        fs.mkdirSync(this.targetDir, { recursive: true });
      }

      this.stop(); // ensure clean state

      console.log(`[Watcher] Starting live FileSystemWatcher on: ${this.targetDir}`);
      this.watcher = fs.watch(this.targetDir, { recursive: true }, (eventType, filename) => {
        this.handleFileChange(eventType, filename);
      });

      this.watcher.on('error', (err) => {
        console.warn('[Watcher] Watcher error:', err.message);
      });
    } catch (err) {
      console.warn('[Watcher] Could not start live file watcher:', err.message);
    }
  }

  stop() {
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch (e) {}
      this.watcher = null;
      console.log('[Watcher] File watcher stopped.');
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

  handleFileChange(eventType, filename) {
    // Ignore if autoRestore is disabled or restore is currently in flight
    if (!config.get('autoRestore')) return;
    if (this.isRestoring) return;

    // Ignore temporary files, locks, backups, or log files
    if (filename && (filename.endsWith('.tmp') || filename.endsWith('.log') || filename.endsWith('.bak') || filename.endsWith('.new') || filename.startsWith('~'))) {
      return;
    }

    // Ignore events caused by our own recent writes (cooldown 8s)
    if (injector.lastWriteTime && (Date.now() - injector.lastWriteTime < 8000)) {
      return;
    }

    console.log(`[Watcher] Detected external filesystem event (${eventType}) on: ${filename}`);

    // Debounce to allow package updates / deletions to settle
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }

    this.debounceTimer = setTimeout(() => {
      this.executeSilentRestore('filesystem_event');
    }, 2500);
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
      // 1. Verify if ANY vault covers are actually missing on disk
      const entries = vault.getAllVaultEntries();
      if (!entries || entries.length === 0) {
        return { total: 0, restored: 0 };
      }

      let missingCount = 0;
      for (const entry of entries) {
        if (!injector.isGameActiveInXboxApp(entry)) {
          continue;
        }

        let expectedPath = entry.targetImagePath;
        if (!expectedPath) {
          expectedPath = injector.resolveTargetImagePath({
            id: entry.gameId,
            launcher: entry.launcher,
            appId: entry.appId
          });
        }
        if (!fs.existsSync(expectedPath)) {
          missingCount++;
        }
      }

      if (missingCount === 0) {
        // No covers are missing; do NOT rewrite and do NOT spam toasts
        console.log(`[Watcher] Verification complete: All ${entries.length} covers intact. No restore needed.`);
        return { total: entries.length, restored: 0 };
      }

      console.log(`[Watcher] Detected ${missingCount} missing covers. Shielding and restoring from Vault...`);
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
