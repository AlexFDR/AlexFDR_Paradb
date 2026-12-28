const gallery = document.querySelector('#gallery');
const statusEl = document.querySelector('#status');
const modsGallery = document.querySelector('#mods-gallery');
const modsStatus = document.querySelector('#mods-status');
const kitsGallery = document.querySelector('#kits-gallery');
const kitsStatus = document.querySelector('#kits-status');
const videosPage = document.querySelector('#videos-page');
const modsPage = document.querySelector('#mods-page');
const kitsPage = document.querySelector('#kits-page');
const videosTab = document.querySelector('#videos-tab');
const modsTab = document.querySelector('#mods-tab');
const kitsTab = document.querySelector('#kits-tab');
const pageTitle = document.querySelector('#page-title');
const toolbar = document.querySelector('.toolbar');
const searchLabel = document.querySelector('#search-label');
const search = document.querySelector('#search');
const count = document.querySelector('#count');
const updatingIndicator = document.querySelector('#updating-indicator');
const howButton = document.querySelector('#how-button');
const pricingButton = document.querySelector('#pricing-button');
const refreshDataButton = document.querySelector('#refresh-data-button');
const infoDialog = document.querySelector('#info-dialog');
const closeDialog = document.querySelector('#close-dialog');
const menuToggle = document.querySelector('#menu-toggle');
const siteMenu = document.querySelector('#site-menu');
const pricePage = document.querySelector('#price-page');
const priceForm = document.querySelector('#price-form');
const priceSong = document.querySelector('#price-song');
const priceBand = document.querySelector('#price-band');
const priceCommissioner = document.querySelector('#price-commissioner');
const priceBase = document.querySelector('#price-base');
const priceFee = document.querySelector('#price-fee');
const priceDifficultyCount = document.querySelector('#price-difficulty-count');
const priceDifficulties = document.querySelector('#price-difficulties');
const pricePreview = document.querySelector('#price-preview');
const priceError = document.querySelector('#price-error');
const priceCopyStatus = document.querySelector('#price-copy-status');
const priceBack = document.querySelector('#price-back');
const priceReset = document.querySelector('#price-reset');
const priceCopy = document.querySelector('#price-copy');
const priceDownload = document.querySelector('#price-download');
const DEFAULT_DIFFICULTY_NAMES = ['Expert', 'Hard', 'Medium', 'Easy', 'Expert+', 'Normal', 'Insane', 'Easy+', 'Hard+', 'Extra'];
const DEFAULT_DIFFICULTY_TIMES = ['2:00', '0:30', '0:02'];
let currentPriceLines = [];
let currentPriceTitle = { song: 'Your custom chart', band: '', commissioner: '' };
let charts = [];
let mods = [];
let kits = [];
let activePage = 'videos';
let refreshInFlight = false;
const REFRESH_COMMAND = 'updateupdateupdate';
const REFRESH_REPO = 'AlexFDR/AlexFDR_Paradb';
const REFRESH_WORKFLOW = 'pages.yml';
const REFRESH_TOKEN_KEY = 'alexfdr_refresh_token';
const UPDATING_STATUS_URL = `https://api.github.com/repos/${REFRESH_REPO}/actions/workflows/${REFRESH_WORKFLOW}/runs?per_page=5`;
const UPDATING_STATE_KEY = 'alexfdr_updating_state';
const UPDATING_STATE_TTL = 10 * 60_000;
const ACTIVE_RUN_STATUSES = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);
let updatingEtag = '';
let updatingCheckBucket = -1;
let updatingCheckTimer = null;
let manualUpdateUntil = 0;

const IMAGE_HOSTS = new Set(['i.ytimg.com', 'paradb.net', 'paracommsdb.fencil.xyz', 'thunderstore.io']);

function safeText(value) {
  return String(value ?? '');
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return safeText(value);
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatMoney(value) {
  return `$${Math.round(Number(value || 0))}`;
}

function estimateTooltipItems(estimate) {
  if (!estimate) {
    return [{ label: 'Estimate Unavailable' }];
  }
  const otherCount = Number(estimate.otherDifficultyCount || 0);
  return [
    {
      label: 'Base + service fee',
      value: `${formatMoney(estimate.base)} + ${formatMoney(estimate.serviceFee)} = ${formatMoney(Number(estimate.base) + Number(estimate.serviceFee))}`,
    },
    {
      label: 'Expert',
      value: `${Number(estimate.expertMinutesRounded)} min × $1/10 min = ${formatMoney(estimate.expertCost)}`,
    },
    {
      label: 'Difficulties',
      value: otherCount ? `${otherCount} × $2 = ${formatMoney(estimate.otherDifficultyCost)}` : `None = ${formatMoney(0)}`,
    },
    { label: 'Total', value: formatMoney(estimate.total), total: true },
  ];
}

function createEstimateBadge(estimateData, tooltipLines) {
  const estimate = document.createElement('span');
  estimate.className = estimateData ? 'price-estimate' : 'price-estimate missing';
  estimate.tabIndex = 0;
  estimate.textContent = estimateData ? `~${formatMoney(estimateData.total)} estimate` : 'Estimate Unavailable';
  estimate.setAttribute('aria-label', tooltipLines.map((line) => line.value ? `${line.label}: ${line.value}` : line.label).join('. '));
  estimate.addEventListener('mouseenter', () => positionPriceTooltip(estimate));
  estimate.addEventListener('focus', () => positionPriceTooltip(estimate));
  const tooltipText = document.createElement('span');
  tooltipText.className = 'price-tooltip';
  tooltipText.setAttribute('role', 'tooltip');
  for (const item of tooltipLines) {
    const line = document.createElement('span');
    line.className = item.total ? 'tooltip-line tooltip-total' : 'tooltip-line';
    const label = document.createElement('span');
    label.textContent = item.label;
    line.append(label);
    if (item.value) {
      const value = document.createElement('strong');
      value.textContent = item.value;
      line.append(value);
    }
    tooltipText.append(line);
  }
  estimate.append(tooltipText);
  return estimate;
}

function appendBreakdownLines(container, lines) {
  container.replaceChildren();
  for (const item of lines) {
    const row = document.createElement('div');
    row.className = item.total ? 'example-row example-total' : 'example-row';
    const label = document.createElement('span');
    label.textContent = item.label;
    row.append(label);
    if (item.value) {
      const value = document.createElement('strong');
      value.textContent = item.value;
      row.append(value);
    }
    container.append(row);
  }
}

function safeImageUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && IMAGE_HOSTS.has(url.hostname) ? url.href : null;
  } catch { return null; }
}

