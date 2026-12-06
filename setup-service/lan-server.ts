import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";
import { installationAssets } from "./installation.ts";
import { LocalAdministratorInstallation } from "./local-administrator.ts";
import { SetupError } from "./management.ts";

const route = "/local-setup-api/first-organizer";
const limit = 8192;

async function organizerInput(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.headers["content-type"]?.split(";", 1)[0].trim() !== "application/json")
    throw new SetupError("content", "Use a JSON setup request.", 415);
  if (Number(req.headers["content-length"] || 0) > limit)
    throw new SetupError("size", "Setup request is too large.", 413);
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new SetupError("size", "Setup request is too large.", 413);
    chunks.push(chunk);
  }
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!input || typeof input !== "object" || Array.isArray(input)) throw Error();
    return input;
  } catch {
    throw new SetupError("json", "The setup request is invalid.");
  }
}

export function createLanSetupServer(
  root: string,
  config: Record<string, unknown>,
  options: {
    edgeOrigin?: string;
    fetcher?: typeof fetch;
    localQuery?: (sql: string, parameters?: unknown[]) => Promise<any[]>;
  } = {},
) {
  const assets = installationAssets(root);
  const createInstallation = () => new LocalAdministratorInstallation(config, assets, options.fetcher, options.localQuery);
  const initial = createInstallation();
  const site = new URL(initial.config.siteUrl);
  initial.forget();
  if (site.protocol !== "https:" || site.pathname !== "/")
    throw new SetupError("site", "Use the HTTPS origin of the LAN setup site.");
  const edgeOrigin = new URL(options.edgeOrigin || site.origin);
  if (edgeOrigin.protocol !== "https:" || (options.edgeOrigin && options.edgeOrigin !== edgeOrigin.origin))
    throw new SetupError("site", "Use a valid HTTPS Edge Function origin.");

  let creating = false;
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(data));
    };
    let installation: LocalAdministratorInstallation | undefined;
    try {
      // The nginx LAN HTTPS location is the access boundary. These checks
      // constrain the trusted connection and reject requests from other pages.
      if (req.socket.remoteAddress !== "127.0.0.1" || req.headers.host !== site.host)
        throw new SetupError("host", "Use the local HTTPS setup site.", 403);
      if (req.url !== route) throw new SetupError("route", "Not found.", 404);
      const { origin } = req.headers;
      const fetchSite = req.headers["sec-fetch-site"];
      if ((origin && origin !== site.origin) || (fetchSite && fetchSite !== "same-origin"))
        throw new SetupError("origin", "Use the local HTTPS setup site.", 403);
      if (req.method === "GET") {
        installation = createInstallation();
        return send(200, await installation.firstOrganizerStatus());
      }
      if (req.method !== "POST")
        throw new SetupError("method", "Use a supported setup action.", 405);
      if (origin !== site.origin)
        throw new SetupError("origin", "Use the local HTTPS setup site.", 403);
      const input = await organizerInput(req);
      if (creating) throw new SetupError("busy", "Wait for the running setup request.", 409);
      creating = true;
      try {
        installation = createInstallation();
        return send(200, await installation.createFirstOrganizer(input, edgeOrigin.origin));
      } finally {
        creating = false;
      }
    } catch (error) {
      req.resume();
      if (error instanceof SetupError)
        return send(error.status, { code: error.code, error: error.message });
      return send(500, { code: "setup_failed", error: "The first organizer could not be configured. Retry from the setup page." });
    } finally {
      installation?.forget();
    }
  });
  server.requestTimeout = 20_000;
  return server;
}
