const $ = (selector) => document.querySelector(selector);
const video = $('#video');
const emptyPlayer = $('#emptyPlayer');
const nowThumb = $('#nowThumb');
const nowTitle = $('#nowTitle');
const nowMeta = $('#nowMeta');
const statusEl = $('#status');
const resultsEl = $('#results');
const moreBtn = $('#moreBtn');
const queueList = $('#queueList');
const queueCount = $('#queueCount');
const playlistsEl = $('#playlists');
const historyList = $('#historyList');
const qualityEl = $('#quality');

const STORE_KEY = 'yt-pocket-state-v1';
const DEFAULT_STATE = {
  playlists: [],
  history: [],
  queue: [],
  quality: 'audio',
  repeat: 'off',
  lastSearch: '',
  lastResults: [],
  continuation: '',
  current: null,
  position: 0
};

let state = loadState();
let current = null;
let currentSource = 'single';
let currentPlaylistId = null;
let lastResults = Array.isArray(state.lastResults) ? state.lastResults : [];
let continuation = state.continuation || '';
let searchRequest = 0;
let playerRequest = 0;
let loadedVideoId = '';

function loadState() {
  try {
    return { ...DEFAULT_STATE, ...JSON.parse(localStorage.getItem(STORE_KEY) || '{}') };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      playlists: state.playlists,
      history: state.history.slice(0, 100),
      queue: state.queue,
      quality: state.quality,
      repeat: state.repeat,
      lastSearch: state.lastSearch || '',
      lastResults,
      continuation,
      current: state.current || null,
      position: state.position || 0
    }));
  } catch {
    // Playback should continue even if browser storage is full or unavailable.
  }
}

function setStatus(message = '', isError = false) {
  statusEl.textContent = message;
  statusEl.style.color = isError ? 'var(--danger)' : '';
  if (message) clearTimeout(setStatus.timer);
  if (message) setStatus.timer = setTimeout(() => { statusEl.textContent = ''; }, isError ? 7000 : 4200);
}

function uid() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeVideo(item) {
  return {
    id: item.id,
    title: item.title || 'Untitled video',
    channel: item.channel || item.author || '',
    duration: item.duration || '',
    thumbnail: item.thumbnail || `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`
  };
}

function validVideoId(id) {
  return /^[a-zA-Z0-9_-]{11}$/.test(id || '');
}

function videoIdFromInput(value) {
  const input = value.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(input)) return input;
  try {
    const url = new URL(input);
    if (url.hostname === 'youtu.be') {
      const id = url.pathname.slice(1).split('/')[0];
      if (validVideoId(id)) return id;
    }
    const host = url.hostname.toLowerCase();
    const youtubeHost = host === 'youtube.com' || host.endsWith('.youtube.com');
    if (!youtubeHost) return null;
    const watchId = url.searchParams.get('v');
    if (validVideoId(watchId)) return watchId;
    const match = url.pathname.match(/\/(shorts|embed|live)\/([a-zA-Z0-9_-]{11})/);
    if (match) return match[2];
  } catch {}
  return null;
}

async function api(path) {
  const response = await fetch(path);
  const type = response.headers.get('content-type') || '';
  const data = type.includes('application/json') ? await response.json().catch(() => ({})) : {};
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  if (!type.includes('application/json')) throw new Error('The server returned an unexpected non-JSON response');
  return data;
}

function itemCard(item, actions = {}) {
  const card = document.createElement('article');
  card.className = 'card';
  const duration = item.duration ? `<span class="duration">${escapeHtml(item.duration)}</span>` : '';
  card.innerHTML = `
    <button class="thumb-button" type="button" aria-label="Play ${escapeHtml(item.title)}">
      <img loading="lazy" src="${escapeAttr(item.thumbnail)}" alt="">
      ${duration}
    </button>
    <div class="card-body">
      <div class="video-title">${escapeHtml(item.title)}</div>
      <div class="meta">${escapeHtml(item.channel || '')}${item.views ? ` · ${escapeHtml(item.views)}` : ''}${item.published ? ` · ${escapeHtml(item.published)}` : ''}</div>
      <div class="row-actions"></div>
    </div>`;
  const playAction = () => actions.onPlay ? actions.onPlay(item) : play(item, actions.playContext);
  card.querySelector('.thumb-button').addEventListener('click', playAction);
  const row = card.querySelector('.row-actions');
  addButton(row, 'Play', playAction, 'primary');
  if (actions.queue !== false) addButton(row, 'Queue', () => addToQueue(item));
  if (actions.playlist !== false) addButton(row, 'Add', () => choosePlaylistAndAdd(item));
  if (actions.remove) addButton(row, 'Remove', actions.remove);
  if (actions.extra) actions.extra(row, item);
  return card;
}

