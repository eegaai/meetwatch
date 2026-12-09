// The Actions tab: every action from every meeting (collected by Haiku when notes are saved),
// split into "Mine" and "Waiting on others". Tick to mark done; overdue ones in red; add or edit by hand.

import * as db from "./db.js";
import { askConfirm } from "./ask.js";
import { openFromLink } from "./brain.js";

const $ = (id) => document.getElementById(id);
let getLists = () => ({ categories: [] });
let me = "Me";
let onCost = () => {};
let editingId = null;

export function initActions(listsFn, opts = {}) {
  getLists = listsFn;
  me = opts.name || "Me";
  onCost = opts.onCost || onCost;
  $("actions-category").addEventListener("change", refreshActions);
  $("actions-show").addEventListener("change", refreshActions);
  $("actions-add").addEventListener("click", () => openForm());
  $("action-cancel").addEventListener("click", closeForm);
  $("action-form").addEventListener("submit", saveForm);
  // Meetings saved before the tracker existed (or while offline) get collected quietly.
  db.collectAllActions().then((r) => r?.costUsd && onCost(r.costUsd, "claude-haiku-5-5")).catch(() => {});
}

// Called after a meeting's notes are saved or edited.
export function collectActionsFor(noteId) {
  if (!noteId) return;
  db.collectActions(noteId)
    .then((r) => {
      onCost(r.costUsd, "claude-haiku-5-5");
      if (!$("tab-actions").hidden) refreshActions();
    })
    .catch(() => {}); // the catch-up on next start will try again
}

function fillCategoryPickers() {
  const { categories } = getLists();
  for (const [id, keep] of [["actions-category", 1], ["action-category", 1]]) {
    const picker = $(id);
    const value = picker.value;
    picker.length = keep;
    for (const c of categories) picker.add(new Option(c.name, c.id));
    picker.value = value;
  }
}

const today = () => new Date().toLocaleDateString("en-CA");
const niceDate = (d) => new Date(d + "T00:00").toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });

export async function refreshActions() {
  fillCategoryPickers();
  const status = $("actions-status");
  let rows;
  try {
    rows = await db.listActions({ categoryId: $("actions-category").value, show: $("actions-show").value });
  } catch (err) {
    status.textContent = "Couldn't load actions: " + err.message;
    return;
  }
  status.textContent = "";
  // Overdue first, then by due date (no date last), newest meeting first.
  rows.sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999") ||
    (b.notes?.meeting_date || "").localeCompare(a.notes?.meeting_date || ""));
  const mine = rows.filter((r) => r.mine);
  const others = rows.filter((r) => !r.mine);
  render($("actions-mine"), mine, "Nothing here — nice.");
  render($("actions-others"), others, "Nobody owes you anything right now.");
  $("mine-count").textContent = mine.length ? String(mine.length) : "";
  $("others-count").textContent = others.length ? String(others.length) : "";
}

function render(list, rows, empty) {
  list.replaceChildren();
  if (!rows.length) {
    const p = document.createElement("p");
    p.className = "muted empty";
    p.textContent = empty;
    list.append(p);
    return;
  }
  for (const a of rows) list.append(actionRow(a));
}

function actionRow(a) {
  const row = document.createElement("div");
  row.className = "action-row" + (a.done ? " done" : "");

  const tick = document.createElement("input");
  tick.type = "checkbox";
  tick.className = "action-tick";
  tick.checked = a.done;
  tick.setAttribute("aria-label", (a.done ? "Mark not done: " : "Mark done: ") + a.text);
  tick.addEventListener("change", async () => {
    row.classList.toggle("done", tick.checked);
    try {
      await db.updateAction(a.id, { done: tick.checked, done_at: tick.checked ? new Date().toISOString() : null });
      a.done = tick.checked;
      if ($("actions-show").value !== "all") setTimeout(refreshActions, 600); // let the tick be seen first
    } catch (err) {
      tick.checked = !tick.checked;
      row.classList.toggle("done", tick.checked);
      $("actions-status").textContent = "Couldn't save: " + err.message;
    }
  });

  const main = document.createElement("div");
  main.className = "action-main";
  const text = document.createElement("span");
  text.className = "action-text";
  text.textContent = a.text;
  const meta = document.createElement("span");
  meta.className = "action-meta";
  if (!a.mine && a.owner) meta.append(a.owner);
  if (a.due) {
    const due = document.createElement("span");
    const overdue = !a.done && a.due < today();
    due.className = overdue ? "overdue" : "";
    due.textContent = (overdue ? "Overdue · " : "Due ") + niceDate(a.due);
    if (meta.childNodes.length) meta.append(" · ");
    meta.append(due);
  }
  if (a.notes) {
    const link = document.createElement("button");
    link.type = "button";
    link.className = "linkish";
    link.textContent = a.notes.title;
    link.title = "Open this meeting in the Brain";
    link.addEventListener("click", () => openFromLink("note", a.note_id));
    if (meta.childNodes.length) meta.append(" · ");
    meta.append(link);
  }
  main.append(text, meta);

  const edit = document.createElement("button");
  edit.type = "button";
  edit.className = "btn sm ghost";
  edit.textContent = "Edit";
  edit.addEventListener("click", () => openForm(a));

  row.append(tick, main, edit);
  return row;
}

function openForm(a = null) {
  fillCategoryPickers();
  editingId = a?.id ?? null;
  $("action-text").value = a?.text ?? "";
  $("action-owner").value = a ? (a.mine ? "" : a.owner) : "";
  $("action-owner").placeholder = me;
  $("action-due").value = a?.due ?? "";
  $("action-category").value = a?.category_id ?? ($("actions-category").value || "");
  const form = $("action-form");
  form.querySelector(".action-delete")?.remove();
  if (a) {
    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn danger action-delete";
    del.textContent = "Delete";
    del.addEventListener("click", async () => {
      if (!(await askConfirm('Delete "' + a.text + '"?', "Delete"))) return;
      await db.deleteAction(a.id).catch((err) => ($("actions-status").textContent = "Couldn't delete: " + err.message));
      closeForm();
      refreshActions();
    });
    form.querySelector(".action-form-row.end").prepend(del);
  }
  form.hidden = false;
  $("action-text").focus();
}

function closeForm() {
  $("action-form").hidden = true;
  editingId = null;
}

async function saveForm(e) {
  e.preventDefault();
  const owner = $("action-owner").value.trim();
  const mine = !owner || owner.toLowerCase() === "me" || owner.toLowerCase() === me.toLowerCase();
  const fields = {
    text: $("action-text").value.trim(),
    owner: mine ? me : owner,
    mine,
    due: $("action-due").value || null,
    category_id: $("action-category").value || null,
    manual: true, // hand-made or hand-edited: re-collecting never overwrites it
  };
  if (!fields.text) return;
  try {
    if (editingId) await db.updateAction(editingId, fields);
    else await db.addAction(fields);
    closeForm();
    refreshActions();
  } catch (err) {
    $("actions-status").textContent = "Couldn't save: " + err.message;
  }
}
