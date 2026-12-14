import { httpRouter } from "convex/server";
import type { Id } from "./_generated/dataModel";
import { httpAction } from "./_generated/server";
import { api, internal } from "./_generated/api";
import { auth } from "./auth";
import { CHECK_TTL_MS, checkSession, RECIPE_ID, RECIPE_KEY, randomToken, SESSION_ID, sha256Hex, TICKET_TTL_MS } from "./recipeAccess";

const http = httpRouter();
auth.addHttpRoutes(http);

// Bound the actual stream, even when content-length is missing or forged.
const tooLarge = Symbol("tooLarge");
async function readBoundedText(request: Request, limit = 1024): Promise<string | null | typeof tooLarge> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  let text = "";
  let bytes = 0;
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        return tooLarge;
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } catch {
    return null;
  }
}

const visitCors = {
  "access-control-allow-origin": "https://possible.sh",
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "POST,OPTIONS",
  "cache-control": "no-store",
  "vary": "Origin",
};
http.route({ path: "/api/visits", method: "OPTIONS", handler: httpAction(async () => new Response(null, { status: 204, headers: visitCors })) });
http.route({
  path: "/api/visits", method: "POST",
  handler: httpAction(async (ctx, request) => {
    if (request.headers.get("origin") !== "https://possible.sh") return new Response(null, { status: 403 });
    if (request.headers.get("dnt") === "1" || request.headers.get("sec-gpc") === "1") return new Response(null, { status: 204, headers: visitCors });
    if (!request.headers.get("content-type")?.startsWith("application/json")) return new Response(null, { status: 415, headers: visitCors });
    const text = await readBoundedText(request);
    if (text === null) return new Response(null, { status: 400, headers: visitCors });
    if (text === tooLarge) return new Response(null, { status: 413, headers: visitCors });
    try {
      const body = JSON.parse(text);
      const keys = ["path", "referrerHost", "utmSource", "utmMedium", "utmCampaign"];
      if (!body || typeof body !== "object" || Object.keys(body).length !== keys.length || !keys.every((key) => typeof body[key] === "string")) return new Response(null, { status: 400, headers: visitCors });
      const counted = await ctx.runMutation(internal.visits.record, {
        path: body.path, referrerHost: body.referrerHost, utmSource: body.utmSource, utmMedium: body.utmMedium, utmCampaign: body.utmCampaign,
      });
      return new Response(JSON.stringify({ counted }), { headers: { ...visitCors, "content-type": "application/json" } });
    } catch {
      return new Response(null, { status: 400, headers: visitCors });
    }
  }),
});

type PublicOutcome = {
  id: string;
  title: string;
  summary: string;
  prompt: string;
  primary_attribution: unknown;
  secondary_attributions: unknown[];
  models: unknown[];
  use_count: number;
  like_count: number;
};

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "GET,POST,OPTIONS",
};

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" } });
}

http.route({ path: "/api/outcomes", method: "OPTIONS", handler: httpAction(async () => new Response(null, { status: 204, headers: cors })) });
http.route({
  path: "/api/outcomes",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const url = new URL(request.url);
    const id = url.searchParams.get("id");
    const entries = await ctx.runQuery(api.outcomes.listPublic, {}) as PublicOutcome[];
    if (id) return json({ outcome: entries.find((entry) => entry.id === id) ?? null }, entries.some((entry) => entry.id === id) ? 200 : 404);
    const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const limit = Math.min(Math.max(Number.parseInt(url.searchParams.get("limit") ?? "1000", 10) || 1000, 1), 1000);
    const terms = [...new Set(query.match(/[a-z0-9]+/g) ?? [])];
    const ranked = entries.map((entry) => {
      if (!terms.length) return { entry, score: 0 };
      const title = entry.title.toLowerCase();
      const summary = entry.summary.toLowerCase();
      const prompt = entry.prompt.toLowerCase();
      const context = JSON.stringify([entry.primary_attribution, entry.secondary_attributions, entry.models]).toLowerCase();
      const score = terms.reduce((total, term) => total + (title.includes(term) ? 10 : 0) + (summary.includes(term) ? 5 : 0) + (context.includes(term) ? 3 : 0) + (prompt.includes(term) ? 1 : 0), 0);
      return { entry, score };
    }).filter(({ score }) => !terms.length || score > 0)
      .sort((left, right) => right.score - left.score || right.entry.use_count - left.entry.use_count || right.entry.like_count - left.entry.like_count);
    return json({ outcomes: ranked.slice(0, limit).map(({ entry }) => entry) });
  }),
});

