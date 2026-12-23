// Runs on the browser's audio thread. Converts the mic sound into the
// format Deepgram expects (16-bit numbers) and hands it over in small chunks.
// Nothing is kept here: each chunk is passed on, then forgotten.

class PcmSender extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(4096); // ~85 ms of audio at 48 kHz
    this.filled = 0;
  }

  process(inputs) {
    const channel = inputs[0][0];
    if (!channel) return true;

    for (let i = 0; i < channel.length; i++) {
      const s = Math.max(-1, Math.min(1, channel[i]));
      this.buffer[this.filled++] = s < 0 ? s * 0x8000 : s * 0x7fff;

      if (this.filled === this.buffer.length) {
        this.port.postMessage(this.buffer.buffer, [this.buffer.buffer]);
        this.buffer = new Int16Array(4096);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor("pcm-sender", PcmSender);

// Mac app only: measures how loud the mic (input 0, you) and the Mac's sound (input 1, everyone
// else) are, about 10 times a second. Only two numbers per tick leave this thread; no sound is kept.
class SideMeter extends AudioWorkletProcessor {
  constructor() {
    super();
    this.mic = 0;
    this.mac = 0;
    this.count = 0;
    this.block = Math.round(sampleRate / 10); // ~100 ms
  }

  process(inputs) {
    const mic = inputs[0]?.[0];
    const mac = inputs[1]?.[0];
    const length = (mic || mac)?.length || 0;
    for (let i = 0; i < length; i++) {
      if (mic) this.mic += mic[i] * mic[i];
      if (mac) this.mac += mac[i] * mac[i];
    }
    this.count += length;
    if (this.count >= this.block) {
      this.port.postMessage({
        t: currentTime,
        mic: Math.sqrt(this.mic / this.count),
        mac: Math.sqrt(this.mac / this.count),
      });
      this.mic = this.mac = this.count = 0;
    }
    return true;
  }
}

registerProcessor("side-meter", SideMeter);
