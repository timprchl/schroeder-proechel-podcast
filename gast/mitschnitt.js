// Schneidet das Mikrofon unkomprimiert mit (16 Bit) und meldet den Pegel.
class Mitschnitt extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Int16Array(48000 * 4); this.n = 0; this.peak = 0; this.since = 0; this.stumm = false;
    this.port.onmessage = e => { if (e.data.stumm !== undefined) this.stumm = e.data.stumm; }; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        const x = this.stumm ? 0 : Math.max(-1, Math.min(1, ch[i]));   // stumm heißt stumm: auch im Mitschnitt
        this.buf[this.n++] = x < 0 ? x * 32768 : x * 32767;
        const a = Math.abs(x); if (a > this.peak) this.peak = a;
        if (this.n === this.buf.length) { this.port.postMessage({ pcm: this.buf.buffer }, [this.buf.buffer]); this.buf = new Int16Array(48000 * 4); this.n = 0; }
      }
      this.since += ch.length;
      if (this.since >= 2400) { this.port.postMessage({ peak: this.peak }); this.peak = 0; this.since = 0; }
    }
    return true;
  }
}
registerProcessor("mitschnitt", Mitschnitt);
