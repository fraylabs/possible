import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, test } from "node:test";
import { readZip, safeEntryName } from "../src/unzip.mjs";
import { demoRecipeFiles, makeZip } from "./zip-fixture.mjs";

const execute = promisify(execFile);
const cli = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "src", "index.mjs");
const KEY_A = `psk_${"A".repeat(43)}`;
const KEY_B = `psk_${"B".repeat(43)}`;
const KEY_C = `psk_${"C".repeat(43)}`;
const KEY_REFUNDED = `psk_${"R".repeat(43)}`;
const ID = "demo-series";
const cleanup = [];
afterEach(async () => Promise.all(cleanup.splice(0).map((task) => task())));

// A stub of the Convex HTTP contract in convex/http.ts. The real handlers are covered in
// convex/paidRecipes.test.ts and end to end in convex/paidRecipes.e2e.test.ts.
async function recipeServer({ zip = makeZip(demoRecipeFiles), sha256, onSale = true, keys = { [KEY_A]: "paid", [KEY_B]: "paid", [KEY_C]: "paid", [KEY_REFUNDED]: "refunded" } } = {}) {
  const seen = { bearers: [], paths: [] };
  const digest = sha256 ?? createHash("sha256").update(zip).digest("hex");
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    seen.paths.push(url.pathname);
    const send = (status, body) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(body)); };
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1];
    if (bearer) seen.bearers.push(bearer);
    if (url.pathname === "/api/keys/recipe") return keys[bearer] === "paid" ? send(200, { recipeId: ID }) : keys[bearer] ? send(403, { error: "That payment was refunded" }) : send(401, { error: "That key is not valid" });
    if (url.pathname === `/api/recipes/${ID}`) return send(200, { recipe: { id: ID, kind: "series", manifest: "# Demo series recipe\n\nRemotion licence note.", guideSummary: "Render one episode.", onSale, link: onSale ? "https://buy.stripe.com/test_demo" : null } });
    if (url.pathname === `/api/recipes/${ID}/download`) {
      if (keys[bearer] === "refunded") return send(403, { error: "That payment was refunded", code: "refunded" });
      if (keys[bearer] !== "paid") return send(401, { error: "That key is not valid for this recipe", code: "bad_key" });
      return send(200, { url: `http://127.0.0.1:${server.address().port}/api/recipes/files/ticket`, sha256: digest, bytes: zip.length, expiresAt: Date.now() + 600_000 });
    }
    if (url.pathname === "/api/recipes/files/ticket") { response.writeHead(200, { "content-type": "application/zip", "cache-control": "no-store" }); return response.end(zip); }
    if (url.pathname.startsWith("/api/recipes/")) return send(404, { error: "No paid recipe has that id" });
    if (url.pathname === "/use") return send(200, { counted: false });
    if (url.searchParams.get("id")) return send(200, { outcome: { id: url.searchParams.get("id"), title: "Free", prompt: "Free prompt." } });
    return send(404, {});
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  cleanup.push(() => new Promise((done) => server.close(done)));
  const home = await mkdtemp(join(tmpdir(), "possible-paid-"));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  // A minimal environment: no host credentials or POSSIBLE_* settings reach the CLI.
  const env = { PATH: process.env.PATH, HOME: home, POSSIBLE_HOME: join(home, ".possible"), POSSIBLE_DIRECTORY_ENDPOINT: `http://127.0.0.1:${server.address().port}/api/outcomes`, POSSIBLE_TELEMETRY: "0", NO_COLOR: "1" };
  const run = (args, extra = {}) => execute(process.execPath, [cli, ...args], { cwd: home, env: { ...env, ...extra } }).then(
    (result) => ({ code: 0, ...result }),
    (error) => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
  );
  return { run, seen, home, env };
}

