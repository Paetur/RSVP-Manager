// Execute generated Studio code with synthetic server adapters; no live backend or email.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  vm = require("node:vm");
const { stripTypeScriptTypes } = require("node:module");
const { webcrypto } = require("node:crypto");
const { generatedFiles } = require("../tools/build-studio-functions.cjs");
function boot(name, extra = {}) {
  let handler;
  const code = stripTypeScriptTypes(
    fs.readFileSync("supabase/studio/" + name + ".ts", "utf8"),
    { mode: "strip" },
  )
    .replace(/^import \{ createClient \} from [^;]+;\s*/m, "")
    .replace(/^export /gm, "");
  vm.runInNewContext(code, {
    URL,
    Request,
    Response,
    TextEncoder,
    TextDecoder,
    AbortSignal,
    crypto: webcrypto,
    Deno: {
      env: {
        get: (key) =>
          ({
            RSVP_SITE_ORIGIN: "https://site.example.invalid",
            RSVP_SITE_URL: "https://site.example.invalid/event/",
            SUPABASE_URL: "https://api.example.invalid",
            SUPABASE_SERVICE_ROLE_KEY: "synthetic-service",
          })[key],
      },
      serve: (value) => {
        handler = value;
      },
    },
    ...extra,
  });
  return handler;
}
(async () => {
  for (const [name, value] of generatedFiles())
    assert.equal(fs.readFileSync("supabase/studio/" + name, "utf8"), value);
  let fetches = 0;
  const guest = boot("guest-gateway", {
    fetch: async () => {
      fetches++;
      return new Response(fetches === 1 ? "true" : "null", { status: 200 });
    },
  });
  const request = (origin, body) =>
    new Request("https://api.example.invalid/functions/v1/guest-gateway", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  assert.equal(
    (await guest(request("https://attacker.invalid", {}))).status,
    403,
  );
  assert.equal(
    (
      await guest(
        request("https://site.example.invalid", {
          action: "get_invitation_v2",
          args: {},
        }),
      )
    ).status,
    400,
  );
  assert.equal(fetches, 0);
  const response = await guest(
    request("https://site.example.invalid", {
      action: "get_invitation_v2",
      args: { p_code: "ABCDEFGH" },
    }),
  );
  assert.equal(response.status, 200);
  assert.equal(await response.json(), null);
  assert.equal(fetches, 2);
  let sent = 0,
    redirect,
    member = true,
    existing = false;
  const service = {
    auth: {
      getUser: async () => ({ data: { user: { id: "synthetic" } } }),
      admin: {
        inviteUserByEmail: async (email, options) => {
          sent++;
          redirect = options.redirectTo;
          return {};
        },
      },
      signInWithOtp: async (args) => {
        sent++;
        redirect = args.options.emailRedirectTo;
        return {};
      },
    },
    rpc: async () => ({ data: true }),
  };
  const caller = {
    rpc: async () =>
      member
        ? {
            data: {
              id: "synthetic",
              attempt_id: "synthetic",
              email: "synthetic@example.invalid",
              existing_confirmed: existing,
            },
          }
        : {
            error: { code: "42501", message: "Administrator access required" },
          },
  };
  const admin = boot("admin-invitations", {
    createClient: (url, key, options) => (options.global ? caller : service),
  });
  const invite = (
    token = "Bearer aaa.bbb.ccc",
    body = { email: "synthetic@example.invalid", name: "Example" },
  ) =>
    new Request("https://api.example.invalid/functions/v1/admin-invitations", {
      method: "POST",
      headers: {
        origin: "https://site.example.invalid",
        authorization: token,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  assert.equal((await admin(invite(""))).status, 401);
  assert.equal(sent, 0);
  member = false;
  assert.equal((await admin(invite())).status, 403);
  assert.equal(sent, 0);
  member = true;
  assert.equal(
    (
      await admin(
        invite(undefined, {
          email: "synthetic@example.invalid",
          name: "Example",
          redirectTo: "https://attacker.invalid",
        }),
      )
    ).status,
    400,
  );
  for (existing of [false, true]) {
    assert.equal((await admin(invite())).status, 200);
    assert.equal(
      redirect,
      "https://site.example.invalid/event/admin/?admin-invitation=1",
    );
  }
  assert.equal(sent, 2);
  const shortcut = boot("invitation-shortcuts", {
    fetch: async (url) => new Response(JSON.stringify(url.endsWith("shortcut_gateway_allow_request") ? true : {
      mode: "dry_run", invitations: [], statuses: [],
    }), { status: 200 }),
  });
  const batchUrl = "https://api.example.invalid/functions/v1/invitation-shortcuts/batches/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  assert.equal((await shortcut(new Request(batchUrl))).status, 401);
  const batchResponse = await shortcut(new Request(batchUrl, { headers: {
    authorization: "Bearer " + "synthetic_capability_".padEnd(64, "x"),
  }}));
  assert.equal(batchResponse.status, 200);
  assert.equal((await batchResponse.json()).schema_version, 1);
  const photo = boot("photo-sharing", {
    fetch: () => assert.fail("Unexpected provider request"),
    createClient: () => ({
      storage: { from: name => assert.equal(name, "rsvp-photos") },
      rpc: () => assert.fail("Unexpected database request"),
    }),
  });
  const endpoint = "https://api.example.invalid/functions/v1/photo-sharing";
  const origin = "https://site.example.invalid";
  const preflight = await photo(new Request(endpoint, { method: "OPTIONS", headers: { origin } }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
  const preview = await photo(new Request(endpoint, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ action: "preview-state", householdId: null }),
  }));
  assert.equal(preview.status, 403);
  assert.deepEqual(await preview.json(), { error: "forbidden" });
  console.log(
    "PASS Studio bundles: generation, guest access, administrator invitations, Shortcuts and Photo Sharing preflight and access checks.",
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
