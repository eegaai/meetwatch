// "Fill from calendar": when a Google Calendar event is on now (or starts within 15 minutes), a small
// bar on the Meeting screen offers its guests as the meeting's people, in one tap. Nothing is filled
// without that tap; "Not this one" hides it for that event.

import * as db from "./db.js";
import { getAccounts } from "./email-settings.js";

const $ = (id) => document.getElementById(id);
const dismissed = new Set(); // events Arun said no to (this session only)
let opts = { canOffer: () => true, onUse: () => {} };
let lastCheck = 0;

export function initCalendarBar(options) {
  opts = { ...opts, ...options };
  window.addEventListener("focus", () => checkCalendarNow());
  setInterval(() => checkCalendarNow(), 5 * 60000); // a meeting may come up while the page sits open
  checkCalendarNow(true);
}

const key = (e) => e.title + "|" + e.start;
const time = (iso) => new Date(iso).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" });

export async function checkCalendarNow(force = false) {
  if (!force && Date.now() - lastCheck < 60000) return;
  if (!getAccounts().some((a) => a.calendar) || !opts.canOffer()) return hide();
  lastCheck = Date.now();
  let events;
  try {
    ({ events } = await db.calendarNow());
  } catch {
    return; // quietly skip; it's only a suggestion
  }
  show(events.filter((e) => !dismissed.has(key(e))));
}

function hide() {
  $("cal-bar").hidden = true;
}

function show(events) {
  const bar = $("cal-bar");
  if (!events.length || !opts.canOffer()) return hide();
  bar.replaceChildren();
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("class", "i");
  icon.innerHTML = '<use href="#i-calendar"/>';
  bar.append(icon);

  const text = document.createElement("div");
  text.className = "cal-bar-text";
  for (const e of events) {
    const line = document.createElement("div");
    line.className = "cal-bar-event";
    const what = document.createElement("span");
    const names = e.guests.map((g) => g.name);
    what.innerHTML = "";
    const strong = document.createElement("strong");
    strong.textContent = e.title;
    what.append(strong, " · " + time(e.start) + "–" + time(e.end) +
      (names.length ? " · " + names.slice(0, 4).join(", ") + (names.length > 4 ? " +" + (names.length - 4) : "") : " · no guests"));
    const use = document.createElement("button");
    use.type = "button";
    use.className = "btn sm primary";
    use.textContent = events.length > 1 ? "Use this" : "Use these";
    use.addEventListener("click", () => {
      opts.onUse(e);
      dismissed.add(key(e));
      hide();
    });
    line.append(what, use);
    text.append(line);
  }
  const no = document.createElement("button");
  no.type = "button";
  no.className = "btn sm ghost";
  no.textContent = "Not now";
  no.addEventListener("click", () => {
    for (const e of events) dismissed.add(key(e));
    hide();
  });
  bar.append(text, no);
  bar.hidden = false;
}
