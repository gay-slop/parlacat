import { h, openSheet, playAudio, stopAudio, icon, asset } from './ui.js';
import { encodeWav, blobToBase64 } from './wav.js';
import { voice } from './parla.js';

const TARGET_RATE = 16000;

async function resample(samples, fromRate) {
  if (fromRate === TARGET_RATE) return samples;
  const length = Math.ceil((samples.length * TARGET_RATE) / fromRate);
  const ctx = new OfflineAudioContext(1, length, TARGET_RATE);
  const buf = ctx.createBuffer(1, samples.length, fromRate);
  buf.copyToChannel(samples, 0);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
  return (await ctx.startRendering()).getChannelData(0);
}

// iPhone microphones often record quietly; bring the peak up to full scale (at most 30×) so the
// recording is audible on playback and the recogniser hears it clearly.
function normalize(samples) {
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  const gain = peak > 0 ? Math.min(0.95 / peak, 30) : 1;
  for (let i = 0; i < samples.length; i++) samples[i] *= gain;
  return { peak, gain };
}

// Safari 17+: tell iOS when the mic is needed, so playback afterwards uses the loudspeaker, not the earpiece.
function setSession(type) {
  try { if (navigator.audioSession) navigator.audioSession.type = type; } catch {}
}

const stars = (score) => h('div', { class: 'stars', 'aria-label': `${score} / 100` },
  ...[0, 20, 40, 60, 80].map((min) => h('span', { class: score >= min + 20 ? 'full' : score > min ? 'half' : 'empty' }, '★')));

export class Recorder {
  open(conf) {
    this.close();
    const sentence = (conf.textToRecord || '').replace(/<[^>]+>/g, '').split(' / ')[0].replace('-', '').trim();
    this.ui = {
      status: h('div', { class: 'rec-status' }),
      rec: h('button', { class: 'rec-btn', type: 'button', 'aria-label': 'Grava' }, icon('mic')),
      mine: h('button', { class: 'btn round big', type: 'button', disabled: true, 'aria-label': 'La meva veu' }, icon('play')),
      compare: h('button', { class: 'btn round big', type: 'button', disabled: true, 'aria-label': 'Compara' }, icon('compare')),
      result: h('div', { class: 'rec-result' }),
    };
    const model = h('button', { class: 'btn round big', type: 'button', 'aria-label': 'Model' }, icon('speaker'));
    model.addEventListener('click', () => playAudio(conf.audio, model));
    this.ui.rec.addEventListener('click', () => (this.recording ? this.stop() : this.start(sentence)));
    this.ui.mine.addEventListener('click', () => this.url && playAudio(this.url, this.ui.mine));
    this.ui.compare.addEventListener('click', () => this.compare(conf.audio));
    openSheet(h('div', { class: 'recorder' },
      h('p', { class: 'to-record' }, conf.textToRecord ? h('span', { html: conf.textToRecord.replace(' / ', '<br><small>/</small><br>') }) : ''),
      h('div', { class: 'actions' }, model),
      this.ui.rec,
      this.ui.status,
      h('div', { class: 'actions' }, this.ui.mine, this.ui.compare),
      this.ui.result));
    document.getElementById('sheet').addEventListener('close', () => this.close(), { once: true });
  }

  async start(sentence) {
    stopAudio();
    setSession('play-and-record');
    this.ctx = new AudioContext();
    const resumed = this.ctx.resume();
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
    } catch (e) {
      this.ui.status.replaceChildren(icon('warn'));
      this.releaseMic();
      return;
    }
    await resumed;
    const source = this.ctx.createMediaStreamSource(this.stream);
    const proc = this.ctx.createScriptProcessor(4096, 1, 1);
    this.chunks = [];
    proc.onaudioprocess = (e) => this.chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    source.connect(proc);
    proc.connect(this.ctx.destination);
    this.recording = { sentence, proc, source, started: Date.now() };
    this.ui.rec.classList.add('on');
    this.ui.rec.replaceChildren(icon('stop'));
    this.ui.status.replaceChildren();
    this.ui.result.replaceChildren();
  }

  async stop() {
    const r = this.recording;
    if (!r) return;
    this.recording = null;
    r.source.disconnect();
    r.proc.disconnect();
    const rate = this.ctx.sampleRate;
    this.releaseMic();
    this.ui.rec.classList.remove('on');
    this.ui.rec.replaceChildren(icon('mic'));
    const length = this.chunks.reduce((n, c) => n + c.length, 0);
    if (length < rate * 0.4) {
      this.ui.status.replaceChildren(icon('warn'));
      return;
    }
    const all = new Float32Array(length);
    let offset = 0;
    for (const c of this.chunks) { all.set(c, offset); offset += c.length; }
    const samples = await resample(all, rate);
    const level = normalize(samples);
    const wav = encodeWav(samples, TARGET_RATE);
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = URL.createObjectURL(wav);
    this.ui.mine.disabled = false;
    this.ui.compare.disabled = false;
    this.ui.status.replaceChildren(h('span', { class: 'spinner' }));
    try {
      const score = await voice(r.sentence, await blobToBase64(wav));
      this.ui.status.replaceChildren();
      this.ui.result.replaceChildren(stars(score), h('div', { class: 'rec-score' }, `${score} / 100`));
    } catch (e) {
      this.ui.status.replaceChildren(icon('warn'));
      console.error(e);
    }
  }

  compare(modelSrc) {
    stopAudio();
    const a = new Audio(asset(modelSrc));
    a.addEventListener('ended', () => this.url && playAudio(this.url, this.ui.mine), { once: true });
    a.play().catch(() => {});
    this.comparing = a;
  }

  releaseMic() {
    setSession('playback');
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.ctx?.close();
    this.ctx = null;
  }

  close() {
    if (this.recording) {
      this.recording.source.disconnect();
      this.recording.proc.disconnect();
      this.recording = null;
    }
    this.comparing?.pause();
    this.releaseMic();
  }
}
