export const minute = 60_000;
export const hour = 60 * minute;
export const end = Date.parse('2026-12-22T20:40:00Z');
export const zone = 'America/Los_Angeles';

export const hops = [
  { id: 'router', name: 'Router', address: '192.168.86.1', baseline: 1.2, jitter: 0.3, color: '#188469' },
  { id: 'modem', name: 'Modem', address: '192.168.100.1', baseline: 2.7, jitter: 0.6, color: '#6170cc' },
  { id: 'isp', name: 'Comcast First Hop', short: 'Comcast hop', address: '96.120.x.x', baseline: 18.4, jitter: 1.5, color: '#b74762' },
  { id: 'cf', name: 'Cloudflare', address: '1.1.1.1', baseline: 21.3, jitter: 1.4, color: '#1d7899' },
  { id: 'google', name: 'Google', address: '8.8.8.8', baseline: 24.6, jitter: 1.8, color: '#8a54a7' },
];

export const causes = {
  wan: { label: 'Comcast / WAN', color: '#bb3d50' },
  wifi: { label: 'Local Wi-Fi', color: '#a46414' },
  modem: { label: 'Modem', color: '#7754ae' },
  sleep: { label: 'Monitor Asleep', color: '#687777' },
};

const events = (cause, rows) => rows.map(([ago, duration, loss, peak, rssi]) => ({
  id: `${cause}-${ago}`, cause, start: end - ago * minute, duration, loss, peak, rssi,
  stop: end - ago * minute + duration * 1000,
}));

const sleep = events('sleep', [[943, 33 * 60, 0, 0], [6620, 67 * 60, 0, 0]]);
export const scenarios = {
  wan: {
    title: 'The dropouts start at Comcast.',
    grade: 'Degraded',
    quality: 'Short dropouts can freeze calls.',
    connection: 'Wired Ethernet',
    summary: ({ count, period }) => `Comcast dropped ${count} times in the last ${period}; your router and modem had no packet loss.`,
    next: 'Ask Comcast to check the first hop and escalate to its line or plant team.',
    incidents: events('wan', [
      [108, 270, 42, 186], [237, 230, 31, 114], [370, 265, 59, 208],
      [689, 165, 23, 90], [1083, 310, 65, 172], [1321, 200, 34, 142],
      [2012, 245, 40, 152], [2978, 433, 61, 217], [3314, 122, 28, 103],
      [4716, 190, 48, 166], [5841, 198, 37, 111], [7482, 260, 57, 192],
      [8105, 161, 31, 147], [9301, 250, 49, 173],
    ]),
    gaps: sleep,
  },
  wifi: {
    title: 'Your Wi-Fi is dropping out.',
    grade: 'Poor',
    quality: 'Weak signal and roaming can interrupt calls.',
    connection: 'Wi-Fi',
    summary: ({ count, period }) => `Weak signal and mesh roaming disrupted your local Wi-Fi ${count} times in the last ${period}; packet loss starts at your router.`,
    next: 'Try a wired connection or move closer to your primary mesh node, then compare the results.',
    incidents: events('wifi', [
      [58, 195, 46, 178, -81], [321, 320, 64, 234, -84], [584, 123, 28, 128, -77],
      [819, 366, 71, 246, -85], [1232, 214, 51, 162, -80],
      [2101, 202, 42, 135, -79], [4162, 137, 35, 107, -77], [6100, 482, 82, 251, -88],
      [8775, 191, 55, 148, -82],
    ]),
    gaps: sleep,
  },
  modem: {
    title: 'The modem link is unstable.',
    grade: 'Degraded',
    quality: 'Link drops can cut audio mid-call.',
    connection: 'Wired Ethernet',
    summary: ({ count, period }) => `The modem or its link to your router dropped ${count} times in the last ${period}, while your router stayed reachable.`,
    next: 'Check the Ethernet connection between your router and modem, then ask support to check modem signal and link logs.',
    incidents: events('modem', [
      [129, 285, 44, 167], [415, 196, 37, 118], [760, 340, 62, 216], [1158, 251, 49, 155],
      [2481, 331, 50, 169], [4180, 244, 41, 140], [7937, 203, 33, 127],
    ]),
    gaps: sleep,
  },
  healthy: {
    title: 'Your connection is healthy.',
    grade: 'Good',
    quality: 'Stable latency and no packet loss.',
    connection: 'Wired Ethernet',
    summary: ({ period }) => `Your home network and Comcast stayed stable with no detected dropouts in the last ${period}.`,
    next: 'No escalation is needed. Keep monitoring to capture evidence when a slowdown happens.',
    incidents: [],
    gaps: [],
  },
};

const timeFormatter = (timeZone, options) => new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', ...options });
const localClock = timeFormatter(zone, { hour: '2-digit', minute: '2-digit' });
const axisClock = timeFormatter(zone, { hour: 'numeric', minute: '2-digit', hour12: true });
const localDate = timeFormatter(zone, { month: 'short', day: 'numeric' });
const localDay = timeFormatter(zone, { weekday: 'short', day: 'numeric' });
const localFull = timeFormatter(zone, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });

export const localTime = (time) => `${localDate.format(time)} · ${localClock.format(time)}`;
export const localTimestamp = (time) => localFull.format(time);
export const utcTime = (time) => new Date(time).toISOString().slice(11, 16) + ' UTC';
export const utcTimestamp = (time) => new Date(time).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
export const tick = (time, hours) => hours === 24 ? axisClock.format(time) : localDay.format(time);
export const periodName = (hours) => hours === 24 ? '24 hours' : '7 days';

export function durationText(seconds) {
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor(seconds % 3600 / 60);
  const secs = seconds % 60;
  return [hrs && `${hrs}h`, mins && `${mins}m`, secs && `${secs}s`].filter(Boolean).join(' ') || '0s';
}

export function lossAt(event, hop) {
  if (!event || event.cause === 'sleep') return 0;
  const first = { wifi: 0, modem: 1, wan: 2 }[event.cause];
  return hop >= first ? event.loss : 0;
}

export function rangeFor(key, hours) {
  const scenario = scenarios[key];
  const start = end - hours * hour;
  const overlaps = (event) => event.stop > start && event.start < end;
  const incidents = scenario.incidents.filter(overlaps);
  const gaps = scenario.gaps.filter(overlaps);
  const totalDuration = incidents.reduce((total, event) => total + event.duration, 0);
  const period = periodName(hours);
  return { start, end, hours, period, incidents, gaps, totalDuration, scenario, diagnosis: scenario.summary({ count: incidents.length, period }) };
}

export function dailyLoss(key, hop) {
  const { incidents, gaps } = rangeFor(key, 24);
  const timeMeasured = 24 * 3600 - gaps.reduce((total, event) => total + event.duration, 0);
  return incidents.reduce((total, event) => total + event.duration * lossAt(event, hop), 0) / timeMeasured;
}

export function chartSamples(range) {
  const samples = new Set(Array.from({ length: 241 }, (_, i) => range.start + (range.end - range.start) * i / 240));
  const events = [...range.incidents, ...range.gaps];
  for (const event of events) {
    const midpoint = (event.start + event.stop) / 2;
    const padding = event.cause === 'sleep' ? 1 : range.hours / 24 * 2 * minute;
    for (const time of [event.start - padding, event.start, midpoint, event.stop - 1, event.stop, event.stop + padding]) {
      if (time >= range.start && time <= range.end) samples.add(time);
    }
  }
  return [...samples].sort((a, b) => a - b).map((time) => {
    const event = events.find((item) => time >= item.start && time < item.stop);
    return {
      time, event,
      values: event?.cause === 'sleep' ? [] : hops.map((hop, i) => {
        const loss = lossAt(event, i);
        const wave = time / minute;
        const noise = Math.sin(wave * .75 + i * 1.2) * .53 + Math.cos(wave * .16 + i * 1.1) * .56;
        const baseline = hop.baseline + noise * hop.jitter;
        const peakFactor = 1 - Math.abs(time - (event?.start + event?.stop) / 2) / (event?.duration * 1000);
        return { loss, latency: loss ? baseline + (event.peak - baseline) * peakFactor * (1 - (4 - i) * .025) : baseline };
      }),
    };
  });
}

export function traceNote(event) {
  switch (event.cause) {
    case 'wan': return 'Home targets responded. Loss starts at the Comcast hop and continues to both public targets.';
    case 'wifi': return `The Wi-Fi signal fell to ${event.rssi} dBm during a mesh roam. Loss starts at the router and carries through all downstream targets.`;
    case 'modem': return 'The router responded normally. The separately probed modem was the first target showing loss.';
    default: return 'There were no probe samples during this interval. A gap is not a measured outage.';
  }
}

export function traceSnapshot(event) {
  const rows = [
    ['1.', hops[0].address, 0],
    ['2.', hops[2].address, 2],
    ['3.', '1.1.1.1', 3],
    ['—', '192.168.100.1 (probe)', 1],
    ['—', '8.8.8.8 (probe)', 4],
  ];
  const lines = rows.map(([route, address, i]) => {
    const loss = lossAt(event, i);
    const avg = loss ? Math.round(event.peak * (.4 + i * .025)) : hops[i].baseline;
    const worst = loss ? Math.round(event.peak * (1 - (4 - i) * .025)) : hops[i].baseline + hops[i].jitter * 2;
    return `${route.padEnd(4)}${address.padEnd(24)}${`${loss.toFixed(1)}%`.padStart(7)}${'100'.padStart(6)}${avg.toFixed(1).padStart(8)}${worst.toFixed(1).padStart(8)}`;
  });
  return `$ mtr -n -r -c 100 1.1.1.1   [simulated snapshot]\n${utcTimestamp(event.start)}\n\nHop Host                      Loss%   Snt  Avg ms  Max ms\n${lines.slice(0, 3).join('\n')}\n\nIndependent targets (not traceroute hops)\n${lines.slice(3).join('\n')}${event.rssi ? `\n\nWi-Fi: ${event.rssi} dBm · Mesh roam: Living Room → Hallway` : ''}`;
}
