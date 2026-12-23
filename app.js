// MeetWatch page logic.
// Stage 1: mic level meter.  Stage 2: live captions (Deepgram).
// Stage 3: Ask box + live model picker.  Stage 4: auto insights + cost meter.
// Stage 5: End meeting -> notes.  Stage 6: sign-in, Brain, categories, live view on other devices.
// Saving: audio is streamed and forgotten chunk by chunk, never saved. The transcript,
// insights and notes ARE saved, to Arun's private Brain only (Arun's decision, 2026-12-08):
// the transcript every few seconds while listening, so a refresh can resume the meeting.

import * as db from "./db.js";
import { joinLiveChannel, sendLive } from "./live.js";
import { initBrain, refreshBrain, openFromLink } from "./brain.js";
import { createOverWatch } from "./meeting-over.js";
import { createSoundWatch, levelOf, openSoundCheck, SOUND_HELP } from "./sound-check.js";
import { initActions, refreshActions, collectActionsFor } from "./actions.js";
import { renderNotes, notesToText } from "./notes-format.js";
import { askText } from "./ask.js";
import { createVoiceSide } from "./voice-side.js";
import { initEmailSettings, setCategories as setEmailCategories } from "./email-settings.js";
import { openRecap, recapLine } from "./email.js";
import { openCalendar, calendarLine } from "./calendar.js";
import { initCalendarBar, checkCalendarNow } from "./calendar-now.js";
import { googleContacts, debounced } from "./contacts.js";
import { copyNotes, downloadNotesPdf, pdfName } from "./notes-share.js";

const $ = (id) => document.getElementById(id);
const desktop = window.meetwatchDesktop; // set only inside the MeetWatch Mac app

// Your voice in the Mac app (mic = you, Mac sound = others). See voice-side.js.
const voiceSide = createVoiceSide();
let myName = "Me";
let calendarTitle = "";   // name of the calendar event the people came from (becomes the notes title)     // first name from the Google account
let sideActive = false; // is the Mac's sound being heard separately from the mic?
let sideVotes = {};    // speaker number -> { me, total } words heard mostly through the mic
let lastSide = null;   // "me" / "others" for the current line when speaker labels are off

const startButton = $("start");
const stopButton = $("stop");
const endButton = $("end");
const statusText = $("status");
const levelBar = $("level");
const captionsBox = $("captions");
const finalText = $("final-text");
const interimText = $("interim-text");
const askForm = $("ask-form");
const questionInput = $("question");
const askButton = $("ask-button");
const modelPicker = $("live-model");
const notesModelPicker = $("notes-model");
const categoryPicker = $("category");
const typePicker = $("meeting-type");
const thisCategoryOnly = $("this-category-only");
const answerBox = $("answer");
const intervalPicker = $("insight-interval");
const insightsNowButton = $("insights-now");
const insightsList = $("insights");
const costText = $("cost-total");
const notesSection = $("notes-section");
const notesStatus = $("notes-status");
const notesBox = $("notes"); // a formatted, editable document (not plain text)
const attendeesInput = $("attendees");
const whoIsWho = $("who-is-who");
const labelSpeakersBox = $("label-speakers");

let micStream = null;    // the live mic feed
let macSoundStream = null; // Mac app only: the Mac's own sound (Zoom/Teams/Meet…), mixed in
let audioContext = null; // the browser's audio engine
let animationId = null;  // the running meter loop
let socket = null;       // the live connection to Deepgram

let meetingId = null;     // this meeting's row in the Brain (meetings table)
let noteId = null;        // the saved notes for this meeting
let savedLength = -1;     // how much of the transcript is already saved
let meetingDate = null;   // when the meeting happened (an uploaded recording keeps its own date)
let autosaveTimer = null;

let categories = [];
let meetingTypes = [];

// ---------- Links into MeetWatch ----------
// "#gmail-connected=<email>" / "#gmail-error=<why>": back from Google's permission page.
// "#note=<id>" / "#recap=<id>": from the weekly digest email.
const GMAIL_ERRORS = {
  cancelled: "Gmail wasn't connected (you cancelled).",
  expired: "That took too long. Please click Connect a Gmail again.",
  "no-send-permission": "Gmail wasn't connected: please tick \"Send email on your behalf\" on Google's screen.",
  "no-key": "Google didn't give MeetWatch access. Please try Connect a Gmail again.",
  failed: "Couldn't connect Gmail. Please try again.",
};
function readLink() {
  const params = new URLSearchParams(location.hash.slice(1));
  for (const key of ["gmail-connected", "gmail-error", "note", "recap"]) {
    if (params.has(key)) return { key, value: params.get(key) };
  }
  return null;
}
async function handleLink() {
  const link = readLink();
  if (!link) return;
  history.replaceState(null, "", location.pathname + location.search);
  if (link.key === "gmail-connected") {
    statusText.textContent = "Gmail connected: " + link.value + ". You can now send recap emails." +
      (desktop ? "" : " (If you started this in the Mac app, you can close this tab.)");
  } else if (link.key === "gmail-error") {
    statusText.textContent = GMAIL_ERRORS[link.value] || GMAIL_ERRORS.failed;
  } else if (!(await openFromLink(link.key, link.value))) {
    statusText.textContent = "That meeting isn't in your Brain any more.";
  }
}

// ---------- Sign-in ----------

async function boot() {
  const user = await db.currentUser();
  $("signin-view").hidden = Boolean(user);
  $("app-view").hidden = !user;
  if (user) await loadApp(user);
  else if (readLink()?.key === "gmail-connected") {
    $("signin-error").textContent = "Gmail connected ✓ — go back to the MeetWatch app. You can close this tab.";
  }
}

$("signin").addEventListener("click", async () => {
  const { error } = desktop ? await db.signInWithGoogleInBrowser() : await db.signInWithGoogle();
  if (error) $("signin-error").textContent = error.message;
  else if (desktop) $("signin-error").textContent = "Finish signing in in your browser, then come back here.";
});

desktop?.onSignInLink(async (link) => {
  try {
    await db.finishSignInFromLink(link);
    location.reload();
  } catch (err) {
    $("signin-error").textContent = "Couldn't sign in: " + err.message;
  }
});

$("signout").addEventListener("click", async () => {
  if (micStream && !confirm("You're still listening. Sign out anyway?")) return;
  stopListening();
  await db.signOut();
  location.reload();
});

async function loadApp(user) {
  $("account-email").textContent = user.email || "Signed in";
  const name = user.user_metadata?.full_name || user.email || "A";
  $("account-button").textContent = name.trim()[0].toUpperCase();
  myName = (user.user_metadata?.full_name || "").trim().split(/\s+/)[0] || "Me";
  try {
    const [, , settings] = await Promise.all([loadModels(), loadCategoriesAndTypes(), loadSettings()]);
    await initEmailSettings({ getCategories: () => categories, loadedSettings: settings }).catch((err) => {
      $("email-status").textContent = "Email settings didn't load: " + err.message;
    });
    await joinLiveChannel(user.id, liveHandlers);
    await initBrain(() => ({ categories, meetingTypes }));
    initCalendarBar({
      canOffer: () => !meetingEnded && finalText.textContent.length < 3000, // early in a meeting, or before it
      onUse: useCalendarEvent,
    });
    initActions(() => ({ categories }), { name: myName, onCost: (c, model) => addClaudeCost(c, "Actions", model) });
    await offerResume();
    await handleLink();
  } catch (err) {
    statusText.textContent = "Couldn't load your data: " + err.message;
  }
}

// ---------- Tabs ----------

for (const tab of document.querySelectorAll(".tab")) {
  tab.addEventListener("click", () => {
    for (const t of document.querySelectorAll(".tab")) t.classList.toggle("active", t === tab);
    $("tab-meeting").hidden = tab.dataset.tab !== "meeting";
    $("tab-brain").hidden = tab.dataset.tab !== "brain";
    $("tab-actions").hidden = tab.dataset.tab !== "actions";
    if (tab.dataset.tab === "actions") refreshActions();
    if (tab.dataset.tab === "brain") refreshBrain();
  });
}

// ---------- Models, categories, meeting types, settings ----------

async function loadModels() {
  const config = await (await fetch("config/models.json")).json();
  for (const m of config.models) {
    for (const picker of [modelPicker, notesModelPicker]) {
      const option = new Option(m.label, m.id);
      option.title = m.use;
      picker.add(option);
    }
  }
  modelPicker.value = config.defaultLive;
}

