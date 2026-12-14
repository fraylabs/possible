// End to end: the real `possible` CLI, run as a child process, against the real Convex HTTP routes
// (convex-test) behind a local HTTP bridge, with Stripe answered by test-mode fixtures. It prints a
// transcript: preview without a key, the thanks-page claim, unlock, fetch, files on disk, the link
// emptied (claims refused, the paid key still fetches), and a refunded payment refused once the
// one-hour check cache runs out.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { convexTest } from "convex-test";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { CHECK_TTL_MS, sha256Hex } from "./recipeAccess";
import { demoRecipeFiles, makeZip } from "../apps/cli/test/zip-fixture.mjs";

const modules = import.meta.glob("./**/*.ts");
const LINK = "https://buy.stripe.com/test_series0001";
const RECIPE = "demo-series";
const SESSION = "cs_test_e2eSeries000000000001";
const CLI = fileURLToPath(new URL("../apps/cli/src/index.mjs", import.meta.url));
const realFetch = globalThis.fetch;
const transcript: string[] = [];
let refunded = false;
let server: Server;
let base = "";
let home = "";
let work = "";
let test: ReturnType<typeof convexTest>;

function stripeFixture(input: string | URL | Request, init?: RequestInit) {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== "api.stripe.com") return realFetch(input, init);
  expect(new Headers(init?.headers).get("authorization")).toBe("Bearer rk_test_fixture");
  const id = decodeURIComponent(url.pathname.split("/").pop()!);
  if (id !== SESSION) return Promise.resolve(new Response(JSON.stringify({ error: { type: "invalid_request_error" } }), { status: 404 }));
  return Promise.resolve(new Response(JSON.stringify({
    id, object: "checkout.session", livemode: false, mode: "payment", status: "complete", payment_status: "paid",
    payment_link: { id: "plink_test_1", object: "payment_link", url: LINK },
    payment_intent: { id: "pi_test_1", object: "payment_intent", latest_charge: { id: "ch_test_1", object: "charge", refunded } },
  }), { status: 200 }));
}

// Plays the deployment: forwards to t.fetch, rewriting convex-test's placeholder origin
// (https://some.convex.site) to this server. The zip itself comes back through the ticket route.
async function bridge(request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const path = request.url ?? "/";
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) if (typeof value === "string") headers.set(name, value);
  headers.set("x-forwarded-for", "198.51.100.9");
  const answer = await test.fetch(path, { method: request.method, headers, body: chunks.length ? new Uint8Array(Buffer.concat(chunks)) : undefined });
  const out: Record<string, string> = {};
  answer.headers.forEach((value, name) => { out[name] = value; });
  let body = Buffer.from(await answer.arrayBuffer());
  if ((out["content-type"] ?? "").includes("application/json")) body = Buffer.from(body.toString("utf8").replaceAll("https://some.convex.site", base));
  delete out["content-length"];
  response.writeHead(answer.status, out).end(body);
}

function possible(...args: string[]) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(process.execPath, [CLI, ...args], {
      cwd: work,
      env: { PATH: process.env.PATH, HOME: home, POSSIBLE_HOME: join(home, ".possible"), POSSIBLE_DIRECTORY_ENDPOINT: `${base}/api/outcomes`, NO_COLOR: "1" },
    }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      const shown = args.map((arg) => (arg.startsWith("psk_") ? "psk_<key>" : arg)).join(" ");
      transcript.push(`$ possible ${shown}\n${stdout}${stderr ? `[stderr] ${stderr}` : ""}[exit ${code}]`);
      resolve({ code, stdout, stderr });
    });
  });
}

