// Copies David's tasks (lib/my-tasks.js) to the Power Portal, where the Command
// Center's Today tab shows them. One way only: this bot stays the owner of every
// task, and the Portal never changes one.
//
// Each send carries the whole record, so sending a task twice is harmless. The
// weekday run sends all of them, which also repairs any send that failed.
//
// Env: COMMAND_CENTER_KEY, the "claudio" ingest key. Without it nothing is sent.
const URL_INGEST = process.env.COMMAND_CENTER_URL || "https://qrrpclymfbiycpuicyxd.supabase.co/functions/v1/command-center-ingest";
const BATCH = 100; // the most tasks the Portal takes per request
const TIMEOUT_MS = 10000;

// Slack writes links as <url|label>, mentions as <@U123> and escapes & < >.
const plainText = (text) =>
  String(text || "")
    .replace(/<(?:https?:|mailto:)[^|>]*\|([^>]*)>/g, "$1")
    .replace(/<((?:https?:|mailto:)[^>]*)>/g, "$1")
    .replace(/<[@#!][^|>]*\|([^>]*)>/g, "$1")
    .replace(/<@[^>]*>/g, "@someone")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

// The last replace drops half an emoji left by the cut, which the database refuses.
const clip = (text, max) => (text ? plainText(text).slice(0, max).replace(/[\uD800-\uDBFF]$/, "").trim() || null : null);

// The Portal refuses the whole batch over one bad value, so each is checked here.
const isoTime = (at) => {
  const d = new Date(at || NaN);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
// Real calendar days only: 2026-02-30 has the right shape and doesn't exist.
const realDay = (day) => (/^\d{4}-\d{2}-\d{2}$/.test(day || "") && (isoTime(`${day}T00:00:00Z`) || "").startsWith(day) ? day : null);
const httpsLink = (link) => (/^https:\/\/\S+$/.test(link || "") && link.length <= 2000 && URL.canParse(link) ? link : null);

// Our record in the shape the Portal expects, or null when it can't be sent
// (no text, or no valid date: a made-up date would skew the weekly chart).
function toPortal(t) {
  const title = clip(t.task, 300);
  const open = t.status === "open";
  const receivedAt = isoTime(t.createdAt);
  const closedAt = open ? null : isoTime(t.closedAt);
  if (!t.id || !title || !receivedAt || (!open && !closedAt)) return null;
  return {
    external_id: t.id,
    title,
    requested_by: clip(t.requestedBy, 120),
    origin: t.origin || "meeting",
    meeting_title: clip(t.meeting, 300),
    meeting_date: realDay(t.meetingDate),
    link: httpsLink(t.link),
    due_date: realDay(t.due),
    status: t.status,
    received_at: receivedAt,
    closed_at: closedAt,
  };
}

// Never throws: the Portal being down must not break the reminder or a button.
async function pushTasks(tasks, { log = console.log } = {}) {
  const key = process.env.COMMAND_CENTER_KEY;
  if (!key) return { sent: 0, failed: 0 };
  const rows = tasks.map(toPortal).filter(Boolean);
  if (rows.length < tasks.length) log(`Portal tasks: ${tasks.length - rows.length} incomplete task(s) not sent`);
  let sent = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    try {
      const res = await fetch(URL_INGEST, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-ingest-key": key },
        body: JSON.stringify({ action: "upsert_tasks", tasks: chunk }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      sent += chunk.length;
    } catch (err) {
      log(`Portal tasks: couldn't send ${chunk.length} task(s): ${err.message}`);
    }
  }
  return { sent, failed: rows.length - sent };
}

module.exports = { pushTasks, toPortal, plainText };
