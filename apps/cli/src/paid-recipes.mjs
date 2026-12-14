// Paid recipes: `possible fetch <id> [--key K] [--out DIR]` and `possible unlock <key>`.
// A key comes from the recipe's thanks page after checkout. Without one, fetch prints the free preview.
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { visibleText } from "./text-safety.mjs";
import { extractZip } from "./unzip.mjs";

const DEFAULT_DIRECTORY = "https://reminiscent-lark-333.convex.site/api/outcomes";
const RECIPE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEY = /^psk_[A-Za-z0-9_-]{43}$/;

// Exit codes stay distinct so an agent can tell what happened.
export const EXIT = { fetched: 0, failed: 1, preview: 3, badKey: 4, refunded: 5 };

export class PaidRecipeExit extends Error {
  constructor(message, code, output = "") { super(message); this.code = code; this.output = output; }
}

// Outcome ids are Convex or UUID ids; paid recipe ids are hyphenated slugs. Only those try the paid path.
export const isPaidRecipeId = (id) => typeof id === "string" && RECIPE_ID.test(id) && !UUID.test(id);

export function parsePaidFlags(rest) {
  const flags = {};
  for (let index = 0; index < rest.length; index += 2) {
    const name = rest[index];
    const value = rest[index + 1];
    if ((name !== "--key" && name !== "--out") || value === undefined || value.startsWith("--")) return null;
    const field = name.slice(2);
    if (field in flags) return null;
    flags[field] = value;
  }
  return flags;
}

const apiUrl = (path, environment = process.env) => new URL(path, environment.POSSIBLE_DIRECTORY_ENDPOINT?.trim() || DEFAULT_DIRECTORY);
const possibleHome = (environment = process.env) => environment.POSSIBLE_HOME ? resolve(environment.POSSIBLE_HOME) : join(homedir(), ".possible");
export const keysPath = (environment = process.env) => join(possibleHome(environment), "keys.json");

async function readKeys(environment) {
  try {
    const stored = JSON.parse(await readFile(keysPath(environment), "utf8"));
    return stored?.schemaVersion === 1 && stored.keys && typeof stored.keys === "object" ? stored.keys : {};
  } catch (error) {
    if (error?.code === "ENOENT") return {};
    throw new Error(`Could not read ${keysPath(environment)}: ${error instanceof Error ? error.message : error}`);
  }
}

// --key, then POSSIBLE_KEY, then ~/.possible/keys.json.
export async function resolveKey(id, flagKey, environment = process.env) {
  if (flagKey) return { key: flagKey, source: "--key" };
  if (environment.POSSIBLE_KEY?.trim()) return { key: environment.POSSIBLE_KEY.trim(), source: "POSSIBLE_KEY" };
  const stored = (await readKeys(environment))[id];
  return typeof stored === "string" && stored ? { key: stored, source: "keys.json" } : { key: undefined, source: "none" };
}

async function requestJson(url, { key, fetchImplementation = fetch } = {}) {
  const response = await fetchImplementation(url, { headers: { accept: "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) } });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, ok: response.ok, body };
}

function previewText(recipe, note) {
  const guide = recipe.guideSummary?.trim();
  const link = recipe.onSale && recipe.link ? `Buy it: ${recipe.link}` : "Not on sale yet.";
  return visibleText(`${recipe.manifest.trim()}\n${guide ? `\n${guide}\n` : ""}\n${note ? `${note}\n` : ""}${link}\n`);
}

// Returns null when the id is not a paid recipe, so the caller keeps the free Outcome behaviour.
export async function fetchPaidRecipe(id, flags = {}, { environment = process.env, fetchImplementation = fetch, cwd = process.cwd() } = {}) {
  const preview = await requestJson(apiUrl(`/api/recipes/${id}`, environment), { fetchImplementation });
  if (preview.status === 404) return null;
  const recipe = preview.body?.recipe;
  if (!preview.ok || !recipe || recipe.id !== id || typeof recipe.manifest !== "string") throw new Error(preview.body?.error || `Possible returned HTTP ${preview.status}`);
  const { key } = await resolveKey(id, flags.key, environment);
  if (!key) throw new PaidRecipeExit("", EXIT.preview, previewText(recipe, recipe.onSale ? `To fetch the files, run possible fetch ${id} --key <key> with the key from your thanks page.` : ""));
  if (!KEY.test(key)) throw new PaidRecipeExit("That key is not valid for this recipe.", EXIT.badKey, previewText(recipe));
  const download = await requestJson(apiUrl(`/api/recipes/${id}/download`, environment), { key, fetchImplementation });
  if (!download.ok) {
    const code = download.body?.code;
    if (code === "not_on_sale") throw new PaidRecipeExit("", EXIT.preview, previewText({ ...recipe, onSale: false }));
    if (code === "bad_key") throw new PaidRecipeExit("That key is not valid for this recipe.", EXIT.badKey, previewText(recipe));
    if (code === "refunded" || code === "unpaid") throw new PaidRecipeExit(download.body.error || "That payment no longer unlocks this recipe.", EXIT.refunded, "");
    throw new Error(download.body?.error || `Possible returned HTTP ${download.status}`);
  }
  const { url, sha256, bytes } = download.body;
  if (typeof url !== "string" || !/^[0-9a-f]{64}$/.test(sha256 ?? "")) throw new Error("Possible returned an invalid download");
  const file = await fetchImplementation(url);
  if (!file.ok) throw new Error(`The download failed with HTTP ${file.status}; run possible fetch again`);
  const zip = Buffer.from(await file.arrayBuffer());
  const actual = createHash("sha256").update(zip).digest("hex");
  if (actual !== sha256 || (Number.isInteger(bytes) && zip.length !== bytes)) throw new Error("The download does not match its sha256; nothing was written");
  const folder = resolve(cwd, flags.out ?? `possible-${id}`);
  const result = await extractZip(zip, folder);
  return `Fetched ${id} into ${result.folder} (${result.files} file${result.files === 1 ? "" : "s"}, sha256 verified).\n`;
}

// Saves the key under the recipe it opens, in ~/.possible/keys.json with mode 0600.
export async function unlockKey(key, { environment = process.env, fetchImplementation = fetch } = {}) {
  if (!KEY.test(key ?? "")) throw new PaidRecipeExit("That key is not valid.", EXIT.badKey);
  const answer = await requestJson(apiUrl("/api/keys/recipe", environment), { key, fetchImplementation });
  if (answer.status === 401) throw new PaidRecipeExit("That key is not valid.", EXIT.badKey);
  if (answer.status === 403) throw new PaidRecipeExit(answer.body?.error || "That payment no longer unlocks a recipe.", EXIT.refunded);
  const recipeId = answer.body?.recipeId;
  if (!answer.ok || !isPaidRecipeId(recipeId)) throw new Error(answer.body?.error || `Possible returned HTTP ${answer.status}`);
  const path = keysPath(environment);
  const keys = await readKeys(environment);
  keys[recipeId] = key;
  await mkdir(possibleHome(environment), { recursive: true, mode: 0o700 });
  const staged = `${path}.${process.pid}.tmp`;
  await writeFile(staged, `${JSON.stringify({ schemaVersion: 1, keys }, null, 2)}\n`, { mode: 0o600 });
  await chmod(staged, 0o600);
  await rename(staged, path);
  return `Saved the key for ${recipeId} in ${path}.\nRun: possible fetch ${recipeId}\n`;
}
