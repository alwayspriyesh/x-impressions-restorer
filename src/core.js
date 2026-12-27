(function (root) {
  "use strict";

  const SETTINGS_STORAGE_KEY = "__xir_settings__";
  const BRIDGE_SOURCE = "x-impressions-restorer-bridge";
  const PAGE_SOURCE = "x-impressions-restorer-page";
  const FLAG_KEY = "responsive_web_grok_replaces_view_count_enabled";

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    mode: "classic", // "classic" | "alongside"
    numberFormat: "compact", // "compact" | "exact"
  });

  function normalizeSettings(raw) {
    const input = raw && typeof raw === "object" ? raw : {};
    return {
      enabled: typeof input.enabled === "boolean" ? input.enabled : DEFAULT_SETTINGS.enabled,
      mode: input.mode === "alongside" || input.mode === "classic" ? input.mode : DEFAULT_SETTINGS.mode,
      numberFormat:
        input.numberFormat === "exact" || input.numberFormat === "compact"
          ? input.numberFormat
          : DEFAULT_SETTINGS.numberFormat,
    };
  }

  function readCachedSettings() {
    try {
      const raw = root.localStorage && root.localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (!raw) return normalizeSettings(null);
      return normalizeSettings(JSON.parse(raw));
    } catch {
      return normalizeSettings(null);
    }
  }

  function encodeRelayTweetId(tweetId) {
    if (!tweetId) return null;
    const raw = `Tweet:${String(tweetId)}`;
    try {
      if (typeof root.btoa === "function") {
        return root.btoa(raw);
      }
      if (typeof Buffer !== "undefined") {
        return Buffer.from(raw, "utf8").toString("base64");
      }
    } catch {
      return null;
    }
    return null;
  }

  function decodeRelayTweetId(relayId) {
    if (typeof relayId !== "string" || !relayId) return null;

    // Support unencoded Relay wrapper IDs such as "TweetResults:2137074618808807896" or "Tweet:..."
    const directMatch = relayId.match(/^(?:TweetResults|Tweet):(\d+)$/);
    if (directMatch) return directMatch[1];

    try {
      let decoded = "";
      if (typeof root.atob === "function") {
        decoded = root.atob(relayId);
      } else if (typeof Buffer !== "undefined") {
        decoded = Buffer.from(relayId, "base64").toString("utf8");
      }
      const match = decoded.match(/^Tweet:(\d+)$/);
      return match ? match[1] : null;
    } catch {
      return null;
    }
  }

  function isXApiUrl(url) {
    if (typeof url !== "string" || !url) return false;
    const lower = url.toLowerCase();
    return (
      lower.includes("graphql") ||
      lower.includes("/i/api/") ||
      lower.includes("api.x.com/") ||
      lower.includes("api.twitter.com/")
    );
  }

  function parseStatusUrl(href) {
    if (typeof href !== "string" || !href) return null;
    const match = href.match(/^(?:https?:\/\/[^/]+)?\/([^/?#]+)\/status\/(\d+)(?:\/(photo|video|analytics|quotes|likes|retweets|history)\b)?/);
    if (!match) return null;
    return {
      handle: match[1],
      tweetId: match[2],
      subpath: match[3] || null,
      analyticsPath: `/${match[1]}/status/${match[2]}/analytics`,
    };
  }

  function parseViewCount(raw) {
    if (raw === null || raw === undefined || raw === "") return null;
    if (typeof raw === "number") {
      return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : null;
    }
    if (typeof raw === "string") {
      const cleaned = raw.trim().replace(/[,\s\u00A0]/g, "");
      if (!/^\d+$/.test(cleaned)) return null;
      const num = Number(cleaned);
      return Number.isSafeInteger(num) && num >= 0 ? num : null;
    }
    return null;
  }

  function parseViewsFromAriaLabel(label) {
    if (typeof label !== "string" || !label) return null;

    const patterns = [
      /(\d[\d,.\s\u00A0]*)\s*views?\b/i,
      /(\d[\d,.\s\u00A0]*)\s*(?:次查看|次觀看|次浏览|件の表示|조회|vues?|Aufrufe?|visualizaciones?|visualizações?|visualizzazioni|просмотр)/i,
    ];

    for (let i = 0; i < patterns.length; i++) {
      const match = label.match(patterns[i]);
      if (match) {
        const digitsOnly = match[1].replace(/[,\s\u00A0.]/g, "");
        const parsed = parseViewCount(digitsOnly);
        if (parsed !== null) return parsed;
      }
    }
    return null;
  }

  function formatExactCount(count, locale) {
    const num = parseViewCount(count);
    if (num === null) return "";
    try {
      return new Intl.NumberFormat(locale || "en-US").format(num);
    } catch {
      return String(num);
    }
  }

  function formatViewCount(count, formatMode, locale) {
    const num = parseViewCount(count);
    if (num === null) return "";
    if (formatMode === "exact" || num < 1000) {
      return formatExactCount(num, locale);
    }

    const lang = (locale || "en-US").toLowerCase();
    if (lang.startsWith("zh") || lang.startsWith("ja") || lang.startsWith("ko")) {
      try {
        return new Intl.NumberFormat(locale, {
          notation: "compact",
          maximumFractionDigits: 1,
        }).format(num);
      } catch {
        // Fall through to K/M/B formatter
      }
    }

    const tiers = [
      { threshold: 1e9, suffix: "B" },
      { threshold: 1e6, suffix: "M" },
      { threshold: 1e3, suffix: "K" },
    ];

    for (const tier of tiers) {
      if (num >= tier.threshold) {
        const scaled = num / tier.threshold;
        if (scaled < 100) {
          const rounded = Math.floor(scaled * 10) / 10;
          const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
          return `${text}${tier.suffix}`;
        }
        return `${Math.floor(scaled)}${tier.suffix}`;
      }
    }

    return String(num);
  }

  function forceFlagFalse(configMap, forceInsert) {
    if (!configMap || typeof configMap !== "object") return false;
    const hasKey = Object.prototype.hasOwnProperty.call(configMap, FLAG_KEY);
    if (!hasKey && !forceInsert) return false;

    const existing = configMap[FLAG_KEY];
    if (existing && typeof existing === "object") {
      configMap[FLAG_KEY] = { ...existing, value: false };
    } else if (typeof existing === "boolean") {
      configMap[FLAG_KEY] = false;
    } else {
      configMap[FLAG_KEY] = { value: false };
    }
    return true;
  }

  function patchFeatureSwitches(state) {
    if (!state || typeof state !== "object") return false;
    const fs = state.featureSwitch;
    if (!fs || typeof fs !== "object") return false;

    let patched = false;
    if (forceFlagFalse(fs.defaultConfig, true)) patched = true;
    if (fs.user && forceFlagFalse(fs.user.config, true)) patched = true;
    if (forceFlagFalse(fs.debug, false)) patched = true;
    if (forceFlagFalse(fs.customOverrides, false)) patched = true;

    return patched;
  }

  function resolveRelayRef(source, val) {
    if (!val || typeof val !== "object") return val;
    if (typeof val.__ref === "string") {
      return source.get(val.__ref) || null;
    }
    return val;
  }

  function findRelayRepostTarget(source, rec, legacy) {
    const candidateKeys = [
      "retweeted_tweet_results",
      "retweeted_status_result",
      "retweeted_status_results",
      "reposted_tweet_results",
      "retweeted_tweet",
      "retweeted_status",
    ];

    const containers = [rec, legacy];
    for (let c = 0; c < containers.length; c++) {
      const container = containers[c];
      if (!container || typeof container !== "object") continue;

      for (let i = 0; i < candidateKeys.length; i++) {
        const raw = container[candidateKeys[i]];
        if (!raw) continue;
        const resolved = resolveRelayRef(source, raw);
        if (!resolved || typeof resolved !== "object") continue;
        const target = resolveRelayRef(source, resolved.result) || resolved;
        if (target && target.__id && target.__id !== rec.__id) {
          return target;
        }
      }

      const keys = Object.keys(container);
      for (let i = 0; i < keys.length; i++) {
        if (!/^(?:retweeted|reposted)_/i.test(keys[i])) continue;
        const resolved = resolveRelayRef(source, container[keys[i]]);
        if (!resolved || typeof resolved !== "object") continue;
        const target = resolveRelayRef(source, resolved.result) || resolved;
        if (target && target.__id && target.__id !== rec.__id) {
          return target;
        }
      }
    }

    return null;
  }

  function extractViewCountFromRelayStore(source, relayId, tweetId, depth = 0) {
    if (!source || typeof source.get !== "function" || depth > 5) return null;

    const lookupCandidates = [];
    if (relayId) lookupCandidates.push(relayId);
    const decodedFromRelay = relayId ? decodeRelayTweetId(relayId) : null;
    const numericId = tweetId || decodedFromRelay;
    if (numericId) {
      const encoded = encodeRelayTweetId(numericId);
      if (encoded && !lookupCandidates.includes(encoded)) {
        lookupCandidates.push(encoded);
      }
      const resultsId = `TweetResults:${numericId}`;
      if (!lookupCandidates.includes(resultsId)) {
        lookupCandidates.push(resultsId);
      }
    }

    let rec = null;
    for (let i = 0; i < lookupCandidates.length; i++) {
      const candidate = source.get(lookupCandidates[i]);
      if (candidate && typeof candidate === "object") {
        rec = candidate;
        break;
      }
    }
    if (!rec) return null;

    // Unwrap TweetResults / TweetWithVisibilityResults wrappers
    if (rec.result) {
      const innerResult = resolveRelayRef(source, rec.result);
      if (innerResult && innerResult.__id && innerResult.__id !== rec.__id) {
        const innerCount = extractViewCountFromRelayStore(source, innerResult.__id, null, depth + 1);
        if (innerCount !== null) return innerCount;
      }
    }

    if (rec.__typename === "TweetWithVisibilityResults" && rec.tweet) {
      const inner = resolveRelayRef(source, rec.tweet);
      if (inner && inner.__id && inner.__id !== rec.__id) {
        const innerCount = extractViewCountFromRelayStore(source, inner.__id, null, depth + 1);
        if (innerCount !== null) return innerCount;
      }
    }

    // Resolve reposts to the original tweet's impressions
    const legacy = resolveRelayRef(source, rec.legacy);
    const rtTarget = findRelayRepostTarget(source, rec, legacy);
    if (rtTarget) {
      const rtCount = extractViewCountFromRelayStore(source, rtTarget.__id, null, depth + 1);
      if (rtCount !== null) return rtCount;
    }

    // Standard x-web Relay ViewCountInfo record: rec.views -> { __typename: "ViewCountInfo", count: "898" }
    const viewsRec = resolveRelayRef(source, rec.views);
    if (viewsRec && typeof viewsRec === "object") {
      const parsed = parseViewCount(viewsRec.count);
      if (parsed !== null) return parsed;
    }

    const extViewsRec = resolveRelayRef(source, rec.ext_views);
    if (extViewsRec && typeof extViewsRec === "object") {
      const parsed = parseViewCount(extViewsRec.count);
      if (parsed !== null) return parsed;
    }

    if (rec.view_count !== undefined) {
      const parsed = parseViewCount(rec.view_count);
      if (parsed !== null) return parsed;
    }
    if (rec.viewCount !== undefined) {
      const parsed = parseViewCount(rec.viewCount);
      if (parsed !== null) return parsed;
    }

    return null;
  }

  function unwrapTweetResult(node) {
    if (!node || typeof node !== "object") return null;
    if (node.__typename === "TweetWithVisibilityResults" && node.tweet) {
      return node.tweet;
    }
    if (
      node.tweet &&
      typeof node.tweet === "object" &&
      (node.tweet.rest_id || node.tweet.id_str || node.tweet.id || node.tweet.views)
    ) {
      return node.tweet;
    }
    return node;
  }

  function setCacheEntry(cache, tweetId, count, maxEntries) {
    if (!tweetId || count === null) return;
    const id = String(tweetId);
    const existing = cache.get(id);
    if (existing !== undefined) {
      cache.delete(id);
    }
    cache.set(id, existing !== undefined ? Math.max(existing, count) : count);

    const limit = typeof maxEntries === "number" && maxEntries > 0 ? maxEntries : 5000;
    while (cache.size > limit) {
      const oldestKey = cache.keys().next().value;
      cache.delete(oldestKey);
    }
  }

  function extractTweetCount(tweetObj) {
    const unwrapped = unwrapTweetResult(tweetObj);
    if (!unwrapped || typeof unwrapped !== "object") return null;

    const retweetCandidates = [
      unwrapped.retweeted_status,
      unwrapped.retweeted_tweet,
      unwrapped.retweeted_tweet_results && unwrapped.retweeted_tweet_results.result,
      unwrapped.retweeted_status_result && unwrapped.retweeted_status_result.result,
      unwrapped.legacy &&
        unwrapped.legacy.retweeted_status_result &&
        unwrapped.legacy.retweeted_status_result.result,
    ];
    for (let i = 0; i < retweetCandidates.length; i++) {
      if (retweetCandidates[i]) {
        const innerCount = extractTweetCount(retweetCandidates[i]);
        if (innerCount !== null) return innerCount;
      }
    }

    if (unwrapped.views && typeof unwrapped.views === "object") {
      const parsed = parseViewCount(unwrapped.views.count);
      if (parsed !== null) return parsed;
    }

    if (unwrapped.ext_views && typeof unwrapped.ext_views === "object") {
      const parsed = parseViewCount(unwrapped.ext_views.count);
      if (parsed !== null) return parsed;
    }

    if (unwrapped.viewCount !== undefined) {
      const parsed = parseViewCount(unwrapped.viewCount);
      if (parsed !== null) return parsed;
    }

    if (unwrapped.view_count !== undefined) {
      const parsed = parseViewCount(unwrapped.view_count);
      if (parsed !== null) return parsed;
    }

    return null;
  }

  function extractViewsFromPayload(payload, cache, maxEntries = 5000) {
    if (!payload || typeof payload !== "object" || !(cache instanceof Map)) return 0;

    let extracted = 0;
    const visited = new WeakSet();
    const stack = [payload];

    while (stack.length > 0) {
      const current = stack.pop();
      if (!current || typeof current !== "object") continue;
      if (visited.has(current)) continue;
      visited.add(current);

      if (Array.isArray(current)) {
        for (let i = 0; i < current.length; i++) {
          const item = current[i];
          if (item && typeof item === "object") stack.push(item);
        }
        continue;
      }

      const unwrapped = unwrapTweetResult(current);
      if (unwrapped) {
        const decodedRelayId = typeof unwrapped.id === "string" ? decodeRelayTweetId(unwrapped.id) : null;
        const primaryId = unwrapped.rest_id || unwrapped.id_str || decodedRelayId;
        if (primaryId) {
          const count = extractTweetCount(unwrapped);
          if (count !== null) {
            setCacheEntry(cache, primaryId, count, maxEntries);
            extracted++;
            if (unwrapped.id_str && unwrapped.id_str !== primaryId) {
              setCacheEntry(cache, unwrapped.id_str, count, maxEntries);
            }
          }
        }
      }

      const keys = Object.keys(current);
      for (let i = 0; i < keys.length; i++) {
        const val = current[keys[i]];
        if (val && typeof val === "object") {
          stack.push(val);
        }
      }
    }

    return extracted;
  }

  const api = {
    SETTINGS_STORAGE_KEY,
    BRIDGE_SOURCE,
    PAGE_SOURCE,
    FLAG_KEY,
    DEFAULT_SETTINGS,
    normalizeSettings,
    readCachedSettings,
    encodeRelayTweetId,
    decodeRelayTweetId,
    isXApiUrl,
    parseStatusUrl,
    parseViewCount,
    parseViewsFromAriaLabel,
    formatExactCount,
    formatViewCount,
    patchFeatureSwitches,
    extractViewCountFromRelayStore,
    extractViewsFromPayload,
    extractTweetCount,
    setCacheEntry,
  };

  root.__XIR_CORE__ = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
