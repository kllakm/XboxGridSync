const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const vault = require('./vault');

// Precomputed CRC32 table for pure-Node PNG encoding
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRgbaToPng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0))
  ]);
}

function clampByte(n) {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function shadeColor(rgb, factor) {
  return {
    r: clampByte(Math.max(14, Math.min(210, rgb.r * factor))),
    g: clampByte(Math.max(14, Math.min(210, rgb.g * factor))),
    b: clampByte(Math.max(18, Math.min(215, rgb.b * factor)))
  };
}

class AppIconTilesGenerator {
  constructor() {
    this.tileSize = 512;
    this.iconBoxSize = 288;
    this.cacheDir = path.join(vault.cacheDir, 'app_icon_tiles');
  }

  _ensureCacheDir() {
    if (!fs.existsSync(this.cacheDir)) {
      fs.mkdirSync(this.cacheDir, { recursive: true });
    }
  }

  resolveExecutablePath(game) {
    if (!game) return null;
    const installPath = (game.installPath || '').trim();
    const execName = (game.executableName || '').trim();
    let candidate = null;

    if (installPath && execName && !execName.includes('!')) {
      const joined = path.join(installPath, execName);
      if (fs.existsSync(joined)) candidate = joined;
    }
    if (!candidate && installPath && fs.existsSync(installPath)) {
      try {
        const stat = fs.statSync(installPath);
        if (stat.isFile()) {
          candidate = installPath;
        } else if (stat.isDirectory() && execName) {
          const joined = path.join(installPath, execName);
          if (fs.existsSync(joined)) candidate = joined;
        }
      } catch (e) {}
    }

    if (!candidate) return null;

    if (candidate.toLowerCase().endsWith('.lnk')) {
      try {
        const { shell } = require('electron');
        if (shell && typeof shell.readShortcutLink === 'function') {
          const link = shell.readShortcutLink(candidate);
          if (link && link.target && fs.existsSync(link.target)) {
            return link.target;
          }
        }
      } catch (e) {}
    }

    return candidate;
  }

  // Convert BGRA buffer (Electron nativeImage.toBitmap()) into straight RGBA
  bgraToRgba(bgra, width, height) {
    const rgba = Buffer.alloc(width * height * 4);
    for (let i = 0; i < bgra.length; i += 4) {
      const b = bgra[i];
      const g = bgra[i + 1];
      const r = bgra[i + 2];
      const a = bgra[i + 3];
      if (a > 0 && a < 255) {
        // Undo premultiplied alpha from Windows GDI bitmaps
        rgba[i] = clampByte((r * 255) / a);
        rgba[i + 1] = clampByte((g * 255) / a);
        rgba[i + 2] = clampByte((b * 255) / a);
      } else {
        rgba[i] = r;
        rgba[i + 1] = g;
        rgba[i + 2] = b;
      }
      rgba[i + 3] = a;
    }
    return rgba;
  }

  computeAverageColor(rgba) {
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let count = 0;

    for (let i = 0; i < rgba.length; i += 4) {
      const a = rgba[i + 3];
      if (a < 32) continue;
      sumR += rgba[i];
      sumG += rgba[i + 1];
      sumB += rgba[i + 2];
      count++;
    }

    if (count === 0) {
      return { r: 35, g: 130, b: 82 };
    }
    return {
      r: clampByte(sumR / count),
      g: clampByte(sumG / count),
      b: clampByte(sumB / count)
    };
  }

  // Composite an RGBA icon onto a 512x512 vertical gradient background using bilinear sampling
  composeTileRgba(iconRgba, iconW, iconH, topColor, bottomColor) {
    const size = this.tileSize;
    const out = Buffer.alloc(size * size * 4);

    // 1. Paint smooth vertical gradient background with subtle top glow
    for (let y = 0; y < size; y++) {
      const t = y / (size - 1);
      const baseR = topColor.r + (bottomColor.r - topColor.r) * t;
      const baseG = topColor.g + (bottomColor.g - topColor.g) * t;
      const baseB = topColor.b + (bottomColor.b - topColor.b) * t;
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        // Subtle radial lift near center so icon feels framed
        const dx = (x - size / 2) / (size / 2);
        const dy = (y - size * 0.45) / (size / 2);
        const distSq = dx * dx + dy * dy;
        const lift = Math.max(0, 1 - distSq) * 14;
        out[idx] = clampByte(baseR + lift);
        out[idx + 1] = clampByte(baseG + lift);
        out[idx + 2] = clampByte(baseB + lift);
        out[idx + 3] = 255;
      }
    }

    // 2. Determine centered target box preserving icon aspect ratio
    const scale = Math.min(this.iconBoxSize / iconW, this.iconBoxSize / iconH);
    const drawW = Math.max(1, Math.round(iconW * scale));
    const drawH = Math.max(1, Math.round(iconH * scale));
    const offsetX = Math.floor((size - drawW) / 2);
    const offsetY = Math.floor((size - drawH) / 2);

    // 3. Bilinear sample icon and alpha-blend onto tile
    for (let dy = 0; dy < drawH; dy++) {
      const srcY = ((dy + 0.5) / drawH) * iconH - 0.5;
      const y0 = Math.max(0, Math.min(iconH - 1, Math.floor(srcY)));
      const y1 = Math.max(0, Math.min(iconH - 1, y0 + 1));
      const fy = Math.max(0, srcY - y0);

      for (let dx = 0; dx < drawW; dx++) {
        const srcX = ((dx + 0.5) / drawW) * iconW - 0.5;
        const x0 = Math.max(0, Math.min(iconW - 1, Math.floor(srcX)));
        const x1 = Math.max(0, Math.min(iconW - 1, x0 + 1));
        const fx = Math.max(0, srcX - x0);

        const p00 = (y0 * iconW + x0) * 4;
        const p10 = (y0 * iconW + x1) * 4;
        const p01 = (y1 * iconW + x0) * 4;
        const p11 = (y1 * iconW + x1) * 4;

        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;

        const a = iconRgba[p00 + 3] * w00 + iconRgba[p10 + 3] * w10 + iconRgba[p01 + 3] * w01 + iconRgba[p11 + 3] * w11;
        if (a <= 1) continue;

        const r = iconRgba[p00] * w00 + iconRgba[p10] * w10 + iconRgba[p01] * w01 + iconRgba[p11] * w11;
        const g = iconRgba[p00 + 1] * w00 + iconRgba[p10 + 1] * w10 + iconRgba[p01 + 1] * w01 + iconRgba[p11 + 1] * w11;
        const b = iconRgba[p00 + 2] * w00 + iconRgba[p10 + 2] * w10 + iconRgba[p01 + 2] * w01 + iconRgba[p11 + 2] * w11;

        const alpha = a / 255;
        const inv = 1 - alpha;
        const dstIdx = ((offsetY + dy) * size + (offsetX + dx)) * 4;
        out[dstIdx] = clampByte(r * alpha + out[dstIdx] * inv);
        out[dstIdx + 1] = clampByte(g * alpha + out[dstIdx + 1] * inv);
        out[dstIdx + 2] = clampByte(b * alpha + out[dstIdx + 2] * inv);
        out[dstIdx + 3] = 255;
      }
    }

    return out;
  }

  buildTileBuffersFromRgba(iconRgba, iconW, iconH) {
    const avg = this.computeAverageColor(iconRgba);
    const darkRgba = this.composeTileRgba(
      iconRgba,
      iconW,
      iconH,
      { r: 0x23, g: 0x2b, b: 0x35 },
      { r: 0x10, g: 0x14, b: 0x1a }
    );
    const tintedRgba = this.composeTileRgba(
      iconRgba,
      iconW,
      iconH,
      shadeColor(avg, 0.58),
      shadeColor(avg, 0.22)
    );

    return [
      { style: 'dark', label: 'Dark App Icon Tile', badge: 'App Icon · Dark', buffer: encodeRgbaToPng(this.tileSize, this.tileSize, darkRgba) },
      { style: 'tinted', label: 'Tinted App Icon Tile', badge: 'App Icon · Tinted', buffer: encodeRgbaToPng(this.tileSize, this.tileSize, tintedRgba) }
    ];
  }

  async generateTilesForGame(game) {
    const exePath = this.resolveExecutablePath(game);
    if (!exePath) return [];

    let electronApp;
    try {
      electronApp = require('electron').app;
    } catch (e) {
      return [];
    }
    if (!electronApp || typeof electronApp.getFileIcon !== 'function') {
      return [];
    }

    try {
      let icon = await electronApp.getFileIcon(exePath, { size: 'large' });
      if (!icon || icon.isEmpty()) {
        icon = await electronApp.getFileIcon(exePath, { size: 'normal' });
      }
      if (!icon || icon.isEmpty()) return [];

      const { width, height } = icon.getSize();
      if (!width || !height) return [];

      const bgra = icon.toBitmap();
      if (!bgra || bgra.length < width * height * 4) return [];

      const rgba = this.bgraToRgba(bgra, width, height);
      const tiles = this.buildTileBuffersFromRgba(rgba, width, height);

      this._ensureCacheDir();
      const safeId = vault.sanitizeIdentifier(game.id || game.title || 'app');
      const title = game.title || path.parse(exePath).name || 'App';

      return tiles.map((tile) => {
        const outPath = path.join(this.cacheDir, `${safeId}-${tile.style}.png`);
        try { fs.writeFileSync(outPath, tile.buffer); } catch (e) {}
        const dataUrl = `data:image/png;base64,${tile.buffer.toString('base64')}`;
        return {
          appId: `ICON-${tile.style.toUpperCase()}`,
          name: `${title} [${tile.label}]`,
          similarity: 0.99,
          previewUrl: dataUrl,
          fallbackUrl: dataUrl,
          tinyImage: dataUrl,
          source: 'AppIcon',
          badge: tile.badge,
          isSquare: true,
          filePath: outPath,
          buffer: tile.buffer
        };
      });
    } catch (err) {
      console.warn(`[AppIconTiles] Could not generate icon tiles for "${game && game.title}":`, err.message);
      return [];
    }
  }
}

module.exports = new AppIconTilesGenerator();
