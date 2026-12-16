// Blockreel Studio front end (no build step, no dependencies).
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const api = async (path, body) => {
  const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
};
const toast = (t, ms = 2600) => { const e = $('#toast'); e.textContent = t; e.hidden = false; clearTimeout(e._t); e._t = setTimeout(() => e.hidden = true, ms); };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const S = { style: 'blocktown', format: '9:16', seconds: 45, pid: null, data: null, status: null, shot: null, poll: null, lastBuild: 0 };
const VOCAB = {
  mood: ['day', 'morning', 'golden', 'tense', 'night', 'gloomy'],
  camera: ['establish', 'wide', 'medium', 'two', 'close', 'extreme', 'low', 'high', 'feet', 'over', 'pov'],
  move: ['static', 'push', 'pull', 'orbit', 'pan', 'crane', 'drop', 'zoom', 'snap', 'shake'],
  set: ['street', 'plaza', 'park', 'room'],
};

function show(view) {
  $$('.view').forEach(v => v.hidden = v.id !== 'v-' + view);
  $$('.nav').forEach(n => n.classList.toggle('on', n.dataset.view === (view === 'build' || view === 'edit' ? 'new' : view)));
  if (view === 'projects') loadProjects();
  if (view === 'settings') loadSettings();
}
function step(name) {
  $$('#steps .pill').forEach(p => p.classList.toggle('on', p.dataset.step === name));
  $$('.step').forEach(s => s.hidden = s.id !== 's-' + name);
}

// ------------------------------------------------------------------ status
async function loadStatus() {
  try {
    S.status = await api('/api/status');
    const b = $('#badge'); b.classList.toggle('on', S.status.llm !== 'offline'); b.classList.toggle('off', S.status.llm === 'offline');
    $('#badgeText').textContent = S.status.label + (S.status.models ? '' : ' · voices missing');
    renderStyles();
  } catch (e) { $('#badgeText').textContent = 'Studio offline'; }
}
function renderStyles() {
  const g = $('#styleGrid'); g.innerHTML = '';
  for (const [id, st] of Object.entries(S.status.styles)) {
    const c = document.createElement('button');
    c.className = 'styleCard' + (S.style === id ? ' on' : '');
    c.innerHTML = `<img src="/static/img/style-${id}.jpg" alt=""><b>${esc(st.name)}</b><span>${esc(st.desc)}</span>`;
    c.onclick = () => { S.style = id; renderStyles(); step('details'); };
    g.appendChild(c);
  }
}
function chips(el, values, cur, label, on) {
  el.innerHTML = '';
  for (const v of values) {
    const c = document.createElement('button'); c.className = 'chip' + (v === cur ? ' on' : ''); c.textContent = label(v);
    c.onclick = () => { on(v); chips(el, values, v, label, on); }; el.appendChild(c);
  }
}