http.route({ path: "/api/outcomes/register", method: "OPTIONS", handler: httpAction(async () => new Response(null, { status: 204, headers: cors })) });
http.route({
  path: "/api/outcomes/register",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    if (Number(request.headers.get("content-length") ?? 0) > 4096) return json({ error: "Request is too large" }, 413);
    try {
      const body = await request.json() as { source?: unknown };
      if (typeof body.source !== "string") return json({ error: "A source is required" }, 400);
      return json(await ctx.runAction(internal.sourceRegistration.register, { source: body.source }));
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  }),
});

http.route({ path: "/api/outcomes/use", method: "OPTIONS", handler: httpAction(async () => new Response(null, { status: 204, headers: cors })) });
http.route({
  path: "/api/outcomes/use",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    try {
      const body = await request.json() as { outcomeId?: unknown; visitorHash?: unknown; source?: unknown; ci?: unknown };
      if (typeof body.outcomeId !== "string" || typeof body.visitorHash !== "string" || !["web", "cli"].includes(String(body.source))) return json({ error: "Invalid usage event" }, 400);
      const counted = await ctx.runMutation(api.usage.record, { outcomeId: body.outcomeId as Id<"outcomes">, visitorHash: body.visitorHash, source: body.source as "web" | "cli", ci: body.ci === true });
      return json({ counted });
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  }),
});

// Paid recipes: the thanks page claims a key for a paid Checkout Session; `possible fetch` previews,
// unlocks and downloads. Stripe is read with a restricted read-only key (env STRIPE_RESTRICTED_KEY).
const claimCors = {
  "access-control-allow-origin": "https://possible.sh",
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "POST,OPTIONS",
  "cache-control": "no-store",
  "vary": "Origin",
};
const claimJson = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { ...claimCors, "content-type": "application/json" } });
const refusal: Record<string, [number, string]> = {
  not_found: [404, "That checkout session was not found"],
  unpaid: [402, "That checkout session is not paid"],
  refunded: [403, "That payment was refunded"],
  no_link: [403, "That payment is not for a recipe on sale"],
  unavailable: [503, "Payment check is unavailable; try again shortly"],
};
// Convex passes the client address in x-forwarded-for; only its hash is stored, for the claim limit.
// The last entry is the one the platform appended; earlier entries can be set by the caller.
function clientAddress(request: Request) {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  return forwarded || request.headers.get("x-real-ip")?.trim() || "";
}
function bearerKey(request: Request) {
  const match = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "");
  return match && RECIPE_KEY.test(match[1]!) ? match[1]! : null;
}

http.route({ path: "/api/keys/claim", method: "OPTIONS", handler: httpAction(async () => new Response(null, { status: 204, headers: claimCors })) });
http.route({
  path: "/api/keys/claim",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const text = await readBoundedText(request);
    if (text === tooLarge) return claimJson({ error: "Request is too large" }, 413);
    let sessionId: unknown;
    try { sessionId = JSON.parse(text ?? "").sessionId; } catch { /* handled below */ }
    if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) return claimJson({ error: "A checkout session id is required" }, 400);
    const address = clientAddress(request);
    const buckets = [{ bucket: `session:${sessionId}`, limit: 5 }, ...(address ? [{ bucket: `ip:${await sha256Hex(`possible-claim:${address}`)}`, limit: 10 }] : [])];
    if (!await ctx.runMutation(internal.paidRecipes.takeClaim, { buckets })) return claimJson({ error: "Too many claims; try again in an hour" }, 429);
    const stripeKey = process.env.STRIPE_RESTRICTED_KEY;
    if (!stripeKey) return claimJson({ error: "Recipe keys are not available yet" }, 503);
    const checked = await checkSession(sessionId, stripeKey);
    if (!checked.ok) { const [status, error] = refusal[checked.reason]!; return claimJson({ error }, status); }
    const recipe = await ctx.runQuery(internal.paidRecipes.recipeByLink, { paymentLinkUrl: checked.paymentLinkUrl });
    if (!recipe) return claimJson({ error: refusal.no_link![1] }, 403);
    const key = randomToken("psk_");
    await ctx.runMutation(internal.paidRecipes.storeKey, { keyHash: await sha256Hex(key), recipeId: recipe.recipeId, sessionId });
    return claimJson({ key, recipeId: recipe.recipeId, command: `possible fetch ${recipe.recipeId} --key ${key}` });
  }),
});

