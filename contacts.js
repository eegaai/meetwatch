// Name/email suggestions from Arun's Google Contacts and people he's emailed (all connected accounts
// that allowed it). Looked up live as he types; results are kept in memory for this page only.
import * as db from "./db.js";

const cache = new Map();

// Resolves to [{name, email}] for 2+ typed characters; never throws.
export async function googleContacts(query) {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  if (!cache.has(q)) cache.set(q, db.searchGoogleContacts(q).then((r) => r.people || []).catch(() => []));
  return cache.get(q);
}

// Calls fn(query) after typing pauses, ignoring answers that arrive after newer typing.
export function debounced(fn, ms = 250) {
  let timer, latest = 0;
  return (query, done) => {
    clearTimeout(timer);
    const ticket = ++latest;
    timer = setTimeout(async () => {
      const result = await fn(query);
      if (ticket === latest) done(result);
    }, ms);
  };
}
