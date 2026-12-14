import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { PAYMENT_LINK, RECIPE_ID, sha256Hex } from "./recipeAccess";

// Paid recipe delivery for `possible fetch`. Everything here is internal: the HTTP routes in http.ts
// and scripts/upload-recipe.mjs (run with a deploy key) are the only callers.

const HOUR = 60 * 60 * 1000;
const sha256Pattern = /^[0-9a-f]{64}$/;
// The download ticket returns the zip in one HTTP action response, which Convex caps at 20 MB.
export const MAX_ZIP_BYTES = 19 * 1024 * 1024;

export const recipe = internalQuery({
  args: { recipeId: v.string() },
  handler: async (ctx, { recipeId }) => ctx.db.query("paidRecipes").withIndex("by_recipe", (q) => q.eq("recipeId", recipeId)).unique(),
});

// Only a recipe with a link is sellable; "" never matches a Stripe session's link.
export const recipeByLink = internalQuery({
  args: { paymentLinkUrl: v.string() },
  handler: async (ctx, { paymentLinkUrl }) => {
    if (!paymentLinkUrl) return null;
    return ctx.db.query("paidRecipes").withIndex("by_link", (q) => q.eq("paymentLinkUrl", paymentLinkUrl)).first();
  },
});

// Fixed one-hour windows per bucket. The claim is allowed only if every bucket stays within its
// limit; a refused claim writes nothing, so it neither spends another bucket nor adds rows.
// Stale rows are swept a few at a time.
export const takeClaim = internalMutation({
  args: { buckets: v.array(v.object({ bucket: v.string(), limit: v.number() })) },
  handler: async (ctx, { buckets }) => {
    const now = Date.now();
    for (const stale of await ctx.db.query("keyClaimLimits").withIndex("by_window", (q) => q.lt("windowStart", now - HOUR)).take(20)) await ctx.db.delete(stale._id);
    const counted = [];
    for (const { bucket, limit } of buckets) {
      const row = await ctx.db.query("keyClaimLimits").withIndex("by_bucket", (q) => q.eq("bucket", bucket)).unique();
      const fresh = !row || row.windowStart <= now - HOUR;
      const count = fresh ? 1 : row.count + 1;
      if (count > limit) return false;
      counted.push({ bucket, row, fresh, count });
    }
    for (const { bucket, row, fresh, count } of counted) {
      if (!row) await ctx.db.insert("keyClaimLimits", { bucket, windowStart: now, count });
      else await ctx.db.patch(row._id, fresh ? { windowStart: now, count } : { count });
    }
    return true;
  },
});

// One key per session: a repeat claim replaces the stored hash, so the old key stops working.
export const storeKey = internalMutation({
  args: { keyHash: v.string(), recipeId: v.string(), sessionId: v.string() },
  handler: async (ctx, { keyHash, recipeId, sessionId }) => {
    if (!sha256Pattern.test(keyHash)) throw new Error("Invalid key hash");
    const now = Date.now();
    const existing = await ctx.db.query("recipeKeys").withIndex("by_session", (q) => q.eq("sessionId", sessionId)).unique();
    const row = { keyHash, recipeId, sessionId, createdAt: now, checkedAt: now, access: "paid" as const };
    if (existing) await ctx.db.replace(existing._id, row);
    else await ctx.db.insert("recipeKeys", row);
    return existing ? "rotated" : "issued";
  },
});

export const keyByHash = internalQuery({
  args: { keyHash: v.string() },
  handler: async (ctx, { keyHash }) => ctx.db.query("recipeKeys").withIndex("by_hash", (q) => q.eq("keyHash", keyHash)).unique(),
});

export const markChecked = internalMutation({
  args: { keyId: v.id("recipeKeys"), access: v.union(v.literal("paid"), v.literal("revoked")) },
  handler: async (ctx, { keyId, access }) => {
    const row = await ctx.db.get(keyId);
    if (row && row.access !== "revoked") await ctx.db.patch(keyId, { access, checkedAt: Date.now() });
  },
});

