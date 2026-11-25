(() => {
  // Link straight to api.whatsapp.com: the wa.me short link's redirect turns emoji into "?".
  const WHATSAPP = 'https://api.whatsapp.com/send?phone=972522452999&text=';
  const GREETING = 'שלום מרקו, הגעתי מהאתר ואשמח לקבוע תור';

  // WhatsApp links: data-wa="<service>" (or empty for a general booking), data-wa-text="<full message>".
  document.querySelectorAll('[data-wa], [data-wa-text]').forEach((link) => {
    const service = link.dataset.wa;
    const text = link.dataset.waText || (service ? `${GREETING} ל${service} 🙂` : `${GREETING} 🙂`);
    link.href = WHATSAPP + encodeURIComponent(text);
  });

  // Navigation buttons open a Waze / Google Maps chooser (the plain link is Waze).
  const navDialog = document.getElementById('navdlg');
  if (navDialog && typeof navDialog.showModal === 'function') {
    document.querySelectorAll('[data-nav]').forEach((link) =>
      link.addEventListener('click', (event) => {
        event.preventDefault();
        navDialog.showModal();
      }),
    );
    closeOnBackdrop(navDialog);
  }

  // Gallery: "more" button and lightbox.
  const list = document.getElementById('g-list');
  const items = list ? [...list.querySelectorAll('.g-item')] : [];
  const more = document.getElementById('g-more');
  if (more && items.length > 12) {
    more.hidden = false;
    more.addEventListener('click', () => {
      list.classList.remove('collapsed');
      more.hidden = true;
    });
  }

  const lightbox = document.getElementById('lightbox');
  if (lightbox && items.length && typeof lightbox.showModal === 'function') {
    const image = document.getElementById('lb-img');
    const counter = document.getElementById('lb-count');
    let index = 0;

    const show = (next) => {
      index = (next + items.length) % items.length;
      image.src = items[index].href;
      image.alt = items[index].querySelector('img').alt;
      counter.textContent = `${index + 1} / ${items.length}`;
      new Image().src = items[(index + 1) % items.length].href; // preload the next one
    };

    items.forEach((item, i) =>
      item.addEventListener('click', (event) => {
        event.preventDefault();
        show(i);
        lightbox.showModal();
      }),
    );
    document.getElementById('lb-close').addEventListener('click', () => lightbox.close());
    document.getElementById('lb-next').addEventListener('click', () => show(index + 1));
    document.getElementById('lb-prev').addEventListener('click', () => show(index - 1));

    // Right-to-left: the next photo is to the left.
    lightbox.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowLeft') show(index + 1);
      if (event.key === 'ArrowRight') show(index - 1);
    });

    let startX = null;
    image.addEventListener('pointerdown', (event) => { startX = event.clientX; });
    image.addEventListener('pointerup', (event) => {
      if (startX === null) return;
      const deltaX = event.clientX - startX;
      startX = null;
      if (Math.abs(deltaX) > 40) show(index + (deltaX > 0 ? 1 : -1));
    });
    closeOnBackdrop(lightbox);
  }

  // Dark-mode button: flips the theme and remembers the choice on this device.
  const toggle = document.getElementById('theme-toggle');
  if (toggle) {
    const root = document.documentElement;
    const themeColor = document.querySelector('meta[name="theme-color"]');
    const sync = () => toggle.setAttribute('aria-pressed', String(root.dataset.theme === 'dark'));
    sync();
    toggle.addEventListener('click', () => {
      const dark = root.dataset.theme !== 'dark';
      if (dark) root.dataset.theme = 'dark';
      else delete root.dataset.theme;
      if (themeColor) themeColor.content = dark ? '#0f0f0f' : '#ffffff';
      try {
        localStorage.setItem('theme', dark ? 'dark' : 'light');
      } catch {
        // Private mode or blocked storage: the switch still works for this visit.
      }
      sync();
    });
  }

  const year = document.getElementById('year');
  if (year) year.textContent = String(new Date().getFullYear());

  function closeOnBackdrop(dialog) {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
  }
})();