async function loadCategoriesAndTypes(selectId) {
  [categories, meetingTypes] = await Promise.all([db.loadCategories(), db.loadMeetingTypes()]);
  categoryPicker.innerHTML = "";
  for (const c of categories) categoryPicker.add(new Option(c.name, c.id));
  categoryPicker.add(new Option("+ New category…", "__new"));
  categoryPicker.value = selectId || categories[0]?.id;
  fillTypePicker();
  applyDefaults();
  setEmailCategories(categories);
}

// The small colour dot next to the category picker.
function showCategoryColour() {
  const c = categories.find((x) => x.id === categoryPicker.value);
  $("category-dot").style.background = c?.colour || "var(--gold)";
}

function fillTypePicker(selectId) {
  typePicker.innerHTML = "";
  typePicker.add(new Option("No type", ""));
  for (const t of meetingTypes.filter((t) => t.category_id === categoryPicker.value)) {
    typePicker.add(new Option(t.name, t.id));
  }
  typePicker.add(new Option("+ New type…", "__new"));
  typePicker.value = selectId || "";
}

// The category (and meeting type, if it has overrides) presets both models.
// They can still be changed by hand at any time.
function applyDefaults() {
  showCategoryColour();
  const c = categories.find((x) => x.id === categoryPicker.value);
  const t = meetingTypes.find((x) => x.id === typePicker.value);
  if (c) {
    modelPicker.value = t?.live_model || c.default_live_model;
    notesModelPicker.value = t?.notes_model || c.default_notes_model;
  }
}

categoryPicker.addEventListener("change", async () => {
  if (categoryPicker.value === "__new") {
    const name = await askText("Name of the new category", "", "Add");
    if (!name) return (categoryPicker.value = categories[0]?.id);
    const base = categories.find((c) => c.name === "Personal") || categories[0];
    const row = await db.addCategory({
      name: name.trim(),
      emoji: "🏷️",
      default_live_model: base.default_live_model,
      default_notes_model: base.default_notes_model,
      notes_template: ["Summary", "Action items"],
      sort: categories.length,
    });
    await loadCategoriesAndTypes(row.id);
    return;
  }
  fillTypePicker();
  applyDefaults();
  sendMeetingState();
  saveMeetingDetails();
});

typePicker.addEventListener("change", async () => {
  if (typePicker.value === "__new") {
    const name = await askText("Name of the new meeting type", "", "Add");
    if (!name) return (typePicker.value = "");
    const row = await db.addMeetingType(categoryPicker.value, name.trim());
    meetingTypes.push(row);
    fillTypePicker(row.id);
  }
  applyDefaults();
  saveMeetingDetails();
});

async function loadSettings() {
  const s = await db.loadSettings();
  intervalPicker.value = String(s.insight_interval);
  thisCategoryOnly.checked = !s.cross_category_default;
  labelSpeakersBox.checked = s.label_speakers !== false;
  return s;
}

labelSpeakersBox.addEventListener("change", () => {
  db.saveSettings({ label_speakers: labelSpeakersBox.checked });
  if (micStream) {
    statusText.textContent =
      "Speaker labels will turn " + (labelSpeakersBox.checked ? "on" : "off") + " next time you click Start.";
  }
});

intervalPicker.addEventListener("change", () => {
  if (insightTimer) startInsightTimer(); // apply the new interval straight away
  db.saveSettings({ insight_interval: Number(intervalPicker.value) });
});

// ---------- Cost meter ----------

const cost = {
  claude: 0,           // US$ spent on Claude this meeting
  claudeBy: {},        // breakdown: { "Ask|claude-haiku-5-5": { dollars, count } }
  speechSeconds: 0,    // seconds of audio sent to Deepgram live
  speechPricePerHour: 0,
  fileSpeech: 0,       // US$ for transcribing an uploaded recording
  fileSeconds: 0,
  listeningSince: null,
};

function liveSpeechSeconds() {
  const live = cost.listeningSince ? (Date.now() - cost.listeningSince) / 1000 : 0;
  return cost.speechSeconds + live;
}

function meetingCost() {
  const speech = (liveSpeechSeconds() / 3600) * cost.speechPricePerHour + cost.fileSpeech;
  return { speech, claude: cost.claude, total: speech + cost.claude };
}

const money = (n) => "US$" + n.toFixed(3);

function minutes(seconds) {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m + " min " + String(s).padStart(2, "0") + " s";
}

function modelLabel(id) {
  return [...modelPicker.options].find((o) => o.value === id)?.textContent || id;
}

function updateCostMeter() {
  const c = meetingCost();
  const open = !$("cost-pop").hidden;
  costText.textContent = money(c.total);
  updateTimer();
  if (open) fillCostBreakdown(c);
}

// The table under the cost: one row per thing that costs money.
function fillCostBreakdown(c) {
  const rows = [];
  const liveSecs = liveSpeechSeconds();
  if (liveSecs > 0 || !cost.fileSeconds) {
    rows.push(["Speech-to-text, live", minutes(liveSecs) + " × " + money(cost.speechPricePerHour) + "/hr",
      (liveSecs / 3600) * cost.speechPricePerHour]);
  }
  if (cost.fileSeconds) {
    rows.push(["Speech-to-text, uploaded file", minutes(cost.fileSeconds), cost.fileSpeech]);
  }
  const order = { Ask: 1, Insights: 2, Notes: 3 };
    const claudeRows = Object.entries(cost.claudeBy)
    .map(([key, v]) => ({ kind: key.split("|")[0], model: key.split("|")[1], ...v }))
    .sort((a, b) => (order[a.kind] || 9) - (order[b.kind] || 9));
  for (const r of claudeRows) {
    rows.push(["Claude: " + r.kind, modelLabel(r.model) + " · " + r.count + "×", r.dollars]);
  }
  if (!claudeRows.length) rows.push(["Claude", "nothing asked yet", 0]);

  const table = $("cost-breakdown");
  table.innerHTML = "";
  for (const [what, detail, dollars] of rows) {
    const tr = table.insertRow();
    tr.insertCell().textContent = what;
    tr.insertCell().textContent = detail;
    tr.insertCell().textContent = money(dollars);
  }
  const total = table.insertRow();
  total.className = "total";
  total.insertCell().textContent = "Total";
  total.insertCell();
  total.insertCell().textContent = money(c.total);
}

// ---------- Pop-overs in the top bar (cost, settings, account) ----------

const popovers = [
  ["cost", "cost-pop"],
  ["settings-button", "settings-pop"],
  ["account-button", "account-pop"],
];

function closePopovers(except) {
  for (const [buttonId, popId] of popovers) {
    if (popId === except) continue;
    $(popId).hidden = true;
    $(buttonId).setAttribute("aria-expanded", "false");
  }
}

for (const [buttonId, popId] of popovers) {
  $(buttonId).addEventListener("click", (event) => {
    event.stopPropagation();
    const opening = $(popId).hidden;
    closePopovers(popId);
    $(popId).hidden = !opening;
    $(buttonId).setAttribute("aria-expanded", String(opening));
    if (popId === "cost-pop") updateCostMeter();
  });
  $(popId).addEventListener("click", (event) => event.stopPropagation());
}
document.addEventListener("click", () => closePopovers());
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closePopovers();
});

// ---------- Session state: which controls show (idle / live / paused / ended) ----------

function setSession(state) {
  document.body.dataset.session = state;
  $("start-label").textContent =
    state === "paused" ? "Resume" : state === "ended" ? "Start new meeting" : "Start listening";
  $("over").hidden = true;
  updateTimer();
}

function sessionAfterStop() {
  setSession(meetingEnded ? "ended" : meetingId || finalText.textContent.trim() ? "paused" : "idle");
}

function updateTimer() {
  const secs = Math.floor(liveSpeechSeconds());
  const text = Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0");
  $("timer").textContent = text;
  $("timer-paused").textContent = secs ? text : "";
}


setInterval(updateCostMeter, 1000);

// ---------- Listening (mic -> meter + Deepgram captions) ----------

