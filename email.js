// The "Email recap" window: Claude drafts a short follow-up email from the notes; Arun checks it,
// picks who it goes to (or "Send to me only") and which Gmail sends it, then presses Send.
// Nothing is sent without that click.
import * as db from "./db.js";
import { renderNotes } from "./notes-format.js";
import { notesPdfBase64, pdfName } from "./notes-share.js";
import { getAccounts, defaultAccountFor, connectGmail, refreshAccounts } from "./email-settings.js";
import { googleContacts, debounced } from "./contacts.js";

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
};

// "Priya <priya@x.com>" or "priya@x.com" -> { name, email } (or null)
function parseAddress(text) {
  const t = text.trim().replace(/[,;]+$/, "");
  const m = t.match(/^(.*?)<([^>]+)>$/);
  const email = (m ? m[2] : t).trim();
  if (!EMAIL.test(email)) return null;
  return { name: (m ? m[1] : "").trim().replace(/^"|"$/g, ""), email };
}

/**
 * opts: {
 *   noteId, title, notesMarkdown, notesEl, getTranscript: async () => string,
 *   categoryId, attendees: string, model, onCost(cost), onSent(sent)
 * }
 */
export async function openRecap(opts) {
  if (!getAccounts().length) await refreshAccounts().catch(() => {});
  const people = await db.listPeople().catch(() => []);
  const attendeeNames = String(opts.attendees || "")
    .split(/[,;\n]/)
    .map((p) => p.split(/\s[-–—(]|\(/)[0].trim())
    .filter((n) => n.length > 1);

  const dialog = el("dialog", { className: "recap" });
  const close = () => dialog.close();
  const status = el("p", { className: "recap-status", role: "status" });

  // --- No Gmail connected yet ---
  if (!getAccounts().length) {
    const connect = el("button", { className: "btn primary", type: "button", textContent: "Connect a Gmail" });
    connect.addEventListener("click", async () => {
      try {
        await connectGmail();
        status.textContent = "Finish in the Google window, then click Email recap again.";
      } catch (err) {
        status.textContent = "Couldn't start: " + err.message;
      }
    });
    dialog.append(
      el("div", { className: "recap-h" }, el("h2", { textContent: "Email recap" })),
      el("div", { className: "recap-body" },
        el("p", { textContent: "Connect a Gmail account first. MeetWatch can only send from it — it can't read your email." }),
        status),
      el("div", { className: "recap-f" },
        el("button", { className: "btn", type: "button", textContent: "Cancel", onclick: close }), connect),
    );
    show(dialog);
    return;
  }

  // --- From ---
  const from = el("select", { className: "recap-input" });
  for (const a of getAccounts()) from.add(new Option(a.email, a.id));
  from.value = defaultAccountFor(opts.categoryId)?.id || getAccounts()[0].id;

  // --- To: chips + typing box with suggestions ---
  const recipients = [];
  const chips = el("div", { className: "chips" });
  const toInput = el("input", { className: "chip-input", type: "text", placeholder: "Add name or email…", autocomplete: "off" });
  const suggest = el("div", { className: "suggest", hidden: true });
  const toBox = el("div", { className: "to-box" }, chips, toInput);
  let pendingName = ""; // chosen from "names heard in the meeting" without a known address

  const renderChips = () => {
    chips.replaceChildren(
      ...recipients.map((r, i) =>
        el("span", { className: "chip", title: r.email },
          r.name || r.email,
          el("button", { type: "button", className: "chip-x", ariaLabel: "Remove " + (r.name || r.email), textContent: "×",
            onclick: () => { recipients.splice(i, 1); renderChips(); } }))),
    );
  };
  const addRecipient = (r) => {
    if (!recipients.some((x) => x.email.toLowerCase() === r.email.toLowerCase())) recipients.push(r);
    renderChips();
  };
  const commitTyped = () => {
    const text = toInput.value.trim();
    if (!text) return true;
    const parsed = parseAddress(text);
    if (!parsed) {
      toInput.classList.add("bad");
      status.textContent = '"' + text + '" isn\'t an email address yet.';
      return false;
    }
    if (!parsed.name && pendingName) parsed.name = pendingName;
    const known = people.find((p) => p.email.toLowerCase() === parsed.email.toLowerCase());
    if (!parsed.name && known?.name) parsed.name = known.name;
    addRecipient(parsed);
    toInput.value = "";
    pendingName = "";
    toInput.placeholder = "Add name or email…";
    toInput.classList.remove("bad");
    status.textContent = "";
    return true;
  };
  let googleHits = [];
  const lookUp = debounced(googleContacts);
  const showSuggestions = () => {
    const q = toInput.value.trim().toLowerCase();
    const known = people.filter((p) => !recipients.some((r) => r.email === p.email));
    const fromPeople = known
      .filter((p) => !q || p.name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q))
      .slice(0, 6)
      .map((p) => ({ label: (p.name ? p.name + " · " : "") + p.email, pick: () => addRecipient({ name: p.name, email: p.email }) }));
    const knownNames = new Set(people.map((p) => p.name.toLowerCase()));
    const fromMeeting = attendeeNames
      .filter((n) => !knownNames.has(n.toLowerCase()) && (!q || n.toLowerCase().includes(q)))
      .slice(0, 4)
      .map((n) => ({ label: n + " · add their email", pick: () => {
        pendingName = n;
        toInput.value = "";
        toInput.placeholder = n + "'s email address";
      } }));
    const shown = new Set([...recipients, ...known].map((p) => p.email.toLowerCase()));
    const fromGoogle = (q.length >= 2 ? googleHits : [])
      .filter((p) => !shown.has(p.email))
      .slice(0, 6)
      .map((p) => ({ label: (p.name ? p.name + " · " : "") + p.email, pick: () => addRecipient({ name: p.name, email: p.email }) }));
    const items = [...fromPeople, ...fromGoogle, ...fromMeeting];
    suggest.replaceChildren(...items.map((it) =>
      el("button", { type: "button", className: "suggest-item", textContent: it.label,
        onmousedown: (e) => { e.preventDefault(); it.pick(); suggest.hidden = true; toInput.focus(); } })));
    suggest.hidden = !items.length || document.activeElement !== toInput;
  };
  toInput.addEventListener("input", () => {
    toInput.classList.remove("bad");
    showSuggestions();
    lookUp(toInput.value, (hits) => { googleHits = hits; showSuggestions(); });
  });
  toInput.addEventListener("focus", showSuggestions);
  toInput.addEventListener("blur", () => { suggest.hidden = true; if (toInput.value.trim()) commitTyped(); });
  toInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === "," || e.key === ";") {
      e.preventDefault();
      commitTyped();
    } else if (e.key === "Backspace" && !toInput.value && recipients.length) {
      recipients.pop();
      renderChips();
    }
  });
  // Start with everyone from the meeting whose address we already know.
  for (const n of attendeeNames) {
    const p = people.find((x) => x.name.toLowerCase() === n.toLowerCase());
    if (p) addRecipient({ name: p.name, email: p.email });
  }

  // --- Send to me only ---
  const meOnly = el("input", { type: "checkbox", className: "switch", role: "switch" });
  const toRow = el("div", { className: "recap-row" }, el("span", { className: "recap-label", textContent: "To" }),
    el("div", { className: "to-wrap" }, toBox, suggest));
  meOnly.addEventListener("change", () => {
    toRow.classList.toggle("muted", meOnly.checked);
    toInput.disabled = meOnly.checked;
  });

  // --- Subject + message ---
  const subject = el("input", { className: "recap-input", type: "text", placeholder: "Subject" });
  const message = el("div", { className: "notes-doc recap-message", contentEditable: "true", spellcheck: true,
    role: "textbox", ariaMultiline: "true", ariaLabel: "Email message" });
  const attach = el("input", { type: "checkbox" });

  const redo = el("button", { className: "btn ghost", type: "button", textContent: "Redo draft" });
  const cancel = el("button", { className: "btn", type: "button", textContent: "Cancel", onclick: close });
  const send = el("button", { className: "btn primary", type: "button", textContent: "Send" });

  dialog.append(
    el("div", { className: "recap-h" }, el("h2", { textContent: "Email recap" }),
      el("button", { className: "icon-btn", type: "button", ariaLabel: "Close", textContent: "×", onclick: close })),
    el("div", { className: "recap-body" },
      el("label", { className: "recap-row" }, el("span", { className: "recap-label", textContent: "From" }), from),
      toRow,
      el("label", { className: "recap-row recap-switch" }, el("span", { className: "recap-label" }),
        el("span", { textContent: "Send to me only" }), meOnly),
      el("label", { className: "recap-row" }, el("span", { className: "recap-label", textContent: "Subject" }), subject),
      message,
      el("label", { className: "recap-attach" }, attach, " Attach full notes (PDF, with transcript)"),
      status),
    el("div", { className: "recap-f" }, redo, el("span", { className: "spacer" }), cancel, send),
  );
  show(dialog);

  // --- Draft ---
  const draft = async () => {
    redo.disabled = send.disabled = true;
    status.textContent = "Drafting the email…";
    try {
      const { text, cost } = await db.streamFromClaude(
        { kind: "recap", model: opts.model, notes: opts.notesMarkdown, attendees: opts.attendees || "" },
        (partial) => {
          const [first, ...rest] = partial.split("\n");
          if (/^subject:/i.test(first)) {
            subject.value = first.replace(/^subject:\s*/i, "").trim();
            renderNotes(rest.join("\n").trim(), message);
          }
        },
      );
      opts.onCost?.(cost);
      const [first, ...rest] = text.split("\n");
      if (/^subject:/i.test(first)) {
        subject.value = first.replace(/^subject:\s*/i, "").trim();
        renderNotes(rest.join("\n").trim(), message);
      } else {
        subject.value = "Recap: " + (opts.title || "our meeting");
        renderNotes(text, message);
      }
      status.textContent = "Check the email, choose who gets it, then press Send.";
    } catch (err) {
      status.textContent = "Couldn't draft it: " + err.message + ". You can still write it yourself.";
    }
    redo.disabled = send.disabled = false;
  };
  redo.addEventListener("click", draft);

  // --- Send ---
  send.addEventListener("click", async () => {
    if (!meOnly.checked && !commitTyped()) return;
    if (!meOnly.checked && !recipients.length) {
      status.textContent = "Add at least one recipient, or switch on Send to me only.";
      return toInput.focus();
    }
    if (!subject.value.trim()) {
      status.textContent = "Add a subject.";
      return subject.focus();
    }
    send.disabled = redo.disabled = true;
    try {
      let attachment;
      if (attach.checked) {
        status.textContent = "Making the PDF…";
        const date = new Date().toLocaleDateString("en-CA");
        const filename = pdfName(opts.title, date);
        const transcript = (await opts.getTranscript?.().catch(() => "")) || "";
        attachment = { filename, base64: await notesPdfBase64(opts.notesEl, filename, transcript) };
      }
      status.textContent = "Sending…";
      const result = await db.sendEmail({
        accountId: from.value,
        to: recipients,
        toMeOnly: meOnly.checked,
        subject: subject.value.trim(),
        html: message.innerHTML,
        text: message.innerText,
        noteId: opts.noteId || undefined,
        attachment,
      });
      opts.onSent?.(result.sent);
      close();
    } catch (err) {
      if (err.data?.error === "reconnect") {
        status.replaceChildren(
          "Gmail access for " + err.data.account + " has expired. ",
          el("button", { className: "btn sm", type: "button", textContent: "Reconnect", onclick: () => connectGmail(err.data.account) }),
        );
      } else {
        status.textContent = "Not sent: " + err.message;
      }
      send.disabled = redo.disabled = false;
    }
  });

  draft();
}

function show(dialog) {
  document.body.append(dialog);
  dialog.addEventListener("close", () => dialog.remove());
  dialog.showModal();
}

// "Recap sent to Priya, Sam · 9 Dec 4:12 pm"
export function recapLine(sent) {
  const when = new Date(sent.at).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  return "Recap sent to " + (sent.to || []).join(", ") + " · " + when;
}
