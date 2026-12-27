(function () {
  "use strict";

  const core = globalThis.__XIR_CORE__;
  if (!core) return;

  const settings = core.readCachedSettings();
  globalThis.__XIR_FLAG_PATCHED__ = false;

  if (!settings.enabled || settings.mode !== "classic") {
    return;
  }

  function applyPatch(stateObj) {
    if (!stateObj || typeof stateObj !== "object") return stateObj;
    try {
      if (core.patchFeatureSwitches(stateObj)) {
        globalThis.__XIR_FLAG_PATCHED__ = true;
      } else if (!stateObj.featureSwitch) {
        // Guard against deferred assignment: window.__INITIAL_STATE__.featureSwitch = ...
        let innerFs;
        try {
          Object.defineProperty(stateObj, "featureSwitch", {
            configurable: true,
            enumerable: true,
            get() {
              return innerFs;
            },
            set(nextFs) {
              innerFs = nextFs;
              if (nextFs && typeof nextFs === "object") {
                if (core.patchFeatureSwitches({ featureSwitch: nextFs })) {
                  globalThis.__XIR_FLAG_PATCHED__ = true;
                }
              }
            },
          });
        } catch {
          // Non-configurable property — views-injector.js fallback will handle it
        }
      }
    } catch {
      // Never break X hydration if internal structure changes
    }
    return stateObj;
  }

  if (typeof window.__INITIAL_STATE__ !== "undefined" && window.__INITIAL_STATE__ !== null) {
    applyPatch(window.__INITIAL_STATE__);
    return;
  }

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
    // If window.__INITIAL_STATE__ is non-configurable, views-injector.js handles fallback rendering
  }
})();