async function startListening() {
  checkCalendarNow(true); // a meeting on now? offer its people
  startButton.disabled = true;
  statusText.textContent = "Connecting…";
  if (meetingEnded) startNewMeeting();

  // 1. Get a short-lived pass from our server function (the real key stays on the server).
  let pass;
  try {
    pass = await db.getSpeechPass();
  } catch (err) {
    return stopListening("Couldn't start captions: " + err.message);
  }
  const names = attendeeNames();
  liveLabelling = labelSpeakersBox.checked;
  cost.speechPricePerHour =
    (pass.pricePerHour || 0) +
    (liveLabelling ? pass.diarizePricePerHour || 0 : 0) +
    (names.length ? pass.keytermPricePerHour || 0 : 0);

  // Make sure this meeting has a row in the Brain, so the transcript can be saved as it runs.
  if (!meetingId) {
    try {
      const row = await db.createMeeting({
        category_id: categoryPicker.value,
        meeting_type_id: typePicker.value || null,
        attendees: attendeesInput.value.trim(),
        calendar_title: calendarTitle,
      });
      meetingId = row.id;
      savedLength = -1;
      sessionStorage.setItem("meetwatch-meeting", meetingId); // just the id, so this tab can resume it
    } catch (err) {
      return stopListening("Couldn't create the meeting in the Brain: " + err.message);
    }
  }
  $("resume").hidden = true;

  // 2. Ask the browser for the mic.
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      // Browser: echo cancellation OFF, like Voice Memos, so the mic also hears this laptop's
      // speakers. Mac app: ON, because the Mac's sound is captured directly (see below) and
      // would otherwise be captioned twice.
      audio: { echoCancellation: Boolean(desktop), noiseSuppression: true, autoGainControl: true },
    });
  } catch (err) {
    return stopListening("Couldn't use the mic: " + err.message);
  }

  // 3. Set up the audio path: mic -> meter, and mic -> converter -> Deepgram.
  audioContext = new AudioContext();
  await audioContext.audioWorklet.addModule("audio-worklet.js");
  const source = audioContext.createMediaStreamSource(micStream);

  const analyser = audioContext.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  startMeter(analyser);

  const sender = new AudioWorkletNode(audioContext, "pcm-sender");
  source.connect(sender);

  const watch = createSoundWatch(showSoundWarning);
  micStream.getAudioTracks()[0].addEventListener("ended", () => showSoundWarning("unplugged"));

  voiceSide.reset();
  sideActive = false;
  sideVotes = {};
  lastSide = null;

  // Mac app: also hear everything the Mac plays, even with headphones on.
  if (desktop) {
    try {
      macSoundStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      macSoundStream.getVideoTracks().forEach((track) => track.stop()); // sound only
      if (macSoundStream.getAudioTracks().length) {
        const macSound = audioContext.createMediaStreamSource(macSoundStream);
        macSound.connect(analyser);
        macSound.connect(sender);

        // Tell your voice (mic) from the others' (Mac sound) by which is louder.
        const sideMeter = new AudioWorkletNode(audioContext, "side-meter", { numberOfInputs: 2 });
        source.connect(sideMeter, 0, 0);
        macSound.connect(sideMeter, 0, 1);
        sideMeter.port.onmessage = (e) => {
          voiceSide.add(e.data);
          watch.sides(e.data.mic, e.data.mac, 0.1);
        };
        sideActive = true;
      }
    } catch {
      macSoundStream = null;
      statusText.textContent = listeningText();
    }
  }

  if (desktop && !macSoundStream?.getAudioTracks().length) showSoundWarning("computer");

  // 4. Send the sound to Deepgram. Pieces wait in `held` until their captions come back, so nothing
  // is lost while connecting or if the internet drops.
  held = [];
  sender.port.onmessage = (e) => {
    const seconds = e.data.byteLength / 2 / audioContext.sampleRate;
    const piece = { data: e.data, seconds, at: (held.at(-1)?.end ?? audioContext.currentTime - seconds) };
    piece.end = piece.at + seconds;
    held.push(piece);
    watch.mixed(levelOf(new Int16Array(e.data)), seconds);
    if (cost.listeningSince) overWatch.tick(Date.now(), socket?.readyState === WebSocket.OPEN && !socket.lost);
    if (!micStream) return; // it has just paused itself
    while (held.length && piece.end - held[0].at > HOLD_SECONDS) held.shift();
    if (socket?.readyState !== WebSocket.OPEN || socket.lost) return;
    // Sound waiting to go, and the pile not shrinking: it isn't getting out, even if the connection looks open.
    const waiting = socket.bufferedAmount;
    if (!waiting || !(waiting >= socket.lowest)) Object.assign(socket, { lowest: waiting || Infinity, movedAt: piece.end });
    else if (piece.end - socket.movedAt > STUCK_SECONDS) return connectionLost(socket);
    socket.send(e.data);
  };
  connectCaptions(pass);
}

// ---- The live connection, and getting it back when the internet drops ----
// Sound without captions yet, in memory only (never saved), so it can be sent again after a drop.
const HOLD_SECONDS = 300;
const STUCK_SECONDS = 4;
let held = [];
let retryTimer = null;
let speakerBase = 0; // each new connection numbers its speakers from 1 again, so count on from here

function connectCaptions(pass) {
  const names = attendeeNames();
  const params = new URLSearchParams({
    model: pass.model,
    language: pass.language,
    encoding: "linear16",
    sample_rate: String(audioContext.sampleRate),
    channels: "1",
    interim_results: "true",
    smart_format: "true",
    diarize: String(liveLabelling), // tell speakers apart ("Speaker 1", "Speaker 2"), if switched on
    mip_opt_out: "true", // tell Deepgram not to keep our audio
  });
  for (const name of names) params.append("keyterm", name); // spell attendees' names right
  const ws = new WebSocket("wss://api.deepgram.com/v1/listen?" + params, ["bearer", pass.token]);
  socket = ws;
  let startedAt = 0; // audio clock at this connection's time zero

  ws.onopen = () => {
    if (ws !== socket) return ws.close();
    // A new connection may call a different person "Speaker 1", so never reuse the old numbers.
    speakerBase = Math.max(0, ...seenSpeakers);
    startedAt = held[0]?.at ?? audioContext.currentTime;
    voiceSide.startClock(startedAt); // Deepgram's word times count from here
    for (const piece of held) ws.send(piece.data);
    if (cost.listeningSince) { // back after a drop
      statusText.textContent = "Back online. Catching up on what was said…";
      setTimeout(() => ws === socket && !ws.lost && (statusText.textContent = listeningText()), 5000);
      return;
    }
    statusText.textContent = listeningText();
    stopButton.disabled = false;
    endButton.disabled = false;
    cost.listeningSince = Date.now();
    overWatch = createOverWatch(meetingOver, Date.now());
    setSession("live");
    startInsightTimer();
    startAutosave();
    sendMeetingState("listening");
  };
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (ws.lost) return; // this sound is being sent again on the new connection
    showCaption(msg);
    if (ws === socket && msg.type === "Results" && msg.is_final) {
      const done = startedAt + msg.start + msg.duration;
      while (held.length && held[0].end <= done) held.shift();
    }
  };
  ws.onclose = () => ws === socket && connectionLost(ws);
}

// A clear banner when MeetWatch can't hear, so a meeting isn't lost without anyone noticing.
const SOUND_WARNINGS = {
  nothing: ["I can't hear anything.", "If people are talking, check that your microphone isn't muted, and that MeetWatch is allowed to use it. " + SOUND_HELP.mic],
  mic: ["I can hear the others, but not you.", "That's fine if you're only listening. Otherwise, check that your microphone isn't muted."],
  computer: ["I can't hear this computer's sound.", "People on your call won't be captioned if you use headphones. " + SOUND_HELP.computer],
  unplugged: ["Your microphone was disconnected.", "Press Pause, then Resume, to use another one."],
};
function showSoundWarning(kind) {
  $("sound-warning").hidden = !kind;
  if (kind) [$("sound-warning-title").textContent, $("sound-warning-help").textContent] = SOUND_WARNINGS[kind];
}
$("sound-warning-close").addEventListener("click", () => showSoundWarning(null));
$("sound-check").addEventListener("click", () => openSoundCheck({ desktop: Boolean(desktop) }));

// ---- Forgot to end the meeting? Asks, then pauses (the rules are in meeting-over.js) ----
let overWatch = null;
const OVER = {
  quiet: ["Is the meeting over?", "Nobody has spoken for 5 minutes. MeetWatch will pause in 5 minutes. If people are talking, check that your microphone isn't muted."],
  hour: ["Still in a meeting?", "MeetWatch is still listening."],
  last: ["Still in a meeting?", "MeetWatch has been listening for hours and will pause in 5 minutes."],
  "quiet-pause": ["Paused.", "Nobody had spoken for 10 minutes. Everything so far is saved."],
  "hour-pause": ["Paused.", "Nobody answered \"Still in a meeting?\" Everything so far is saved."],
};
function meetingOver(what) {
  $("over").hidden = !what;
  if (!what) return;
  const paused = what.endsWith("-pause");
  if (paused) {
    overWatch = null; // the last words may still arrive; they mustn't hide this message
    stopListening(); // hides the question, so show the result after it
  }
  if (what === "quiet") showSoundWarning(null); // one question at a time
  [$("over-title").textContent, $("over-help").textContent] = OVER[what];
  $("over-keep").textContent = paused ? "Resume" : "Keep listening";
  $("over").hidden = false;
  // The apps can also show a notification, for when MeetWatch is behind other windows.
  if (desktop && window.Notification?.permission === "granted") {
    const note = new Notification("MeetWatch: " + OVER[what][0], { body: OVER[what][1], tag: "meeting-over" });
    note.onclick = () => window.focus();
  }
}
$("over-keep").addEventListener("click", () => (micStream ? overWatch.keep(Date.now()) : startButton.click()));
$("over-end").addEventListener("click", () => endButton.click());

