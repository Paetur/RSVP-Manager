// Generated Studio entrypoint for RSVP Manager 0.21.0.
// Paste the COMPLETE file into index.ts for guest-gateway.
// Set the function JWT verification toggle to OFF; this handler validates requests itself.
// Source hashes and version are recorded in manifest.json. Do not edit generated files.

// Source: supabase/functions/_shared/site-origin.ts
// Server configuration only: exact origins, no wildcard or request-derived redirects.
export function siteOrigin(value: unknown) {
  if (typeof value !== "string" || !value.trim())
    throw new Error(
      "RSVP_SITE_ORIGIN must be configured for this installation",
    );
  const url = new URL(value);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.origin === "null"
  )
    throw new Error(
      "RSVP_SITE_ORIGIN must be an exact HTTP(S) origin without a path",
    );
  return url.origin;
}
// The allowed origin remains exact; the configured base URL scopes trusted email redirects.
export function siteURL(value: unknown, origin: string) {
  const raw = value === undefined ? origin + "/" : value;
  if (
    typeof raw !== "string" ||
    !raw.trim() ||
    raw.includes("\\") ||
    /%2f|%5c|%2e/i.test(raw) ||
    /\/\.{1,2}(?:\/|$)/.test(raw)
  )
    throw new Error("RSVP_SITE_URL must be an absolute installation base URL");
  const url = new URL(raw);
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /%2f|%5c|%2e/i.test(url.pathname) ||
    url.pathname.includes("//")
  )
    throw new Error(
      "RSVP_SITE_URL must be a website base URL on RSVP_SITE_ORIGIN, without credentials, query or fragment",
    );
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url.href;
}
export function corsHeaders(origin: string) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers":
      "authorization, apikey, content-type, x-client-info",
    "Vary": "Origin",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
}

// Source: supabase/functions/_shared/request-body.ts
// Enforce byte limits while reading, even without Content-Length.
export async function readLimitedBody(request: Request | Response, maxBytes: number) {
  if (Number(request.headers.get('content-length')) > maxBytes) throw new RangeError('Request too large');
  if (!request.body) return '';

  const reader=request.body.getReader(), decoder = new TextDecoder();

  let size=0, text='';
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done)
        break;

      size+=value.byteLength;
      if (size>maxBytes) {
        await reader.cancel();
        throw new RangeError('Request too large');
      }
      text+=decoder.decode(value,{stream:true});
    }
    return text+decoder.decode();
  } finally { reader.releaseLock(); }
}

