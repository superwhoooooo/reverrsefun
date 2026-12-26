import { toMono, reversed, compareAudio } from './scoring.js';

const MAX_RECORD_SECONDS = 10;

const $ = (id) => document.getElementById(id);
const el = {
  steps: [$('step1'), $('step2'), $('step3'), $('step4')],
  btnRecord: $('btnRecord'),
  btnPlayOriginal: $('btnPlayOriginal'),
  btnPlayReverse: $('btnPlayReverse'),
  btnRecordAttempt: $('btnRecordAttempt'),
  btnResult: $('btnResult'),
  btnReset: $('btnReset'),
  btnHearOriginal: $('btnHearOriginal'),
  btnHearAttempt: $('btnHearAttempt'),
  btnHearFlipped: $('btnHearFlipped'),
  status: $('status'),
  result: $('result'),
  score: $('score'),
  verdict: $('verdict'),
  waveOriginal: $('waveOriginal'),
  waveAttempt: $('waveAttempt'),
};

const state = {
  ctx: null,
  original: null, // AudioBuffer
  originalReversed: null,
  attempt: null, // AudioBuffer, as spoken (backwards)
  attemptFlipped: null, // attempt reversed = should sound like the original
  recording: null, // { recorder, stream, target, timer }
  playing: null, // AudioBufferSourceNode
  busy: false,
};

function audioCtx() {
  if (!state.ctx) state.ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (state.ctx.state === 'suspended') state.ctx.resume();
  return state.ctx;
}

function setStatus(msg, isError = false) {
  el.status.textContent = msg;
  el.status.classList.toggle('error', isError);
}

// ---------- audio helpers ----------

function reverseBuffer(buf) {
  const ctx = audioCtx();
  const out = ctx.createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    out.copyToChannel(reversed(buf.getChannelData(c)), c);
  }
  return out;
}

function monoOf(buf) {
  const chans = [];
  for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c));
  return toMono(chans);
}

function stopPlayback() {
  if (state.playing) {
    state.playing.onended = null;
    try { state.playing.stop(); } catch { /* already stopped */ }
    state.playing = null;
  }
  document.querySelectorAll('button.playing').forEach((b) => b.classList.remove('playing'));
}

function play(buf, button) {
  stopPlayback();
  const ctx = audioCtx();
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.onended = () => {
    if (state.playing === src) state.playing = null;
    button?.classList.remove('playing');
  };
  button?.classList.add('playing');
  state.playing = src;
  src.start();
}

function pickMimeType() {
  const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return types.find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || '';
}

async function startRecording(target) {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    setStatus('The microphone needs https:// or http://localhost. Open the game from one of those.', true);
    return;
  }
  if (!window.MediaRecorder) {
    setStatus("Sorry, this browser can't record audio. Try Chrome, Edge, Firefox or Safari.", true);
    return;
  }
  stopPlayback();
  audioCtx(); // create/resume inside the click

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    const denied = err?.name === 'NotAllowedError' || err?.name === 'SecurityError';
    setStatus(
      denied
        ? 'Microphone access was blocked. Allow it in your browser’s address bar, then try again.'
        : `Couldn't open the microphone (${err?.name || err}).`,
      true,
    );
    return;
  }

  const mimeType = pickMimeType();
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  recorder.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    clearTimeout(state.recording?.timer);
    state.recording = null;
    state.busy = true;
    render();
    try {
      const blob = new Blob(chunks, { type: recorder.mimeType || mimeType });
      const buf = await audioCtx().decodeAudioData(await blob.arrayBuffer());
      onRecorded(target, buf);
    } catch (err) {
      setStatus(`Couldn't read that recording (${err?.message || err}). Try again.`, true);
    } finally {
      state.busy = false;
      render();
    }
  };

  const timer = setTimeout(() => stopRecording(), MAX_RECORD_SECONDS * 1000);
  state.recording = { recorder, stream, target, timer };
  recorder.start();
  setStatus(`Recording… click Stop when you’re done (max ${MAX_RECORD_SECONDS}s).`);
  render();
}

function stopRecording() {
  if (state.recording?.recorder.state === 'recording') state.recording.recorder.stop();
}

function onRecorded(target, buf) {
  if (buf.duration < 0.2) {
    setStatus('That was too short. Hold on a little longer and try again.', true);
    return;
  }
  if (target === 'original') {
    state.original = buf;
    state.originalReversed = reverseBuffer(buf);
    state.attempt = null;
    state.attemptFlipped = null;
    el.result.hidden = true;
    setStatus('Got it! Now play it in reverse.');
  } else {
    state.attempt = buf;
    state.attemptFlipped = reverseBuffer(buf);
    el.result.hidden = true;
    setStatus('Nice! Click Result to see how close you got.');
  }
}

