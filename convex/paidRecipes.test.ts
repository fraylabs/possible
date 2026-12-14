import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { CHECK_TTL_MS, sha256Hex } from "./recipeAccess";
import { MAX_ZIP_BYTES } from "./paidRecipes";

const modules = import.meta.glob("./**/*.ts");
const LINK = "https://buy.stripe.com/test_series0001";
const OTHER_LINK = "https://buy.stripe.com/test_skill0001";
const RECIPE = "demo-series";

// Stripe test-mode fixtures, shaped like GET /v1/checkout/sessions/:id with payment_link and
// payment_intent.latest_charge expanded. No live key or real charge is involved.
type Fixture = { status?: string; payment_status?: string; link?: string | null; refunded?: boolean };
let sessions: Record<string, Fixture>;
let stripeCalls: string[];
function stripeSession(id: string, fixture: Fixture) {
  return {
    id, object: "checkout.session", livemode: false, mode: "payment",
    status: fixture.status ?? "complete", payment_status: fixture.payment_status ?? "paid",
    payment_link: fixture.link === null ? null : { id: "plink_test_1", object: "payment_link", url: fixture.link ?? LINK },
    payment_intent: { id: "pi_test_1", object: "payment_intent", latest_charge: { id: "ch_test_1", object: "charge", refunded: fixture.refunded ?? false } },
  };
}

beforeEach(() => {
  sessions = {};
  stripeCalls = [];
  process.env.STRIPE_RESTRICTED_KEY = "rk_test_fixture";
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname !== "api.stripe.com") throw new Error(`Unexpected fetch ${url}`);
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer rk_test_fixture");
    expect(url.searchParams.getAll("expand[]")).toEqual(["payment_link", "payment_intent.latest_charge"]);
    const id = decodeURIComponent(url.pathname.split("/").pop()!);
    stripeCalls.push(id);
    const fixture = sessions[id];
    if (!fixture) return new Response(JSON.stringify({ error: { type: "invalid_request_error" } }), { status: 404 });
    return new Response(JSON.stringify(stripeSession(id, fixture)), { status: 200 });
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.STRIPE_RESTRICTED_KEY;
});

async function setup(paymentLinkUrl = LINK) {
  const test = convexTest(schema, modules);
  const zip = new Uint8Array([80, 75, 5, 6, ...Array.from({ length: 18 }, () => 0)]);
  const sha256 = await sha256Hex(zip.buffer);
  const storageId = await test.run((ctx) => ctx.storage.store(new Blob([zip])));
  await test.action(internal.paidRecipes.recordUpload, { recipeId: RECIPE, kind: "series", paymentLinkUrl, manifest: "# Demo series\n\nRemotion licence note.", guideSummary: "Make one episode.", storageId, sha256 });
  return { test, sha256, storageId };
}
const claim = (test: Awaited<ReturnType<typeof setup>>["test"], sessionId: string, address = "203.0.113.7") => test.fetch("/api/keys/claim", {
  method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": address }, body: JSON.stringify({ sessionId }),
});
const download = (test: Awaited<ReturnType<typeof setup>>["test"], key?: string, id = RECIPE) => test.fetch(`/api/recipes/${id}/download`, key ? { headers: { authorization: `Bearer ${key}` } } : {});

