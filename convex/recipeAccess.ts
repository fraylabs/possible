// Plain helpers for paid recipe keys: key and hash formats, and the read-only Stripe session check.
// No Convex functions live here.

export const RECIPE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;
export const RECIPE_KEY = /^psk_[A-Za-z0-9_-]{43}$/;
export const SESSION_ID = /^cs_(?:test|live)_[A-Za-z0-9]{8,250}$/;
export const PAYMENT_LINK = /^https:\/\/buy\.stripe\.com\/[A-Za-z0-9_]+$/;
export const CHECK_TTL_MS = 60 * 60 * 1000;
export const TICKET_TTL_MS = 10 * 60 * 1000;

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function randomToken(prefix = "") {
  return `${prefix}${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;
}

export async function sha256Hex(value: string | ArrayBuffer) {
  const data = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type SessionCheck =
  | { ok: true; paymentLinkUrl: string }
  | { ok: false; reason: "not_found" | "unpaid" | "refunded" | "no_link" | "unavailable" };

// Reads one Checkout Session with a restricted, read-only key. Paid means complete and paid, made from
// a Payment Link, and not fully refunded. Stripe being unreachable is "unavailable", never a pass.
export async function checkSession(sessionId: string, apiKey: string): Promise<SessionCheck> {
  const url = `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=payment_link&expand[]=payment_intent.latest_charge`;
  let response: Response;
  try {
    response = await fetch(url, { headers: { authorization: `Bearer ${apiKey}` } });
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (response.status === 404) return { ok: false, reason: "not_found" };
  if (!response.ok) return { ok: false, reason: "unavailable" };
  let session: any;
  try { session = await response.json(); } catch { return { ok: false, reason: "unavailable" }; }
  if (session?.status !== "complete" || session?.payment_status !== "paid") return { ok: false, reason: "unpaid" };
  const charge = session.payment_intent?.latest_charge;
  if (charge && typeof charge === "object" && charge.refunded === true) return { ok: false, reason: "refunded" };
  const link = session.payment_link && typeof session.payment_link === "object" ? session.payment_link.url : undefined;
  if (typeof link !== "string" || !link) return { ok: false, reason: "no_link" };
  return { ok: true, paymentLinkUrl: link };
}
