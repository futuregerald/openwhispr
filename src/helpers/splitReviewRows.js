const identityOf = (row) => `${row.lineIndex}\u0000${row.text}`;

export function rowsFromCuts(cuts, previous = []) {
  const kept = new Map(previous.map((row) => [identityOf(row), row.checked]));
  return [...cuts]
    .sort((left, right) => left.lineIndex - right.lineIndex)
    .map((cut) => ({ ...cut, checked: kept.get(identityOf(cut)) ?? true }));
}

export function toggleRow(rows, lineIndex) {
  return rows.map((row) => (row.lineIndex === lineIndex ? { ...row, checked: !row.checked } : row));
}

export function chosenCuts(rows) {
  return rows
    .filter((row) => row.checked)
    .map((row) => ({ lineIndex: row.lineIndex, expectedText: row.text }));
}

export function partCountOf(rows) {
  return rows.filter((row) => row.checked).length + 1;
}

export function silenceParts(seconds) {
  const whole = Math.max(0, Math.floor(seconds));
  const days = Math.floor(whole / 86400);
  const hours = Math.floor((whole % 86400) / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  if (days > 0) return { unit: "daysHours", days, hours };
  if (hours > 0) return { unit: "hoursMinutes", hours, minutes };
  return { unit: "minutes", minutes: Math.round(whole / 60) };
}

export function elapsedLabel(seconds) {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = String(Math.floor((whole % 3600) / 60)).padStart(2, "0");
  const secs = String(whole % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${minutes}:${secs}` : `${minutes}:${secs}`;
}

export function cutTimeLabel(row, formatClock) {
  const offset = elapsedLabel(row.atSeconds);
  return row.atMs != null ? `${offset} · ${formatClock(row.atMs)}` : offset;
}
