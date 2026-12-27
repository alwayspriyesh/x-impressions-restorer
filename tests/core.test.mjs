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

test("isXApiUrl matches both x.com/i/api and api.x.com/graphql endpoints", () => {
  assert.equal(core.isXApiUrl("https://x.com/i/api/graphql/abc123/HomeTimeline"), true);
  assert.equal(core.isXApiUrl("https://api.x.com/graphql/xyz789/UserTweets"), true);
  assert.equal(core.isXApiUrl("https://x.com/i/api/2/timeline/home.json"), true);
  assert.equal(core.isXApiUrl("https://api.twitter.com/graphql/abc/TweetDetail"), true);
  assert.equal(core.isXApiUrl("https://abs.twimg.com/responsive-web/client-web/main.js"), false);
  assert.equal(core.isXApiUrl(""), false);
});

test("parseStatusUrl handles relative, absolute, and media-subpath X status links", () => {
  assert.deepEqual(core.parseStatusUrl("/elonmusk/status/2137009519335182585"), {
    handle: "elonmusk",
    tweetId: "2137009519335182585",
    subpath: null,
    analyticsPath: "/elonmusk/status/2137009519335182585/analytics",
  });

  assert.deepEqual(core.parseStatusUrl("https://x.com/jack/status/20?s=20"), {
    handle: "jack",
    tweetId: "20",
    subpath: null,
    analyticsPath: "/jack/status/20/analytics",
  });

  assert.deepEqual(core.parseStatusUrl("/SpaceX/status/2135109818964717922/video/1"), {
    handle: "SpaceX",
    tweetId: "2135109818964717922",
    subpath: "video",
    analyticsPath: "/SpaceX/status/2135109818964717922/analytics",
  });

  assert.equal(core.parseStatusUrl("/home"), null);
  assert.equal(core.parseStatusUrl(""), null);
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

test("parseViewsFromAriaLabel extracts view counts from redesigned X group aria-labels", () => {
  assert.equal(
    core.parseViewsFromAriaLabel("4555 replies, 5854 reposts, 66665 likes, 1560 bookmarks, 5480538 views"),
    5480538
  );
  assert.equal(core.parseViewsFromAriaLabel("1 reply, 1 view"), 1);
  assert.equal(core.parseViewsFromAriaLabel("12,345 views"), 12345);
  assert.equal(core.parseViewsFromAriaLabel("18420 次查看"), 18420);
  assert.equal(core.parseViewsFromAriaLabel("10 replies, 50 likes"), null);
  assert.equal(core.parseViewsFromAriaLabel(""), null);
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

test("patchFeatureSwitches forces responsive_web_grok_replaces_view_count_enabled to false", () => {
  const state = {
    featureSwitch: {
      defaultConfig: {
        responsive_web_grok_replaces_view_count_enabled: { value: true },
      },
      user: {
        config: {},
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
  assert.equal(core.patchFeatureSwitches(stateWithoutFlag), true);
  assert.equal(
    stateWithoutFlag.featureSwitch.defaultConfig.responsive_web_grok_replaces_view_count_enabled.value,
    false
  );
});

test("extractTweetCount resolves React normalized retweeted_status and flat viewCount", () => {
  assert.equal(
    core.extractTweetCount({
      id_str: "999",
      retweeted_status: { id_str: "100", views: { count: "55123" } },
    }),
    55123
  );
  assert.equal(core.extractTweetCount({ id_str: "888", viewCount: 4321 }), 4321);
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

test("encodeRelayTweetId and decodeRelayTweetId round-trip X Relay tweet and TweetResults IDs", () => {
  const relayId = core.encodeRelayTweetId("2137074618808807896");
  assert.equal(relayId, "VHdlZXQ6MjEzNzA3NDYxODgwODgwNzg5Ng==");
  assert.equal(core.decodeRelayTweetId(relayId), "2137074618808807896");
  assert.equal(core.decodeRelayTweetId("TweetResults:2137074618808807896"), "2137074618808807896");
  assert.equal(core.decodeRelayTweetId("invalid"), null);
});

test("extractViewCountFromRelayStore reads ViewCountInfo, TweetResults wrappers, and Relay reposts", () => {
  const records = new Map([
    [
      "TweetResults:2137074618808807896",
      {
        __id: "TweetResults:2137074618808807896",
        result: { __ref: "VHdlZXQ6MjEzNzA3NDYxODgwODgwNzg5Ng==" },
      },
    ],
    [
      "VHdlZXQ6MjEzNzA3NDYxODgwODgwNzg5Ng==",
      {
        __id: "VHdlZXQ6MjEzNzA3NDYxODgwODgwNzg5Ng==",
        __typename: "Tweet",
        rest_id: "2137074618808807896",
        views: { __ref: "client:VHdlZXQ6MjEzNzA3NDYxODgwODgwNzg5Ng==:views" },
      },
    ],
    [
      "client:VHdlZXQ6MjEzNzA3NDYxODgwODgwNzg5Ng==:views",
      {
        __id: "client:VHdlZXQ6MjEzNzA3NDYxODgwODgwNzg5Ng==:views",
        __typename: "ViewCountInfo",
        count: "898",
      },
    ],
    [
      "VHdlZXQ6OTk5",
      {
        __id: "VHdlZXQ6OTk5",
        __typename: "Tweet",
        rest_id: "999",
        legacy: { __ref: "client:VHdlZXQ6OTk5:legacy" },
      },
    ],
    [
      "client:VHdlZXQ6OTk5:legacy",
      {
        retweeted_status_result: { __ref: "client:rt:result" },
      },
    ],
    [
      "client:rt:result",
      {
        result: { __ref: "VHdlZXQ6MjEzNzA3NDYxODgwODgwNzg5Ng==" },
      },
    ],
    [
      "VHdlZXQ6ODg4",
      {
        __id: "VHdlZXQ6ODg4",
        __typename: "Tweet",
        rest_id: "888",
        reposted_tweet_results: { __ref: "TweetResults:2137074618808807896" },
      },
    ],
  ]);

  const fakeRelaySource = { get: (id) => records.get(id) };

  // Direct lookup via Relay __id
  assert.equal(
    core.extractViewCountFromRelayStore(fakeRelaySource, "VHdlZXQ6MjEzNzA3NDYxODgwODgwNzg5Ng==", null),
    898
  );

  // Lookup via TweetResults wrapper ID
  assert.equal(
    core.extractViewCountFromRelayStore(fakeRelaySource, "TweetResults:2137074618808807896", null),
    898
  );

  // Lookup synthesized from numeric tweetId
  assert.equal(
    core.extractViewCountFromRelayStore(fakeRelaySource, null, "2137074618808807896"),
    898
  );

  // Repost resolves through legacy.retweeted_status_result to original tweet's ViewCountInfo
  assert.equal(core.extractViewCountFromRelayStore(fakeRelaySource, "VHdlZXQ6OTk5", "999"), 898);

  // Repost resolves through reposted_tweet_results -> TweetResults -> Tweet
  assert.equal(core.extractViewCountFromRelayStore(fakeRelaySource, "VHdlZXQ6ODg4", "888"), 898);

  // Missing record returns null safely
  assert.equal(core.extractViewCountFromRelayStore(fakeRelaySource, "VHdlZXQ6MA==", "0"), null);
});

