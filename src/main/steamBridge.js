const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const NEW_MAGIC = 0x0756442A;
const OLD_MAGIC = 0x07564429;
const SHARD_HEADER_BYTES = 44;
const EA_LINK_MARKER = '2ea://launchgame/';
const BRIDGE_BRANCH = 'xgs-bridge';
const LOWER_BETA_KEY = 'betakey';
const HELPER_EXE_RE = /anti-?cheat|trial(?!s)|showcase|setup|install|redist|crash(?=[-_ ]?(report|handler|pad|sender|dump|\.|$))|report|touchup|cleanup|server|benchmark|^uplay_download$/i;

class StringTable {
  constructor(initial = []) {
    this.list = [];
    this.map = new Map();
    for (const s of initial) {
      this.getId(s);
    }
  }

  getId(name) {
    const key = String(name);
    if (this.map.has(key)) {
      return this.map.get(key);
    }
    const id = this.list.length;
    this.map.set(key, id);
    this.list.push(key);
    return id;
  }
}

class SteamLibraryBridge {
  constructor() {
    this._cachedSteamPath = null;
    this._cachedSteamPathAt = 0;
    this._lastInstalledSig = null;
  }

  findSteamPath() {
    if (this._cachedSteamPath && (Date.now() - this._cachedSteamPathAt < 60000)) {
      if (fs.existsSync(path.join(this._cachedSteamPath, 'appcache'))) {
        return this._cachedSteamPath;
      }
    }

    const candidates = [];
    if (process.platform === 'win32') {
      const regQueries = [
        ['HKCU\\Software\\Valve\\Steam', 'SteamPath'],
        ['HKLM\\Software\\WOW6432Node\\Valve\\Steam', 'InstallPath'],
        ['HKLM\\Software\\Valve\\Steam', 'InstallPath']
      ];
      for (const [key, val] of regQueries) {
        try {
          const res = spawnSync('reg.exe', ['query', key, '/v', val], {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 3000
          });
          if (res.status === 0 && res.stdout) {
            const match = res.stdout.match(/REG_SZ\s+(.+)$/m);
            if (match && match[1]) {
              candidates.push(match[1].trim().replace(/\//g, '\\'));
            }
          }
        } catch (e) {}
      }
      candidates.push(
        'C:\\Program Files (x86)\\Steam',
        'C:\\Program Files\\Steam',
        'D:\\Steam',
        'E:\\Steam'
      );
    }

    for (const c of candidates) {
      if (c && fs.existsSync(path.join(c, 'appcache'))) {
        this._cachedSteamPath = c;
        this._cachedSteamPathAt = Date.now();
        return c;
      }
    }

    this._cachedSteamPath = null;
    this._cachedSteamPathAt = Date.now();
    return null;
  }

  readInstalledSteamGames(steamPath) {
    const games = new Map();
    if (!steamPath) return games;

    const libraries = new Set([steamPath]);
    const libVdf = path.join(steamPath, 'steamapps', 'libraryfolders.vdf');
    try {
      if (fs.existsSync(libVdf)) {
        const content = fs.readFileSync(libVdf, 'utf8');
        const re = /"path"\s+"([^"]+)"/g;
        let m;
        while ((m = re.exec(content)) !== null) {
          const libDir = m[1].replace(/\\\\/g, '\\');
          if (libDir) libraries.add(libDir);
        }
      }
    } catch (e) {}

    for (const lib of libraries) {
      const steamAppsDir = path.join(lib, 'steamapps');
      try {
        if (!fs.existsSync(steamAppsDir)) continue;
        const files = fs.readdirSync(steamAppsDir);
        for (const file of files) {
          const match = file.match(/^appmanifest_(\d+)\.acf$/i);
          if (!match) continue;
          const appId = parseInt(match[1], 10);
          if (!Number.isFinite(appId)) continue;
          try {
            const acf = fs.readFileSync(path.join(steamAppsDir, file), 'utf8');
            const dirMatch = acf.match(/"installdir"\s+"([^"]+)"/);
            if (dirMatch && dirMatch[1]) {
              games.set(appId, path.join(steamAppsDir, 'common', dirMatch[1]));
            }
          } catch (e) {}
        }
      } catch (e) {}
    }