test("fetch prints the free preview without a key, with the link or 'Not on sale yet.'", async () => {
  for (const onSale of [true, false]) {
    const { run, home } = await recipeServer({ onSale });
    const result = await run(["fetch", ID]);
    assert.equal(result.code, 3);
    assert.match(result.stdout, /^# Demo series recipe\n\nRemotion licence note\.\n\nRender one episode\.\n/);
    if (onSale) assert.match(result.stdout, /Buy it: https:\/\/buy\.stripe\.com\/test_demo\n$/);
    else assert.match(result.stdout, /Not on sale yet\.\n$/);
    assert.equal(existsSync(join(home, `possible-${ID}`)), false);
  }
});

test("fetch with a key downloads, verifies and extracts into the folder", async () => {
  const { run, home } = await recipeServer();
  const result = await run(["fetch", ID, "--key", KEY_A]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`Fetched ${ID} into .*possible-${ID} \\(4 files, sha256 verified\\)`));
  const folder = join(home, `possible-${ID}`);
  assert.deepEqual((await readdir(folder)).sort(), ["GUIDE.md", "MANIFEST.md", "SERIES.md", "episode"]);
  assert.equal(await readFile(join(folder, "episode", "scene.json"), "utf8"), JSON.stringify({ scenes: 2 }));
  const again = await run(["fetch", ID, "--key", KEY_A]);
  assert.equal(again.code, 1);
  assert.match(again.stderr, /already exists; choose a new folder with --out/);
  const out = await run(["fetch", ID, "--key", KEY_A, "--out", "elsewhere/recipe"]);
  assert.equal(out.code, 0, out.stderr);
  assert.ok(existsSync(join(home, "elsewhere", "recipe", "GUIDE.md")));
});

test("the key comes from --key, then POSSIBLE_KEY, then keys.json", async () => {
  const { run, seen, env } = await recipeServer();
  const saved = await run(["unlock", KEY_C]);
  assert.equal(saved.code, 0, saved.stderr);
  assert.match(saved.stdout, new RegExp(`Saved the key for ${ID}`));
  const keysFile = join(env.POSSIBLE_HOME, "keys.json");
  assert.equal((await stat(keysFile)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(keysFile, "utf8")), { schemaVersion: 1, keys: { [ID]: KEY_C } });
  const lastDownloadBearer = async (args, extra) => {
    seen.bearers.length = 0;
    await run(args, extra);
    return seen.bearers.at(-1);
  };
  assert.equal(await lastDownloadBearer(["fetch", ID, "--key", KEY_A, "--out", "one"], { POSSIBLE_KEY: KEY_B }), KEY_A);
  assert.equal(await lastDownloadBearer(["fetch", ID, "--out", "two"], { POSSIBLE_KEY: KEY_B }), KEY_B);
  assert.equal(await lastDownloadBearer(["fetch", ID, "--out", "three"]), KEY_C);
});

test("unlock refuses malformed, unknown and refunded keys with distinct exit codes", async () => {
  const { run, env } = await recipeServer();
  assert.equal((await run(["unlock", "psk_short"])).code, 4);
  assert.equal((await run(["unlock", `psk_${"Z".repeat(43)}`])).code, 4);
  assert.equal((await run(["unlock", KEY_REFUNDED])).code, 5);
  assert.equal(existsSync(join(env.POSSIBLE_HOME, "keys.json")), false);
});

