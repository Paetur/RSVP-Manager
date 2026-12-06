// Runs on an operator's machine. No server configuration or secrets enter the browser.
const { promises: fs } = require('node:fs');
const { createServer } = require('node:http');
const { dirname, isAbsolute } = require('node:path');
const { once } = require('node:events');
const { oauthConfig, connectionRequest, exchangeCode, readPrivateFile } = require('./google-drive.cjs');

const callback = '/';
const responseHeaders = {
  'Content-Type': 'text/plain; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

async function authorizeDesktop({ clientFile, tokenFile, port = 0, fetcher = fetch, onConsent }) {
  if (!isAbsolute(clientFile) || !isAbsolute(tokenFile) || !Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('Use absolute client and token paths and a valid loopback port.');
  const parent = await fs.lstat(dirname(tokenFile));
  if (!parent.isDirectory() || parent.uid !== process.getuid() || (parent.mode & 0o077))
    throw new Error('Use a private, owner-only directory for the refresh-token file.');
  if (await fs.lstat(tokenFile).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  })) throw new Error('Choose a new refresh-token file.');
  let source;
  try { source = JSON.parse(await readPrivateFile(clientFile) || 'null'); }
  catch { throw new Error('Could not read the private Google OAuth client file.'); }
  if (!source?.installed) throw new Error('Use Google OAuth credentials for a Desktop app.');
  const config = oauthConfig(source.installed.client_id, source.installed.client_secret);
  let origin, attempt, handling = false, settle, reject;
  const completed = new Promise((resolve, fail) => {
    settle = resolve;
    reject = fail;
  });
  const server = createServer(async (req, res) => {
    const finish = (status, message) => {
      res.writeHead(status, responseHeaders);
      res.end(message);
    };
    if (req.method !== 'GET' || !origin || req.headers.host !== new URL(origin).host)
      return finish(404, 'Unknown callback.');
    let url;
    try { url = new URL(req.url, origin); } catch {}
    if (!url || url.origin !== origin || url.pathname !== callback)
      return finish(404, 'Unknown callback.');
    if (handling || url.searchParams.get('state') !== attempt.state)
      return finish(400, 'Invalid connection request.');
    handling = true;
    try {
      if (url.searchParams.has('error')) throw new Error('The Google Drive consent was declined.');
      const token = await exchangeCode(fetcher, config, attempt, url.searchParams.get('code'));
      await fs.writeFile(tokenFile, token + '\n', { flag: 'wx', mode: 0o600, flush: true });
      finish(200, 'Google Drive access saved. Return to the terminal.');
      settle();
    } catch {
      finish(400, 'Google Drive access could not be saved.');
      reject(new Error('Google Drive access could not be saved. Check OAuth configuration and consent.'));
    }
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const timer = setTimeout(() => reject(new Error('Google Drive authorization expired.')), 5 * 60 * 1000);
  try {
    origin = 'http://127.0.0.1:' + server.address().port;
    attempt = connectionRequest(config, origin);
    onConsent(attempt.url);
    await completed;
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeIdleConnections();
  }
}

if (require.main === module) {
  const [, , clientFile, tokenFile, ...rest] = process.argv;
  if (!clientFile || !tokenFile || rest.length) {
    process.stderr.write('Usage: node google-drive-authorize.cjs /private/desktop-client.json /private/google-refresh-token\n');
    process.exitCode = 2;
  } else {
    authorizeDesktop({
      clientFile,
      tokenFile,
      port: Number(process.env.RSVP_GOOGLE_DRIVE_LOOPBACK_PORT || 0),
      onConsent(url) { process.stdout.write('Open this Google consent URL in your browser:\n' + url + '\n'); },
    }).then(() => {
      process.stdout.write('Refresh token saved to the protected file. Configure the photo service to read it.\n');
    }).catch(error => {
      process.stderr.write(error.message + '\n');
      process.exitCode = 1;
    });
  }
}

module.exports = { authorizeDesktop };
