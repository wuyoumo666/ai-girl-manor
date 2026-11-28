const AI_VOICE_PROFILES = {
  DeepSeek: { pitch: 0.88, rate: 1.08 },
  Claude: { pitch: 0.96, rate: 1.0 },
  GPT: { pitch: 1.12, rate: 1.14 },
  Gemini: { pitch: 1.26, rate: 1.14 },
  Kimi: { pitch: 1.18, rate: 1.06 },
  智谱GLM: { pitch: 0.92, rate: 1.08 },
  千问: { pitch: 0.98, rate: 1.1 },
  Grok: { pitch: 1.16, rate: 1.2 }
};

export class ManorAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.ttsEnabled = true;
    this.zhVoices = [];
    this.initVoices();
  }

  initVoices() {
    if (typeof window === 'undefined' || !window.speechSynthesis) return;
    const load = () => {
      const all = window.speechSynthesis.getVoices() || [];
      this.zhVoices = all.filter((v) => /zh|cmn|chinese/i.test(v.lang));
    };
    load();
    window.speechSynthesis.onvoiceschanged = load;
  }

  ensure() {
    if (this.muted) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  speakAI(speakerName, text) {
    if (this.muted || !this.ttsEnabled || !window.speechSynthesis || !text) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-CN';
      const prof = AI_VOICE_PROFILES[speakerName] || { pitch: 1.0, rate: 1.1 };
      u.pitch = prof.pitch;
      u.rate = prof.rate;
      u.volume = 0.92;
      if (this.zhVoices.length) {
        let hash = 0;
        for (const ch of String(speakerName)) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
        u.voice = this.zhVoices[hash % this.zhVoices.length];
      }
      window.speechSynthesis.speak(u);
    } catch {
      // ignore speech synthesis restrictions
    }
  }

  stopSpeech() {
    try {
      window.speechSynthesis?.cancel();
    } catch {
      // ignore
    }
  }

  playTone(type, f1, f2, dur, vol = 0.14, delay = 0) {
    const ctx = this.ensure();
    if (!ctx) return;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f1, t);
    if (f2 !== f1) osc.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur + 0.01);
    osc.connect(g).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  playAlarm() {
    [520, 660, 520].forEach((f, i) => this.playTone('triangle', f, f * 0.96, 0.34, 0.22, i * 0.16));
  }

  playKillSlash() {
    this.playTone('sawtooth', 920, 120, 0.19, 0.22);
    this.playTone('triangle', 180, 55, 0.22, 0.2, 0.04);
  }

  playDoorSlam() {
    this.playTone('sawtooth', 140, 38, 0.26, 0.25);
    this.playTone('square', 95, 42, 0.18, 0.16, 0.05);
  }

  playCameraSwitch() {
    this.playTone('square', 820, 1180, 0.05, 0.08);
  }

  playUiClick() {
    this.playTone('sine', 640, 820, 0.05, 0.09);
  }

  playVent() {
    this.playTone('square', 240, 110, 0.14, 0.12);
  }

  playLightsOut() {
    this.playTone('sawtooth', 210, 48, 0.5, 0.16);
  }

  playTaskDone() {
    [523, 659, 784, 1046].forEach((f, i) => this.playTone('sine', f, f, 0.16, 0.14, i * 0.07));
  }

  playSpeechPop() {
    this.playTone('sine', 740, 980, 0.06, 0.08);
  }

  playVoteStamp() {
    this.playTone('triangle', 320, 140, 0.09, 0.15);
  }

  playMorphPoof() {
    this.playTone('sine', 340, 780, 0.22, 0.14);
    this.playTone('triangle', 680, 420, 0.25, 0.11, 0.08);
  }

  playInspectScan(hasBlood = false) {
    if (hasBlood) {
      [587, 440, 311].forEach((f, i) => this.playTone('sawtooth', f, f * 0.94, 0.14, 0.13, i * 0.08));
    } else {
      [660, 880].forEach((f, i) => this.playTone('sine', f, f * 1.04, 0.13, 0.12, i * 0.08));
    }
  }

  playBombPlant() {
    this.playTone('square', 880, 620, 0.07, 0.1);
    this.playTone('square', 1120, 920, 0.06, 0.09, 0.08);
  }

  playExplosion() {
    this.playTone('sawtooth', 160, 32, 0.45, 0.28);
    this.playTone('square', 110, 28, 0.36, 0.2, 0.05);
    this.playTone('triangle', 260, 45, 0.4, 0.22, 0.03);
  }

  playSwallowGulp() {
    this.playTone('sine', 220, 480, 0.12, 0.18);
    this.playTone('sine', 420, 130, 0.18, 0.2, 0.1);
  }

  playPelicanRelease() {
    [392, 523, 659].forEach((f, i) => this.playTone('triangle', f, f * 1.12, 0.15, 0.15, i * 0.07));
  }
}
