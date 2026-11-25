(() => {
  const $ = (id) => document.getElementById(id);
  const VIEWS = ['view-loading', 'view-login', 'view-gallery'];
  const UNDO_MS = 6000;
  const LOGIN_ERRORS = {
    not_allowed: 'החשבון הזה לא מורשה לנהל את הגלריה. נכנסים עם החשבון של מרקו.',
    invalid: 'הכניסה לא הצליחה. נסו שוב.',
  };

  const list = $('photos');
  let photos = []; // current order, as shown on screen
  let pendingDeletes = []; // [{ photo, index }] still inside the undo window
  let deleteTimer = null;
  let saveTimer = null;
  let saving = false;
  let saveAgain = false;
  let toastTimer = null;
  let undoHandler = null;
  const uploadQueue = [];
  let uploading = false;

  // ---------- views & session ----------

  let currentView = 'view-loading';

  function show(view) {
    currentView = view;
    VIEWS.forEach((id) => { $(id).hidden = id !== view; });
    $('bar-actions').hidden = view !== 'view-gallery';
    updateInstall();
  }

  async function start() {
    const error = new URLSearchParams(location.search).get('error');
    if (error) history.replaceState(null, '', location.pathname);
    const { email, resign } = await (await fetch('/api/me', { credentials: 'same-origin' })).json();
    if (!email) await showLogin(LOGIN_ERRORS[error]);
    else if (resign && !resignPostponed()) await showLogin('', { resign: true });
    else await showGallery();
  }

  // Every 3 months the server asks for a fresh Google sign-in (Google deletes sign-in
  // clients nobody uses for 6 months). Marco can postpone it; it asks again next time
  // the app is opened, and he is never locked out if Google sign-in fails.
  const RESIGN_LATER_KEY = 'resignLater';
  function resignPostponed() {
    try { return sessionStorage.getItem(RESIGN_LATER_KEY) === '1'; } catch { return false; }
  }
  $('login-later').addEventListener('click', () => {
    try { sessionStorage.setItem(RESIGN_LATER_KEY, '1'); } catch { /* asks again on reload */ }
    showGallery();
  });

  async function showLogin(message, { resign = false } = {}) {
    show('view-login');
    showLoginError(message);
    $('login-note').hidden = !resign;
    $('login-later').hidden = !resign;
    if ($('gsi-button').childElementCount) return;

    let clientId = '';
    try {
      clientId = (await (await fetch('/api/config')).json()).googleClientId;
    } catch { /* handled below */ }
    if (!clientId || clientId.startsWith('REPLACE')) {
      showLoginError('הכניסה עם Google עדיין לא הוגדרה באתר (GOOGLE_CLIENT_ID).');
      return;
    }
    try {
      await loadGoogle();
    } catch {
      showLoginError('לא הצלחנו לטעון את הכניסה של Google. בדקו את החיבור לאינטרנט ונסו שוב.');
      return;
    }
    // Redirect mode: Google posts the result to /api/login/google, which sets the
    // session cookie and sends the browser back here. Works in home-screen apps too.
    google.accounts.id.initialize({
      client_id: clientId,
      ux_mode: 'redirect',
      login_uri: `${location.origin}/api/login/google`,
    });
    google.accounts.id.renderButton($('gsi-button'), {
      theme: 'filled_black', size: 'large', shape: 'pill', text: 'signin_with', locale: 'he', width: 280,
    });
  }

  function showLoginError(message) {
    $('login-error').hidden = !message;
    $('login-error').textContent = message || '';
  }

  function loadGoogle() {
    if (window.google?.accounts?.id) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
  }

  async function showGallery() {
    show('view-gallery');
    try {
      photos = (await api('GET', '/api/gallery')).photos;
      render();
    } catch (error) {
      if (error.message !== 'unauthorized') setSaveState('err', 'לא הצלחנו לטעון את התמונות. רעננו את הדף.');
    }
  }

  $('logout').addEventListener('click', async () => {
    flushDeletes();
    await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' });
    await showLogin();
  });

  async function api(method, path, body) {
    const response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.status === 401) {
      showLogin('צריך להתחבר מחדש.');
      throw new Error('unauthorized');
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  // ---------- list rendering ----------

  function render() {
    list.replaceChildren(...photos.map(rowFor));
    refresh();
  }

  function rowFor(photo) {
    const row = $('photo-row').content.firstElementChild.cloneNode(true);
    row.dataset.id = photo.id;
    row.querySelector('img').src = `/photos/${photo.id}/thumb`;
    return row;
  }

  function refresh() {
    const rows = [...list.children];
    rows.forEach((row, i) => {
      row.querySelector('.pos').textContent = String(i + 1);
      row.querySelector('img').alt = `תמונה ${i + 1}`;
      row.querySelector('.up').disabled = i === 0;
      row.querySelector('.down').disabled = i === rows.length - 1;
    });
    $('count').textContent = rows.length ? `(${rows.length})` : '';
    $('empty').hidden = rows.length > 0;
    $('hint').hidden = rows.length < 2;
  }

  function syncFromDom() {
    const byId = new Map(photos.map((photo) => [photo.id, photo]));
    photos = [...list.children].map((row) => byId.get(row.dataset.id));
    refresh();
  }

  function flash(row) {
    row.classList.remove('moved');
    void row.offsetWidth;
    row.classList.add('moved');
  }

  // ---------- reorder ----------

  list.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    const row = button.closest('.photo');
    if (button.classList.contains('up')) move(row, -1);
    else if (button.classList.contains('down')) move(row, 1);
    else if (button.classList.contains('del')) remove(row);
  });

  function move(row, direction) {
    const sibling = direction < 0 ? row.previousElementSibling : row.nextElementSibling;
    if (!sibling) return;
    if (direction < 0) list.insertBefore(row, sibling);
    else list.insertBefore(sibling, row);
    syncFromDom();
    flash(row);
    // Keep focus on the arrow that was pressed (or its partner once it hits the end).
    const pressed = row.querySelector(direction < 0 ? '.up' : '.down');
    (pressed.disabled ? row.querySelector(direction < 0 ? '.down' : '.up') : pressed).focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    scheduleSave();
  }

  if (window.Sortable) {
    Sortable.create(list, {
      animation: 150,
      delay: 250,
      delayOnTouchOnly: true,
      touchStartThreshold: 6,
      forceFallback: true,
      fallbackTolerance: 4,
      filter: '.icon-btn',
      preventOnFilter: false,
      onEnd(event) {
        if (event.oldIndex === event.newIndex) return;
        syncFromDom();
        flash(event.item);
        scheduleSave();
      },
    });
  }

  function scheduleSave() {
    setSaveState('', 'שומר…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveOrder, 500);
  }

  async function saveOrder(attempt = 0) {
    if (saving) {
      saveAgain = true;
      return;
    }
    saving = true;
    saveAgain = false;
    try {
      await api('PUT', '/api/order', { ids: photos.map((photo) => photo.id) });
      if (!saveAgain) setSaveState('ok', 'נשמר');
    } catch (error) {
      if (error.message === 'unauthorized') return;
      if (attempt < 3) setTimeout(() => saveOrder(attempt + 1), 1500 * (attempt + 1));
      else setSaveState('err', 'השמירה נכשלה. בדקו את החיבור ונסו שוב.');
    } finally {
      saving = false;
      if (saveAgain) saveOrder();
    }
  }

  function setSaveState(kind, text) {
    const state = $('save-state');
    state.className = `save-state ${kind}`;
    state.textContent = text;
    if (kind === 'ok') {
      state.insertAdjacentHTML('afterbegin', '<svg class="icon" aria-hidden="true"><use href="#i-check"/></svg>');
    }
  }

  // ---------- delete with undo ----------

  function remove(row) {
    const index = photos.findIndex((photo) => photo.id === row.dataset.id);
    if (index < 0) return;
    pendingDeletes.push({ photo: photos[index], index });
    row.remove();
    syncFromDom();
    const count = pendingDeletes.length;
    showToast(count === 1 ? 'התמונה נמחקה' : `${count} תמונות נמחקו`, undoDeletes);
    clearTimeout(deleteTimer);
    deleteTimer = setTimeout(commitDeletes, UNDO_MS);
  }

  function undoDeletes() {
    clearTimeout(deleteTimer);
    for (const { photo, index } of pendingDeletes.reverse()) {
      photos.splice(Math.min(index, photos.length), 0, photo);
    }
    pendingDeletes = [];
    hideToast();
    render();
    scheduleSave();
  }

  async function commitDeletes() {
    const batch = pendingDeletes;
    pendingDeletes = [];
    hideToast();
    try {
      for (const { photo } of batch) await api('DELETE', `/api/photos/${photo.id}`);
    } catch (error) {
      if (error.message === 'unauthorized') return;
      showToast('המחיקה נכשלה, התמונות הוחזרו לרשימה.');
      await showGallery();
    }
  }

  // Leaving the page (or switching apps) ends the undo window right away.
  function flushDeletes() {
    clearTimeout(deleteTimer);
    for (const { photo } of pendingDeletes) {
      fetch(`/api/photos/${photo.id}`, { method: 'DELETE', credentials: 'same-origin', keepalive: true });
    }
    if (pendingDeletes.length) hideToast();
    pendingDeletes = [];
  }
  window.addEventListener('pagehide', flushDeletes);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushDeletes();
  });

  function showToast(text, onUndo) {
    $('toast-text').textContent = text;
    $('toast').classList.toggle('info', !onUndo);
    $('toast').hidden = false;
    undoHandler = onUndo || null;
    clearTimeout(toastTimer);
    if (!onUndo) toastTimer = setTimeout(hideToast, 4000);
  }

  function hideToast() {
    $('toast').hidden = true;
    undoHandler = null;
  }

  $('toast-undo').addEventListener('click', () => undoHandler?.());

  // ---------- upload ----------

  $('file-input').addEventListener('change', (event) => {
    const files = [...event.target.files];
    event.target.value = '';
    // Each upload goes to the top, so queue in reverse to keep the selection order.
    files.reverse().forEach(queueUpload);
  });

  function queueUpload(file) {
    const row = $('upload-row').content.firstElementChild.cloneNode(true);
    const preview = URL.createObjectURL(file);
    row.querySelector('img').src = preview;
    $('uploads').append(row);
    uploadQueue.push({ file, row, preview });
    pump();
  }

  async function pump() {
    if (uploading) return;
    uploading = true;
    while (uploadQueue.length) await runUpload(uploadQueue.shift());
    uploading = false;
  }

  async function runUpload(job) {
    const { file, row, preview } = job;
    const status = row.querySelector('.status');
    const bar = row.querySelector('.progress span');
    row.className = 'upload';
    status.textContent = 'מכין את התמונה…';
    bar.style.width = '0%';
    try {
      const prepared = await prepareImage(file);
      status.textContent = 'מעלה…';
      const { photo } = await upload(prepared, (fraction) => { bar.style.width = `${Math.round(fraction * 100)}%`; });
      photos.unshift(photo);
      list.prepend(rowFor(photo));
      refresh();
      row.classList.add('done');
      bar.style.width = '100%';
      status.textContent = 'עלתה לאתר ✓';
      setTimeout(() => {
        row.remove();
        URL.revokeObjectURL(preview);
      }, 2500);
    } catch (error) {
      if (error.message === 'unauthorized') {
        row.remove();
        return;
      }
      row.classList.add('error');
      const unsupported = error.message === 'unsupported';
      status.textContent = unsupported ? 'לא הצלחנו לקרוא את הקובץ הזה. נסו תמונה אחרת.' : 'ההעלאה נכשלה.';
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'retry';
      action.textContent = unsupported ? 'הסתרה' : 'לנסות שוב';
      action.addEventListener('click', () => {
        if (unsupported) {
          row.remove();
          URL.revokeObjectURL(preview);
        } else {
          uploadQueue.push(job);
          pump();
        }
      });
      status.append(action);
    }
  }

  // Resizes in the browser and re-encodes, which also drops EXIF data (GPS location etc.).
  async function prepareImage(file) {
    let source;
    try {
      source = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      source = await loadImageElement(file);
    }
    const full = await encode(source, 1600, 0.82);
    const thumb = await encode(full.canvas, 640, 0.78);
    source.close?.();
    return { full, thumb };
  }

  function loadImageElement(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
      image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('unsupported')); };
      image.src = url;
    });
  }

  async function encode(source, maxSide, quality) {
    const sourceWidth = source.naturalWidth || source.width;
    const sourceHeight = source.naturalHeight || source.height;
    if (!sourceWidth || !sourceHeight) throw new Error('unsupported');
    const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, 0, 0, width, height);

    let blob = await toBlob(canvas, 'image/webp', quality);
    if (!blob || blob.type !== 'image/webp') blob = await toBlob(canvas, 'image/jpeg', quality + 0.04);
    if (!blob) throw new Error('unsupported');
    return { blob, width, height, canvas };
  }

  function toBlob(canvas, type, quality) {
    return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  }

  function upload({ full, thumb }, onProgress) {
    const extension = (blob) => (blob.type === 'image/webp' ? 'webp' : 'jpg');
    const form = new FormData();
    form.append('full', full.blob, `full.${extension(full.blob)}`);
    form.append('thumb', thumb.blob, `thumb.${extension(thumb.blob)}`);
    form.append('w', full.width);
    form.append('h', full.height);
    form.append('tw', thumb.width);
    form.append('th', thumb.height);

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/photos');
      xhr.responseType = 'json';
      xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(event.loaded / event.total); };
      xhr.onload = () => {
        if (xhr.status === 201) return resolve(xhr.response);
        if (xhr.status === 401) {
          showLogin('צריך להתחבר מחדש.');
          return reject(new Error('unauthorized'));
        }
        reject(new Error(`HTTP ${xhr.status}`));
      };
      xhr.onerror = () => reject(new Error('network'));
      xhr.send(form);
    });
  }

  // ---------- add to home screen ----------
  // Browsers open their install dialog only from a tap, so phones get a card on every
  // visit until the app is installed (or "not now" for two weeks). Android: one button
  // that opens Chrome's dialog, or the menu steps when Chrome offers none. iPhone has
  // no dialog at all, so it gets the Safari steps. The card shows only once signed in:
  // iPhone copies the site's cookies into a web app added after signing in, so Marco
  // opens the new icon already signed in (the app has its own cookies after that).
  const INSTALL_KEY = 'installHint';
  const SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /android/i.test(navigator.userAgent);
  let installEvent = null;
  let installMode = null; // 'button' | 'ios' | 'android'

  function remember(value) {
    try { localStorage.setItem(INSTALL_KEY, value); } catch { /* private mode: the card just shows again */ }
  }

  function installWanted() {
    if (standalone) {
      remember('installed');
      return false;
    }
    let state = null;
    try { state = localStorage.getItem(INSTALL_KEY); } catch { /* ignore */ }
    if (state === 'installed') return false;
    return !(state && Date.now() - Number(state) < SNOOZE_MS);
  }

  function showInstall(mode) {
    installMode = mode;
    $('install-btn').hidden = mode !== 'button';
    $('install-ios').hidden = mode !== 'ios';
    $('install-android').hidden = mode !== 'android';
    updateInstall();
  }

  function updateInstall() {
    $('install').hidden = !(installMode && currentView === 'view-gallery' && installWanted());
  }

  function hideInstall(value) {
    remember(value);
    $('install').hidden = true;
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installEvent = event;
    if (ios || android) showInstall('button');
  });
  window.addEventListener('appinstalled', () => hideInstall('installed'));

  $('install-btn').addEventListener('click', async () => {
    if (!installEvent) return;
    const event = installEvent;
    installEvent = null;
    event.prompt();
    const { outcome } = await event.userChoice;
    if (outcome === 'accepted') hideInstall('installed');
    else showInstall('android'); // the dialog can't be reopened; fall back to the menu steps
  });
  $('install-later').addEventListener('click', () => hideInstall(String(Date.now())));

  if (ios) showInstall('ios');
  else if (android) showInstall('android'); // upgraded to the one-tap button if Chrome offers it

  start().catch(() => showLogin());
})();