// ---------- result ----------

function verdictFor(score) {
  if (score >= 85) return '🏆 Backwards master!';
  if (score >= 65) return '🎉 Pretty close!';
  if (score >= 45) return '🙂 Getting there…';
  if (score >= 25) return '🤔 Hmm, kinda?';
  return '🤪 Total gibberish';
}

function drawWave(canvas, buf, colorVar) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const g = canvas.getContext('2d');
  g.scale(dpr, dpr);
  g.clearRect(0, 0, w, h);
  const data = monoOf(buf);
  const step = Math.max(1, Math.floor(data.length / w));
  let peak = 0;
  for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
  const scale = peak > 0 ? 1 / peak : 1;
  g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(colorVar).trim();
  for (let x = 0; x < w; x++) {
    let max = 0;
    const start = x * step;
    for (let i = start; i < start + step && i < data.length; i++) max = Math.max(max, Math.abs(data[i]));
    const bar = Math.max(1, max * scale * (h / 2 - 2));
    g.fillRect(x, h / 2 - bar, 1, bar * 2);
  }
}

async function showResult() {
  stopPlayback();
  state.busy = true;
  setStatus('Comparing…');
  render();
  // let the UI paint before the number crunching
  await new Promise((r) => setTimeout(r, 30));
  try {
    const { score, reason } = compareAudio(
      monoOf(state.original),
      monoOf(state.attemptFlipped),
      state.original.sampleRate,
    );
    el.score.textContent = `${score}%`;
    el.verdict.textContent = reason === 'too-quiet' ? '🔇 Too quiet to tell. Speak up!' : verdictFor(score);
    el.result.hidden = false;
    drawWave(el.waveOriginal, state.original, '--wave');
    drawWave(el.waveAttempt, state.attemptFlipped, '--wave-2');
    setStatus('Play “Your attempt flipped” to hear what you actually said 😄');
    el.result.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } finally {
    state.busy = false;
    render();
  }
}

// ---------- UI state ----------

function render() {
  const rec = state.recording;
  const recOriginal = rec?.target === 'original';
  const recAttempt = rec?.target === 'attempt';
  const idle = !rec && !state.busy;

  el.btnRecord.textContent = recOriginal ? '⏹ Stop' : state.original ? '🎤 Record again' : '🎤 Record';
  el.btnRecord.classList.toggle('recording', recOriginal);
  el.btnRecord.disabled = !(idle || recOriginal);

  el.btnPlayOriginal.disabled = !(idle && state.original);
  el.btnPlayReverse.disabled = !(idle && state.original);

  el.btnRecordAttempt.textContent = recAttempt ? '⏹ Stop' : state.attempt ? '🗣️ Try again' : '🗣️ Record Reverse Speak';
  el.btnRecordAttempt.classList.toggle('recording', recAttempt);
  el.btnRecordAttempt.disabled = !((idle && state.original) || recAttempt);

  el.btnResult.disabled = !(idle && state.attempt);

  const reached = [true, !!state.original, !!state.original, !!state.attempt];
  const done = [!!state.original, !!state.attempt, !!state.attempt, !el.result.hidden];
  const activeIdx = done.indexOf(false);
  el.steps.forEach((s, i) => {
    s.classList.toggle('locked', !reached[i]);
    s.classList.toggle('done', done[i]);
    s.classList.toggle('active', i === activeIdx);
  });
}

function reset() {
  stopPlayback();
  if (state.recording) {
    const { recorder, stream, timer } = state.recording;
    clearTimeout(timer);
    recorder.onstop = null;
    if (recorder.state === 'recording') recorder.stop();
    stream.getTracks().forEach((t) => t.stop());
    state.recording = null;
  }
  state.original = state.originalReversed = state.attempt = state.attemptFlipped = null;
  el.result.hidden = true;
  setStatus('');
  render();
}

// ---------- wiring ----------

el.btnRecord.addEventListener('click', () => (state.recording ? stopRecording() : startRecording('original')));
el.btnRecordAttempt.addEventListener('click', () => (state.recording ? stopRecording() : startRecording('attempt')));
el.btnPlayOriginal.addEventListener('click', (e) => play(state.original, e.currentTarget));
el.btnPlayReverse.addEventListener('click', (e) => play(state.originalReversed, e.currentTarget));
el.btnResult.addEventListener('click', showResult);
el.btnHearOriginal.addEventListener('click', (e) => play(state.original, e.currentTarget));
el.btnHearAttempt.addEventListener('click', (e) => play(state.attempt, e.currentTarget));
el.btnHearFlipped.addEventListener('click', (e) => play(state.attemptFlipped, e.currentTarget));
el.btnReset.addEventListener('click', reset);

render();