beforeAll(async () => {
  process.env.STRIPE_RESTRICTED_KEY = "rk_test_fixture";
  vi.stubGlobal("fetch", vi.fn(stripeFixture));
  test = convexTest(schema, modules);
  const zip = makeZip(demoRecipeFiles);
  const storageId = await test.run((ctx) => ctx.storage.store(new Blob([new Uint8Array(zip)])));
  await test.action(internal.paidRecipes.recordUpload, {
    recipeId: RECIPE, kind: "series", paymentLinkUrl: LINK,
    manifest: "# Demo series recipe (test fixture)\n\nRemotion is free only for individuals and small companies; check its licence.",
    guideSummary: "# Guide\n\nRender one episode from SERIES.md.", storageId, sha256: await sha256Hex(new Uint8Array(zip).buffer),
  });
  home = await mkdtemp(join(tmpdir(), "possible-e2e-home-"));
  work = await mkdtemp(join(tmpdir(), "possible-e2e-work-"));
  server = createServer((request, response) => { bridge(request, response).catch((error) => { console.error("bridge error", error); response.writeHead(500).end(String(error)); }); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

afterAll(async () => {
  console.log(`\n--- possible fetch end-to-end transcript ---\n${transcript.join("\n\n")}\n--- end ---`);
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.STRIPE_RESTRICTED_KEY;
  await rm(home, { recursive: true, force: true });
  await rm(work, { recursive: true, force: true });
});

it("previews, claims, unlocks, fetches, keeps access after the link is emptied, and refuses after a refund", { timeout: 60_000 }, async () => {
  // 1. No key: the free preview and the buy link, exit 3.
  const preview = await possible("fetch", RECIPE);
  expect(preview.code).toBe(3);
  expect(preview.stdout).toContain("# Demo series recipe (test fixture)");
  expect(preview.stdout).toContain(`Buy it: ${LINK}`);

  // 2. The thanks page claims a key for the paid Checkout Session.
  const claim = await realFetch(`${base}/api/keys/claim`, {
    method: "POST", headers: { "content-type": "application/json", origin: "https://possible.sh" }, body: JSON.stringify({ sessionId: SESSION }),
  });
  const claimed = await claim.json() as { key: string; recipeId: string; command: string };
  expect(claim.status).toBe(200);
  expect(claimed.recipeId).toBe(RECIPE);
  expect(claimed.command).toBe(`possible fetch ${RECIPE} --key ${claimed.key}`);
  transcript.push(`[thanks page] POST /api/keys/claim {sessionId: ${SESSION}} -> ${claim.status}, recipe ${claimed.recipeId}, key psk_<43 chars>`);

  // 3. unlock saves it with mode 0600.
  const unlock = await possible("unlock", claimed.key);
  expect(unlock.code).toBe(0);
  const keysFile = join(home, ".possible", "keys.json");
  expect((await stat(keysFile)).mode & 0o777).toBe(0o600);
  expect(JSON.parse(await readFile(keysFile, "utf8")).keys[RECIPE]).toBe(claimed.key);

  // 4. fetch with the saved key writes the files, sha256 verified.
  const fetched = await possible("fetch", RECIPE);
  expect(fetched.code).toBe(0);
  const folder = join(work, `possible-${RECIPE}`);
  const files = (await readdir(folder, { recursive: true })).map(String).sort();
  expect(files).toEqual(["GUIDE.md", "MANIFEST.md", "SERIES.md", "episode", join("episode", "scene.json")]);
  expect(await readFile(join(folder, "SERIES.md"), "utf8")).toBe("# Series\n\nA test town with two choices.\n");
  transcript.push(`[files on disk] ${folder}: ${files.join(", ")}`);

  // 5. A second fetch into the same folder refuses to overwrite.
  const again = await possible("fetch", RECIPE);
  expect(again.code).toBe(1);
  expect(again.stderr).toContain("already exists");

  // 6. The link is emptied (taken off sale): no new sales or claims, but the buyer who paid keeps access,
  //    even once the hourly Stripe check runs again.
  const recipeRow = await test.run(async (ctx) => (await ctx.db.query("paidRecipes").collect())[0]!);
  await test.action(internal.paidRecipes.recordUpload, {
    recipeId: RECIPE, kind: "series", paymentLinkUrl: "", manifest: recipeRow.manifest, guideSummary: recipeRow.guideSummary,
    storageId: recipeRow.zipStorageId, sha256: recipeRow.zipSha256,
  });
  transcript.push("[upload] link emptied: payment-links.json \"demo-series\": \"\" mirrored to Convex");
  const offSalePreview = await possible("fetch", RECIPE, "--key", "psk_" + "Z".repeat(43), "--out", "bad-key");
  expect(offSalePreview.code).toBe(4);
  expect(offSalePreview.stdout).toContain("Not on sale yet.");
  const offSaleClaim = await realFetch(`${base}/api/keys/claim`, {
    method: "POST", headers: { "content-type": "application/json", origin: "https://possible.sh" }, body: JSON.stringify({ sessionId: SESSION }),
  });
  expect(offSaleClaim.status).toBe(403);
  transcript.push(`[thanks page] POST /api/keys/claim {sessionId: ${SESSION}} after the link is emptied -> ${offSaleClaim.status}, ${(await offSaleClaim.json() as { error: string }).error}`);
  const kept = await possible("fetch", RECIPE, "--out", "link-emptied");
  expect(kept.code).toBe(0);
  expect(await readFile(join(work, "link-emptied", "SERIES.md"), "utf8")).toBe("# Series\n\nA test town with two choices.\n");
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + CHECK_TTL_MS + 60_000 });
  const keptAfterCheck = await possible("fetch", RECIPE, "--out", "link-emptied-rechecked");
  expect(keptAfterCheck.code).toBe(0);

  // 7. The payment is refunded; within the hour the cached check still lets it through.
  refunded = true;
  const cached = await possible("fetch", RECIPE, "--out", "cached");
  expect(cached.code).toBe(0);

  // 8. Once the check is older than an hour, Stripe is asked again and the refund is refused,
  //    with the link still empty.
  vi.setSystemTime(Date.now() + CHECK_TTL_MS + 60_000);
  const refused = await possible("fetch", RECIPE, "--out", "after-refund");
  expect(refused.code).toBe(5);
  expect(refused.stderr).toContain("refunded");
  await expect(stat(join(work, "after-refund"))).rejects.toMatchObject({ code: "ENOENT" });
  const relock = await possible("unlock", claimed.key);
  expect(relock.code).toBe(5);
});
