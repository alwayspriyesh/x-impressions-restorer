(function () {
  "use strict";

  const core = globalThis.__XIR_CORE__;
  if (!core) return;

  const settings = core.readCachedSettings();
  globalThis.__XIR_FLAG_PATCHED__ = false;

  // Only flip X's native feature switch when enabled and in Classic Native mode
  if (!settings.enabled || settings.mode !== "classic") {
    return;
  }

  function applyPatch(stateObj) {
    if (!stateObj || typeof stateObj !== "object") return stateObj;
    try {
      const didPatch = core.patchFeatureSwitches(stateObj);
      if (didPatch) {
        globalThis.__XIR_FLAG_PATCHED__ = true;
      }
    } catch {
      // Never break X hydration if internal structure changes
    }
    return stateObj;
  }

  // Case 1: __INITIAL_STATE__ already exists before our trap runs
  if (typeof window.__INITIAL_STATE__ !== "undefined" && window.__INITIAL_STATE__ !== null) {
    applyPatch(window.__INITIAL_STATE__);
    return;
  }

  // Case 2: Intercept __INITIAL_STATE__ assignment synchronously before React mounts
  let internalState;
  try {
    Object.defineProperty(window, "__INITIAL_STATE__", {
      configurable: true,
      enumerable: true,
      get() {
        return internalState;
      },
      set(nextState) {
        internalState = applyPatch(nextState);
      },
    });
  } catch {
    // If window.__INITIAL_STATE__ is non-configurable, views-injector.js will handle fallback rendering
  }
})();
