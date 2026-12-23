// A small "type a name" box shown inside the page. Used instead of the browser's prompt(),
// which the Mac app (Electron) does not support. Resolves to the trimmed text, or null if cancelled.

export function askText(question, value = "", okLabel = "Save") {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "ask";
    const form = document.createElement("form");
    form.method = "dialog";

    const label = document.createElement("label");
    label.className = "field";
    const caption = document.createElement("span");
    caption.textContent = question;
    const input = document.createElement("input");
    input.type = "text";
    input.value = value;
    input.autocomplete = "off";
    label.append(caption, input);

    const actions = document.createElement("div");
    actions.className = "ask-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "btn";
    cancel.textContent = "Cancel";
    const ok = document.createElement("button");
    ok.type = "submit";
    ok.className = "btn primary";
    ok.textContent = okLabel;
    actions.append(cancel, ok);

    form.append(label, actions);
    dialog.append(form);
    document.body.append(dialog);

    let answer = null;
    cancel.addEventListener("click", () => dialog.close());
    form.addEventListener("submit", () => {
      answer = input.value.trim() || null;
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(answer);
    });

    dialog.showModal();
    input.focus();
    input.select();
  });
}

// A yes/no question in the page (works in the Mac app too). Resolves true for yes.
export function askConfirm(question, okLabel = "Yes") {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "ask";
    const form = document.createElement("form");
    form.method = "dialog";
    const p = document.createElement("p");
    p.style.margin = "0";
    p.textContent = question;
    const actions = document.createElement("div");
    actions.className = "ask-actions";
    const no = document.createElement("button");
    no.type = "button";
    no.className = "btn";
    no.textContent = "Cancel";
    const yes = document.createElement("button");
    yes.type = "submit";
    yes.className = "btn primary";
    yes.textContent = okLabel;
    actions.append(no, yes);
    form.append(p, actions);
    dialog.append(form);
    document.body.append(dialog);
    let answer = false;
    no.addEventListener("click", () => dialog.close());
    form.addEventListener("submit", () => (answer = true));
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(answer);
    });
    dialog.showModal();
    yes.focus();
  });
}
