// Loaded by the local HTTPS installation only. The live RSVP session authorizes
// the organizer UI, the synthetic upload test and the read-only named previews.
(() => {
  'use strict';
  const installation = window.RSVP_LOCAL_PHOTO_INSTALLATION;
  const app = window.RSVP;
  if (!installation || !app || location.protocol !== 'https:') return;

  const guest = document.documentElement.hasAttribute('data-guest-page');
  const target = guest ? app.guestPreviewTarget() : null;
  if (guest && !target) {
    if (installation.invitationUploads === true) installInvitationGuest(app.codePattern);
    return;
  }
  if (target === 'landing') return;
  const role = !guest ? 'admin' : target === 'sample' ? 'guest' : 'preview';
  let previewReady = role !== 'preview';
  let authorizedToken, pending;

  async function authorize(force = false) {
    if (!previewReady) return false;
    try {
      const session = await app.getClient()?.auth.getSession();
      const token = session?.data?.session?.access_token;
      if (session?.error || typeof token !== 'string' ||
          !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
        authorizedToken = undefined;
        return false;
      }
      if (!force && authorizedToken === token) return true;
      if (pending?.token === token) return pending.request;

      const attempt = { token };
      attempt.request = fetch('/photo-local/session', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ role }),
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      }).then(response => {
        if (pending === attempt) authorizedToken = response.ok ? token : undefined;
        return response.ok;
      }).catch(() => false).finally(() => {
        if (pending === attempt) pending = undefined;
      });
      pending = attempt;
      return attempt.request;
    } catch (_) {
      return false;
    }
  }

  window.RSVP_REAL_LOCAL_PHOTOS = Object.freeze({
    role,
    authorize,
    installed: true,
    get previewReady() { return previewReady; },
    activatePreview(householdId) {
      if (role === 'preview' && typeof householdId === 'string' && householdId.toLowerCase() === target) {
        previewReady = true;
      }
    },
    household: role === 'guest' ? {
      id: '22222222-2222-4222-8222-222222222222',
      guestCount: 4,
    } : undefined,
  });

  function installInvitationGuest(codePattern) {
    let active, authorized, pending;

    async function authorize(force = false) {
      const invitation = active;
      if (!invitation) return false;
      if (!force && authorized === invitation) return true;
      if (pending?.invitation === invitation) return pending.request;
      if (pending) {
        // Set-Cookie responses are applied by the browser. Finish an older
        // authorization before replacing its cookie with the new invitation.
        await pending.request;
        return active === invitation && authorize(force);
      }

      authorized = undefined;
      const request = fetch('/photo-local/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'invitation', code: invitation.code }),
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      }).then(async response => {
        const result = response.ok ? await response.json() : null;
        if (active !== invitation || result?.ok !== true || result.householdId !== invitation.scope.householdId) return false;
        authorized = invitation;
        return true;
      }).catch(() => false).finally(() => { pending = undefined; });
      pending = { invitation, request };
      return request;
    }

    window.RSVP_REAL_LOCAL_PHOTOS = Object.freeze({
      role: 'invitation',
      installed: true,
      authorize,
      get previewReady() { return !!active; },
      get invitationScope() { return active?.scope; },
      activateInvitation(code, householdId) {
        const valid = typeof code === 'string' && codePattern.test(code) &&
          typeof householdId === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(householdId);
        if (!valid && !active || valid && active?.code === code && active.scope.householdId === householdId) return false;
        active = valid ? { code, scope: Object.freeze({ householdId }) } : undefined;
        authorized = undefined;
        return true;
      },
    });
  }
})();