function listeningText() {
  if (macSoundStream?.getAudioTracks().length) return "Listening to the mic and this Mac…";
  return desktop ? "Can't hear the Mac's sound. Listening to the mic only." : "Listening…";
}

// Keeps listening, and keeps trying to reconnect until it works or the meeting is stopped.
function connectionLost(ws) {
  if (!micStream || ws.lost) return;
  if (!cost.listeningSince) return stopListening("Couldn't connect to the captions service. Check your internet and try again.");
  ws.lost = true;
  ws.close();
  interimText.textContent = "";
  statusText.textContent = "⚠️ Connection lost. Still listening: captions will catch up when it's back (holds the last 5 minutes).";
  const again = async () => {
    try {
      const pass = await db.getSpeechPass();
      if (micStream && socket === ws) connectCaptions(pass);
    } catch {
      if (micStream && socket === ws) retryTimer = setTimeout(again, 3000);
    }
  };
  clearTimeout(retryTimer);
  retryTimer = setTimeout(again, 1000);
}
window.addEventListener("offline", () => socket?.readyState === WebSocket.OPEN && connectionLost(socket));

function showCaption(msg) {
  if (msg.type !== "Results") return;
  const alt = msg.channel.alternatives[0];
  const text = alt.transcript;
  if (text) overWatch?.speech(Date.now());

  if (msg.is_final) {
    if (liveLabelling && alt.words?.length) {
      if (sideActive) learnMyVoice(alt.words);
      addWords(alt.words);
    } else if (sideActive && voiceSide.othersHeard() && alt.words?.length) addSideWords(alt.words);
    else if (text) finalText.textContent += text + " ";
    interimText.textContent = "";
  } else {
    interimText.textContent = text; // grey "still guessing" text
  }
  if (followLatest) captionsBox.scrollTop = captionsBox.scrollHeight;
}

function startMeter(analyser) {
  const samples = new Float32Array(analyser.fftSize);

  function updateMeter() {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const s of samples) sum += s * s;
    const rms = Math.sqrt(sum / samples.length);
    levelBar.style.width = Math.min(100, rms * 400) + "%";
    animationId = requestAnimationFrame(updateMeter);
  }
  updateMeter();
}

function stopListening(message = "") {
  const wasListening = Boolean(socket);
  cancelAnimationFrame(animationId);
  clearTimeout(retryTimer);
  showSoundWarning(null);
  held = [];
  stopInsightTimer();
  stopAutosave();
  if (wasListening) setTimeout(saveTranscript, 1500); // after the last words arrive

  if (cost.listeningSince) {
    cost.speechSeconds += (Date.now() - cost.listeningSince) / 1000;
    cost.listeningSince = null;
  }
  if (socket) {
    const s = socket;
    socket = null;
    s.onclose = null;
    if (s.readyState === WebSocket.OPEN) s.send(JSON.stringify({ type: "CloseStream" }));
    setTimeout(() => s.close(), 1000); // let the last words arrive
  }
  if (micStream) micStream.getTracks().forEach((track) => track.stop());
  if (macSoundStream) macSoundStream.getTracks().forEach((track) => track.stop());
  macSoundStream = null;
  if (audioContext) audioContext.close();
  micStream = null;
  audioContext = null;

  levelBar.style.width = "0%";
  statusText.textContent = message;
  startButton.disabled = false;
  stopButton.disabled = true;
  updateCostMeter();
  sessionAfterStop();
  if (wasListening) sendMeetingState("paused");
}

startButton.addEventListener("click", startListening);
startButton.addEventListener("click", () => { if ($("job").classList.contains("failed")) $("job").hidden = true; });
stopButton.addEventListener("click", () => stopListening());

// ---------- Ask box ----------

async function askClaude(event) {
  event.preventDefault();
  const question = questionInput.value.trim();
  if (!question || !modelPicker.value) return;

  askButton.disabled = true;
  answerBox.hidden = false;
  answerBox.textContent = "Thinking…";

  try {
    const { text, cost: c } = await db.streamFromClaude(
      {
        kind: "ask",
        model: modelPicker.value, // read fresh each time, so switching mid-meeting just works
        question,
        transcript: finalText.textContent, // the whole meeting so far, from memory
        categoryId: categoryPicker.value,
        thisCategoryOnly: thisCategoryOnly.checked,
        attendees: attendeesInput.value.trim(),
      },
      (t) => (answerBox.textContent = t || "Thinking…"),
    );
    addClaudeCost(c, "Ask", modelPicker.value);
    liveMemory.answer = { question, text };
    sendLive("answer", { question, text });
    questionInput.value = "";
  } catch (err) {
    answerBox.textContent = "Couldn't get an answer: " + err.message;
  }
  askButton.disabled = false;
}

askForm.addEventListener("submit", askClaude);

function addClaudeCost(c, kind, model) {
  cost.claude += c;
  const key = kind + "|" + model;
  cost.claudeBy[key] ??= { dollars: 0, count: 0 };
  cost.claudeBy[key].dollars += c;
  cost.claudeBy[key].count += 1;
  updateCostMeter();
}

// ---------- Auto insights ----------

let insightTimer = null;
let insightBusy = false;
let lastInsightText = "";      // the previous insight, so Claude doesn't repeat itself
let captionsAtLastInsight = 0; // how much had been said at the last insight

function startInsightTimer() {
  stopInsightTimer();
  insightTimer = setInterval(() => getInsights(false), Number(intervalPicker.value) * 60 * 1000);
}

function stopInsightTimer() {
  clearInterval(insightTimer);
  insightTimer = null;
}

async function getInsights(force) {
  const transcript = finalText.textContent;
  if (insightBusy || !modelPicker.value) return;
  if (!transcript.trim()) {
    if (force) addInsightCard("Nothing has been said yet.");
    return;
  }
  // Skip the automatic update if almost nothing new was said (saves cost).
  if (!force && transcript.length - captionsAtLastInsight < 80) return;

  insightBusy = true;
  insightsNowButton.disabled = true;
  const card = addInsightCard("Thinking…");
  const body = card.querySelector("div");

  try {
    const { text, cost: c } = await db.streamFromClaude(
      { kind: "insights", model: modelPicker.value, transcript, previous: lastInsightText, attendees: attendeesInput.value.trim() },
      (t) => renderInsight(body, t || "Thinking…"),
    );
    addClaudeCost(c, "Insights", modelPicker.value);
    lastInsightText = text;
    captionsAtLastInsight = transcript.length;
    const time = card.querySelector("time").textContent;
    liveMemory.insights.push({ text, time });
    if (meetingId) db.updateMeeting(meetingId, { insights: liveMemory.insights }).catch(() => {});
    sendLive("insight", { text, time });
  } catch (err) {
    body.textContent = "Couldn't get insights: " + err.message;
  }
  insightBusy = false;
  insightsNowButton.disabled = false;
}

// Newest insight goes on top.
function addInsightCard(text, time) {
  insightsList.querySelector(".empty")?.remove();
  const card = document.createElement("div");
  card.className = "insight";
  const timeEl = document.createElement("time");
  timeEl.textContent = time || new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const body = document.createElement("div");
  renderInsight(body, text);
  card.append(timeEl, body);
  insightsList.prepend(card);
  updateInsightsMore();
  return card;
}

insightsNowButton.addEventListener("click", () => getInsights(true));

// ---------- End meeting: notes ----------
// The finished meeting stays on screen (captions, people, speakers) so names can still be
// added and the notes rewritten. Starting a new meeting, uploading, or "Close" clears it.

let meetingEnded = false;

async function endMeeting() {
  if (!confirm("End the meeting and write the notes?")) return;
  stopListening("Meeting ended.");
  meetingEnded = true;
  endButton.disabled = true;
  setSession("ended");
  sendMeetingState("ended");
  await finishMeetingRow();
  await writeNotes();
}

function notesText() {
  return notesToText(notesBox);
}

function setNotesText(text) {
  renderNotes(text, notesBox);
}

