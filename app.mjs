import {
  causes as demoCauses, chartSamples, dailyLoss, durationText, hops, hour, localTime as demoTime,
  localTimestamp as demoTimestamp, lossAt, rangeFor, tick as demoTick,
  traceNote as demoNote, traceSnapshot as demoTrace, utcTime, utcTimestamp,
} from './demo-data.mjs';
import { demo, esc, initLive, loadDashboard, slug } from './live.mjs';

const state = { scenario: 'wan', hours: 24, filter: 'all', selected: null, tab: 'chat', expanded: new Set() };
const $ = (selector, parent = document) => parent.querySelector(selector);
const $$ = (selector, parent = document) => [...parent.querySelectorAll(selector)];
const range = () => slug ? state.live : rangeFor(state.scenario, state.hours);
const causes = slug ? {
  ...demoCauses, wan: { ...demoCauses.wan, label: 'ISP / WAN' },
  wifi: { ...demoCauses.wifi, label: 'Local Wi-Fi / LAN' }, sleep: { ...demoCauses.sleep, label: 'No data' },
  upstream: { label: 'Upstream / unconfirmed', color: '#5166a1' },
} : demoCauses;
const browserTime = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const browserTimestamp = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' });
const browserClock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const browserDay = new Intl.DateTimeFormat('en-US', { weekday: 'short', day: 'numeric' });
const localTime = (time) => slug ? browserTime.format(time) : demoTime(time);
const localTimestamp = (time) => slug ? browserTimestamp.format(time) : demoTimestamp(time);
const tick = (time, hours) => slug ? (hours === 24 ? browserClock : browserDay).format(time) : demoTick(time, hours);
const eventLoss = (event, i) => slug ? event.losses[i] : lossAt(event, i);
const traceNote = (event) => slug ? event.note : demoNote(event);
const traceSnapshot = (event) => slug ? event.trace : demoTrace(event);
const report = $('#report');
const timeline = $('#timeline');
const chart = { width: 1120, height: 346, left: 64, right: 1100, top: 31, bottom: 310 };
const icons = {
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8m-8 4h6"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  router: '<rect x="3" y="12" width="18" height="8" rx="2"/><path d="M7 12V5m10 7V5m-9 11h.01m4 0h.01"/>',
  modem: '<rect x="6" y="3" width="12" height="18" rx="2"/><path d="M10 7h4m-4 4h4m-4 6h.01"/>',
  isp: '<path d="M4 21V8l8-5 8 5v13M2 21h20M9 21v-4h6v4M9 10h.01m6 0h.01m-6 3h.01m6 0h.01"/>',
  internet: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  wifi: '<path d="M3 8a15 15 0 0 1 18 0M6 12a10 10 0 0 1 12 0m-9 4a5 5 0 0 1 6 0m-3 4h.01"/>',
  ethernet: '<rect x="4" y="4" width="16" height="11" rx="2"/><path d="M8 15v3h8v-3m-4 3v3M8 9v2m4-2v2m4-2v2"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  call: '<rect x="3" y="6" width="12" height="12" rx="2"/><path d="m15 10 6-3v10l-6-3"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 4H6a2 2 0 0 0-2 2v10"/>',
  terminal: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
};
const icon = (name) => `<svg class="icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
const badge = (cause) => `<span class="badge ${cause}"><span class="dot"></span>${causes[cause].label}</span>`;
const percent = (loss) => loss == null ? '—' : `${Number(loss.toFixed(2))}%`;
const ms = (value) => value == null ? '—' : `${value.toFixed(1)}<small> ms</small>`;
const windowText = (view) => `${localTimestamp(view.start)} → ${localTimestamp(view.end)}`;
const reportButton = (label, kind = 'button-dark') => `<button type="button" class="button ${kind}" data-report>${icon('file')}${label}${icon('arrow')}</button>`;

function renderVerdict(view) {
  const { scenario, incidents, totalDuration, diagnosis } = view;
  const live = Boolean(slug);
  const waiting = live && view.status === 'waiting';
  const cause = live ? view.verdict.cause : state.scenario;
  const wifi = live ? view.probe.connection_type === 'wifi' : cause === 'wifi';
  const health = cause === 'healthy';
  const legend = waiting ? 'NOT CONNECTED' : health
    ? (live && !view.samples.length ? 'NO SAMPLES' : 'NO INCIDENTS DETECTED')
    : `${live ? 'LIKELY FAULT' : 'FAULT DETECTED'} / ${causes[cause].label.toUpperCase()}`;
  const provider = live ? view.probe.isp_name || 'ISP not identified' : 'Comcast';
  const asn = live ? view.probe.isp_asn : 'AS7922';
  $('#window-label').innerHTML = live
    ? `<span class="dot ${view.probe.online ? '' : 'dim'}"></span> ${view.probe.online ? 'Online' : waiting ? 'Not connected' : 'Offline'} · refreshes every 30s`
    : `<span class="dot"></span> ${localTime(view.start)} — ${localTime(view.end)} PT`;
  $('#verdict').dataset.cause = waiting ? 'waiting' : cause;
  $('#verdict').innerHTML = `
    <div class="verdict-main">
      <div class="verdict-copy">
        <div class="verdict-label mono"><span class="dot"></span>${legend}</div>
        <h2 id="verdict-title">${esc(scenario.title)}</h2>
        <p>${esc(diagnosis)}</p>
        ${waiting ? `<button type="button" class="button button-lime" data-install>${icon('terminal')}Install via OpenClaw / Agent${icon('arrow')}</button>` : reportButton('Generate ISP Evidence Report', 'button-lime')}
      </div>
      ${waiting ? '<div class="waiting-steps"><span><b>01</b> Open the installation instructions</span><span><b>02</b> Run the collector on this network</span><span><b>03</b> Watch for your first heartbeat</span></div>' : `<div class="verdict-stats" aria-label="Incident summary">
        <div><span class="hero-number mono">${String(incidents.length).padStart(2, '0')}</span><span>Detected dropouts</span></div>
        <div><span class="hero-number mono">${durationText(totalDuration)}</span><span>Total time affected</span></div>
      </div>`}
    </div>
    ${waiting ? '' : `<div class="status-chips">
      <span class="status-chip">${icon(wifi ? 'wifi' : 'ethernet')}<span>${esc(scenario.connection)}</span></span>
      <span class="status-chip">${icon('isp')}<span>${esc(provider)} ${asn ? `<small>${esc(asn)}</small>` : ''}</span></span>
      <span class="status-chip quality" data-grade="${esc(scenario.grade.toLowerCase())}">${icon('call')}<span>Call quality: <strong>${esc(scenario.grade)}</strong><small>${esc(scenario.quality)}</small></span></span>
      <span class="status-chip">${icon('clock')}<span>Last seen <small>${localTimestamp(live ? Date.parse(view.probe.last_seen_at) : view.end)}</small></span></span>
    </div>`}`;
}

function renderPath(view) {
  const firstAffected = { wifi: 0, modem: 1, wan: 2, healthy: 5 }[state.scenario];
  const nodes = [...hops.slice(0, 3), { ...hops[3], id: 'internet', name: 'Internet', address: '1.1.1.1 · 8.8.8.8' }];
  const pathNodes = slug ? view.nodes : nodes.map((hop, i) => {
    const status = i === firstAffected ? 'Fault point' : i > firstAffected ? 'Affected' : 'Healthy';
    const statusClass = i === firstAffected ? state.scenario : i > firstAffected ? 'affected' : 'healthy';
    const latency = i === 3 ? (hop.baseline + hops[4].baseline) / 2 : hop.baseline;
    const jitter = i === 3 ? (hop.jitter + hops[4].jitter) / 2 : hop.jitter;
    return { ...hop, latency, jitter, loss: dailyLoss(state.scenario, i), status, statusClass };
  });
  const cards = pathNodes.map((hop) => `<article class="node reveal">
      <div class="node-top"><span class="node-icon">${icon(hop.id)}</span><span class="badge ${esc(hop.statusClass)}"><span class="dot"></span>${esc(hop.status)}</span></div>
      <h3>${esc(hop.name)}</h3><p class="node-address mono">${esc(hop.address || 'No measured address')}</p>
      <dl class="node-metrics">
        <div><dt>Latency</dt><dd>${ms(hop.latency)}</dd></div>
        <div><dt>24h loss</dt><dd class="${hop.loss ? 'has-loss' : ''}">${percent(hop.loss)}</dd></div>
        <div><dt>Jitter</dt><dd>${ms(hop.jitter)}</dd></div>
      </dl>
    </article>`);
  if (slug) $('#path-aside').innerHTML = `<span class="dot"></span> ${view.probe.online ? 'Latest recorded sample' : 'Monitor offline · last recorded sample'}`;
  $('#path').innerHTML = `
    <div class="path-side"><div class="side-label"><span class="side-index mono">A</span> Your side <span class="side-rule"></span></div><div class="nodes">${cards.slice(0, 2).join('')}</div></div>
    <div class="handoff" aria-hidden="true">${icon('arrow')}<span>HANDOFF</span></div>
    <div class="path-side"><div class="side-label"><span class="side-index mono">B</span> ISP / Internet side <span class="side-rule"></span></div><div class="nodes">${cards.slice(2).join('')}</div></div>`;
  const note = $('#signal-note');
  const rssi = pathNodes[0]?.rssi;
  note.hidden = slug ? rssi == null : state.scenario !== 'wifi';
  if (!note.hidden) {
    note.innerHTML = slug
      ? `${icon('wifi')} <strong>${rssi} dBm</strong><span>Latest recorded Wi-Fi signal strength.</span>`
      : `${icon('wifi')} <strong>${view.incidents[0].rssi} dBm at last drop</strong><span>Mesh roam: Living Room → Hallway. The router was the first target to lose packets.</span>`;
  }
}

function chartX(time, view) {
  return chart.left + (time - view.start) / (view.end - view.start) * (chart.right - chart.left);
}

function latencyPath(samples, i, x, y) {
  let drawing = false;
  return samples.map((sample) => {
    if (sample.values[i]?.latency == null) {
      drawing = false;
      return '';
    }
    const point = `${drawing ? 'L' : 'M'}${x(sample.time).toFixed(2)},${y(sample.values[i].latency).toFixed(2)}`;
    drawing = true;
    return point;
  }).join('');
}

function trackMarkup(samples, view, group) {
  const x = (time) => chartX(time, view);
  const y = (value) => group.bottom - value / group.max * (group.bottom - group.top);
  const grid = group.ticks.map((value) => `
    <line class="grid-line" x1="${chart.left}" y1="${y(value)}" x2="${chart.right}" y2="${y(value)}"/>
    <text class="axis-label" x="${chart.left - 10}" y="${y(value) + 4}" text-anchor="end">${value} ms</text>`).join('');
  const allLines = group.hops.map((i) => `
    <path class="latency-line" stroke="${hops[i].color}" d="${latencyPath(samples, i, x, y)}"/>`).join('');
  const marks = slug ? samples.map((sample) => ({
    time: sample.time, loss: Math.max(0, ...group.hops.map((i) => sample.values[i]?.loss || 0)), color: '#a2374c',
  })) : view.incidents.map((event) => ({
    time: (event.start + event.stop) / 2, loss: Math.max(...group.hops.map((i) => eventLoss(event, i))), color: causes[event.cause].color,
  }));
  const bars = marks.map(({ time, loss, color }) => {
    if (!loss) return '';
    const center = x(time);
    const barHeight = loss * .18;
    return `<rect class="loss-bar" x="${center - 2}" width="4" y="${group.loss - barHeight}" height="${barHeight}" rx="1" fill="${color}"/>`;
  }).join('');
  const recent = slug ? group.hops.map((i) => {
    const last = samples.findLast((sample) => sample.values[i]?.latency != null);
    return last ? `<circle cx="${x(last.time)}" cy="${y(last.values[i].latency)}" r="2.6" fill="${hops[i].color}"/>` : '';
  }).join('') : '';
  return `
    <text class="track-title" x="${chart.left}" y="${group.top - 17}">${group.label}</text>
    ${grid}${allLines}${recent}
    <line class="loss-guide" x1="${chart.left}" y1="${group.loss}" x2="${chart.right}" y2="${group.loss}"/>
    <text class="axis-label" x="${chart.left - 10}" y="${group.loss + 4}" text-anchor="end">Loss %</text>
    ${bars}`;
}

function renderChart(view) {
  const samples = slug ? view.samples : chartSamples(view);
  const x = (time) => chartX(time, view);
  const bands = [...view.incidents, ...view.gaps].sort((a, b) => a.start - b.start);
  const tickHours = view.hours === 24 ? 4 : 24;
  const ticks = [];
  for (let time = Math.ceil(view.start / (tickHours * hour)) * tickHours * hour; time < view.end; time += tickHours * hour) ticks.push(time);
  const mainGrid = ticks.map((time) => {
    const left = x(time);
    return `<line class="time-guide" x1="${left}" y1="${chart.top}" x2="${left}" y2="${chart.bottom}"/>
      <text class="axis-label" x="${left}" y="338" text-anchor="middle">${tick(time, view.hours)}</text>`;
  }).join('');
  const localPeak = view.incidents.some((event) => event.cause === 'wifi' || event.cause === 'modem');
  const scale = (indexes, fallback) => {
    const peak = slug ? samples.reduce((high, sample) => Math.max(high, ...indexes.map((i) => sample.values[i]?.latency || 0)), 0) : fallback;
    const step = slug ? Math.max(4, Math.ceil(peak / 12) * 4) : fallback / 3;
    return { max: step * 3, ticks: [0, step, step * 2, step * 3], hops: indexes };
  };
  const top = { label: 'Your side', top: 31, bottom: 113, loss: 141, ...scale([0, 1], localPeak ? 270 : 12) };
  const bottom = { label: 'ISP / Internet side', top: 193, bottom: 275, loss: 307, ...scale([2, 3, 4], 270) };
  const hopName = (hop) => slug && hop.id === 'isp' ? 'ISP hop' : hop.short || hop.name;
  $('#chart-legend').innerHTML = `<div class="series-legend">${hops.map((hop) => `<span><i style="--series:${hop.color}"></i>${hopName(hop)}${hop.id === 'cf' || hop.id === 'google' ? ` <small>${hop.address}</small>` : ''}</span>`).join('')}</div><button class="inspect-link" type="button" id="inspect-chart"${samples.length ? '' : ' disabled'}>Inspect with keyboard <kbd>←</kbd> <kbd>→</kbd></button>`;
  timeline.innerHTML = `
    <svg viewBox="0 0 ${chart.width} ${chart.height}" class="chart-svg" aria-hidden="true">
      ${mainGrid}${trackMarkup(samples, view, top)}${trackMarkup(samples, view, bottom)}
      <line class="track-divider" x1="${chart.left}" y1="161" x2="${chart.right}" y2="161"/>
      <line id="crosshair" class="crosshair" x1="${chart.left}" x2="${chart.left}" y1="${chart.top}" y2="${chart.bottom}" visibility="hidden"/>
    </svg>
    <div class="bands">${bands.map((event) => {
      const start = event.band_start ?? event.start;
      const stop = event.band_stop ?? event.stop;
      const center = x((start + stop) / 2);
      const width = x(stop) - x(start);
      return `<button type="button" class="band ${event.cause}" data-band="${event.id}" aria-label="${causes[event.cause].label}, ${localTimestamp(event.start)}, ${durationText(event.duration)}" aria-pressed="${state.selected === event.id}" style="--x:${center / chart.width * 100}%;--w:${width / chart.width * 100}%"><span></span></button>`;
    }).join('')}</div>
    ${samples.length ? '' : '<div class="chart-empty">No recorded samples in this window.</div>'}
    <div class="chart-tooltip" id="chart-tooltip" aria-hidden="true" hidden></div>`;
  $('#incident-legend').innerHTML = `<div class="band-legend">${Object.keys(causes).map((cause) => `<span><i class="${cause}"></i>${causes[cause].label}</span>`).join('')}</div><span>${slug ? 'Local time' : 'Pacific time'} · Loss bars show the highest loss per track</span>`;

  const crosshair = $('#crosshair');
  const tooltip = $('#chart-tooltip');
  const scroll = timeline.parentElement;
  let inspectIndex = 0;

  function showSample(index, trackY, chosenEvent) {
    inspectIndex = index;
    const sample = samples[index];
    if (!sample && !chosenEvent) return;
    const event = chosenEvent ?? sample?.event;
    const time = chosenEvent && slug ? ((chosenEvent.band_start ?? chosenEvent.start) + (chosenEvent.band_stop ?? chosenEvent.stop)) / 2 : sample.time;
    const position = x(time);
    crosshair.setAttribute('x1', position);
    crosshair.setAttribute('x2', position);
    crosshair.setAttribute('visibility', 'visible');
    tooltip.innerHTML = `
      <div class="tip-time mono">${localTimestamp(time)} · ${utcTime(time)}</div>
      ${event ? badge(event.cause) : ''}
      ${event?.cause === 'sleep' ? `<p>${slug ? 'No samples in this interval.' : 'No samples. The monitor was asleep.'}</p>` : `<div class="tip-grid"><span></span><small>Latency</small><small>Loss</small>${hops.map((hop, i) => {
        const value = sample?.values[i];
        return `<span><i style="--series:${hop.color}"></i>${hopName(hop)}</span><b>${value?.latency == null ? '—' : `${value.latency.toFixed(1)} ms`}</b><b>${percent(value?.loss)}</b>`;
      }).join('')}</div>`}`;
    tooltip.hidden = false;
    const width = timeline.clientWidth;
    const px = position / chart.width * width;
    const leftEdge = scroll.scrollLeft;
    const rightEdge = leftEdge + scroll.clientWidth;
    const tooltipRight = px + 12;
    const tooltipLeft = tooltipRight + tooltip.offsetWidth <= rightEdge ? tooltipRight : px - tooltip.offsetWidth - 12;
    tooltip.style.left = `${Math.max(leftEdge + 4, Math.min(tooltipLeft, rightEdge - tooltip.offsetWidth - 4))}px`;
    tooltip.style.top = `${trackY < timeline.clientHeight * .55 ? 12 : Math.max(12, timeline.clientHeight - tooltip.offsetHeight - 20)}px`;
  }

  function clearTip() {
    tooltip.hidden = true;
    crosshair.setAttribute('visibility', 'hidden');
  }

  function nearestIndex(time) {
    return samples.reduce((best, sample, i) => Math.abs(sample.time - time) < Math.abs(samples[best].time - time) ? i : best, 0);
  }

  function showBand(id, trackY = 0) {
    const event = bands.find((item) => item.id === id);
    if (event) showSample(nearestIndex(((event.band_start ?? event.start) + (event.band_stop ?? event.stop)) / 2), trackY, event);
  }

  timeline.onpointermove = (e) => {
    if (e.pointerType === 'touch' || !samples.length) return;
    const rect = timeline.getBoundingClientRect();
    const px = (e.clientX - rect.left) / rect.width * chart.width;
    const py = (e.clientY - rect.top) / rect.height * chart.height;
    if (px < chart.left || px > chart.right || py < chart.top || py > chart.bottom) return clearTip();
    const band = e.target.closest('[data-band]');
    if (band) return showBand(band.dataset.band, e.clientY - rect.top);
    const time = view.start + (view.end - view.start) * (px - chart.left) / (chart.right - chart.left);
    showSample(nearestIndex(time), e.clientY - rect.top);
  };
  timeline.onpointerleave = clearTip;
  timeline.onfocusin = (e) => { if (e.target.dataset.band) showBand(e.target.dataset.band); };
  timeline.onfocusout = clearTip;
  timeline.onclick = (e) => {
    const band = e.target.closest('[data-band]');
    if (!band) return;
    focusIncident(band.dataset.band, 'chart');
    if (band.classList.contains('sleep')) showBand(band.dataset.band);
  };
  const inspect = $('#inspect-chart');
  const inspectSample = (index) => {
    const px = x(samples[index].time) / chart.width * timeline.clientWidth;
    if (px > scroll.scrollLeft + scroll.clientWidth - 30 || px < scroll.scrollLeft + 30) scroll.scrollLeft = px - scroll.clientWidth / 2;
    showSample(index, 0);
    const { time, event, values } = samples[index];
    $('#announcement').textContent = `${localTimestamp(time)}. ${event ? causes[event.cause].label + '. ' : ''}${values.map((value, i) => value ? `${hopName(hops[i])} ${value.latency == null ? 'latency unavailable' : `${value.latency.toFixed(1)} milliseconds`}, ${percent(value.loss)} loss` : `${hopName(hops[i])}: no sample`).join('; ')}`;
  };
  inspect.onclick = () => inspectSample(inspectIndex);
  inspect.onkeydown = (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const index = { ArrowLeft: inspectIndex - 1, ArrowRight: inspectIndex + 1, Home: 0, End: samples.length - 1 }[e.key];
    inspectSample(Math.min(samples.length - 1, Math.max(0, index)));
  };
  inspect.onblur = clearTip;
}

function renderLog(view) {
  const incidents = view.incidents.filter((event) => state.filter === 'all' || state.filter === event.cause);
  $$('.filters button').forEach((button) => button.setAttribute('aria-pressed', button.dataset.filter === state.filter));
  $('#incident-count').textContent = `${incidents.length} ${incidents.length === 1 ? 'incident' : 'incidents'}${state.filter === 'all' ? ' in this window' : ` of ${view.incidents.length}`}`;
  $('#incident-rows').innerHTML = incidents.map((event) => `
    <tr data-event="${event.id}"${state.selected === event.id ? ' class="selected"' : ''}>
      <th scope="row"><button type="button" class="row-time" data-focus aria-pressed="${state.selected === event.id}" title="Focus incident on timeline">
        <span class="mono">${slug ? localTimestamp(event.start) : `${localTime(event.start)} PT`}</span><small class="mono">${slug ? utcTimestamp(event.start) : utcTime(event.start)}</small></button></th>
      <td class="mono">${durationText(event.duration)}</td>
      <td>${badge(event.cause)}</td>
      <td class="mono ${eventLoss(event, 0) == null ? '' : eventLoss(event, 0) ? 'has-loss' : 'zero-loss'}">${percent(eventLoss(event, 0))}</td>
      <td class="mono ${eventLoss(event, 2) ? 'has-loss' : ''}">${percent(eventLoss(event, 2))}</td>
      <td class="mono">${event.peak == null ? '—' : `${event.peak} ms`}</td>
      <td><button class="trace-button" type="button" data-trace aria-expanded="${state.expanded.has(event.id)}" aria-controls="trace-${event.id}">${icon('terminal')}<span>${state.expanded.has(event.id) ? 'Hide trace' : 'View trace'}</span></button></td>
    </tr>
    <tr class="trace-row" id="trace-${event.id}"${state.expanded.has(event.id) ? '' : ' hidden'}><td colspan="7"><div class="trace-content"><p>${esc(traceNote(event))}</p>${traceSnapshot(event) ? `<pre>${esc(traceSnapshot(event))}</pre>` : '<p>No trace snapshot was captured for this incident.</p>'}</div></td></tr>`).join('');
  const empty = $('#incident-empty');
  empty.hidden = Boolean(incidents.length);
  empty.innerHTML = state.filter === 'all'
    ? `${icon('check')}<strong>No incidents in this window</strong><p>${slug ? 'There are no recorded incidents in the selected period.' : 'No packet loss was detected in the selected period.'}</p>`
    : `<strong>No ${causes[state.filter].label} incidents</strong><p>Choose All to see incidents from every cause.</p>`;
}

function focusIncident(id, source) {
  state.selected = id;
  let row = $(`[data-event="${id}"]`);
  const isSleep = id.startsWith('sleep-');
  if (!row && !isSleep && source === 'chart') {
    state.filter = 'all';
    renderLog(range());
    row = $(`[data-event="${id}"]`);
  }
  $$('.band').forEach((band) => band.setAttribute('aria-pressed', band.dataset.band === id));
  $$('[data-event]').forEach((item) => {
    const selected = item.dataset.event === id;
    item.classList.toggle('selected', selected);
    $('[data-focus]', item).setAttribute('aria-pressed', selected);
  });
  if (isSleep) {
    $('#announcement').textContent = 'Unobserved interval selected. No outage was inferred and there is no incident log row.';
    return;
  }
  const target = source === 'chart' ? $('[data-focus]', row) : source === 'row' ? $(`[data-band="${id}"]`) : null;
  if (target) {
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

function drafts(view) {
  if (slug) return view.drafts;
  const { incidents, totalDuration, period, diagnosis, scenario } = view;
  const timestamps = incidents.map((event) => `${localTimestamp(event.start)} (${utcTimestamp(event.start)}, ${durationText(event.duration)})`);
  const isWan = state.scenario === 'wan';
  const alibi = isWan
    ? 'My wired router (192.168.86.1) and modem (192.168.100.1) had 0% packet loss during every outage. Loss began at the Comcast first hop (96.120.x.x) and continued to both 1.1.1.1 and 8.8.8.8.'
    : incidents.length ? traceNote(incidents[0]) : 'The router, modem, Comcast hop, and both public targets showed no packet loss.';
  const fixture = 'DEMO ONLY — simulated measurements, not for submission.';
  const chat = isWan
    ? `Hi Comcast, my monitor recorded ${incidents.length} Comcast-side outages in the last ${period}, totaling ${durationText(totalDuration)}. ${alibi}\n\nCan you escalate to Tier 2 and check the first hop and serving node? Please share a ticket number.`
    : `Hi Comcast, I’m sharing a connection monitor summary. ${diagnosis} ${alibi}\n\n${scenario.next}`;
  const fcc = isWan
    ? `I am requesting assistance with recurring interruptions to my Comcast fixed broadband service. From ${windowText(view)}, my Ethernet-connected monitor recorded ${incidents.length} interruptions totaling ${durationText(totalDuration)}. ${alibi}\n\nI request that Comcast investigate the affected first hop and serving infrastructure, provide a ticket number, and respond with its findings and remediation plan.`
    : `My monitoring window was ${windowText(view)}. ${diagnosis} ${alibi}\n\nThese measurements do not establish a Comcast outage. I would not submit a provider complaint based on this evidence alone. ${scenario.next}`;
  const log = timestamps.length ? `\n\n${isWan ? 'Outage' : 'Incident'} start times:\n${timestamps.map((stamp) => `• ${stamp}`).join('\n')}` : '';
  const summary = `${fixture}\n\nWifiWifi — ISP Evidence Report\n${windowText(view)}\n${diagnosis}\n${alibi}${log}`;
  return { chat: `${fixture}\n\n${chat}${log}`, fcc: `${fixture}\n\n${fcc}${log}`, report: summary };
}

function renderAction(view) {
  const panel = $('#action-content');
  const print = state.tab === 'report';
  const fcc = state.tab === 'fcc';
  const canEscalate = slug ? view.drafts.can_escalate : state.scenario === 'wan';
  $('#action-title').textContent = slug ? (view.probe.isp_name ? `Send this to ${view.probe.isp_name}` : 'Share the evidence') : 'Send this to Comcast';
  $('#action-intro').textContent = canEscalate ? 'Turn the incident log into something support can act on.' : view.scenario.next;
  $$('.tabs button').forEach((button) => {
    const selected = button.dataset.tab === state.tab;
    button.setAttribute('aria-selected', selected);
    button.tabIndex = selected ? 0 : -1;
  });
  panel.setAttribute('aria-labelledby', `tab-${state.tab}`);
  panel.innerHTML = `
    <div class="action-meta">
      <div><h3>${print ? 'Evidence packet' : fcc ? 'Complaint draft' : 'Message for support'}</h3>
      <p>${print ? 'A clean handoff with a dated incident table and any available trace.' : fcc ? (slug ? 'Review and add your account and service details before filing.' : 'For the FCC Consumer Complaint Center. Replace this demo evidence before filing.') : (slug ? 'Review the measured evidence before sharing with support.' : 'Copy into a support chat when you have real evidence.')}</p></div>
      <div class="action-buttons">
        ${print ? reportButton('Open printable report') : ''}
        <button type="button" class="button ${print ? 'button-plain' : 'button-dark'}" data-copy>${icon('copy')}<span>${print ? 'Copy summary' : 'Copy text'}</span></button>
      </div>
    </div>
    ${print ? `<div class="report-preview">${icon('file')}<div><strong>WifiWifi / ISP Evidence Report</strong><p>${view.incidents.length} incidents · ${durationText(view.totalDuration)} affected · ${windowText(view)}</p></div></div>` : '<pre class="draft" tabindex="0"></pre>'}
    ${fcc && canEscalate ? '<p class="fcc-link">File with real evidence at <a href="https://consumercomplaints.fcc.gov/" target="_blank" rel="noopener noreferrer">consumercomplaints.fcc.gov</a>.</p>' : ''}`;
  if (!print) $('.draft').textContent = drafts(view)[state.tab];
}

function openReport() {
  const view = range();
  const example = view.incidents.find(traceSnapshot);
  const provider = slug ? [view.probe.isp_name, view.probe.isp_asn].filter(Boolean).join(' ') || 'Not identified' : 'Comcast AS7922';
  const routerLoss = slug ? view.nodes[0].loss : dailyLoss(state.scenario, 0);
  $('#report-content').innerHTML = `
    <div class="report-masthead"><span>WifiWifi.</span><span>${slug ? 'LIVE MONITOR / MEASURED DATA' : 'DEMO / SIMULATED DATA'}</span></div>
    <h2 id="report-title">ISP Evidence Report</h2>
    <p class="report-date">${slug ? `${esc(view.probe.label)} · ` : ''}${windowText(view)}</p>
    <div class="report-summary"><h3>${esc(view.scenario.title)}</h3><p>${esc(view.diagnosis)}</p><p>${esc(view.scenario.next)}</p></div>
    <dl class="report-metrics">
      <div><dt>Provider</dt><dd>${esc(provider)}</dd></div>
      <div><dt>Connection</dt><dd>${esc(view.scenario.connection)}</dd></div>
      <div><dt>Incidents / duration</dt><dd>${view.incidents.length} / ${durationText(view.totalDuration)}</dd></div>
      <div><dt>Router loss, latest 24h</dt><dd>${percent(routerLoss)}</dd></div>
    </dl>
    <h3>Incident record</h3>
    ${view.incidents.length ? `<table class="report-table"><thead><tr><th>Start (local / UTC)</th><th>Duration</th><th>Culprit</th><th>Router loss</th><th>ISP loss</th><th>Peak</th></tr></thead>
    <tbody>${view.incidents.map((event) => `<tr><th scope="row">${localTimestamp(event.start)}<small>${utcTimestamp(event.start)}</small></th><td>${durationText(event.duration)}</td><td>${causes[event.cause].label}</td><td>${percent(eventLoss(event, 0))}</td><td>${percent(eventLoss(event, 2))}</td><td>${event.peak == null ? '—' : `${event.peak} ms`}</td></tr>`).join('')}</tbody></table>` : '<p>No incidents were detected in this window.</p>'}
    ${example ? `<section class="report-trace"><h3>Representative trace</h3><p>${esc(traceNote(example))}</p><pre>${esc(traceSnapshot(example))}</pre></section>` : ''}
    <p class="report-disclaimer">${slug ? 'Attribution is inferred from measured probes; unobserved intervals are not counted as outages.' : 'Simulated data for product demonstration. Do not submit as real outage evidence. Unobserved intervals are not counted as outages.'}</p>`;
  report.showModal();
}

function render() {
  const view = range();
  if (!view) return;
  $$('[data-period]').forEach((button) => button.setAttribute('aria-pressed', Number(button.dataset.period) === state.hours));
  $$('.measured').forEach((section) => { section.hidden = view.status === 'waiting'; });
  renderVerdict(view);
  if (view.status === 'waiting') return;
  renderPath(view);
  renderChart(view);
  renderLog(view);
  renderAction(view);
}

function updateWindow() {
  state.filter = 'all';
  state.selected = null;
  state.expanded.clear();
  if (slug) refreshLive(true);
  else render();
}

let pendingRefresh;
async function refreshLive(interactive = false) {
  if (pendingRefresh && !interactive) return;
  pendingRefresh?.abort();
  const request = new AbortController();
  pendingRefresh = request;
  const message = $('#live-message');
  if (interactive) {
    $$('[data-period]').forEach((button) => button.setAttribute('aria-pressed', Number(button.dataset.period) === state.hours));
    message.hidden = false;
    message.textContent = 'Loading live measurements…';
  }
  try {
    const data = await loadDashboard(state.hours, request.signal);
    state.live = {
      ...data, diagnosis: data.verdict.description,
      scenario: {
        title: data.verdict.title, next: data.verdict.next,
        connection: { ethernet: 'Wired Ethernet', wifi: 'Wi-Fi' }[data.probe.connection_type] || 'Connection type unknown',
        grade: data.call_quality.grade, quality: data.call_quality.explanation,
      },
    };
    $('#page-title').textContent = data.probe.label;
    document.title = `${data.probe.label} — WifiWifi`;
    $('#page-description').textContent = data.probe.location ? `${data.probe.location} · Live network diagnostics` : 'Live network diagnostics';
    message.hidden = true;
    $('#verdict').hidden = false;
    if (!interactive && document.querySelector('dialog[open]')) return;
    const focus = document.activeElement;
    const id = focus?.dataset.band || focus?.closest('[data-event]')?.dataset.event;
    const target = focus?.matches('[data-band]') ? '[data-band]' : focus?.matches('[data-trace]') ? '[data-trace]' : '[data-focus]';
    const chartScroll = timeline.parentElement.scrollLeft;
    render();
    timeline.parentElement.scrollLeft = chartScroll;
    if (id) {
      const replacement = target === '[data-band]' ? $(`[data-band="${id}"]`) : $(`[data-event="${id}"] ${target}`);
      replacement?.focus({ preventScroll: true });
    }
  } catch (error) {
    if (error.name === 'AbortError') return;
    message.hidden = false;
    message.textContent = state.live ? `Showing the last available data. ${error.message}` : error.message;
    if (!state.live) $('#verdict').hidden = true;
  } finally {
    if (pendingRefresh === request) pendingRefresh = null;
  }
}

async function copyText(button) {
  const text = drafts(range())[state.tab];
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.className = 'visually-hidden';
    document.body.append(area);
    area.select();
    let copied;
    try { copied = document.execCommand('copy'); } catch { copied = false; }
    area.remove();
    button.focus();
    if (!copied) {
      $('.action-meta p').textContent = 'Clipboard unavailable. You can select and copy the text manually.';
      if (!$('.draft')) {
        const draft = document.createElement('pre');
        draft.className = 'draft';
        draft.tabIndex = 0;
        draft.textContent = text;
        $('#action-content').append(draft);
      }
      $('.draft').focus();
      return;
    }
  }
  $('span', button).textContent = 'Copied!';
  $('#announcement').textContent = 'Copied to clipboard.';
  clearTimeout(copyText.timer);
  copyText.timer = setTimeout(() => {
    $('span', button).textContent = button.closest('#action-content') && state.tab === 'report' ? 'Copy summary' : 'Copy text';
  }, 1800);
}

$('#scenario').addEventListener('change', (e) => {
  state.scenario = e.target.value;
  updateWindow();
});

document.addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (button?.matches('[data-period]')) {
    state.hours = Number(button.dataset.period);
    updateWindow();
  } else if (button?.matches('[data-filter]')) {
    state.filter = button.dataset.filter;
    if (range()) renderLog(range());
  } else if (button?.matches('[data-tab]')) {
    state.tab = button.dataset.tab;
    renderAction(range());
  } else if (button?.matches('[data-report]')) {
    openReport();
  } else if (button?.matches('[data-copy]')) {
    copyText(button);
  } else if (button?.matches('#print-report')) {
    window.print();
  } else {
    const row = e.target.closest('[data-event]');
    if (!row) return;
    const id = row.dataset.event;
    if (button?.matches('[data-trace]')) {
      const open = !state.expanded.has(id);
      if (open) state.expanded.add(id);
      else state.expanded.delete(id);
      button.setAttribute('aria-expanded', open);
      $('span', button).textContent = open ? 'Hide trace' : 'View trace';
      $(`#trace-${id}`).hidden = !open;
      focusIncident(id, 'trace');
    } else {
      focusIncident(id, 'row');
    }
  }
});

$('.tabs').addEventListener('keydown', (e) => {
  const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
  if (!keys.includes(e.key)) return;
  const tabs = $$('.tabs button');
  const from = tabs.indexOf(e.target);
  if (from < 0) return;
  e.preventDefault();
  const index = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: tabs.length - 1 }[e.key];
  const selected = tabs[(index + tabs.length) % tabs.length];
  selected.click();
  selected.focus();
});

initLive();
if (demo || slug) $('#dashboard').hidden = false;
if (slug) {
  $('#page-title').textContent = 'Live probe';
  $('#page-description').textContent = 'Loading connection status.';
  $('#dashboard-footer').textContent = 'Live probe · Only measured telemetry · Dashboard refreshes every 30s';
  $('#verdict').hidden = true;
  $$('.measured').forEach((section) => { section.hidden = true; });
  $$('[data-filter="wan"]')[0].textContent = 'ISP / WAN';
  refreshLive(true);
  setInterval(refreshLive, 30_000);
} else if (demo) {
  render();
}
