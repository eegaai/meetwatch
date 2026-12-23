// The Brain tab: search and filter saved notes; manage context files.

import * as db from "./db.js";
import { renderNotes } from "./notes-format.js";
import { askText } from "./ask.js";
import { copyNotes, downloadNotesPdf, pdfName } from "./notes-share.js";
import { openRecap, recapLine } from "./email.js";
import { openCalendar, calendarLine } from "./calendar.js";

const $ = (id) => document.getElementById(id);
let getLists = () => ({ categories: [], meetingTypes: [] });

export async function initBrain(listsFn) {
  getLists = listsFn;
  fillFilterPickers();

  let typingTimer;
  $("brain-search").addEventListener("input", () => {
    clearTimeout(typingTimer);
    typingTimer = setTimeout(refreshBrain, 300);
  });
  $("brain-category").addEventListener("change", () => {
    fillTypeFilter();
    refreshBrain();
  });
  $("brain-type").addEventListener("change", refreshBrain);
  $("brain-since").addEventListener("change", refreshBrain);
  $("context-form").addEventListener("submit", addContextFile);

  // "Meeting notes | Context files" switch
  for (const b of document.querySelectorAll(".seg-b")) {
    b.addEventListener("click", () => {
      for (const x of document.querySelectorAll(".seg-b")) {
        x.classList.toggle("on", x === b);
        x.setAttribute("aria-selected", String(x === b));
      }
      $("panel-notes").hidden = b.dataset.panel !== "notes";
      $("panel-context").hidden = b.dataset.panel !== "context";
    });
  }

  await refreshBrain();
}

function fillFilterPickers() {
  const { categories } = getLists();
  for (const id of ["brain-category", "context-category"]) {
    const picker = $(id);
    picker.length = 1; // keep the "All categories" option
    for (const c of categories) picker.add(new Option(c.name, c.id));
  }
  fillTypeFilter();
}

function fillTypeFilter() {
  const { meetingTypes } = getLists();
  const picker = $("brain-type");
  const categoryId = $("brain-category").value;
  picker.length = 1; // keep "All types"
  for (const t of meetingTypes.filter((t) => !categoryId || t.category_id === categoryId)) {
    picker.add(new Option(t.name, t.id));
  }
}

export async function refreshBrain() {
  fillFilterPickers();
  await Promise.all([showNotes(), showContextFiles()]);
}

let showing = 50; // how many meetings are listed; "Show more" adds to it