// ------------------------------------------------------------------ script
async function writeScript() {
  const idea = $('#idea').value.trim();
  if (!idea) { $('#idea').focus(); return toast('Give it one idea first.'); }
  $('#writeBtn').disabled = true; $('#writeMsg').textContent = 'Claude is writing the script…';
  try {
    const { pid } = await api('/api/projects', { idea, seconds: S.seconds, style: S.style, format: S.format, notes: $('#notes').value });
    S.pid = pid; location.hash = pid;
    await waitJob();
    await refresh();
    fillScript(); step('script');
  } catch (e) { toast(e.message); }
  $('#writeBtn').disabled = false; $('#writeMsg').textContent = '';
}
function fillScript() {
  const d = S.data; if (!d || !d.story) return;
  $('#script').value = d.script || '';
  $('#writerLabel').textContent = (d.info && d.info.writer) ? (d.info.writer.startsWith('Claude') ? 'Claude wrote this' : d.info.writer) : '';
  $('#narrator').value = d.story.narrator || 'am_michael';
  $('#newTitle').textContent = d.story.title || 'New video';
}
async function useScript() {
  try {
    await api(`/api/projects/${S.pid}/script`, { text: $('#script').value, narrator: $('#narrator').value });
    await api(`/api/projects/${S.pid}/build`, { quality: $('#draftChk').checked ? 'draft' : 'final' });
    S.lastBuild = Date.now();
    show('build'); renderBuild(null); startPoll();
  } catch (e) { toast(e.message); }
}
async function rewrite() {
  $('#rewriteBtn').disabled = true; $('#writerLabel').textContent = 'Rewriting…';
  try { await api(`/api/projects/${S.pid}/write`, {}); await waitJob(); await refresh(); fillScript(); } catch (e) { toast(e.message); }
  $('#rewriteBtn').disabled = false;
}
async function waitJob() {
  for (let i = 0; i < 600; i++) {
    await new Promise(r => setTimeout(r, 1000));
    const d = await api(`/api/projects/${S.pid}`);
    if (!d.job) { S.data = d; if (d.job_state && d.job_state.ok === false) throw new Error(d.job_state.error); return d; }
  }
}
async function refresh() { S.data = await api(`/api/projects/${S.pid}`); return S.data; }

// ------------------------------------------------------------------ build
function renderBuild(pr) {
  const ul = $('#buildSteps');
  const steps = (pr && pr.steps) || ['Script', 'Characters & voices', 'Scenes in code', 'Captions', 'Sound', 'Timeline'].map(n => ({ name: n, status: 'todo', p: 0 }));
  ul.innerHTML = steps.map(s => `<li class="${s.status}"><span class="ic"></span>${esc(s.name)}${s.status === 'active' && s.p > 0 && s.p < 1 ? `<span class="pct">${Math.round(s.p * 100)}%</span>` : ''}</li>`).join('');
  const w = { 'Script': 3, 'Characters & voices': 10, 'Scenes in code': 72, 'Captions': 1, 'Sound': 8, 'Timeline': 6 };
  let tot = 0; for (const s of steps) tot += (w[s.name] || 0) * (s.status === 'done' ? 1 : s.status === 'active' ? s.p : 0);
  $('#buildBar').style.width = Math.min(100, tot) + '%';
  const note = steps.find(s => s.note);
  $('#buildNote').textContent = pr && pr.status === 'error' ? 'Build failed: ' + pr.error : note ? 'Note: ' + note.note : '';
  const img = $('#buildPreview');
  const want = `/static/img/style-${(S.data && S.data.story && S.data.story.style) || S.style}.jpg`;
  if (!img.src.endsWith(want)) img.src = want;
}
function startPoll() {
  clearInterval(S.poll);
  S.poll = setInterval(async () => {
    try {
      const d = await refresh();
      if ($('#v-build').hidden === false) renderBuild(d.progress);
      if ($('#v-edit').hidden === false) markBusy(!!d.job);
      if (!d.job) {
        clearInterval(S.poll);
        if (d.job_state && d.job_state.ok === false) { toast(d.job_state.error, 6000); renderBuild(d.progress); }
        if (d.has_video) openEditor(true);
      }
    } catch (e) { /* keep polling */ }
  }, 1000);
}

