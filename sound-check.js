// Two ways to avoid losing a meeting to a silent microphone:
//   1. createSoundWatch: while listening, warns when nothing can be heard.
//   2. openSoundCheck: a quick test before a meeting. Sound stays in this window: it isn't sent or saved.

const SPEECH = 0.006; // louder than room noise
const START_SECONDS = 20; // nothing at all since the start
const QUIET_SECONDS = 120; // nothing for this long later on
const MIC_SECONDS = 60; // others are talking but the mic has been silent all along

// Counts seconds of sound rather than using timers, which slow down when the window is hidden.
// show(kind) gets "nothing", "mic" or null (all well).
export function createSoundWatch(show) {
  let quiet = 0, everHeard = false, micHeard = false, othersSeconds = 0, micWarned = false, now = null;
  const set = (kind) => {
    if (kind !== now) show((now = kind));
  };
  return {
    // Everything being captioned, mixed together.
    mixed(level, seconds) {
      if (level > SPEECH) {
        quiet = 0;
        everHeard = true;
        if (now === "nothing") set(null);
      } else {
        quiet += seconds;
        if (quiet >= (everHeard ? QUIET_SECONDS : START_SECONDS)) set("nothing");
      }
    },
    // Desktop app: the mic and the computer's sound separately.
    sides(mic, computer, seconds) {
      if (mic > SPEECH) {
        micHeard = true;
        if (now === "mic") set(null);
      } else if (computer > SPEECH) othersSeconds += seconds;
      if (!micHeard && !micWarned && othersSeconds >= MIC_SECONDS && !now) {
        micWarned = true; // once is enough: they may just be listening
        set("mic");
      }
    },
  };
}

export function levelOf(samples) {
  let sum = 0;
  for (const s of samples) sum += (s / 32768) ** 2;
  return Math.sqrt(sum / samples.length);
}

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

export async function openSoundCheck({ desktop }) {
  const dialog = el("dialog", { className: "recap sound-check" });
  const close = el("button", { className: "icon-btn", type: "button", ariaLabel: "Close", textContent: "×", onclick: () => dialog.close() });
  const row = (title, help) => {
    const bar = el("span"), state = el("strong", { textContent: "Waiting for sound…" }), note = el("p", { className: "muted", textContent: help });
    state.setAttribute("role", "status");
    return { bar, state, note, box: el("div", { className: "sound-row" }, el("div", { className: "sound-h" }, el("span", { textContent: title }), state), el("div", { className: "sound-bar" }, bar), note) };
  };
  const mic = row("Your microphone", "Say a few words.");
  const computer = row("This computer's sound", "Play any video or song. This is how other people on a call are heard.");
  dialog.append(
    el("div", { className: "recap-h" }, el("h2", { textContent: "Check sound" }), close),
    el("div", { className: "recap-body" }, mic.box, ...(desktop ? [computer.box] : []),
      el("p", { className: "muted", textContent: "Nothing is sent or saved during this check." })),
    el("div", { className: "recap-f" }, el("span", { className: "spacer" }), el("button", { className: "btn primary", type: "button", textContent: "Done", onclick: () => dialog.close() })));
  document.body.append(dialog);
  dialog.showModal();

  const streams = [];
  const context = new AudioContext();
  const timers = [];
  dialog.addEventListener("close", () => {
    timers.forEach(clearInterval);
    streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    context.close();
    dialog.remove();
  });

  const watch = (stream, r) => {
    const analyser = context.createAnalyser();
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    let loud = 0;
    timers.push(setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      const level = Math.sqrt(samples.reduce((n, s) => n + s * s, 0) / samples.length);
      r.bar.style.width = Math.min(100, level * 500) + "%";
      if (level > SPEECH && ++loud === 4) {
        r.state.textContent = "Working ✓";
        r.state.classList.add("ok");
      }
    }, 80));
  };
  const listen = async (r, ask, failed) => {
    try {
      const stream = await ask();
      if (!dialog.open) return stream.getTracks().forEach((t) => t.stop());
      streams.push(stream);
      stream.getVideoTracks().forEach((t) => t.stop());
      const [track] = stream.getAudioTracks();
      if (!track) throw new Error("no sound");
      if (r === mic && track.label) r.note.textContent = "Say a few words. Using: " + track.label + ". To use another, change it in your computer's sound settings.";
      watch(stream, r);
    } catch {
      r.state.textContent = "Not working";
      r.state.classList.add("bad");
      r.note.textContent = failed;
    }
  };
  await listen(mic, () => navigator.mediaDevices.getUserMedia({ audio: true }), SOUND_HELP.mic);
  if (desktop && dialog.open) await listen(computer, () => navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }), SOUND_HELP.computer);
}

const MAC = /Mac/.test(navigator.userAgent);
export const SOUND_HELP = {
  mic: MAC
    ? "Allow the microphone in System Settings → Privacy & Security → Microphone, then try again."
    : "Allow the microphone in Settings → Privacy & security → Microphone, then try again.",
  computer: MAC
    ? "Quit MeetWatch. In System Settings → Privacy & Security → Screen & System Audio Recording, remove MeetWatch with the – button if it's listed. Then reopen MeetWatch, start listening and choose Allow."
    : "Check that this computer has a speaker or headphones connected, then try again.",
};
