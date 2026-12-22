const fs = require('fs');
const path = require('path');
const vault = require('./vault');

const XBOX_SOURCE = 'Xbox Store';
const PLAYSTATION_SOURCE = 'PlayStation Store';
const NINTENDO_SOURCE = 'Nintendo eShop';
const IGN_SOURCE = 'IGN';

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const PSN_SEARCH_HASH = '4df6284f982e57bec70f23c77e2c219dc792eb19af7fb3d3a81767aa3f1958aa';
const IGN_SEARCH_HASH = 'e1c2e012a21b4a98aaa618ef1b43eb0cafe9136303274a34f5d9ea4f2446e884';

const PSN_EXCLUDED_CLASSIFICATIONS = new Set([
  'add-on', 'level', 'avatar', 'theme', 'virtual currency',
  'season pass', 'character', 'costume', 'map', 'vehicle', 'item'
]);

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 7000;

class StoreArtworkClient {
  constructor() {
    this.memoryCache = new Map();
    this.diskCachePath = path.join(vault.cacheDir, 'store_art_cache.json');
    this.diskCache = null;
  }

  _loadDiskCache() {
    if (this.diskCache !== null) return this.diskCache;
    try {
      if (fs.existsSync(this.diskCachePath)) {
        const raw = fs.readFileSync(this.diskCachePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          this.diskCache = parsed;
          return this.diskCache;
        }
      }
    } catch (e) {}
    this.diskCache = {};
    return this.diskCache;
  }

  _saveDiskCache() {
    try {
      const cache = this._loadDiskCache();
      const now = Date.now();
      const keys = Object.keys(cache);
      for (const k of keys) {
        if (!cache[k] || !cache[k].ts || (now - cache[k].ts > CACHE_TTL_MS)) {
          delete cache[k];
        }
      }
      // Cap cache size to 250 entries
      const remaining = Object.keys(cache);
      if (remaining.length > 250) {
        remaining.sort((a, b) => (cache[a].ts || 0) - (cache[b].ts || 0));
        for (const k of remaining.slice(0, remaining.length - 250)) {
          delete cache[k];
        }
      }
      fs.promises.mkdir(path.dirname(this.diskCachePath), { recursive: true })
        .then(() => fs.promises.writeFile(this.diskCachePath, JSON.stringify(cache), 'utf8'))
        .catch(() => {});
    } catch (e) {}
  }

  normalizeTitle(title) {
    if (!title || typeof title !== 'string') return '';
    return title
      .toLowerCase()
      .replace(/[™®©]/g, '')
      .replace(/&/g, ' and ')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .replace(/\s+/g, ' ');
  }

