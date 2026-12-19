// Portable address book. The field lists also define the only data allowed to leave the event.
(function () {
  "use strict";
  const MAX_BYTES = 2 * 1024 * 1024, MAX_HOUSEHOLDS = 500, MAX_PEOPLE = 5000;
  const invitationMethods = ["messages", "whatsapp", "sms", "email"];
  const household = {
    key: 64, household_name: 140, last_name: 140, planning_group_id: 64, relation_group: 140,
    parent_key: 64, language: 16, phone: 80, postal_address: 1000, primary_guest_key: 64,
    invitation_method: invitationMethods,
  };
  const guest = {
    key: 64, first_name: 120, last_name: 120, courtesy_title: ["Mr.", "Ms.", "Son", "Daughter"],
    relation: 160, language: 16, is_child: Boolean, phone: 80, mobile: 80, email: 254,
    preferred_contact_method: invitationMethods,
  };
  const contact = {
    contact_name: 140, contact_type: ["email", "phone", "postal", "other"], contact_value: 1000,
    language_code: 16, preferred_method: [...invitationMethods, "postal", "manual"],
    is_primary: Boolean, is_household_primary: Boolean, guest_key: 64,
  };

  function fail(code = "invalid") {
    throw Object.assign(Error(code), { code });
  }
  function bounded(text) {
    if (typeof text !== "string") fail();
    if (text.length > MAX_BYTES || new TextEncoder().encode(text).length > MAX_BYTES) fail("limit");
    return text;
  }
  function fields(source, schema) {
    return Object.fromEntries(Object.entries(schema).map(([key, type]) =>
      [key, source[key] ?? (type === Boolean ? false : "")]));
  }

  function fromStore(store, ids) {
    const families = store.households.filter(h => !h.archived_at && ids.has(h.id));
    const groups = new Map(store.relationGroups.map(group => [group.id, group.name]));
    const selected = new Map(families.map((h, index) => [h.id, {
      ...fields(h, household), key: "h" + (index + 1), relation_group: groups.get(h.relation_group_id) || "",
      guests: [], contacts: [],
    }]));
    const guests = new Map();
    for (const g of store.guests) {
      const row = selected.get(g.household_id);
      if (!row || g.archived_at) continue;
      const key = "g" + (guests.size + 1);
      guests.set(g.id, key);
      row.guests.push({ ...fields(g, guest), key });
    }
    for (const c of store.contacts) {
      const row = selected.get(c.household_id);
      if (row && !c.archived_at)
        row.contacts.push({ ...fields(c, contact), guest_key: guests.get(c.guest_id) || "" });
    }
    for (const h of families) {
      const row = selected.get(h.id);
      row.parent_key = selected.get(h.parent_id)?.key || "";
      row.primary_guest_key = guests.get(h.primary_guest_id) || "";
    }
    return [...selected.values()];
  }

  function subset(rows, keys) {
    const selected = rows.filter(h => keys.has(h.key));
    const members = new Set(selected.flatMap(h => h.guests.map(g => g.key)));
    return selected.map(h => ({
      ...h,
      parent_key: keys.has(h.parent_key) ? h.parent_key : "",
      primary_guest_key: members.has(h.primary_guest_key) ? h.primary_guest_key : "",
      guests: h.guests.map(g => ({ ...g })),
      contacts: h.contacts.map(c => ({ ...c, guest_key: members.has(c.guest_key) ? c.guest_key : "" })),
    }));
  }

  function strictObject(value, schema) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).some(key => !Object.hasOwn(schema, key))) fail();
  }
  function checked(source, schema) {
    strictObject(source, schema === household ? { ...schema, guests: true, contacts: true } : schema);
    const row = fields(source, schema);
    for (const [key, type] of Object.entries(schema)) {
      const value = row[key];
      if (type === Boolean) {
        if (Object.hasOwn(source, key) && typeof source[key] !== "boolean") fail();
      } else {
        if (typeof value !== "string" || /[\0\uD800-\uDFFF]/u.test(value)) fail();
        row[key] = value.trim();
        if (Array.isArray(type)) {
          if (row[key] && !type.includes(row[key])) fail();
        } else if (row[key].length > type * 2 || [...row[key]].length > type) fail();
      }
    }
    return row;
  }
  function validate(rows) {
    if (!Array.isArray(rows) || !rows.length) fail();
    if (rows.length > MAX_HOUSEHOLDS) fail("limit");
    const families = new Map(), members = new Map();
    function register(index, row) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(row.key) || index.has(row.key)) fail("links");
      index.set(row.key, row);
    }
    let people = 0;
    for (const source of rows) {
      const h = checked(source, household);
      const { guests = [], contacts = [] } = source;
      if (!h.household_name || !Array.isArray(guests) || !Array.isArray(contacts)) fail();
      register(families, h);
      people += guests.length + contacts.length;
      if (people > MAX_PEOPLE) fail("limit");
      h.guests = guests.map(value => {
        const g = checked(value, guest);
        if (!g.first_name || (g.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(g.email)) ||
            (g.preferred_contact_method && !(g.preferred_contact_method === "email" ? g.email : g.mobile))) fail();
        register(members, g);
        return g;
      });
      const primary = new Set();
      h.contacts = contacts.map(value => {
        const c = checked(value, contact);
        if (!c.contact_type || !c.contact_value) fail();
        if (c.is_primary && primary.has(c.contact_type)) fail("links");
        if (c.is_primary) primary.add(c.contact_type);
        return c;
      });
      if (Number(!!h.primary_guest_key) + h.contacts.filter(c => c.is_household_primary).length > 1) fail("links");
    }
    for (const h of families.values()) {
      if (h.primary_guest_key && members.get(h.primary_guest_key)?.is_child !== false) fail("links");
      for (const c of h.contacts) if (c.guest_key && !members.has(c.guest_key)) fail("links");
      const seen = new Set([h.key]);
      let current = h;
      while (current.parent_key) {
        current = families.get(current.parent_key);
        if (!current || seen.has(current.key)) fail("links");
        seen.add(current.key);
      }
    }
    return [...families.values()];
  }

  // Spreadsheet rows repeat the household key. One guest or separate contact per row.
  function columns(schema, names) {
    return Object.keys(schema).map(field => [field, names[field] || field, schema[field]]);
  }
  const home = columns(household, { key: "household_key", last_name: "household_last_name", phone: "household_phone" });
  const person = columns(guest, { key: "guest_key", language: "guest_language" });
  const address = columns(contact, { guest_key: "linked_guest_key" });
  const headers = [...home, ...person, ...address].map(([, name]) => name);
  // Quoting alone does not prevent formula evaluation. Escape literal apostrophes too.
  const dangerous = /^\s*['=+@\-＝＋＠－]/u;
  function csvLine(values) {
    return values.map(value => {
      const text = String(value ?? "");
      return '"' + (dangerous.test(text) ? "'" : "") + text.replaceAll('"', '""') + '"';
    }).join(",");
  }
  function csv(rows) {
    const lines = [headers.join(",")];
    for (const h of rows) {
      const values = (list, row) => list.map(([key]) => row?.[key]);
      const family = values(home, h);
      const add = (g, c) => lines.push(csvLine([...family, ...values(person, g), ...values(address, c)]));
      for (const g of h.guests) add(g);
      for (const c of h.contacts) add(null, c);
      if (!h.guests.length && !h.contacts.length) add();
    }
    return "\uFEFF" + lines.join("\r\n") + "\r\n";
  }

  // Same comma/quote conventions as the language importer, with bounded rows and columns.
  function csvRows(text) {
    const rows = [];
    let row = [], field = "", quoted = false, closed = false;
    for (let i = 0; i <= text.length; i++) {
      const ch = text[i] ?? "\n";
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (ch === '"') { quoted = false; closed = true; }
        else field += ch;
      } else if (ch === "," || ch === "\r" || ch === "\n") {
        if (row.length >= headers.length) fail();
        row.push(field.startsWith("'") && dangerous.test(field.slice(1)) ? field.slice(1) : field);
        field = "";
        closed = false;
        if (ch === ",") continue;
        if (row.some(value => value !== "")) rows.push(row);
        if (rows.length > MAX_HOUSEHOLDS + MAX_PEOPLE + 1) fail("limit");
        row = [];
        if (ch === "\r" && text[i + 1] === "\n") i++;
      } else if (ch === '"' && !field && !closed) quoted = true;
      else {
        if (closed || ch === '"') fail();
        field += ch;
      }
    }
    if (quoted) fail();
    return rows;
  }
  function parseCsv(text) {
    const [header, ...data] = csvRows(text);
    if (!header?.includes("household_name") || new Set(header).size !== header.length ||
        header.some(key => !headers.includes(key))) fail();
    // Explicit links must never resolve to a generated key when a column was dropped.
    const guestColumn = header.indexOf("guest_key");
    const guestKeys = new Set(data.map(values => values[guestColumn]?.trim()).filter(Boolean));
    let nextGuest = 0;
    const families = new Map();
    for (const [index, values] of data.entries()) {
      if (values.length !== header.length) fail();
      const row = Object.fromEntries(header.map((key, i) => [key, values[i].trim()]));
      function read(list) {
        const record = {};
        for (const [key, name, type] of list) {
          const value = row[name];
          if (!value) continue;
          if (type === Boolean) {
            if (!/^(true|false|1|0)$/i.test(value)) fail();
            record[key] = /^(true|1)$/i.test(value);
          } else record[key] = value;
        }
        return record;
      }
      const key = row.household_key ?? "h" + (index + 1);
      if (!key || (row.parent_key && !row.household_key) ||
          (row.primary_guest_key && !guestKeys.has(row.primary_guest_key)) ||
          (row.linked_guest_key && !guestKeys.has(row.linked_guest_key))) fail("links");
      if (!families.has(key)) families.set(key, { key, guests: [], contacts: [] });
      const h = families.get(key);
      for (const [field, value] of Object.entries(read(home))) {
        if (h[field] && h[field] !== value) fail("links");
        h[field] = value;
      }
      const g = read(person), c = read(address);
      if (Object.keys(g).length) {
        if (!g.key) {
          do { g.key = "g" + (++nextGuest); } while (guestKeys.has(g.key));
        }
        h.guests.push(g);
      }
      if (Object.keys(c).length) h.contacts.push(c);
    }
    return [...families.values()];
  }

  function parse(text, format) {
    text = bounded(text).replace(/^\uFEFF/, "");
    if (format === "csv") return validate(parseCsv(text));
    if (format !== "json") fail();
    let file;
    try { file = JSON.parse(text); } catch { fail(); }
    strictObject(file, { format: true, version: true, households: true });
    if (file.format !== "rsvp-households" || file.version !== 1) fail();
    return validate(file.households);
  }
  function encode(rows, format) {
    const households = validate(rows);
    if (format === "csv") return bounded(csv(households));
    if (format === "json") return bounded(JSON.stringify({ format: "rsvp-households", version: 1, households }));
    fail();
  }
  function template() {
    return "household_key,household_name,language,first_name,last_name,mobile,email\r\n" +
      "h1,Alex and Sam,en,Alex,Example,,alex@example.invalid\r\n" +
      "h1,Alex and Sam,en,Sam,Example,,\r\n" +
      "h2,Lee,en,Lee,Example,,\r\n";
  }

  const api = { fromStore, subset, parse, encode, template };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.RSVP_HOUSEHOLD_TRANSFER = api;
})();
