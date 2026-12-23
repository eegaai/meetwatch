// Talking to Supabase: sign-in, the Brain (database), and the server functions.
// Uses the Supabase browser library (public/vendor/supabase.js, loaded in index.html).

import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "./config.js";

export const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

// ---------- Sign-in ----------

export async function currentUser() {
  const { data } = await supabase.auth.getSession();
  if (!data.session) return null;
  // Make sure the sign-in is still valid on the server (it can be ended elsewhere).
  const { data: fresh, error } = await supabase.auth.getUser();
  if (error && (error.status === 401 || error.status === 403 || /session|jwt|token/i.test(error.message))) {
    await supabase.auth.signOut({ scope: "local" });
    return null;
  }
  return fresh?.user ?? data.session.user; // offline: keep going with the saved sign-in
}

export function signInWithGoogle() {
  return supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: location.origin + location.pathname },
  });
}

// Mac app: Google won't sign in inside an app window, so sign-in opens in the normal browser,
// which then hands back a meetwatch://auth#access_token=… link to the app.
export async function signInWithGoogleInBrowser() {
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: "meetwatch://auth", skipBrowserRedirect: true },
  });
  if (error) return { error };
  await window.meetwatchDesktop.openExternal(data.url);
  return {};
}

export async function finishSignInFromLink(link) {
  const params = new URLSearchParams(link.split("#")[1] || "");
  const access_token = params.get("access_token");
  const refresh_token = params.get("refresh_token");
  if (!access_token || !refresh_token) {
    throw new Error(params.get("error_description") || "sign-in didn't finish");
  }
  const { error } = await supabase.auth.setSession({ access_token, refresh_token });
  if (error) throw error;
}

export function signOut() {
  return supabase.auth.signOut();
}

async function accessToken() {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error("Please sign in again");
  return data.session.access_token;
}

// ---------- Server functions ----------

function functionHeaders(token) {
  return {
    Authorization: "Bearer " + token,
    apikey: SUPABASE_PUBLISHABLE_KEY,
    "Content-Type": "application/json",
  };
}