async function writeNotes() {
  const transcript = finalText.textContent.trim();
  notesSection.hidden = false;
  $("notes-retry").hidden = true;
  $("notes-rewrite").hidden = true;
  $("notes-email").hidden = true;
  $("notes-calendar").hidden = true;
  $("notes-save").disabled = true;
  notesSection.scrollIntoView({ behavior: "smooth" });

  if (!transcript) {
    notesStatus.textContent = "Nothing was said, so there are no notes to write.";
    setNotesText("");
    return;
  }

  const modelName = notesModelPicker.selectedOptions[0]?.textContent || "Claude";
  notesStatus.textContent = (noteId ? "Rewriting" : "Writing") + " notes with " + modelName + "…";
  notesBox.contentEditable = "false";
  setNotesText("");
  startButton.disabled = true;

  try {
    const { text, ok, cost: c } = await db.streamFromClaude(
      {
        kind: "notes",
        model: notesModelPicker.value,
        categoryId: categoryPicker.value,
        meetingTypeId: typePicker.value || null,
        date: (meetingDate || new Date()).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }),
        transcript,
        attendees: attendeesInput.value.trim(),
        calendarTitle,
      },
      (t) => setNotesText(t),
    );
    addClaudeCost(c, "Notes", notesModelPicker.value);
    setNotesText(text);
    if (!ok) throw new Error("the notes didn't finish properly");

    if (noteId) {
      await db.updateNote(noteId, noteFields());
    } else {
      const note = await db.saveNote({ ...noteFields(), meeting_id: meetingId });
      noteId = note.id;
    }
    refreshBrain();
    collectActionsFor(noteId);
    notesStatus.textContent =
      "Saved to the Brain ✓ (with the transcript). Click into the notes to edit, then Save changes.";
    $("notes-rewrite").hidden = false;
    $("notes-email").hidden = false;
    $("notes-calendar").hidden = false;
  } catch (err) {
    notesStatus.textContent =
      "Couldn't write or save the notes (" + err.message + "). The transcript is safe in the Brain; click Try again.";
    $("notes-retry").hidden = false;
  }
  notesBox.contentEditable = "true";
  startButton.disabled = false;
}

// Clear the screen for the next meeting (everything is already saved in the Brain).
function wipeMeeting() {
  calendarTitle = "";
  finalText.textContent = "";
  interimText.textContent = "";
  answerBox.textContent = "";
  answerBox.hidden = true;
  insightsList.innerHTML = '<p class="empty">Insights appear here automatically while you\'re listening.</p>';
  updateInsightsMore();
  lastInsightText = "";
  captionsAtLastInsight = 0;
  liveMemory = { insights: [], answer: null };
  meetingId = null;
  noteId = null;
  meetingDate = null;
  savedLength = -1;
  sessionStorage.removeItem("meetwatch-meeting");
  setAttendees("");
  resetSpeakers();
  setNotesText("");
  notesSection.hidden = true;
}

// Starting to listen (or uploading) after a meeting ended begins a fresh meeting.
function startNewMeeting() {
  meetingEnded = false;
  wipeMeeting();
  setSession("idle");
  cost.claude = 0;
  cost.claudeBy = {};
  cost.fileSeconds = 0;
  cost.speechSeconds = 0;
  cost.fileSpeech = 0;
  updateCostMeter();
}

function notesTitle() {
  const heading = notesText().match(/^#\s+(.+)$/m);
  return (heading ? heading[1] : "Meeting notes").trim();
}

// Pull the action lines out of the notes, from sections like "Action items", "Follow-ups", "To-dos".
function actionItems(markdown) {
  const lines = [];
  let inActions = false;
  for (const line of markdown.split("\n")) {
    if (line.startsWith("## ")) inActions = /action|follow|to-?do/i.test(line);
    else if (inActions && line.trim().startsWith("- ") && !/none mentioned/i.test(line)) lines.push(line.trim());
  }
  return lines.join("\n");
}

function noteFields() {
  const body = notesText();
  return {
    category_id: categoryPicker.value,
    meeting_type_id: typePicker.value || null,
    title: notesTitle(),
    meeting_date: (meetingDate || new Date()).toLocaleDateString("en-CA"), // YYYY-MM-DD in local time
    body,
    action_items: actionItems(body),
  };
}

// Notes save themselves when written; this saves any edits made afterwards.
notesBox.addEventListener("input", () => {
  if (noteId) $("notes-save").disabled = false;
});

$("notes-save").addEventListener("click", async () => {
  if (!noteId || !notesText()) return;
  $("notes-save").disabled = true;
  try {
    const { title, body, action_items } = noteFields();
    await db.updateNote(noteId, { title, body, action_items });
    notesStatus.textContent = "Changes saved ✓";
    collectActionsFor(noteId);
    refreshBrain();
  } catch (err) {
    notesStatus.textContent = "Couldn't save: " + err.message;
    $("notes-save").disabled = false;
  }
});

$("notes-rewrite").addEventListener("click", () => {
  if (!$("notes-save").disabled && !confirm("Rewrite the notes? Your unsaved edits will be replaced.")) return;
  if ($("notes-save").disabled && !confirm("Rewrite the notes using the latest people and speaker names? This replaces the current notes.")) return;
  writeNotes();
});

// Copies with formatting (pastes nicely into email, Word, Notes), plus a plain-text version.
$("notes-copy").addEventListener("click", async () => {
  await copyNotes(notesBox);
  notesStatus.textContent = "Copied — paste into an email or document.";
});

$("notes-download").addEventListener("click", async () => {
  const button = $("notes-download");
  button.disabled = true;
  notesStatus.textContent = "Making the PDF…";
  try {
    const date = new Date().toLocaleDateString("en-CA");
    await downloadNotesPdf(notesBox, pdfName(notesTitle(), date), finalText.textContent);
    notesStatus.textContent = "PDF downloaded.";
  } catch (err) {
    notesStatus.textContent = "Couldn't make the PDF: " + err.message;
  } finally {
    button.disabled = false;
  }
});

$("notes-retry").addEventListener("click", writeNotes);

// Email a short recap of these notes (drafted by Claude, checked by Arun before sending).
$("notes-email").addEventListener("click", () => {
  if (!noteId) return;
  openRecap({
    noteId,
    title: notesTitle(),
    notesMarkdown: notesText(),
    notesEl: notesBox,
    getTranscript: async () => finalText.textContent,
    categoryId: categoryPicker.value,
    attendees: attendeesInput.value.trim(),
    model: notesModelPicker.value,
    onCost: (c) => addClaudeCost(c, "Recap email", notesModelPicker.value),
    onSent: (sent) => {
      notesStatus.textContent = recapLine(sent) + " ✓";
      refreshBrain();
    },
  });
});

// Add a follow-up or deadline from this meeting to Google Calendar (only when Arun asks).
$("notes-calendar").addEventListener("click", () => {
  if (!noteId) return;
  openCalendar({
    noteId,
    categoryId: categoryPicker.value,
    onCost: (c, model) => addClaudeCost(c, "Calendar event", model),
    onAdded: (added) => {
      notesStatus.textContent = calendarLine(added) + " ✓";
      refreshBrain();
    },
  });
});

// Close: the meeting is finished and saved; clear the screen for the next one.
$("notes-discard").addEventListener("click", () => {
  if (!$("notes-save").disabled && !confirm("Close without saving your latest edits?")) return;
  if (meetingEnded) startNewMeeting();
  else notesSection.hidden = true;
});

endButton.addEventListener("click", endMeeting);

// The transcript is saved as it runs (and can be resumed), but a refresh still stops the mic.
// Ask Chrome to warn first while listening, or with note edits not yet saved.
window.addEventListener("beforeunload", (event) => {
  const unsavedEdits = !notesSection.hidden && noteId && !$("notes-save").disabled;
  if (micStream || unsavedEdits) event.preventDefault();
});

// ---------- Saving the meeting as it runs, and resuming after a refresh ----------

async function saveTranscript() {
  if (!meetingId) return;
  const transcript = finalText.textContent;
  if (transcript.length === savedLength && !micStream) return;
  try {
    // Saved even when unchanged while listening: the fresh "updated" time tells other
    // devices this meeting is running, so they don't offer to resume it.
    await db.updateMeeting(meetingId, { transcript, cost_usd: Number(meetingCost().total.toFixed(4)) });
    savedLength = transcript.length;
  } catch {
    statusText.textContent = "⚠️ Couldn't save the transcript just now. Will keep trying…";
  }
}

function startAutosave() {
  stopAutosave();
  autosaveTimer = setInterval(saveTranscript, 5000);
}

function stopAutosave() {
  clearInterval(autosaveTimer);
  autosaveTimer = null;
}

function saveMeetingDetails() {
  if (!meetingId) return;
  db.updateMeeting(meetingId, {
    category_id: categoryPicker.value,
    meeting_type_id: typePicker.value || null,
  }).catch(() => {});
}

async function finishMeetingRow() {
  if (!meetingId) return;
  try {
    await db.updateMeeting(meetingId, {
      transcript: finalText.textContent,
      insights: liveMemory.insights,
      attendees: attendeesInput.value.trim(),
      speaker_names: speakerNames,
      status: "ended",
      ended_at: new Date().toISOString(),
    });
  } catch (err) {
    notesStatus.textContent = "⚠️ Couldn't save the final transcript: " + err.message;
  }
}

let unfinished = null;

// After a refresh or crash: offer to pick the meeting back up.
// Skipped if another device is still running it (it saved in the last 30 seconds).
async function offerResume() {
  if (micStream || meetingId) return;
  unfinished = await db.findUnfinishedMeeting().catch(() => null);
  if (!unfinished) return;
  const thisTabsMeeting = unfinished.id === sessionStorage.getItem("meetwatch-meeting");
  const otherDevices = true;
  if (otherDevices && !thisTabsMeeting && Date.now() - new Date(unfinished.updated_at).getTime() < 30000) return;
  const c = categories.find((x) => x.id === unfinished.category_id);
  const started = new Date(unfinished.started_at).toLocaleString("en-AU", {
    weekday: "short", hour: "numeric", minute: "2-digit",
  });
  $("resume-text").textContent =
    "Unfinished meeting from " + started + (c ? " · " + c.name : "");
  $("resume").hidden = false;
}

function loadUnfinished() {
  const m = unfinished;
  $("resume").hidden = true;
  if (!m) return false;
  if (meetingEnded) startNewMeeting();
  wipeMeeting();
  meetingId = m.id;
  sessionStorage.setItem("meetwatch-meeting", meetingId);
  if (m.category_id && categories.some((c) => c.id === m.category_id)) {
    categoryPicker.value = m.category_id;
    fillTypePicker(m.meeting_type_id || "");
    applyDefaults();
  }
  finalText.textContent = m.transcript;
  savedLength = m.transcript.length;
  setAttendees(m.attendees || "");
  calendarTitle = m.calendar_title || "";
  loadSpeakers(m.transcript, m.speaker_names);
  captionsAtLastInsight = m.transcript.length;
  liveMemory.insights = m.insights || [];
  for (const i of liveMemory.insights) addInsightCard(i.text, i.time);
  lastInsightText = liveMemory.insights.at(-1)?.text || "";
  endButton.disabled = false;
  return true;
}

$("resume-continue").addEventListener("click", () => {
  if (!loadUnfinished()) return;
  setSession("paused");
  startListening();
});

$("resume-end").addEventListener("click", async () => {
  if (!loadUnfinished()) return;
  meetingEnded = true;
  endButton.disabled = true;
  setSession("ended");
  await finishMeetingRow();
  await writeNotes();
});

// ---------- Upload a recording or transcript (e.g. a call recorded on the iPhone) ----------
// Audio goes straight from this page to Deepgram (with a short-lived pass) and is not kept.
// The transcript is saved to the Brain, then notes are written exactly like "End meeting".

$("upload").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  event.target.value = ""; // so the same file can be picked again
  if (!file) return;
  if (micStream || (meetingId && !meetingEnded)) {
    alert("Please end the current meeting first, then upload.");
    return;
  }
  if (meetingEnded) startNewMeeting(); // keeps any names typed in for this upload otherwise
  startButton.disabled = true;
  const textFile = isTextFile(file);
  job.start(file, textFile);

  try {
    statusText.textContent = "";
    const transcript = textFile ? cleanTranscript(await file.text()) : await transcribeFile(file);
    if (!transcript.trim()) throw new Error("no speech was found in that file");

    meetingDate = new Date(file.lastModified || Date.now());
    const row = await db.createMeeting({
      category_id: categoryPicker.value,
      meeting_type_id: typePicker.value || null,
      started_at: meetingDate.toISOString(),
      ended_at: new Date().toISOString(),
      status: "ended",
      transcript,
      attendees: attendeesInput.value.trim(),
    });
    meetingId = row.id;
    finalText.textContent = transcript;
    loadSpeakers(transcript, {});
    meetingEnded = true;
    endButton.disabled = true;
    setSession("ended");
    statusText.textContent = "";
    job.step("notes", "Writing the meeting notes — they appear below as they're written.");
    await writeNotes();
    job.finish();
  } catch (err) {
    job.fail("Couldn't use that file: " + err.message);
  }
  startButton.disabled = false;
});

