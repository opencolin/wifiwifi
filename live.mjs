const path = window.location.pathname;
export const slug = /^\/p\/([a-z0-9-]+)\/?$/.exec(path)?.[1];
export const demo = path === '/demo' || path === '/demo/';
export const overview = !slug && !demo;
const $ = (query) => document.querySelector(query);
const selector = $('#probe-selector');
const install = $('#install-dialog');
const creator = $('#create-dialog');
const installToken = $('#install-token');
const tokenMemory = new Map();
let directory = [];
let currentInstall;

export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

export async function loadJson(url, options) {
  const response = await fetch(url, { cache: 'no-store', ...options });
  const body = await response.json().catch(() => null);
  if (!response.ok || body === null) {
    const error = new Error(body?.error || `Request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return body;
}

export function loadDashboard(hours, signal) {
  return loadJson(`/api/probes/${slug}/dashboard?range=${hours === 24 ? '24h' : '7d'}`, { signal });
}

async function directoryRefresh() {
  try {
    directory = await loadJson('/api/probes');
    selector.innerHTML = '<option value="">Switch probe</option>' + directory.map((probe) => (
      `<option value="${esc(probe.slug)}">${esc(probe.label)}</option>`
    )).join('');
    selector.value = slug || '';
    if (!overview) return;
    $('#probe-list').innerHTML = directory.map((probe) => {
      const status = probe.online ? 'Online' : probe.last_seen_at ? 'Offline' : 'Waiting for heartbeat';
      return `<a class="probe-card" href="/p/${esc(probe.slug)}">
        <span class="badge ${probe.online ? 'healthy' : 'sleep'}"><span class="dot"></span>${status}</span>
        <h3>${esc(probe.label)}</h3><p>${esc(probe.location || 'Location not specified')}</p>
        <span class="probe-card-link">Open dashboard <span aria-hidden="true">→</span></span>
      </a>`;
    }).join('') + `<button type="button" class="probe-card create-card" data-create><span aria-hidden="true">+</span><strong>Create New Probe</strong><small>Monitor another network</small></button>`;
  } catch (error) {
    if (overview) $('#probe-list').textContent = `Could not load live probes. ${error.message}`;
  }
}

function shellQuote(token) {
  return `'${token.replaceAll("'", "'\\''")}'`;
}

function showInstallText() {
  const url = window.location.origin;
  const token = installToken.value.trim();
  const shown = shellQuote(token || '<TOKEN>');
  const command = `curl -fsSL ${url}/agent.py -o wifiwifi-agent.py && python3 wifiwifi-agent.py --url ${url} --token ${shown}`;
  $('#install-command').textContent = command;
  $('#install-prompt').textContent = `On a Mac or Linux machine connected to this network, set up WifiWifi for probe "${currentInstall}" at ${url}. ${token ? 'Keep the token private.' : 'Replace <TOKEN> with the private token for this probe.'}\n\nDownload and review the collector, then run it and keep it running:\n${command}\n\nThe agent sends a real heartbeat, then POSTs measured rollups to ${url}/api/ingest using the probe token. After startup, confirm measurements appear at ${url}/p/${currentInstall}. Do not send demo data or expose the token.`;
}

function openInstall(probeSlug, created = false) {
  currentInstall = probeSlug;
  installToken.value = tokenMemory.get(probeSlug) || '';
  $('#install-location').textContent = `Probe: ${probeSlug}. Run the collector on the network you want to measure.`;
  $('#install-note').textContent = created
    ? 'Save this token now. It will not be shown again after leaving this page.'
    : 'Get the seed token from the instance operator, or paste the token saved at creation. Public dashboards never expose it.';
  const open = $('#open-new-probe');
  open.hidden = !created;
  open.href = `/p/${probeSlug}`;
  showInstallText();
  install.showModal();
}

async function setupCopy(button) {
  const src = document.getElementById(button.dataset.installCopy);
  try {
    await navigator.clipboard.writeText(src.textContent);
    $('#announcement').textContent = 'Copied to clipboard.';
    const label = button.dataset.installCopy === 'install-prompt' ? 'Copy prompt' : 'Copy command';
    button.textContent = 'Copied!';
    setTimeout(() => { button.textContent = label; }, 1500);
  } catch {
    const range = document.createRange();
    range.selectNodeContents(src);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    $('#announcement').textContent = 'Clipboard unavailable. The installation text is selected for manual copy.';
  }
}

export function initLive() {
  $('#live-navigation').hidden = false;
  if (demo) {
    $('#overview-link').textContent = 'Live Probes';
    $('#live-navigation a[href="/demo"]').hidden = true;
    $('#live-navigation [data-create]').hidden = true;
    return;
  }
  $('.demo-pill').hidden = true;
  $('.scenario').hidden = true;
  selector.hidden = overview;
  $('#range-control').hidden = overview;
  $('#overview').hidden = !overview;
  if (slug) $('#dashboard [data-install]').hidden = false;
  directoryRefresh();
  setInterval(directoryRefresh, 30_000);
  selector.onchange = () => {
    if (selector.value) window.location.assign(`/p/${selector.value}`);
  };
  document.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (button?.matches('[data-install]') && slug) openInstall(slug);
    if (button?.matches('[data-install-copy]')) setupCopy(button);
    if (button?.matches('[data-create]')) creator.showModal();
  });
  installToken.oninput = showInstallText;
  install.addEventListener('close', () => {
    installToken.value = '';
    $('#install-prompt').textContent = '';
    $('#install-command').textContent = '';
  });
  $('#create-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const message = $('#create-message');
    const submit = form.querySelector('[type="submit"]');
    message.textContent = '';
    submit.disabled = true;
    try {
      const probe = await loadJson('/api/probes', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Probe-Create-Key': values.get('key') },
        body: JSON.stringify({ label: values.get('label'), location: values.get('location') }),
      });
      tokenMemory.set(probe.slug, probe.token);
      creator.close();
      form.reset();
      openInstall(probe.slug, true);
      directoryRefresh();
    } catch (error) {
      message.textContent = error.message;
      if (error.status === 401) $('#create-key-label').hidden = false;
    } finally {
      submit.disabled = false;
    }
  });
}