function safeLocalAsset(value) {
  const text = String(value ?? '');
  return /^data\/covers\/[-Za-z0-9._-]+$/.test(text) ? text : null;
}

function safeCoverUrl(value) {
  return safeLocalAsset(value) || safeImageUrl(value);
}

function positionPriceTooltip(estimate) {
  const tooltip = estimate.querySelector('.price-tooltip');
  if (!tooltip) return;
  const rect = estimate.getBoundingClientRect();
  const width = Math.max(120, Math.min(360, window.innerWidth - 24));
  const clampedLeft = Math.min(Math.max(rect.left, 12), window.innerWidth - width - 12);
  tooltip.style.left = `${clampedLeft - rect.left}px`;
  tooltip.style.right = 'auto';
}

function positionAllPriceTooltips() {
  document.querySelectorAll('.price-estimate').forEach(positionPriceTooltip);
}

function appendGalleryCard(container, card) {
  const column = document.createElement('div');
  column.className = 'col d-flex';
  column.append(card);
  container.append(column);
}


function createIframe(chart) {
  const iframe = document.createElement('iframe');
  iframe.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(chart.video.id)}?autoplay=1&playsinline=1`;
  iframe.title = `${safeText(chart.artist)} — ${safeText(chart.title)} video preview`;
  iframe.loading = 'lazy';
  iframe.referrerPolicy = 'strict-origin-when-cross-origin';
  iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
  iframe.allowFullscreen = true;
  return iframe;
}

function createVideoFacade(chart, video) {
  const videoId = chart.video && chart.video.id;
  const hasVideo = Boolean(videoId);
  const facade = document.createElement(hasVideo ? 'button' : 'div');
  facade.className = hasVideo ? 'video-facade' : 'video-facade video-facade-static';
  if (hasVideo) {
    facade.type = 'button';
    facade.setAttribute('aria-label', `Play video preview for ${safeText(chart.artist)} — ${safeText(chart.title)}`);
  }

  const coverUrl = safeCoverUrl(chart.coverUrl);
  const youtubeThumb = (size) => `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/${size}.jpg`;
  const thumbnailSrc = coverUrl || (hasVideo ? youtubeThumb('hqdefault') : null);
  if (thumbnailSrc) {
    const thumbnail = document.createElement('img');
    thumbnail.src = thumbnailSrc;
    thumbnail.alt = '';
    thumbnail.loading = 'lazy';
    thumbnail.decoding = 'async';
    if (hasVideo) {
      thumbnail.addEventListener('error', () => {
        if (!thumbnail.src.includes('/mqdefault.jpg')) {
          thumbnail.src = youtubeThumb('mqdefault');
        }
      }, { once: true });
    }
    facade.append(thumbnail);
  }

  if (hasVideo) {
    const play = document.createElement('span');
    play.className = 'video-play';
    play.setAttribute('aria-hidden', 'true');
    play.textContent = '▶';
    facade.append(play);
    facade.addEventListener('click', () => video.replaceChildren(createIframe(chart)), { once: true });
  }
  video.append(facade);
}

function renderVideos() {
  const needle = search.value.trim().toLocaleLowerCase();
  const shown = charts.filter((chart) => `${chart.title} ${chart.artist}`.toLocaleLowerCase().includes(needle));
  if (activePage === 'videos') count.textContent = `${shown.length} ${shown.length === 1 ? 'chart' : 'charts'}`;
  gallery.replaceChildren();
  statusEl.textContent = shown.length ? '' : 'No charts match that search.';

  for (const chart of shown) {
    const card = document.createElement('article');
    card.className = 'card h-100 w-100';
    const coverUrl = safeCoverUrl(chart.coverUrl);
    if (coverUrl) {
      const cover = document.createElement('img');
      cover.className = 'card-cover';
      cover.src = coverUrl;
      cover.alt = '';
      cover.setAttribute('aria-hidden', 'true');
      cover.loading = 'lazy';
      cover.decoding = 'async';
      card.append(cover);
    }

    const video = document.createElement('div');
    video.className = 'video';
    createVideoFacade(chart, video);

    const body = document.createElement('div');
    body.className = 'card-body';
    const artist = document.createElement('p');
    artist.className = 'artist';
    artist.textContent = safeText(chart.artist);
    const titleRow = document.createElement('div');
    titleRow.className = 'title-row';
    const title = document.createElement('h2');
    title.textContent = safeText(chart.title);
    titleRow.append(title);

    const meta = document.createElement('div');
    meta.className = 'card-meta';
    const date = document.createElement('span');
    date.className = 'date';
    date.textContent = formatDate(chart.submissionDate);
    meta.append(date);

    const estimateData = chart.priceEstimate || chart.estimate || null;
    const estimate = createEstimateBadge(estimateData, estimateTooltipItems(estimateData));
    meta.append(estimate);

    const links = document.createElement('div');
    links.className = 'card-links';
    const chartLink = document.createElement('a');
    chartLink.href = safeExternalUrl(chart.chartUrl) || `https://paradb.net/map/${encodeURIComponent(chart.id)}`;
    chartLink.target = '_blank';
    chartLink.rel = 'noreferrer';
    chartLink.textContent = 'View chart ↗';
    links.append(chartLink);
    if (chart.video && chart.video.url) {
      const videoLink = document.createElement('a');
      videoLink.href = chart.video.url;
      videoLink.target = '_blank';
      videoLink.rel = 'noreferrer';
      videoLink.textContent = 'Open video ↗';
      links.append(videoLink);
    }
    body.append(artist, titleRow, meta, links);
    card.append(video, body);
    appendGalleryCard(gallery, card);
    positionPriceTooltip(estimate);
  }
}

