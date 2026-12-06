# Photo Sharing

The optional Photo Sharing service lets organizers collect and review event photos in RSVP Manager. Uploads and the approved album can appear on regular invitation links after the operator enables invitation access and the organizer enables collection or the album. Guests use their own invitation link. Sign in as an administrator to upload and review photos in **Main → Photos**.

## Requirements

- A configured RSVP Manager website and matching Supabase installation. Use a dedicated HTTPS origin with RSVP Manager at its root.
- A Linux host with Node.js 22 or later, systemd, an HTTPS Nginx virtual host, and private storage. The website and photo service share the HTTPS origin through a Unix socket. GitHub Pages alone serves the static website. For Photo Sharing, use a host that can forward the photo routes on the RSVP origin.
- The publishable key or legacy anon key for the same Supabase project the website uses. The service checks the current administrator or invitation access against that project. Use its public key here. [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys)

Keep the private runtime, stored photos and credentials outside the website directory. Use separate photo storage and service configuration for each RSVP installation.

## Install the service

Verify the downloaded release ZIP and extract it outside the web root. Run the following from the extracted release. This example uses `www-data` as the Nginx worker group. Set the service unit's `Group=` to the worker group used by your host.

```sh
getent passwd rsvp-photo-sharing >/dev/null ||
  sudo useradd --system --no-create-home --shell /usr/sbin/nologin rsvp-photo-sharing
sudo install -d -m 0755 /usr/local/lib/rsvp-photo-sharing
sudo bash deployment/photo-sharing/install.sh /usr/local/lib/rsvp-photo-sharing
sudo install -d -m 0755 /etc/rsvp-photo-sharing
sudo test -e /etc/rsvp-photo-sharing/service.env ||
  sudo install -m 0600 deployment/photo-sharing/photo-sharing.env.example \
    /etc/rsvp-photo-sharing/service.env
sudo install -m 0400 -o rsvp-photo-sharing -g root /private/path/to/publishable-key \
  /etc/rsvp-photo-sharing/supabase-publishable-key
sudoedit /etc/rsvp-photo-sharing/service.env
```

Put the exact website origin in `RSVP_PHOTO_ORIGIN`, for example `https://rsvp.example.org`. Set `RSVP_PHOTO_SUPABASE_URL` to the trusted HTTPS Supabase project origin or to the loopback HTTP gateway on the same machine. The key file contains the public project key on its own line. Keep `RSVP_PHOTO_ENABLE_GUESTS=false` for organizer review and previews, or set it to `true` to offer Photo Sharing on valid regular invitations.

```sh
sudo install -m 0644 deployment/photo-sharing/rsvp-photo-sharing.service \
  /etc/systemd/system/rsvp-photo-sharing.service
sudo systemctl daemon-reload
sudo systemctl enable --now rsvp-photo-sharing.service
sudo systemctl status rsvp-photo-sharing.service
sudo install -d -m 0755 /etc/nginx/snippets
sudo install -m 0644 deployment/photo-sharing/nginx.conf \
  /etc/nginx/snippets/rsvp-photo-sharing.conf
```

Include `/etc/nginx/snippets/rsvp-photo-sharing.conf` inside the existing HTTPS `server` block for the website. Run `sudo nginx -t` and then `sudo systemctl reload nginx`. The default service creates its private state directory at `/var/lib/rsvp-photo-sharing` and listens on `/run/rsvp-photo-sharing/server.sock`. If you use a custom proxy, preserve the request path, host, origin and cookies, disable shared caching, and keep the service reachable through the private socket. [Nginx proxy configuration](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)

Check the proxy from the same HTTPS origin. A signed-out request to the organizer endpoint should report HTTP 401.

```sh
curl -sS -o /dev/null -w '%{http_code}\n' \
  https://rsvp.example.org/photo-local/admin/state
```

## Enable the website controls

Patch the **installed website directory** with the adapters from its matching release. The three commands first save a private checkpoint, then install the adapters and verify the result. Substitute your actual website directory. Use the same `RSVP_PHOTO_ENABLE_GUESTS` value here as in `service.env`.

```sh
site=/var/www/rsvp-manager
installer=/usr/local/lib/rsvp-photo-sharing/current/local-photo-storage/install-site.cjs
checkpoint=$(sudo mktemp -d /var/lib/rsvp-photo-website.XXXXXX)
sudo env RSVP_PHOTO_ENABLE_GUESTS=true /usr/bin/node "$installer" prepare "$site" "$checkpoint"
sudo /usr/bin/node "$installer" apply "$site" "$checkpoint"
sudo /usr/bin/node "$installer" verify "$site" "$checkpoint"
```

Keep the checkpoint path with the installation records. If the patch fails or you need to remove it before updating the same website files, run `sudo /usr/bin/node "$installer" rollback "$site" "$checkpoint"`. The checkpoint contains only the affected page and adapter files.

Sign in and go to **Settings → Photo Sharing**. Set a private storage folder and limit in **Storage**. Under **Collection**, turn on **Accept guest uploads** and set the per-guest allowance. Enable **Show approved photos in the guest album** when you want guests to see approved items. Check the organizer preview, and verify a regular invitation and its published event before relying on live collection. Review and approve images under **Main → Photos**.

The service rechecks invitation access through the RSVP guest gateway and shares that gateway’s request limits. If many households open Photo Sharing at once and the controls are temporarily unavailable, guests can reopen their invitation after a minute. Short-lived authorization caching avoids a separate invitation lookup for each thumbnail.

Use **Settings → Invitations → Response display** to control whether completed RSVP and food details fold under **Your responses**. The saved preference applies to regular invitations when the service is enabled for them.

## Connect Google Drive

Enable the Google Drive API and create an OAuth client of type **TVs and Limited Input devices**. Give the photo service outbound HTTPS access to `oauth2.googleapis.com` and `www.googleapis.com`. Configure the app audience and add the organizer account as a test user if Google lists the app as External and in Testing. Google can expire test-app refresh tokens after seven days. [Google device authorization](https://developers.google.com/identity/protocols/oauth2/limited-input-device) · [Google app audience](https://support.google.com/cloud/answer/15549945)

With Settings edit access, open **Settings → Photo Sharing → Storage → Google Drive → Set up Google Drive**. Enter the OAuth client ID and secret, open Google's verification page, and approve the code as the Google account that will hold the photos. Return to RSVP. Use **Choose folder** to create and select a private folder. Set **Default storage** to **Google Drive** when new guest uploads should go there. Earlier uploads retain their location. The service uses Google's file-specific `drive.file` scope and keeps its authorization in its private storage root. [Google Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)

## Update and recover

Back up the private photo directory and service configuration, including its Drive authorization. These files need their own protected backup alongside the RSVP database backup. Retain the connected Google account and the Drive originals if you recover the installation.

Stage and select the new release by running the runtime installer from the new verified extraction. It keeps the prior version directory, photos and configuration. Install matching website files, check the configuration and restart `rsvp-photo-sharing.service`. Run the website patch again with a new checkpoint because the site update replaces its entry pages. Verify organizer access, the invitation controls you enabled, and the approved album.

If you roll the website back, select its matching retained service version and restart the service. For example, from a verified release directory run `sudo bash deployment/photo-sharing/install.sh /usr/local/lib/rsvp-photo-sharing --activate 0.13.0`. Keep the current photo storage and configuration in place when switching a service version.