describe("claiming a recipe key", () => {
  it("issues a key for a paid session of a sellable recipe and stores only its hash", async () => {
    const { test } = await setup();
    sessions.cs_test_paid0001 = {};
    const response = await claim(test, "cs_test_paid0001");
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://possible.sh");
    const body = await response.json();
    expect(body.key).toMatch(/^psk_[A-Za-z0-9_-]{43}$/);
    expect(body.recipeId).toBe(RECIPE);
    expect(body.command).toBe(`possible fetch ${RECIPE} --key ${body.key}`);
    const rows = await test.run((ctx) => ctx.db.query("recipeKeys").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0]!.keyHash).toBe(await sha256Hex(body.key));
    expect(JSON.stringify(rows)).not.toContain(body.key);
    expect(rows[0]).toMatchObject({ recipeId: RECIPE, sessionId: "cs_test_paid0001", access: "paid" });
  });

  it("refuses unpaid, unknown, wrong-link and link-less sessions", async () => {
    const { test } = await setup();
    sessions.cs_test_unpaid001 = { payment_status: "unpaid", status: "open" };
    sessions.cs_test_otherlink1 = { link: OTHER_LINK };
    sessions.cs_test_nolink001 = { link: null };
    sessions.cs_test_refunded1 = { refunded: true };
    expect((await claim(test, "cs_test_unpaid001")).status).toBe(402);
    expect((await claim(test, "cs_test_missing01")).status).toBe(404);
    expect((await claim(test, "cs_test_otherlink1")).status).toBe(403);
    expect((await claim(test, "cs_test_nolink001")).status).toBe(403);
    expect((await claim(test, "cs_test_refunded1")).status).toBe(403);
    expect((await claim(test, "not-a-session")).status).toBe(400);
    expect(await test.run((ctx) => ctx.db.query("recipeKeys").collect())).toHaveLength(0);
  });

  it("refuses every claim while the recipe has no link", async () => {
    const { test } = await setup("");
    sessions.cs_test_paid0001 = { link: "" };
    expect((await claim(test, "cs_test_paid0001")).status).toBe(403);
    sessions.cs_test_paid0002 = {};
    expect((await claim(test, "cs_test_paid0002")).status).toBe(403);
  });

  it("rotates the key on a repeat claim so the old one stops working", async () => {
    const { test } = await setup();
    sessions.cs_test_paid0001 = {};
    const first = (await (await claim(test, "cs_test_paid0001")).json()).key;
    const second = (await (await claim(test, "cs_test_paid0001")).json()).key;
    expect(second).not.toBe(first);
    expect((await download(test, first)).status).toBe(401);
    expect((await download(test, second)).status).toBe(200);
    expect(await test.run((ctx) => ctx.db.query("recipeKeys").collect())).toHaveLength(1);
  });

  it("limits claims per session and per address before asking Stripe", async () => {
    const { test } = await setup();
    sessions.cs_test_paid0001 = {};
    for (let index = 0; index < 5; index += 1) expect((await claim(test, "cs_test_paid0001", `198.51.100.${index}`)).status).toBe(200);
    expect((await claim(test, "cs_test_paid0001", "198.51.100.99")).status).toBe(429);
    for (let index = 0; index < 10; index += 1) sessions[`cs_test_addr${index}0000`] = {};
    for (let index = 0; index < 10; index += 1) expect((await claim(test, `cs_test_addr${index}0000`, "192.0.2.1")).status).toBe(200);
    const calls = stripeCalls.length;
    sessions.cs_test_addrX0000 = {};
    expect((await claim(test, "cs_test_addrX0000", "192.0.2.1")).status).toBe(429);
    // A forged leading x-forwarded-for entry does not reset the limit: the platform's last hop counts.
    sessions.cs_test_addrY0000 = {};
    expect((await claim(test, "cs_test_addrY0000", "10.9.8.7, 192.0.2.1")).status).toBe(429);
    expect(stripeCalls).toHaveLength(calls);
    // A refused claim writes nothing: fresh session ids from a limited address add no rows.
    const rows = (await test.run((ctx) => ctx.db.query("keyClaimLimits").collect())).length;
    for (let index = 0; index < 3; index += 1) expect((await claim(test, `cs_test_spam${index}0000`, "192.0.2.1")).status).toBe(429);
    expect(await test.run((ctx) => ctx.db.query("keyClaimLimits").collect())).toHaveLength(rows);
    const stored = JSON.stringify(await test.run((ctx) => ctx.db.query("keyClaimLimits").collect()));
    expect(stored).not.toContain("192.0.2.1");
  });

  it("refuses claims while the Stripe key is not configured", async () => {
    const { test } = await setup();
    delete process.env.STRIPE_RESTRICTED_KEY;
    sessions.cs_test_paid0001 = {};
    expect((await claim(test, "cs_test_paid0001")).status).toBe(503);
  });
});