export async function getSpeechPass() {
  const res = await fetch(SUPABASE_URL + "/functions/v1/speech-token", {
    method: "POST",
    headers: functionHeaders(await accessToken()),
    body: "{}",
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "couldn't get a captions pass");
  return data;
}

// Calls the "claude" function and shows the reply as it streams in.
// The stream ends with "\u0000" + {"cost": ..., "ok": ...}.
export async function streamFromClaude(payload, onText) {
  const res = await fetch(SUPABASE_URL + "/functions/v1/claude", {
    method: "POST",
    headers: functionHeaders(await accessToken()),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let message = "error " + res.status;
    try {
      message = (await res.json()).error || message;
    } catch {}
    throw new Error(message);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let all = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    all += decoder.decode(value, { stream: true });
    onText(all.split("\u0000")[0]);
  }

  const [text, trailer] = all.split("\u0000");
  const info = trailer ? JSON.parse(trailer) : { cost: 0, ok: false };
  return { text: text.trim(), ok: Boolean(info.ok), cost: info.cost || 0 };
}

// ---------- The Brain ----------

function check({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}

// First sign-in: copy the starting categories and meeting types from config/categories.json.
async function seedCategories() {
  const starter = await (await fetch("config/categories.json")).json();
  for (const [i, c] of starter.categories.entries()) {
    const [row] = check(
      await supabase.from("categories").insert({
        name: c.name,
        emoji: c.emoji,
        colour: c.colour,
        default_live_model: c.defaultLiveModel,
        default_notes_model: c.defaultNotesModel,
        notes_template: c.notesSections,
        sort: i,
      }).select(),
    );
    if (c.meetingTypes.length) {
      check(
        await supabase.from("meeting_types").insert(
          c.meetingTypes.map((name) => ({ category_id: row.id, name })),
        ),
      );
    }
  }
}

export async function loadCategories() {
  let rows = check(await supabase.from("categories").select("*").order("sort"));
  if (rows.length === 0) {
    await seedCategories();
    rows = check(await supabase.from("categories").select("*").order("sort"));
  }
  return rows;
}

export async function addCategory(fields) {
  const [row] = check(await supabase.from("categories").insert(fields).select());
  return row;
}

export async function loadMeetingTypes() {
  return check(await supabase.from("meeting_types").select("*").order("name"));
}

export async function addMeetingType(categoryId, name) {
  const [row] = check(
    await supabase.from("meeting_types").insert({ category_id: categoryId, name }).select(),
  );
  return row;
}

export async function loadSettings() {
  const rows = check(await supabase.from("settings").select("*"));
  if (rows.length) return rows[0];
  const [row] = check(await supabase.from("settings").insert({}).select());
  return row;
}

export async function saveSettings(fields) {
  const user = await currentUser();
  check(await supabase.from("settings").update(fields).eq("user_id", user.id));
}

export async function saveNote(note) {
  const [row] = check(await supabase.from("notes").insert(note).select());
  return row;
}

export async function updateNote(id, fields) {
  check(await supabase.from("notes").update(fields).eq("id", id));
}

// ---------- Meetings (transcript + insights, saved as the meeting runs) ----------

export async function createMeeting(fields) {
  const [row] = check(await supabase.from("meetings").insert(fields).select());
  return row;
}

export async function updateMeeting(id, fields) {
  check(await supabase.from("meetings").update(fields).eq("id", id));
}

export async function getMeeting(id) {
  const rows = check(await supabase.from("meetings").select("*").eq("id", id));
  return rows[0] ?? null;
}

// The most recent meeting that never reached "End meeting" (e.g. the page was refreshed).
export async function findUnfinishedMeeting() {
  const rows = check(
    await supabase.from("meetings").select("*").eq("status", "live")
      .order("started_at", { ascending: false }).limit(1),
  );
  return rows[0] ?? null;
}

export async function deleteNote(id) {
  check(await supabase.from("notes").delete().eq("id", id));
}

// Search and filter the Brain. Every filter is optional.
export async function searchNotes({ text, categoryId, meetingTypeId, since, limit = 50 }) {
  let q = supabase
    .from("notes")
    .select("id, title, meeting_date, body, category_id, meeting_type_id, meeting_id, recaps, calendar_events")
    .order("meeting_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(limit);
  if (categoryId) q = q.eq("category_id", categoryId);
  if (meetingTypeId) q = q.eq("meeting_type_id", meetingTypeId);
  if (since) q = q.gte("meeting_date", since);
  if (text) {
    const safe = text.replace(/[%,()]/g, " ").trim();
    if (safe) {
      // Also match notes whose meeting transcript mentions the words.
      const meetings = check(
        await supabase.from("meetings").select("id").ilike("transcript", `%${safe}%`).limit(200),
      );
      const ids = meetings.map((m) => m.id);
      const inTranscript = ids.length ? `,meeting_id.in.(${ids.join(",")})` : "";
      q = q.or(`title.ilike.%${safe}%,body.ilike.%${safe}%${inTranscript}`);
    }
  }
  return check(await q);
}

export async function loadContextFiles() {
  return check(await supabase.from("context_files").select("*").order("name"));
}

export async function saveContextFile(file) {
  const [row] = check(await supabase.from("context_files").insert(file).select());
  return row;
}

export async function updateContextFile(id, fields) {
  check(await supabase.from("context_files").update(fields).eq("id", id));
}

export async function deleteContextFile(id) {
  check(await supabase.from("context_files").delete().eq("id", id));
}

// ---------- Email: Gmail accounts, People book, recap sending, weekly digest ----------

// Calls one of the MeetWatch server functions with a JSON body; throws with the server's message.
async function callFunction(name, body) {
  const res = await fetch(SUPABASE_URL + "/functions/v1/" + name, {
    method: "POST",
    headers: functionHeaders(await accessToken()),
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || "error " + res.status);
    err.data = data;
    throw err;
  }
  return data;
}

export async function listEmailAccounts() {
  return check(await supabase.from("email_accounts").select("id, email, calendar, contacts").order("connected_at"));
}

// The Google permission page for connecting another Gmail.
export async function startGmailConnect(email) {
  return (await callFunction("gmail", { action: "start", email })).url;
}

export function disconnectEmailAccount(accountId) {
  return callFunction("gmail", { action: "disconnect", accountId });
}

// Google Contacts + people emailed, matching what was typed (live; nothing stored).
export function searchGoogleContacts(query) {
  return callFunction("contacts", { query });
}

export async function listPeople() {
  return check(await supabase.from("people").select("name, email").order("updated_at", { ascending: false }).limit(500));
}

export async function setCategoryAccount(categoryId, accountId) {
  check(await supabase.from("categories").update({ email_account_id: accountId || null }).eq("id", categoryId));
}

export function sendEmail(payload) {
  return callFunction("send-email", payload);
}

// Add to calendar: a pre-filled event from the meeting, then adding it to Google Calendar.
// Google Calendar events on now (or starting within 15 minutes), with their guests.
export function calendarNow() {
  return callFunction("calendar", { action: "now" });
}

export function suggestCalendarEvent(noteId) {
  return callFunction("calendar", { action: "suggest", noteId });
}

export function addCalendarEvent(fields) {
  return callFunction("calendar", { action: "add", ...fields });
}

export function sendDigestTest() {
  return callFunction("digest", { test: true });
}

export async function getNote(id) {
  const rows = check(await supabase.from("notes").select("*").eq("id", id));
  return rows[0] ?? null;
}

// ---------- Action tracker ----------

export async function listActions({ categoryId, show }) {
  let q = supabase
    .from("actions")
    .select("id, note_id, category_id, text, owner, mine, due, done, done_at, manual, notes(title, meeting_date)")
    .limit(500);
  if (categoryId) q = q.eq("category_id", categoryId);
  if (show === "open") q = q.eq("done", false);
  if (show === "done") q = q.eq("done", true).order("done_at", { ascending: false });
  return check(await q);
}

export async function addAction(fields) {
  check(await supabase.from("actions").insert(fields));
}

export async function updateAction(id, fields) {
  check(await supabase.from("actions").update(fields).eq("id", id));
}

export async function deleteAction(id) {
  check(await supabase.from("actions").delete().eq("id", id));
}

export function collectActions(noteId) {
  return callFunction("actions", { action: "collect", noteId });
}

export function collectAllActions() {
  return callFunction("actions", { action: "collect-all" });
}
