// Settings → Email: connected Gmail accounts, the sending account for each category,
// and the weekly digest. Other modules ask here which accounts exist (getAccounts / defaultAccountFor).
import * as db from "./db.js";
import { askConfirm } from "./ask.js";

const $ = (id) => document.getElementById(id);
const desktop = window.meetwatchDesktop;

let accounts = [];
let categories = [];
let settings = {};
let onChange = () => {};

export const getAccounts = () => accounts;

// The account to send from for a meeting in this category: its own choice, else the first one.
export function defaultAccountFor(categoryId) {
  const c = categories.find((x) => x.id === categoryId);
  return accounts.find((a) => a.id === c?.email_account_id) || accounts[0] || null;
}

// Opens Google's permission page: same tab on the web; the normal browser in the Mac app.
export async function connectGmail(email) {
  const url = await db.startGmailConnect(email);
  if (desktop) await desktop.openExternal(url);
  else location.href = url;
}

export async function initEmailSettings({ getCategories, loadedSettings, changed }) {
  settings = loadedSettings || {};
  onChange = changed || onChange;
  categories = getCategories();

  $("gmail-connect").addEventListener("click", async () => {
    try {
      await connectGmail();
      if (desktop) $("email-status").textContent = "Finish in your browser, then come back here.";
    } catch (err) {
      $("email-status").textContent = "Couldn't start: " + err.message;
    }
  });

  $("digest-enabled").addEventListener("change", saveDigest);
  $("digest-account").addEventListener("change", saveDigest);
  $("digest-test").addEventListener("click", async () => {
    const button = $("digest-test");
    button.disabled = true;
    $("email-status").textContent = "Sending a test digest…";
    try {
      const r = await db.sendDigestTest();
      $("email-status").textContent = r.skipped ? r.skipped : "Test digest sent to " + r.to + ".";
    } catch (err) {
      $("email-status").textContent = "Couldn't send it: " + err.message;
    }
    button.disabled = false;
  });

  // Back from the browser (Mac app) or another tab: show newly connected accounts.
  window.addEventListener("focus", () => refreshAccounts().catch(() => {}));
  await refreshAccounts();
}

export async function refreshAccounts() {
  accounts = await db.listEmailAccounts();
  render();
  onChange();
}

export function setCategories(list) {
  categories = list;
  render();
}

async function saveDigest() {
  settings.digest_enabled = $("digest-enabled").checked;
  settings.digest_account_id = $("digest-account").value || null;
  if (settings.digest_enabled && !settings.digest_account_id && accounts[0]) {
    settings.digest_account_id = accounts[0].id;
    $("digest-account").value = accounts[0].id;
  }
  await db.saveSettings({ digest_enabled: settings.digest_enabled, digest_account_id: settings.digest_account_id });
}

function accountOptions(select, selectedId, emptyLabel) {
  select.replaceChildren();
  if (emptyLabel) select.add(new Option(emptyLabel, ""));
  for (const a of accounts) select.add(new Option(a.email, a.id));
  select.value = accounts.some((a) => a.id === selectedId) ? selectedId : emptyLabel ? "" : accounts[0]?.id || "";
}

function render() {
  const list = $("gmail-list");
  list.replaceChildren();
  for (const a of accounts) {
    const row = document.createElement("div");
    row.className = "acct";
    const email = document.createElement("span");
    email.textContent = a.email;
    const remove = document.createElement("button");
    remove.className = "btn sm ghost";
    remove.textContent = "Disconnect";
    remove.addEventListener("click", async () => {
      if (!(await askConfirm("Disconnect " + a.email + "? MeetWatch won't be able to send from it."))) return;
      try {
        await db.disconnectEmailAccount(a.id);
        await refreshAccounts();
      } catch (err) {
        $("email-status").textContent = "Couldn't disconnect: " + err.message;
      }
    });
    const who = document.createElement("div");
    who.className = "acct-who";
    const cal = document.createElement("span");
    cal.className = "acct-cal";
    // What this account lets MeetWatch do; anything missing gets one "Allow" link (Google asks again).
    const has = ["Email", a.calendar && "Calendar", a.contacts && "Contacts"].filter(Boolean);
    const missing = [!a.calendar && "calendar", !a.contacts && "contacts"].filter(Boolean);
    cal.append(has.join(" · "));
    if (missing.length) {
      const allow = document.createElement("button");
      allow.className = "linkish";
      allow.textContent = "Allow " + missing.join(" & ");
      allow.title = "Google will ask you to allow it for this account";
      allow.addEventListener("click", () =>
        connectGmail(a.email).catch((err) => ($("email-status").textContent = "Couldn't start: " + err.message)));
      cal.append(" · ", allow);
    }
    who.append(email, cal);
    row.append(who, remove);
    list.append(row);
  }
  $("gmail-none").hidden = accounts.length > 0;
  $("email-more").hidden = accounts.length === 0;

  // Send from, per category
  const perCategory = $("category-accounts");
  perCategory.replaceChildren();
  for (const c of categories) {
    const label = document.createElement("label");
    label.className = "set-row";
    label.append(c.name);
    const select = document.createElement("select");
    accountOptions(select, c.email_account_id, "First account");
    select.addEventListener("change", async () => {
      c.email_account_id = select.value || null;
      await db.setCategoryAccount(c.id, c.email_account_id);
    });
    label.append(select);
    perCategory.append(label);
  }

  $("digest-enabled").checked = Boolean(settings.digest_enabled);
  accountOptions($("digest-account"), settings.digest_account_id, null);
}
