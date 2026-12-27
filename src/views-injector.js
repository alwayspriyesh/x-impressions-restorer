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
  let rafScheduled = false;
  let observer = null;

  // --- 1. Passive GraphQL Response Observer (Zero extra requests) ---

  function isXApiUrl(url) {
    if (typeof url !== "string") return false;
    return url.includes("/i/api/graphql/") || url.includes("/i/api/2/");
  }

  function installNetworkObserver() {
    // Wrap window.fetch read-only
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

        if (isXApiUrl(requestUrl)) {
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

    // Wrap XMLHttpRequest read-only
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
        if (isXApiUrl(this.__xirUrl)) {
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

  // --- 2. React Fiber / Props State Extraction ---

  function getReactFiber(el) {
    if (!el || typeof el !== "object") return null;
    const keys = Object.keys(el);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].startsWith("__reactFiber$") || keys[i].startsWith("__reactInternalInstance$")) {
        return el[keys[i]];
      }
    }
    return null;
  }

  function extractCountFromProps(props) {
    if (!props || typeof props !== "object") return null;

    // Live engagement updates take precedence when present
    if (props.liveCounts && typeof props.liveCounts === "object") {
      const live = core.parseViewCount(props.liveCounts.viewCount);
      if (live !== null) return live;
    }

    // Check tweet object attached to props
    const candidates = [props.tweet, props.tweetResult, props.data, props.item];
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      if (!candidate || typeof candidate !== "object") continue;

      if (candidate.retweeted_tweet && candidate.retweeted_tweet.views) {
        const rtCount = core.parseViewCount(candidate.retweeted_tweet.views.count);
        if (rtCount !== null) return rtCount;
      }

      const count = core.extractTweetCount(candidate);
      if (count !== null) return count;
    }

    if (props.views && typeof props.views === "object") {
      const direct = core.parseViewCount(props.views.count);
      if (direct !== null) return direct;
    }

    return null;
  }

  function readViewCountFromFiber(article, actionBar) {
    const startNodes = [actionBar, article];
    for (let s = 0; s < startNodes.length; s++) {
      let fiber = getReactFiber(startNodes[s]);
      let steps = 0;
      while (fiber && steps < 28) {
        const count =
          extractCountFromProps(fiber.memoizedProps) ??
          extractCountFromProps(fiber.pendingProps);
        if (count !== null) return count;
        fiber = fiber.return;
        steps++;
      }
    }
    return null;
  }

  // --- 3. DOM Inspection & Native UI Rendering ---

  function getTweetMeta(article) {
    // Primary permalink carries a <time> element (avoids picking quoted tweet links)
    const timeEl = article.querySelector("time");
    const statusLink = timeEl ? timeEl.closest('a[href*="/status/"]') : null;
    const fallbackLink = statusLink || article.querySelector('a[href*="/status/"]');
    if (!fallbackLink) return null;

    const href = fallbackLink.getAttribute("href") || "";
    const match = href.match(/^\/([^/]+)\/status\/(\d+)/);
    if (!match) return null;

    return {
      handle: match[1],
      tweetId: match[2],
      analyticsPath: `/${match[1]}/status/${match[2]}/analytics`,
    };
  }

  function isFocalTweetOnDetailPage(article, tweetId) {
    const pathMatch = window.location.pathname.match(/\/status\/(\d+)/);
    if (!pathMatch || pathMatch[1] !== tweetId) return false;

    // On a detail page, the focal tweet displays its own analytics/views block near the timestamp
    const existingAnalytics = article.querySelector(`a[href*="/status/${tweetId}/analytics"]`);
    if (existingAnalytics && !existingAnalytics.hasAttribute(INJECTED_ATTR)) {
      return true;
    }

    // Focal tweets also render their timestamp as a full date link outside the author header
    const hasDetailMetricRow = Boolean(article.querySelector('a[href$="/likes"], a[href$="/retweets"]'));
    return hasDetailMetricRow;
  }

  function hasNativeAnalyticsInActionBar(actionBar) {
    const links = actionBar.querySelectorAll('a[href$="/analytics"], [data-testid="analyticsButton"]');
    for (let i = 0; i < links.length; i++) {
      const el = links[i];
      if (el.hasAttribute(INJECTED_ATTR) || el.closest(`[${INJECTED_ATTR}]`)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) return true;
    }
    return false;
  }

  function detectActionColor(actionBar) {
    const sampleBtn =
      actionBar.querySelector('[data-testid="reply"]') ||
      actionBar.querySelector('[data-testid="retweet"]') ||
      actionBar.querySelector('[data-testid="like"]');
    if (!sampleBtn) return "rgb(113, 118, 123)";
    const color = window.getComputedStyle(sampleBtn).color;
    return color || "rgb(113, 118, 123)";
  }

  function getPageLocale() {
    return document.documentElement.lang || navigator.language || "en-US";
  }

  function createViewsSlot(meta, count, actionBar) {
    const locale = getPageLocale();
    const displayText = core.formatViewCount(count, currentSettings.numberFormat, locale);
    const exactText = core.formatExactCount(count, locale);
    const inheritedColor = detectActionColor(actionBar);

    const wrapper = document.createElement("div");
    wrapper.className = "xir-views-slot";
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

    // Prevent clicking the analytics link from bubbling into the tweet card navigation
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
    // Place right after Like/Unlike slot to match X's original action-bar order:
    // Reply · Repost · Like · Views · [Grok] · Bookmark · Share
    const likeControl =
      actionBar.querySelector('[data-testid="like"]') ||
      actionBar.querySelector('[data-testid="unlike"]');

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
    const actionBar = article.querySelector('[role="group"]');
    if (!actionBar) return;

    const existingSlot = actionBar.querySelector(`[${INJECTED_ATTR}]`);

    if (!currentSettings.enabled) {
      if (existingSlot) existingSlot.remove();
      return;
    }

    const meta = getTweetMeta(article);
    if (!meta) return;

    // Never duplicate on focal post detail pages or when X natively renders ActionAnalytics
    if (isFocalTweetOnDetailPage(article, meta.tweetId) || hasNativeAnalyticsInActionBar(actionBar)) {
      if (existingSlot) existingSlot.remove();
      return;
    }

    // Read official view count from React Fiber (including live updates) or passive GraphQL cache
    const fiberCount = readViewCountFromFiber(article, actionBar);
    if (fiberCount !== null) {
      core.setCacheEntry(viewCountCache, meta.tweetId, fiberCount, MAX_CACHE_ENTRIES);
    }

    const cachedCount = viewCountCache.get(meta.tweetId);
    const viewCount =
      fiberCount !== null && cachedCount !== undefined
        ? Math.max(fiberCount, cachedCount)
        : fiberCount ?? cachedCount ?? null;

    if (viewCount === null) return;

    if (existingSlot) {
      updateExistingSlot(existingSlot, meta, viewCount, actionBar);
    } else {
      const slot = createViewsSlot(meta, viewCount, actionBar);
      insertIntoActionBar(actionBar, slot);
    }
  }

  function scanTimeline() {
    rafScheduled = false;
    if (!currentSettings.enabled) {
      removeAllInjectedSlots();
      return;
    }

    const articles = document.querySelectorAll('article[data-testid="tweet"]');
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

  // --- 4. Settings Listener & Lifecycle ---

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || data.source !== core.BRIDGE_SOURCE || data.type !== "SETTINGS_UPDATE") return;

    currentSettings = core.normalizeSettings(data.settings);
    if (!currentSettings.enabled) {
      removeAllInjectedSlots();
    } else {
      scheduleScan();
    }
  });

  function startObserver() {
    if (observer || !document.body) return;

    // Seed cache from __INITIAL_STATE__ if available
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

    // Lightweight periodic refresh for live count updates on visible posts
    window.setInterval(() => {
      if (currentSettings.enabled && document.visibilityState === "visible") {
        scheduleScan();
      }
    }, 4000);
  }

  // Install passive network observer immediately at document_start
  installNetworkObserver();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startObserver, { once: true });
  } else {
    startObserver();
  }
})();