// ------------------------------------------------------------------ editor
function openEditor(reload) {
  const d = S.data; if (!d || !d.has_video) return;
  show('edit');
  const fmt = d.story.format;
  $('.player').className = 'player' + (fmt === '16:9' ? ' wide' : fmt === '1:1' ? ' square' : '');
  const v = $('#video');
  const src = `/p/${S.pid}/final.mp4?v=${(d.meta && d.meta.built) || Date.now()}`;
  if (reload || !v.src.includes(`/p/${S.pid}/`)) { const t = v.currentTime; v.src = src; v.addEventListener('loadedmetadata', () => { if (t) v.currentTime = Math.min(t, v.duration - 0.1); }, { once: true }); }
  const ex = $('#exportBtn'); ex.hidden = false; ex.href = `/api/projects/${S.pid}/export`;
  renderTimeline(); renderChat(); markBusy(!!d.job);
  if (S.shot != null && S.shot < d.story.shots.length) selectShot(S.shot, false);
}
function renderTimeline() {
  const d = S.data, tl = d.timeline; if (!tl) return;
  const v1 = $('#v1'); v1.innerHTML = '';
  tl.shots.forEach((s, i) => {
    const c = document.createElement('div'); c.className = 'clip' + (S.shot === i ? ' on' : '');
    c.style.width = ((s.end - s.start) / tl.total * 100) + '%';
    c.style.backgroundImage = `url(/p/${S.pid}/thumbs/shot_${String(i).padStart(2, '0')}.jpg?v=${(d.meta && d.meta.built) || 0})`;
    c.title = s.say; c.innerHTML = `<span>${i + 1}</span>`;
    c.onclick = () => selectShot(S.shot === i ? null : i, true);
    v1.appendChild(c);
  });
  $('#wave').src = `/p/${S.pid}/waveform.png?v=${(d.meta && d.meta.built) || 0}`;
  const r = $('#ruler'); r.innerHTML = '';
  const stepS = tl.total > 50 ? 10 : 5;
  for (let t = 0; t <= tl.total; t += stepS) r.insertAdjacentHTML('beforeend', `<span style="left:${t / tl.total * 100}%">${t}s</span>`);
}
function selectShot(i, seek) {
  S.shot = i;
  $('#shotTarget').textContent = i == null ? 'Whole video' : `Shot ${i + 1}`;
  $$('#v1 .clip').forEach((c, k) => c.classList.toggle('on', k === i));
  const ins = $('#inspector'); ins.hidden = i == null;
  if (i != null) {
    const sp = S.data.story.shots[i];
    $('#insSay').value = sp.say;
    for (const [k, sel] of [['mood', '#insMood'], ['camera', '#insCam'], ['move', '#insMove'], ['set', '#insSet']]) {
      $(sel).innerHTML = VOCAB[k].map(o => `<option ${o === sp[k] ? 'selected' : ''}>${o}</option>`).join('');
    }
    if (seek) { const s = S.data.timeline.shots[i]; $('#video').currentTime = s.start + 0.05; }
  }
}
function renderChat() {
  const log = $('#chatLog'); const chat = S.data.chat || [];
  const hello = `<div class="msg claude"><b>Claude</b><br>Your video is ready. Pick a shot on the timeline and tell me what to change, like “make it night”, “closer on her face” or “say ‘Nobody noticed.’”.</div>`;
  log.innerHTML = hello + chat.map(m => `<div class="msg ${m.role}">${m.role === 'claude' ? '<b>Claude</b><br>' : ''}${m.shot != null && m.role === 'you' ? `<span class="tag">Shot ${Number(m.shot) + 1}</span> ` : ''}${esc(m.text)}</div>`).join('');
  log.scrollTop = log.scrollHeight;
}
function markBusy(busy) {
  $('#askBtn').disabled = busy; $('#insApply').disabled = busy;
  $$('#v1 .clip').forEach((c, k) => c.classList.toggle('busy', busy && (S.busyShot == null || S.busyShot === k)));
  if (busy && !$('#chatLog').querySelector('.sys')) $('#chatLog').insertAdjacentHTML('beforeend', '<div class="msg sys">Claude is changing it…</div>');
  if (!busy) { S.busyShot = undefined; renderChat(); }
}
async function ask(e) {
  e.preventDefault();
  const text = $('#ask').value.trim(); if (!text) return;
  try {
    await api(`/api/projects/${S.pid}/edit`, { shot: S.shot, instruction: text });
    $('#ask').value = ''; S.busyShot = S.shot;
    await refresh(); renderChat(); markBusy(true); startPoll();
  } catch (err) { toast(err.message); }
}
async function applyInspector() {
  const i = S.shot; if (i == null) return;
  const patch = { say: $('#insSay').value, mood: $('#insMood').value, camera: $('#insCam').value, move: $('#insMove').value, set: $('#insSet').value };
  try {
    await api(`/api/projects/${S.pid}/shot`, { i, patch });
    await refresh();
    await api(`/api/projects/${S.pid}/build`, { quality: (S.data.meta && S.data.meta.scale < 1) ? 'draft' : 'final' });
    S.busyShot = null; markBusy(true); startPoll();
  } catch (err) { toast(err.message); }
}
function tick() {
  const v = $('#video'), tl = S.data && S.data.timeline;
  if (tl && !$('#v-edit').hidden) {
    const lane = $('#v1'), box = lane.getBoundingClientRect(), root = $('#timeline').getBoundingClientRect();
    $('#playhead').style.left = (box.left - root.left + (v.currentTime / tl.total) * box.width) + 'px';
  }
  requestAnimationFrame(tick);
}
function seekFromTimeline(e) {
  const tl = S.data && S.data.timeline; if (!tl) return;
  const box = $('#v1').getBoundingClientRect();
  if (e.target.closest('.clip')) return;
  const u = (e.clientX - box.left) / box.width; if (u < 0 || u > 1) return;
  $('#video').currentTime = u * tl.total;
}