export const createTicket = internalMutation({
  args: { ticketHash: v.string(), storageId: v.id("_storage"), expiresAt: v.number() },
  handler: async (ctx, args) => {
    for (const expired of await ctx.db.query("recipeDownloadTickets").withIndex("by_expiry", (q) => q.lt("expiresAt", Date.now())).take(20)) await ctx.db.delete(expired._id);
    await ctx.db.insert("recipeDownloadTickets", args);
  },
});

export const ticket = internalQuery({
  args: { ticketHash: v.string() },
  handler: async (ctx, { ticketHash }) => {
    const row = await ctx.db.query("recipeDownloadTickets").withIndex("by_ticket", (q) => q.eq("ticketHash", ticketHash)).unique();
    return row && row.expiresAt > Date.now() ? row.storageId : null;
  },
});

// Upload, step 1: a one-time Convex storage upload URL for the zip.
export const startUpload = internalMutation({ args: {}, handler: async (ctx) => ctx.storage.generateUploadUrl() });

const uploadArgs = {
  recipeId: v.string(),
  kind: v.literal("series"),
  paymentLinkUrl: v.string(),
  manifest: v.string(),
  guideSummary: v.string(),
  storageId: v.id("_storage"),
  sha256: v.string(),
};

// Upload, step 2: recompute the stored zip's sha256 here, so the recorded hash is the stored bytes'.
export const recordUpload = internalAction({
  args: uploadArgs,
  handler: async (ctx, args): Promise<{ recipeId: string; sha256: string; bytes: number; onSale: boolean }> => {
    const blob = await ctx.storage.get(args.storageId);
    if (!blob) throw new Error("The uploaded zip was not found in storage");
    if (blob.size > MAX_ZIP_BYTES) {
      await ctx.storage.delete(args.storageId);
      throw new Error(`The zip is over ${MAX_ZIP_BYTES} bytes, too large to download in one response; nothing was recorded`);
    }
    const actual = await sha256Hex(await blob.arrayBuffer());
    if (actual !== args.sha256) {
      await ctx.storage.delete(args.storageId);
      throw new Error("The stored zip does not match the local sha256; nothing was recorded");
    }
    try {
      await ctx.runMutation(internal.paidRecipes.saveRecipe, { ...args, bytes: blob.size });
    } catch (error) {
      // A refused record (bad id, link or preview) leaves no orphaned zip behind.
      await ctx.storage.delete(args.storageId);
      throw error;
    }
    return { recipeId: args.recipeId, sha256: actual, bytes: blob.size, onSale: args.paymentLinkUrl !== "" };
  },
});

export const saveRecipe = internalMutation({
  args: { ...uploadArgs, bytes: v.number() },
  handler: async (ctx, args) => {
    if (!RECIPE_ID.test(args.recipeId)) throw new Error("Recipe id must be lowercase and hyphenated");
    if (args.paymentLinkUrl !== "" && !PAYMENT_LINK.test(args.paymentLinkUrl)) throw new Error("Payment link must be empty or a https://buy.stripe.com/ link");
    if (!sha256Pattern.test(args.sha256)) throw new Error("Invalid sha256");
    if (!args.manifest.trim() || args.manifest.length > 20_000 || args.guideSummary.length > 4_000) throw new Error("MANIFEST.md is required; the preview is too long");
    if (args.paymentLinkUrl) {
      const other = await ctx.db.query("paidRecipes").withIndex("by_link", (q) => q.eq("paymentLinkUrl", args.paymentLinkUrl)).first();
      if (other && other.recipeId !== args.recipeId) throw new Error("That payment link already belongs to another recipe");
    }
    const row = {
      recipeId: args.recipeId, kind: args.kind, paymentLinkUrl: args.paymentLinkUrl, manifest: args.manifest, guideSummary: args.guideSummary,
      zipStorageId: args.storageId, zipSha256: args.sha256, zipBytes: args.bytes, updatedAt: Date.now(),
    };
    const existing = await ctx.db.query("paidRecipes").withIndex("by_recipe", (q) => q.eq("recipeId", args.recipeId)).unique();
    if (existing) {
      await ctx.db.replace(existing._id, row);
      if (existing.zipStorageId !== args.storageId) await ctx.storage.delete(existing.zipStorageId);
    } else {
      await ctx.db.insert("paidRecipes", row);
    }
  },
});
