// Uploads one built paid recipe zip to Convex storage and records it for `possible fetch`.
//   CONVEX_URL=https://<deployment>.convex.cloud CONVEX_DEPLOY_KEY=... node scripts/upload-recipe.mjs <id> <zip>
// The recipe id must be listed in apps/web/src/paid-recipes.json and payment-links.json. The script
// mirrors the id's current payment link to Convex (an empty link keeps it off sale), so run it again
// after the link changes. Convex recomputes the zip's sha256 and refuses a mismatch.
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readZip } from "../apps/cli/src/unzip.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RECIPE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;
// Matches MAX_ZIP_BYTES in convex/paidRecipes.ts: a download is one HTTP action response.
const MAX_ZIP_BYTES = 19 * 1024 * 1024;

function previewFile(entries, name) {
  const matches = entries.filter((entry) => !entry.directory && (entry.name === name || /^[^/]+\/[^/]+$/.test(entry.name) && entry.name.endsWith(`/${name}`)));
  if (matches.length !== 1) throw new Error(`The zip must hold exactly one ${name} at its top level`);
  return matches[0].data.toString("utf8");
}

// The free preview: MANIFEST.md in full, and GUIDE.md up to its first "## " section.
export async function prepareUpload(recipeId, zipPath, { siteRoot = root } = {}) {
  if (!RECIPE_ID.test(recipeId ?? "")) throw new Error("Recipe id must be lowercase and hyphenated");
  const recipes = JSON.parse(await readFile(join(siteRoot, "apps/web/src/paid-recipes.json"), "utf8"));
  const links = JSON.parse(await readFile(join(siteRoot, "apps/web/src/payment-links.json"), "utf8"));
  if (!recipes[recipeId]) throw new Error(`${recipeId} is not listed in apps/web/src/paid-recipes.json`);
  if (typeof links[recipeId] !== "string") throw new Error(`${recipeId} has no entry in apps/web/src/payment-links.json`);
  const zip = await readFile(zipPath);
  if (zip.length > MAX_ZIP_BYTES) throw new Error(`The zip is over ${MAX_ZIP_BYTES} bytes, too large to download in one response`);
  const entries = readZip(zip);
  const manifest = previewFile(entries, "MANIFEST.md").trim();
  const guide = previewFile(entries, "GUIDE.md");
  const guideSummary = guide.split(/\n## /)[0].trim().slice(0, 1500);
  return {
    zip,
    args: { recipeId, kind: recipes[recipeId].kind, paymentLinkUrl: links[recipeId].trim(), manifest, guideSummary, sha256: createHash("sha256").update(zip).digest("hex") },
  };
}

async function main([recipeId, zipPath]) {
  const url = process.env.CONVEX_URL?.trim();
  const deployKey = process.env.CONVEX_DEPLOY_KEY?.trim();
  if (!recipeId || !zipPath) throw new Error("Usage: node scripts/upload-recipe.mjs <recipe-id> <zip>");
  if (!url || !deployKey) throw new Error("Set CONVEX_URL and CONVEX_DEPLOY_KEY");
  const { zip, args } = await prepareUpload(recipeId, resolve(zipPath));
  const { ConvexHttpClient } = await import("convex/browser");
  const client = new ConvexHttpClient(url);
  client.setAdminAuth(deployKey);
  const uploadUrl = await client.function("paidRecipes:startUpload", undefined, {});
  const stored = await fetch(uploadUrl, { method: "POST", headers: { "content-type": "application/zip" }, body: zip });
  if (!stored.ok) throw new Error(`Storage upload failed with HTTP ${stored.status}`);
  const { storageId } = await stored.json();
  const result = await client.function("paidRecipes:recordUpload", undefined, { ...args, storageId });
  console.log(`Uploaded ${result.recipeId}: ${result.bytes} bytes, sha256 ${result.sha256}. ${result.onSale ? "On sale." : "Not on sale (its payment link is empty)."}`);
}

// Real paths, so a run through a symlinked folder (macOS /tmp, a linked checkout) still uploads.
const ranDirectly = () => { try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]); } catch { return false; } };
if (process.argv[1] && ranDirectly()) {
  main(process.argv.slice(2)).catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
}