// `possible unlock <key>` asks which recipe a key opens, so it can be saved under that id.
http.route({
  path: "/api/keys/recipe",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const key = bearerKey(request);
    const row = key ? await ctx.runQuery(internal.paidRecipes.keyByHash, { keyHash: await sha256Hex(key) }) : null;
    if (!row) return json({ error: "That key is not valid" }, 401);
    if (row.access === "revoked") return json({ error: refusal.refunded![1] }, 403);
    return json({ recipeId: row.recipeId });
  }),
});

http.route({
  pathPrefix: "/api/recipes/",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const url = new URL(request.url);
    const parts = url.pathname.slice("/api/recipes/".length).split("/");
    // A download ticket: valid for ten minutes. It streams the zip itself, so no lasting storage URL
    // is handed out (Convex storage URLs do not expire); uploads are capped to fit one response.
    if (parts.length === 2 && parts[0] === "files") {
      const storageId = /^[A-Za-z0-9_-]{43}$/.test(parts[1]!) ? await ctx.runQuery(internal.paidRecipes.ticket, { ticketHash: await sha256Hex(parts[1]!) }) : null;
      const blob = storageId ? await ctx.storage.get(storageId) : null;
      if (!blob) return json({ error: "That download link has expired; run possible fetch again" }, 410);
      return new Response(blob, { status: 200, headers: { "content-type": "application/zip", "cache-control": "no-store" } });
    }
    const recipeId = parts[0] ?? "";
    if (!RECIPE_ID.test(recipeId) || parts.length > 2 || (parts.length === 2 && parts[1] !== "download")) return json({ error: "Not found" }, 404);
    const recipe = await ctx.runQuery(internal.paidRecipes.recipe, { recipeId });
    if (!recipe) return json({ error: "No paid recipe has that id" }, 404);
    const onSale = recipe.paymentLinkUrl !== "";
    if (parts.length === 1) {
      return json({ recipe: { id: recipe.recipeId, kind: recipe.kind, manifest: recipe.manifest, guideSummary: recipe.guideSummary, onSale, link: onSale ? recipe.paymentLinkUrl : null } });
    }
    // An empty link stops new sales and new claims only; a key already paid for keeps downloading.
    const key = bearerKey(request);
    const row = key ? await ctx.runQuery(internal.paidRecipes.keyByHash, { keyHash: await sha256Hex(key) }) : null;
    if (!row || row.recipeId !== recipeId) return json({ error: "That key is not valid for this recipe", code: "bad_key" }, 401);
    if (row.access === "revoked") return json({ error: refusal.refunded![1], code: "refunded" }, 403);
    if (Date.now() - row.checkedAt >= CHECK_TTL_MS) {
      const stripeKey = process.env.STRIPE_RESTRICTED_KEY;
      if (!stripeKey) return json({ error: refusal.unavailable![1], code: "unavailable" }, 503);
      const checked = await checkSession(row.sessionId, stripeKey);
      if (!checked.ok && checked.reason === "unavailable") return json({ error: refusal.unavailable![1], code: "unavailable" }, 503);
      // The link was matched at claim time. Here only payment state matters; a refund is final.
      if (!checked.ok) {
        if (checked.reason === "refunded") await ctx.runMutation(internal.paidRecipes.markChecked, { keyId: row._id, access: "revoked" });
        return json({ error: refusal[checked.reason]![1], code: checked.reason === "refunded" ? "refunded" : "unpaid" }, 403);
      }
      await ctx.runMutation(internal.paidRecipes.markChecked, { keyId: row._id, access: "paid" });
    }
    const ticket = randomToken();
    const expiresAt = Date.now() + TICKET_TTL_MS;
    await ctx.runMutation(internal.paidRecipes.createTicket, { ticketHash: await sha256Hex(ticket), storageId: recipe.zipStorageId, expiresAt });
    return json({ url: `${url.origin}/api/recipes/files/${ticket}`, sha256: recipe.zipSha256, bytes: recipe.zipBytes, expiresAt });
  }),
});

export default http;