// ------------------------------------------------------------------ projects & settings
async function loadProjects() {
  const { projects } = await api('/api/projects');
  const g = $('#projGrid');
  g.innerHTML = projects.length ? '' : '<p class="muted">No videos yet. Start with New video.</p>';
  for (const p of projects) {
    const c = document.createElement('div'); c.className = 'proj';
    c.innerHTML = `${p.thumb ? `<img src="${p.thumb}" alt="">` : '<div class="ph"></div>'}<b>${esc(p.title)}</b><span>${esc(p.logline || '')}</span>`;
    c.onclick = () => openProject(p.pid);
    g.appendChild(c);
  }
}
async function openProject(pid) {
  S.pid = pid; location.hash = pid; S.shot = null;
  const d = await refresh();
  if (d.job) { show(d.job === 'script' ? 'new' : 'build'); startPoll(); return; }
  if (d.has_video) return openEditor(true);
  show('new'); fillScript(); step('script');
}
async function loadSettings() {
  await loadStatus();
  $('#setWriter').innerHTML = `<b>${esc(S.status.label)}</b> (${esc(S.status.llm)})`;
  $('#setModels').innerHTML = S.status.models ? '<b>Ready.</b>' : '<b>Missing.</b> Run <code>python studio.py setup</code>.';
}

// ------------------------------------------------------------------ wire up
$$('.nav').forEach(n => n.onclick = () => { if (n.dataset.view === 'new') { S.pid = null; location.hash = ''; $('#exportBtn').hidden = true; $('#newTitle').textContent = 'New video'; step('style'); } show(n.dataset.view); });
$$('#steps .pill').forEach(p => p.onclick = () => { if (p.dataset.step === 'script' && !(S.data && S.data.story && S.pid)) return toast('Write the script first.'); step(p.dataset.step); });
chips($('#fmtChips'), ['9:16', '1:1', '16:9'], S.format, v => v, v => S.format = v);
chips($('#lenChips'), [30, 45, 60], S.seconds, v => v + ' s', v => S.seconds = v);
$('#writeBtn').onclick = writeScript;
$('#idea').addEventListener('keydown', e => { if (e.key === 'Enter') writeScript(); });
$('#useBtn').onclick = useScript;
$('#rewriteBtn').onclick = rewrite;
$('#askForm').addEventListener('submit', ask);
$('#insApply').onclick = applyInspector;
$('#timeline').addEventListener('click', seekFromTimeline);
loadStatus().then(() => { const pid = location.hash.slice(1); if (pid) openProject(pid).catch(() => { location.hash = ''; }); });
requestAnimationFrame(tick);