// The progress card shown while an uploaded file is processed.
const job = (() => {
  const box = $("job");
  const bar = $("job-bar");
  const fill = $("job-fill");
  const steps = ["upload", "transcribe", "notes"];
  let timer = null;
  let startedAt = 0;

  const tick = () => {
    const s = Math.floor((Date.now() - startedAt) / 1000);
    $("job-time").textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  };
  const progress = (fraction) => {
    // a number 0–1 shows a filling bar; null shows a moving "busy" bar
    bar.classList.toggle("busy", fraction == null);
    fill.style.width = fraction == null ? "" : Math.round(fraction * 100) + "%";
  };

  return {
    start(file, textFile) {
      box.classList.remove("failed");
      box.querySelector(".spinner").hidden = false;
      $("job-title").textContent = file.name;
      $("job-sub").textContent = "";
      for (const li of box.querySelectorAll(".job-steps li")) {
        li.className = textFile && li.dataset.step !== "notes" ? "skip" : "";
      }
      $("upload-button").classList.add("is-disabled");
      $("upload").disabled = true;
      startedAt = Date.now();
      tick();
      clearInterval(timer);
      timer = setInterval(tick, 1000);
      box.hidden = false;
      box.scrollIntoView({ behavior: "smooth", block: "nearest" });
      if (textFile) this.step("notes", "Reading the transcript…");
    },
    step(name, text, fraction = null) {
      const at = steps.indexOf(name);
      for (const li of box.querySelectorAll(".job-steps li")) {
        if (li.classList.contains("skip")) continue;
        const i = steps.indexOf(li.dataset.step);
        li.className = i < at ? "done" : i === at ? "now" : "";
      }
      $("job-sub").textContent = text;
      progress(fraction);
    },
    progress,
    finish() {
      clearInterval(timer);
      box.hidden = true;
      this.release();
    },
    fail(message) {
      clearInterval(timer);
      box.classList.add("failed");
      $("job-sub").textContent = message;
      this.release();
    },
    release() {
      $("upload-button").classList.remove("is-disabled");
      $("upload").disabled = false;
    },
  };
})();

function isTextFile(file) {
  return /\.(txt|vtt|srt|md)$/i.test(file.name) || file.type.startsWith("text/");
}

// Strip subtitle timing lines (Zoom/Meet .vtt and .srt) so only the words remain.
function cleanTranscript(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => !/^WEBVTT/.test(line) && !/^\d+$/.test(line.trim()) && !/-->/.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function transcribeFile(file) {
  const sizeMB = (file.size / 1024 / 1024).toFixed(1);
  if (!file.size) throw new Error("it's empty");
  if (!/^(audio|video)\//.test(file.type) && !/\.(m4a|mp3|wav|mp4|mov|aac|ogg|opus|flac|webm|amr|3gp|mkv)$/i.test(file.name)) {
    throw new Error("it isn't a recording or transcript. Choose audio, video, or a .txt, .vtt or .srt file");
  }
  job.step("upload", "Sending " + sizeMB + " MB…", 0);
  const pass = await db.getSpeechPass();
  const params = new URLSearchParams({
    model: pass.model,
    language: pass.language,
    smart_format: "true",
    diarize: "true",     // label who is speaking (free for uploaded files)
    utterances: "true",
    mip_opt_out: "true", // tell Deepgram not to keep the audio
  });
  const names = attendeeNames();
  for (const name of names) params.append("keyterm", name); // spell attendees' names right
  // XMLHttpRequest (not fetch) so we can show how much of the file has been sent.
  const data = await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "https://api.deepgram.com/v1/listen?" + params);
    xhr.setRequestHeader("Authorization", "Bearer " + pass.token);
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const pct = e.loaded / e.total;
      job.step("upload", "Sending " + sizeMB + " MB… " + Math.round(pct * 100) + "%", pct);
    };
    xhr.upload.onload = () =>
      job.step("transcribe", "Turning speech into text and working out who spoke. A 1-hour call takes about a minute.");
    xhr.onload = () => {
      let body = {};
      try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body);
      else if (/corrupt|unsupported/i.test(body.err_msg)) reject(new Error("the recording is damaged or in a format that can't be read. Try saving it as MP3 or M4A"));
      else reject(new Error(body.err_msg || "the transcription service said " + xhr.status));
    };
    xhr.onerror = () => reject(new Error("the connection dropped — check your internet and try again"));
    xhr.send(file);
  });

  cost.fileSeconds += data.metadata?.duration || 0;
  const filePrice =
    (pass.filePricePerHour || 0) +
    (pass.fileDiarizePricePerHour || 0) +
    (names.length ? pass.keytermPricePerHour || 0 : 0);
  cost.fileSpeech += ((data.metadata?.duration || 0) / 3600) * filePrice;
  updateCostMeter();

  // "Speaker 1: …" lines, joining back-to-back pieces from the same person.
  const lines = [];
  for (const u of data.results?.utterances || []) {
    const who = "Speaker " + (u.speaker + 1);
    const last = lines.at(-1);
    if (last && last.who === who) last.text += " " + u.transcript;
    else lines.push({ who, text: u.transcript });
  }
  if (lines.length) return lines.map((l) => l.who + ": " + l.text).join("\n\n");
  return data.results?.channels?.[0]?.alternatives?.[0]?.transcript || "";
}