describe("downloading a recipe", () => {
  async function claimed() {
    const context = await setup();
    sessions.cs_test_paid0001 = {};
    const key = (await (await claim(context.test, "cs_test_paid0001")).json()).key as string;
    return { ...context, key };
  }

  it("returns a short-lived ticket and the sha256 for a good key", async () => {
    const { test, key, sha256, storageId } = await claimed();
    const response = await download(test, key);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.sha256).toBe(sha256);
    expect(body.bytes).toBe(22);
    expect(body.expiresAt - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000);
    const ticketPath = new URL(body.url).pathname;
    expect(ticketPath).toMatch(/^\/api\/recipes\/files\/[A-Za-z0-9_-]{43}$/);
    const file = await test.fetch(ticketPath);
    expect(file.status).toBe(200);
    expect(file.headers.get("location")).toBeNull();
    expect(await sha256Hex(await file.arrayBuffer())).toBe(sha256);
    expect(await test.run(async (ctx) => (await ctx.storage.get(storageId)) !== null)).toBe(true);
    await test.run(async (ctx) => { for (const row of await ctx.db.query("recipeDownloadTickets").collect()) await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 }); });
    expect((await test.fetch(ticketPath)).status).toBe(410);
    expect((await test.fetch("/api/recipes/files/nope")).status).toBe(410);
  });

  it("refuses a missing, malformed or other-recipe key", async () => {
    const { test, key } = await claimed();
    expect((await download(test)).status).toBe(401);
    expect((await download(test, "psk_" + "A".repeat(43))).status).toBe(401);
    expect((await download(test, "not-a-key")).status).toBe(401);
    expect((await download(test, key, "other-series")).status).toBe(404);
  });

  it("refuses a key for one recipe on another recipe, and it still opens its own", async () => {
    const { test, key } = await claimed();
    const bytes = new Uint8Array([7, 7, 7]);
    const otherBlob = await test.run((ctx) => ctx.storage.store(new Blob([bytes])));
    await test.action(internal.paidRecipes.recordUpload, { recipeId: "other-series", kind: "series", paymentLinkUrl: OTHER_LINK, manifest: "# Other", guideSummary: "", storageId: otherBlob, sha256: await sha256Hex(bytes.buffer) });
    const other = await download(test, key, "other-series");
    expect(other.status).toBe(401);
    expect((await other.json()).code).toBe("bad_key");
    expect((await download(test, key)).status).toBe(200);
  });

  it("after a re-upload, an old ticket is gone and a new download gets the new zip", async () => {
    const { test, key, sha256 } = await claimed();
    const before = await (await download(test, key)).json();
    expect(before.sha256).toBe(sha256);
    const bytes = new Uint8Array([5, 4, 3, 2, 1]);
    const next = await test.run((ctx) => ctx.storage.store(new Blob([bytes])));
    const nextSha = await sha256Hex(bytes.buffer);
    await test.action(internal.paidRecipes.recordUpload, { recipeId: RECIPE, kind: "series", paymentLinkUrl: LINK, manifest: "# M", guideSummary: "", storageId: next, sha256: nextSha });
    expect((await test.fetch(new URL(before.url).pathname)).status).toBe(410);
    const after = await (await download(test, key)).json();
    expect(after).toMatchObject({ sha256: nextSha, bytes: 5 });
    const file = await test.fetch(new URL(after.url).pathname);
    expect(await sha256Hex(await file.arrayBuffer())).toBe(nextSha);
  });

  it("re-checks Stripe after an hour and refuses a refunded session for good", async () => {
    const { test, key } = await claimed();
    const age = async () => test.run(async (ctx) => { for (const row of await ctx.db.query("recipeKeys").collect()) await ctx.db.patch(row._id, { checkedAt: Date.now() - CHECK_TTL_MS - 1 }); });
    const before = stripeCalls.length;
    expect((await download(test, key)).status).toBe(200);
    expect(stripeCalls).toHaveLength(before);
    await age();
    expect((await download(test, key)).status).toBe(200);
    expect(stripeCalls).toHaveLength(before + 1);
    sessions.cs_test_paid0001 = { refunded: true };
    expect((await download(test, key)).status).toBe(200);
    await age();
    const refused = await download(test, key);
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe("refunded");
    sessions.cs_test_paid0001 = {};
    expect((await download(test, key)).status).toBe(403);
    expect((await test.fetch("/api/keys/recipe", { headers: { authorization: `Bearer ${key}` } })).status).toBe(403);
  });

  it("does not pass a download when Stripe is unavailable after the cache", async () => {
    const { test, key } = await claimed();
    await test.run(async (ctx) => { for (const row of await ctx.db.query("recipeKeys").collect()) await ctx.db.patch(row._id, { checkedAt: 0 }); });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    expect((await download(test, key)).status).toBe(503);
    const row = (await test.run((ctx) => ctx.db.query("recipeKeys").collect()))[0]!;
    expect(row.access).toBe("paid");
  });

  // Emptying a recipe's link stops new sales and new claims only; a buyer who paid keeps access.
  async function emptyLink(test: Awaited<ReturnType<typeof setup>>["test"], storageId: Awaited<ReturnType<typeof setup>>["storageId"], sha256: string) {
    await test.action(internal.paidRecipes.recordUpload, { recipeId: RECIPE, kind: "series", paymentLinkUrl: "", manifest: "# Demo series", guideSummary: "", storageId, sha256 });
  }
  const ageKeys = (test: Awaited<ReturnType<typeof setup>>["test"]) => test.run(async (ctx) => { for (const row of await ctx.db.query("recipeKeys").collect()) await ctx.db.patch(row._id, { checkedAt: Date.now() - CHECK_TTL_MS - 1 }); });

  it("still downloads for a paid key after the link is emptied, and previews show the switch", async () => {
    const { test, key, storageId, sha256 } = await claimed();
    const preview = await (await test.fetch(`/api/recipes/${RECIPE}`)).json();
    expect(preview.recipe).toMatchObject({ id: RECIPE, kind: "series", onSale: true, link: LINK, guideSummary: "Make one episode." });
    expect(preview.recipe.manifest).toContain("Remotion");
    await emptyLink(test, storageId, sha256);
    expect((await (await test.fetch(`/api/recipes/${RECIPE}`)).json()).recipe).toMatchObject({ onSale: false, link: null });
    const kept = await download(test, key);
    expect(kept.status).toBe(200);
    const body = await kept.json();
    expect(body.sha256).toBe(sha256);
    expect(await sha256Hex(await (await test.fetch(new URL(body.url).pathname)).arrayBuffer())).toBe(sha256);
    // After the hour, Stripe is asked again and the paid, unrefunded session still passes.
    await ageKeys(test);
    const before = stripeCalls.length;
    expect((await download(test, key)).status).toBe(200);
    expect(stripeCalls).toHaveLength(before + 1);
    expect((await test.fetch("/api/keys/recipe", { headers: { authorization: `Bearer ${key}` } })).status).toBe(200);
    expect((await download(test)).status).toBe(401);
    expect((await test.fetch("/api/recipes/unknown-recipe")).status).toBe(404);
  });

  it("refuses a claim once the link is emptied, without retiring the buyer's key", async () => {
    const { test, key, storageId, sha256 } = await claimed();
    await emptyLink(test, storageId, sha256);
    sessions.cs_test_paid0002 = {};
    for (const session of ["cs_test_paid0001", "cs_test_paid0002"]) {
      const refused = await claim(test, session);
      expect(refused.status).toBe(403);
      expect((await refused.json()).error).toBe("That payment is not for a recipe on sale");
    }
    expect(await test.run((ctx) => ctx.db.query("recipeKeys").collect())).toHaveLength(1);
    expect((await download(test, key)).status).toBe(200);
  });

  it("refuses a full refund after the link is emptied", async () => {
    const { test, key, storageId, sha256 } = await claimed();
    await emptyLink(test, storageId, sha256);
    sessions.cs_test_paid0001 = { refunded: true };
    await ageKeys(test);
    const refused = await download(test, key);
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe("refunded");
    expect((await test.fetch("/api/keys/recipe", { headers: { authorization: `Bearer ${key}` } })).status).toBe(403);
    sessions.cs_test_paid0001 = {};
    expect((await download(test, key)).status).toBe(403);
  });

  it("names the recipe a key opens, for possible unlock", async () => {
    const { test, key } = await claimed();
    const response = await test.fetch("/api/keys/recipe", { headers: { authorization: `Bearer ${key}` } });
    expect(await response.json()).toEqual({ recipeId: RECIPE });
    expect((await test.fetch("/api/keys/recipe", { headers: { authorization: "Bearer psk_" + "B".repeat(43) } })).status).toBe(401);
  });
});

