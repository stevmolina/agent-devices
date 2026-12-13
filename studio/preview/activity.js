// Open local previews, not provider leases or CPU time.
export function activity(sessions, now, limit) {
  // Expand from a one-minute window to one hour as the project gains history.
  const oldest = sessions.reduce((t, s) => Math.min(t, s.started), now);
  const minutes = sessions.length
    ? [1, 5, 15, 60].find((n) => now - oldest < n * 60000) || 60
    : 60;
  const start = now - minutes * 60000;
  const changes = new Map();
  function record(time, delta) {
    if (time > now) return;
    const at = Math.max(time, start);
    changes.set(at, (changes.get(at) || 0) + delta);
  }
  for (const s of sessions) {
    if (s.ended && s.ended <= start) continue;
    record(s.started, 1);
    if (s.ended) record(s.ended, -1);
  }
  let open = 0,
    peak = limit;
  const points = [...changes.keys()]
    .sort((a, b) => a - b)
    .map((t) => {
      open += changes.get(t);
      peak = Math.max(peak, open);
      return [Math.round((t - start) / (minutes * 60)), open];
    });
  const path =
    "M0 100" +
    points
      .map(([x, n]) => "H" + x + "V" + (100 - (n * 100) / peak).toFixed(2))
      .join("") +
    "H1000";
  return { open, peak, path, minutes };
}
export function elapsed(start, end) {
  const minutes = Math.max(0, Math.floor((end - start) / 60000));
  return [Math.floor(minutes / 60), minutes % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
