#!/usr/bin/env node
// Run only on the installer's computer; this is never a public HTTP setup endpoint.
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createSetupServer } from "../setup-service/server.ts";
import { createLanSetupServer } from "../setup-service/lan-server.ts";
const args = process.argv.slice(2);
const lan = args[0] === "--lan";
if (lan) args.shift();
if (
  args.length &&
  (args.length !== 2 ||
    args[0] !== "--port" ||
    !/^\d+$/.test(args[1]) ||
    Number(args[1]) < 1024 ||
    Number(args[1]) > 65535)
) {
  console.error(
    "Usage: node --experimental-strip-types tools/setup-companion.mjs [--lan] [--port 8090]",
  );
  process.exit(1);
}
try {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const server = lan
    ? createLanSetupServer(root, {
        target: "local",
        projectUrl: process.env.RSVP_LOCAL_SETUP_API_URL,
        publicKey: process.env.RSVP_LOCAL_SETUP_PUBLIC_KEY,
        serviceKey: process.env.RSVP_LOCAL_SETUP_SERVICE_KEY,
        siteUrl: process.env.RSVP_LOCAL_SETUP_SITE_URL,
        databaseUrl: process.env.RSVP_LOCAL_SETUP_DATABASE_URL,
      }, { edgeOrigin: process.env.RSVP_LOCAL_SETUP_EDGE_ORIGIN })
    : createSetupServer(root);
  server.on("error", () => {
    console.error(
      "The local setup companion could not start. Check the selected port and setup assets.",
    );
    process.exitCode = 1;
  });
  server.listen(Number(args[1] || 8090), "127.0.0.1", () =>
    console.log(
      lan
        ? "The first-organizer backend is listening on loopback for the LAN HTTPS setup site."
        : "Open http://127.0.0.1:" + server.address().port +
          "/ on this computer. Credentials stay in the temporary local setup process. Stop it after installation.",
    ),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => {
      server.close();
      server.closeIdleConnections();
    });
} catch (error) {
  console.error(
    error?.code === "first_admin_email"
      ? error.message
      : lan
        ? "The LAN setup backend could not start. Check its trusted local configuration and setup assets."
        : "Setup assets are not ready. Run the installer and Studio bundle build checks before starting the companion.",
  );
  process.exitCode = 1;
}
