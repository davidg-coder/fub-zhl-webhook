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

const clip = (text, max) => (text ? plainText(text).slice(0, max) || null : null);

// Our record in the shape the Portal expects, or null when it can't be sent
// (no text, or closed without a date: a made-up date would skew the weekly chart).
function toPortal(t) {
  const title = clip(t.task, 300);
  const open = t.status === "open";
  if (!title || !t.createdAt || (!open && !t.closedAt)) return null;
  return {
    external_id: t.id,
    title,
    requested_by: clip(t.requestedBy, 120),
    origin: t.origin || "meeting",
    meeting_title: clip(t.meeting, 300),
    meeting_date: t.meetingDate || null,
    link: /^https:\/\//.test(t.link || "") ? t.link : null,
    due_date: t.due || null,
    status: t.status,
    received_at: new Date(t.createdAt).toISOString(),
    closed_at: open ? null : new Date(t.closedAt).toISOString(),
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
