import assert from "node:assert/strict";
import { request } from "node:http";
import { createRequire } from "node:module";
import { createLanSetupServer } from "../setup-service/lan-server.ts";

const require = createRequire(import.meta.url);
const { fixture } = require("./helpers/setup-management-fixture.cjs");
const site = "https://setup.example.invalid";
const edgeOrigin = "https://rsvp.example.invalid";
const path = "/local-setup-api/first-organizer";
const owner = { name: "Test Organizer", email: "owner@example.invalid", password: "Synthetic LAN setup password!" };

async function check(run) {
  const f = await fixture({ installed: true });
  let server;
  try {
    f.secrets.set("RSVP_SITE_ORIGIN", edgeOrigin);
    const query = async (sql, parameters = []) => parameters.length
      ? (await f.db.query(sql, parameters)).rows
      : (await f.db.exec(sql)).at(-1)?.rows || [];
    const fetcher = (input, init) => {
      const requested = new URL(typeof input === "string" ? input : input.url || String(input));
      return f.fetcher(new URL(requested.pathname + requested.search, f.config.projectUrl).href, init);
    };
    server = createLanSetupServer(process.cwd(), {
      target: "local",
      projectUrl: "http://127.0.0.1:54321",
      siteUrl: site,
      databaseUrl: "postgresql://postgres:fixture@127.0.0.1/postgres",
      publicKey: f.config.publicKey,
      serviceKey: f.config.serviceKey,
    }, { edgeOrigin, fetcher, localQuery: query });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    function call(body, { host = new URL(site).host, origin = site, route = path, fetchSite } = {}) {
      const json = body === undefined ? undefined : JSON.stringify(body);
      return new Promise((resolve, reject) => {
        const req = request({
          host: "127.0.0.1",
          port: server.address().port,
          method: json === undefined ? "GET" : "POST",
          path: route,
          headers: {
            Host: host,
            ...(origin && { Origin: origin }),
            ...(fetchSite && { "Sec-Fetch-Site": fetchSite }),
            ...(json && { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(json) }),
          },
        }, res => {
          let data = "";
          res.setEncoding("utf8");
          res.on("data", chunk => { data += chunk; });
          res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
        });
        req.on("error", reject);
        req.end(json);
      });
    }
    await run({ f, query, call });
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await f.db.close();
  }
}

await check(async ({ f, call, query }) => {
  assert.deepEqual(await call(), { status: 200, body: { available: true, hasAccount: false } });
  for (const context of [
    { host: "rsvp.example.invalid" },
    { origin: "https://rsvp.example.invalid" },
    { origin: "" },
    { fetchSite: "cross-site" },
  ]) assert.equal((await call(owner, context)).status, 403);
  assert.equal((await call(owner, { route: "/setup-api/connect" })).status, 404);
  assert.equal((await call({ ...owner, name: "  " })).status, 400);
  assert.equal(f.state.created, 0);

  const claims = await Promise.all([call(owner), call({ ...owner, email: "second@example.invalid" })]);
  assert.deepEqual(claims.map(claim => claim.status).sort(), [200, 409]);
  assert.deepEqual(claims.find(claim => claim.status === 200).body, { initialized: true });
  assert.equal((await call(owner)).status, 409);
  assert.deepEqual(await call(), { status: 200, body: { available: false } });
  const [admin] = await query("SELECT name,access_state,access_permissions=app_private.permission_preset('full') AS full FROM public.admins");
  assert.deepEqual(admin, { name: owner.name, access_state: "active", full: true });
  assert.equal(f.state.created, 1);
  const [state] = await query("SELECT initialized_at,admin_email FROM app_private.installation_state WHERE id");
  assert(state.initialized_at);
  assert.equal(state.admin_email, null);
  const [event] = await query("SELECT is_published FROM public.event_settings");
  assert.equal(event.is_published, false);
});

await check(async ({ f, call, query }) => {
  const addUser = await f.fetcher(f.config.projectUrl + "/auth/v1/admin/users", {
    method: "POST", headers: { apikey: f.config.serviceKey },
    body: JSON.stringify({ email: owner.email, password: owner.password, email_confirm: true }),
  });
  const ownerId = (await addUser.json()).id;
  assert.deepEqual(await call(), { status: 200, body: { available: true, hasAccount: true } });
  assert.equal((await call({ ...owner, email: "other@example.invalid" })).status, 401);
  assert.equal((await call({ ...owner, password: "Not this account password" })).status, 401);
  assert.equal((await query("SELECT count(*)::int AS count FROM app_private.installation_state"))[0].count, 0);
  assert.equal(f.state.created, 1);
  async function token() {
    const response = await f.fetcher(f.config.projectUrl + "/auth/v1/token?grant_type=password", {
      method: "POST", headers: { apikey: f.config.publicKey },
      body: JSON.stringify({ email: owner.email, password: owner.password }),
    });
    return (await response.json()).access_token;
  }
  const stale = await token();
  await query("DELETE FROM auth.sessions WHERE user_id=$1::uuid", [ownerId]);
  assert.equal((await call({ name: owner.name, accessToken: stale })).status, 401);
  assert.deepEqual(await call({ name: owner.name, accessToken: await token() }), {
    status: 200, body: { initialized: true },
  });
  assert.deepEqual(await query("SELECT user_id,name FROM public.admins"), [{ user_id: ownerId, name: owner.name }]);
  assert.equal(f.state.created, 1);
});
console.log("PASS LAN first organizer: HTTPS origin guard, first-account creation, active Auth session check, one concurrent grant, closed replay, and unpublished state.");