// ---------- People in the meeting, and who each speaker is ----------
// Deepgram labels voices "Speaker 1", "Speaker 2"… Arun can say who each one is; the captions
// (and the saved transcript) then use the real name. The names also help Deepgram spell them
// and help Claude say who said and owns what.

let speakerNames = {};          // { 1: "Arun" }
let liveLabelling = false;      // were speaker labels switched on when listening started?
let seenSpeakers = new Set();   // speaker numbers heard so far
let lastSpeaker = null;         // who spoke last, to start a new line when it changes

const speakerLabel = (n) => speakerNames[n] || "Speaker " + n;

// The names typed into "People in this meeting": "Arun (me), Priya – client" -> ["Arun", "Priya"]
function attendeeNames() {
  return attendeesInput.value
    .split(/[,;\n]/)
    .map((part) => part.split(/\s[-–—(]|\(/)[0].trim())
    .filter((name) => name.length > 1)
    .slice(0, 30);
}

// Final words from Deepgram, each with a speaker number.
function addWords(words) {
  let text = finalText.textContent;
  let newSpeaker = false;
  for (const w of words) {
    const n = speakerBase + (w.speaker ?? 0) + 1;
    if (n !== lastSpeaker) {
      if (!seenSpeakers.has(n)) newSpeaker = true;
      seenSpeakers.add(n);
      text = text.replace(/\s+$/, "") + (text.trim() ? "\n\n" : "") + speakerLabel(n) + ": ";
      lastSpeaker = n;
    }
    text += (w.punctuated_word || w.word) + " ";
  }
  finalText.textContent = text;
  if (newSpeaker) renderWhoIsWho();
}

// ---- Your voice, Mac app only (see docs/superpowers/specs/2026-12-09-voice-mac-trick-design.md) ----

// Speaker labels on: a speaker whose words come mostly through your mic is you.
function learnMyVoice(words) {
  for (const w of words) {
    const side = voiceSide.sideOf(w.start, w.end);
    if (!side) continue;
    const n = speakerBase + (w.speaker ?? 0) + 1;
    const v = (sideVotes[n] ??= { me: 0, total: 0 });
    v.total++;
    if (side === "me") v.me++;
  }
  // Only trust the split once someone else has clearly come through the Mac's sound
  // (not when the meeting is playing on another device's speaker into this mic).
  const isOthers = (v) => v.total >= 8 && v.me / v.total <= 0.3;
  if (!voiceSide.othersHeard() || !Object.values(sideVotes).some(isOthers)) return;
  for (const [n, v] of Object.entries(sideVotes)) {
    if (!speakerNames[n] && v.total >= 8 && v.me / v.total >= 0.7) setSpeakerName(Number(n), myName);
  }
}

// Speaker labels off: split lines into you and "Others" for free.
function addSideWords(words) {
  let text = finalText.textContent;
  for (const w of words) {
    const side = voiceSide.sideOf(w.start, w.end) || lastSide || "others";
    if (side !== lastSide) {
      text = text.replace(/\s+$/, "") + (text.trim() ? "\n\n" : "") + (side === "me" ? myName : "Others") + ": ";
      lastSide = side;
    }
    text += (w.punctuated_word || w.word) + " ";
  }
  finalText.textContent = text;
}

function resetSpeakers() {
  speakerNames = {};
  seenSpeakers = new Set();
  lastSpeaker = null;
  renderWhoIsWho();
}

// After a resume or an upload: work out which speakers are in the transcript.
function loadSpeakers(transcript, names) {
  speakerNames = { ...(names || {}) };
  seenSpeakers = new Set(Object.keys(speakerNames).map(Number));
  for (const m of transcript.matchAll(/^Speaker (\d+):/gm)) seenSpeakers.add(Number(m[1]));
  lastSpeaker = null;
  renderWhoIsWho();
}

function renderWhoIsWho() {
  whoIsWho.replaceChildren();
  whoIsWho.hidden = seenSpeakers.size === 0;
  if (whoIsWho.hidden) return;

  const title = document.createElement("strong");
  title.textContent = "Who's who";
  whoIsWho.append(title);

  const names = attendeeNames();
  for (const n of [...seenSpeakers].sort((a, b) => a - b)) {
    const label = document.createElement("label");
    label.append("Speaker " + n + " ");
    const picker = document.createElement("select");
    picker.add(new Option("— who is this? —", ""));
    const choices = new Set([...names, ...Object.values(speakerNames)]);
    for (const name of choices) picker.add(new Option(name, name));
    picker.add(new Option("Someone else…", "__other"));
    picker.value = speakerNames[n] || "";
    picker.addEventListener("change", async () => {
      let name = picker.value;
      if (name === "__other") {
        name = (await askText("Who is Speaker " + n + "?", "", "Save")) || "";
        if (!name) return (picker.value = speakerNames[n] || "");
        if (!attendeeNames().includes(name)) {
          setAttendees([attendeesInput.value.trim(), name].filter(Boolean).join(", "));
          savePeople();
        }
      }
      setSpeakerName(n, name);
    });
    label.append(picker);
    whoIsWho.append(label);
  }
}

// Rename a speaker everywhere in the captions (and the saved transcript).
function setSpeakerName(n, name) {
  const before = speakerLabel(n);
  if (name) speakerNames[n] = name;
  else delete speakerNames[n];
  const after = speakerLabel(n);
  if (before !== after) {
    const escaped = before.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    finalText.textContent = finalText.textContent.replace(new RegExp("(^|\\n)" + escaped + ":", "g"), "$1" + after + ":");
  }
  renderWhoIsWho();
  savePeople();
  if (meetingEnded && noteId) {
    notesStatus.textContent = "Names updated. Click ↻ Rewrite notes to use them in the notes.";
  }
}

let peopleTimer = null;
function savePeople() {
  if (!meetingId) return;
  clearTimeout(peopleTimer);
  peopleTimer = setTimeout(() => {
    db.updateMeeting(meetingId, {
      attendees: attendeesInput.value.trim(),
      calendar_title: calendarTitle,
      speaker_names: speakerNames,
      transcript: finalText.textContent,
    }).then(() => (savedLength = finalText.textContent.length)).catch(() => {});
  }, 600);
}

attendeesInput.addEventListener("input", () => {
  savePeople();
  renderWhoIsWho();
  if (meetingEnded && noteId) {
    notesStatus.textContent = "People updated. Click ↻ Rewrite notes to use them in the notes.";
  }
});

// ---------- Display helpers for the new layout ----------

// Insight text ("Key points:\n- …\nActions spotted:\n- …") shown with small headings and bullets.
const INSIGHT_HEADINGS = { "key points": "Key points", "actions spotted": "Actions", "actions": "Actions",
  "questions to ask": "Ask next", "ask next": "Ask next" };

function renderInsight(el, text) {
  el.replaceChildren();
  let list = null;
  for (const raw of String(text).split("\n")) {
    const line = raw.trim();
    if (!line) { list = null; continue; }
    const heading = line.match(/^([A-Za-z ]+):\s*(.*)$/);
    const label = heading && INSIGHT_HEADINGS[heading[1].trim().toLowerCase()];
    if (label) {
      const h = document.createElement("h3");
      h.textContent = label;
      el.append(h);
      list = null;
      if (heading[2]) { const p = document.createElement("p"); p.textContent = heading[2]; el.append(p); }
    } else if (/^[-•*]\s+/.test(line)) {
      if (!list) { list = document.createElement("ul"); el.append(list); }
      const li = document.createElement("li");
      li.textContent = line.replace(/^[-•*]\s+/, "");
      list.append(li);
    } else {
      list = null;
      const p = document.createElement("p");
      p.textContent = line;
      el.append(p);
    }
  }
}

// Only the newest insight shows; older ones fold behind "N earlier insights".
const insightsMore = $("insights-more");
insightsList.classList.add("collapsed");
function updateInsightsMore() {
  const older = insightsList.querySelectorAll(".insight").length - 1;
  insightsMore.hidden = older < 1;
  const collapsed = insightsList.classList.contains("collapsed");
  insightsMore.textContent = collapsed
    ? older + " earlier insight" + (older === 1 ? "" : "s") + " — show"
    : "Show only the latest";
}
insightsMore.addEventListener("click", () => {
  insightsList.classList.toggle("collapsed");
  updateInsightsMore();
});

// The transcript (kept as plain text in #final-text) shown as tidy turns: name, then words.
const turnsBox = $("turns");
let followLatest = true;
let turnsQueued = false;
function renderTurns() {
  turnsQueued = false;
  const text = finalText.textContent.trim();
  turnsBox.replaceChildren();
  if (!text) {
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = "The conversation will appear here once you start listening.";
    turnsBox.append(p);
    return;
  }
  for (const block of text.split(/\n{2,}/)) {
    const m = block.match(/^([^:\n]{1,40}):\s([\s\S]*)$/);
    const turn = document.createElement("div");
    turn.className = "turn";
    if (m) {
      const who = document.createElement("div");
      who.className = "who";
      who.textContent = m[1];
      turn.append(who);
    }
    const p = document.createElement("p");
    p.textContent = m ? m[2] : block;
    turn.append(p);
    turnsBox.append(turn);
  }
  if (followLatest) captionsBox.scrollTop = captionsBox.scrollHeight;
  else jumpLatest.classList.add("show");
}

// Auto-scroll only while you're at the bottom. Scroll up to read and it stays put;
// "Jump to latest" (or scrolling back down) turns following on again.
const jumpLatest = $("jump-latest");
captionsBox.addEventListener("scroll", () => {
  followLatest = captionsBox.scrollHeight - captionsBox.scrollTop - captionsBox.clientHeight < 60;
  if (followLatest) jumpLatest.classList.remove("show");
}, { passive: true });
jumpLatest.addEventListener("click", () => {
  followLatest = true;
  captionsBox.scrollTop = captionsBox.scrollHeight;
  jumpLatest.classList.remove("show");
});
new MutationObserver(() => {
  if (!turnsQueued) {
    turnsQueued = true;
    requestAnimationFrame(renderTurns);
  }
}).observe(finalText, { childList: true, characterData: true, subtree: true });

// "Use these" on the calendar bar: add the event's guests to the people (keeping anyone already
// there) and remember the event's name for the notes title.
function useCalendarEvent(event) {
  const have = peopleList();
  const known = new Set(have.map((p) => p.split(/\s[-–—(]/)[0].trim().toLowerCase()));
  const add = event.guests.map((g) => g.name).filter((n) => n && !known.has(n.toLowerCase()));
  calendarTitle = event.title;
  changePeople([...have, ...add]); // also saves to the meeting
  statusText.textContent = "People filled from your calendar: " + event.title;
}

// People shown as chips; the comma-separated list lives in the hidden #attendees field.
const peopleChips = $("people-chips");
const peopleInput = $("people-input");

function peopleList() {
  return attendeesInput.value.split(",").map((p) => p.trim()).filter(Boolean);
}

function setAttendees(value) {
  attendeesInput.value = value;
  renderPeople();
}

function changePeople(list) {
  setAttendees(list.join(", "));
  attendeesInput.dispatchEvent(new Event("input")); // saves, and updates Who's who
}

function renderPeople() {
  peopleChips.replaceChildren();
  for (const [i, person] of peopleList().entries()) {
    const chip = document.createElement("span");
    chip.className = "person";
    chip.append(person);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.setAttribute("aria-label", "Remove " + person);
    remove.innerHTML = '<svg class="i"><use href="#i-x"/></svg>';
    remove.addEventListener("click", () => changePeople(peopleList().filter((_, j) => j !== i)));
    chip.append(remove);
    peopleChips.append(chip);
  }
}

function addTypedPeople() {
  const typed = peopleInput.value.split(",").map((p) => p.trim()).filter(Boolean);
  peopleInput.value = "";
  if (typed.length) changePeople([...peopleList(), ...typed]);
}

$("people-add").addEventListener("click", () => {
  peopleInput.hidden = false;
  $("people-add").hidden = true;
  peopleInput.focus();
});
peopleInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === ",") {
    event.preventDefault();
    addTypedPeople();
  } else if (event.key === "Escape") {
    peopleInput.value = "";
    peopleInput.blur();
  }
});
peopleInput.addEventListener("blur", () => {
  peopleSuggest.hidden = true;
  addTypedPeople();
  peopleInput.hidden = true;
  $("people-add").hidden = false;
});

