import { VOICE_PROXIMITY_RANGE } from '../shared/protocol.js';

const ICE_CONFIG = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
};

/**
 * Spatial Proximity WebRTC Voice Mesh for LAN / Browser Multiplayer.
 * - Roam phase: smooth distance attenuation (nearby friends loud, far friends silent).
 * - Dead players automatically enter Ghost-only voice channel.
 * - Lobby & Round-Table Meetings: full-room clear audio for everyone!
 */
export class ManorVoiceMesh {
  constructor(sendSignal, onStatusChange = () => {}) {
    this.sendSignal = sendSignal;
    this.onStatusChange = onStatusChange;
    this.selfId = null;
    this.enabled = false;
    this.muted = false;
    this.localStream = null;
    this.audioCtx = null;
    this.analyser = null;
    this.talking = false;
    this.peers = new Map(); // peerId -> { pc, gain, audioEl }
    this.vadTimer = null;
  }

  setSelfId(id) {
    this.selfId = id;
  }

  async enable() {
    if (this.enabled) return { ok: true };
    if (!navigator.mediaDevices?.getUserMedia) {
      const msg = '当前浏览器不支持或限制了非 HTTPS 页面开麦（本机 localhost 可直接开麦）';
      this.onStatusChange(false, msg);
      return { ok: false, error: msg };
    }
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      this.enabled = true;
      this.muted = false;
      this.setupLocalVad();
      this.sendSignal({ type: 'voice_join' });
      this.onStatusChange(true, '🎤 语音已连麦（跑图按距离听声）');
      return { ok: true };
    } catch {
      const msg = '未获得麦克风权限（局域网 HTTP 可用 localhost 或信任站点开启）';
      this.onStatusChange(false, msg);
      return { ok: false, error: msg };
    }
  }

  disable() {
    this.enabled = false;
    this.talking = false;
    clearInterval(this.vadTimer);
    this.vadTimer = null;
    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
    }
    for (const id of [...this.peers.keys()]) this.closePeer(id);
    this.sendSignal({ type: 'voice_leave' });
    this.onStatusChange(false, '🎤 语音已关闭');
  }

  toggleMute() {
    if (!this.enabled || !this.localStream) return false;
    this.muted = !this.muted;
    this.localStream.getAudioTracks().forEach((t) => {
      t.enabled = !this.muted;
    });
    this.onStatusChange(true, this.muted ? '🔇 麦克风已静音' : '🎤 语音已开麦');
    return this.muted;
  }

  setupLocalVad() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || !this.localStream) return;
    if (!this.audioCtx) this.audioCtx = new AC();
    const src = this.audioCtx.createMediaStreamSource(this.localStream);
    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 256;
    src.connect(this.analyser);

    const buf = new Uint8Array(this.analyser.frequencyBinCount);
    this.vadTimer = setInterval(() => {
      if (!this.enabled || this.muted || !this.analyser) {
        if (this.talking) {
          this.talking = false;
          this.sendSignal({ type: 'voice_talking', talking: false });
        }
        return;
      }
      this.analyser.getByteFrequencyData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i];
      const avg = sum / buf.length;
      const nowTalking = avg > 22;
      if (nowTalking !== this.talking) {
        this.talking = nowTalking;
        this.sendSignal({ type: 'voice_talking', talking: nowTalking });
      }
    }, 150);
  }

  async ensurePeer(peerId, initiator) {
    if (!this.enabled || !this.localStream || peerId === this.selfId) return null;
    if (this.peers.has(peerId)) return this.peers.get(peerId);

    const pc = new RTCPeerConnection(ICE_CONFIG);
    const entry = { pc, gain: null, audioEl: null };
    this.peers.set(peerId, entry);

    this.localStream.getTracks().forEach((track) => pc.addTrack(track, this.localStream));

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.sendSignal({ type: 'voice_signal', to: peerId, data: { ice: e.candidate } });
      }
    };

    pc.ontrack = (e) => {
      const stream = e.streams[0];
      if (!stream) return;
      const audioEl = new Audio();
      audioEl.srcObject = stream;
      audioEl.autoplay = true;
      audioEl.volume = 1;
      audioEl.play().catch(() => {});
      entry.audioEl = audioEl;
    };

    pc.onconnectionstatechange = () => {
      if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) {
        this.closePeer(peerId);
      }
    };

    if (initiator) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.sendSignal({ type: 'voice_signal', to: peerId, data: { sdp: pc.localDescription } });
    }
    return entry;
  }

  async handleSignal(msg) {
    if (!this.enabled) return;
    if (msg.type === 'voice_peer_joined' && msg.peerId !== this.selfId) {
      const initiator = String(this.selfId) < String(msg.peerId);
      await this.ensurePeer(msg.peerId, initiator);
      return;
    }
    if (msg.type === 'voice_peer_left') {
      this.closePeer(msg.peerId);
      return;
    }
    if (msg.type === 'voice_signal' && msg.from) {
      const entry = (await this.ensurePeer(msg.from, false)) || this.peers.get(msg.from);
      if (!entry) return;
      const { sdp, ice } = msg.data || {};
      if (sdp) {
        await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
        if (sdp.type === 'offer') {
          const ans = await entry.pc.createAnswer();
          await entry.pc.setLocalDescription(ans);
          this.sendSignal({ type: 'voice_signal', to: msg.from, data: { sdp: entry.pc.localDescription } });
        }
      } else if (ice) {
        await entry.pc.addIceCandidate(new RTCIceCandidate(ice)).catch(() => {});
      }
    }
  }

  closePeer(peerId) {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    try {
      entry.pc.close();
      if (entry.audioEl) {
        entry.audioEl.pause();
        entry.audioEl.srcObject = null;
      }
    } catch {
      // ignore
    }
    this.peers.delete(peerId);
  }

  updateProximity(state) {
    if (!this.enabled || !state) return;
    const me = state.players?.find((p) => p.id === state.selfId);
    const fullRoom = state.phase !== 'roam' || state.omniscient || !me;

    for (const [peerId, entry] of this.peers.entries()) {
      if (!entry.audioEl) continue;
      if (fullRoom) {
        entry.audioEl.volume = 0.95;
        continue;
      }
      const other = state.players?.find((p) => p.id === peerId);
      if (!other) {
        entry.audioEl.volume = 0;
        continue;
      }
      // Dead players speak only in Ghost channel; living players cannot hear ghosts!
      if (!other.alive && me.alive) {
        entry.audioEl.volume = 0;
        continue;
      }
      if (!other.visible || other.x < -1000) {
        entry.audioEl.volume = 0;
        continue;
      }
      const d = Math.hypot(other.x - me.x, other.y - me.y);
      const vol = Math.max(0, Math.min(1, 1 - d / VOICE_PROXIMITY_RANGE));
      entry.audioEl.volume = Number(vol.toFixed(2));
    }
  }
}