async function loadVideos() {
  try {
    const response = await fetch('data/charts.json', { cache: 'no-store' });
    if (!response.ok) throw new Error(`Gallery data returned HTTP ${response.status}`);
    const payload = await response.json();
    charts = Array.isArray(payload.charts) ? payload.charts : [];
    charts.sort((a, b) => new Date(b.submissionDate || 0) - new Date(a.submissionDate || 0));
    renderVideos();
    statusEl.className = 'status';
    if (!charts.length) statusEl.textContent = 'No YouTube previews were found in the latest chart data.';
  } catch (error) {
    count.textContent = 'Gallery data unavailable';
    statusEl.className = 'status error';
    statusEl.textContent = 'Could not load chart data. Please try again later.';
    console.error(error);
  }
}

function renderMods() {
  const needle = search.value.trim().toLocaleLowerCase();
  const shown = mods.filter((mod) => !mod.isDeprecated && `${mod.name} ${mod.owner} ${mod.description} ${(mod.categories || []).join(' ')}`.toLocaleLowerCase().includes(needle));
  if (activePage === 'mods') count.textContent = `${shown.length} ${shown.length === 1 ? 'mod' : 'mods'}`;
  modsGallery.replaceChildren();
  modsStatus.textContent = shown.length ? '' : 'No mods match that search.';

  for (const mod of shown) {
    const card = document.createElement('article');
    card.className = 'card h-100 w-100 mod-card';
    const header = document.createElement('div');
    header.className = 'mod-header';
    const iconUrl = safeCoverUrl(mod.iconUrl) || safeExternalUrl(mod.iconUrl);
    if (iconUrl) {
      const icon = document.createElement('img');
      icon.className = 'mod-icon';
      icon.src = iconUrl;
      icon.alt = `${safeText(mod.name)} icon`;
      icon.loading = 'lazy';
      icon.decoding = 'async';
      header.append(icon);
    } else {
      const fallback = document.createElement('div');
      fallback.className = 'mod-icon mod-icon-fallback';
      fallback.setAttribute('aria-hidden', 'true');
      fallback.textContent = safeText(mod.name).slice(0, 1).toUpperCase() || 'M';
      header.append(fallback);
    }
    const heading = document.createElement('div');
    heading.className = 'mod-heading';
    const owner = document.createElement('p');
    owner.className = 'artist';
    owner.textContent = safeText(mod.owner);
    const name = document.createElement('h2');
    name.textContent = safeText(mod.name);
    heading.append(owner, name);
    header.append(heading);

    const details = document.createElement('div');
    details.className = 'mod-details';
    const description = document.createElement('p');
    description.className = 'mod-description';
    description.textContent = safeText(mod.description) || 'No description provided.';
    const metadata = document.createElement('div');
    metadata.className = 'mod-meta';
    if (mod.version) {
      const version = document.createElement('span');
      version.className = 'mod-tag';
      version.textContent = `v${safeText(mod.version)}`;
      metadata.append(version);
    }
    if (Number.isFinite(Number(mod.downloads))) {
      const downloads = document.createElement('span');
      downloads.className = 'mod-tag';
      downloads.textContent = `${Number(mod.downloads).toLocaleString()} downloads`;
      metadata.append(downloads);
    }
    for (const category of (mod.categories || []).slice(0, 3)) {
      const tag = document.createElement('span');
      tag.className = 'mod-tag';
      tag.textContent = safeText(category);
      metadata.append(tag);
    }
    const links = document.createElement('div');
    links.className = 'card-links mod-links';
    const packageLink = document.createElement('a');
    packageLink.href = safeExternalUrl(mod.packageUrl) || `https://thunderstore.io/c/paradiddle/p/${encodeURIComponent(mod.owner)}/${encodeURIComponent(mod.name)}/`;
    packageLink.target = '_blank';
    packageLink.rel = 'noreferrer';
    packageLink.textContent = 'View on Thunderstore ↗';
    links.append(packageLink);
    const downloadUrl = safeExternalUrl(mod.downloadUrl);
    if (downloadUrl) {
      const download = document.createElement('a');
      download.href = downloadUrl;
      download.target = '_blank';
      download.rel = 'noreferrer';
      download.textContent = 'Latest download ↗';
      links.append(download);
    }
    details.append(description, metadata, links);
    card.append(header, details);
    appendGalleryCard(modsGallery, card);
  }
}

function safeExternalUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch { return null; }
}

async function loadMods() {
  try {
    const response = await fetch('data/mods.json', { cache: 'no-store' });
    if (!response.ok) throw new Error(`Thunderstore data returned HTTP ${response.status}`);
    const payload = await response.json();
    mods = Array.isArray(payload.mods) ? payload.mods : [];
    if (activePage === 'mods') renderMods();
    modsStatus.className = 'status';
    if (!mods.length) modsStatus.textContent = 'No Thunderstore mods by AlexFDR were found.';
  } catch (error) {
    modsStatus.className = 'status error';
    modsStatus.textContent = 'Could not load the Thunderstore mod list. Please try again later.';
    console.error(error);
  }
}