async function showNotes() {
  const list = $("brain-list");
  const { categories, meetingTypes } = getLists();
  let notes;
  try {
    notes = await db.searchNotes({
      text: $("brain-search").value.trim(),
      categoryId: $("brain-category").value,
      meetingTypeId: $("brain-type").value,
      since: $("brain-since").value,
      limit: showing + 1, // one extra tells us whether there are more
    });
  } catch (err) {
    list.innerHTML = "";
    list.append(hint("Couldn't load notes: " + err.message));
    return;
  }

  list.innerHTML = "";
  if (!notes.length) {
    const filtered = ["brain-search", "brain-category", "brain-type", "brain-since"].some((id) => $(id).value.trim());
    return list.append(hint(filtered ? "No meetings match. Try another word, or clear the filters." : "No saved notes yet. They appear here when a meeting ends."));
  }

  const more = notes.length > showing;
  for (const n of notes.slice(0, showing)) {
    const c = categories.find((x) => x.id === n.category_id);
    const t = meetingTypes.find((x) => x.id === n.meeting_type_id);

    const card = document.createElement("details");
    card.className = "note-card";
    card.style.borderLeftColor = c?.colour || "#DDD6CC";

    const summary = document.createElement("summary");
    const title = document.createElement("strong");
    title.textContent = n.title;
    const meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = [
      new Date(n.meeting_date + "T00:00").toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }),
      c ? c.name : "Uncategorised",
      t?.name,
    ].filter(Boolean).join(" · ");
    const excerpt = document.createElement("span");
    excerpt.className = "excerpt";
    excerpt.textContent = summaryLine(n.body);
    summary.append(title, meta, excerpt);
    const recaps = Array.isArray(n.recaps) ? n.recaps : [];
    if (recaps.length) {
      summary.append(el("span", "recap-sent", recapLine(recaps.at(-1)) + (recaps.length > 1 ? " (+" + (recaps.length - 1) + " earlier)" : "")));
    }
    const events = Array.isArray(n.calendar_events) ? n.calendar_events : [];
    if (events.length) summary.append(calendarLink(events.at(-1), events.length));
    card.dataset.noteId = n.id;

    const body = document.createElement("div");
    body.className = "note-doc";
    renderNotes(n.body, body);

    const rename = renameButton(n.title, async (newTitle) => {
      await db.updateNote(n.id, { title: newTitle });
      title.textContent = newTitle;
      n.title = newTitle;
    });

    const del = document.createElement("button");
    del.className = "btn sm danger";
    del.textContent = "Delete";
    del.addEventListener("click", async () => {
      if (!confirm('Delete "' + n.title + '" from the Brain?')) return;
      await db.deleteNote(n.id);
      showNotes();
    });

    const copy = iconButton("i-copy", "Copy", async () => {
      await copyNotes(body);
      return "Copied";
    });
    const pdf = iconButton("i-download", "Download PDF", async () => {
      const meeting = n.meeting_id ? await db.getMeeting(n.meeting_id) : null;
      await downloadNotesPdf(body, pdfName(n.title, n.meeting_date), meeting?.transcript);
      return "Downloaded";
    });

    const email = document.createElement("button");
    email.className = "btn sm";
    email.innerHTML = '<svg class="i"><use href="#i-mail"/></svg>Email recap';
    email.addEventListener("click", () => recapFor(n, body));

    const cal = document.createElement("button");
    cal.className = "btn sm";
    cal.innerHTML = '<svg class="i"><use href="#i-calendar"/></svg>Add to calendar';
    cal.addEventListener("click", () =>
      openCalendar({
        noteId: n.id,
        categoryId: n.category_id,
        onAdded: (added) => {
          n.calendar_events = [...events, added];
          summary.querySelector(".cal-added")?.remove();
          summary.append(calendarLink(added, n.calendar_events.length));
        },
      }));

    // Buttons go first, right under the title, so they're found without scrolling long notes.
    const actions = actionsRow(copy, pdf, email, cal, rename, del);
    actions.classList.add("actions-top");
    card.append(summary, actions, body);
    if (n.meeting_id) card.append(transcriptSection(n.meeting_id));
    list.append(card);
  }
  if (more) {
    const button = el("button", "btn", "Show more meetings");
    button.type = "button";
    button.addEventListener("click", () => {
      showing += 50;
      showNotes();
    });
    list.append(button);
  }
}

// "Added to calendar: Tue 16 Dec, 10:00 am" — opens the event in Google Calendar.
function calendarLink(added, count) {
  const a = document.createElement("a");
  a.className = "recap-sent cal-added";
  a.href = added.link;
  a.target = "_blank";
  a.rel = "noopener";
  a.textContent = calendarLine(added) + (count > 1 ? " (+" + (count - 1) + " earlier)" : "");
  a.addEventListener("click", (e) => {
    e.stopPropagation();
    if (window.meetwatchDesktop) { e.preventDefault(); window.meetwatchDesktop.openExternal(added.link); }
  });
  return a;
}

// "Transcript" fold-out under a note: loaded only when opened.
function transcriptSection(meetingId) {
  const box = document.createElement("details");
  box.className = "transcript-fold";
  const label = document.createElement("summary");
  label.textContent = "Transcript";
  const text = document.createElement("pre");
  text.className = "note-body";
  text.textContent = "Loading…";
  box.append(label, text);
  box.addEventListener("toggle", async () => {
    if (!box.open || box.dataset.loaded) return;
    try {
      const m = await db.getMeeting(meetingId);
      text.textContent = m?.transcript?.trim() || "(No transcript saved.)";
      box.dataset.loaded = "1";
    } catch (err) {
      text.textContent = "Couldn't load it: " + err.message;
    }
  });
  return box;
}

async function showContextFiles() {
  const list = $("context-list");
  const { categories } = getLists();
  const files = await db.loadContextFiles().catch(() => []);
  list.innerHTML = "";
  if (!files.length) return list.append(hint("No context files yet."));

  for (const f of files) {
    const c = categories.find((x) => x.id === f.category_id);
    const card = document.createElement("details");
    card.className = "note-card";
    const summary = document.createElement("summary");
    const title = document.createElement("strong");
    title.textContent = f.name;
    const meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = c ? c.name : "All categories";
    summary.append(title, meta);
    const body = document.createElement("pre");
    body.className = "note-body";
    body.textContent = f.body;
    const rename = renameButton(f.name, async (newName) => {
      await db.updateContextFile(f.id, { name: newName });
      title.textContent = newName;
      f.name = newName;
    });
    const del = document.createElement("button");
    del.className = "btn sm danger";
    del.textContent = "Delete";
    del.addEventListener("click", async () => {
      if (!confirm('Delete the context file "' + f.name + '"?')) return;
      await db.deleteContextFile(f.id);
      showContextFiles();
    });
    card.append(summary, body, actionsRow(rename, del));
    list.append(card);
  }
}