function addButton(parent, label, handler, className = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  if (className) button.className = className;
  button.addEventListener('click', handler);
  parent.append(button);
  return button;
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function escapeAttr(value = '') { return escapeHtml(value).replace(/'/g, '&#39;'); }

async function search(query, append = false) {
  const request = ++searchRequest;
  if (!append) {
    resultsEl.innerHTML = '<div class="empty-state">Searching…</div>';
    lastResults = [];
    continuation = '';
    moreBtn.classList.add('hidden');
  }
  try {
    const data = await api(`/api/search?q=${encodeURIComponent(query)}${append && continuation ? `&page=${encodeURIComponent(continuation)}` : ''}`);
    if (request !== searchRequest) return;
    continuation = data.continuation || '';
    const videos = (data.videos || []).map(normalizeVideo);
    lastResults = append ? [...lastResults, ...videos] : videos;
    state.lastSearch = query;
    save();
    renderResults();
    moreBtn.classList.toggle('hidden', !continuation || !lastResults.length);
    if (!lastResults.length) resultsEl.innerHTML = '<div class="empty-state">No videos found.</div>';
    if (!append && matchMedia('(max-width: 680px)').matches) setTimeout(() => resultsEl.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
  } catch (error) {
    if (request !== searchRequest) return;
    resultsEl.innerHTML = `<div class="empty-state">Search failed: ${escapeHtml(error.message)}</div>`;
  }
}

function renderResults() {
  resultsEl.innerHTML = '';
  const fragment = document.createDocumentFragment();
  lastResults.forEach((item, index) => {
    fragment.append(itemCard(item, {
      playContext: { type: 'search', index },
      extra(row) {
        addButton(row, 'Play results', () => playList(lastResults.slice(index), item), 'quiet');
      }
    }));
  });
  resultsEl.append(fragment);
}

function playList(items, first = null, playlistId = null) {
  const normalized = items.map(normalizeVideo).filter((item) => item.id);
  if (!normalized.length) return;
  state.queue = normalized.filter((item) => item.id !== (first || normalized[0]).id);
  currentPlaylistId = playlistId;
  currentSource = playlistId ? 'playlist' : 'list';
  save();
  renderQueue();
  play(first || normalized[0], { type: 'queue' });
}

async function play(item, context = { type: 'single' }) {
  if (!validVideoId(item?.id)) {
    setStatus('That does not look like a valid YouTube video link.', true);
    return;
  }
  const normalized = normalizeVideo(item);
  if (current && current.id === loadedVideoId && Number.isFinite(video.currentTime)) {
    sessionStorage.setItem(`resume-${current.id}`, String(video.currentTime));
    if (state.current?.id === current.id) state.position = video.currentTime;
  }
  loadedVideoId = '';
  video.pause();
  current = normalized;
  const playbackId = normalized.id;
  if (context?.type === 'playlist-item') {
    currentSource = 'playlist';
    currentPlaylistId = context.playlistId;
    const playlist = findPlaylist(context.playlistId);
    if (playlist) {
      const index = playlist.items.findIndex((entry) => entry.id === item.id);
      state.queue = playlist.items.slice(index + 1).map(normalizeVideo);
      save();
      renderQueue();
    }
  } else if (context?.type !== 'queue') {
    currentSource = 'single';
    currentPlaylistId = null;
  }
  document.querySelector('.player-card').classList.add('is-playing');
  renderNow(normalized, 'Loading stream…');
  const request = ++playerRequest;
  try {
    const data = await api(`/api/player/${encodeURIComponent(normalized.id)}?mode=${encodeURIComponent(state.quality)}`);
    if (request !== playerRequest) return;
    current = { ...normalized, title: data.title || normalized.title, channel: data.author || normalized.channel, thumbnail: data.thumbnail || normalized.thumbnail };
    video.src = data.source;
    video.poster = current.thumbnail;
    video.style.backgroundImage = state.quality === 'audio' ? `linear-gradient(rgba(0,0,0,.35), rgba(0,0,0,.35)), url("${current.thumbnail}")` : '';
    video.style.backgroundSize = 'cover';
    video.style.backgroundPosition = 'center';
    video.load();
    const resumeAt = Number(sessionStorage.getItem(`resume-${playbackId}`) || (state.current?.id === playbackId ? state.position || 0 : 0));
    video.addEventListener('loadedmetadata', function once() {
      video.removeEventListener('loadedmetadata', once);
      if (request !== playerRequest || current?.id !== playbackId) return;
      loadedVideoId = playbackId;
      if (resumeAt > 4 && resumeAt < video.duration - 12) video.currentTime = resumeAt;
      video.play().catch(() => setStatus('Tap the video to start playback.'));
    });
    const continuingSavedVideo = state.current?.id === current.id;
    state.current = current;
    if (!continuingSavedVideo) state.position = 0;
    save();
    renderResume();
    renderNow(current, data.selected);
    addHistory(current);
    updateMediaSession(current);
    emptyPlayer.classList.add('hidden');
  } catch (error) {
    renderNow(normalized, 'Could not load');
    setStatus(error.message, true);
  }
}

function renderNow(item, detail = '') {
  nowTitle.textContent = item.title;
  nowMeta.textContent = [item.channel, detail].filter(Boolean).join(' · ');
  nowThumb.src = item.thumbnail;
  nowThumb.hidden = false;
  document.title = `${item.title} · YT Pocket`;
}

function updateMediaSession(item) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: item.title,
    artist: item.channel,
    album: 'YT Pocket',
    artwork: [
      { src: item.thumbnail, sizes: '480x360', type: 'image/jpeg' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' }
    ]
  });
  navigator.mediaSession.setActionHandler('previoustrack', previous);
  navigator.mediaSession.setActionHandler('nexttrack', next);
}

function addHistory(item) {
  state.history = [normalizeVideo(item), ...state.history.filter((entry) => entry.id !== item.id)].slice(0, 100);
  save();
  renderHistory();
}

function addToQueue(item, force = false) {
  const normalized = normalizeVideo(item);
  const duplicate = !force && (state.queue.some((entry) => entry.id === normalized.id) || current?.id === normalized.id);
  if (!duplicate) state.queue.push(normalized);
  save();
  renderQueue();
  setStatus(duplicate ? `“${normalized.title}” is already queued or playing.` : `Queued “${normalized.title}”.`);
  if (!current && !duplicate) next();
  return !duplicate;
}

function next() {
  const upcoming = state.queue.shift();
  if (upcoming) {
    save();
    renderQueue();
    play(upcoming, { type: 'queue' });
    return;
  }
  if (currentSource === 'playlist' && currentPlaylistId) {
    const playlist = findPlaylist(currentPlaylistId);
    if (playlist?.items.length && state.repeat !== 'off') {
      playList(playlist.items, playlist.items[0], playlist.id);
      return;
    }
  }
  save();
  renderQueue();
}

function previous() {
  const index = state.history.findIndex((entry) => entry.id === current?.id);
  const previousItem = state.history[index + 1];
  if (previousItem) play(previousItem, { type: 'history' });
  else setStatus('No previous item in history.');
}

function renderQueue() {
  queueCount.textContent = state.queue.length;
  queueList.innerHTML = '';
  if (!state.queue.length) {
    queueList.innerHTML = '<div class="empty-state">Queue is empty.</div>';
    return;
  }
  state.queue.forEach((item, index) => {
    queueList.append(itemCard(item, {
      playlist: false,
      queue: false,
      playContext: { type: 'queue-manual' },
      onPlay(entry) {
        state.queue.splice(index, 1);
        save();
        renderQueue();
        play(entry, { type: 'queue' });
      },
      remove() {
        state.queue.splice(index, 1);
        save();
        renderQueue();
      },
      extra(row) {
        addButton(row, 'Top', () => {
          state.queue.unshift(...state.queue.splice(index, 1));
          save();
          renderQueue();
        });
      }
    }));
  });
}


function closeModal() {
  const root = $('#modalRoot');
  root.classList.remove('open');
  root.innerHTML = '';
}

function openModal(title, render) {
  const root = $('#modalRoot');
  root.innerHTML = '';
  const sheet = document.createElement('section');
  sheet.className = 'modal-sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.setAttribute('aria-label', title);
  sheet.innerHTML = `<div class="modal-head"><h3>${escapeHtml(title)}</h3><button class="modal-close" type="button" aria-label="Close">×</button></div><div class="modal-body"></div>`;
  root.append(sheet);
  root.classList.add('open');
  const close = () => closeModal();
  sheet.querySelector('.modal-close').addEventListener('click', close);
  root.addEventListener('click', (event) => { if (event.target === root) close(); }, { once: true });
  render(sheet.querySelector('.modal-body'), close);
  const input = sheet.querySelector('input');
  if (input) setTimeout(() => input.focus(), 30);
}

function textInput(placeholder, value = '') {
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = placeholder;
  input.value = value;
  input.maxLength = 80;
  return input;
}

function openNewPlaylistModal(afterCreate = null) {
  openModal('New playlist', (body, close) => {
    const input = textInput('Playlist name', 'Favorites');
    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const create = addButton(actions, 'Create', () => {
      const playlist = createPlaylist(input.value);
      if (!playlist) {
        input.focus();
        return;
      }
      close();
      if (afterCreate) afterCreate(playlist);
    }, 'primary');
    addButton(actions, 'Cancel', close);
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') create.click(); });
    body.append(input, actions);
  });
}

function openRenamePlaylistModal(playlist) {
  openModal('Rename playlist', (body, close) => {
    const input = textInput('Playlist name', playlist.name);
    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const saveButton = addButton(actions, 'Save', () => {
      if (!input.value.trim()) {
        input.focus();
        return;
      }
      playlist.name = input.value.trim().slice(0, 80);
      save();
      renderPlaylists();
      close();
    }, 'primary');
    addButton(actions, 'Cancel', close);
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') saveButton.click(); });
    body.append(input, actions);
  });
}

function confirmDeletePlaylist(playlist) {
  openModal('Delete playlist?', (body, close) => {
    const copy = document.createElement('p');
    copy.className = 'hint';
    copy.textContent = `“${playlist.name}” and its ${playlist.items.length} saved video${playlist.items.length === 1 ? '' : 's'} will be removed from this device.`;
    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    addButton(actions, 'Delete', () => {
      state.playlists = state.playlists.filter((entry) => entry.id !== playlist.id);
      save();
      renderPlaylists();
      close();
    }, 'danger');
    addButton(actions, 'Cancel', close);
    body.append(copy, actions);
  });
}

function findPlaylist(id) {
  return state.playlists.find((playlist) => playlist.id === id);
}

function createPlaylist(name) {
  const title = (name || '').trim();
  if (!title) return null;
  const playlist = { id: uid(), name: title.slice(0, 80), createdAt: Date.now(), items: [] };
  state.playlists.unshift(playlist);
  save();
  renderPlaylists();
  return playlist;
}

function choosePlaylistAndAdd(item) {
  openModal('Add to playlist', (body, close) => {
    const picker = document.createElement('div');
    picker.className = 'playlist-picker';
    if (!state.playlists.length) {
      const empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = 'No playlists yet. Create one below, then this video will be saved into it.';
      picker.append(empty);
    }
    for (const playlist of state.playlists) {
      const choice = document.createElement('button');
      choice.type = 'button';
      choice.className = 'playlist-choice';
      choice.innerHTML = `<span>${escapeHtml(playlist.name)}</span><small>${playlist.items.length} video${playlist.items.length === 1 ? '' : 's'}</small>`;
      choice.addEventListener('click', () => {
        addToPlaylist(playlist.id, item);
        close();
      });
      picker.append(choice);
    }
    const divider = document.createElement('p');
    divider.className = 'hint';
    divider.textContent = 'Or create a new playlist';
    const input = textInput('New playlist name', 'Favorites');
    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const create = addButton(actions, 'Create and add', () => {
      const playlist = createPlaylist(input.value);
      if (!playlist) {
        input.focus();
        return;
      }
      addToPlaylist(playlist.id, item);
      close();
    }, 'primary');
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') create.click(); });
    body.append(picker, divider, input, actions);
  });
}

function addToPlaylist(id, item) {
  const playlist = findPlaylist(id);
  if (!playlist) return;
  const normalized = normalizeVideo(item);
  const duplicate = playlist.items.some((entry) => entry.id === normalized.id);
  if (!duplicate) playlist.items.push(normalized);
  save();
  renderPlaylists();
  setStatus(duplicate ? `Already in “${playlist.name}”.` : `Saved to “${playlist.name}”.`);
}

function renderPlaylists() {
  playlistsEl.innerHTML = '';
  if (!state.playlists.length) {
    playlistsEl.innerHTML = '<div class="empty-state">No playlists yet. They will be stored locally on this device.</div>';
    return;
  }
  for (const playlist of state.playlists) {
    const details = document.createElement('details');
    details.className = 'playlist';
    details.open = state.playlists.length === 1;
    const count = `${playlist.items.length} video${playlist.items.length === 1 ? '' : 's'}`;
    details.innerHTML = `<summary><span>${escapeHtml(playlist.name)}</span><span class="playlist-count">${count}</span></summary>`;
    const actions = document.createElement('div');
    actions.className = 'playlist-actions';
    const playAllButton = addButton(actions, 'Play all', () => playlist.items.length && playList(playlist.items, playlist.items[0], playlist.id), 'primary');
    const shuffleButton = addButton(actions, 'Shuffle', () => playlist.items.length && playList(shuffle(playlist.items), null, playlist.id));
    playAllButton.disabled = !playlist.items.length;
    shuffleButton.disabled = !playlist.items.length;
    addButton(actions, 'Rename', () => openRenamePlaylistModal(playlist));
    addButton(actions, 'Delete', () => confirmDeletePlaylist(playlist), 'danger');
    details.append(actions);

    const items = document.createElement('div');
    items.className = 'playlist-items';
    playlist.items.forEach((item, index) => {
      const row = document.createElement('div');
      row.className = 'playlist-item';
      row.innerHTML = `
        <img loading="lazy" src="${escapeAttr(item.thumbnail)}" alt="">
        <div><div class="video-title">${escapeHtml(item.title)}</div><div class="meta">${escapeHtml(item.channel || '')}${item.duration ? ` · ${escapeHtml(item.duration)}` : ''}</div></div>
        <div class="row-actions"></div>`;
      row.querySelector('img').addEventListener('click', () => play(item, { type: 'playlist-item', playlistId: playlist.id }));
      row.querySelector('.video-title').addEventListener('click', () => play(item, { type: 'playlist-item', playlistId: playlist.id }));
      const rowActions = row.querySelector('.row-actions');
      const upButton = addButton(rowActions, '↑', () => {
        if (index > 0) {
          [playlist.items[index - 1], playlist.items[index]] = [playlist.items[index], playlist.items[index - 1]];
          save();
          renderPlaylists();
        }
      });
      upButton.setAttribute('aria-label', `Move ${item.title} up`);
      upButton.disabled = index === 0;
      const downButton = addButton(rowActions, '↓', () => {
        if (index < playlist.items.length - 1) {
          [playlist.items[index + 1], playlist.items[index]] = [playlist.items[index], playlist.items[index + 1]];
          save();
          renderPlaylists();
        }
      });
      downButton.setAttribute('aria-label', `Move ${item.title} down`);
      downButton.disabled = index === playlist.items.length - 1;
      const removeButton = addButton(rowActions, '×', () => {
        playlist.items.splice(index, 1);
        save();
        renderPlaylists();
      });
      removeButton.setAttribute('aria-label', `Remove ${item.title} from playlist`);
      items.append(row);
    });
    if (!playlist.items.length) items.innerHTML = '<div class="empty-state">This playlist is empty.</div>';
    details.append(items);
    playlistsEl.append(details);
  }
}

function shuffle(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function renderHistory() {
  historyList.innerHTML = '';
  if (!state.history.length) {
    historyList.innerHTML = '<div class="empty-state">History is empty.</div>';
    return;
  }
  state.history.forEach((item) => {
    historyList.append(itemCard(item, {
      remove() {
        state.history = state.history.filter((entry) => entry.id !== item.id);
        save();
        renderHistory();
      }
    }));
  });
}

function exportBackup() {
  const payload = JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), playlists: state.playlists }, null, 2);
  $('#backupText').value = payload;
  const blob = new Blob([payload], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'yt-pocket-playlists.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function importBackup(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.playlists)) throw new Error('Backup does not contain playlists');
    const imported = data.playlists
      .filter((playlist) => playlist?.name && Array.isArray(playlist.items))
      .map((playlist) => ({
        id: playlist.id || uid(),
        name: String(playlist.name).slice(0, 80),
        createdAt: playlist.createdAt || Date.now(),
        items: playlist.items.filter((item) => item?.id).map(normalizeVideo)
      }));
    state.playlists = [...imported, ...state.playlists.filter((local) => !imported.some((entry) => entry.id === local.id))];
    save();
    renderPlaylists();
    setStatus(`Imported ${imported.length} playlist${imported.length === 1 ? '' : 's'}.`);
  } catch (error) {
    setStatus(`Import failed: ${error.message}`, true);
  }
}

