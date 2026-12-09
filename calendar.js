// The "Add to calendar" window: MeetWatch pre-fills one event from the meeting (a follow-up or a
// deadline it heard), Arun changes anything he likes, then presses Add. His calendar only — no invites.
import * as db from "./db.js";
import { getAccounts, defaultAccountFor, connectGmail, refreshAccounts } from "./email-settings.js";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
};
const row = (label, ...field) =>
  el("label", { className: "recap-row" }, el("span", { className: "recap-label", textContent: label }), ...field);

/** opts: { noteId, categoryId, onCost(cost, model), onAdded(added) } */
export async function openCalendar(opts) {
  if (!getAccounts().length) await refreshAccounts().catch(() => {});
  const dialog = el("dialog", { className: "recap cal" });
  const close = () => dialog.close();
  const status = el("p", { className: "recap-status", role: "status" });
  const header = el("div", { className: "recap-h" }, el("h2", { textContent: "Add to calendar" }),
    el("button", { className: "icon-btn", type: "button", ariaLabel: "Close", textContent: "×", onclick: close }));

  // --- No Google account connected yet ---
  if (!getAccounts().length) {
    const connect = el("button", { className: "btn primary", type: "button", textContent: "Connect Google account" });
    connect.addEventListener("click", () => connectGmail().catch((err) => (status.textContent = "Couldn't start: " + err.message)));
    dialog.append(header,
      el("div", { className: "recap-body" },
        el("p", { textContent: "Connect a Google account first (Settings → Email). MeetWatch only adds the events you ask for." }), status),
      el("div", { className: "recap-f" }, el("span", { className: "spacer" }),
        el("button", { className: "btn", type: "button", textContent: "Cancel", onclick: close }), connect));
    return show(dialog);
  }

  const calendar = el("select", { className: "recap-input" });
  for (const a of getAccounts()) calendar.add(new Option(a.email, a.id));
  calendar.value = defaultAccountFor(opts.categoryId)?.id || getAccounts()[0].id;

  const title = el("input", { className: "recap-input", type: "text", placeholder: "Event title" });
  const date = el("input", { className: "recap-input", type: "date" });
  const time = el("input", { className: "recap-input", type: "time", step: 300 });
  const length = el("select", { className: "recap-input" });
  for (const [m, label] of [[15, "15 min"], [30, "30 min"], [45, "45 min"], [60, "1 hour"], [90, "1½ hours"], [120, "2 hours"], [180, "3 hours"]]) {
    length.add(new Option(label, m));
  }
  length.value = "60";
  const allDay = el("input", { type: "checkbox", className: "switch", role: "switch" });
  const description = el("textarea", { className: "recap-input cal-desc", rows: 3, placeholder: "Notes for the event (optional)" });
  const timeRow = el("div", { className: "cal-time" }, time, length);
  allDay.addEventListener("change", () => timeRow.classList.toggle("muted", allDay.checked));

  // Tells Arun when the chosen account hasn't allowed calendar access yet.
  const permission = el("p", { className: "recap-status cal-perm" });
  const checkPermission = () => {
    const acc = getAccounts().find((a) => a.id === calendar.value);
    permission.replaceChildren();
    if (acc && !acc.calendar) {
      permission.append("This account hasn't allowed calendar access yet. ",
        el("button", { className: "btn sm", type: "button", textContent: "Allow calendar", onclick: () => connectGmail(acc.email) }));
    }
  };
  calendar.addEventListener("change", checkPermission);

  const cancel = el("button", { className: "btn", type: "button", textContent: "Cancel", onclick: close });
  const add = el("button", { className: "btn primary", type: "button", textContent: "Add", disabled: true });

  dialog.append(header,
    el("div", { className: "recap-body" },
      row("Calendar", calendar),
      permission,
      row("Title", title),
      row("Date", date),
      el("label", { className: "recap-row recap-switch" }, el("span", { className: "recap-label" }),
        el("span", { textContent: "All day (e.g. a deadline)" }), allDay),
      el("div", { className: "recap-row" }, el("span", { className: "recap-label", textContent: "Time" }), timeRow),
      row("Notes", description),
      el("p", { className: "recap-status", textContent: "Goes in your calendar only — nobody is invited." }),
      status),
    el("div", { className: "recap-f" }, el("span", { className: "spacer" }), cancel, add));
  show(dialog);
  checkPermission();

  // --- Pre-fill from the meeting ---
  status.textContent = "Finding the follow-up in this meeting…";
  try {
    const { suggestion: s, costUsd, model } = await db.suggestCalendarEvent(opts.noteId);
    opts.onCost?.(costUsd, model);
    title.value = s.title;
    date.value = s.date;
    time.value = s.time || "10:00";
    allDay.checked = !s.time;
    allDay.dispatchEvent(new Event("change"));
    if ([...length.options].some((o) => o.value === String(s.durationMinutes))) length.value = String(s.durationMinutes);
    description.value = s.description;
    status.textContent = "Check the details, then press Add.";
  } catch (err) {
    status.textContent = "Couldn't pre-fill it (" + err.message + "). Fill it in yourself.";
    date.value = new Date().toLocaleDateString("en-CA");
    time.value = "10:00";
  }
  add.disabled = false;

  // --- Add ---
  add.addEventListener("click", async () => {
    if (!title.value.trim()) { status.textContent = "Add a title."; return title.focus(); }
    if (!date.value) { status.textContent = "Pick a date."; return date.focus(); }
    if (!allDay.checked && !time.value) { status.textContent = "Pick a time, or switch on All day."; return time.focus(); }
    add.disabled = true;
    status.textContent = "Adding…";
    try {
      const { added } = await db.addCalendarEvent({
        noteId: opts.noteId,
        accountId: calendar.value,
        title: title.value.trim(),
        date: date.value,
        time: allDay.checked ? "" : time.value,
        durationMinutes: Number(length.value),
        description: description.value.trim(),
      });
      opts.onAdded?.(added);
      close();
    } catch (err) {
      if (err.data?.error === "calendar_permission") {
        status.replaceChildren("Google needs your OK to add events to " + err.data.account + "'s calendar. ",
          el("button", { className: "btn sm", type: "button", textContent: "Allow calendar", onclick: () => connectGmail(err.data.account) }));
      } else {
        status.textContent = "Not added: " + err.message;
      }
      add.disabled = false;
    }
  });
}

function show(dialog) {
  document.body.append(dialog);
  dialog.addEventListener("close", () => dialog.remove());
  dialog.showModal();
}

// "Added to calendar: Tue 16 Dec, 10:00 am"
export function calendarLine(added) {
  const d = new Date(added.date + "T" + (added.time || "00:00"));
  const day = d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });
  const when = added.time ? day + ", " + d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) : day + " (all day)";
  return "Added to calendar: " + when;
}