function renderKits() {
  const needle = search.value.trim().toLocaleLowerCase();
  const shown = kits.filter((kit) => `${kit.name} ${kit.owner} ${kit.description}`.toLocaleLowerCase().includes(needle));
  if (activePage === 'kits') count.textContent = `${shown.length} ${shown.length === 1 ? 'kit' : 'kits'}`;
  kitsGallery.replaceChildren();
  kitsStatus.textContent = shown.length ? '' : 'No kits match that search.';

  for (const kit of shown) {
    const card = document.createElement('article');
    card.className = 'card h-100 w-100 kit-card';

    const images = (kit.images || []).map((value) => safeCoverUrl(value) || safeImageUrl(value)).filter(Boolean).slice(0, 1);
    if (images.length) {
      const imageRow = document.createElement('div');
      imageRow.className = 'kit-images';
      images.forEach((src, index) => {
        const image = document.createElement('img');
        image.className = 'kit-image';
        image.src = src;
        image.alt = index === 0 ? `${safeText(kit.name)} kit preview` : '';
        image.loading = 'lazy';
        image.decoding = 'async';
        image.addEventListener('error', () => image.remove(), { once: true });
        imageRow.append(image);
      });
      card.append(imageRow);
    }

    const body = document.createElement('div');
    body.className = 'card-body kit-body';
    const owner = document.createElement('p');
    owner.className = 'artist';
    owner.textContent = safeText(kit.owner);

    const titleRow = document.createElement('div');
    titleRow.className = 'title-row';
    const name = document.createElement('h2');
    name.textContent = safeText(kit.name);
    titleRow.append(name);

    const description = document.createElement('p');
    description.className = 'kit-description';
    description.textContent = safeText(kit.description) || 'No description provided.';

    const metadata = document.createElement('div');
    metadata.className = 'mod-meta kit-meta';
    const pieces = Number(kit.pieces);
    if (kit.pieces != null && Number.isFinite(pieces)) {
      const tag = document.createElement('span');
      tag.textContent = `${pieces} pieces`;
      metadata.append(tag);
    }
    const downloads = Number(kit.downloads);
    if (Number.isFinite(downloads)) {
      const tag = document.createElement('span');
      tag.textContent = `${downloads.toLocaleString()} downloads`;
      metadata.append(tag);
    }
    const uploaded = formatDate(kit.uploadedAt);
    if (uploaded) {
      const tag = document.createElement('span');
      tag.textContent = `Added ${uploaded}`;
      metadata.append(tag);
    }

    const links = document.createElement('div');
    links.className = 'card-links';
    const kitUrl = safeExternalUrl(kit.kitUrl);
    if (kitUrl) {
      const link = document.createElement('a');
      link.href = kitUrl;
      link.target = '_blank';
      link.rel = 'noreferrer';
      link.textContent = 'View on ParaCommsDB ↗';
      links.append(link);
    }
    const downloadUrl = safeExternalUrl(kit.downloadUrl);
    if (downloadUrl) {
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.target = '_blank';
      link.rel = 'noreferrer';
      link.textContent = 'Download .rlrr ↗';
      links.append(link);
    }

    body.append(owner, titleRow, description, metadata, links);
    card.append(body);
    appendGalleryCard(kitsGallery, card);
  }
}

async function loadKits() {
  try {
    const response = await fetch('data/kits.json', { cache: 'no-store' });
    if (!response.ok) throw new Error(`Kit data returned HTTP ${response.status}`);
    const payload = await response.json();
    kits = Array.isArray(payload.kits) ? payload.kits : [];
    if (activePage === 'kits') renderKits();
    kitsStatus.className = 'status';
    if (!kits.length) kitsStatus.textContent = 'No ParaCommsDB kits were found.';
  } catch (error) {
    if (activePage === 'kits') count.textContent = 'Kit data unavailable';
    kitsStatus.className = 'status error';
    kitsStatus.textContent = 'Could not load the kit list. Please try again later.';
    console.error(error);
  }
}

const PRICE_ROW_DEFAULTS = [
  { label: 'Expert', time: '2:00', free: false },
  { label: 'Hard', time: '0:30', free: false },
  { label: 'Medium', time: '0:02', free: false },
  { label: 'Easy', time: '0:02', free: false },
];
let priceRows = [];

function parseHoursMinutes(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const parts = /^(\d{1,3}):([0-5]\d)$/.exec(text);
  if (parts) return Number(parts[1]) * 60 + Number(parts[2]);
  if (/^\d{1,4}$/.test(text)) return Number(text);
  return null;
}

