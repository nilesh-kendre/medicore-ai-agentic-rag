const $ = id => document.getElementById(id);
let history = [], imageData = null, recorder = null, audioChunks = [];
let cameraStream = null, lastAnswer = '', conversationId = null, chatInFlight = false;
let authRequired = null;

function normalizeToken(value) {
  const token = value.trim();
  return /^Bearer\s+/i.test(token) ? token.replace(/^Bearer\s+/i, '').trim() : token;
}

const headers = () => {
  const h = {};
  const token = normalizeToken($('token')?.value || '');
  if (token) h.Authorization = `Bearer ${token}`;
  if (conversationId) h['X-Conversation-ID'] = conversationId;
  return h;
};

function requireToken(authRequired) {
  if (!authRequired) return true;
  const token = normalizeToken($('token')?.value || '');
  if (token) return true;
  const access = $('apiAccess');
  if (access) access.open = true;
  $('token')?.focus();
  return false;
}

function detailText(detail) {
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) return detail.map(x => x.msg || JSON.stringify(x)).join('; ');
  if (detail && typeof detail === 'object') return JSON.stringify(detail);
  return 'Request failed';
}

async function responseError(response) {
  let body = {};
  try { body = await response.json(); } catch (_) {}
  const detail = detailText(body.detail);
  const messages = {
    401: `Authentication required: ${detail}`,
    403: `Access denied: ${detail}`,
    422: `Invalid request: ${detail}`,
    500: `Server error: ${detail}`,
    502: `Upstream AI service error: ${detail}`,
    503: `Service unavailable: ${detail}`
  };
  return new Error(messages[response.status] || `Request failed (${response.status}): ${detail}`);
}

function bubble(text, kind = 'bot', sources = []) {
  const el = document.createElement('article');
  el.className = kind;
  el.textContent = text;
  if (sources.length) {
    const s = document.createElement('div');
    s.className = 'sources';
    s.textContent = 'Sources: ' + sources.slice(0, 8).map(x =>
      x.type === 'pdf' ? `PDF page ${x.page ?? 'unknown'}` : (x.title ? `${x.title} (${x.url})` : x.url)
    ).join(' | ');
    el.appendChild(s);
  }
  $('messages').appendChild(el);
  $('messages').scrollTop = $('messages').scrollHeight;
  return el;
}

async function check() {
  try {
    const r = await fetch('/api/health');
    const d = await r.json();
    authRequired = Boolean(d.auth_required);
    $('status').textContent = d.configured ? '● Connected' : '⚠ Configure API keys';
    if (authRequired && !normalizeToken($('token')?.value || '')) {
      $('apiAccess').open = true;
      $('status').textContent = '● Server ready — enter API token';
    }
  } catch (_) {
    $('status').textContent = '● Server offline';
  }
}
check();

function setImage(file) {
  if (!file) return;
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 5e6) {
    alert('Use PNG/JPEG/WebP under 5MB');
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    imageData = reader.result;
    $('thumbnail').src = imageData;
    $('preview').hidden = false;
  };
  reader.readAsDataURL(file);
}

$('image').addEventListener('change', e => setImage(e.target.files[0]));
$('remove').onclick = () => {
  imageData = null;
  $('preview').hidden = true;
  $('image').value = '';
};

$('chatForm').addEventListener('submit', async e => {
  e.preventDefault();
  if (chatInFlight) return;
  const message = $('message').value.trim();
  if (!message) return;
  if (authRequired === null) await check();
  if (!requireToken(authRequired)) {
    bubble('Enter the API_TOKEN in the API access panel, then send again.', 'bot');
    return;
  }

  chatInFlight = true;
  const prior = history.slice(-8);
  bubble(message, 'user');
  $('message').value = '';
  $('send').disabled = true;
  $('send').textContent = 'Sending...';
  const pending = bubble('Thinking…');

  try {
    const r = await fetch('/api/chat', {
      method: 'POST',
      headers: { ...headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, history: prior, image_data: imageData })
    });
    if (!r.ok) throw await responseError(r);
    const d = await r.json();
    pending.textContent = d.answer;
    lastAnswer = d.answer;
    conversationId = d.conversation_id || conversationId;
    if (d.sources?.length) {
      const s = document.createElement('div');
      s.className = 'sources';
      s.textContent = 'Sources: ' + d.sources.slice(0, 8).map(x =>
        x.type === 'pdf' ? `PDF page ${x.page ?? 'unknown'}` : (x.title ? `${x.title} (${x.url})` : x.url)
      ).join(' | ');
      pending.appendChild(s);
    }
    history.push({ role: 'user', content: message }, { role: 'assistant', content: d.answer });
    $('remove').click();
  } catch (err) {
    pending.textContent = `Error: ${err.message}`;
  } finally {
    chatInFlight = false;
    $('send').disabled = false;
    $('send').textContent = 'Send ➜';
    $('messages').scrollTop = $('messages').scrollHeight;
  }
});

$('mic').onclick = async () => {
  if (recorder && recorder.state === 'recording') {
    recorder.stop();
    $('mic').textContent = '🎤 Voice';
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    audioChunks = [];
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = e => audioChunks.push(e.data);
    recorder.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(audioChunks, { type: recorder.mimeType });
      const data = new FormData();
      data.append('file', blob, 'voice.webm');
      $('mic').disabled = true;
      try {
        const r = await fetch('/api/transcribe', { method: 'POST', headers: headers(), body: data });
        if (!r.ok) throw await responseError(r);
        const out = await r.json();
        $('message').value = out.text;
      } catch (err) {
        alert(err.message);
      } finally {
        $('mic').disabled = false;
      }
    };
    recorder.start();
    $('mic').textContent = '⏹ Stop recording';
  } catch (err) {
    alert(`Microphone unavailable: ${err.message}`);
  }
};

$('listen').onclick = async () => {
  if (!lastAnswer) return alert('Ask a question first');
  $('listen').disabled = true;
  try {
    const r = await fetch('/api/speak', {
      method: 'POST',
      headers: { ...headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: lastAnswer })
    });
    if (!r.ok) throw await responseError(r);
    const url = URL.createObjectURL(await r.blob());
    const audio = new Audio(url);
    audio.onended = () => URL.revokeObjectURL(url);
    await audio.play();
  } catch (err) {
    alert(err.message);
  } finally {
    $('listen').disabled = false;
  }
};

$('camera').onclick = async () => {
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    $('video').srcObject = cameraStream;
    $('video').hidden = false;
    $('cameraActions').hidden = false;
  } catch (err) {
    alert(`Camera unavailable: ${err.message}`);
  }
};

$('closeCamera').onclick = () => {
  cameraStream?.getTracks().forEach(t => t.stop());
  cameraStream = null;
  $('video').hidden = true;
  $('cameraActions').hidden = true;
};

$('snap').onclick = () => {
  const v = $('video'), c = $('canvas');
  c.width = v.videoWidth;
  c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0);
  c.toBlob(b => setImage(new File([b], 'camera.jpg', { type: 'image/jpeg' })), 'image/jpeg', .85);
  $('closeCamera').click();
};
