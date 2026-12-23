const fs = require('fs');
const path = require('path');
const os = require('os');

class ConfigManager {
  constructor() {
    this.appDataDir = process.env.APPDATA || (
      process.platform === 'win32'
        ? path.join(os.homedir(), 'AppData', 'Roaming')
        : path.join(os.homedir(), '.config')
    );
    this.baseDir = path.join(this.appDataDir, 'XboxGridSync');
    this.configPath = path.join(this.baseDir, 'config.json');
    this.defaultConfig = {
      autoRestore: true,
      watchEnabled: true,
      taskSchedulerEnabled: true,
      closeToTray: true,
      startMinimized: false,
      autoRefreshXboxApp: true,
      autoSyncNewGames: true,
      steamBridgeEnabled: true,
      skippedAutoSyncIds: [],
      hasSeenTutorial: false,
      customGames: []
    };
    this.config = { ...this.defaultConfig };
    this.init();
  }

  init() {
    try {
      if (!fs.existsSync(this.baseDir)) {
        fs.mkdirSync(this.baseDir, { recursive: true });
      }
      if (fs.existsSync(this.configPath)) {
        const raw = fs.readFileSync(this.configPath, 'utf8');
        const parsed = JSON.parse(raw);
        this.config = { ...this.defaultConfig, ...parsed };
      } else {
        this.save();
      }
    } catch (err) {
      console.error('[Config] Error loading config:', err.message);
      this.config = { ...this.defaultConfig };
    }
  }

  get(key) {
    return key ? this.config[key] : { ...this.config };
  }

  set(key, value) {
    if (typeof key === 'object') {
      this.config = { ...this.config, ...key };
    } else {
      this.config[key] = value;
    }
    this.save();
    return this.config;
  }

  save() {
    let tmpPath = null;
    try {
      if (!fs.existsSync(this.baseDir)) {
        fs.mkdirSync(this.baseDir, { recursive: true });
      }
      const payload = JSON.stringify(this.config, null, 2);
      tmpPath = `${this.configPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, payload, 'utf8');
      try {
        fs.renameSync(tmpPath, this.configPath);
      } catch (renameErr) {
        // Fallback direct write if Windows/antivirus briefly locks config.json during atomic rename
        fs.writeFileSync(this.configPath, payload, 'utf8');
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch (cleanupErr) {}
      }
      return true;
    } catch (err) {
      console.error('[Config] Error saving config:', err.message);
      if (tmpPath) {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch (cleanupErr) {}
      }
      return false;
    }
  }

  addCustomGame(game) {
    const games = this.config.customGames || [];
    const index = games.findIndex(g => g.id === game.id);
    if (index >= 0) {
      games[index] = { ...games[index], ...game };
    } else {
      games.push(game);
    }
    this.set('customGames', games);
    return games;
  }

  removeCustomGame(gameId) {
    const games = (this.config.customGames || []).filter(g => g.id !== gameId);
    this.set('customGames', games);
    return games;
  }

  addSkippedAutoSyncId(id) {
    if (!id) return this.config.skippedAutoSyncIds || [];
    const norm = String(id).trim().toLowerCase();
    if (!norm) return this.config.skippedAutoSyncIds || [];
    const list = new Set((this.config.skippedAutoSyncIds || []).map((v) => String(v).trim().toLowerCase()).filter(Boolean));
    list.add(norm);
    return this.set('skippedAutoSyncIds', Array.from(list)).skippedAutoSyncIds;
  }

  removeSkippedAutoSyncId(id) {
    if (!id) return this.config.skippedAutoSyncIds || [];
    const norm = String(id).trim().toLowerCase();
    const filtered = (this.config.skippedAutoSyncIds || []).filter((v) => String(v).trim().toLowerCase() !== norm);
    return this.set('skippedAutoSyncIds', filtered).skippedAutoSyncIds;
  }
}

module.exports = new ConfigManager();
