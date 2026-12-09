// Download the meeting notes as a PDF with real, selectable text.
// The PDF library (vendor/pdfmake) is large, so it is loaded only the first time it's needed.

let loading = null;
function loadPdfLibrary() {
  if (window.pdfMake?.vfs) return Promise.resolve();
  const load = (src) =>
    new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error("couldn't load the PDF maker — check your internet"));
      document.head.append(s);
    });
  loading ??= load("vendor/pdfmake.min.js").then(() => load("vendor/vfs_fonts.js"));
  return loading;
}

// Brand colours (Krishnai kit): charcoal text, gold accents.
const INK = "#171616";
const MUTED = "#6F675D";
const GOLD = "#8E6A22";

// Text of an element as pdfmake "runs", keeping bold; nested lists are skipped (handled separately).
function runs(el) {
  const out = [];
  const walk = (node, isBold) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = child.textContent.replace(/\s+/g, " ");
        if (text) out.push(isBold ? { text, bold: true } : { text });
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const tag = child.tagName;
        if (tag === "UL" || tag === "OL") continue;
        if (tag === "BR") out.push({ text: "\n" });
        else walk(child, isBold || tag === "STRONG" || tag === "B");
      }
    }
  };
  walk(el, false);
  if (out.length) {
    out[0].text = out[0].text.replace(/^\s+/, "");
    out.at(-1).text = out.at(-1).text.replace(/\s+$/, "");
  }
  return out;
}

function list(el) {
  const items = [...el.children]
    .filter((li) => li.tagName === "LI")
    .map((li) => {
      const nested = [...li.children].filter((c) => c.tagName === "UL" || c.tagName === "OL");
      const line = { text: runs(li), margin: [0, 0, 0, 3] };
      return nested.length ? { stack: [line, ...nested.map(list)] } : line;
    });
  return el.tagName === "OL" ? { ol: items, margin: [0, 0, 0, 8] } : { ul: items, margin: [0, 0, 0, 8] };
}

function toContent(root) {
  const content = [];
  for (const node of root.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.textContent.trim()) content.push({ text: node.textContent.trim(), margin: [0, 0, 0, 8] });
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const tag = node.tagName;
    if (tag === "H1") {
      content.push({ text: runs(node), style: "h1" });
      content.push({
        canvas: [{ type: "line", x1: 0, y1: 0, x2: 60, y2: 0, lineWidth: 1.5, lineColor: GOLD }],
        margin: [0, 2, 0, 14],
      });
    } else if (tag === "H2") content.push({ text: runs(node), style: "h2" });
    else if (/^H[3-6]$/.test(tag)) content.push({ text: runs(node), style: "h3" });
    else if (tag === "UL" || tag === "OL") content.push(list(node));
    else if (node.textContent.trim()) content.push({ text: runs(node), margin: [0, 0, 0, 8] });
  }
  return content;
}

// The transcript ("Name: words" blocks separated by blank lines) as PDF content, on a new page.
function transcriptContent(transcript) {
  const text = String(transcript || "").trim();
  if (!text) return [];
  const content = [
    { text: "Transcript", style: "h1", pageBreak: "before" },
    { canvas: [{ type: "line", x1: 0, y1: 0, x2: 60, y2: 0, lineWidth: 1.5, lineColor: GOLD }], margin: [0, 2, 0, 14] },
  ];
  for (const block of text.split(/\n{2,}/)) {
    const m = block.match(/^([^:\n]{1,40}):\s([\s\S]*)$/);
    content.push(
      m
        ? { text: [{ text: m[1], bold: true, color: GOLD }, "\n", m[2].trim()], margin: [0, 0, 0, 9] }
        : { text: block.trim(), margin: [0, 0, 0, 9] },
    );
  }
  return content;
}

function buildDoc(notesEl, fileName, transcript) {
  return {
    pageSize: "A4",
    pageMargins: [56, 56, 56, 60],
    info: { title: fileName.replace(/\.pdf$/, ""), creator: "MeetWatch" },
    content: [...toContent(notesEl), ...transcriptContent(transcript)],
    defaultStyle: { fontSize: 10.5, lineHeight: 1.3, color: INK },
    styles: {
      h1: { fontSize: 20, bold: true, margin: [0, 0, 0, 4] },
      h2: { fontSize: 13.5, bold: true, color: GOLD, margin: [0, 10, 0, 6] },
      h3: { fontSize: 11.5, bold: true, margin: [0, 8, 0, 4] },
    },
    footer: (page, pages) => ({
      columns: [
        { text: "MeetWatch", color: MUTED, fontSize: 8.5 },
        { text: page + " / " + pages, alignment: "right", color: MUTED, fontSize: 8.5 },
      ],
      margin: [56, 20, 56, 0],
    }),
  };
}

// transcript is optional: when given, it's added after the notes.
export async function downloadNotesPdf(notesEl, fileName, transcript = "") {
  await loadPdfLibrary();
  const doc = buildDoc(notesEl, fileName, transcript);
  await new Promise((resolve) => window.pdfMake.createPdf(doc).download(fileName, resolve));
}

// The same PDF as base64 text, for attaching to an email.
export async function notesPdfBase64(notesEl, fileName, transcript = "") {
  await loadPdfLibrary();
  const doc = buildDoc(notesEl, fileName, transcript);
  return await new Promise((resolve) => window.pdfMake.createPdf(doc).getBase64(resolve));
}
