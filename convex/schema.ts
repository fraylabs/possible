import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  ...authTables,
  pageVisits: defineTable({
    date: v.string(), path: v.string(), referrerHost: v.string(),
    utmSource: v.string(), utmMedium: v.string(), utmCampaign: v.string(), count: v.number(),
  }).index("by_bucket", ["date", "path", "referrerHost", "utmSource", "utmMedium", "utmCampaign"]),
  pageVisitBudgets: defineTable({
    date: v.string(), minute: v.number(), minuteCount: v.number(), count: v.number(), buckets: v.number(),
  }).index("by_date", ["date"]),
  outcomeSources: defineTable({
    sourceType: v.union(v.literal("github"), v.literal("well-known")),
    locator: v.string(),
    installUrl: v.string(),
    publisherName: v.string(),
    currentRevision: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_type_locator", ["sourceType", "locator"]),
  outcomes: defineTable({
    sourceId: v.id("outcomeSources"),
    slug: v.string(),
    currentSnapshotId: v.optional(v.id("outcomeSnapshots")),
    status: v.union(v.literal("published"), v.literal("hidden")),
    publicationKind: v.union(v.literal("official"), v.literal("community")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_source_slug", ["sourceId", "slug"])
    .index("by_status", ["status"])
    .index("by_status_created", ["status", "createdAt"]),
  outcomeSnapshots: defineTable({
    outcomeId: v.id("outcomes"),
    sourceRevision: v.string(),
    contentHash: v.string(),
    manifest: v.any(),
    aboutMarkdown: v.string(),
    prompt: v.string(),
    title: v.string(),
    summary: v.string(),
    requirements: v.array(v.string()),
    models: v.array(v.any()),
    products: v.array(v.string()),
    skills: v.array(v.any()),
    primary: v.optional(v.any()),
    secondary: v.array(v.any()),
    preview: v.optional(v.any()),
    inputs: v.array(v.any()),
    artifacts: v.array(v.any()),
    resultMediaUrl: v.optional(v.string()),
    posterUrl: v.optional(v.string()),
    manifestUrl: v.string(),
    aboutUrl: v.string(),
    promptUrl: v.string(),
    createdAt: v.number(),
  })
    .index("by_outcome_hash", ["outcomeId", "contentHash"])
    .index("by_outcome_created", ["outcomeId", "createdAt"]),
  outcomeUses: defineTable({
    outcomeId: v.id("outcomes"),
    visitorHash: v.string(),
    day: v.string(),
    source: v.union(v.literal("web"), v.literal("cli")),
    createdAt: v.number(),
  })
    .index("by_outcome", ["outcomeId"])
    .index("by_outcome_visitor_day", ["outcomeId", "visitorHash", "day"])
    .index("by_visitor_day", ["visitorHash", "day"]),
  outcomeLikes: defineTable({
    outcomeId: v.id("outcomes"),
    userId: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_outcome", ["outcomeId"])
    .index("by_user", ["userId"])
    .index("by_user_outcome", ["userId", "outcomeId"]),
  outcomeBookmarks: defineTable({
    outcomeId: v.id("outcomes"),
    userId: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_user_outcome", ["userId", "outcomeId"]),
  // Paid recipes delivered by `possible fetch <id>`. paymentLinkUrl mirrors the recipe's entry in
  // apps/web/src/payment-links.json; an empty link means not on sale: new claims refuse it, and keys already paid for keep downloading.
  paidRecipes: defineTable({
    recipeId: v.string(),
    kind: v.literal("series"),
    paymentLinkUrl: v.string(),
    manifest: v.string(),
    guideSummary: v.string(),
    zipStorageId: v.id("_storage"),
    zipSha256: v.string(),
    zipBytes: v.number(),
    updatedAt: v.number(),
  })
    .index("by_recipe", ["recipeId"])
    .index("by_link", ["paymentLinkUrl"]),
  // One key per paid Checkout Session. Only the key's sha256 is stored; claiming again replaces it.
  recipeKeys: defineTable({
    keyHash: v.string(),
    recipeId: v.string(),
    sessionId: v.string(),
    createdAt: v.number(),
    checkedAt: v.number(),
    access: v.union(v.literal("paid"), v.literal("revoked")),
  })
    .index("by_hash", ["keyHash"])
    .index("by_session", ["sessionId"]),
  keyClaimLimits: defineTable({ bucket: v.string(), windowStart: v.number(), count: v.number() })
    .index("by_bucket", ["bucket"])
    .index("by_window", ["windowStart"]),
  recipeDownloadTickets: defineTable({ ticketHash: v.string(), storageId: v.id("_storage"), expiresAt: v.number() })
    .index("by_ticket", ["ticketHash"])
    .index("by_expiry", ["expiresAt"]),
});
