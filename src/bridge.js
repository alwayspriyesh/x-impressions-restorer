(function () {
  "use strict";

  const SETTINGS_STORAGE_KEY = "__xir_settings__";
  const BRIDGE_SOURCE = "x-impressions-restorer-bridge";
  const DEFAULT_SETTINGS = {
    enabled: true,
    mode: "classic",
    numberFormat: "compact",
  };

  const storageApi =
    (typeof browser !== "undefined" && browser.storage && (browser.storage.sync || browser.storage.local)) ||
    (typeof chrome !== "undefined" && chrome.storage && (chrome.storage.sync || chrome.storage.local));

  function normalize(raw) {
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

  function broadcastSettings(settings) {
    const normalized = normalize(settings);
    try {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage quota or restricted context errors
    }

    try {
      window.postMessage(
        {
          source: BRIDGE_SOURCE,
          type: "SETTINGS_UPDATE",
          settings: normalized,
        },
        window.location.origin
      );
    } catch {
      // Ignore cross-origin postMessage edge cases
    }
  }

  function syncFromStorage() {
    if (!storageApi) {
      broadcastSettings(DEFAULT_SETTINGS);
      return;
    }

    try {
      const result = storageApi.get(DEFAULT_SETTINGS, (items) => {
        if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.lastError) {
          broadcastSettings(DEFAULT_SETTINGS);
          return;
        }
        broadcastSettings(items);
      });
      // Support Promise-based browser.storage.get in Firefox
      if (result && typeof result.then === "function") {
        result.then(broadcastSettings).catch(() => broadcastSettings(DEFAULT_SETTINGS));
      }
    } catch {
      broadcastSettings(DEFAULT_SETTINGS);
    }
  }

  // Push initial settings into localStorage + MAIN world as early as possible
  syncFromStorage();

  // Listen for live setting changes from the extension popup
  const storageOnChanged =
    (typeof browser !== "undefined" && browser.storage && browser.storage.onChanged) ||
    (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged);

  if (storageOnChanged && typeof storageOnChanged.addListener === "function") {
    storageOnChanged.addListener((changes, areaName) => {
      if (areaName !== "sync" && areaName !== "local") return;
      if (changes.enabled || changes.mode || changes.numberFormat) {
        syncFromStorage();
      }
    });
  }
})();
