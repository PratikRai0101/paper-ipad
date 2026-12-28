#!/usr/bin/env node
/**
 * Zero-dependency stdio MCP relay for Paper for iPad (port 4318).
 * Passes every JSON-RPC message to the iPad's Streamable HTTP endpoint unchanged, so the tools always match the app.
 * Needs the per-session Bearer token shown in Paper for iPad's "MCP live" modal.
 *
 * Usage:
 *   PAPER_MCP_TOKEN=paper_xxxx node scripts/paper-ipad-mcp.mjs <IPAD_LAN_IP> [PORT]
 *   node scripts/paper-ipad-mcp.mjs <IPAD_LAN_IP> <SESSION_TOKEN>
 */

import readline from 'node:readline';

const host = process.argv[2] || process.env.PAPER_IPAD_HOST || '127.0.0.1';
const arg3 = process.argv[3] || '';
const isPortArg = /^\d+$/.test(arg3);
const port = isPortArg ? arg3 : (process.env.PAPER_IPAD_PORT || '4318');
const token = (!isPortArg && arg3) ? arg3 : (process.argv[4] || process.env.PAPER_MCP_TOKEN || '');
const baseUrl = `http://${host}:${port}`;

// Longer than the iPad's own 120s tool limit, so its error arrives instead of ours
const REQUEST_TIMEOUT_MS = 130_000;
const CLOSE_TIMEOUT_MS = 2_000;

let sessionId = null;
let protocolVersion = null;
/** The client's own handshake, repeated if the iPad no longer knows the session (e.g. Paper was reopened). */
let initializeMessage = null;
let reconnecting = null;

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function headers() {
  const h = { Accept: 'application/json, text/event-stream' };
  if (token) h.Authorization = `Bearer ${token}`;
  if (sessionId) h['Mcp-Session-Id'] = sessionId;
  if (protocolVersion) h['MCP-Protocol-Version'] = protocolVersion;
  return h;
}

function post(body) {
  return fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { ...headers(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
}

/** Reads the JSON-RPC messages in a response, whether it came as plain JSON or as an event stream. */
async function readMessages(res) {
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text}`);
  if (res.status === 202 || !text.trim()) return [];
  if (!res.headers.get('content-type')?.includes('text/event-stream')) return [JSON.parse(text)];
  return text.split(/\r?\n\r?\n/)
    .map((event) => event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n'))
    .filter(Boolean)
    .map((data) => JSON.parse(data));
}

async function initialize(message) {
  sessionId = null;
  protocolVersion = null;
  const res = await post(message);
  const replies = await readMessages(res);
  sessionId = res.headers.get('mcp-session-id');
  protocolVersion = replies.find((r) => r.result?.protocolVersion)?.result.protocolVersion ?? null;
  initializeMessage = message;
  return replies;
}

async function relay(message) {
  // The session ID is unset while reconnecting, so a request sent now would go out without one.
  // A new handshake doesn't depend on the old one, so it goes ahead even if that failed.
  if (reconnecting) await (message.method === 'initialize' ? reconnecting.catch(() => {}) : reconnecting);
  if (message.method === 'initialize') return initialize(message);
  const usedSession = sessionId;
  let res = await post(message);
  if (res.status === 404 && usedSession && initializeMessage) {
    await res.body?.cancel();
    if (sessionId === usedSession) {
      reconnecting ??= initialize(initializeMessage)
        .catch((err) => {
          sessionId = usedSession; // Still unknown to the iPad, so the next request tries to reconnect again
          throw err;
        })
        .finally(() => { reconnecting = null; });
    }
    await reconnecting;
    res = await post(message);
  }
  return readMessages(res);
}

function describeError(err) {
  const cause = err?.cause?.code || err?.cause?.message;
  return `Could not reach Paper for iPad at ${baseUrl}: ${err?.message || err}${cause ? ` (${cause})` : ''}`;
}

async function handle(message) {
  try {
    (await relay(message)).forEach(send);
  } catch (err) {
    // JSON-RPC 2.0: never reply to notifications (messages without an `id`) or to responses
    const requests = (Array.isArray(message) ? message : [message])
      .filter((m) => m && m.method && m.id !== undefined && m.id !== null);
    if (!requests.length) process.stderr.write(`${describeError(err)}\n`);
    for (const { id } of requests) send({ jsonrpc: '2.0', id, error: { code: -32000, message: describeError(err) } });
  }
}

const inFlight = new Set();
let handshake = Promise.resolve();
let closing = false;

/** Lets running requests finish when `drain` is set, then ends the session on the iPad. */
async function close(drain) {
  if (closing) return;
  closing = true;
  if (drain) await Promise.allSettled([...inFlight]);
  if (sessionId) {
    try {
      await fetch(`${baseUrl}/mcp`, { method: 'DELETE', headers: headers(), signal: AbortSignal.timeout(CLOSE_TIMEOUT_MS) });
    } catch {}
  }
  // Exit only after stdout is flushed, or a large last reply could be cut off
  process.stdout.write('', () => process.exit(0));
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  // Everything after `initialize` waits for the session ID it returns; other requests run side by side
  const task = handshake.then(() => handle(message));
  if (message?.method === 'initialize') handshake = task;
  inFlight.add(task);
  task.finally(() => inFlight.delete(task));
});

rl.on('close', () => close(true));
process.on('SIGINT', () => close(false));
process.on('SIGTERM', () => close(false));
