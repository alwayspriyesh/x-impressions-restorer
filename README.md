# X Impressions Restorer

A lightweight, privacy-first browser extension (Manifest V3) that restores hidden post impressions (view counts) directly on **x.com** timelines—**with zero extra API requests**.

## Why this works

When X hid timeline view counts and replaced that action-bar slot with Grok, X's backend **never stopped sending the view count data**:

- Every timeline GraphQL payload (`HomeTimeline`, `UserTweets`, `SearchTimeline`, `TweetDetail`, etc.) still delivers `views.count` and live `liveCounts.viewCount` to your browser.
- X's web client simply flipped a client-side feature switch (`responsive_web_grok_replaces_view_count_enabled`) to hide the analytics slot on feed cards.

This extension reads only data already loaded in your browser—meaning **100% official numbers**, **zero rate-limit risk**, and **zero tracking**.

## Display Modes

Switch anytime from the extension popup:

| Mode | Action Bar Layout | How It Works |
| --- | --- | --- |
| **Classic Native** *(Default)* | `Reply · Repost · Like · Views · Bookmark · Share` | Sets `responsive_web_grok_replaces_view_count_enabled = false` before React mounts so X renders its original native analytics button (and moves Grok back to the post header). Automatically falls back to injection if X ever removes the flag. |
| **Alongside Grok** | `Reply · Repost · Like · Views · Grok · Bookmark · Share` | Leaves X's feature switch untouched and injects a pixel-matched native Views link right after Like using React Fiber state and passive GraphQL response observation. |

Additional features:
- Supports **Light**, **Dim**, and **Dark** themes seamlessly.
- Toggle between **Compact** (`12.4K`) and **Exact** (`12,430`) formatting (with exact count always shown on hover).
- Correctly resolves **reposts** to the original post's impression count and avoids duplicating counts on **single-post detail pages**.

## Installation

### Chrome, Edge, Brave, Arc, Opera, Vivaldi
No build step required—the repository root is a ready-to-load Manifest V3 extension:

1. Clone or download this repository.
2. Open `chrome://extensions/` (or `edge://extensions/`, `brave://extensions/`).
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select this repository folder (or `dist/chrome` after running `npm run build`).
5. Refresh `x.com`.

### Firefox (128+)
1. Run `npm run build` to generate `dist/firefox/`.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and select `dist/firefox/manifest.json`.

## Privacy & Permissions

- **Permissions:** `storage` only (to save your popup preferences).
- **Host access:** Strictly limited to `https://x.com/*` and `https://twitter.com/*`.
- **No external requests, no analytics, no cookies or token access.**

## Development

```bash
# Run unit tests
npm test

# Build validated Chrome & Firefox MV3 bundles into dist/
npm run build

# Run tests + build
npm run check
```

## License

MIT
