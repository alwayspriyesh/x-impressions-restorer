(function () {
  "use strict";

  const DEFAULT_SETTINGS = {
    enabled: true,
    mode: "classic",
    numberFormat: "compact",
  };

  const storageApi =
    (typeof browser !== "undefined" && browser.storage && (browser.storage.sync || browser.storage.local)) ||
    (typeof chrome !== "undefined" && chrome.storage && (chrome.storage.sync || chrome.storage.local));

  const enabledToggle = document.getElementById("enabled-toggle");
  const controlsSection = document.getElementById("controls-section");
  const reloadBanner = document.getElementById("reload-banner");
  const modeRadios = Array.from(document.querySelectorAll('input[name="mode"]'));
  const formatRadios = Array.from(document.querySelectorAll('input[name="numberFormat"]'));

  let initialMode = DEFAULT_SETTINGS.mode;
  let initialEnabled = DEFAULT_SETTINGS.enabled;

  function render(settings) {
    enabledToggle.checked = Boolean(settings.enabled);
    controlsSection.classList.toggle("disabled", !settings.enabled);

    for (const radio of modeRadios) {
      radio.checked = radio.value === settings.mode;
    }
    for (const radio of formatRadios) {
      radio.checked = radio.value === settings.numberFormat;
    }
  }

  function save(partial, showReloadHint) {
    if (!storageApi) return;
    storageApi.set(partial);
    if (showReloadHint) {
      reloadBanner.hidden = false;
    }
  }

  function loadSettings() {
    if (!storageApi) {
      render(DEFAULT_SETTINGS);
      return;
    }

    const onLoad = (items) => {
      const settings = {
        enabled: typeof items.enabled === "boolean" ? items.enabled : DEFAULT_SETTINGS.enabled,
        mode: items.mode === "alongside" || items.mode === "classic" ? items.mode : DEFAULT_SETTINGS.mode,
        numberFormat:
          items.numberFormat === "exact" || items.numberFormat === "compact"
            ? items.numberFormat
            : DEFAULT_SETTINGS.numberFormat,
      };
      initialMode = settings.mode;
      initialEnabled = settings.enabled;
      render(settings);
    };

    try {
      const maybePromise = storageApi.get(DEFAULT_SETTINGS, (items) => {
        if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.lastError) {
          onLoad(DEFAULT_SETTINGS);
          return;
        }
        onLoad(items || DEFAULT_SETTINGS);
      });
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(onLoad).catch(() => onLoad(DEFAULT_SETTINGS));
      }
    } catch {
      onLoad(DEFAULT_SETTINGS);
    }
  }

  enabledToggle.addEventListener("change", () => {
    const enabled = enabledToggle.checked;
    controlsSection.classList.toggle("disabled", !enabled);
    // Turning off Classic Native mode requires a tab reload to restore X's initial state cleanly
    const needsReload = initialMode === "classic" && enabled !== initialEnabled;
    save({ enabled }, needsReload);
  });

  for (const radio of modeRadios) {
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      save({ mode: radio.value }, radio.value !== initialMode);
    });
  }

  for (const radio of formatRadios) {
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      save({ numberFormat: radio.value }, false);
    });
  }

  loadSettings();
})();