function formatHoursMinutes(minutes) {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

function renderPriceRows(count, previous = []) {
  const rows = [];
  priceDifficulties.replaceChildren();
  for (let index = 0; index < count; index += 1) {
    const saved = previous[index] || {};
    const row = document.createElement('div');
    row.className = 'price-difficulty-row';

    const nameInput = document.createElement('input');
    nameInput.className = 'form-control';
    nameInput.type = 'text';
    nameInput.maxLength = 28;
    nameInput.setAttribute('list', 'price-difficulty-names');
    nameInput.setAttribute('aria-label', `Difficulty ${index + 1} name`);
    nameInput.value = saved.label ?? (PRICE_ROW_DEFAULTS[index]?.label || DEFAULT_DIFFICULTY_NAMES[index] || `Difficulty ${index + 1}`);

    const timeInput = document.createElement('input');
    timeInput.className = 'form-control';
    timeInput.type = 'text';
    timeInput.inputMode = 'numeric';
    timeInput.placeholder = '0:00';
    timeInput.setAttribute('aria-label', `Difficulty ${index + 1} time in hours:minutes`);
    timeInput.value = saved.time ?? (PRICE_ROW_DEFAULTS[index]?.time || '0:00');

    const freeLabel = document.createElement('label');
    freeLabel.className = 'price-free-toggle';
    const freeInput = document.createElement('input');
    freeInput.className = 'form-check-input';
    freeInput.type = 'checkbox';
    freeInput.checked = Boolean(saved.free);
    const freeText = document.createElement('span');
    freeText.textContent = 'Free';
    freeLabel.append(freeInput, freeText);

    const syncFree = () => {
      timeInput.disabled = freeInput.checked;
      row.classList.toggle('is-free', freeInput.checked);
      freeInput.setAttribute('aria-label', `Make ${nameInput.value || `difficulty ${index + 1}`} free`);
    };
    syncFree();
    freeInput.addEventListener('change', () => { syncFree(); updatePricePreview(); });
    nameInput.addEventListener('input', () => { syncFree(); updatePricePreview(); });
    timeInput.addEventListener('input', updatePricePreview);

    row.append(nameInput, timeInput, freeLabel);
    priceDifficulties.append(row);
    rows.push({ label: nameInput, time: timeInput, free: freeInput });
  }
  return rows;
}

function readPriceConfig() {
  const base = Number(priceBase.value);
  const fee = Number(priceFee.value);
  const count = Number(priceDifficultyCount.value);
  if (priceBase.value.trim() === '' || !Number.isFinite(base) || base < 0) throw new Error('Enter a valid base price.');
  if (priceFee.value.trim() === '' || !Number.isFinite(fee) || fee < 0) throw new Error('Enter a valid service fee.');
  if (!Number.isInteger(count) || count < 1 || count > 10) throw new Error('Choose between 1 and 10 difficulties.');
  const difficulties = priceRows.map((row, index) => {
    const label = row.label.value.trim() || `Difficulty ${index + 1}`;
    if (row.free.checked) return { label, free: true, minutes: 0 };
    const minutes = parseHoursMinutes(row.time.value);
    if (minutes === null) throw new Error(`Enter a time in hours:minutes for ${label} (for example 2:05), or mark it Free.`);
    return { label, free: false, minutes };
  });
  return { base, fee, difficulties };
}

function calculateCustomEstimate(config) {
  const totalBase = config.base + config.fee;
  const lines = [{ label: 'Base + service fee', value: `${formatMoney(config.base)} + ${formatMoney(config.fee)} = ${formatMoney(totalBase)}` }];
  let total = totalBase;
  let primaryUsed = false;
  for (const diff of config.difficulties) {
    if (diff.free) {
      lines.push({ label: `${diff.label} · Free`, value: 'Free = $0' });
      continue;
    }
    const roundedMinutes = Math.floor(diff.minutes / 10 + 0.5) * 10;
    const rate = primaryUsed ? 2 : 1;
    primaryUsed = true;
    const rawCost = (roundedMinutes / 10) * rate;
    const cost = Math.max(2, rawCost);
    total += cost;
    const calc = rawCost < 2
      ? `${diff.minutes} min = min ${formatMoney(cost)}`
      : `${roundedMinutes} min × $${rate}/10 min = ${formatMoney(cost)}`;
    lines.push({ label: `${diff.label} · ${formatHoursMinutes(diff.minutes)}`, value: calc });
  }
  lines.push({ label: 'Total', value: formatMoney(total), total: true });
  return { total, lines };
}

function readPriceTitle() {
  return {
    song: priceSong.value.trim() || 'Your custom chart',
    band: priceBand.value.trim(),
    commissioner: priceCommissioner.value.trim(),
  };
}

function updatePricePreview() {
  try {
    const config = readPriceConfig();
    const result = calculateCustomEstimate(config);
    const title = readPriceTitle();
    currentPriceLines = result.lines;
    currentPriceTitle = title;
    priceError.hidden = true;
    pricePreview.replaceChildren();

    const wrapper = document.createElement('div');
    wrapper.className = 'price-preview-sticky';
    const heading = document.createElement('p');
    heading.className = 'price-preview-title';
    heading.textContent = 'Card preview';

    const card = document.createElement('article');
    card.className = 'card h-100 w-100 price-builder-card';
    const body = document.createElement('div');
    body.className = 'card-body';
    const titleBlock = document.createElement('div');
    titleBlock.className = 'price-card-title';
    const songLine = document.createElement('p');
    songLine.className = 'price-card-song';
    const song = document.createElement('strong');
    song.textContent = title.song;
    songLine.append(song);
    if (title.band) {
      const band = document.createElement('span');
      band.textContent = ` by ${title.band}`;
      songLine.append(band);
    }
    titleBlock.append(songLine);
    if (title.commissioner) {
      const commissioner = document.createElement('p');
      commissioner.className = 'price-card-commissioner';
      commissioner.textContent = title.commissioner;
      titleBlock.append(commissioner);
    }
    const meta = document.createElement('div');
    meta.className = 'card-meta';
    const badge = createEstimateBadge({ total: result.total }, result.lines);
    meta.append(badge);
    body.append(titleBlock, meta);
    card.append(body);
    wrapper.append(heading, card);

    const breakdown = document.createElement('div');
    breakdown.className = 'price-preview-breakdown';
    const breakdownTitle = document.createElement('p');
    breakdownTitle.className = 'price-preview-title';
    breakdownTitle.textContent = 'Breakdown';
    const table = document.createElement('div');
    table.className = 'example-breakdown';
    appendBreakdownLines(table, result.lines);
    breakdown.append(breakdownTitle, table);

    const note = document.createElement('p');
    note.className = 'price-note';
    note.textContent = 'First paid difficulty uses $1 per 10 minutes; extra paid difficulties use $2 per 10 minutes, with a $2 minimum each. Times are rounded to the nearest 10 minutes. Free difficulties add $0.';

    wrapper.append(breakdown, note);
    pricePreview.append(wrapper);
    positionPriceTooltip(badge);
  } catch (error) {
    currentPriceLines = [];
    priceError.textContent = error.message;
    priceError.hidden = false;
  }
}

function roundRectPath(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + width, y, x + width, y + height, radius);
  ctx.arcTo(x + width, y + height, x, y + height, radius);
  ctx.arcTo(x, y + height, x, y, radius);
  ctx.arcTo(x, y, x + width, y, radius);
  ctx.closePath();
}

function drawPriceLine(ctx, label, value, y, width, baseSize, weight, labelColor, valueColor) {
  const padX = 22;
  const available = width - padX * 2 - 20;
  let size = baseSize;
  ctx.font = `${weight} ${size}px 'DM Mono', ui-monospace, monospace`;
  while (size > 10 && ctx.measureText(label).width + ctx.measureText(value || '').width > available) {
    size -= 1;
    ctx.font = `${weight} ${size}px 'DM Mono', ui-monospace, monospace`;
  }
  let left = label;
  while (ctx.measureText(left).width + ctx.measureText(value || '').width > available && left.length > 4) {
    left = `${left.slice(0, -2)}…`;
  }
  ctx.fillStyle = labelColor;
  ctx.textAlign = 'left';
  ctx.fillText(left, padX, y);
  ctx.fillStyle = valueColor;
  ctx.textAlign = 'right';
  ctx.fillText(value || '', width - padX, y);
}