    return games;
  }

  _findLargestProgram(folder, maxDepth = 1) {
    if (!folder || !fs.existsSync(folder)) return null;
    const baseClean = folder.replace(/[\\/]+$/, '');
    let level = [baseClean];

    for (let depth = 0; depth <= maxDepth && level.length > 0; depth++) {
      let bestPath = null;
      let bestSize = -1;
      const nextLevel = [];

      for (const dir of level) {
        let entries = [];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch (e) {
          continue;
        }
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isFile() && /\.exe$/i.test(entry.name) && !HELPER_EXE_RE.test(entry.name)) {
            try {
              const st = fs.statSync(full);
              if (st.size > bestSize) {
                bestSize = st.size;
                bestPath = full;
              }
            } catch (e) {}
          } else if (entry.isDirectory() && depth < maxDepth && !HELPER_EXE_RE.test(entry.name)) {
            nextLevel.push(full);
          }
        }
      }

      if (bestPath) {
        return bestPath.slice(baseClean.length + 1);
      }
      level = nextLevel.slice(0, 400);
    }

    return null;
  }

  findEaExecutable(folder) {
    if (!folder) return null;
    const xmlPath = path.join(folder, '__Installer', 'installerdata.xml');
    if (!fs.existsSync(xmlPath)) return null;

    let named = null;
    try {
      const xml = fs.readFileSync(xmlPath, 'utf8');
      const launcherBlocks = xml.match(/<launcher\b[\s\S]*?<\/launcher>/gi) || [];
      for (const block of launcherBlocks) {
        const trialMatch = block.match(/<trial>\s*([^<\s]+)\s*<\/trial>/i);
        if (trialMatch && trialMatch[1].trim() === '1') continue;

        const fpMatch = block.match(/<filePath>\s*([\s\S]*?)\s*<\/filePath>/i);
        if (!fpMatch) continue;
        const rawRel = fpMatch[1].trim()
          .replace(/^\[[^\]]*\]/, '')
          .replace(/\//g, '\\')
          .replace(/^\\+/, '');
        if (
          rawRel.toLowerCase().endsWith('.exe') &&
          !rawRel.includes('..') &&
          !path.isAbsolute(rawRel) &&
          fs.existsSync(path.join(folder, rawRel))
        ) {
          named = rawRel;
          break;
        }
      }
    } catch (e) {}

    if (named && !HELPER_EXE_RE.test(path.basename(named))) {
      return named;
    }

    const searchDir = named ? path.dirname(path.join(folder, named)) : folder;
    const besideRel = named ? path.dirname(named) : '';
    const largest = this._findLargestProgram(searchDir, besideRel ? 0 : 1);
    if (largest) {
      return besideRel && besideRel !== '.' ? path.join(besideRel, largest) : largest;
    }
    return named;
  }

  _getShardFiles(steamPath) {
    const dir = path.join(steamPath, 'appcache', 'appinfo');
    if (!fs.existsSync(dir)) return [];
    try {
      return fs.readdirSync(dir)
        .filter((f) => /^appinfo_[0-9a-f]{2}\.vdf$/i.test(f))
        .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
        .map((f) => path.join(dir, f));
    } catch (e) {
      return [];
    }
  }

  _remapVdfKeys(bodyBuf, ownNames, idCache, globalNames) {
    let p = 0;
    let depth = 0;
    const len = bodyBuf.length;

    while (p < len) {
      const type = bodyBuf[p++];
      if (type === 8 || type === 11) {
        depth--;
        if (depth < 0) break;
        continue;
      }
      if (p + 4 > len) throw new Error('Truncated VDF key');
      const key = bodyBuf.readInt32LE(p);
      if (key < 0 || key >= ownNames.length) throw new Error('VDF key index out of range');
      let mapped = idCache[key];
      if (mapped < 0) {
        mapped = globalNames.getId(ownNames[key]);
        idCache[key] = mapped;
      }
      bodyBuf.writeInt32LE(mapped, p);
      p += 4;

      if (type === 0) {
        depth++;
      } else if (type === 1) {
        const end = bodyBuf.indexOf(0, p);
        if (end === -1) throw new Error('Unterminated VDF string');
        p = end + 1;
      } else if (type === 2 || type === 3 || type === 4 || type === 6) {
        p += 4;
      } else if (type === 7 || type === 10) {
        p += 8;
      } else {
        throw new Error(`Unsupported VDF type: ${type}`);
      }
      if (p > len) throw new Error('VDF body overrun');
    }

    if (p !== len) {
      throw new Error(`VDF body length mismatch (${p} !== ${len})`);
    }
  }

  _respellBridgeBranchKey(bodyBuf, globalNames) {
    const rightId = globalNames.getId(LOWER_BETA_KEY);
    let p = 0;
    let depth = 0;
    let out = null;

    while (p < bodyBuf.length) {
      const type = bodyBuf[p++];
      if (type === 8 || type === 11) {
        depth--;
        if (depth < 0) return out;
        continue;
      }
      const keyAt = p;
      p += 4;
      if (type === 0) {
        depth++;
      } else if (type === 1) {
        const end = bodyBuf.indexOf(0, p);
        if (end === -1) break;
        const val = bodyBuf.toString('latin1', p, end);
        p = end + 1;
        if (val === BRIDGE_BRANCH && bodyBuf.readInt32LE(keyAt) !== rightId) {
          if (!out) out = Buffer.from(bodyBuf);
          out.writeInt32LE(rightId, keyAt);
        }
      } else if (type === 7 || type === 10) {
        p += 8;
      } else {
        p += 4;
      }
    }
    return out;
  }

  _insertEaLaunchOption(bodyBuf, globalNames, relProgram) {
    const launchId = globalNames.getId('launch');
    const configId = globalNames.getId('config');
    const execId = globalNames.getId('executable');
    const opt99Id = globalNames.getId('99');
    const betaKeyId = globalNames.getId(LOWER_BETA_KEY);
    const osListId = globalNames.getId('oslist');

    // Ensure the synthetic entry sorts lexicographically before "link2ea://" and "steam2ea://"
    let exeVal = relProgram;
    if (exeVal >= 'link') {
      exeVal = `.\\${exeVal}`;
    }

    const writeOpen = (arr, id) => {
      const buf = Buffer.alloc(5);
      buf[0] = 0;
      buf.writeInt32LE(id, 1);
      arr.push(buf);
    };
    const writeText = (arr, id, text) => {
      const strBuf = Buffer.from(String(text), 'utf8');
      const buf = Buffer.alloc(5 + strBuf.length + 1);
      buf[0] = 1;
      buf.writeInt32LE(id, 1);
      strBuf.copy(buf, 5);
      buf[5 + strBuf.length] = 0;
      arr.push(buf);
    };

    const chunks = [];
    let p = 0;
    let depth = 0;
    let copied = 0;
    let inLaunch = false;
    let isLink = false;
    let hasConfig = false;

    while (p < bodyBuf.length) {
      const type = bodyBuf[p++];
      if (type === 8 || type === 11) {
        depth--;
        if (depth < 0) break;
        if (inLaunch && depth === 3 && isLink && !hasConfig) {
          chunks.push(bodyBuf.subarray(copied, p - 1));
          copied = p - 1;
          writeOpen(chunks, configId);
          writeText(chunks, osListId, 'windows');
          chunks.push(Buffer.from([8]));
        }
        if (depth < 3) inLaunch = false;
        continue;
      }

      const key = bodyBuf.readInt32LE(p);
      p += 4;
      if (type === 0) {
        depth++;
        if (depth === 3 && key === launchId) {
          inLaunch = true;
          chunks.push(bodyBuf.subarray(copied, p));
          copied = p;
          writeOpen(chunks, opt99Id);
          writeText(chunks, execId, exeVal);
          writeOpen(chunks, configId);
          writeText(chunks, betaKeyId, BRIDGE_BRANCH);
          chunks.push(Buffer.from([8, 8]));
        } else if (inLaunch && depth === 4) {
          isLink = false;
          hasConfig = false;
        } else if (inLaunch && depth === 5 && key === configId) {
          hasConfig = true;
        }
      } else if (type === 1) {
        const end = bodyBuf.indexOf(0, p);
        if (end === -1) break;
        if (inLaunch && depth === 4 && key === execId) {
          const val = bodyBuf.toString('latin1', p, end);
          isLink = val.includes(EA_LINK_MARKER);
        }
        p = end + 1;
      } else if (type === 7 || type === 10) {
        p += 8;
      } else {
        p += 4;
      }
    }

    chunks.push(bodyBuf.subarray(copied));
    return Buffer.concat(chunks);
  }

  patchEaLaunchOption(bodyBuf, globalNames, relProgram) {
    const text = bodyBuf.toString('latin1');
    if (!text.includes(EA_LINK_MARKER)) return null;
    if (text.includes(BRIDGE_BRANCH)) {
      return this._respellBridgeBranchKey(bodyBuf, globalNames);
    }
    if (!relProgram) return null;
    return this._insertEaLaunchOption(bodyBuf, globalNames, relProgram);
  }

  patchBranchOnlyLaunchOption(bodyBuf, globalNames) {
    const options = [];
    let current = null;
    let p = 0;
    let depth = 0;
    let inLaunch = false;

    while (p < bodyBuf.length) {
      const type = bodyBuf[p++];
      if (type === 8 || type === 11) {
        depth--;
        if (depth < 0) break;
        if (depth < 3) inLaunch = false;
        continue;
      }
      const keyAt = p;
      const key = globalNames.list[bodyBuf.readInt32LE(p)];
      p += 4;

      if (type === 0) {
        depth++;
        if (depth === 3) {
          inLaunch = key === 'launch';
        } else if (inLaunch && depth === 4) {
          current = {
            program: '',
            kind: '',
            branch: '',
            hasConfig: false,
            windows: true,
            is64: true,
            forAll: false,
            keyAt: -1
          };
          options.push(current);
        } else if (inLaunch && depth === 5 && key === 'config' && current) {
          current.hasConfig = true;
        }
      } else if (type === 1) {
        const end = bodyBuf.indexOf(0, p);
        if (end === -1) break;
        const val = bodyBuf.toString('latin1', p, end);
        p = end + 1;
        if (!inLaunch || depth < 4 || !current) continue;
        if (depth === 4 && key === 'executable') current.program = val;
        else if (depth === 4 && key === 'type') current.kind = val;
        else if (depth === 5 && key === 'oslist') current.windows = val.length === 0 || val.includes('windows');
        else if (depth === 5 && key === 'osarch') current.is64 = val.length === 0 || val.includes('64');
        else if (depth === 5 && typeof key === 'string' && key.toLowerCase() === LOWER_BETA_KEY) {
          current.branch = key === LOWER_BETA_KEY ? '' : val;
          current.keyAt = keyAt;
          current.forAll = val.split(',').some((t) => {
            const tr = t.trim();
            return tr === 'default' || tr === 'public';
          });
        }
      } else if (type === 7 || type === 10) {
        p += 8;
      } else {
        p += 4;
      }
    }

    const isNormal = (o) => o.kind === '' || o.kind === 'default' || o.kind === 'none';
    const isExtra = (o) => o.kind === 'option1' || o.kind === 'option2' || o.kind === 'option3';
    const eligible = options.filter((o) => o.windows && o.is64 && (isNormal(o) || isExtra(o)));
    if (eligible.length === 0 || eligible.some((o) => isNormal(o) && !o.hasConfig)) {
      return null;
    }

    eligible.sort((a, b) => {
      const ka = isNormal(a) ? 0 : 1;
      const kb = isNormal(b) ? 0 : 1;
      if (ka !== kb) return ka - kb;
      if (a.branch !== b.branch) return a.branch < b.branch ? -1 : 1;
      if (a.program !== b.program) return a.program < b.program ? -1 : 1;
      return 0;
    });

    const first = eligible[0];
    if (!first.branch || first.forAll) {
      return null;
    }

    const normals = eligible.filter((o) => isNormal(o) && o.forAll && o.keyAt >= 0);
    if (normals.length === 0) return null;

    const lowerId = globalNames.getId(LOWER_BETA_KEY);
    const out = Buffer.from(bodyBuf);
    for (const opt of normals) {
      out.writeInt32LE(lowerId, opt.keyAt);
    }
    return out;
  }

  _parseShardIntoChunks(shardBuf, globalNames, installedGames, eaPrograms) {
    if (shardBuf.length < SHARD_HEADER_BYTES) throw new Error('Shard too small');
    if (shardBuf.readUInt32LE(0) !== NEW_MAGIC) throw new Error('Unexpected shard magic');
    if (shardBuf.readInt32LE(4) !== 1) throw new Error('Unexpected shard universe');

    const count = shardBuf.readInt32LE(16);
    const recordBytes = shardBuf.readInt32LE(20);
    const nameCount = shardBuf.readInt32LE(24);
    const nameBytes = shardBuf.readInt32LE(28);
    const dataOffset = SHARD_HEADER_BYTES + recordBytes + nameBytes;
    if (count < 0 || recordBytes < 0 || nameBytes < 0 || dataOffset > shardBuf.length) {
      throw new Error('Corrupt shard header');
    }

    const tableRaw = shardBuf.toString('latin1', SHARD_HEADER_BYTES + recordBytes, dataOffset);
    const ownNames = tableRaw.split('\0');
    if (ownNames.length < nameCount) throw new Error('Corrupt shard string table');
    const idCache = new Int32Array(nameCount).fill(-1);

    const outChunks = [];
    let apps = 0;
    let patched = 0;
    let record = SHARD_HEADER_BYTES;
    const end = SHARD_HEADER_BYTES + recordBytes;

    for (let i = 0; i < count; i++) {
      if (record + 53 > end) throw new Error('Truncated shard record');
      const appId = shardBuf.readUInt32LE(record);
      const offset = shardBuf.readInt32LE(record + 4);
      const size = shardBuf.readInt32LE(record + 8);
      const rest = shardBuf.readInt32LE(record + 12);
      const from = dataOffset + offset;
      const to = from + size;
      if (offset < 0 || size < 21 || to > shardBuf.length || rest < 37) {
        throw new Error('Corrupt shard app record');
      }

      const bodyOrig = shardBuf.subarray(from + 20, to);
      const expectedSha = shardBuf.subarray(from, from + 20);
      const actualSha = crypto.createHash('sha1').update(bodyOrig).digest();
      if (Buffer.compare(expectedSha, actualSha) !== 0) {
        throw new Error(`SHA-1 mismatch for app ${appId}`);
      }

      let body = Buffer.from(bodyOrig);
      this._remapVdfKeys(body, ownNames, idCache, globalNames);

      if (installedGames && installedGames.has(appId)) {
        const relEa = eaPrograms ? eaPrograms.get(appId) : null;
        const mod = relEa
          ? this.patchEaLaunchOption(body, globalNames, relEa)
          : this.patchBranchOnlyLaunchOption(body, globalNames);
        if (mod) {
          body = mod;
          patched++;
        }
      }

      const recHeader = Buffer.alloc(68);
      shardBuf.copy(recHeader, 0, record, record + 4);       // appId
      recHeader.writeInt32LE(60 + body.length, 4);           // size
      recHeader.writeInt32LE(2, 8);                          // state: complete
      shardBuf.copy(recHeader, 12, record + 20, record + 24);// lastUpdated
      shardBuf.copy(recHeader, 16, record + 24, record + 32);// accessToken
      shardBuf.copy(recHeader, 24, record + 33, record + 53);// textSha1
      shardBuf.copy(recHeader, 44, record + 16, record + 20);// changeNumber
      const bodySha = crypto.createHash('sha1').update(body).digest();
      bodySha.copy(recHeader, 48);                           // bodySha1

      outChunks.push(recHeader, body);
      apps++;
      record += 16 + rest;
    }

    return { chunks: outChunks, apps, patched };
  }

  verifyLegacyAppInfo(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 24) {
      throw new Error('Legacy appinfo buffer too small');
    }
    if (buf.readUInt32LE(0) !== OLD_MAGIC) {
      throw new Error('Invalid legacy appinfo magic');
    }
    const tableOffset = Number(buf.readBigInt64LE(8));
    if (!Number.isSafeInteger(tableOffset) || tableOffset < 20 || tableOffset > buf.length - 4) {
      throw new Error('Invalid string table offset');
    }

    let p = 16;
    let count = 0;
    while (p + 4 <= tableOffset) {
      const appId = buf.readUInt32LE(p);
      if (appId === 0) break;
      if (p + 8 > tableOffset) throw new Error('Truncated legacy record header');
      const size = buf.readInt32LE(p + 4);
      if (size < 60 || p + 8 + size > tableOffset) {
        throw new Error(`Invalid record size for app ${appId}`);
      }
      const bodySha = crypto.createHash('sha1').update(buf.subarray(p + 68, p + 8 + size)).digest();
      if (Buffer.compare(bodySha, buf.subarray(p + 48, p + 68)) !== 0) {
        throw new Error(`Legacy SHA-1 mismatch for app ${appId}`);
      }
      p += 8 + size;
      count++;
    }

    if (p + 4 !== tableOffset) {
      throw new Error(`Legacy record section misaligned (${p + 4} !== ${tableOffset})`);
    }
    return count;
  }

  buildLegacyAppInfo(shardPaths, installedGames = new Map()) {
    const globalNames = new StringTable(['appinfo']);
    const eaPrograms = new Map();
    for (const [appId, folder] of installedGames.entries()) {
      const rel = this.findEaExecutable(folder);
      if (rel) eaPrograms.set(appId, rel);
    }

    const header = Buffer.alloc(16);
    header.writeUInt32LE(OLD_MAGIC, 0);
    header.writeInt32LE(1, 4);

    const chunks = [header];
    let apps = 0;
    let patched = 0;
    let failedShards = 0;

    for (const shardPath of shardPaths) {
      let parsed = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const shardBuf = fs.readFileSync(shardPath);
          parsed = this._parseShardIntoChunks(shardBuf, globalNames, installedGames, eaPrograms);
          break;
        } catch (e) {
          if (attempt < 2) {
            const waitEnd = Date.now() + 80;
            while (Date.now() < waitEnd) {}
          }
        }
      }
      if (parsed) {
        for (const c of parsed.chunks) chunks.push(c);
        apps += parsed.apps;
        patched += parsed.patched;
      } else {
        failedShards++;
      }
    }

    // Terminator (uint32 0)
    chunks.push(Buffer.alloc(4));

    let tableOffset = 0;
    for (const c of chunks) tableOffset += c.length;

    const strCountBuf = Buffer.alloc(4);
    strCountBuf.writeInt32LE(globalNames.list.length, 0);
    chunks.push(strCountBuf);

    for (const name of globalNames.list) {
      const sBuf = Buffer.from(name, 'latin1');
      chunks.push(sBuf, Buffer.from([0]));
    }

    const out = Buffer.concat(chunks);
    out.writeBigInt64LE(BigInt(tableOffset), 8);
    this.verifyLegacyAppInfo(out);

    return { buffer: out, apps, patched, failedShards };
  }

  getStatus(steamPathOverride = null) {
    const steamPath = steamPathOverride || this.findSteamPath();
    if (!steamPath) {
      return { steamPath: null, isSplit: false, shardCount: 0, appInfoExists: false };
    }
    const shards = this._getShardFiles(steamPath);
    const targetPath = path.join(steamPath, 'appcache', 'appinfo.vdf');
    return {
      steamPath,
      isSplit: shards.length > 0,
      shardCount: shards.length,
      appInfoExists: fs.existsSync(targetPath)
    };
  }

  ensureAppInfo(steamPathOverride = null) {
    try {
      const steamPath = steamPathOverride || this.findSteamPath();
      if (!steamPath) {
        return { status: 'no_steam', rebuilt: false };
      }

      const shards = this._getShardFiles(steamPath);
      if (shards.length === 0) {
        return { status: 'legacy_steam', rebuilt: false };
      }

      let newestShardMs = 0;
      for (const sPath of shards) {
        try {
          const st = fs.statSync(sPath);
          if (st.mtimeMs > newestShardMs) newestShardMs = st.mtimeMs;
        } catch (e) {}
      }

      const targetPath = path.join(steamPath, 'appcache', 'appinfo.vdf');
      const targetExists = fs.existsSync(targetPath);
      let targetMtimeMs = 0;
      if (targetExists) {
        try {
          targetMtimeMs = fs.statSync(targetPath).mtimeMs;
        } catch (e) {}
      }

      // If an older Steam client wrote its own newer appinfo.vdf, leave it untouched
      if (targetExists && targetMtimeMs > newestShardMs + 2000) {
        return { status: 'steam_owned', rebuilt: false };
      }

      const installedGames = this.readInstalledSteamGames(steamPath);
      const installedSig = Array.from(installedGames.keys()).sort((a, b) => a - b).join(',');

      // Ultra-fast (<0.1ms) freshness check when appinfo.vdf is already current
      if (targetExists && targetMtimeMs >= newestShardMs - 2000 && installedSig === this._lastInstalledSig) {
        return { status: 'current', rebuilt: false };
      }

      const built = this.buildLegacyAppInfo(shards, installedGames);
      if (built.apps === 0 || (built.failedShards > 0 && targetExists)) {
        return {
          status: 'incomplete',
          rebuilt: false,
          apps: built.apps,
          failedShards: built.failedShards
        };
      }

      this._lastInstalledSig = installedSig;

      // Skip write if generated bytes are identical to existing file
      if (targetExists) {
        try {
          const existingStat = fs.statSync(targetPath);
          if (existingStat.size === built.buffer.length) {
            const existingBuf = fs.readFileSync(targetPath);
            if (Buffer.compare(existingBuf, built.buffer) === 0) {
              return { status: 'current', rebuilt: false };
            }
          }
        } catch (e) {}
      }

      const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
      const newestDate = new Date(Math.max(1000, Math.floor(newestShardMs)));
      try {
        fs.writeFileSync(tmpPath, built.buffer);
        try {
          fs.utimesSync(tmpPath, newestDate, newestDate);
        } catch (e) {}

        try {
          fs.renameSync(tmpPath, targetPath);
        } catch (renameErr) {
          try {
            if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
            fs.renameSync(tmpPath, targetPath);
          } catch (fallbackErr) {
            fs.writeFileSync(targetPath, built.buffer);
            try { fs.utimesSync(targetPath, newestDate, newestDate); } catch (e) {}
            try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (e) {}
          }
        }
      } catch (writeErr) {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (e) {}
        return { status: 'error', rebuilt: false, error: writeErr.message };
      }

      console.log(`[SteamBridge] Rebuilt appcache/appinfo.vdf (${built.apps} apps, ${built.patched} patched, ${built.failedShards} failed shard(s)).`);
      return {
        status: 'rebuilt',
        rebuilt: true,
        apps: built.apps,
        patched: built.patched,
        failedShards: built.failedShards
      };
    } catch (err) {
      console.warn('[SteamBridge] Could not rebuild appinfo.vdf:', err.message);
      return { status: 'error', rebuilt: false, error: err.message };
    }
  }

  undo(steamPathOverride = null) {
    try {
      const steamPath = steamPathOverride || this.findSteamPath();
      if (!steamPath) return { removed: false, reason: 'no_steam' };

      const shards = this._getShardFiles(steamPath);
      if (shards.length === 0) return { removed: false, reason: 'legacy_steam' };

      const targetPath = path.join(steamPath, 'appcache', 'appinfo.vdf');
      if (!fs.existsSync(targetPath)) return { removed: false, reason: 'not_present' };

      let newestShardMs = 0;
      for (const sPath of shards) {
        try {
          const st = fs.statSync(sPath);
          if (st.mtimeMs > newestShardMs) newestShardMs = st.mtimeMs;
        } catch (e) {}
      }

      const targetMtimeMs = fs.statSync(targetPath).mtimeMs;
      // Never delete a Steam-owned file newer than the shards
      if (targetMtimeMs > newestShardMs + 2000) {
        return { removed: false, reason: 'steam_owned' };
      }

      fs.unlinkSync(targetPath);
      this._lastInstalledSig = null;
      console.log('[SteamBridge] Removed generated appcache/appinfo.vdf.');
      return { removed: true };
    } catch (err) {
      console.warn('[SteamBridge] Could not remove appinfo.vdf:', err.message);
      return { removed: false, error: err.message };
    }
  }
}

module.exports = new SteamLibraryBridge();
