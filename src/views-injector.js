(function () {
  "use strict";

  const core = globalThis.__XIR_CORE__;
  if (!core) return;

  const MAX_CACHE_ENTRIES = 5000;
  const INJECTED_ATTR = "data-xir-views";
  const COUNT_ATTR = "data-xir-count";
  const TWEET_ID_ATTR = "data-xir-tweet-id";

  // X's official 24x24 bar-chart analytics SVG path
  const ANALYTICS_SVG_PATH =
    "M8.75 21V3h2v18h-2zM18 21V8.5h2V21h-2zM4 21l.004-10h2L6 21H4zm9.248 0v-7h2v7h-2z";

  const viewCountCache = new Map();
  let currentSettings = core.readCachedSettings();
  let cachedRelayEnv = null;
  let rafScheduled = false;
  let observer = null;

  const stats = {
    frontend: "unknown",
    hasRelayStore: false,
    articlesFound: 0,
    nativeCount: 0,
    injectedCount: 0,
    lastScanAt: 0,
  };

  // --- 1. Passive GraphQL Response Observer (Zero extra requests) ---

  function installNetworkObserver() {
    if (typeof window.fetch === "function" && !window.fetch.__xirWrapped) {
      const originalFetch = window.fetch;
      const wrappedFetch = function (...args) {
        const requestUrl =
          typeof args[0] === "string"
            ? args[0]
            : args[0] && typeof args[0].url === "string"
              ? args[0].url
              : "";

        const promise = originalFetch.apply(this, args);

        if (core.isXApiUrl(requestUrl)) {
          promise
            .then((response) => {
              if (!response || !response.ok) return;
              const contentType = response.headers && response.headers.get("content-type");
              if (contentType && !contentType.includes("json")) return;
              return response
                .clone()
                .json()
                .then((data) => {
                  const found = core.extractViewsFromPayload(data, viewCountCache, MAX_CACHE_ENTRIES);
                  if (found > 0) scheduleScan();
                })
                .catch(() => {});
            })
            .catch(() => {});
        }

        return promise;
      };
      wrappedFetch.__xirWrapped = true;
      try {
        window.fetch = wrappedFetch;
      } catch {
        // Ignore if fetch is non-writable
      }
    }

    if (
      typeof window.XMLHttpRequest === "function" &&
      window.XMLHttpRequest.prototype &&
      !window.XMLHttpRequest.prototype.__xirWrapped
    ) {
      const origOpen = window.XMLHttpRequest.prototype.open;
      const origSend = window.XMLHttpRequest.prototype.send;

      window.XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        this.__xirUrl = typeof url === "string" ? url : "";
        return origOpen.call(this, method, url, ...rest);
      };

      window.XMLHttpRequest.prototype.send = function (...args) {
        if (core.isXApiUrl(this.__xirUrl)) {
          this.addEventListener("load", () => {
            try {
              if (this.status >= 200 && this.status < 300 && typeof this.responseText === "string") {
                const data = JSON.parse(this.responseText);
                const found = core.extractViewsFromPayload(data, viewCountCache, MAX_CACHE_ENTRIES);
                if (found > 0) scheduleScan();
              }
            } catch {
              // Ignore non-JSON payloads
            }
          });
        }
        return origSend.apply(this, args);
      };

      window.XMLHttpRequest.prototype.__xirWrapped = true;
    }
  }

  // --- 2. React Fiber & Relay Store Extraction ---

  function getReactFiber(el) {
    if (!el || typeof el !== "object") return null;
    const keys = Object.keys(el);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$")) {
        return el[k];
      }
    }
    return null;
  }

  function findRelayEnvFromFiber(startFiber) {
    let f = startFiber;
    let steps = 0;
    while (f && steps < 400) {
      const p = f.memoizedProps;
      if (p && typeof p === "object") {
        const v = p.value;
        if (v && typeof v === "object") {
          if (v.environment && typeof v.environment.getStore === "function") {
            return v.environment;
          }
          if (typeof v.getStore === "function") {
            return v;
          }
        }
        if (p.environment && typeof p.environment.getStore === "function") {
          return p.environment;
        }
      }
      if (f.stateNode && f.stateNode.environment && typeof f.stateNode.environment.getStore === "function") {
        return f.stateNode.environment;
      }
      f = f.return;
      steps++;
    }
    return null;
  }

  function getRelaySource(article) {
    if (!cachedRelayEnv) {
      const fiber = getReactFiber(article);
      if (fiber) {
        cachedRelayEnv = findRelayEnvFromFiber(fiber);
      }
    }
    if (!cachedRelayEnv || typeof cachedRelayEnv.getStore !== "function") {
      stats.hasRelayStore = false;
      return null;
    }
    try {
      const store = cachedRelayEnv.getStore();
      const source = store && typeof store.getSource === "function" ? store.getSource() : null;
      stats.hasRelayStore = Boolean(source);
      return source;
    } catch {
      cachedRelayEnv = null;
      stats.hasRelayStore = false;
      return null;
    }
  }

  function extractFromProps(props) {
    if (!props || typeof props !== "object") {
      return { count: null, isFocal: false, tweetMeta: null, relayId: null };
    }

    const isFocal = props.isFocalTweet === true || props.isFocal === true;
    let count = null;
    let tweetMeta = null;
    let relayId = null;

    if (props.liveCounts && typeof props.liveCounts === "object") {
      const live = core.parseViewCount(props.liveCounts.viewCount);
      if (live !== null) count = live;
    }

    if (props.tweet && typeof props.tweet === "object" && typeof props.tweet.__id === "string") {
      relayId = props.tweet.__id;
    }

    const candidates = [props.tweet, props.post, props.tweetResult, props.data, props.item];
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      if (!candidate || typeof candidate !== "object") continue;

      if (count === null) {
        const extracted = core.extractTweetCount(candidate);
        if (extracted !== null) count = extracted;
      }

      if (!tweetMeta) {
        const orig = candidate.retweeted_status || candidate.retweeted_tweet || candidate;
        const id = orig.id_str || orig.rest_id || candidate.id_str || candidate.rest_id;
        const screenName =
          (orig.user && orig.user.screen_name) ||
          (candidate.user && candidate.user.screen_name) ||
          (orig.core &&
            orig.core.user_results &&
            orig.core.user_results.result &&
            orig.core.user_results.result.legacy &&
            orig.core.user_results.result.legacy.screen_name);
        if (id && screenName) {
          tweetMeta = {
            handle: String(screenName),
            tweetId: String(id),
            analyticsPath: `/${screenName}/status/${id}/analytics`,
          };
        }
      }
    }

    if (count === null && props.views && typeof props.views === "object") {
      count = core.parseViewCount(props.views.count);
    }
    if (count === null && props.viewCount !== undefined) {
      count = core.parseViewCount(props.viewCount);
    }

    return { count, isFocal, tweetMeta, relayId };
  }

  function readFiberInfo(article, actionBar) {
    const startNodes = [actionBar, article];
    let bestCount = null;
    let isFocal = false;
    let tweetMeta = null;
    let relayId = null;

    for (let s = 0; s < startNodes.length; s++) {
      let fiber = getReactFiber(startNodes[s]);
      let steps = 0;
      while (fiber && steps < 45) {
        const p1 = extractFromProps(fiber.memoizedProps);
        if (p1.isFocal) isFocal = true;
        if (p1.tweetMeta && !tweetMeta) tweetMeta = p1.tweetMeta;
        if (p1.relayId && !relayId) relayId = p1.relayId;
        if (p1.count !== null) {
          bestCount = bestCount !== null ? Math.max(bestCount, p1.count) : p1.count;
        }

        if (bestCount === null || !relayId) {
          const p2 = extractFromProps(fiber.pendingProps);
          if (p2.isFocal) isFocal = true;
          if (p2.tweetMeta && !tweetMeta) tweetMeta = p2.tweetMeta;
          if (p2.relayId && !relayId) relayId = p2.relayId;
          if (p2.count !== null && bestCount === null) bestCount = p2.count;
        }

        fiber = fiber.return;
        steps++;
      }
    }

    return { count: bestCount, isFocal, tweetMeta, relayId };
  }

  // --- 3. Dual-Frontend DOM Inspection (Classic + Relay Base UI/Tailwind) ---

  function findTweetArticles() {
    const classic = document.querySelectorAll('article[data-testid="tweet"]');
    if (classic.length > 0) {
      stats.frontend = "classic";
      return Array.from(classic);
    }

    const allArticles = document.querySelectorAll("article");
    const matched = [];
    for (let i = 0; i < allArticles.length; i++) {
      const article = allArticles[i];
      if (findOwnActionBar(article)) {
        matched.push(article);
      }
    }
    if (matched.length > 0) {
      stats.frontend = "base-ui";
    }
    return matched;
  }

  function findOwnActionBar(article) {
    const groups = article.querySelectorAll('[role="group"]');
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (g.closest("article") !== article) continue;
      if (
        g.querySelector('[data-testid="like"], [data-testid="unlike"], [data-testid="reply"], [data-engagement-action]') ||
        g.hasAttribute("aria-label")
      ) {
        return g;
      }
    }
    return null;
  }

  function getTweetMeta(article, fiberMeta, relayId) {
    const times = article.querySelectorAll("time");
    for (let i = 0; i < times.length; i++) {
      if (times[i].closest("article") !== article) continue;
      const link = times[i].closest('a[href*="/status/"]');
      if (link) {
        const parsed = core.parseStatusUrl(link.getAttribute("href") || "");
        if (parsed) return parsed;
      }
    }

    const links = article.querySelectorAll('a[href*="/status/"]');
    for (let i = 0; i < links.length; i++) {
      if (links[i].closest("article") !== article) continue;
      const parsed = core.parseStatusUrl(links[i].getAttribute("href") || "");
      if (parsed) return parsed;
    }

    if (fiberMeta) return fiberMeta;

    // Fallback: decode numeric tweet ID directly from Relay __id ("VHdlZXQ6...")
    const decodedId = core.decodeRelayTweetId(relayId);
    if (decodedId) {
      return {
        handle: "i",
        tweetId: decodedId,
        analyticsPath: `/i/status/${decodedId}/analytics`,
      };
    }

    return null;
  }

  function isFocalTweetOnDetailPage(article, tweetId, fiberIsFocal) {
    if (fiberIsFocal) return true;
    if (!tweetId) return false;

    const pathMatch = window.location.pathname.match(/\/status\/(\d+)/);
    if (!pathMatch || pathMatch[1] !== tweetId) return false;

    const analyticsLinks = article.querySelectorAll(`a[href*="/status/${tweetId}/analytics"]`);
    for (let i = 0; i < analyticsLinks.length; i++) {
      if (!analyticsLinks[i].closest(`[${INJECTED_ATTR}]`) && !analyticsLinks[i].closest('[role="group"]')) {
        return true;
      }
    }

    return Boolean(article.querySelector('a[href$="/likes"], a[href$="/retweets"], a[href$="/quotes"]'));
  }

  function hasNativeAnalyticsInActionBar(actionBar) {
    const classicNodes = actionBar.querySelectorAll('a[href$="/analytics"], [data-testid="analyticsButton"]');
    for (let i = 0; i < classicNodes.length; i++) {
      const el = classicNodes[i];
      if (el.hasAttribute(INJECTED_ATTR) || el.closest(`[${INJECTED_ATTR}]`)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) return true;
    }

    const buttons = actionBar.querySelectorAll("button, a");
    for (let i = 0; i < buttons.length; i++) {
      const el = buttons[i];
      if (el.hasAttribute(INJECTED_ATTR) || el.closest(`[${INJECTED_ATTR}]`)) continue;
      const aria = (el.getAttribute("aria-label") || "").toLowerCase();
      const hasBarIcon = Boolean(el.querySelector('use[href="#icon-bar-chart"]'));
      if (hasBarIcon || (aria.includes("view") && aria.includes("analytic"))) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) return true;
      }
    }

    return false;
  }

  function detectActionColor(actionBar) {
    const sampleBtn =
      actionBar.querySelector('[data-testid="reply"]') ||
      actionBar.querySelector('[data-testid="like"]') ||
      actionBar.querySelector('[data-engagement-action="reply"] button') ||
      actionBar.querySelector('[data-engagement-action="like"] button') ||
      actionBar.querySelector("button");
    if (!sampleBtn) return "rgb(113, 118, 123)";
    return window.getComputedStyle(sampleBtn).color || "rgb(113, 118, 123)";
  }

  function getPageLocale() {
    return document.documentElement.lang || navigator.language || "en-US";
  }

  function createViewsSlot(meta, count, actionBar) {
    const locale = getPageLocale();
    const displayText = core.formatViewCount(count, currentSettings.numberFormat, locale);
    const exactText = core.formatExactCount(count, locale);
    const inheritedColor = detectActionColor(actionBar);
    const isBaseUI = Boolean(actionBar.querySelector("[data-engagement-action]"));

    const wrapper = document.createElement("div");
    wrapper.className = isBaseUI ? "xir-views-slot min-w-0 flex-1" : "xir-views-slot";
    wrapper.setAttribute(INJECTED_ATTR, "true");
    wrapper.setAttribute(TWEET_ID_ATTR, meta.tweetId);
    wrapper.setAttribute(COUNT_ATTR, String(count));

    const link = document.createElement("a");
    link.className = "xir-views-link";
    link.href = meta.analyticsPath;
    link.setAttribute("role", "link");
    link.setAttribute("aria-label", `${exactText} views. View post analytics`);
    link.setAttribute("title", `${exactText} views`);
    link.style.color = inheritedColor;

    link.addEventListener("click", (event) => {
      event.stopPropagation();
    });

    const iconWrap = document.createElement("div");
    iconWrap.className = "xir-views-icon-wrap";

    const hoverBg = document.createElement("div");
    hoverBg.className = "xir-views-hover-bg";

    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("xir-views-icon");

    const g = document.createElementNS(svgNS, "g");
    const path = document.createElementNS(svgNS, "path");
    path.setAttribute("d", ANALYTICS_SVG_PATH);
    g.appendChild(path);
    svg.appendChild(g);

    iconWrap.appendChild(hoverBg);
    iconWrap.appendChild(svg);

    const countSpan = document.createElement("span");
    countSpan.className = "xir-views-count";
    countSpan.textContent = displayText;

    link.appendChild(iconWrap);
    link.appendChild(countSpan);
    wrapper.appendChild(link);

    return wrapper;
  }

  function updateExistingSlot(slot, meta, count, actionBar) {
    const locale = getPageLocale();
    const displayText = core.formatViewCount(count, currentSettings.numberFormat, locale);
    const exactText = core.formatExactCount(count, locale);

    slot.setAttribute(COUNT_ATTR, String(count));
    slot.setAttribute(TWEET_ID_ATTR, meta.tweetId);

    const link = slot.querySelector(".xir-views-link");
    if (link) {
      link.href = meta.analyticsPath;
      link.setAttribute("aria-label", `${exactText} views. View post analytics`);
      link.setAttribute("title", `${exactText} views`);
      link.style.color = detectActionColor(actionBar);
    }

    const countSpan = slot.querySelector(".xir-views-count");
    if (countSpan && countSpan.textContent !== displayText) {
      countSpan.textContent = displayText;
    }
  }

  function insertIntoActionBar(actionBar, slot) {
    const likeControl =
      actionBar.querySelector('[data-testid="like"]') ||
      actionBar.querySelector('[data-testid="unlike"]') ||
      actionBar.querySelector('[data-engagement-action="like"]');

    if (likeControl) {
      let likeContainer = likeControl;
      while (likeContainer.parentElement && likeContainer.parentElement !== actionBar) {
        likeContainer = likeContainer.parentElement;
      }
      if (likeContainer.parentElement === actionBar) {
        likeContainer.insertAdjacentElement("afterend", slot);
        return;
      }
    }

    actionBar.appendChild(slot);
  }

  function removeAllInjectedSlots() {
    const injected = document.querySelectorAll(`[${INJECTED_ATTR}]`);
    for (let i = 0; i < injected.length; i++) {
      injected[i].remove();
    }
  }

  function processArticle(article) {
    const actionBar = findOwnActionBar(article);
    if (!actionBar) return;

    const existingSlot = actionBar.querySelector(`[${INJECTED_ATTR}]`);

    if (!currentSettings.enabled) {
      if (existingSlot) existingSlot.remove();
      return;
    }

    const fiberInfo = readFiberInfo(article, actionBar);
    const meta = getTweetMeta(article, fiberInfo.tweetMeta, fiberInfo.relayId);
    if (!meta) return;

    if (isFocalTweetOnDetailPage(article, meta.tweetId, fiberInfo.isFocal)) {
      if (existingSlot) existingSlot.remove();
      return;
    }

    if (hasNativeAnalyticsInActionBar(actionBar)) {
      stats.nativeCount++;
      if (existingSlot) existingSlot.remove();
      return;
    }

    // Gather view count from all 5 local zero-request sources:
    // 1. Live Relay Store (x-web / Base UI: client:VHdlZXQ6...:views.count)
    // 2. Classic React Fiber / liveCounts
    // 3. Passive GraphQL cache (fetch / XHR)
    // 4. Action bar aria-label
    // 5. __INITIAL_STATE__ seed
    const relaySource = getRelaySource(article);
    const relayCount = relaySource
      ? core.extractViewCountFromRelayStore(relaySource, fiberInfo.relayId, meta.tweetId)
      : null;
    const ariaCount = core.parseViewsFromAriaLabel(actionBar.getAttribute("aria-label") || "");
    const fiberCount = fiberInfo.count;
    const cachedCount = viewCountCache.get(meta.tweetId);

    const candidates = [relayCount, fiberCount, cachedCount, ariaCount].filter(
      (n) => typeof n === "number" && Number.isFinite(n)
    );
    if (candidates.length === 0) return;

    const viewCount = Math.max(...candidates);
    core.setCacheEntry(viewCountCache, meta.tweetId, viewCount, MAX_CACHE_ENTRIES);

    if (existingSlot) {
      updateExistingSlot(existingSlot, meta, viewCount, actionBar);
    } else {
      const slot = createViewsSlot(meta, viewCount, actionBar);
      insertIntoActionBar(actionBar, slot);
    }
    stats.injectedCount++;
  }

  function scanTimeline() {
    rafScheduled = false;
    stats.articlesFound = 0;
    stats.nativeCount = 0;
    stats.injectedCount = 0;
    stats.lastScanAt = Date.now();

    if (!currentSettings.enabled) {
      removeAllInjectedSlots();
      return;
    }

    const articles = findTweetArticles();
    stats.articlesFound = articles.length;

    for (let i = 0; i < articles.length; i++) {
      try {
        processArticle(articles[i]);
      } catch {
        // Isolate errors per tweet card
      }
    }
  }

  function scheduleScan() {
    if (rafScheduled) return;
    rafScheduled = true;
    window.requestAnimationFrame(scanTimeline);
  }

  // --- 4. Settings Listener, Diagnostics & Lifecycle ---

  function getDebugSnapshot() {
    return {
      settings: { ...currentSettings },
      flagPatched: Boolean(globalThis.__XIR_FLAG_PATCHED__),
      cacheSize: viewCountCache.size,
      ...stats,
    };
  }

  globalThis.__XIR_DEBUG__ = getDebugSnapshot;

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || data.source !== core.BRIDGE_SOURCE) return;

    if (data.type === "SETTINGS_UPDATE") {
      currentSettings = core.normalizeSettings(data.settings);
      if (!currentSettings.enabled) {
        removeAllInjectedSlots();
      } else {
        scheduleScan();
      }
    } else if (data.type === "STATUS_REQUEST") {
      window.postMessage(
        {
          source: core.PAGE_SOURCE,
          type: "STATUS_RESPONSE",
          status: getDebugSnapshot(),
        },
        window.location.origin
      );
    }
  });

  function startObserver() {
    if (observer || !document.body) return;

    if (window.__INITIAL_STATE__) {
      core.extractViewsFromPayload(window.__INITIAL_STATE__, viewCountCache, MAX_CACHE_ENTRIES);
    }

    observer = new MutationObserver((mutations) => {
      if (!currentSettings.enabled) return;
      for (let i = 0; i < mutations.length; i++) {
        if (mutations[i].addedNodes.length > 0) {
          scheduleScan();
          break;
        }
      }
    });

    observer.observe(document.body, { childList: true, subtree: true });
    scheduleScan();

    window.setInterval(() => {
      if (currentSettings.enabled && document.visibilityState === "visible") {
        scheduleScan();
      }
    }, 2500);
  }

  installNetworkObserver();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startObserver, { once: true });
  } else {
    startObserver();
  }
})();