function fitCanvasText(ctx, text, font, maxWidth) {
  ctx.font = font;
  if (ctx.measureText(text).width <= maxWidth) return text;
  let clipped = text;
  while (clipped.length > 1 && ctx.measureText(`${clipped}…`).width > maxWidth) clipped = clipped.slice(0, -1);
  return `${clipped}…`;
}

function drawPriceTitle(ctx, title, width) {
  const padX = 22;
  const maxWidth = width - padX * 2;
  const bandText = title.band ? ` by ${title.band}` : '';
  const songFont = (size) => `800 ${size}px Manrope, system-ui, sans-serif`;
  const bandFont = (size) => `400 ${size}px Manrope, system-ui, sans-serif`;
  const commissionerFont = '300 11px Manrope, system-ui, sans-serif';
  let songSize = 20;
  let bandSize = 13;
  while (songSize > 13) {
    ctx.font = songFont(songSize);
    const songWidth = ctx.measureText(title.song).width;
    ctx.font = bandFont(bandSize);
    const bandWidth = ctx.measureText(bandText).width;
    if (songWidth + bandWidth <= maxWidth) break;
    songSize -= 1;
    bandSize = Math.max(10, Math.round(songSize * 0.65));
  }
  const songY = 30;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  if (bandText) {
    ctx.font = bandFont(bandSize);
    const bandWidth = ctx.measureText(bandText).width;
    const displaySong = fitCanvasText(ctx, title.song, songFont(songSize), maxWidth - bandWidth - 4);
    ctx.font = songFont(songSize);
    ctx.fillStyle = '#fff6f2';
    ctx.fillText(displaySong, padX, songY);
    const songMeasured = ctx.measureText(displaySong).width;
    const displayBand = fitCanvasText(ctx, bandText, bandFont(bandSize), maxWidth - songMeasured - 4);
    ctx.font = bandFont(bandSize);
    ctx.fillStyle = '#d3aaa5';
    ctx.fillText(displayBand, padX + songMeasured + 4, songY + 2);
  } else {
    const displaySong = fitCanvasText(ctx, title.song, songFont(songSize), maxWidth);
    ctx.font = songFont(songSize);
    ctx.fillStyle = '#fff6f2';
    ctx.fillText(displaySong, padX, songY);
  }
  if (title.commissioner) {
    ctx.fillStyle = '#c99e98';
    ctx.fillText(fitCanvasText(ctx, title.commissioner, commissionerFont, maxWidth), padX, 60);
  }
}

function drawPriceBreakdownCanvas(lines, title = currentPriceTitle) {
  const width = 663;
  const scale = 2;
  const titleHeight = title.commissioner ? 82 : 62;
  const rowHeight = 47;
  const totalHeight = 48;
  const bodyRows = Math.max(0, lines.length - 1);
  const height = titleHeight + bodyRows * rowHeight + totalHeight;
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.clearRect(0, 0, width, height);

  ctx.save();
  roundRectPath(ctx, 0.5, 0.5, width - 1, height - 1, 16);
  ctx.fillStyle = '#270508';
  ctx.fill();
  ctx.clip();

  ctx.fillStyle = '#3c0a0f';
  ctx.fillRect(0, 0, width, titleHeight);

  const bandTop = height - totalHeight;
  const band = ctx.createLinearGradient(0, bandTop, width, height);
  band.addColorStop(0, '#590e14');
  band.addColorStop(1, '#470b10');
  ctx.fillStyle = band;
  ctx.fillRect(0, bandTop, width, totalHeight);

  drawPriceTitle(ctx, title, width);

  ctx.strokeStyle = '#5a151b';
  ctx.lineWidth = 1;
  const dividerYs = [titleHeight - 0.5];
  for (let index = 0; index < bodyRows; index += 1) {
    dividerYs.push(titleHeight + (index + 1) * rowHeight - 0.5);
  }
  for (const y of dividerYs) {
    ctx.beginPath();
    ctx.moveTo(2, y);
    ctx.lineTo(width - 2, y);
    ctx.stroke();
  }

  ctx.textBaseline = 'middle';
  for (let index = 0; index < bodyRows; index += 1) {
    const item = lines[index];
    drawPriceLine(ctx, item.label, item.value, titleHeight + index * rowHeight + rowHeight / 2 + 3, width, 13, 500, '#d3aaa5', '#fff1ee');
  }
  const total = lines[lines.length - 1];
  drawPriceLine(ctx, total.label, total.value, bandTop + totalHeight / 2 + 2, width, 14, 700, '#fff6f2', '#fff6f2');
  ctx.restore();

  roundRectPath(ctx, 0.5, 0.5, width - 1, height - 1, 16);
  ctx.strokeStyle = '#5a151b';
  ctx.lineWidth = 1;
  ctx.stroke();
  return canvas;
}