// Source: supabase/functions/guest-gateway/index.ts
// RSVP guest gateway — prevents direct PostgREST bypass and enforces atomic rate limits.
// Keep the hosted default; local/self-hosted installations set their exact frontend origin.
const allowedOrigin = siteOrigin(Deno.env.get("RSVP_SITE_ORIGIN"));
const sessionFood = new Set([
  "set_session_food_interest", "set_session_food_group", "set_session_food_claim", "confirm_session_food"
]);
const allowed = new Set([
  ...sessionFood, "save_accommodation", "submit_guest_review",
  "set_household_food_interest", "add_household_guest", "set_household_food_group", "get_invitation_v2", "get_household_food", "set_household_food_claim",
  "confirm_household_food", "submit_household_rsvp", "submit_household_response", "acknowledge_household_visit"
]);
const codePattern = /^[A-HJ-NP-Z2-9]{8}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cors = corsHeaders(allowedOrigin);
function reply(status: number, payload: unknown) {
  return new Response(JSON.stringify(payload), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } });
}
async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map(v => v.toString(16).padStart(2, "0")).join("");
}
function accommodationValid(input: unknown): boolean {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const values = input as Record<string, unknown>;
  const {interest, expected_revision, people, arrival, departure, notes} = values;
  if (expected_revision !== null && (typeof expected_revision !== "string" || !uuidPattern.test(expected_revision))) return false;
  if (interest === "no" || interest === "maybe") return Object.keys(values).length === 2;
  const validDate = (value: unknown): value is string | null | undefined => {
    if (value == null) return true;
    if (typeof value !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith("0000")) return false;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  return interest === "yes"
    && Object.keys(values).every(key => ["interest", "expected_revision", "people", "arrival", "departure", "notes"].includes(key))
    && typeof people === "number" && Number.isInteger(people) && people >= 1 && people <= 100
    && validDate(arrival) && validDate(departure) && (!arrival || !departure || arrival < departure)
    && (notes == null || (typeof notes === "string" && notes.length <= 1000));
}
function requestValid(action: string, args: Record<string, unknown>): boolean {
  if (sessionFood.has(action)) {
    const {p_session_id, ...foodArgs} = args;
    if (typeof p_session_id !== "string" || !uuidPattern.test(p_session_id)) return false;
    if (action === "confirm_session_food" && !Array.isArray(foodArgs.p_expected_claims)) return false;
    return requestValid(action.replace("_session_food", "_household_food"), foodArgs);
  }
  const keys = Object.keys(args).sort().join(",");
  if (action === "submit_guest_review") {
    const { p_accommodation, ...rest } = args;
    if (!Array.isArray(p_accommodation) || !p_accommodation.length || p_accommodation.length > 100) return false;
    const seen = new Set<string>();
    for (const item of p_accommodation) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return false;
      const { venue_id, ...values } = item;
      if (typeof venue_id !== "string" || !uuidPattern.test(venue_id)
        || seen.has(venue_id.toLowerCase()) || !accommodationValid(values)) return false;
      seen.add(venue_id.toLowerCase());
    }
    if (keys === "p_accommodation,p_code") return true;
    return Array.isArray(rest.p_responses) && rest.p_responses.length > 0
      && requestValid("p_food_interest" in rest ? "submit_household_response" : "submit_household_rsvp", rest);
  }
  if (action === "save_accommodation") return keys === "p_code,p_values,p_venue_id"
    && typeof args.p_venue_id === "string" && uuidPattern.test(args.p_venue_id) && accommodationValid(args.p_values);
  if (action === "set_household_food_interest") return keys === "p_code,p_expected_interest,p_interest" && typeof args.p_interest === "boolean" && (args.p_expected_interest === null || typeof args.p_expected_interest === "boolean");
  if (action === "add_household_guest") return keys === "p_code,p_first_name,p_guest_id,p_is_child,p_last_name"
    && typeof args.p_guest_id === "string" && uuidPattern.test(args.p_guest_id)
    && typeof args.p_first_name === "string" && args.p_first_name.trim().length > 0 && args.p_first_name.length <= 120
    && typeof args.p_last_name === "string" && args.p_last_name.length <= 120 && typeof args.p_is_child === "boolean";
  if (action === "set_household_food_group") return keys === "p_code,p_group_id,p_quantity"
    && typeof args.p_group_id === "string" && uuidPattern.test(args.p_group_id) && (args.p_quantity === 0 || args.p_quantity === 1);
  if (action === "get_invitation_v2") return keys === "p_code" || (keys === "p_code,p_visit_session_id" && typeof args.p_visit_session_id === "string" && uuidPattern.test(args.p_visit_session_id));
  if (action === "get_household_food") return keys === "p_code";
  if (action === "acknowledge_household_visit") return keys === "p_code,p_receipt_id,p_session_id"
    && typeof args.p_receipt_id === "string" && uuidPattern.test(args.p_receipt_id)
    && typeof args.p_session_id === "string" && uuidPattern.test(args.p_session_id);
  if (action === "confirm_household_food") return keys === "p_code" || (keys === "p_code,p_expected_claims" && Array.isArray(args.p_expected_claims) && args.p_expected_claims.length > 0 && args.p_expected_claims.length <= 100 && args.p_expected_claims.every((c: unknown) => {if(!c || typeof c !== "object" || Array.isArray(c))return false;const row=c as Record<string,unknown>;return Object.keys(row).sort().join(",")==="food_item_id,quantity" && typeof row.food_item_id==="string" && uuidPattern.test(row.food_item_id) && Number.isInteger(row.quantity) && (row.quantity as number)>0 && (row.quantity as number)<=1000;}));
  if (action === "set_household_food_claim") {
    return (keys === "p_code,p_food_item_id,p_notes,p_quantity" || keys === "p_code,p_food_item_id,p_quantity")
      && typeof args.p_food_item_id === "string" && uuidPattern.test(args.p_food_item_id)
      && Number.isInteger(args.p_quantity) && (args.p_quantity as number) >= 0 && (args.p_quantity as number) <= 1000
      && (args.p_notes == null || (typeof args.p_notes === "string" && args.p_notes.length <= 500));
  }
  if (action === "submit_household_rsvp" || action === "submit_household_response") {
    const combined = action === "submit_household_response";
    const validKeys = combined
      ? keys === "p_code,p_comment,p_food_interest,p_request_id,p_responses" && typeof args.p_food_interest === "boolean"
      : keys === "p_code,p_request_id,p_responses" || keys === "p_code,p_comment,p_request_id,p_responses";
    return validKeys
      && (args.p_comment == null || (typeof args.p_comment === "string" && args.p_comment.length <= 2000))
      && typeof args.p_request_id === "string" && uuidPattern.test(args.p_request_id)
      && Array.isArray(args.p_responses) && args.p_responses.length <= 100 && (!combined || args.p_responses.length > 0)
      && args.p_responses.every((x: unknown) => {
        if (!x || typeof x !== "object" || Array.isArray(x)) return false;
        const r = x as Record<string, unknown>;
        return Object.keys(r).sort().join(",") === "guest_id,session_id,status"
          && typeof r.guest_id === "string" && uuidPattern.test(r.guest_id)
          && typeof r.session_id === "string" && uuidPattern.test(r.session_id)
          && (r.status === "attending" || r.status === "declined");
      });
  }
  return false;
}
function speculativeRequest(req: Request) {
  const purpose = ["purpose", "sec-purpose", "x-purpose"].map(name => req.headers.get(name) || "").join(" ");
  return /prefetch|prerender|preview/i.test(purpose) || /bot\b|crawler|spider|facebookexternalhit|meta-externalagent|slackbot|discordbot|telegrambot|whatsapp|skypeuripreview|linkedinbot|twitterbot/i.test(req.headers.get("user-agent") || "");
}
function anonymousApiToken(token: string) {
  if (!token || token.startsWith("sb_publishable_")) return true;
  // Compare legacy public API keys exactly. User JWT claims are never trusted
  // without Auth verification, including for the optional analytics exclusion.
  return token === Deno.env.get("SUPABASE_ANON_KEY");
}
Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  if (origin && origin !== allowedOrigin) return reply(403, { error: "Origin not allowed" });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed" });
  const len = Number(req.headers.get("content-length") || "0");
  if (len > 20000) return reply(413, { error: "Request too large" });
  try {
    const textBody = await readLimitedBody(req, 20000);

    let input;
    try {
      input = JSON.parse(textBody);
    } catch {
      return reply(400, { error: "Invalid request" });
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) return reply(400, { error: "Invalid request" });
    const { action, args } = input as { action?: string; args?: unknown };
    if (typeof action !== "string" || !allowed.has(action) || !args || typeof args !== "object" || Array.isArray(args)) return reply(400, { error: "Invalid action" });
    const params = args as Record<string, unknown>;
    if (typeof params.p_code !== "string" || !codePattern.test(params.p_code) || !requestValid(action, params)) return reply(400, { error: "Invalid request parameters" });
    if (action === "acknowledge_household_visit" && textBody.length > 512) return reply(413, { error: "Request too large" });
    // The gateway controls this header on the hosted edge. Use the final forwarded value,
    // which corresponds to the closest proxy; per-code and global limits backstop IP changes.
    const forwarded = req.headers.get("x-forwarded-for")?.split(",").map(x => x.trim()).filter(Boolean);
    const source = req.headers.get("x-real-ip") || forwarded?.[forwarded.length - 1] || req.headers.get("cf-connecting-ip") || "unknown";
    const ipHash = await sha256(source);
    const url = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
      Object.values(JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"))[0];
    if (!url || typeof serviceKey !== "string" || !serviceKey) return reply(503, { error: "Gateway not configured" });
    const headers = { "apikey": serviceKey, "Authorization": "Bearer " + serviceKey, "Content-Type": "application/json" };
    async function invoke(name: string, arguments_: Record<string, unknown>) {
      return fetch(url + "/rest/v1/rpc/" + name, {
        method: "POST", headers, body: JSON.stringify(arguments_), signal: AbortSignal.timeout(10000)
      });
    }
    const limited = await invoke("guest_gateway_allow_request", { p_ip_hash: ipHash, p_code: params.p_code, p_action: action });
    if (!limited.ok) return reply(503, { error: "Request validation unavailable" });
    if (await limited.json() !== true) return reply(429, { error: "Too many requests. Try again in a minute." });
    async function visitsAllowed() {
      if (speculativeRequest(req)) return false;
      const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      if (anonymousApiToken(token)) return true;
      // Optional administrator identity suppresses analytics only. A stale or
      // unverifiable session must never prevent the public invitation loading.
      try {
        const userHeaders = { ...headers, "Authorization": "Bearer " + token };
        const user = await fetch(url + "/auth/v1/user", { headers: userHeaders, signal: AbortSignal.timeout(5000) });
        if (!user.ok || typeof (await user.json())?.id !== "string") return false;
        const admin = await fetch(url + "/rest/v1/rpc/is_admin", { method: "POST", headers: userHeaders, body: "{}", signal: AbortSignal.timeout(5000) });
        return admin.ok && await admin.json() === false;
      } catch { return false; }
    }
    if (action === "acknowledge_household_visit" && !await visitsAllowed()) return reply(200, false);
    const result = await invoke(action === "get_invitation_v2" ? "get_invitation_logged" : action, action === "get_invitation_v2" ? { p_code: params.p_code } : params);
    if (!result.ok) {
      // Do not expose internal PostgreSQL errors to unauthenticated clients.
      if (result.status === 400 && ["save_accommodation", "submit_guest_review", "submit_household_rsvp", "submit_household_response"].includes(action)) {
        const failure = await result.json().catch(() => null);
        if (failure?.code === "P0001" && failure.message === "This record changed since you opened it. Refresh to review the latest version.")
          return reply(409, { error: "This record changed since you opened it. Refresh to review the latest version." });
        if (failure?.code === "P0001" && failure.message === "An accommodation answer is required. Refresh your invitation and try again.")
          return reply(409, { error: failure.message });
        if (failure?.code === "P0001" && failure.message === "Accommodation is not available.")
          return reply(400, { error: "Accommodation is not available." });
      }
      const status = result.status === 401 || result.status === 403 ? 403 : result.status === 404 ? 404 : 400;
      return reply(status, { error: status === 403 ? "Access denied or event not published" : "Request could not be completed" });
    }
    const raw = await result.text();
    let value: unknown = null;
    if (raw) { try { value = JSON.parse(raw); } catch { return reply(502, { error: "Invalid response" }); } }
    if (action === "get_invitation_v2" && params.p_visit_session_id && value && typeof value === "object" && !Array.isArray(value) && "eventData" in value && await visitsAllowed()) {
      try {
        const issued = await invoke("issue_household_visit_receipt", { p_code: params.p_code, p_session_id: params.p_visit_session_id });
        if (issued.ok) {
          const receipt = await issued.json();
          if (receipt && uuidPattern.test(receipt.id) && receipt.sessionId === params.p_visit_session_id)
            value = { ...value, visitReceipt: receipt };
        }
      } catch { /* Visit transport is optional; the invitation remains usable. */ }
    }
    return reply(200, value);
  } catch (error) {
    if (error instanceof RangeError) return reply(413, { error: "Request too large" });
    return reply(503, { error: "Request temporarily unavailable" });
  }
});
