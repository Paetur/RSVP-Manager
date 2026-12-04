import { SetupError } from "./management.ts";

function normalizedEmail(value: unknown) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function validEmail(email: string) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function configuredFirstAdministrator(value?: string) {
  const email = normalizedEmail(value);
  if (value === undefined || value === "") return null;
  if (!validEmail(email))
    throw new SetupError(
      "first_admin_email",
      "Set RSVP_BOOTSTRAP_ADMIN_EMAIL to a valid email address or leave it unset.",
    );
  return email;
}

export function firstAdministratorCredentials(
  input: Record<string, unknown>,
  configuredEmail: string | null,
) {
  const email = configuredEmail || normalizedEmail(input.email), password = input.password;
  if (configuredEmail && input.email !== undefined)
    throw new SetupError("administrator", "The setup request is invalid.", 403);
  if (!validEmail(email) || typeof password !== "string" || password.length < 6 || password.length > 1024)
    throw new SetupError(
      "administrator",
      "Enter an administrator email and a password of at least 6 characters.",
    );
  return { email, password };
}

export function requireConfirmedFirstAdministrator(user: { email_confirmed_at?: string | null } | undefined) {
  if (!user?.email_confirmed_at)
    throw new SetupError(
      "administrator",
      "Create and confirm the configured account in Supabase Authentication before continuing.",
      409,
    );
}