// Suggestions while typing a person: People book first, then Google Contacts / people emailed.
const peopleSuggest = $("people-suggest");
let peopleBook = null;
const lookUpPeople = debounced(googleContacts);
peopleInput.addEventListener("focus", async () => {
  if (!peopleBook) peopleBook = await db.listPeople().catch(() => []);
});
peopleInput.addEventListener("input", () => {
  const typed = peopleInput.value.split(",").pop().trim();
  const q = typed.toLowerCase();
  const show = (google) => {
    if (peopleInput.value.split(",").pop().trim().toLowerCase() !== q) return;
    const have = new Set(peopleList().map((p) => p.split(/\s[-–—(]/)[0].trim().toLowerCase()));
    const seen = new Set();
    const items = [...(peopleBook || []).filter((p) => (p.name + " " + p.email).toLowerCase().includes(q)), ...google]
      .filter((p) => {
        const name = (p.name || "").trim();
        const key = p.email.toLowerCase();
        if (!name || have.has(name.toLowerCase()) || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 6);
    peopleSuggest.replaceChildren(...items.map((p) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "suggest-item";
      b.textContent = p.name + " · " + p.email;
      b.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const rest = peopleInput.value.split(",").slice(0, -1).map((x) => x.trim()).filter(Boolean);
        peopleInput.value = "";
        changePeople([...peopleList(), ...rest, p.name]);
        peopleSuggest.hidden = true;
      });
      return b;
    }));
    peopleSuggest.hidden = !items.length;
  };
  if (q.length < 2) return (peopleSuggest.hidden = true);
  show([]);
  lookUpPeople(q, show);
});

// ---------- Live view on other devices ----------

// What this device has sent to the live view during the current meeting, kept in memory only
// (never saved), so a phone that opens late or refreshes can catch up.
let liveMemory = { insights: [], answer: null };

function meetingState(state) {
  const c = categories.find((x) => x.id === categoryPicker.value);
  return {
    state: state || (socket ? "listening" : meetingEnded ? "ended" : "paused"),
    category: c ? c.name : "",
    cost: meetingCost().total,
  };
}

function sendMeetingState(state) {
  sendLive("meeting", meetingState(state));
}

function showRemoteInsight({ text, time }) {
  $("live-remote").hidden = false;
  addInsightCard(text, time).classList.add("remote");
}

const liveHandlers = {
  meeting({ state, category, cost: c }) {
    if (micStream) return; // this device is running its own meeting
    $("live-remote").hidden = false;
    const label = { listening: "listening", paused: "paused", ended: "meeting ended" }[state] || state;
    $("live-remote-status").textContent = " — " + category + ", " + label + " · US$" + Number(c).toFixed(3);
    if (state === "listening" && meetingEnded === false) statusText.textContent = "Watching live…";
  },
  insight(payload) {
    if (micStream) return;
    showRemoteInsight(payload);
  },
  // Another device just opened: if a meeting is going on here, send it what it missed.
  hello() {
    const hasMeeting = micStream || meetingId || liveMemory.insights.length || liveMemory.answer;
    if (!hasMeeting || meetingEnded) return;
    sendLive("catchup", { meeting: meetingState(), ...liveMemory });
  },
  catchup({ meeting, insights, answer }) {
    if (micStream) return;
    $("resume").hidden = true;
    insightsList.querySelectorAll(".insight.remote").forEach((el) => el.remove());
    liveHandlers.meeting(meeting);
    insights.forEach(showRemoteInsight);
    if (answer) liveHandlers.answer(answer);
  },
  answer({ question, text }) {
    if (micStream) return;
    answerBox.hidden = false;
    answerBox.textContent = "Q: " + question + "\n\n" + text;
  },
};

boot();
