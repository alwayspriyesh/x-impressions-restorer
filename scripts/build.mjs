import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");

const EXTENSION_PATHS = ["icons", "src"];

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (entry.endsWith(".svg")) continue; // Keep SVG source out of packaged bundles
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function validateManifestAssets(manifest, baseDir) {
  const referenced = [];

  if (manifest.icons) {
    referenced.push(...Object.values(manifest.icons));
  }
  if (manifest.action && manifest.action.default_popup) {
    referenced.push(manifest.action.default_popup);
  }
  if (manifest.action && manifest.action.default_icon) {
    referenced.push(...Object.values(manifest.action.default_icon));
  }
  for (const cs of manifest.content_scripts || []) {
    if (Array.isArray(cs.js)) referenced.push(...cs.js);
    if (Array.isArray(cs.css)) referenced.push(...cs.css);
  }

  for (const relPath of referenced) {
    const fullPath = path.join(baseDir, relPath);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`Missing manifest asset in ${baseDir}: ${relPath}`);
    }
  }
}

function buildTarget(targetName, manifestTransform) {
  const outDir = path.join(DIST, targetName);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  for (const rel of EXTENSION_PATHS) {
    copyRecursive(path.join(ROOT, rel), path.join(outDir, rel));
  }

  const baseManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  const finalManifest = manifestTransform ? manifestTransform(baseManifest) : baseManifest;

  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(finalManifest, null, 2) + "\n");
  validateManifestAssets(finalManifest, outDir);

  console.log(`Built dist/${targetName} (v${finalManifest.version})`);
}

function main() {
  fs.mkdirSync(DIST, { recursive: true });

  // Chrome, Edge, Brave, Arc, Opera, Vivaldi (Manifest V3)
  buildTarget("chrome");

  // Firefox 128+ (Manifest V3 with Gecko settings & zero data collection declaration)
  buildTarget("firefox", (manifest) => ({
    ...manifest,
    browser_specific_settings: {
      gecko: {
        id: "x-impressions-restorer@alwayspriyesh.github.io",
        strict_min_version: "128.0",
        data_collection_permissions: {
          required: ["none"],
        },
      },
    },
  }));
}

main();
