const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { chromium, webkit } = require("playwright");

const site = "https://site.example.invalid";
const management = "https://manager.example.invalid";
const backend = "https://new.example.invalid";
const pageUrl = site + "/event/admin/hosted-backends.html";
const code = "c".repeat(43), token = "synthetic-management-session";
const legacy = { id: "deployed", name: "Deployed configuration", url: "https://unavailable.example.invalid", key: "sb_publishable_first" };
const target = { id: "new-profile", name: "Replacement", url: backend, key: "sb_publishable_replacement" };

async function run(browserType) {
  const browser = await browserType.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 940 } });
    const button = (name, within = page) => within.getByRole("button", { name, exact: true });
    const errors = [], operations = [];
    let challenge, initialized = false, unavailable = true, wrongOrigin = true, expired = false;
    const state = { profiles: [], active: legacy, previous: null, revision: "first", account: { login: "example-owner" } };
    page.on("pageerror", error => {
      // WebKit reports the deliberately rejected Edge responses as page errors.
      if (!/\/new\.example\.invalid\/functions\/v1\/(guest-gateway|admin-invitations) due to access control checks\.$/.test(error.message))
        errors.push(error.message);
    });
    await page.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      const headers = {
        "access-control-allow-origin": site, "access-control-allow-headers": "authorization,content-type,apikey",
        "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
      };
      const json = (data, status = 200) => route.fulfill({ json: data, status, headers });
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (url.origin === site) {
        const file = url.pathname.slice("/event/".length);
        if (file === "js/config.js") {
          return route.fulfill({ contentType: "text/javascript",
            body: "window.RSVP_CONFIG={pagesManagementUrl:" + JSON.stringify(management) + "};" });
        }
        const mime = { ".html": "text/html", ".css": "text/css", ".js": "application/javascript", ".json": "application/json" };
        if (file && !file.includes("..") && fs.existsSync(file)) {
          return route.fulfill({ path: file, contentType: mime[path.extname(file)] });
        }
      }
      if (url.origin === backend) {
        assert.equal(request.headers().authorization, undefined);
        if (url.pathname === "/rest/v1/rpc/get_setup_status") {
          assert.equal(request.headers().apikey, target.key);
          return unavailable ? json({}, 503) : json({ initialized, setup_locked: false, schema_version: "20261114034908" });
        }
        if (url.pathname === "/auth/v1/settings") {
          assert.equal(request.headers().apikey, target.key);
          return json({});
        }
        assert.ok(["/functions/v1/admin-invitations", "/functions/v1/guest-gateway"].includes(url.pathname));
        assert.equal(request.method(), "HEAD");
        assert.equal(request.headers().apikey, undefined);
        return route.fulfill({ status: 405, headers: wrongOrigin ? { "access-control-allow-origin": "https://other.example.invalid" } : headers });
      }
      if (url.origin !== management) return route.abort();
      if (url.pathname === "/auth/github") {
        challenge = url.searchParams.get("challenge");
        assert.match(challenge, /^[\w-]{43}$/);
        return route.fulfill({ contentType: "text/html",
          body: "<script>location.replace(" + JSON.stringify(pageUrl + "#code=" + code) + ")</script>" });
      }
      const data = request.postDataJSON();
      if (url.pathname === "/auth/session") {
        assert.equal(data.code, code);
        assert.equal(createHash("sha256").update(data.verifier).digest("base64url"), challenge);
        return json({ token });
      }
      assert.equal(request.headers().authorization, "Bearer " + token);
      if (expired) return json({ error: "unauthorized" }, 401);
      if (request.method() === "GET") return json(state);
      if (url.pathname === "/auth/logout") return route.fulfill({ status: 204, headers });
      assert.equal(data.revision, state.revision);
      operations.push([url.pathname, request.method(), data]);
      if (url.pathname === "/api/deploy") {
        return json({ runUrl: "https://github.com/example/website/actions/runs/42" }, 202);
      }
      switch (request.method()) {
        case "POST": state.profiles = [{ id: target.id, ...data.profile }]; break;
        case "PUT": state.profiles[0] = { id: target.id, ...data.profile }; break;
        case "DELETE": state.profiles = []; break;
      }
      state.revision += "-next";
      return json(state);
    });

    await page.goto(site + "/event/setup.html");
    const entry = page.getByRole("link", { name: "Manage Backend Profiles" });
    await entry.click();
    assert.equal(page.url(), pageUrl);
    await button("Sign in with GitHub").click();
    const picker = page.locator("#hostedProfilePicker");
    await picker.waitFor();
    assert.equal(page.url(), pageUrl, "one-time sign-in code is removed from the address bar");
    assert.equal(await picker.inputValue(), legacy.id);
    assert.equal(await page.getByLabel("Project URL").isEditable(), false);
    assert.equal(await page.getByRole("button", { name: "Save as profile" }).isVisible(), true);
    const heights = await page.evaluate(() => [
      document.querySelector("#hostedProfilePicker").getBoundingClientRect().height,
      document.querySelector('input[name="profileUrl"]').getBoundingClientRect().height,
    ]);
    assert.equal(heights[0], heights[1]);
    const error = page.getByRole("alert"), status = page.getByRole("status");
    await button("Add backend profile").click();
    await page.getByLabel("Name", { exact: true }).fill(target.name);
    await page.getByLabel("Project URL").fill(target.url);
    await page.getByLabel("Publishable or legacy anon key").fill(target.key);
    await button("Test connection").click();
    await error.getByText("Could not verify the database connection.", { exact: false }).waitFor();
    unavailable = false;
    await button("Test connection").click();
    await status.getByText("Finish RSVP setup on this backend before deploying.", { exact: true }).waitFor();
    await button("Save profile").click();
    await status.getByText("Backend profile added.", { exact: true }).waitFor();
    const deploy = button("Deploy to GitHub Pages");
    assert.equal(await deploy.isDisabled(), true);
    initialized = true;
    await button("Test connection").click();
    await error.getByText("The hosted site could not reach Auth or the RSVP Edge Functions.", { exact: false }).waitFor();
    assert.equal(await deploy.isDisabled(), true);
    wrongOrigin = false;
    await button("Test connection").click();
    await status.getByText("Connection and Edge Functions verified.", { exact: true }).waitFor();
    const [download] = await Promise.all([page.waitForEvent("download"), button("Download config.js").click()]);
    const config = fs.readFileSync(await download.path(), "utf8");
    assert.match(config, /sb_publishable_replacement/);
    assert.doesNotMatch(config, /management-session/);
    await deploy.click();
    const review = page.locator("#hostedBackendReview");
    await button("Cancel", review).click();
    assert.equal(operations.length, 1, "cancel leaves the live backend untouched");
    await deploy.click();
    await button("Deploy to GitHub Pages", review).click();
    await status.getByText("Deployment requested.", { exact: false }).waitFor();
    assert.deepEqual(operations.at(-1), ["/api/deploy", "POST", { profileId: target.id, revision: state.revision }]);
    assert.equal(await page.getByRole("link", { name: "View deployment on GitHub" }).getAttribute("href"),
      "https://github.com/example/website/actions/runs/42");

    state.active = target;
    state.previous = legacy;
    await button("Refresh").click();
    await page.locator("#hostedBackendActive").getByText(target.name, { exact: false }).waitFor();
    await button("Restore previous connection").click();
    await button("Restore previous connection", review).click();
    await status.getByText("Deployment requested.", { exact: false }).waitFor();
    assert.equal(operations.at(-1)[2].rollback, true);
    await button("Edit").click();
    await page.getByLabel("Name", { exact: true }).fill("Updated replacement");
    await button("Save profile").click();
    await status.getByText("Backend profile saved.", { exact: true }).waitFor();
    await button("Delete").click();
    await button("Delete", review).click();
    await status.getByText("Backend profile deleted.", { exact: true }).waitFor();
    await button("Sign out").click();
    await button("Sign in with GitHub").click();
    await picker.waitFor();
    expired = true;
    await button("Refresh").click();
    await error.getByText("Sign in with GitHub again.", { exact: true }).waitFor();
    assert.ok(await button("Sign in with GitHub").isVisible());
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

run(process.env.RSVP_TEST_BROWSER === "chromium" ? chromium : webkit).then(() => {
  console.log("PASS hosted backend login, independent management, profile editing, test, deploy and rollback");
}).catch(error => { console.error(error); process.exitCode = 1; });