describe("uploading a recipe zip", () => {
  it("records the stored bytes' sha256 and refuses a mismatch", async () => {
    const test = convexTest(schema, modules);
    const storageId = await test.run((ctx) => ctx.storage.store(new Blob([new Uint8Array([1, 2, 3])])));
    await expect(test.action(internal.paidRecipes.recordUpload, { recipeId: RECIPE, kind: "series", paymentLinkUrl: "", manifest: "# M", guideSummary: "", storageId, sha256: "0".repeat(64) })).rejects.toThrow(/does not match/);
    expect(await test.run((ctx) => ctx.db.query("paidRecipes").collect())).toHaveLength(0);
    expect(await test.run((ctx) => ctx.storage.get(storageId))).toBeNull();
  });

  it("refuses a zip too large to download in one response", async () => {
    const test = convexTest(schema, modules);
    const bytes = new Uint8Array(MAX_ZIP_BYTES + 1);
    const storageId = await test.run((ctx) => ctx.storage.store(new Blob([bytes])));
    await expect(test.action(internal.paidRecipes.recordUpload, { recipeId: RECIPE, kind: "series", paymentLinkUrl: "", manifest: "# M", guideSummary: "", storageId, sha256: await sha256Hex(bytes.buffer) })).rejects.toThrow(/too large/);
    expect(await test.run((ctx) => ctx.db.query("paidRecipes").collect())).toHaveLength(0);
    expect(await test.run((ctx) => ctx.storage.get(storageId))).toBeNull();
  });

  it("replaces the old zip on re-upload and rejects a bad link or id", async () => {
    const { test, storageId } = await setup();
    const bytes = new Uint8Array([9, 9, 9]);
    const next = await test.run((ctx) => ctx.storage.store(new Blob([bytes])));
    const result = await test.action(internal.paidRecipes.recordUpload, { recipeId: RECIPE, kind: "series", paymentLinkUrl: LINK, manifest: "# M", guideSummary: "", storageId: next, sha256: await sha256Hex(bytes.buffer) });
    expect(result).toMatchObject({ recipeId: RECIPE, bytes: 3, onSale: true });
    expect(await test.run((ctx) => ctx.storage.get(storageId))).toBeNull();
    // A refused record deletes the blob it was given, so no zip is left orphaned in storage.
    for (const [fields, error] of [[{ paymentLinkUrl: "https://example.com/pay" }, /Payment link/], [{ recipeId: "Bad_Id" }, /Recipe id/]] as const) {
      const blob = await test.run((ctx) => ctx.storage.store(new Blob([bytes])));
      const base = { recipeId: RECIPE, kind: "series" as const, paymentLinkUrl: "", manifest: "# M", guideSummary: "", storageId: blob, sha256: await sha256Hex(bytes.buffer) };
      await expect(test.action(internal.paidRecipes.recordUpload, { ...base, ...fields })).rejects.toThrow(error);
      expect(await test.run((ctx) => ctx.storage.get(blob))).toBeNull();
    }
    expect(await test.run(async (ctx) => (await ctx.storage.get(next)) !== null)).toBe(true);
  });
});