$('#searchForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const value = $('#searchInput').value.trim();
  if (!value) return;
  const id = videoIdFromInput(value);
  document.querySelector('[data-tab="search"]').click();
  const youtubeLink = /^https?:\/\/([^/]*\.)?(youtube\.com|youtu\.be)(\/|$)/i.test(value);
  if (id) {
    play({ id, title: 'Opening video…', thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` });
  } else if (youtubeLink) {
    setStatus('That YouTube link does not contain a valid video ID.', true);
  } else {
    state.lastSearch = value;
    search(value);
  }
});

moreBtn.addEventListener('click', () => search(state.lastSearch, true));
$('#newPlaylistBtn').addEventListener('click', () => openNewPlaylistModal());
$('#clearQueueBtn').addEventListener('click', () => { state.queue = []; save(); renderQueue(); });
$('#clearHistoryBtn').addEventListener('click', () => { state.history = []; save(); renderHistory(); });
$('#exportBtn').addEventListener('click', exportBackup);
$('#importInput').addEventListener('change', (event) => importBackup(event.target.files[0]));
$('#nextBtn').addEventListener('click', next);
$('#prevBtn').addEventListener('click', previous);
$('#pipBtn').addEventListener('click', async () => {
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else await video.requestPictureInPicture();
  } catch {
    setStatus('Picture in picture is not available for this video yet.', true);
  }
});
$('#addCurrentBtn').addEventListener('click', () => current ? choosePlaylistAndAdd(current) : setStatus('Play something first.'));
$('#queueCurrentBtn').addEventListener('click', () => current ? addToQueue(current, true) : setStatus('Play something first.'));
$('#resumeBtn').addEventListener('click', () => {
  if (!state.current) {
    setStatus('No saved playback to resume.');
    return;
  }
  const existing = Number(sessionStorage.getItem(`resume-${state.current.id}`) || 0);
  sessionStorage.setItem(`resume-${state.current.id}`, String(Math.max(existing, state.position || 0)));
  play(state.current, { type: 'resume' });
});
$('#repeatBtn').addEventListener('click', () => {
  state.repeat = state.repeat === 'off' ? 'list' : 'off';
  save();
  renderRepeat();
});
qualityEl.addEventListener('change', () => {
  state.quality = qualityEl.value;
  save();
  if (current) {
    sessionStorage.setItem(`resume-${current.id}`, String(video.currentTime || 0));
    state.position = video.currentTime || 0;
    save();
    play(current, { type: 'queue' });
  }
});

video.addEventListener('ended', next);
let lastPositionWrite = 0;
video.addEventListener('timeupdate', () => {
  if (!current || current.id !== loadedVideoId || !Number.isFinite(video.currentTime)) return;
  sessionStorage.setItem(`resume-${current.id}`, String(video.currentTime));
  if (Math.abs(video.currentTime - lastPositionWrite) >= 5) {
    lastPositionWrite = video.currentTime;
    state.position = video.currentTime;
    save();
  }
});
video.addEventListener('error', () => {
  if (current) setStatus('Playback failed. Try Low data or Audio only, or test another video.', true);
});

for (const button of document.querySelectorAll('.tabs button')) {
  button.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((entry) => entry.classList.toggle('active', entry === button));
    document.querySelectorAll('.tab-panel').forEach((panel) => panel.classList.toggle('active', panel.id === `tab-${button.dataset.tab}`));
  });
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && $('#modalRoot').classList.contains('open')) closeModal();
});

if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

function renderRepeat() {
  $('#repeatBtn').textContent = state.repeat === 'list' ? 'Repeat: list' : 'Repeat: off';
}

function renderResume() {
  $('#resumeBtn').disabled = !state.current;
}

qualityEl.value = ['audio', 'low', 'auto'].includes(state.quality) ? state.quality : 'audio';
state.quality = qualityEl.value;
if (state.lastSearch) $('#searchInput').value = state.lastSearch;
if (lastResults.length) {
  renderResults();
  moreBtn.classList.toggle('hidden', !continuation);
}
if (state.current) {
  const minutes = Math.floor((state.position || 0) / 60);
  const seconds = Math.floor((state.position || 0) % 60).toString().padStart(2, '0');
  renderNow(state.current, `Saved at ${minutes}:${seconds} · tap Resume last`);
}
renderRepeat();
renderResume();
renderQueue();
renderPlaylists();
renderHistory();
