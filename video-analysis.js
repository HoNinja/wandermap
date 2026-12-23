const TRANSFORMERS_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.2.0';
const TESSERACT_SCRIPT = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
const TESSERACT_WORKER = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js';
const TESSERACT_CORE = 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1';
const TESSDATA = 'https://tessdata.projectnaptha.com/4.0.0';
const MAX_VIDEO_BYTES = 120 * 1024 * 1024;
const MAX_AUDIO_SECONDS = 120;
let tesseractPromise;
let transcriberPromise;

function progress(onProgress, phase, message, percent = null) {
  onProgress?.({ phase, message, percent });
}

function waitForMediaEvent(media, successEvent, failureMessage, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(failureMessage)), timeoutMs);
    function finish(error) {
      clearTimeout(timer);
      media.removeEventListener(successEvent, onSuccess);
      media.removeEventListener('error', onError);
      error ? reject(error) : resolve();
    }
    function onSuccess() { finish(); }
    function onError() { finish(new Error(failureMessage)); }
    media.addEventListener(successEvent, onSuccess, { once: true });
    media.addEventListener('error', onError, { once: true });
  });
}

async function loadTesseract() {
  if (window.Tesseract) return window.Tesseract;
  if (!tesseractPromise) {
    tesseractPromise = new Promise((resolve, reject) => {
      const existing = document.querySelector('script[data-wandermap-tesseract]');
      if (existing) {
        existing.addEventListener('load', () => resolve(window.Tesseract), { once: true });
        existing.addEventListener('error', () => reject(new Error('Could not load the on-device text reader. Check your internet connection.')), { once: true });
        return;
      }
      const script = document.createElement('script');
      script.src = TESSERACT_SCRIPT;
      script.async = true;
      script.dataset.wandermapTesseract = 'true';
      script.onload = () => window.Tesseract ? resolve(window.Tesseract) : reject(new Error('The text reader did not start correctly.'));
      script.onerror = () => reject(new Error('Could not load the on-device text reader. Check your internet connection.'));
      document.head.appendChild(script);
    });
  }
  return tesseractPromise;
}

async function createOcrWorker(language, onProgress) {
  const Tesseract = await loadTesseract();
  return Tesseract.createWorker(language, 1, {
    workerPath: TESSERACT_WORKER,
    corePath: TESSERACT_CORE,
    langPath: TESSDATA,
    logger: message => {
      if (message.status === 'loading tesseract core') progress(onProgress, 'ocr', 'Preparing text recognition…');
      else if (message.status === 'loading language traineddata') progress(onProgress, 'ocr', 'Downloading the selected reading language (first use only)…');
      else if (message.status === 'recognizing text') progress(onProgress, 'ocr', 'Reading text from your screenshots or video…', Math.round((message.progress || 0) * 100));
    }
  });
}

async function seekVideo(video, time) {
  if (Math.abs(video.currentTime - time) < 0.05) return;
  const event = waitForMediaEvent(video, 'seeked', 'Could not read a video frame.');
  video.currentTime = Math.min(Math.max(0, time), Math.max(0, video.duration - 0.08));
  await event;
}

async function readVideoFrames(video, language, onProgress) {
  const worker = await createOcrWorker(language, onProgress);
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const fractions = [0.06, 0.18, 0.30, 0.42, 0.54, 0.66, 0.78, 0.90];
  const positions = duration > 1 ? fractions.map(f => Math.min(duration - 0.1, duration * f)) : [0];
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const lines = [];
  try {
    for (let index = 0; index < positions.length; index++) {
      progress(onProgress, 'ocr', 'Reading frame ' + (index + 1) + ' of ' + positions.length + '…', Math.round((index / positions.length) * 100));
      video.pause();
      await seekVideo(video, positions[index]);
      const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const result = await worker.recognize(canvas);
      const text = String(result?.data?.text || '').trim();
      if (text) lines.push(text);
    }
  } finally {
    await worker.terminate();
    canvas.width = 0;
    canvas.height = 0;
  }
  const seen = new Set();
  return lines.filter(line => {
    const key = line.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).join('\n');
}

function chooseRecorderMimeType() {
  if (!window.MediaRecorder?.isTypeSupported) return '';
  return ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'video/mp4']
    .find(type => MediaRecorder.isTypeSupported(type)) || '';
}

