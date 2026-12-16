let ctx: AudioContext | null = null;

function tone(freq: number, ms: number, when = 0, type: OscillatorType = 'sine', vol = 0.25) {
  try {
    ctx ??= new AudioContext();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.value = freq;
    const t0 = ctx.currentTime + when;
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + ms / 1000);
    o.connect(g).connect(ctx.destination);
    o.start(t0);
    o.stop(t0 + ms / 1000);
  } catch {
    /* sin audio */
  }
}

export function beepOk() {
  tone(880, 90, 0, 'square', 0.15);
  tone(1320, 140, 0.09, 'square', 0.15);
}

export function beepError() {
  tone(180, 350, 0, 'sawtooth', 0.2);
}

export function vibrate(ms = 40) {
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* noop */
  }
}
