(function (root) {
  "use strict";

  const SETTINGS_STORAGE_KEY = "__xir_settings__";
  const BRIDGE_SOURCE = "x-impressions-restorer-bridge";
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

  function parseViewCount(raw) {
    if (raw === null || raw === undefined || raw === "") return null;
    if (typeof raw === "number") {
      return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : null;
    }
    if (typeof raw === "string") {
      const cleaned = raw.trim().replace(/,/g, "");
      if (!/^\d+$/.test(cleaned)) return null;
      const num = Number(cleaned);
      return Number.isSafeInteger(num) && num >= 0 ? num : null;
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
    // Use Intl compact formatting for CJK locales where X displays 万/億/만
    if (lang.startsWith("zh") || lang.startsWith("ja") || lang.startsWith("ko")) {
      try {
        return new Intl.NumberFormat(locale, {
          notation: "compact",
          maximumFractionDigits: 1,
        }).format(num);
      } catch {
        // Fall through to standard K/M/B formatter
      }
    }

    // Match X's clean English-style compact notation (1.2K, 14.5K, 1.2M, 1.1B)
    const tiers = [
      { threshold: 1e9, suffix: "B" },
      { threshold: 1e6, suffix: "M" },
      { threshold: 1e3, suffix: "K" },
    ];

    for (const tier of tiers) {
      if (num >= tier.threshold) {
        const scaled = num / tier.threshold;
        // X shows one decimal place under 100 (e.g., 1.2K, 14.5K) and whole numbers at 100+ (e.g., 125K)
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

  function patchConfigMap(configMap) {
    if (!configMap || typeof configMap !== "object") return false;
    let patched = false;
    if (Object.prototype.hasOwnProperty.call(configMap, FLAG_KEY)) {
      const entry = configMap[FLAG_KEY];
      if (entry && typeof entry === "object" && "value" in entry) {
        entry.value = false;
        patched = true;
      } else if (typeof entry === "boolean") {
        configMap[FLAG_KEY] = false;
        patched = true;
      }
    }
    return patched;
  }

  function patchFeatureSwitches(state) {
    if (!state || typeof state !== "object") return false;
    const fs = state.featureSwitch;
    if (!fs || typeof fs !== "object") return false;

    let patched = false;
    if (patchConfigMap(fs.defaultConfig)) patched = true;
    if (fs.user && patchConfigMap(fs.user.config)) patched = true;
    if (patchConfigMap(fs.debug)) patched = true;
    if (patchConfigMap(fs.customOverrides)) patched = true;

    // Also proactively ensure the switch is false in defaultConfig if present
    if (fs.defaultConfig && typeof fs.defaultConfig === "object") {
      if (!Object.prototype.hasOwnProperty.call(fs.defaultConfig, FLAG_KEY)) {
        fs.defaultConfig[FLAG_KEY] = { value: false };
      }
    }
    return patched;
  }

  function unwrapTweetResult(node) {
    if (!node || typeof node !== "object") return null;
    if (node.__typename === "TweetWithVisibilityResults" && node.tweet) {
      return node.tweet;
    }
    if (node.tweet && typeof node.tweet === "object" && (node.tweet.rest_id || node.tweet.views)) {
      return node.tweet;
    }
    return node;
  }

  function setCacheEntry(cache, tweetId, count, maxEntries) {
    if (!tweetId || count === null) return;
    const id = String(tweetId);
    const existing = cache.get(id);
    // Prefer the fresher/larger view count if already cached, unless overwritten explicitly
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

    // Check retweet target first so repost wrappers resolve to the original post's impressions
    const retweetNode =
      unwrapped.legacy &&
      unwrapped.legacy.retweeted_status_result &&
      unwrapped.legacy.retweeted_status_result.result;
    if (retweetNode) {
      const innerCount = extractTweetCount(retweetNode);
      if (innerCount !== null) return innerCount;
    }

    if (unwrapped.views && typeof unwrapped.views === "object") {
      const parsed = parseViewCount(unwrapped.views.count);
      if (parsed !== null) return parsed;
    }

    if (unwrapped.ext_views && typeof unwrapped.ext_views === "object") {
      const parsed = parseViewCount(unwrapped.ext_views.count);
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
      if (unwrapped && unwrapped.rest_id) {
        const count = extractTweetCount(unwrapped);
        if (count !== null) {
          setCacheEntry(cache, unwrapped.rest_id, count, maxEntries);
          extracted++;
        }
      }

      // Also support normalized tweet objects keyed by id_str
      if (typeof current.id_str === "string" && current.views && typeof current.views === "object") {
        const count = parseViewCount(current.views.count);
        if (count !== null) {
          setCacheEntry(cache, current.id_str, count, maxEntries);
          extracted++;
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
    FLAG_KEY,
    DEFAULT_SETTINGS,
    normalizeSettings,
    readCachedSettings,
    parseViewCount,
    formatExactCount,
    formatViewCount,
    patchFeatureSwitches,
    extractViewsFromPayload,
    extractTweetCount,
    setCacheEntry,
  };

  root.__XIR_CORE__ = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
