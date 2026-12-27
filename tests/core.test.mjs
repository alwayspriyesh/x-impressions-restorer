import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const core = require("../src/core.js");

test("normalizeSettings applies defaults and validates fields", () => {
  assert.deepEqual(core.normalizeSettings(null), {
    enabled: true,
    mode: "classic",
    numberFormat: "compact",
  });

  assert.deepEqual(
    core.normalizeSettings({ enabled: false, mode: "alongside", numberFormat: "exact" }),
    { enabled: false, mode: "alongside", numberFormat: "exact" }
  );

  assert.deepEqual(
    core.normalizeSettings({ enabled: "yes", mode: "unknown", numberFormat: "weird" }),
    { enabled: true, mode: "classic", numberFormat: "compact" }
  );
});

test("parseViewCount handles numbers, formatted strings, and invalid values", () => {
  assert.equal(core.parseViewCount(0), 0);
  assert.equal(core.parseViewCount(42819), 42819);
  assert.equal(core.parseViewCount("12345"), 12345);
  assert.equal(core.parseViewCount(" 1,234,567 "), 1234567);
  assert.equal(core.parseViewCount(-5), null);
  assert.equal(core.parseViewCount("abc"), null);
  assert.equal(core.parseViewCount(""), null);
  assert.equal(core.parseViewCount(null), null);
});

test("formatViewCount formats compact and exact numbers cleanly", () => {
  assert.equal(core.formatViewCount(0, "compact", "en-US"), "0");
  assert.equal(core.formatViewCount(999, "compact", "en-US"), "999");
  assert.equal(core.formatViewCount(1000, "compact", "en-US"), "1K");
  assert.equal(core.formatViewCount(1250, "compact", "en-US"), "1.2K");
  assert.equal(core.formatViewCount(14580, "compact", "en-US"), "14.5K");
  assert.equal(core.formatViewCount(125400, "compact", "en-US"), "125K");
  assert.equal(core.formatViewCount(1520000, "compact", "en-US"), "1.5M");
  assert.equal(core.formatViewCount(2400000000, "compact", "en-US"), "2.4B");

  assert.equal(core.formatViewCount(12430, "exact", "en-US"), "12,430");
  assert.equal(core.formatExactCount("12430", "en-US"), "12,430");
});

test("patchFeatureSwitches flips responsive_web_grok_replaces_view_count_enabled to false", () => {
  const state = {
    featureSwitch: {
      defaultConfig: {
        responsive_web_grok_replaces_view_count_enabled: { value: true },
      },
      user: {
        config: {
          responsive_web_grok_replaces_view_count_enabled: { value: true },
        },
      },
    },
  };

  assert.equal(core.patchFeatureSwitches(state), true);
  assert.equal(
    state.featureSwitch.defaultConfig.responsive_web_grok_replaces_view_count_enabled.value,
    false
  );
  assert.equal(
    state.featureSwitch.user.config.responsive_web_grok_replaces_view_count_enabled.value,
    false
  );
});

test("patchFeatureSwitches handles missing or malformed state safely", () => {
  assert.equal(core.patchFeatureSwitches(null), false);
  assert.equal(core.patchFeatureSwitches({}), false);

  const stateWithoutFlag = { featureSwitch: { defaultConfig: {} } };
  assert.equal(core.patchFeatureSwitches(stateWithoutFlag), false);
  assert.equal(
    stateWithoutFlag.featureSwitch.defaultConfig.responsive_web_grok_replaces_view_count_enabled.value,
    false
  );
});

test("extractViewsFromPayload extracts standard tweets, visibility wrappers, retweets, and quotes", () => {
  const payload = {
    data: {
      home: {
        home_timeline_urt: {
          instructions: [
            {
              entries: [
                {
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          __typename: "Tweet",
                          rest_id: "1001",
                          views: { count: "18420", state: "EnabledWithCount" },
                        },
                      },
                    },
                  },
                },
                {
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          __typename: "TweetWithVisibilityResults",
                          tweet: {
                            rest_id: "1002",
                            views: { count: "502", state: "EnabledWithCount" },
                          },
                        },
                      },
                    },
                  },
                },
                {
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          __typename: "Tweet",
                          rest_id: "1003",
                          legacy: {
                            retweeted_status_result: {
                              result: {
                                __typename: "Tweet",
                                rest_id: "9001",
                                views: { count: "99000", state: "EnabledWithCount" },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
                {
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          __typename: "Tweet",
                          rest_id: "1004",
                          views: { count: "3100", state: "EnabledWithCount" },
                          quoted_status_result: {
                            result: {
                              __typename: "Tweet",
                              rest_id: "2004",
                              views: { count: "770000", state: "EnabledWithCount" },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              ],
            },
          ],
        },
      },
    },
  };

  const cache = new Map();
  const count = core.extractViewsFromPayload(payload, cache);
  assert.ok(count >= 5);
  assert.equal(cache.get("1001"), 18420);
  assert.equal(cache.get("1002"), 502);
  // Both retweet wrapper and original tweet map to the original tweet's view count
  assert.equal(cache.get("1003"), 99000);
  assert.equal(cache.get("9001"), 99000);
  assert.equal(cache.get("1004"), 3100);
  assert.equal(cache.get("2004"), 770000);
});

test("extractViewsFromPayload handles circular references and enforces LRU maxEntries", () => {
  const circular = { rest_id: "555", views: { count: "100" } };
  circular.self = circular;

  const cache = new Map();
  core.extractViewsFromPayload(circular, cache, 2);
  assert.equal(cache.get("555"), 100);

  core.setCacheEntry(cache, "556", 200, 2);
  core.setCacheEntry(cache, "557", 300, 2);
  assert.equal(cache.size, 2);
  assert.equal(cache.has("555"), false);
  assert.equal(cache.get("556"), 200);
  assert.equal(cache.get("557"), 300);
});
