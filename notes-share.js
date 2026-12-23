// Copy and download for meeting notes — used on the Meeting screen and in the Brain tab.
import { notesToWhatsApp } from "./notes-format.js";
import { downloadNotesPdf, notesPdfBase64 } from "./notes-pdf.js";

// Copies the formatted notes (for email, Word, Notes) plus a WhatsApp-style text version.
export async function copyNotes(docEl) {
  const text = notesToWhatsApp(docEl);
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/html": new Blob([docEl.innerHTML], { type: "text/html" }),
        "text/plain": new Blob([text], { type: "text/plain" }),
      }),
    ]);
  } catch {
    await navigator.clipboard.writeText(text);
  }
}

// "Meeting notes - Weekly sync - 2026-12-09.pdf"
export function pdfName(title, date) {
  const clean = String(title || "Meeting notes").replace(/[\\/:*?"<>|]/g, "").trim();
  return "Meeting notes - " + clean + " - " + date + ".pdf";
}

export { downloadNotesPdf, notesPdfBase64 };
