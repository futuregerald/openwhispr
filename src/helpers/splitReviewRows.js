import { cutReportAt, firstLineInTime, timeOrder, timePositionOfIndex } from "./lineCut.js";
import { partOf } from "./lineSplit.js";

const identityOf = (row) => `${row.lineIndex}\u0000${row.text}`;

export function rowsFromCuts(cuts, previous = []) {
  const kept = new Map(previous.map((row) => [identityOf(row), row.checked]));
  return [...cuts]
    .sort((left, right) => left.lineIndex - right.lineIndex)
    .map((cut) => ({ ...cut, checked: kept.get(identityOf(cut)) ?? true }));
}

export function toggleRow(rows, lineIndex) {
  return rows.map((row) =>
    row.lineIndex === lineIndex ? { ...row, checked: !row.checked, touched: true } : row
  );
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

const LONG_GAP_SECONDS = 120;
const EPOCH_MS_FLOOR = 1e9;

const reviewRowOf = (candidate) => ({
  ...candidate,
  checked: candidate.detected === true,
  touched: false,
  state: "queued",
  verdict: null,
  quoteBefore: null,
  quoteAfter: null,
  suggestion: null,
  evidence: false,
  titleInput: "",
});

const byPosition = (left, right) => left.position - right.position;

export function rowsFromCandidates(candidates) {
  return (Array.isArray(candidates) ? candidates : []).map(reviewRowOf).sort(byPosition);
}

const initialTickOf = (row) => row.detected === true;

const modelTickOf = (row, event) => (event.state === "checking" ? row.checked : initialTickOf(row));

export function applyVerdict(row, event) {
  const shown =
    event.state === "checking"
      ? { ...row, state: "checking" }
      : {
          ...row,
          state: event.state,
          verdict: event.verdict ?? null,
          quoteBefore: event.quoteBefore ?? null,
          quoteAfter: event.quoteAfter ?? null,
          suggestion: event.title ?? null,
          evidence: event.evidence === true,
        };
  return { ...shown, checked: row.touched ? row.checked : modelTickOf(row, event) };
}

export function setRowTitle(rows, lineIndex, title) {
  return rows.map((row) => (row.lineIndex === lineIndex ? { ...row, titleInput: title } : row));
}

export function setRowWindow(rows, lineIndex, window) {
  return rows.map((row) => (row.lineIndex === lineIndex ? { ...row, window } : row));
}

export function freeze(rows, firstTitle) {
  const ticked = rows.filter((row) => row.checked).sort(byPosition);
  return Object.freeze({
    cuts: Object.freeze(
      ticked.map((row) =>
        Object.freeze({
          lineIndex: row.lineIndex,
          expectedText: row.text,
          title: String(row.titleInput ?? "").trim(),
        })
      )
    ),
    rows: Object.freeze(ticked.map((row) => Object.freeze({ ...row }))),
    kept: Object.freeze(
      rows
        .filter((row) => row.detected && !row.checked)
        .sort(byPosition)
        .map((row) => Object.freeze({ ...row }))
    ),
    firstTitle: String(firstTitle ?? "").trim(),
  });
}

const unitOf = (ordered) =>
  ordered.filter((entry) => Number.isFinite(entry.stamp) && entry.stamp > EPOCH_MS_FLOOR).length >=
  2
    ? "epoch-ms"
    : "relative-seconds";

export function addManualRow(rows, segments, lineIndex, clockMs) {
  const list = Array.isArray(segments) ? segments : [];
  if (rows.some((row) => row.lineIndex === lineIndex)) return { rows, added: false };
  if (!Number.isInteger(lineIndex) || !list[lineIndex]) return { rows, added: false };
  const position = timePositionOfIndex(list, lineIndex);
  if (position < 1) return { rows, added: false };

  const ordered = timeOrder(list);
  const unit = unitOf(ordered);
  const divisor = unit === "epoch-ms" ? 1000 : 1;
  const stamp = ordered[position].stamp;
  const gapSeconds = (stamp - ordered[position - 1].stamp) / divisor;
  const atMs =
    unit === "epoch-ms" ? stamp : Number.isFinite(clockMs) ? clockMs + stamp * 1000 : null;
  const row = {
    ...reviewRowOf({
      position,
      lineIndex,
      text: typeof list[lineIndex].text === "string" ? list[lineIndex].text : "",
      atSeconds: unit === "epoch-ms" ? (stamp - ordered[0].stamp) / divisor : stamp,
      atMs,
      gapSeconds,
      reasons: gapSeconds >= LONG_GAP_SECONDS ? ["long-gap"] : [],
      score: 0,
      detected: false,
      contentBacked: false,
      window: null,
    }),
    checked: true,
    touched: true,
    state: "not-checked",
    manual: true,
  };
  return { rows: [...rows, row].sort(byPosition), added: true };
}

export function partsPreview(segments, rows, clockMs) {
  const list = Array.isArray(segments) ? segments : [];
  const positions = rows.filter((row) => row.checked).map((row) => row.position);
  const report = cutReportAt(list, positions);
  if (report.pieces.length === 0) return [];
  const zero = report.pieces[0].startsAt;
  return report.pieces.map((piece) => {
    const first = list[firstLineInTime(list, piece.indices)];
    return {
      ...partOf(piece, report.unit, clockMs, zero),
      firstText: typeof first?.text === "string" ? first.text : "",
    };
  });
}

export function lineIdentityKey(transcript) {
  let parsed = null;
  try {
    parsed = JSON.parse(transcript);
  } catch {
    parsed = null;
  }
  if (!Array.isArray(parsed)) return `raw\u0000${String(transcript ?? "")}`;
  return timeOrder(parsed)
    .map((entry) => `${entry.stamp}\u0001${parsed[entry.index]?.text ?? ""}`)
    .join("\u0002");
}
