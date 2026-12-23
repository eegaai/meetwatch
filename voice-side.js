// Who spoke a word in the Mac app: you (heard through the microphone) or the others (heard
// through the Mac's own sound)? Keeps a short rolling record of which input was louder.
// Only loudness numbers are kept, in memory, for the last few minutes. No sound is stored.

const KEEP_SECONDS = 330; // a little longer than app.js holds sound when the internet drops
const QUIET = 0.004; // below this (both inputs) nobody is really talking
const MAC_SPEECH = 0.01; // the Mac's sound is carrying voices when it's louder than this
const MAC_PROOF_SECONDS = 3; // this much speech through the Mac's sound proves the split works

export function createVoiceSide() {
  let samples = []; // { t, mic, mac } — t is the audio clock, in seconds
  let clockAtOpen = 0; // audio clock when the live connection opened (Deepgram's time zero)
  let macSpeechSeconds = 0; // how long the Mac's own sound has carried voices this session

  return {
    reset() {
      samples = [];
      macSpeechSeconds = 0;
    },
    // True once other people have clearly been heard through the Mac's own sound. If the meeting
    // is on another device's speaker, everyone comes through the mic instead, and this stays
    // false, so nobody is wrongly labelled as you.
    othersHeard() {
      return macSpeechSeconds >= MAC_PROOF_SECONDS;
    },
    // Call when the live connection opens; word times are counted from here.
    startClock(audioTime) {
      clockAtOpen = audioTime;
    },
    add(sample) {
      samples.push(sample);
      if (sample.mac > MAC_SPEECH) macSpeechSeconds += 0.1;
      const cutoff = sample.t - KEEP_SECONDS;
      while (samples.length && samples[0].t < cutoff) samples.shift();
    },
    // "me", "others", or null if it can't tell. start/end are a word's times from Deepgram.
    sideOf(start, end) {
      const from = clockAtOpen + start - 0.1;
      const to = clockAtOpen + end + 0.1;
      let mic = 0;
      let mac = 0;
      let n = 0;
      for (const s of samples) {
        if (s.t < from) continue;
        if (s.t > to) break;
        mic += s.mic;
        mac += s.mac;
        n++;
      }
      if (!n || (mic + mac) / n < QUIET) return null;
      return mic > mac ? "me" : "others";
    },
  };
}