test("a bad key prints the preview (exit 4); a refunded key is refused (exit 5)", async () => {
  const { run } = await recipeServer();
  const bad = await run(["fetch", ID, "--key", `psk_${"Z".repeat(43)}`]);
  assert.equal(bad.code, 4);
  assert.match(bad.stdout, /^# Demo series recipe/);
  assert.match(bad.stderr, /not valid for this recipe/);
  const refunded = await run(["fetch", ID, "--key", KEY_REFUNDED]);
  assert.equal(refunded.code, 5);
  assert.equal(refunded.stdout, "");
  assert.match(refunded.stderr, /refunded/);
});

test("a recipe taken off sale still fetches for a paid key; a bad key gets the preview", async () => {
  const { run, home } = await recipeServer({ onSale: false });
  const result = await run(["fetch", ID, "--key", KEY_A]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /^Fetched demo-series into /);
  assert.equal(await readFile(join(home, `possible-${ID}`, "MANIFEST.md"), "utf8"), demoRecipeFiles.find((file) => file.name === "MANIFEST.md").data);
  const bad = await run(["fetch", ID, "--key", `psk_${"Z".repeat(43)}`, "--out", "bad"]);
  assert.equal(bad.code, 4);
  assert.match(bad.stdout, /Not on sale yet\.\n$/);
});

test("a download whose sha256 does not match writes nothing", async () => {
  const { run, home } = await recipeServer({ sha256: "0".repeat(64) });
  const result = await run(["fetch", ID, "--key", KEY_A]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /does not match its sha256/);
  assert.equal(existsSync(join(home, `possible-${ID}`)), false);
});

test("zips with escaping paths or symlinks are refused before anything is written", async () => {
  for (const bad of [
    [{ name: "../escape.txt", data: "x" }],
    [{ name: "ok.txt", data: "ok" }, { name: "dir/../../escape.txt", data: "x" }],
    [{ name: "/abs.txt", data: "x" }],
    [{ name: "link", data: "/etc/passwd", mode: 0o120777 }],
  ]) {
    const { run, home } = await recipeServer({ zip: makeZip(bad) });
    const result = await run(["fetch", ID, "--key", KEY_A]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Refused the recipe zip/);
    assert.equal(existsSync(join(home, `possible-${ID}`)), false);
    assert.equal(existsSync(join(home, "escape.txt")), false);
  }
});

test("free Outcome fetch is unchanged: UUID ids never ask for a paid recipe, unknown slugs fall back", async () => {
  const { run, seen } = await recipeServer();
  const uuid = "11111111-1111-4111-8111-111111111111";
  const free = await run(["fetch", uuid]);
  assert.equal(free.stdout, "Free prompt.\n");
  assert.ok(!seen.paths.some((path) => path.startsWith("/api/recipes/")));
  const slug = await run(["fetch", "not-a-recipe"]);
  assert.equal(slug.code, 0, slug.stderr);
  assert.equal(slug.stdout, "Free prompt.\n");
  const flagged = await run(["fetch", "not-a-recipe", "--key", KEY_A]);
  assert.equal(flagged.code, 1);
  assert.match(flagged.stderr, /No paid recipe has the id not-a-recipe/);
});

test("the zip reader refuses unsafe names, encryption and damage", () => {
  for (const name of ["../a", "a/../../b", "/a", "C:a", "a\\b", "a//b", "./a", ""]) assert.equal(safeEntryName(name), false, name);
  for (const name of ["a", "a/b.txt", "a/"]) assert.equal(safeEntryName(name), true, name);
  assert.throws(() => readZip(makeZip([{ name: "a.txt", data: "x", flags: 1 }])), /encrypted/);
  assert.throws(() => readZip(makeZip([{ name: "a.txt", data: "x", crc: 1 }])), /damaged/);
  assert.throws(() => readZip(makeZip([{ name: "a.txt", data: "x" }, { name: "a.txt", data: "y" }])), /twice/);
  assert.throws(() => readZip(makeZip([{ name: "A.md", data: "x" }, { name: "a.md", data: "y" }])), /twice/);
  assert.throws(() => readZip(makeZip([{ name: "a", data: "x" }, { name: "a/b.txt", data: "y" }])), /both a file and a folder/);
  assert.throws(() => readZip(makeZip([{ name: "x/A/b.txt", data: "y" }, { name: "x/a", data: "x" }])), /both a file and a folder/);
  assert.throws(() => readZip(makeZip([{ name: "a", data: "x" }, { name: "a/", data: "" }])), /twice/);
  assert.throws(() => readZip(Buffer.from("not a zip at all, just some text padding it out")), /not a zip/);
  assert.deepEqual(readZip(makeZip(demoRecipeFiles)).map((entry) => entry.name), demoRecipeFiles.map((file) => file.name));
});

test("help lists the paid fetch, unlock and the exit codes", async () => {
  const { stdout } = await execute(process.execPath, [cli, "--help"], { env: { PATH: process.env.PATH, HOME: tmpdir(), POSSIBLE_TELEMETRY: "0", NO_COLOR: "1" } });
  assert.match(stdout, /possible fetch <recipe-id> \[--key <key>\] \[--out <directory>\]/);
  assert.match(stdout, /possible unlock <key>/);
  assert.match(stdout, /0 fetched, 3 preview only \(no key\), 4 key not valid/);
  assert.match(stdout, /keeps working after the recipe goes off sale/);
});