async function captureVideoAudio(video, onProgress) {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass || !window.MediaRecorder) {
    throw new Error('This browser cannot capture the video audio for local transcription. On-screen text recognition can still be used.');
  }
  const audioContext = new AudioContextClass();
  let source;
  let destination;
  let silence;
  try {
    source = audioContext.createMediaElementSource(video);
    destination = audioContext.createMediaStreamDestination();
    silence = audioContext.createGain();
    silence.gain.value = 0;
    source.connect(destination);
    source.connect(silence);
    silence.connect(audioContext.destination);

    const mimeType = chooseRecorderMimeType();
    const recorder = new MediaRecorder(destination.stream, mimeType ? { mimeType } : undefined);
    const chunks = [];
    const stopped = new Promise((resolve, reject) => {
      recorder.ondataavailable = event => { if (event.data?.size) chunks.push(event.data); };
      recorder.onerror = () => reject(new Error('The browser could not capture this video’s audio.'));
      recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' }));
    });

    progress(onProgress, 'audio', 'Listening to the video for speech…');
    recorder.start(1000);
    // Start playback before any awaited work so mobile browsers can treat it as
    // part of the user's Analyse button gesture.
    const resumePromise = audioContext.resume().catch(() => {});
    const playbackFinished = new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(limitTimer);
        video.removeEventListener('ended', finish);
        if (recorder.state !== 'inactive') recorder.stop();
        resolve();
      };
      const limitTimer = setTimeout(finish, Math.min(MAX_AUDIO_SECONDS, Math.max(1, video.duration || MAX_AUDIO_SECONDS)) * 1000);
      video.addEventListener('ended', finish, { once: true });
      video.play().catch(error => {
        clearTimeout(limitTimer);
        video.removeEventListener('ended', finish);
        if (recorder.state !== 'inactive') recorder.stop();
        reject(new Error('Could not play the selected video to capture its audio: ' + error.message));
      });
    });
    await Promise.all([resumePromise, playbackFinished]);
    const blob = await stopped;
    video.pause();
    if (!blob.size) throw new Error('No audio track was detected in this video.');
    return blob;
  } finally {
    try { source?.disconnect(); } catch {}
    try { silence?.disconnect(); } catch {}
    try { await audioContext.close(); } catch {}
  }
}

function toMono16k(audioBuffer) {
  const sampleRate = audioBuffer.sampleRate;
  const channels = [];
  for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) channels.push(audioBuffer.getChannelData(channel));
  const outputLength = Math.floor(audioBuffer.length * 16000 / sampleRate);
  const output = new Float32Array(outputLength);
  const ratio = sampleRate / 16000;
  for (let i = 0; i < outputLength; i++) {
    const sourceIndex = i * ratio;
    const left = Math.floor(sourceIndex);
    const right = Math.min(left + 1, audioBuffer.length - 1);
    const mix = sourceIndex - left;
    let sample = 0;
    for (const channel of channels) sample += channel[left] * (1 - mix) + channel[right] * mix;
    output[i] = sample / channels.length;
  }
  return output;
}

async function getTranscriber(onProgress) {
  if (transcriberPromise) return transcriberPromise;
  transcriberPromise = (async () => {
    progress(onProgress, 'model', 'Loading the on-device speech model (first use can take a while)…');
    const { pipeline, env } = await import(TRANSFORMERS_URL);
    env.allowRemoteModels = true;
    env.useBrowserCache = true;
    const options = { dtype: 'q4', progress_callback: info => {
      if (info?.status === 'progress') progress(onProgress, 'model', 'Downloading the speech model…', Math.round(info.progress || 0));
      else if (info?.status) progress(onProgress, 'model', 'Preparing speech recognition…');
    }};
    if (navigator.gpu) {
      try {
        return await pipeline('automatic-speech-recognition', 'Xenova/whisper-tiny', { progress_callback: options.progress_callback, device: 'webgpu', dtype: 'fp16' });
      } catch (error) {
        progress(onProgress, 'model', 'GPU speech recognition is unavailable. Switching to the slower CPU mode…');
      }
    }
    return pipeline('automatic-speech-recognition', 'Xenova/whisper-tiny', { progress_callback: options.progress_callback, device: 'wasm', dtype: 'q4' });
  })().catch(error => {
    transcriberPromise = null;
    throw error;
  });
  return transcriberPromise;
}

async function transcribeVideoAudio(blob, onProgress) {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) throw new Error('Audio decoding is not supported in this browser.');
  const context = new AudioContextClass();
  try {
    const buffer = await context.decodeAudioData(await blob.arrayBuffer());
    const samples = toMono16k(buffer);
    if (!samples.length) throw new Error('No usable audio was found in the video.');
    const transcriber = await getTranscriber(onProgress);
    progress(onProgress, 'transcribe', 'Transcribing speech locally on this device…');
    const result = await transcriber(samples, { chunk_length_s: 30, stride_length_s: 5 });
    return String(result?.text || '').trim();
  } finally {
    try { await context.close(); } catch {}
  }
}

