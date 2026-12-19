// The Edge schema is exercised only in a disposable current-alpha database.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { createDatabase, signIn } = require("./helpers/alpha-database.cjs");

(async () => {
  const db = await createDatabase({install:false});
  try {
    await db.exec(`CREATE SCHEMA storage;
      CREATE TABLE storage.buckets (id text PRIMARY KEY, name text UNIQUE, public boolean,
        file_size_limit bigint, allowed_mime_types text[]);
      CREATE TABLE storage.objects (bucket_id text, metadata jsonb);
      GRANT USAGE ON SCHEMA storage TO service_role;
      GRANT SELECT ON storage.objects TO service_role;
      INSERT INTO storage.objects (bucket_id,metadata) VALUES
        ('rsvp-photos','{"size":100}'), ('rsvp-photos','{"size":"35"}'),
        ('rsvp-photos','{"size":"invalid"}'), ('other-bucket','{"size":5000}');`);
    await db.exec(fs.readFileSync("supabase/install.sql", "utf8"));
    const call = async (action, args = {}) => (await db.query(
      "SELECT public.rsvp_photo_state($1,$2) value", [action,args])).rows[0].value;
    const reserve = (householdId, extra = {}) => {
      const id = randomUUID();
      return call("reserve", {
        id,householdId,mode:"supabase",name:"test.jpg",type:"image/jpeg",
        size:100,path:id+"/photo.jpg",driveId:null,driveFolder:null,...extra,
      });
    };
    assert.deepEqual((await db.query("SELECT public,file_size_limit,allowed_mime_types FROM storage.buckets WHERE id='rsvp-photos'")).rows, [
      {public:false,file_size_limit:8388608,allowed_mime_types:["image/jpeg","image/png","image/webp"]},
    ]);
    for (const role of ["anon","authenticated"]) {
      await db.exec("SET ROLE "+role);
      await assert.rejects(call("settings"), /permission denied/);
      await assert.rejects(call("album_access", { householdId: null, guest: false }), /permission denied/);
      await assert.rejects(call("upload_access", { householdId: null, guest: false }), /permission denied/);
      await assert.rejects(db.query("SELECT public.rsvp_photo_bucket_usage()"), /permission denied/);
      await assert.rejects(call("hide",{id:randomUUID()}), /permission denied/);
      await assert.rejects(call("move_commit", { id: randomUUID(), token: randomUUID() }), /permission denied/);
      await assert.rejects(call("storage_update", { id: randomUUID(), token: randomUUID() }), /permission denied/);
      await assert.rejects(call("edit_metadata", { id: randomUUID(), expectedRevision: 0, metadata: { comment: "Test" } }),
        /permission denied/);
      await assert.rejects(call("move_photo", { id: randomUUID(), targetId: randomUUID(), after: false }), /permission denied/);
      for (const action of ["save_album", "move_album", "delete_album", "assign_albums", "guest_edit_details", "add_comment", "moderate_comment"])
        await assert.rejects(call(action), /permission denied/);
      await assert.rejects(call("list", { includeDeleting: true }), /permission denied/);
      for (const action of ["delete_mark", "delete_drive_done", "delete_finalize"])
        await assert.rejects(call(action, { id: randomUUID(), token: randomUUID() }), /permission denied/);
      await assert.rejects(db.query("SELECT drive_credential FROM app_private.rsvp_photo_settings"), /permission denied/);
    }
    await db.exec("SET ROLE service_role");
    for (const table of ["rsvp_photo_albums", "rsvp_photo_album_members", "rsvp_photo_comments"])
      await assert.rejects(db.query("SELECT * FROM app_private." + table), /permission denied/);
    await assert.rejects(db.query("SELECT app_private.rsvp_manage_photo_albums('delete_album','{}')"), /permission denied/);
    assert.deepEqual((await db.query("SELECT public.rsvp_photo_bucket_usage() AS usage")).rows,
      [{usage:{bytes:135,objects:3}}]);
    await assert.rejects(db.query("SELECT drive_credential FROM app_private.rsvp_photo_settings"), /permission denied/);
    const defaultUploadPreferences = { guestConcurrency: 2, maxBytes: 8388608, convertHeic: true, resizeOversized: true };
    const albumDefaults = { albumsEnabled: true, allowSuggestions: true, allowCaptions: true, allowComments: false,
      requireCommentApproval: true, showPhotographer: false, allowDownloads: false, highlightNew: true };
    const galleryDefaults = { open: "home", order: "custom", group: "both", sort: "taken", dir: "asc", size: "medium", allow: false };
    assert.deepEqual(await call("settings"), {
      mode:"supabase",uploadsOpen:false,guestAlbumVisible:false,maxPerHousehold:20,driveFolder:null,manualOrder:[],
      guestAlbumBeforeRsvp: false, guestAlbumAfterRsvp: false,
      uploadsBeforeRsvp: false, uploadsAfterRsvp: false, uploadPreferences: defaultUploadPreferences,
      albumPreferences: albumDefaults, galleryPreferences: galleryDefaults, albums: [],
    });
    const gallery = { open: "all", order: "recent", group: "day", sort: "upload", dir: "desc", size: "large", allow: true };
    const saveGallery = galleryPreferences => call("settings", { patch: { galleryPreferences } });
    for (const invalid of [null, [], {}, { ...gallery, extra: true }, { ...gallery, open: null },
      { ...gallery, order: "shuffle" }, { ...gallery, group: "name" }, { ...gallery, sort: "manual" },
      { ...gallery, dir: "up" }, { ...gallery, size: "huge" }, { ...gallery, allow: "true" }]) {
      await assert.rejects(saveGallery(invalid), { code: "PT400" });
    }
    const beforeGallery = await call("settings");
    assert.deepEqual(await saveGallery(gallery), { ...beforeGallery, galleryPreferences: gallery });
    const otherSave = await call("settings", { patch: { albumPreferences: albumDefaults } });
    assert.deepEqual(otherSave.galleryPreferences, gallery, "access and moderation edits keep the gallery settings");
    await saveGallery(galleryDefaults);
    const household = randomUUID(), secondHousehold = randomUUID();
    await db.exec("RESET ROLE");
    await db.exec("UPDATE public.event_settings SET is_published = true WHERE id = 1");
    await db.query(`INSERT INTO public.households (id, household_name, planning_group_id, invite_code)
      VALUES ($1, 'Legacy photo household', 'general', 'JKLMNPQR'),
        ($2, 'Legacy retry household', 'general', 'KLMNPQRS')`, [household, secondHousehold]);
    await db.query(`INSERT INTO public.guests (household_id, first_name)
      VALUES ($1, 'Photo guest'), ($2, 'Retry guest')`, [household, secondHousehold]);
    await db.exec("SET ROLE service_role");
    await assert.rejects(reserve(household), /collection is closed/);
    await assert.rejects(call("settings", {patch:{maxPerHousehold:null}}), /invalid photo settings/i);
    await assert.rejects(call("settings", {patch:{driveFolder:{id:"bad?",name:"bad"}}}), /invalid drive folder/i);
    await call("settings", {patch:{uploadsOpen:true,maxPerHousehold:1}});
    await assert.rejects(reserve(household,{type:"image/svg+xml"}), /invalid photo reservation/i);
    await assert.rejects(reserve(household,{size:8388609}), /photo is too large/i);
    await assert.rejects(reserve(household,{path:"photo/../escape"}), /invalid photo destination/i);
    for (const uploadPreferences of [null, {}, [], { guestConcurrency: 0 }, { guestConcurrency: "2" }, { maxBytes: 8388609 },
      { convertHeic: 0 }, { resizeOversized: null }, { driveFolder: null }]) {
      await assert.rejects(call("settings", { patch: { uploadPreferences } }), /invalid photo settings/i);
    }
    const first = await reserve(household, { size: 6291456 });
    assert.equal(first.status,"reserved");
    assert.deepEqual(await call("list"),[]);
    assert.deepEqual(await call("list",{includeReserved:true}),[first]);
    assert.deepEqual(await call("list",{householdId:household,includeReserved:true}),[first]);
    await assert.rejects(reserve(household), /household photo limit reached/i);
    const savedUploadPreferences = await call("settings", { patch: { uploadPreferences: { guestConcurrency: 1, maxBytes: 2097152 } } });
    assert.deepEqual(savedUploadPreferences.uploadPreferences,
      { ...defaultUploadPreferences, guestConcurrency: 1, maxBytes: 2097152 });
    const secondUploadPatch = await call("settings", { patch: { uploadPreferences: { resizeOversized: false } } });
    assert.deepEqual(secondUploadPatch.uploadPreferences, { ...savedUploadPreferences.uploadPreferences, resizeOversized: false });
    assert.equal(secondUploadPatch.maxPerHousehold, 1);
    for (const householdId of [secondHousehold, null]) {
      await assert.rejects(reserve(householdId, { size: 2097153 }), /photo is too large/i);
    }
    await assert.rejects(call("approve",{id:first.id}), /photo upload is incomplete/i);
    await assert.rejects(call("hide",{id:first.id}), /photo has not been approved/i);
    const pending = await call("finish",{id:first.id});
    assert.equal(pending.status,"pending");
    assert.equal(pending.size, 6291456, "lowering the maximum keeps earlier reservations usable");
    await call("settings", { patch: { uploadPreferences: defaultUploadPreferences } });
    assert.deepEqual(await call("finish",{id:first.id}),pending);
    assert.deepEqual(await call("list",{approvedOnly:true}),[]);
    await assert.rejects(call("unhide",{id:first.id}), /photo has not been approved/i);
    const approved = await call("approve",{id:first.id});
    assert.equal(approved.status,"approved");
    assert.deepEqual(await call("list",{approvedOnly:true}),[approved]);
    assert.deepEqual(await call("approve",{id:first.id}),approved);
    const hidden = {...approved,status:"hidden"};
    assert.deepEqual(await call("hide",{id:first.id}),hidden);
    assert.deepEqual(await call("hide",{id:first.id}),hidden);
    assert.deepEqual(await call("list"),[hidden]);
    assert.deepEqual(await call("list",{approvedOnly:true}),[]);
    await assert.rejects(reserve(household), /household photo limit reached/i);
    assert.deepEqual(await call("unhide",{id:first.id}),approved);
    assert.deepEqual(await call("unhide",{id:first.id}),approved);

    const firstOperation = { id: first.id, token: randomUUID() };
    await assert.rejects(call("delete_mark", firstOperation), /operation is unavailable/i);
    await call("lock", firstOperation);
    await assert.rejects(call("delete_drive_done", firstOperation), /deletion has not started/i);
    await assert.rejects(call("delete_finalize", firstOperation), /deletion is incomplete/i);
    const deletingFirst = await call("delete_mark", firstOperation);
    assert.equal(typeof deletingFirst.trashedAt, "string");
    assert.deepEqual(deletingFirst, { ...approved, trashedAt: deletingFirst.trashedAt });
    assert.deepEqual(await call("list"), []);
    assert.deepEqual(await call("list", { approvedOnly: true }), []);
    assert.deepEqual(await call("list", { householdId: household, includeReserved: true }), []);
    for (const flag of ["includeDeleting", "deletingOnly"]) {
      assert.deepEqual(await call("list", { [flag]: true }), [deletingFirst]);
      assert.deepEqual(await call("list", { householdId: household, [flag]: true }), []);
      assert.deepEqual(await call("list", { approvedOnly: true, [flag]: true }), []);
    }
    assert.equal(await call("row", { id: first.id }), null);
    assert.deepEqual(await call("row", { id: first.id, includeDeleting: true }), deletingFirst);
    assert.deepEqual(await call("delete_mark", firstOperation), deletingFirst);
    for (const action of ["finish", "approve", "hide", "unhide", "thumbnail_ready"])
      await assert.rejects(call(action, { ...firstOperation, size: 1234 }), /deletion is in progress/i);
    for (const action of ["delete", "trash_mark", "trash_done", "restore_trash"])
      await assert.rejects(call(action, firstOperation), /unknown photo operation/i);
    const freedSlot = await reserve(household);
    assert.equal(freedSlot.status, "reserved");
    const slotOperation = { id: freedSlot.id, token: randomUUID() };
    await call("lock", slotOperation);
    await assert.rejects(call("delete_mark", slotOperation), /upload is incomplete/i);
    await call("unlock", slotOperation);
    await assert.rejects(call("delete_finalize", { ...firstOperation, token: randomUUID() }), /operation is unavailable/i);
    assert.deepEqual(await call("delete_finalize", firstOperation), deletingFirst);
    assert.equal(await call("row", { id: first.id, includeDeleting: true }), null);
    assert.deepEqual(await call("list", { includeDeleting: true }), []);

    const abandoned = await reserve(secondHousehold);
    await db.exec("RESET ROLE");
    await db.query("UPDATE app_private.rsvp_photos SET uploaded_at=now()-interval '2 days' WHERE id=$1",[abandoned.id]);
    await db.exec("SET ROLE service_role");
    assert.equal((await call("expired"))[0].id,abandoned.id);
    assert.deepEqual(await call("list",{householdId:secondHousehold,includeReserved:true}),[]);
    await assert.rejects(call("finish",{id:abandoned.id}), /reservation is unavailable/i);
    assert.equal((await reserve(secondHousehold)).status,"reserved");

    const envelope={iv:"synthetic",encrypted:"sealed"};
    assert.equal(await call("credential"),null);
    await assert.rejects(call("credential",{value:"invalid"}), /invalid photo credential/i);
    assert.deepEqual(await call("credential",{value:envelope,expected:null}),envelope);
    await assert.rejects(call("credential",{value:null,expected:null}), /photo credential changed/i);
    await assert.rejects(call("credential",{value:null,expected:envelope,expectedDriveFolder:"stale"}), /photo credential changed/i);
    assert.deepEqual(await call("credential"),envelope);
    assert.equal(await call("credential",{value:null,expected:envelope,expectedDriveFolder:null}),null);
    assert.equal(Object.hasOwn(await call("settings"),"driveCredential"),false);

    await call("settings",{patch:{mode:"drive-copy",driveFolder:{id:"folder_123",name:"Synthetic folder"}}});
    await assert.rejects(reserve(null), /photo settings changed/i);
    await assert.rejects(reserve(null,{mode:"drive-copy",driveFolder:"stale"}), /drive folder changed/i);
    const copy = await reserve(null,{mode:"drive-copy",driveFolder:"folder_123"});
    const copyTarget = { id: copy.id, driveId: "drive_file", driveFolder: "folder_123" };
    await assert.rejects(call("drive_ref",copyTarget), /unavailable for drive copy/i);
    await call("finish",{id:copy.id});
    await assert.rejects(call("approve",{id:copy.id}), /photo upload is incomplete/i);
    await assert.rejects(call("drive_ref",copyTarget), /unavailable for drive copy/i);
    await call("credential", { value: envelope, expected: null });
    assert.equal((await call("drive_ref",copyTarget)).driveId,"drive_file");
    assert.equal((await call("drive_ref",{id:copy.id,driveId:"retry_file",driveFolder:"folder_123"})).driveId,"drive_file");
    assert.equal((await call("approve",{id:copy.id})).status,"approved");
    const beforeDisconnect = await call("settings");
    await assert.rejects(call("drive_disconnect", { expected: null }), /photo credential changed/i);
    assert.equal(await call("drive_disconnect", { expected: envelope }), false);
    assert.deepEqual(await call("settings"), beforeDisconnect);
    assert.deepEqual(await call("credential"), envelope);

    const copyOperation = { id: copy.id, token: randomUUID() };
    const activeCopy = await call("lock", copyOperation);
    const deletingCopy = await call("delete_mark", copyOperation);
    assert.deepEqual(deletingCopy, { ...activeCopy, trashedAt: deletingCopy.trashedAt, trashDrivePending: true });
    assert.equal(await call("drive_disconnect", { expected: envelope }), false);
    await assert.rejects(call("delete_finalize", copyOperation), /deletion is incomplete/i);
    await db.exec("RESET ROLE");
    await db.query("UPDATE app_private.rsvp_photos SET operation_expires_at=now()-interval '1 second' WHERE id=$1", [copy.id]);
    await db.exec("SET ROLE service_role");
    const retryCopy = { id: copy.id, token: randomUUID() };
    assert.deepEqual(await call("lock", retryCopy), deletingCopy);
    await assert.rejects(call("delete_drive_done", copyOperation), /operation is unavailable/i);
    assert.deepEqual(await call("delete_mark", retryCopy), deletingCopy);
    const driveDone = { ...deletingCopy, trashDrivePending: false };
    assert.deepEqual(await call("delete_drive_done", retryCopy), driveDone);
    assert.deepEqual(await call("delete_drive_done", retryCopy), driveDone);
    assert.deepEqual(await call("delete_mark", retryCopy), driveDone);
    await assert.rejects(call("delete_finalize", copyOperation), /operation is unavailable/i);
    assert.deepEqual(await call("delete_finalize", retryCopy), driveDone);

    await call("settings",{patch:{mode:"drive-only"}});
    const direct = await reserve(null,{mode:"drive-only",path:null,driveId:"direct_file",driveFolder:"folder_123"});
    assert.equal((await call("finish",{id:direct.id})).driveId,"direct_file");
    assert.equal((await call("approve",{id:direct.id})).status,"approved");
    const hiddenDirect = await call("hide",{id:direct.id});
    assert.equal(hiddenDirect.status,"hidden");
    assert.equal(hiddenDirect.driveId,"direct_file");
    const directOperation = { id: direct.id, token: randomUUID() };
    const reverse = { ...directOperation, path: direct.id + "/original.jpg", driveId: direct.driveId, driveFolder: direct.driveFolder };
    const reverseReceipt = { ...reverse, checksum: "b".repeat(64) };
    await assert.rejects(call("move_supabase_stage", reverse), /operation is unavailable/i);
    await call("lock", directOperation);
    await assert.rejects(call("move_supabase_commit", reverseReceipt), /Supabase destination is unavailable/i);
    await assert.rejects(call("move_supabase_stage", { ...reverse, path: randomUUID() + "/original.jpg" }), /staging path is unavailable/i);
    await assert.rejects(call("move_supabase_stage", { ...reverse, path: direct.id + "/../original.jpg" }), /staging path is unavailable/i);
    await assert.rejects(call("move_supabase_stage", { ...reverse, driveFolder: "wrong_folder" }), /Supabase destination is unavailable/i);
    const stagedDirect = { ...hiddenDirect, stagedSupabasePath: reverse.path };
    assert.deepEqual(await call("move_supabase_stage", reverse), stagedDirect);
    assert.deepEqual(await call("move_supabase_stage", reverse), stagedDirect);
    await assert.rejects(call("move_supabase_stage", { ...reverse, path: direct.id + "/different.jpg" }), /staging path is unavailable/i);
    await assert.rejects(call("move_supabase_commit", { ...reverseReceipt, checksum: "bad" }), /Supabase destination is unavailable/i);
    const supabaseDirect = { ...hiddenDirect, mode: "supabase", path: reverse.path, driveCleanupChecksum: reverseReceipt.checksum };
    assert.deepEqual(await call("move_supabase_commit", reverseReceipt), supabaseDirect);
    await assert.rejects(call("move_commit", reverseReceipt), /Drive destination or thumbnail is unavailable/i);
    await assert.rejects(call("move_clean", directOperation), /Drive cleanup is pending/i);
    const cleanedDirect = { ...supabaseDirect, driveId: null, driveFolder: null, driveCleanupChecksum: null };
    assert.deepEqual(await call("move_drive_clean", directOperation), cleanedDirect);
    assert.deepEqual(await call("move_drive_clean", directOperation), cleanedDirect);
    const deletingDirect = await call("delete_mark", directOperation);
    assert.deepEqual(deletingDirect, { ...cleanedDirect, trashedAt: deletingDirect.trashedAt });
    assert.deepEqual(await call("delete_finalize", directOperation), deletingDirect);
    assert.equal(await call("row", { id: direct.id, includeDeleting: true }), null);
    await assert.rejects(call("delete_finalize", directOperation), /operation is unavailable/i);

    const recovering = await reserve(null, {
      mode: "drive-only", path: null, driveId: "recovery_file", driveFolder: "folder_123",
    });
    const sync = { id: recovering.id, token: randomUUID(), driveId: recovering.driveId, driveFolder: recovering.driveFolder };
    await db.exec("RESET ROLE");
    await db.query("UPDATE app_private.rsvp_photos SET uploaded_at=now()-interval '2 days' WHERE id=$1", [recovering.id]);
    await db.exec("SET ROLE service_role");
    await assert.rejects(call("finish", { id: sync.id }), /reservation is unavailable/i);
    await assert.rejects(call("sync_finish", sync), /operation is unavailable/i);
    await call("lock", sync);
    await assert.rejects(call("sync_finish", { ...sync, driveId: "wrong_file" }), /drive reservation is unavailable/i);
    await assert.rejects(call("sync_finish", { ...sync, driveFolder: "wrong_folder" }), /drive reservation is unavailable/i);
    const recovered = await call("sync_finish", sync);
    assert.equal(recovered.status, "pending");
    assert.equal(recovered.driveId, recovering.driveId);
    assert.equal(recovered.path, null);
    assert(!(await call("expired")).some(photo => photo.id === recovered.id));
    await assert.rejects(call("sync_finish", sync), /drive reservation is unavailable/i);
    assert.equal(await call("drive_disconnect", { expected: envelope }), false);
    await call("delete_mark", sync);
    await call("delete_drive_done", sync);
    await call("delete_finalize", sync);
    const prior = await call("settings");
    assert.equal(await call("drive_disconnect", { expected: envelope }), true);
    assert.equal(await call("credential"), null);
    assert.deepEqual(await call("settings"), { ...prior, mode: "supabase", driveFolder: null });
    const movable = await reserve(null);
    const locked = { id: movable.id, token: randomUUID() };
    const contender = { id: movable.id, token: randomUUID() };
    const target = { ...locked, driveId: "move_file", driveFolder: "folder_123" };
    const receipt = { ...target, checksum: "a".repeat(64) };
    assert.deepEqual(await call("lock", locked), movable);
    await assert.rejects(call("lock", contender), /operation in progress/i);
    await call("unlock", contender);
    await assert.rejects(call("lock", contender), /operation in progress/i);
    await assert.rejects(call("thumbnail_ready", { ...locked, size: 1234 }), /thumbnail is unavailable/i);
    await assert.rejects(call("move_ref", target), /destination is unavailable/i);
    await assert.rejects(call("sync_finish", target), /drive reservation is unavailable/i);
    await call("finish", { id: movable.id });
    await call("approve", { id: movable.id });
    const beforeMove = await call("hide", { id: movable.id });
    await call("settings", { patch: { driveFolder: prior.driveFolder } });
    await assert.rejects(call("move_ref", target), /destination is unavailable/i);
    await call("credential", { value: envelope, expected: null });
    await assert.rejects(call("move_ref", { ...target, driveFolder: "wrong_folder" }), /destination is unavailable/i);
    const withReference = await call("move_ref", target);
    assert.deepEqual(withReference, { ...beforeMove, driveId: target.driveId, driveFolder: target.driveFolder });
    assert.equal(await call("drive_disconnect", { expected: envelope }), false);
    await assert.rejects(call("move_ref", { ...target, driveId: "other_file" }), /destination is unavailable/i);
    await assert.rejects(call("move_commit", receipt), /destination or thumbnail is unavailable/i);
    await assert.rejects(call("thumbnail_ready", { ...locked, size: 524289 }), /thumbnail is unavailable/i);
    await assert.rejects(call("thumbnail_ready", { ...contender, size: 1234 }), /operation is unavailable/i);
    assert.deepEqual(await call("thumbnail_ready", { ...locked, size: 1234 }), { ...withReference, thumbnailSize: 1234 });
    const capture = { takenAt: "2024-02-29T13:15:23", captureChecked: true };
    assert.deepEqual(await call("thumbnail_ready", { ...locked, size: 1234, takenAt: null }), {
      ...withReference, thumbnailSize: 1234, takenAt: null, captureChecked: true,
    });
    const dimensions = { width: 3000, height: 4000 };
    await assert.rejects(call("thumbnail_ready", { ...locked, size: 1234, width: 8193, height: 1 }),
      /rsvp_photo_image_dimensions/);
    assert.deepEqual(await call("thumbnail_ready", { ...locked, ...dimensions, size: 1234 }), {
      ...withReference, thumbnailSize: 1234, captureChecked: true, ...dimensions,
    });
    assert.deepEqual(await call("thumbnail_ready", { ...locked, size: 1234, takenAt: capture.takenAt }), {
      ...withReference, thumbnailSize: 1234, ...capture, ...dimensions,
    });
    for (const change of [{ checksum: "wrong" }, { driveId: "wrong_file" }, { driveFolder: "wrong_folder" }])
      await assert.rejects(call("move_commit", { ...receipt, ...change }), /destination or thumbnail is unavailable/i);
    const committed = await call("move_commit", receipt);
    assert.deepEqual(committed, {
      ...withReference, ...capture, ...dimensions, mode: "drive-only", path: null, thumbnailSize: 1234,
      retiredPath: movable.path, moveChecksum: receipt.checksum,
    });
    assert(!(await call("list", { approvedOnly: true })).some(photo => photo.id === committed.id));
    await assert.rejects(call("move_clean", contender), /operation is unavailable/i);
    const cleaned = await call("move_clean", locked);
    assert.deepEqual(cleaned, { ...committed, retiredPath: null, moveChecksum: null });
    assert.deepEqual(await call("move_clean", locked), cleaned);
    await call("unlock", locked);
    assert.deepEqual(await call("lock", contender), cleaned);
    await db.exec("RESET ROLE");
    await db.query("UPDATE app_private.rsvp_photos SET operation_expires_at=now()-interval '1 minute' WHERE id=$1", [movable.id]);
    await db.exec("SET ROLE service_role");
    await assert.rejects(call("thumbnail_ready", { ...contender, size: 1234 }), /operation is unavailable/i);
    assert.deepEqual(await call("lock", locked), cleaned);
    await call("unlock", locked);

    await db.exec("RESET ROLE");
    await signIn(db);
    await db.exec("RESET ROLE");
    const adminId = (await db.query("SELECT auth.uid() AS id")).rows[0].id;
    await db.query("UPDATE public.admins SET name = 'Óli Ægir' WHERE user_id = $1", [adminId]);
    await db.exec(`UPDATE public.event_settings SET event_name = 'Føroyar / Reunión', is_published = true WHERE id = 1;
      INSERT INTO public.households (household_name, planning_group_id, invite_code)
        VALUES ('Oak family', 'general', 'ABCDEFGH'), ('River family', 'general', 'HGFEDCBA');
      INSERT INTO public.guests (household_id, first_name, last_name)
        SELECT id, 'Alex', 'Example' FROM public.households WHERE household_name IN ('Oak family', 'River family');
      INSERT INTO public.guests (household_id, first_name)
        SELECT id, 'Second guest' FROM public.households WHERE household_name = 'River family';`);
    const [{ id: oak }, { id: river }] = (await db.query(
      "SELECT id FROM public.households WHERE household_name IN ('Oak family', 'River family') ORDER BY household_name")).rows;
    await db.exec("SET ROLE service_role");
    await call("settings", { patch: { mode: "supabase" } });
    const reserveNamed = extra => call("reserve_named", {
      id: randomUUID(), mode: "supabase", type: "image/png", size: 100, ...extra,
    });
    await assert.rejects(reserveNamed({ adminId: randomUUID() }), /forbidden/);
    const organizerPhoto = await reserveNamed({ adminId, name: "spoofed", path: "spoofed" });
    assert.equal(organizerPhoto.householdId, null);
    assert.equal(organizerPhoto.householdName, "Føroyar / Reunión");
    assert.equal(organizerPhoto.guestName, "Óli Ægir");
    assert.match(organizerPhoto.name, /^Foroyar-Reunion_Oli-Aegir_\d{8}T\d{12}Z\.png$/);
    assert.equal(organizerPhoto.path, `${organizerPhoto.id}/${organizerPhoto.name}`);
    const repeated = await reserveNamed({ adminId });
    assert.notEqual(repeated.path, organizerPhoto.path);
    const oakPhoto = await reserveNamed({ householdId: oak });
    assert.equal(oakPhoto.guestName, "Alex Example");
    assert.match(oakPhoto.name, /^Oak-family_Alex-Example_\d{8}T\d{12}Z\.png$/);
    const riverPhoto = await reserveNamed({ householdId: river, adminId });
    assert.equal(riverPhoto.guestName, "Guest");
    assert.match(riverPhoto.name, /^River-family_Guest_\d{8}T\d{12}Z\.png$/);

    await db.exec("RESET ROLE");
    const [riverFirst, riverSecond] = (await db.query(
      "SELECT id FROM public.guests WHERE household_id = $1 ORDER BY first_name", [river])).rows.map(guest => guest.id);
    const oakGuest = (await db.query("SELECT id FROM public.guests WHERE household_id = $1", [oak])).rows[0].id;
    await db.query("UPDATE public.households SET primary_guest_id = $1 WHERE id = $2", [riverSecond, river]);
    await db.query(`INSERT INTO public.household_contacts
      (household_id, guest_id, contact_type, contact_value, preferred_method, is_household_primary)
      VALUES ($1, $2, 'email', 'alex@example.invalid', 'email', true)`, [river, riverFirst]);
    await db.exec("SET ROLE service_role");
    const roster = await call("guest_photographers", { householdId: river, guest: true });
    assert.equal(roster.primaryGuestId, riverFirst);
    assert.deepEqual(new Set(roster.photographers.map(person => person.id)), new Set([riverFirst, riverSecond]));
    assert.equal(roster.photographers.find(person => person.id === riverFirst).name, "Alex Example");
    await call("settings", { patch: { maxPerHousehold: 2 } });
    await assert.rejects(reserveNamed({ householdId: river, photographerId: oakGuest }), { code: "PT400" });
    await assert.rejects(reserveNamed({ adminId, photographerId: riverFirst }), { code: "PT400" });
    const attributed = await reserveNamed({ householdId: river, photographerId: riverSecond });
    assert.match(attributed.name, /^River-family_Second-guest_/);
    assert.equal(attributed.guestName, "Second guest");
    const guestOperation = { id: attributed.id, token: randomUUID() };
    const changePhotographer = { ...guestOperation, householdId: river, photographerId: riverFirst };
    await call("lock", guestOperation);
    await assert.rejects(call("guest_edit_photographer", changePhotographer), { code: "PT403" });
    await call("finish", { id: attributed.id, guest: true });
    await call("edit_metadata", { id: attributed.id, expectedRevision: 0, metadata: { comment: "Organizer caption" } });
    await assert.rejects(call("guest_edit_photographer", { ...changePhotographer, token: randomUUID() }), { code: "PT409" });
    await assert.rejects(call("guest_edit_photographer", { ...changePhotographer, photographerId: oakGuest }), { code: "PT400" });
    await assert.rejects(call("delete_mark", { ...guestOperation, householdId: oak }), { code: "PT403" });
    const reassigned = await call("guest_edit_photographer", changePhotographer);
    assert.deepEqual(reassigned.displayMetadata, { comment: "Organizer caption", guestName: "Alex Example" });
    assert.equal(reassigned.metadataRevision, 2);
    assert.equal(reassigned.path, attributed.path);
    assert.equal((await call("guest_edit_photographer", changePhotographer)).metadataRevision, 2);
    await call("approve", guestOperation);
    await assert.rejects(call("guest_edit_photographer", changePhotographer), { code: "PT403" });
    await assert.rejects(call("delete_mark", { ...guestOperation, householdId: river }), { code: "PT403" });
    await call("delete_mark", guestOperation);
    await call("delete_finalize", guestOperation);

    const mistaken = await reserveNamed({ householdId: river, photographerId: riverFirst });
    await call("finish", { id: mistaken.id, guest: true });
    const guestDelete = { id: mistaken.id, token: randomUUID(), householdId: river };
    await call("lock", guestDelete);
    await call("delete_mark", guestDelete);
    await assert.rejects(call("approve", guestDelete), { code: "PT409" });
    await call("delete_finalize", guestDelete);
    assert.equal(await call("row", { id: mistaken.id }), null);
    await call("settings", { patch: { maxPerHousehold: 1 } });

    // An existing installation has only the shared legacy photo preferences set.
    await db.exec("RESET ROLE");
    await db.exec(`UPDATE app_private.rsvp_photo_settings SET guest_album_visible = true,
      uploads_open = true, uploads_before_rsvp = NULL, uploads_after_rsvp = NULL`);
    await db.query(`UPDATE public.households SET rsvp_state = 'locked', food_interest = true,
      food_confirmed = true, food_confirmed_at = now() WHERE id = $1`, [oak]);
    await db.exec("SET ROLE service_role");
    const albumAccess = (householdId, guest = true) => call("album_access", { householdId, guest });
    const uploadAccess = (householdId, guest = true) => call("upload_access", { householdId, guest });
    const legacyAlbum = await call("settings");
    assert.equal(legacyAlbum.guestAlbumBeforeRsvp, true);
    assert.equal(legacyAlbum.guestAlbumAfterRsvp, true);
    assert.equal(legacyAlbum.uploadsBeforeRsvp, true);
    assert.equal(legacyAlbum.uploadsAfterRsvp, true);
    await assert.rejects(call("settings", { patch: { guestAlbumBeforeRsvp: null } }), { code: "PT400" });
    await assert.rejects(call("settings", { patch: { guestAlbumAfterRsvp: "true" } }), { code: "PT400" });
    await assert.rejects(call("settings", { patch: { uploadsBeforeRsvp: null } }), { code: "PT400" });
    await assert.rejects(call("settings", { patch: { uploadsAfterRsvp: "true" } }), { code: "PT400" });
    await assert.rejects(call("settings", { patch: { uploadsOpen: true, uploadsAfterRsvp: false } }), { code: "PT400" });
    assert.equal(await albumAccess(null), false, "a guest must have a verified household");
    assert.equal(await albumAccess(randomUUID()), false, "unknown households have no access");
    assert.equal(await uploadAccess(null), false);
    assert.equal(await uploadAccess(randomUUID()), false);

    const beforeOnly = await call("settings", { patch: { guestAlbumAfterRsvp: false } });
    assert.equal(beforeOnly.guestAlbumBeforeRsvp, true);
    assert.equal(beforeOnly.guestAlbumAfterRsvp, false);
    assert.equal(beforeOnly.uploadsOpen, legacyAlbum.uploadsOpen);
    assert.equal(beforeOnly.maxPerHousehold, legacyAlbum.maxPerHousehold);
    assert.equal(await albumAccess(oak), true, "locked RSVP and confirmed food are not an RSVP submission");
    assert.equal(await albumAccess(null, false), true, "Sample Preview uses the before-submission policy");
    const beforeUploads = await call("settings", { patch: { uploadsAfterRsvp: false, maxPerHousehold: 2 } });
    assert.equal(beforeUploads.uploadsBeforeRsvp, true);
    assert.equal(beforeUploads.uploadsAfterRsvp, false);
    assert.equal(await uploadAccess(oak), true, "locked RSVP and confirmed food do not end the before-upload stage");
    assert.equal(await uploadAccess(null, false), true);
    assert.equal((await call("finish", { id: oakPhoto.id, guest: true })).status, "pending");
    const inFlight = await reserveNamed({ householdId: oak });
    const organizerRecovery = await reserveNamed({ householdId: river });
    // The master event setting wins over both per-stage switches. Existing
    // files, pending reservations and detailed settings remain unchanged.
    const unchangedSettings = await call("settings");
    await db.exec("RESET ROLE; UPDATE public.event_settings SET photos_enabled=false; SET ROLE service_role");
    for (const [id, guest] of [[oak, true], [oak, false], [null, false]]) {
      assert.equal(await albumAccess(id, guest), false);
      assert.equal(await uploadAccess(id, guest), false);
    }
    await assert.rejects(call("guest_photographers", { householdId: oak, guest: true }), { code: "PT403" });
    await assert.rejects(reserveNamed({ householdId: oak }), { code: "PT403" });
    await assert.rejects(call("finish", { id: inFlight.id, guest: true }), { code: "PT403" });
    assert.deepEqual(await call("row", { id: inFlight.id }), inFlight);
    assert.deepEqual(await call("row", { id: organizerPhoto.id }), organizerPhoto);
    assert.deepEqual(await call("settings"), unchangedSettings);
    await db.exec("RESET ROLE; UPDATE public.event_settings SET photos_enabled=true; SET ROLE service_role");
    assert.equal(await albumAccess(oak), true);
    assert.equal(await uploadAccess(oak), true);
    await db.exec("RESET ROLE");
    await db.query(`INSERT INTO public.rsvp_submissions
      (household_id, submission_number, request_id, submission_snapshot, source)
      VALUES ($1, 1, gen_random_uuid(), '{}'::jsonb, 'admin')`, [oak]);
    await db.exec("SET ROLE service_role");
    assert.equal(await albumAccess(oak), false, "a saved organizer submission ends before-only access");
    assert.equal(await albumAccess(river), true, "a submission cannot change another household’s access");
    assert.equal(await uploadAccess(oak), false);
    assert.equal(await uploadAccess(river), true);
    assert.equal(await uploadAccess(oak, false), false);
    await assert.rejects(reserveNamed({ householdId: oak }), { code: "PT403" });
    await assert.rejects(call("finish", { id: inFlight.id, guest: true }), { code: "PT403" });
    assert.equal((await call("row", { id: inFlight.id })).status, "reserved");
    assert.equal((await call("finish", { id: oakPhoto.id, guest: true })).status, "pending", "retries can read completed receipts");
    const afterOnly = await call("settings", { patch: { guestAlbumBeforeRsvp: false, guestAlbumAfterRsvp: true } });
    assert.equal(afterOnly.guestAlbumVisible, true);
    assert.equal(await albumAccess(oak), true);
    assert.equal(await albumAccess(river), false);
    assert.equal(await albumAccess(null, false), false);
    const afterUploads = await call("settings", { patch: { uploadsBeforeRsvp: false, uploadsAfterRsvp: true } });
    assert.equal(afterUploads.uploadsOpen, true);
    assert.equal(await uploadAccess(oak), true);
    assert.equal(await uploadAccess(river), false);
    assert.equal(await uploadAccess(null, false), false);
    assert.equal((await call("finish", { id: inFlight.id, guest: true })).status, "pending");
    await assert.rejects(reserveNamed({ householdId: oak }), /household photo limit reached/i);
    assert.equal((await call("finish", { id: organizerRecovery.id, guest: false })).status, "pending",
      "an authorized organizer can recover an existing upload while its guest stage is closed");
    await exerciseAlbums({ call, db, albumDefaults, oak, river, reserveNamed, otherPhoto: oakPhoto.id });
    await db.exec("RESET ROLE");
    await db.exec("UPDATE public.event_settings SET event_name = 'Different event', is_published = false WHERE id = 1");
    await db.exec("SET ROLE service_role");
    assert.equal(await albumAccess(oak), false, "unpublished events do not expose guest albums");
    assert.equal(await albumAccess(oak, false), true, "organizer previews work with an unpublished event");
    assert.equal(await uploadAccess(oak), false);
    assert.equal(await uploadAccess(oak, false), true);
    const albumClosed = await call("settings", { patch: { guestAlbumVisible: false } });
    assert.equal(albumClosed.guestAlbumBeforeRsvp, false);
    assert.equal(albumClosed.guestAlbumAfterRsvp, false);
    assert.equal(await albumAccess(oak, false), false);
    assert.deepEqual(await call("row", { id: organizerPhoto.id }), organizerPhoto);
    const existing = await call("row", { id: freedSlot.id });
    assert.equal(existing.name, "test.jpg");
    assert.equal(existing.path, freedSlot.path);
    assert.equal(existing.householdName, null);

    const copyPlan = { providers: ["supabase", "disk", "drive"], primary: "supabase",
      approach: "copy-approval", targets: ["disk", "drive"] };
    const keepPlan = { providers: ["disk"], primary: "disk", approach: "keep", targets: [] };
    const savePlan = storagePlan => call("settings", { patch: { storagePlan } });
    for (const plan of [null, { ...copyPlan, providers: {} }, { ...copyPlan, primary: "unknown" },
      { ...copyPlan, providers: ["supabase", "disk", "disk"] }, { ...copyPlan, targets: ["supabase"] },
      { ...copyPlan, approach: "move-approval" }, { ...copyPlan, approach: "keep" }, { ...copyPlan, targets: [] }])
      await assert.rejects(savePlan(plan), /invalid photo settings/i);
    await call("settings", { patch: { driveFolder: null } });
    await assert.rejects(savePlan(copyPlan), /choose a folder/i);
    await call("settings", { patch: { driveFolder: { id: "plan_folder", name: "Example" } } });
    assert.deepEqual((await savePlan(copyPlan)).storagePlan, copyPlan);
    await assert.rejects(call("settings", { patch: { mode: "supabase" } }), /use the storage plan/i);
    await assert.rejects(reserveNamed({ adminId }), /settings changed/i);
    const reservePlan = (storagePlan, extra = {}) => reserveNamed({ adminId, mode: "planned", storagePlan, ...extra });
    await assert.rejects(reservePlan(keepPlan), /settings changed/i);
    await assert.rejects(reservePlan(copyPlan, { driveFolder: "other_folder" }), /drive folder changed/i);
    const multi = await reservePlan(copyPlan, { driveFolder: "plan_folder" });
    assert.deepEqual(multi.storagePlan, copyPlan);
    assert.equal(multi.path, null);
    assert.deepEqual(multi.storageState, { copies: [], staged: ["supabase"], autoDone: false, cleanup: null });

    const planOperation = { id: multi.id, token: randomUUID() };
    const changeStorage = (operation, storageState, extras = {}) => call("storage_update", { ...operation, storageState, ...extras });
    await assert.rejects(changeStorage(planOperation, multi.storageState), /operation is unavailable/i);
    await call("lock", planOperation);
    await assert.rejects(call("finish", planOperation), /automatic copies are incomplete/i);
    let store = { ...multi.storageState, copies: ["supabase"], staged: [] };
    await assert.rejects(changeStorage(planOperation, { ...store, copies: ["supabase", "disk"] }), /stage new copies/i);
    await changeStorage(planOperation, store);
    await assert.rejects(call("finish", { id: multi.id }), /automatic copies are incomplete/i);
    await call("finish", planOperation);
    await savePlan(keepPlan);
    assert.equal(await call("drive_disconnect", { expected: envelope }), false, "a pending row can still need Drive after a settings change");
    assert.deepEqual((await call("row", { id: multi.id })).storagePlan, copyPlan);
    await assert.rejects(call("approve", planOperation), /automatic copies are incomplete/i);
    store = { ...store, staged: ["disk", "drive"] };
    await assert.rejects(changeStorage(planOperation, store), /drive reference does not match/i);
    await changeStorage(planOperation, store, { driveId: "plan_file", driveFolder: "plan_folder" });
    store = { ...store, copies: ["supabase", "disk", "drive"], staged: [], autoDone: true };
    await changeStorage(planOperation, store);
    assert.equal((await call("approve", planOperation)).status, "approved");
    assert.equal((await call("row", { id: multi.id })).driveId, "plan_file");
    await call("unlock", planOperation);

    const copyOnUpload = { providers: ["disk", "supabase"], primary: "disk", approach: "copy-upload", targets: ["supabase"] };
    await savePlan(copyOnUpload);
    const upload = await reservePlan(copyOnUpload);
    const uploadOperation = { id: upload.id, token: randomUUID() };
    await call("lock", uploadOperation);
    store = { ...upload.storageState, copies: ["disk"], staged: ["supabase"] };
    await changeStorage(uploadOperation, store);
    await assert.rejects(call("finish", uploadOperation), /automatic copies are incomplete/i);
    store = { ...store, copies: ["disk", "supabase"], staged: [], autoDone: true };
    await changeStorage(uploadOperation, store);
    assert.equal((await call("finish", uploadOperation)).status, "pending");

    const movePlan = { ...copyOnUpload, approach: "move-approval" };
    await savePlan(movePlan);
    const moving = await reservePlan(movePlan);
    const movingOperation = { id: moving.id, token: randomUUID() };
    await call("lock", movingOperation);
    store = { ...moving.storageState, copies: ["disk"], staged: ["supabase"] };
    await changeStorage(movingOperation, store);
    await call("finish", movingOperation);
    store = { ...store, copies: ["disk", "supabase"], staged: [] };
    await changeStorage(movingOperation, store);
    const cleanup = { keep: "supabase", remove: ["disk"], checksum: "a".repeat(64) };
    await assert.rejects(changeStorage(movingOperation, { ...store, copies: ["supabase"] }), /record cleanup/i);
    await assert.rejects(changeStorage(movingOperation, { ...store, cleanup }), /build a thumbnail/i);
    await call("thumbnail_ready", { ...movingOperation, size: 4321 });
    store = { ...store, autoDone: true, cleanup };
    await changeStorage(movingOperation, store);
    await assert.rejects(call("approve", movingOperation), /automatic copies are incomplete/i);
    await assert.rejects(changeStorage(movingOperation, { ...store, cleanup: null }), /pending photo cleanup/i);
    await changeStorage(movingOperation, { ...store, copies: ["supabase"], cleanup: null });
    const approvedMove = await call("approve", movingOperation);
    assert.equal(approvedMove.status, "approved");
    assert.equal(approvedMove.thumbnailSize, 4321);

    const adoptOperation = { id: organizerPhoto.id, token: randomUUID() };
    await assert.rejects(call("storage_adopt", adoptOperation), /operation is unavailable/i);
    await call("lock", adoptOperation);
    await assert.rejects(call("storage_adopt", adoptOperation), /complete the earlier photo operation/i);
    await call("finish", adoptOperation);
    const adopted = await call("storage_adopt", adoptOperation);
    assert.equal(adopted.path, organizerPhoto.path);
    assert.equal(adopted.mode, "planned");
    assert.equal(adopted.storagePlan, null);
    assert.deepEqual(adopted.storageState, { copies: ["supabase"], staged: [], autoDone: true, cleanup: null });

    const drivePlan = { providers: ["drive"], primary: "drive", approach: "keep", targets: [] };
    await savePlan(drivePlan);
    const plannedRecovery = await reservePlan(drivePlan, { driveId: "recovery_plan_file", driveFolder: "plan_folder" });
    const recoveryOperation = { id: plannedRecovery.id, token: randomUUID() };
    await db.exec("RESET ROLE");
    await db.query("UPDATE app_private.rsvp_photos SET uploaded_at=now()-interval '2 days' WHERE id=$1", [plannedRecovery.id]);
    await db.exec("SET ROLE service_role");
    await call("lock", recoveryOperation);
    await changeStorage(recoveryOperation, { ...plannedRecovery.storageState, copies: ["drive"], staged: [] });
    await assert.rejects(call("finish", recoveryOperation), /reservation is unavailable/i);
    await assert.rejects(call("finish", { ...recoveryOperation, driveId: "different_file", driveFolder: "plan_folder" }),
      /reservation is unavailable/i);
    assert.equal((await call("finish", { ...recoveryOperation, driveId: "recovery_plan_file", driveFolder: "plan_folder" })).status,
      "pending");

    const photoBeforeEdit = await call("row", { id: multi.id });
    const metadata = {
      householdName: "Corrected event", guestName: "Co-organizer", takenAt: "2026-12-11T23:55:06",
      comment: "Photo caption", showCaption: false,
    };
    const edit = { id: multi.id, expectedRevision: 0, metadata };
    assert.deepEqual(photoBeforeEdit.displayMetadata, {});
    for (const invalid of [{}, { path: "fake.jpg" }, { guestName: 2 }, { householdName: "a".repeat(121) },
      { comment: "a".repeat(1001) }, { showCaption: null }, { showCaption: "true" },
      { takenAt: "2026-02-30T12:00:00" }, { takenAt: "2026-12-11T23:55:06Z" }])
      await assert.rejects(call("edit_metadata", { ...edit, metadata: invalid }), { code: "PT400" });
    await assert.rejects(call("edit_metadata", { ...edit, id: riverPhoto.id }), { code: "PT404" });
    const edited = await call("edit_metadata", edit);
    assert.deepEqual(edited, { ...photoBeforeEdit, metadataRevision: 1, displayMetadata: metadata });
    await assert.rejects(call("edit_metadata", { ...edit, metadata: { comment: "Outdated edit" } }), { code: "PT409" });
    assert.deepEqual(await call("edit_metadata", { ...edit, expectedRevision: 1 }), edited);
    const cleared = await call("edit_metadata", { ...edit, expectedRevision: 1, metadata: { takenAt: null } });
    assert.deepEqual(cleared.displayMetadata, { ...metadata, takenAt: null });
    assert.equal(cleared.metadataRevision, 2);
    const thumb = { id: multi.id, token: randomUUID() };
    await call("lock", thumb);
    const rebuilt = await call("thumbnail_ready", { ...thumb, size: 231, takenAt: "2026-12-10T18:00:00" });
    assert.equal(rebuilt.takenAt, "2026-12-10T18:00:00");
    assert.deepEqual(rebuilt.displayMetadata, cleared.displayMetadata);
    await call("unlock", thumb);

    const move = { id: multi.id, targetId: moving.id, after: false };
    await assert.rejects(call("move_photo", { ...move, after: "false" }), { code: "PT400" });
    await assert.rejects(call("move_photo", { ...move, targetId: move.id }), { code: "PT400" });
    await assert.rejects(call("move_photo", { ...move, targetId: riverPhoto.id }), { code: "PT404" });
    const { manualOrder } = await call("move_photo", move);
    assert.equal(manualOrder[manualOrder.indexOf(move.targetId) - 1], move.id);
    assert.equal(manualOrder.length, new Set(manualOrder).size);
    assert.equal(manualOrder.includes(riverPhoto.id), false);
    assert.deepEqual((await call("settings")).manualOrder, manualOrder);
    assert.deepEqual(await call("move_photo", move), { manualOrder });
    assert.equal((await call("finish", { id: repeated.id })).status, "pending");
    const next = await call("move_photo", { ...move, after: true });
    assert.equal(next.manualOrder[next.manualOrder.indexOf(move.targetId) + 1], move.id);
    assert.equal(next.manualOrder.at(-1), repeated.id, "new uploads are added after ranked photos");
    console.log("PASS Photo Edge schema, permissions, albums, captions, guest comments, moderation, limits, metadata, order, naming, storage plans, thumbnails, moves and deletion");
  } finally {
    await db.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

async function exerciseAlbums({ call, db, albumDefaults, oak, river, reserveNamed, otherPhoto }) {
  const preferences = change => call("settings", { patch: { albumPreferences: { ...albumDefaults, ...change } } });
  const albums = async () => (await call("settings")).albums;
  for (const albumPreferences of [null, [], {}, { allowComments: true }, { ...albumDefaults, bad: true },
    { ...albumDefaults, showPhotographer: 1 }, { ...albumDefaults, allowComments: null }]) {
    await assert.rejects(call("settings", { patch: { albumPreferences } }), { code: "PT400" });
  }
  const album = { title: "The ceremony", description: "At the church", coverId: null, photoIds: [] };
  const defaultView = { inherit: true, sort: "taken", dir: "asc", dates: true };
  for (const view of [null, {}, [], { ...defaultView, inherit: "true" }, { ...defaultView, sort: "name" },
    { ...defaultView, dates: 0 }, { ...defaultView, dir: "first" }, { ...defaultView, hidden: true }]) {
    await assert.rejects(call("save_album", { ...album, view }), { code: "PT400" });
  }
  for (const invalid of [{ title: " " }, { title: "x".repeat(81) }, { description: null },
    { description: "y".repeat(501) }, { photoIds: null }, { photoIds: [null] }, { photoIds: [otherPhoto, otherPhoto] },
    { coverId: otherPhoto }, { photoIds: ["not an ID"] }, { hidden: false }]) {
    await assert.rejects(call("save_album", { ...album, ...invalid }), { code: "PT400" });
  }
  await assert.rejects(call("save_album", { ...album, photoIds: [randomUUID()] }), { code: "PT404" });
  assert.deepEqual(await call("save_album", album), { ok: true });
  await assert.rejects(call("save_album", { ...album, title: "THE CEREMONY" }), { code: "PT409" });
  await call("save_album", { ...album, title: "Dinner" });
  const [ceremony, dinner] = await albums();
  assert.deepEqual(ceremony, { ...album, id: ceremony.id, view: defaultView });
  await assert.rejects(call("move_album", { id: ceremony.id, direction: "left" }), { code: "PT400" });
  await call("move_album", { id: dinner.id, direction: "up" });
  assert.deepEqual(await albums(), [dinner, ceremony]);
  await call("move_album", { id: dinner.id, direction: "down" });
  assert.deepEqual(await albums(), [ceremony, dinner]);

  await call("settings", { patch: { maxPerHousehold: 3 } });
  const suggestion = { householdId: oak, albumId: ceremony.id };
  for (const settings of [{ albumsEnabled: false }, { allowSuggestions: false }]) {
    await preferences(settings);
    await assert.rejects(reserveNamed(suggestion), { code: "PT403" });
  }
  await preferences({});
  await assert.rejects(reserveNamed({ ...suggestion, albumId: randomUUID() }), { code: "PT403" });
  const original = await reserveNamed(suggestion);
  const { id } = original;
  const read = () => call("row", { id });
  assert.deepEqual(original.albumIds, [ceremony.id]);
  assert.equal(original.suggestedAlbumId, ceremony.id);
  assert.deepEqual((await albums())[0].photoIds, [], "an unfinished upload stays out of the album editor");
  await call("save_album", { ...ceremony, photoIds: [] });
  assert.deepEqual((await read()).albumIds, [ceremony.id], "an album edit keeps suggestions still uploading");
  const assign = { mode: "add", ids: [id, otherPhoto], albumIds: [dinner.id] };
  await assert.rejects(call("assign_albums", assign), { code: "PT404" });
  assert.deepEqual((await call("row", { id: otherPhoto })).albumIds, []);
  const lease = { id, token: randomUUID() };
  const detail = { ...lease, householdId: oak };
  const edit = values => call("guest_edit_details", { ...detail, ...values });
  await call("lock", lease);
  await assert.rejects(edit({ caption: "Still uploading" }), { code: "PT403" });
  await call("finish", { id, guest: true });
  await assert.rejects(edit({ token: randomUUID(), caption: "Changed" }), { code: "PT409" });
  await assert.rejects(edit({ householdId: river, caption: "Wrong family" }), { code: "PT403" });
  await assert.rejects(edit({ albumId: randomUUID() }), { code: "PT403" });
  for (const change of [{}, { caption: null }, { caption: "x".repeat(1001) }, { albumId: "" },
    { caption: "Test", showCaption: true }]) {
    await assert.rejects(edit(change), { code: "PT400" });
  }
  await preferences({ allowCaptions: false, allowSuggestions: false });
  await assert.rejects(edit({ caption: "Denied" }), { code: "PT403" });
  await assert.rejects(edit({ albumId: null }), { code: "PT403" });
  await preferences({});
  const caption = { caption: "Walking in", albumId: dinner.id };
  await edit(caption);
  await edit(caption);
  assert.deepEqual((await read()).displayMetadata, { comment: caption.caption });
  assert.equal((await read()).metadataRevision, 1, "retrying a guest edit is idempotent");
  assert.deepEqual((await read()).albumIds, [dinner.id]);
  assert.equal((await read()).suggestedAlbumId, dinner.id);
  await call("edit_metadata", { id, expectedRevision: 1, metadata: { showCaption: false } });
  await call("assign_albums", { ...assign, albumIds: [ceremony.id] });
  assert.deepEqual((await read()).albumIds, [ceremony.id, dinner.id]);
  await edit({ albumId: null, caption: "Corrected" });
  const revised = await read();
  assert.deepEqual(revised.albumIds, [ceremony.id], "receipt edits preserve organizer assignments");
  assert.equal(revised.suggestedAlbumId, null);
  assert.deepEqual(revised.displayMetadata, { showCaption: false, comment: "Corrected" });
  assert.equal(revised.path, original.path);
  await assert.rejects(call("approve", { id, expectedRevision: 2 }), { code: "PT409" });
  assert.equal((await read()).status, "pending");

  const note = { id, householdId: oak, text: "I remember this!" };
  const comment = values => call("add_comment", { ...note, ...values });
  await preferences({ allowComments: true });
  await assert.rejects(comment(), { code: "PT403" });
  const approved = await call("approve", { id, expectedRevision: revised.metadataRevision });
  assert.ok(Date.parse(approved.approvedAt) >= Date.parse(approved.uploadedAt));
  await assert.rejects(edit({ caption: "Skip review" }), { code: "PT403" });
  const view = { inherit: false, sort: "manual", dir: "desc", dates: false };
  const orderedAlbum = { ...ceremony, title: "Our vows", photoIds: [id, otherPhoto], coverId: id, view };
  await call("save_album", orderedAlbum);
  assert.deepEqual((await albums())[0], orderedAlbum);
  const reversed = { ...orderedAlbum, photoIds: [otherPhoto, id] };
  await call("save_album", reversed);
  assert.deepEqual((await albums())[0], reversed, "a handpicked order can be changed without changing the cover");
  await call("save_album", { ...album, id: ceremony.id, title: "Our vows", photoIds: [id, otherPhoto], coverId: id });
  assert.deepEqual((await albums())[0], reversed, "older clients keep the view and handpicked order intact");
  await call("save_album", { ...reversed, photoIds: [id] });
  await call("assign_albums", { ...assign, albumIds: [ceremony.id] });
  assert.deepEqual((await albums())[0], orderedAlbum, "bulk assignments append to the handpicked order");
  await call("assign_albums", assign);
  await call("assign_albums", assign);
  assert.deepEqual((await albums())[1].view, defaultView, "another album still inherits the gallery defaults");
  assert.deepEqual((await read()).albumIds, [ceremony.id, dinner.id]);
  await call("assign_albums", { ...assign, mode: "remove" });
  assert.deepEqual((await read()).albumIds, [ceremony.id]);
  await call("assign_albums", { ...assign, mode: "replace" });
  assert.equal((await albums())[0].coverId, null);
  for (const photoId of assign.ids) assert.deepEqual((await call("row", { id: photoId })).albumIds, [dinner.id]);
  await assert.rejects(call("assign_albums", { ...assign, albumIds: [randomUUID()] }), { code: "PT404" });
  await assert.rejects(call("assign_albums", { ...assign, mode: "bad" }), { code: "PT400" });
  await call("assign_albums", { ...assign, mode: "replace", albumIds: [] });
  assert.deepEqual((await read()).albumIds, []);
  await call("save_album", { ...dinner, photoIds: [id], coverId: id });
  await call("delete_album", { id: dinner.id });
  assert.deepEqual((await read()).albumIds, []);
  assert.equal((await read()).path, original.path);
  await call("save_album", { ...ceremony, photoIds: [id], coverId: id });
  await call("hide", { id });
  await assert.rejects(comment(), { code: "PT403" });
  await call("unhide", { id });
  await preferences({});
  await assert.rejects(comment(), { code: "PT403" });
  await preferences({ allowComments: true });
  await assert.rejects(comment({ householdId: river }), { code: "PT403" });
  await db.exec("RESET ROLE; UPDATE public.event_settings SET is_published = false WHERE id = 1; SET ROLE service_role");
  await assert.rejects(comment(), { code: "PT403" });
  await db.exec("RESET ROLE; UPDATE public.event_settings SET is_published = true WHERE id = 1; SET ROLE service_role");
  for (const input of [{ text: null }, { text: "  " }, { text: "x".repeat(501) }, { status: "approved" }]) {
    await assert.rejects(comment(input), { code: "PT400" });
  }
  await call("settings", { patch: { uploadsAfterRsvp: false } });
  assert.deepEqual(await comment(), { ok: true, status: "pending" }, "guests may comment after uploads close");
  await assert.rejects(comment(), { code: "PT409" });
  const [pending] = (await read()).comments;
  assert.deepEqual(pending, { id: pending.id, createdAt: pending.createdAt, status: "pending", text: note.text });
  await assert.rejects(call("moderate_comment", { id: pending.id, status: "invalid" }), { code: "PT400" });
  for (const status of ["approved", "hidden", "approved"]) {
    await call("moderate_comment", { id: pending.id, status });
    assert.equal((await read()).comments[0].status, status);
  }
  await preferences({ allowComments: true, requireCommentApproval: false });
  for (let index = 2; index <= 10; index++)
    assert.equal((await comment({ text: "Note " + index })).status, "approved");
  await assert.rejects(comment({ text: "Too fast" }), { code: "PT429" });
  await call("delete_mark", lease);
  assert.deepEqual((await albums())[0].photoIds, [], "the viewing order excludes photos queued for deletion");
  await assert.rejects(comment(), { code: "PT403" });
  await call("delete_finalize", lease);
  assert.equal((await albums())[0].coverId, null);
  await assert.rejects(call("moderate_comment", { id: pending.id, status: "hidden" }), { code: "PT404" });
  await call("delete_album", { id: ceremony.id });
  await call("settings", { patch: { uploadsAfterRsvp: true, maxPerHousehold: 2, albumPreferences: albumDefaults } });
}