function downloadPricePng() {
  if (!currentPriceLines.length) return;
  try {
    const canvas = drawPriceBreakdownCanvas(currentPriceLines);
    canvas.toBlob((blob) => {
      if (!blob) {
        priceCopyStatus.textContent = 'Could not create PNG.';
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'price-breakdown.png';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      priceCopyStatus.textContent = 'PNG downloaded!';
    }, 'image/png');
  } catch (error) {
    priceCopyStatus.textContent = 'Could not create PNG.';
    console.error(error);
  }
}

function syncPricingButton() {
  if (!pricingButton) return;
  pricingButton.hidden = !search.value.includes('$');
}

function syncPriceRowCount() {
  const count = Number(priceDifficultyCount.value);
  if (!Number.isInteger(count) || count < 1 || count > 10) {
    priceError.textContent = 'Choose between 1 and 10 difficulties.';
    priceError.hidden = false;
    return;
  }
  const previous = priceRows.map((row) => ({ label: row.label.value, time: row.time.value, free: row.free.checked }));
  priceRows = renderPriceRows(count, previous);
  updatePricePreview();
}

function resetPriceBuilder() {
  priceSong.value = '';
  priceBand.value = '';
  priceCommissioner.value = '';
  priceBase.value = '20';
  priceFee.value = '2';
  priceDifficultyCount.value = '4';
  priceRows = renderPriceRows(4);
  priceCopyStatus.textContent = '';
  updatePricePreview();
}

function clearPriceHash() {
  if (window.location.hash === '#price') {
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }
}

function selectPage(page) {
  activePage = page;
  const showingVideos = page === 'videos';
  const showingMods = page === 'mods';
  const showingKits = page === 'kits';
  const showingPrice = page === 'price';
  document.title = showingPrice
    ? 'AlexFDR — Price builder'
    : showingMods
      ? 'AlexFDR — Mods'
      : showingKits
        ? 'AlexFDR — Kits'
        : 'AlexFDR — ParaDB Video Gallery';
  videosPage.hidden = !showingVideos;
  modsPage.hidden = !showingMods;
  kitsPage.hidden = !showingKits;
  pricePage.hidden = !showingPrice;
  toolbar.hidden = showingPrice;
  videosTab.classList.toggle('is-active', showingVideos);
  modsTab.classList.toggle('is-active', showingMods);
  kitsTab.classList.toggle('is-active', showingKits);

  for (const tab of [videosTab, modsTab, kitsTab]) tab.removeAttribute('aria-current');
  if (showingMods) modsTab.setAttribute('aria-current', 'page');
  else if (showingKits) kitsTab.setAttribute('aria-current', 'page');
  else if (showingVideos) videosTab.setAttribute('aria-current', 'page');

  if (showingPrice) {
    pageTitle.textContent = 'Price builder';
    if (!priceRows.length) resetPriceBuilder();
    else updatePricePreview();
  } else if (showingMods) {
    pageTitle.textContent = "AlexFDR's mods";
    searchLabel.textContent = 'Find a mod';
    search.placeholder = 'Search mods…';
    howButton.hidden = true;
    renderMods();
  } else if (showingKits) {
    pageTitle.textContent = "AlexFDR's kits";
    searchLabel.textContent = 'Find a kit';
    search.placeholder = 'Search kits…';
    howButton.hidden = true;
    renderKits();
  } else {
    pageTitle.textContent = "AlexFDR's charts";
    searchLabel.textContent = 'Find a song or artist';
    search.placeholder = 'Search the gallery…';
    howButton.hidden = false;
    renderVideos();
  }
}

videosTab.addEventListener('click', () => { clearPriceHash(); selectPage('videos'); });
modsTab.addEventListener('click', () => { clearPriceHash(); selectPage('mods'); });
kitsTab.addEventListener('click', () => { clearPriceHash(); selectPage('kits'); });
priceBack.addEventListener('click', () => { clearPriceHash(); selectPage('videos'); });
priceForm.addEventListener('submit', (event) => event.preventDefault());
priceSong.addEventListener('input', updatePricePreview);
priceBand.addEventListener('input', updatePricePreview);
priceCommissioner.addEventListener('input', updatePricePreview);
priceBase.addEventListener('input', updatePricePreview);
priceFee.addEventListener('input', updatePricePreview);
priceDifficultyCount.addEventListener('change', syncPriceRowCount);
priceReset.addEventListener('click', resetPriceBuilder);
priceDownload.addEventListener('click', downloadPricePng);
pricingButton.addEventListener('click', () => { window.location.hash = '#price'; });
priceCopy.addEventListener('click', async () => {
  const text = currentPriceLines.map((line) => line.value ? `${line.label}: ${line.value}` : line.label).join('\n');
  try {
    await navigator.clipboard.writeText(text);
    priceCopyStatus.textContent = 'Copied!';
  } catch {
    priceCopyStatus.textContent = 'Clipboard unavailable.';
  }
});

function setMenuOpen(open) {
  menuToggle.setAttribute('aria-expanded', String(open));
  siteMenu.classList.toggle('show', open);
}
menuToggle.addEventListener('click', () => {
  setMenuOpen(menuToggle.getAttribute('aria-expanded') !== 'true');
});
siteMenu.querySelectorAll('a, button').forEach((item) => {
  item.addEventListener('click', () => setMenuOpen(false));
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') setMenuOpen(false);
});
window.addEventListener('resize', () => {
  if (window.innerWidth >= 576) setMenuOpen(false);
}, { passive: true });

function isRefreshCommand(value) {
  const command = String(value || '').trim().toLocaleLowerCase().replace(/\s+/g, '');
  return command === REFRESH_COMMAND || command === 'runupdateloop' || command === 'runupdateloop()';
}

function syncRefreshButton() {
  if (!refreshDataButton) return;
  refreshDataButton.hidden = !isRefreshCommand(search.value);
}

function activeStatusEl() {
  return activePage === 'mods' ? modsStatus : activePage === 'kits' ? kitsStatus : statusEl;
}

function readUpdatingState() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(UPDATING_STATE_KEY) || 'null');
    return Boolean(saved && typeof saved.until === 'number' && saved.until > Date.now());
  } catch {
    return false;
  }
}

function setUpdatingIndicator(active) {
  if (!updatingIndicator) return;
  updatingIndicator.hidden = !active;
  try {
    if (active) {
      sessionStorage.setItem(UPDATING_STATE_KEY, JSON.stringify({ until: Date.now() + UPDATING_STATE_TTL }));
    } else {
      sessionStorage.removeItem(UPDATING_STATE_KEY);
    }
  } catch {
    // Session storage can be unavailable in private browsing; state still works in-page.
  }
}