export async function analyzeVideoFile(file, options = {}) {
  const onProgress = options.onProgress;
  const language = ['eng', 'eng+jpn', 'eng+chi_sim', 'eng+chi_tra', 'eng+kor'].includes(options.ocrLanguage) ? options.ocrLanguage : 'eng';
  const extension = String(file?.name || '').split('.').pop().toLowerCase();
  const supportedExtension = ['mp4', 'mov', 'm4v', 'webm'].includes(extension);
  if (!(file instanceof File) || !(file.type.startsWith('video/') || supportedExtension)) throw new Error('Choose an MP4, MOV, M4V or WebM video file.');
  if (file.size > MAX_VIDEO_BYTES) throw new Error('This video is larger than 120 MB. Choose a smaller file.');
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'auto';
  video.playsInline = true;
  video.src = objectUrl;
  try {
    progress(onProgress, 'load', 'Opening your video on this device…');
    // Register the metadata listener before starting playback to avoid a fast-load race.
    const metadataReady = waitForMediaEvent(video, 'loadedmetadata', 'This video could not be opened. Try an MP4 or MOV file.');
    // Begin local audio capture immediately from the Analyse button gesture.
    const audioCapturePromise = captureVideoAudio(video, onProgress)
      .then(blob => ({ blob }))
      .catch(error => ({ error }));
    await metadataReady;
    if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error('The selected video has no readable duration.');
    const audioCapture = await audioCapturePromise;
    let transcript = '';
    let audioWarning = '';
    if (video.duration > MAX_AUDIO_SECONDS) {
      audioWarning = 'Only the first two minutes of audio are transcribed in this version. ';
    }
    if (audioCapture.error) audioWarning += audioCapture.error.message || 'Speech transcription was unavailable.';
    else {
      try { transcript = await transcribeVideoAudio(audioCapture.blob, onProgress); }
      catch (error) { audioWarning += error.message || 'Speech transcription was unavailable.'; }
    }
    let visibleText = '';
    let visualWarning = '';
    try { visibleText = await readVideoFrames(video, language, onProgress); }
    catch (error) { visualWarning = error.message || 'On-screen text recognition was unavailable.'; }
    return {
      transcript,
      visibleText,
      durationSeconds: Math.round(video.duration),
      framesRead: visibleText ? 8 : 0,
      warning: [visualWarning, audioWarning].filter(Boolean).join(' ')
    };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}

const MAX_SCREENSHOT_FILES = 8;
const MAX_SCREENSHOT_FILE_BYTES = 20 * 1024 * 1024;
const MAX_SCREENSHOT_TOTAL_BYTES = 60 * 1024 * 1024;

async function decodeLocalImage(file) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file); } catch {}
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error(`Could not open ${file.name}. Use a PNG, JPG or WebP screenshot.`));
      image.src = objectUrl;
    });
    return image;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Read up to eight user-selected screenshots locally with the same OCR engine
 * used by the video analyser. No screenshot bytes are uploaded to a server.
 */
export async function analyzeImageFiles(fileList, options = {}) {
  const files = Array.from(fileList || []);
  const onProgress = options.onProgress;
  const language = ['eng', 'eng+jpn', 'eng+chi_sim', 'eng+chi_tra', 'eng+kor'].includes(options.ocrLanguage) ? options.ocrLanguage : 'eng';
  if (!files.length) throw new Error('Choose at least one screenshot.');
  if (files.length > MAX_SCREENSHOT_FILES) throw new Error('Choose no more than 8 screenshots at once.');
  let totalBytes = 0;
  for (const file of files) {
    if (!file.type || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type.toLowerCase())) {
      throw new Error('Use PNG, JPG or WebP screenshots. HEIC images may need to be converted first.');
    }
    if (!file.size || file.size > MAX_SCREENSHOT_FILE_BYTES) {
      throw new Error('Each screenshot must be smaller than 20 MB.');
    }
    totalBytes += file.size;
  }
  if (totalBytes > MAX_SCREENSHOT_TOTAL_BYTES) throw new Error('The screenshots are too large together. Choose fewer images.');
  const worker = await createOcrWorker(language, onProgress);
  const output = [];
  try {
    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      progress(onProgress, 'image', `Reading screenshot ${index + 1} of ${files.length}: ${file.name}`, Math.round((index / files.length) * 100));
      let image = null;
      let canvas = null;
      try {
        image = await decodeLocalImage(file);
        const width = Number(image.width || image.naturalWidth || 0);
        const height = Number(image.height || image.naturalHeight || 0);
        if (!width || !height) throw new Error(`Could not read the dimensions of ${file.name}.`);
        const scale = Math.min(1, 1800 / Math.max(width, height));
        canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) throw new Error('Your browser could not prepare the screenshot for reading.');
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const result = await worker.recognize(canvas);
        const text = String(result?.data?.text || '').trim();
        if (text) output.push(`SCREENSHOT: ${file.name}\n${text}`);
      } finally {
        if (image && typeof image.close === 'function') image.close();
        if (canvas) { canvas.width = 0; canvas.height = 0; }
      }
    }
  } finally {
    await worker.terminate();
  }
  progress(onProgress, 'complete', 'Screenshot text recognition finished.', 100);
  return output.join('\n\n');
}
