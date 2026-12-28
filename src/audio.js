// Tiny procedural sound: engine drone + crash noise bursts. Starts on first user gesture.
export class Sound {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.volume = 0.5;   // slider 0..1; 0.5 = normal, 1 = as loud as it goes
    this.lastCrash = 0;
  }

  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    // master volume -> limiter -> soft clip: turned all the way up it is very loud but never crackles
    this.master = ctx.createGain();
    this.master.gain.value = this.level();
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -4; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.12;
    const clip = ctx.createWaveShaper();
    const curve = new Float32Array(1025);
    for (let i = 0; i < curve.length; i++) { const x = (i / 512 - 1) * 1.5; curve[i] = Math.tanh(x) / Math.tanh(1.5); }
    clip.curve = curve;
    this.master.connect(lim); lim.connect(clip); clip.connect(ctx.destination);

    // engine
    this.engGain = ctx.createGain(); this.engGain.gain.value = 0;
    this.engFilter = ctx.createBiquadFilter(); this.engFilter.type = 'lowpass'; this.engFilter.frequency.value = 600;
    this.osc1 = ctx.createOscillator(); this.osc1.type = 'sawtooth';
    this.osc2 = ctx.createOscillator(); this.osc2.type = 'square'; this.osc2.detune.value = -1200;
    const o2g = ctx.createGain(); o2g.gain.value = 0.5;
    this.osc1.connect(this.engFilter); this.osc2.connect(o2g); o2g.connect(this.engFilter);
    this.engFilter.connect(this.engGain); this.engGain.connect(this.master);
    this.osc1.start(); this.osc2.start();

    // noise buffer
    const len = ctx.sampleRate * 1.5;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  // gain for the current slider position: below half it fades out, above half it adds up to +24 dB into the limiter
  level() {
    if (this.muted) return 0;
    const v = this.volume;
    return v <= 0.5 ? 0.55 * (v / 0.5) ** 2 : 0.55 * Math.pow(10, ((v - 0.5) / 0.5) * 24 / 20);
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master) this.master.gain.setTargetAtTime(this.level(), this.ctx.currentTime, 0.03);
  }

  setMuted(m) {
    this.muted = m;
    if (this.master) this.master.gain.setTargetAtTime(this.level(), this.ctx.currentTime, 0.05);
  }

  engine(speed, throttle, timeScale) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const rpm = Math.abs(speed) / 48;
    const gear = (rpm * 5) % 1; // fake gear changes
    const f = (55 + gear * 70 + rpm * 60 + throttle * 12) * (0.55 + 0.45 * timeScale);
    this.osc1.frequency.setTargetAtTime(f, t, 0.05);
    this.osc2.frequency.setTargetAtTime(f, t, 0.05);
    this.engFilter.frequency.setTargetAtTime(300 + throttle * 900 + rpm * 600, t, 0.08);
    this.engGain.gain.setTargetAtTime(0.035 + throttle * 0.05, t, 0.1);
  }

  // a car horn: two detuned reeds a third apart, through a little box resonance
  horn(level = 1, long = false) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx, t = ctx.currentTime, dur = long ? 0.9 : 0.3;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.16 * level, t + 0.02);
    g.gain.setValueAtTime(0.16 * level, t + dur);
    g.gain.linearRampToValueAtTime(0, t + dur + 0.05);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 1.2;
    bp.connect(g); g.connect(this.master);
    const base = 400 + Math.random() * 60;
    for (const f of [base, base * 1.26]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
      o.connect(bp); o.start(t); o.stop(t + dur + 0.08);
    }
  }

  crash(intensity, timeScale = 1) {
    if (!this.ctx || intensity < 0.05) return;
    const now = this.ctx.currentTime;
    if (now - this.lastCrash < 0.06) return;
    this.lastCrash = now;
    const k = Math.min(1, intensity);
    const slow = timeScale < 1 ? 0.5 : 1;
    const ctx = this.ctx;

    // crunch
    const src = ctx.createBufferSource(); src.buffer = this.noise;
    src.playbackRate.value = (0.6 + Math.random() * 0.5) * slow;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
    bp.frequency.value = (500 + Math.random() * 1400) * slow; bp.Q.value = 0.8;
    const g = ctx.createGain();
    const dur = (0.15 + k * 0.6) / slow;
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.9 * k, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    src.connect(bp); bp.connect(g); g.connect(this.master);
    src.start(now, Math.random()); src.stop(now + dur + 0.05);

    // thump
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(110 * slow, now);
    o.frequency.exponentialRampToValueAtTime(35, now + 0.25 / slow);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.8 * k, now);
    og.gain.exponentialRampToValueAtTime(0.0001, now + 0.3 / slow);
    o.connect(og); og.connect(this.master);
    o.start(now); o.stop(now + 0.35 / slow);

    // metal ring
    if (k > 0.3) {
      for (let i = 0; i < 2; i++) {
        const m = ctx.createOscillator(); m.type = 'triangle';
        m.frequency.value = (700 + Math.random() * 2200) * slow;
        const mg = ctx.createGain();
        mg.gain.setValueAtTime(0.08 * k, now);
        mg.gain.exponentialRampToValueAtTime(0.0001, now + 0.4 / slow);
        m.connect(mg); mg.connect(this.master);
        m.start(now); m.stop(now + 0.45 / slow);
      }
    }
  }
}