async function checkSiteUpdating() {
  // GitHub's API is CDN-cached for 60s. Rotating a cache-buster every 90s keeps
  // responses fresh while still allowing ETag/304 revalidation within a bucket.
  const bucket = Math.floor(Date.now() / 90_000);
  if (bucket !== updatingCheckBucket) {
    updatingCheckBucket = bucket;
    updatingEtag = '';
  }
  const url = `${UPDATING_STATUS_URL}&_=${bucket}`;
  const headers = { Accept: 'application/vnd.github+json' };
  if (updatingEtag) headers['If-None-Match'] = updatingEtag;
  try {
    const response = await fetch(url, { headers, cache: 'no-store' });
    if (response.status === 304) {
      // Unchanged status; 304 responses do not count against GitHub's API quota.
      return;
    }
    if (!response.ok) {
      // Keep the last known state on rate limits or errors instead of flickering off.
      return;
    }
    const etag = response.headers.get('ETag');
    if (etag) updatingEtag = etag;
    const payload = await response.json();
    const running = (payload.workflow_runs || []).some((run) => ACTIVE_RUN_STATUSES.has(run.status));
    setUpdatingIndicator(running || Date.now() < manualUpdateUntil);
  } catch {
    // Keep the last known state on network failures.
  }
}

function scheduleUpdatingCheck(immediate = false) {
  if (updatingCheckTimer) clearTimeout(updatingCheckTimer);
  const run = async () => {
    updatingCheckTimer = null;
    if (!document.hidden) await checkSiteUpdating();
    scheduleUpdatingCheck();
  };
  if (immediate) {
    void run();
    return;
  }
  const active = updatingIndicator && !updatingIndicator.hidden;
  updatingCheckTimer = setTimeout(run, active ? 60_000 : 150_000);
}

async function triggerRefresh() {
  if (!refreshDataButton || refreshInFlight) return;
  const statusTarget = activeStatusEl();
  const existing = localStorage.getItem(REFRESH_TOKEN_KEY) || '';
  const token = existing || window.prompt(
    'Enter a GitHub token with Actions: write permission for AlexFDR/AlexFDR_Paradb to trigger a refresh. It is stored only in this browser (localStorage).',
    ''
  );
  if (token === null) return;
  const trimmed = token.trim();
  if (!trimmed) {
    statusTarget.className = 'status error';
    statusTarget.textContent = 'Refresh cancelled: no token provided.';
    return;
  }
  localStorage.setItem(REFRESH_TOKEN_KEY, trimmed);
  refreshInFlight = true;
  refreshDataButton.hidden = false;
  refreshDataButton.disabled = true;
  refreshDataButton.textContent = 'Refreshing...';
  statusTarget.className = 'status';
  statusTarget.textContent = 'Triggering data refresh...';
  try {
    const response = await fetch(`https://api.github.com/repos/${REFRESH_REPO}/actions/workflows/${REFRESH_WORKFLOW}/dispatches`, {
      method: 'POST',
      headers: {
        'Accept': 'application/vnd.github+json',
        'Authorization': `Bearer ${trimmed}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ref: 'main' }),
    });
    if (response.status === 204) {
      manualUpdateUntil = Date.now() + 30_000;
      setUpdatingIndicator(true);
      scheduleUpdatingCheck(true);
      statusTarget.className = 'status';
      statusTarget.textContent = 'Refresh triggered. GitHub Actions is updating data; reload in a minute or two.';
      return;
    }
    let detail = '';
    try {
      const payload = await response.json();
      detail = payload && payload.message ? ` (${payload.message})` : '';
    } catch {}
    if (response.status === 401 || response.status === 403) {
      localStorage.removeItem(REFRESH_TOKEN_KEY);
    }
    statusTarget.className = 'status error';
    statusTarget.textContent = `Could not trigger refresh: HTTP ${response.status}${detail}. Check that the token has Actions workflow permission.`;
  } catch (error) {
    statusTarget.className = 'status error';
    statusTarget.textContent = 'Could not trigger refresh due to a network/browser error.';
    console.error(error);
  } finally {
    refreshInFlight = false;
    refreshDataButton.disabled = false;
    refreshDataButton.textContent = 'Refresh data';
  }
}

function syncHashPage() {
  const hash = window.location.hash;
  if (hash === '#price') selectPage('price');
  else if (hash === '#mods') selectPage('mods');
  else if (hash === '#kits') selectPage('kits');
  else selectPage('videos');
  if (hash === '#how' && !infoDialog.open) infoDialog.showModal();
  else if (hash !== '#how' && infoDialog.open) infoDialog.close();
}
window.addEventListener('hashchange', syncHashPage);
search.addEventListener('input', () => {
  const refreshMode = isRefreshCommand(search.value);
  syncRefreshButton();
  syncPricingButton();
  if (refreshMode) {
    const label = activePage === 'mods' ? 'mods' : activePage === 'kits' ? 'kits' : 'charts';
    const total = activePage === 'mods' ? mods.length : activePage === 'kits' ? kits.length : charts.length;
    count.textContent = `${total} ${total === 1 ? label.slice(0, -1) : label}`;
    const statusTarget = activeStatusEl();
    statusTarget.className = 'status';
    statusTarget.textContent = 'Refresh command detected. Click “Refresh data” (or press Enter) to trigger a GitHub Actions data refresh.';
    return;
  }
  if (activePage === 'mods') renderMods();
  else if (activePage === 'kits') renderKits();
  else renderVideos();
});
search.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && isRefreshCommand(search.value)) {
    event.preventDefault();
    triggerRefresh();
  }
});
refreshDataButton?.addEventListener('click', () => { triggerRefresh(); });
syncRefreshButton();
syncPricingButton();
howButton.addEventListener('click', () => infoDialog.showModal());
closeDialog.addEventListener('click', () => infoDialog.close());
infoDialog.addEventListener('click', (event) => {
  if (event.target === infoDialog) infoDialog.close();
});
window.addEventListener('resize', positionAllPriceTooltips, { passive: true });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) scheduleUpdatingCheck(true);
});
syncHashPage();
setUpdatingIndicator(readUpdatingState());
scheduleUpdatingCheck(true);
loadVideos();
loadMods();
loadKits();