async function addContextFile(event) {
  event.preventDefault();
  try {
    await db.saveContextFile({
      name: $("context-name").value.trim(),
      category_id: $("context-category").value || null,
      body: $("context-body").value.trim(),
    });
    event.target.reset();
    showContextFiles();
  } catch (err) {
    alert("Couldn't add it: " + err.message);
  }
}

// "Rename" — asks for the new name, then calls save(newName).
function renameButton(current, save) {
  const button = document.createElement("button");
  button.className = "btn sm";
  button.innerHTML = '<svg class="i"><use href="#i-pencil"/></svg>Rename';
  button.addEventListener("click", async () => {
    const name = await askText("New name", button.dataset.current || current, "Rename");
    if (!name || name === (button.dataset.current || current)) return;
    try {
      await save(name);
      button.dataset.current = name;
    } catch (err) {
      alert("Couldn't rename it: " + err.message);
    }
  });
  return button;
}

// A small button with an icon. `run` does the work and returns a short "done" word,
// shown on the button for two seconds.
function iconButton(icon, label, run) {
  const button = document.createElement("button");
  button.className = "btn sm";
  const show = (text) => (button.innerHTML = '<svg class="i"><use href="#' + icon + '"/></svg>' + text);
  show(label);
  button.addEventListener("click", async () => {
    button.disabled = true;
    show("Working…");
    try {
      show(await run());
    } catch (err) {
      show(label);
      alert("Couldn't do that: " + err.message);
    }
    button.disabled = false;
    setTimeout(() => show(label), 2000);
  });
  return button;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

// Email recap for a saved note (from the Brain, or a digest link).
async function recapFor(n, bodyEl) {
  const meeting = n.meeting_id ? await db.getMeeting(n.meeting_id).catch(() => null) : null;
  const { categories } = getLists();
  const category = categories.find((c) => c.id === n.category_id);
  openRecap({
    noteId: n.id,
    title: n.title,
    notesMarkdown: n.body,
    notesEl: bodyEl,
    getTranscript: async () => meeting?.transcript || "",
    categoryId: n.category_id,
    attendees: meeting?.attendees || (n.body.match(/^Attendees:\s*(.+)$/m)?.[1] ?? ""),
    model: category?.default_notes_model || "claude-haiku-5-5",
    onSent: () => showNotes(),
  });
}

// Links from emails: "#note=<id>" opens that note; "#recap=<id>" opens its Email recap window.
export async function openFromLink(kind, id) {
  const n = await db.getNote(id);
  if (!n) return false;
  document.querySelector('.tab[data-tab="brain"]')?.click();
  document.querySelector('.seg-b[data-panel="notes"]')?.click();
  for (const id of ["brain-search", "brain-category", "brain-type", "brain-since"]) $(id).value = "";
  await showNotes();
  const card = [...document.querySelectorAll(".note-card")].find((c) => c.dataset.noteId === id);
  if (card) {
    card.open = true;
    card.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  if (kind === "recap") {
    const bodyEl = card?.querySelector(".note-doc") || (() => {
      const div = document.createElement("div");
      renderNotes(n.body, div);
      return div;
    })();
    recapFor(n, bodyEl);
  }
  return true;
}

function actionsRow(...buttons) {
  const row = document.createElement("div");
  row.className = "card-actions";
  row.append(...buttons);
  return row;
}

// A one-line preview for the card: the TL;DR (or first real sentence) of the notes.
function summaryLine(body) {
  const lines = String(body || "").split("\n").map((l) => l.trim());
  const tldr = lines.findIndex((l) => /^##\s*tl;?dr/i.test(l));
  const pool = tldr >= 0 ? lines.slice(tldr + 1) : lines;
  const line = pool.find((l) => l && !l.startsWith("#") && !/^(date|attendees):/i.test(l)) || "";
  return line.replace(/^[-*]\s+/, "").replace(/\*\*/g, "");
}

function hint(text) {
  const p = document.createElement("p");
  p.className = "empty";
  p.textContent = text;
  return p;
}
