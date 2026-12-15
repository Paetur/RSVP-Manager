import { createClient } from "npm:@supabase/supabase-js@2.50.0";
import { createPhotoDisk } from "./disk.mjs";
import { photoSharingHandler } from "./handler.mjs";

declare const EdgeRuntime: { waitUntil(task: Promise<unknown>): void };

Deno.serve(photoSharingHandler({
  createClient,
  waitUntil: task => EdgeRuntime.waitUntil(task),
  url: Deno.env.get("SUPABASE_URL"),
  serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
    Object.values(JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"))[0],
  origin: Deno.env.get("RSVP_SITE_ORIGIN"),
  additionalOrigins: Deno.env.get("RSVP_PHOTO_SITE_ORIGINS"),
  keyMaterial: Deno.env.get("RSVP_PHOTO_ENCRYPTION_KEY"),
  supabaseMetricsUrl: Deno.env.get("RSVP_PHOTO_SUPABASE_METRICS_URL"),
  supabasePublicUrl: Deno.env.get("SUPABASE_PUBLIC_URL"),
  supabaseRegion: Deno.env.get("SB_REGION"),
  directDisk: createPhotoDisk({
    url: Deno.env.get("RSVP_PHOTO_DISK_URL"),
    token: Deno.env.get("RSVP_PHOTO_DISK_TOKEN"),
    label: Deno.env.get("RSVP_PHOTO_DISK_LABEL"),
    host: Deno.env.get("RSVP_PHOTO_DISK_HOST"),
    folder: Deno.env.get("RSVP_PHOTO_DISK_FOLDER"),
  }),
}));
