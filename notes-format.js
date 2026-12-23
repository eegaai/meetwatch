// Notes are stored as simple text ("# Heading", "## Section", "- bullet", **bold**), which Claude and
// search use. On screen they are shown as a formatted document instead, and can be edited there.
// Everything is built with textContent, so nothing in a note can run as code.

// Text -> formatted document (fills `target`, an element).
export function renderNotes(markdown, target) {
  target.replaceChildren();
  let list = null;      // the <ul>/<ol> being filled
  let subList = null;   // a nested <ul> inside the last item
  let paragraph = null; // the <p> being filled

  const endBlocks = () => {
    list = subList = paragraph = null;
  };

  for (const raw of String(markdown || "").split("\n")) {
    const line = raw.replace(/\s+$/, "");
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    const bullet = line.match(/^(\s*)[-*•]\s+(.*)$/);
    const numbered = line.match(/^(\s*)\d+[.)]\s+(.*)$/);

    if (!line.trim()) {
      endBlocks();
    } else if (heading) {
      endBlocks();
      const h = document.createElement("h" + heading[1].length);
      addInline(h, heading[2]);
      target.append(h);
    } else if (bullet || numbered) {
      const [, indent, text] = bullet || numbered;
      const tag = bullet ? "UL" : "OL";
      const li = document.createElement("li");
      addInline(li, text);
      if (indent.length >= 2 && list?.lastElementChild) {
        if (!subList) {
          subList = document.createElement("ul");
          list.lastElementChild.append(subList);
        }
        subList.append(li);
      } else {
        if (!list || list.tagName !== tag) {
          endBlocks();
          list = document.createElement(tag);
          target.append(list);
        }
        subList = null;
        list.append(li);
      }
      paragraph = null;
    } else {
      list = subList = null;
      if (paragraph) paragraph.append(document.createElement("br"));
      else {
        paragraph = document.createElement("p");
        target.append(paragraph);
      }
      addInline(paragraph, line.trim());
    }
  }
}

// **bold** inside a line.
function addInline(el, text) {
  const parts = text.split(/(\*\*[^*]+\*\*)/);
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      const b = document.createElement("strong");
      b.textContent = part.slice(2, -2);
      el.append(b);
    } else {
      el.append(part);
    }
  }
}

// Formatted document (after editing) -> text, for saving.
export function notesToText(root) {
  const lines = [];
  const blank = () => {
    if (lines.length && lines.at(-1) !== "") lines.push("");
  };

  const walkList = (listEl, depth) => {
    let n = 1;
    for (const li of listEl.children) {
      if (li.tagName !== "LI") continue;
      const marker = listEl.tagName === "OL" ? n++ + ". " : "- ";
      lines.push("  ".repeat(depth) + marker + inlineText(li));
      for (const child of li.children) {
        if (child.tagName === "UL" || child.tagName === "OL") walkList(child, depth + 1);
      }
    }
  };

  for (const node of root.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.textContent.trim()) lines.push(node.textContent.trim());
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const tag = node.tagName;
    if (/^H[1-6]$/.test(tag)) {
      blank();
      const level = Math.min(Number(tag[1]), 3);
      lines.push("#".repeat(level) + " " + inlineText(node));
    } else if (tag === "UL" || tag === "OL") {
      walkList(node, 0);
    } else if (tag === "BR") {
      blank();
    } else {
      // <p> or the <div> a browser adds when you press Enter
      const text = inlineText(node, true);
      if (text.trim()) {
        if (tag === "P") blank();
        lines.push(...text.split("\n"));
      } else blank();
    }
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// The text of an element, keeping **bold** and (optionally) line breaks; skips nested lists.
function inlineText(el, keepBreaks = false) {
  let out = "";
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) out += node.textContent;
    else if (node.nodeType === Node.ELEMENT_NODE) {
      const tag = node.tagName;
      if (tag === "UL" || tag === "OL") continue;
      if (tag === "BR") out += keepBreaks ? "\n" : " ";
      else if (tag === "STRONG" || tag === "B") {
        const inner = inlineText(node, keepBreaks).trim();
        out += inner ? "**" + inner + "**" : "";
      } else out += inlineText(node, keepBreaks);
    }
  }
  return out.replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").trim();
}

// Formatted document -> text for chat apps like WhatsApp, which ignore rich formatting
// but understand *bold*. Headings become bold lines and bullets become "•".
export function notesToWhatsApp(root) {
  const bold = (s) => s.replace(/\*\*\s*([^*]+?)\s*\*\*/g, "*$1*");
  return notesToText(root)
    .split("\n")
    .map((line) => {
      const heading = line.match(/^#{1,3}\s+(.*)$/);
      if (heading) return "*" + heading[1].replace(/\*\*/g, "").trim() + "*";
      const bullet = line.match(/^(\s*)-\s+(.*)$/);
      if (bullet) return (bullet[1] ? "    ◦ " : "• ") + bold(bullet[2]);
      return bold(line);
    })
    .join("\n");
}
