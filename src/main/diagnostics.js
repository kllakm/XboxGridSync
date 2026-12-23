const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const config = require('./config');
const vault = require('./vault');
const injector = require('./injector');
const scheduler = require('./scheduler');
const scanner = require('./scanner');

const MAX_LOG_LINES = 500;
const logBuffer = [];
let captureInstalled = false;

function formatArg(arg) {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return `${arg.message}\n${arg.stack || ''}`;
  try {
    return JSON.stringify(arg);
  } catch (e) {
    return String(arg);
  }
}

function appendLog(level, args) {
  const line = `[${new Date().toISOString()}] [${level}] ${args.map(formatArg).join(' ')}`;
  logBuffer.push(line);
  if (logBuffer.length > MAX_LOG_LINES) {
    logBuffer.splice(0, logBuffer.length - MAX_LOG_LINES);
  }
}

function initLogCapture() {
  if (captureInstalled) return;
  captureInstalled = true;

  const origLog = console.log.bind(console);
  const origWarn = console.warn.bind(console);
  const origError = console.error.bind(console);

  console.log = (...args) => {
    appendLog('INFO', args);
    origLog(...args);
  };
  console.warn = (...args) => {
    appendLog('WARN', args);
    origWarn(...args);
  };
  console.error = (...args) => {
    appendLog('ERROR', args);
    origError(...args);
  };
}

function sanitizeText(text) {
  if (text === null || text === undefined) return '';
  let out = String(text);

  try {
    const userInfo = os.userInfo();
    if (userInfo && userInfo.username && userInfo.username.length >= 2) {
      const escapedUser = userInfo.username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(`\\\\Users\\\\${escapedUser}`, 'gi'), '\\Users\\<USER>');
      out = out.replace(new RegExp(`/Users/${escapedUser}`, 'gi'), '/Users/<USER>');
      out = out.replace(new RegExp(`\\b${escapedUser}\\b`, 'gi'), '<USER>');
    }
  } catch (e) {}

  try {
    const home = os.homedir();
    if (home && home.length >= 4) {
      const escapedHome = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(escapedHome, 'gi'), '<HOME>');
    }
  } catch (e) {}

  out = out.replace(/Bearer\s+[A-Za-z0-9._\-+=]+/gi, 'Bearer <REDACTED>');
  out = out.replace(/("?(?:apiKey|api_key|token|authorization|secret)"?\s*[:=]\s*"?)[^",\s}]+/gi, '$1<REDACTED>');
  return out;
}

function summarizeManifestFile(manifestPath, label) {
  if (!fs.existsSync(manifestPath)) {
    return { label, exists: false };
  }
  try {
    const raw = fs.readFileSync(manifestPath, 'utf8').trim().replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    const cache = parsed && parsed.gameCache;
    let items = [];
    if (Array.isArray(cache?.games)) items = cache.games;
    else if (Array.isArray(cache)) items = cache;
    else if (cache && typeof cache === 'object') {
      items = Object.entries(cache)
        .filter(([k, v]) => k !== 'version' && v && typeof v === 'object')
        .map(([, v]) => v);
    }
    const emptyImageCount = items.filter((it) => !it.imagePath || !String(it.imagePath).trim()).length;
    const xgsManagedCount = items.filter((it) => /xgs-custom-/i.test(String(it.imagePath || ''))).length;
    return {
      label,
      exists: true,
      path: sanitizeText(manifestPath),
      totalEntries: items.length,
      emptyImagePaths: emptyImageCount,
      populatedImagePaths: items.length - emptyImageCount,
      xgsManagedPaths: xgsManagedCount
    };
  } catch (err) {
    return {
      label,
      exists: true,
      path: sanitizeText(manifestPath),
      parseError: sanitizeText(err.message)
    };
  }
}

function getManifestsSummary() {
  const summary = {
    manifests: [
      summarizeManifestFile(injector.altClmManifestPath, 'CustomApps (LocalState/CustomLibraryManagement)'),
      summarizeManifestFile(injector.clmManifestPath, 'CustomGames (ThirdPartyLibraries/CustomLibraryManagement)')
    ],
    thirdPartyDirs: []
  };

  try {
    if (fs.existsSync(injector.thirdPartyDir)) {
      const dirs = fs.readdirSync(injector.thirdPartyDir, { withFileTypes: true }).filter((d) => d.isDirectory());
      for (const d of dirs) {
        const provPath = path.join(injector.thirdPartyDir, d.name);
        let fileCount = 0;
        let imageCount = 0;
        try {
          const files = fs.readdirSync(provPath);
          fileCount = files.length;
          imageCount = files.filter((f) => /\.(png|jpg|jpeg)$/i.test(f)).length;
        } catch (e) {}
        summary.thirdPartyDirs.push({ name: d.name, fileCount, imageCount });
      }
    }
  } catch (e) {}

  try {
    summary.clmImagesDirExists = fs.existsSync(injector.clmImagesDir);
    if (summary.clmImagesDirExists) {
      const files = fs.readdirSync(injector.clmImagesDir);
      summary.clmImagesCount = files.length;
      summary.xgsCustomImagesCount = files.filter((f) => /^xgs-custom-/i.test(f)).length;
    }
  } catch (e) {}

  return summary;
}

function formatTimestamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

async function exportDiagnosticReport(options = {}) {
  const { appVersion = 'unknown', isHandheld = false, outputDir = null, revealInFolder = true } = options;

  const downloadsDir = outputDir || path.join(os.homedir(), 'Downloads');
  if (!fs.existsSync(downloadsDir)) {
    fs.mkdirSync(downloadsDir, { recursive: true });
  }

  const fileName = `XboxGridSync-Diagnostics-${formatTimestamp(new Date())}.zip`;
  const zipPath = path.join(downloadsDir, fileName);
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xgs-diag-'));

  try {
    const cachedGames = scanner.getCachedLibrary() || [];
    const launcherCounts = {};
    for (const g of cachedGames) {
      const l = String(g.launcher || 'UNKNOWN').toUpperCase();
      launcherCounts[l] = (launcherCounts[l] || 0) + 1;
    }

    const rawConfig = { ...(config.get() || {}) };
    delete rawConfig.steamGridDbApiKey;
    delete rawConfig.apiKey;

    const pendingUpdates = typeof injector.getPendingManifestUpdates === 'function'
      ? injector.getPendingManifestUpdates()
      : [];
    const backups = typeof injector.getBackupIndex === 'function'
      ? Object.keys(injector.getBackupIndex() || {})
      : [];

    const about = {
      appVersion,
      generatedAt: new Date().toISOString(),
      platform: process.platform,
      osRelease: os.release(),
      arch: os.arch(),
      isHandheld: !!isHandheld,
      nodeVersion: process.version,
      electronVersion: process.versions.electron || null,
      schedulerRegistered: scheduler.isRegistered(),
      xboxRunning: injector.isXboxAppRunning(),
      runningXboxProcesses: injector.getRunningXboxProcesses(),
      xboxFtRunning: typeof injector.isXboxFtRunning === 'function' ? injector.isXboxFtRunning() : false,
      vaultCount: vault.getAllVaultEntries().length,
      cachedLibraryCount: cachedGames.length,
      launcherCounts,
      pendingManifestUpdatesCount: pendingUpdates.length,
      originalBackupsCount: backups.length,
      config: rawConfig
    };

    const manifestsSummary = getManifestsSummary();
    const recentLogs = logBuffer.length > 0 ? logBuffer.join('\n') : '(No logs captured in this session yet.)';

    fs.writeFileSync(path.join(stageDir, 'about.json'), sanitizeText(JSON.stringify(about, null, 2)), 'utf8');
    fs.writeFileSync(path.join(stageDir, 'manifests_summary.json'), sanitizeText(JSON.stringify(manifestsSummary, null, 2)), 'utf8');
    fs.writeFileSync(path.join(stageDir, 'recent_logs.txt'), sanitizeText(recentLogs), 'utf8');

    const schedulerLogPath = path.join(config.baseDir, 'scheduler.log');
    if (fs.existsSync(schedulerLogPath)) {
      try {
        const rawSchedLog = fs.readFileSync(schedulerLogPath, 'utf8');
        fs.writeFileSync(path.join(stageDir, 'scheduler_log.txt'), sanitizeText(rawSchedLog), 'utf8');
      } catch (e) {}
    }

    const psStage = stageDir.replace(/'/g, "''");
    const psZip = zipPath.replace(/'/g, "''");
    const psCmd = `Compress-Archive -Path '${psStage}\\*' -DestinationPath '${psZip}' -Force`;

    await new Promise((resolve, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', psCmd], {
        windowsHide: true,
        timeout: 15000
      }, (err, stdout, stderr) => {
        if (err) {
          return reject(new Error(stderr || err.message));
        }
        resolve();
      });
    });

    if (revealInFolder) {
      try {
        const { shell } = require('electron');
        if (shell && typeof shell.showItemInFolder === 'function') {
          shell.showItemInFolder(zipPath);
        }
      } catch (e) {}
    }

    return {
      success: true,
      zipPath,
      fileName
    };
  } finally {
    try {
      fs.rmSync(stageDir, { recursive: true, force: true });
    } catch (e) {}
  }
}

module.exports = {
  initLogCapture,
  sanitizeText,
  exportDiagnosticReport,
  getManifestsSummary
};