  stripSymbols(text) {
    if (!text || typeof text !== 'string') return '';
    return text.replace(/[^a-zA-Z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  titleMatchScore(searched, candidate) {
    const a = this.normalizeTitle(searched);
    const b = this.normalizeTitle(candidate);
    if (!a || !b) return 0;
    if (a === b) return 1.0;

    const wordsA = new Set(a.split(' ').filter(Boolean));
    const wordsB = new Set(b.split(' ').filter(Boolean));
    let common = 0;
    for (const w of wordsA) {
      if (wordsB.has(w)) common++;
    }
    const maxLen = Math.max(wordsA.size, wordsB.size);
    if (maxLen === 0) return 0;
    return Math.min(0.99, common / maxLen);
  }

  _buildPersistedQueryUrl(endpoint, operationName, variables, sha256Hash) {
    const extensions = {
      persistedQuery: {
        version: 1,
        sha256Hash
      }
    };
    return `${endpoint}?operationName=${encodeURIComponent(operationName)}&variables=${encodeURIComponent(JSON.stringify(variables))}&extensions=${encodeURIComponent(JSON.stringify(extensions))}`;
  }

  async _getJson(url, extraHeaders = {}) {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'application/json',
        ...extraHeaders
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (!res.ok) return null;
    return await res.json();
  }

  async _safeSearch(fn, gameName, max) {
    try {
      return await fn(gameName, max);
    } catch (err) {
      return [];
    }
  }

  async searchXboxStore(gameName, max = 4) {
    const query = this.stripSymbols(gameName);
    if (!query) return [];

    const searchUrl = `https://www.microsoft.com/msstoreapiprod/api/autosuggest?market=en-us&sources=DCatAll-Products,xSearch-Products&filter=+ClientType:StoreWeb&counts=20,20&query=${encodeURIComponent(query)}`;
    const searchRoot = await this._getJson(searchUrl);
    if (!searchRoot || !Array.isArray(searchRoot.ResultSets)) return [];

    const ids = [];
    for (const resultSet of searchRoot.ResultSets) {
      const suggests = resultSet && Array.isArray(resultSet.Suggests) ? resultSet.Suggests : [];
      for (const suggest of suggests) {
        if (!suggest || suggest.Source !== 'Game') continue;
        const metas = Array.isArray(suggest.Metas) ? suggest.Metas : [];
        for (const meta of metas) {
          if (meta && meta.Key === 'BigCatalogId' && meta.Value && !ids.includes(meta.Value)) {
            ids.push(meta.Value);
          }
        }
      }
    }

    if (ids.length === 0) return [];

    const catalogUrl = `https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=${encodeURIComponent(ids.slice(0, 10).join(','))}&market=US&languages=en-us`;
    const catalogRoot = await this._getJson(catalogUrl);
    if (!catalogRoot || !Array.isArray(catalogRoot.Products)) return [];

    const output = [];
    const seenUrls = new Set();

    for (const product of catalogRoot.Products) {
      const props = product && Array.isArray(product.LocalizedProperties) ? product.LocalizedProperties[0] : null;
      if (!props || !Array.isArray(props.Images)) continue;

      const title = props.ProductTitle || '';
      const squareCandidates = props.Images.filter((img) => {
        if (!img || !img.Uri) return false;
        const w = Number(img.Width) || 0;
        const h = Number(img.Height) || 0;
        if (w <= 0 || w !== h) return false;
        if (img.ImagePurpose === 'Logo' && w < 512) return false;
        return true;
      });

      const purposeRank = (purpose) => {
        if (purpose === 'BoxArt') return 0;
        if (purpose === 'FeaturePromotionalSquareArt') return 1;
        return 2;
      };

      squareCandidates.sort((a, b) => {
        const diff = purposeRank(a.ImagePurpose) - purposeRank(b.ImagePurpose);
        if (diff !== 0) return diff;
        return (Number(b.Width) || 0) - (Number(a.Width) || 0);
      });

      const best = squareCandidates[0];
      if (!best) continue;

      let uri = String(best.Uri);
      if (uri.startsWith('//')) uri = `https:${uri}`;
      const baseUri = uri.split('?')[0];
      const fullUrl = `${baseUri}?w=1024&h=1024`;
      if (seenUrls.has(fullUrl)) continue;
      seenUrls.add(fullUrl);

      output.push({
        source: XBOX_SOURCE,
        title,
        url: fullUrl,
        thumbUrl: `${baseUri}?w=256&h=256`,
        matchScore: this.titleMatchScore(gameName, title),
        isSquare: true
      });
    }

    output.sort((a, b) => b.matchScore - a.matchScore);
    return output.slice(0, max);
  }

  async searchPlayStationStore(gameName, max = 4) {
    const variables = {
      countryCode: 'US',
      languageCode: 'en',
      nextCursor: '',
      pageOffset: 0,
      pageSize: 24,
      searchTerm: gameName
    };

    const url = this._buildPersistedQueryUrl(
      'https://web.np.playstation.com/api/graphql/v1/op',
      'getSearchResults',
      variables,
      PSN_SEARCH_HASH
    );

    const root = await this._getJson(url, {
      'x-apollo-operation-name': 'getSearchResults'
    });

    const results = root && root.data && root.data.universalSearch && Array.isArray(root.data.universalSearch.results)
      ? root.data.universalSearch.results
      : [];

    const output = [];
    const seenUrls = new Set();

    for (const product of results) {
      if (!product) continue;
      const cls = String(product.localizedStoreDisplayClassification || '').toLowerCase();
      if (PSN_EXCLUDED_CLASSIFICATIONS.has(cls)) continue;

      const media = Array.isArray(product.media) ? product.media : [];
      const master = media.find((m) => m && m.type === 'IMAGE' && m.role === 'MASTER' && m.url);
      if (!master) continue;

      const baseUrl = String(master.url).split('?')[0];
      const fullUrl = `${baseUrl}?w=1024`;
      if (seenUrls.has(fullUrl)) continue;
      seenUrls.add(fullUrl);

      const title = product.name || '';
      output.push({
        source: PLAYSTATION_SOURCE,
        title,
        url: fullUrl,
        thumbUrl: `${baseUrl}?w=256`,
        matchScore: this.titleMatchScore(gameName, title),
        isSquare: true
      });
    }

    output.sort((a, b) => b.matchScore - a.matchScore);
    return output.slice(0, max);
  }

  async searchNintendoEshop(gameName, max = 4) {
    const url = `https://searching.nintendo-europe.com/en/select?q=${encodeURIComponent(gameName)}&rows=10&wt=json&fq=type:GAME`;
    const root = await this._getJson(url);
    const docs = root && root.response && Array.isArray(root.response.docs) ? root.response.docs : [];

    const output = [];
    const seenUrls = new Set();

    for (const doc of docs) {
      if (!doc || !doc.image_url_sq_s) continue;
      let imgUrl = String(doc.image_url_sq_s);
      if (imgUrl.startsWith('//')) imgUrl = `https:${imgUrl}`;
      if (seenUrls.has(imgUrl)) continue;
      seenUrls.add(imgUrl);

      const title = doc.title || '';
      output.push({
        source: NINTENDO_SOURCE,
        title,
        url: imgUrl,
        thumbUrl: imgUrl,
        matchScore: this.titleMatchScore(gameName, title),
        isSquare: true
      });
    }

    output.sort((a, b) => b.matchScore - a.matchScore);
    return output.slice(0, max);
  }

  async searchIgn(gameName, max = 4) {
    const variables = {
      term: gameName,
      count: 10,
      objectType: 'Game'
    };

    const url = this._buildPersistedQueryUrl(
      'https://mollusk.apis.ign.com/graphql',
      'SearchObjectsByName',
      variables,
      IGN_SEARCH_HASH
    );

    const root = await this._getJson(url, {
      'apollographql-client-name': 'kraken',
      'apollographql-client-version': 'v0.98.36',
      'x-apollo-operation-name': 'SearchObjectsByName'
    });

    const objects = root && root.data && root.data.searchObjectsByName && Array.isArray(root.data.searchObjectsByName.objects)
      ? root.data.searchObjectsByName.objects
      : [];

    const output = [];
    const seenUrls = new Set();

    for (const game of objects) {
      if (!game || !game.primaryImage || !game.primaryImage.url) continue;
      const baseUrl = String(game.primaryImage.url).split('?')[0];
      const fullUrl = `${baseUrl}?width=1024&crop=1%3A1`;
      if (seenUrls.has(fullUrl)) continue;
      seenUrls.add(fullUrl);

      const title = (game.metadata && game.metadata.names && game.metadata.names.name) || '';
      output.push({
        source: IGN_SOURCE,
        title,
        url: fullUrl,
        thumbUrl: `${baseUrl}?width=256&crop=1%3A1`,
        matchScore: this.titleMatchScore(gameName, title),
        isSquare: true
      });
    }

    output.sort((a, b) => b.matchScore - a.matchScore);
    return output.slice(0, max);
  }

  async searchAll(gameName, maxPerSource = 4) {
    if (!gameName || !String(gameName).trim()) return [];
    const key = `${this.normalizeTitle(gameName)}|${maxPerSource}`;
    if (!key || key === `|${maxPerSource}`) return [];

    if (this.memoryCache.has(key)) {
      return this.memoryCache.get(key).slice();
    }

    const disk = this._loadDiskCache();
    const cachedEntry = disk[key];
    if (cachedEntry && Array.isArray(cachedEntry.items) && (Date.now() - (cachedEntry.ts || 0) < CACHE_TTL_MS)) {
      this.memoryCache.set(key, cachedEntry.items);
      return cachedEntry.items.slice();
    }

    const [xbox, psn, nintendo, ign] = await Promise.all([
      this._safeSearch((n, m) => this.searchXboxStore(n, m), gameName, maxPerSource),
      this._safeSearch((n, m) => this.searchPlayStationStore(n, m), gameName, maxPerSource),
      this._safeSearch((n, m) => this.searchNintendoEshop(n, m), gameName, maxPerSource),
      this._safeSearch((n, m) => this.searchIgn(n, m), gameName, maxPerSource)
    ]);

    const combined = [...xbox, ...psn, ...nintendo, ...ign];
    if (combined.length > 0) {
      this.memoryCache.set(key, combined);
      disk[key] = { ts: Date.now(), items: combined };
      this._saveDiskCache();
    }
    return combined;
  }

  async findBestExactMatch(gameName) {
    const all = await this.searchAll(gameName, 2);
    const sourceRank = {
      [XBOX_SOURCE]: 0,
      [PLAYSTATION_SOURCE]: 1,
      [NINTENDO_SOURCE]: 2,
      [IGN_SOURCE]: 3
    };
    const exact = all.filter((item) => item && item.matchScore >= 1.0 && item.url);
    exact.sort((a, b) => (sourceRank[a.source] ?? 9) - (sourceRank[b.source] ?? 9));
    return exact[0] || null;
  }
}

module.exports = new StoreArtworkClient();
module.exports.sources = {
  XBOX_SOURCE,
  PLAYSTATION_SOURCE,
  NINTENDO_SOURCE,
  IGN_SOURCE
};
