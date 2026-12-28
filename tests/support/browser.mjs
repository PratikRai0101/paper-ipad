/**
 * Runs WebEngine in headless Chrome with no npm packages: a static server, a small DevTools Protocol client,
 * and a stand-in for the native iPad host. Needs Node 22+ (global WebSocket) and Chrome (or CHROME_PATH).
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_ROOT = process.env.WEB_ROOT || fileURLToPath(new URL('../../WebEngine/', import.meta.url));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png' };
const CHROME_PATHS = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
];

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findChrome() {
  const found = process.env.CHROME_PATH || CHROME_PATHS.find((p) => existsSync(p));
  if (!found) throw new Error('Chrome not found. Install Google Chrome or set CHROME_PATH.');
  return found;
}

async function startServer() {
  const server = http.createServer(async (req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(WEB_ROOT, rel === '/' ? 'index.html' : rel);
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

/** Answers the app's messages the way CanvasViewController + ProjectStore do, with replies always asynchronous. */
function installHost(options) {
  localStorage.setItem('paperpad.onboarded', '1');
  const folder = (name) => {
    const safe = String(name ?? '').trim().replace(/[^A-Za-z0-9._ -]/gu, '-').trim();
    return !safe || /^\.+$/.test(safe) ? null : safe;
  };
  const host = {
    folder,
    disk: { ...options.disk }, // folder -> state JSON
    log: [],
    holdRenames: false,
    held: [],
    ignoreOpens: false
  };
  window.__host = host;
  const reply = (method, ...args) => setTimeout(() => window.__paperBridge[method](...args), 0);
  const save = (m) => {
    const key = folder(m.name);
    if (key) host.disk[key] = m.stateJSON;
    else reply('showToast', `Invalid project name "${m.name}".`);
  };
  const list = () => JSON.stringify(Object.keys(host.disk).map((name) => ({ name, updatedAt: 1 })));
  const load = (name) => {
    const key = folder(name);
    const state = host.disk[key];
    if (state === undefined) return false;
    let stored;
    try { stored = JSON.parse(state).name; } catch {}
    reply('restoreProject', state, stored && folder(stored) === key ? stored : key);
    return true;
  };
  const rename = (m) => {
    const from = folder(m.oldName);
    const to = folder(m.newName);
    if (!to) return reply('renameFailed', m.oldName, 'Invalid project name');
    if (from !== to) {
      if (to in host.disk) return reply('renameFailed', m.oldName, `A project named "${to}" already exists.`);
      if (from in host.disk) {
        host.disk[to] = host.disk[from];
        delete host.disk[from];
      }
    }
    return reply('renameSucceeded', m.newName);
  };
  host.release = () => { host.holdRenames = false; host.held.splice(0).forEach(rename); };
  const handlers = {
    engineReady: () => {
      if (options.launch === 'none') return;
      if (options.launch && load(options.launch)) return;
      reply('enableAutoSave');
    },
    saveProject: save,
    shareHTML: save,
    renameProject: (m) => (host.holdRenames ? host.held.push(m) : rename(m)),
    captureThumbnailAndGoHome: (m) => {
      if (m.stateJSON) save(m);
      setTimeout(() => window.__paperBridge.enterProjectsHome(list()), 20);
    },
    listProjects: () => reply('receiveProjectsList', list()),
    openProject: (m) => { if (!host.ignoreOpens && !load(m.name)) reply('openNewProject', m.name); },
    deleteProject: (m) => { delete host.disk[folder(m.name)]; reply('receiveProjectsList', list()); }
  };
  window.webkit = {
    messageHandlers: {
      paperNative: {
        postMessage: (raw) => {
          const m = JSON.parse(JSON.stringify(raw));
          host.log.push(m);
          handlers[m.type]?.(m);
        }
      }
    }
  };
}

const KEYS = { Enter: ['Enter', 13], Escape: ['Escape', 27] };

class Page {
  constructor(send, targetId, contextId) {
    this.send = send;
    this.targetId = targetId;
    this.contextId = contextId;
    this.errors = [];
  }

  /** Runs `fn` in the page and returns its (awaited, JSON-cloned) result */
  async run(fn, ...args) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
      expression: `(${fn})(...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  }

  async waitFor(fn, ...args) {
    const deadline = Date.now() + 12000;
    for (;;) {
      const value = await this.run(fn, ...args);
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${fn}`);
      await sleep(25);
    }
  }

  /** A real mouse click, so focus and blur happen exactly as they do for a user */
  async click(selector) {
    const point = await this.waitFor((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + Math.min(r.height / 2, 40);
      const hit = document.elementFromPoint(x, y);
      return hit && (el.contains(hit) || hit.contains(el)) ? { x, y } : null;
    }, selector);
    await this.mouse('mousePressed', point.x, point.y);
    await this.mouse('mouseReleased', point.x, point.y);
  }

  mouse(type, x, y) {
    const down = type !== 'mouseReleased';
    return this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: down ? 1 : 0, clickCount: 1 });
  }

  type(text) { return this.send('Input.insertText', { text }); }

  async press(name) {
    const [key, code] = KEYS[name];
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code });
  }
}

export async function launchBrowser() {
  const server = await startServer();
  const profile = await mkdtemp(path.join(tmpdir(), 'paperpad-chrome-'));
  const proc = spawn(findChrome(), [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--no-sandbox', '--disable-dev-shm-usage',
    '--enable-unsafe-swiftshader', '--window-size=1366,1024',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', // Only local files: no fonts or anything else from the network
    'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Chrome did not start:\n${stderr}`)), 30000);
    proc.once('error', reject);
    proc.once('exit', (code) => reject(new Error(`Chrome exited with ${code}:\n${stderr}`)));
    proc.stderr.on('data', (chunk) => {
      stderr += chunk;
      const url = stderr.match(/DevTools listening on (ws:\S+)/)?.[1];
      if (url) { clearTimeout(timer); resolve(url); }
    });
  });

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const pending = new Map();
  const listeners = new Map();
  let nextId = 0;
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (!msg.id) {
      listeners.get(msg.sessionId)?.(msg);
      return;
    }
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message));
    else resolve(msg.result);
  };
  // Fail at once if Chrome goes away, instead of leaving every remaining test to wait for its timeout
  const goneError = () => new Error('Chrome closed unexpectedly');
  ws.onclose = () => {
    for (const { reject } of pending.values()) reject(goneError());
    pending.clear();
  };
  const send = (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => {
    if (ws.readyState !== WebSocket.OPEN) { reject(goneError()); return; }
    nextId += 1;
    pending.set(nextId, { resolve, reject });
    ws.send(JSON.stringify({ id: nextId, method, params, sessionId }));
  });

  return {
    /**
     * Opens the app in a fresh profile. `disk` maps folder names to state JSON; `launch` is the folder native restores
     * at startup, 'none' to leave the app waiting for native; `native: false` runs the plain web preview.
     */
    async open({ native = true, disk = {}, launch = null } = {}) {
      const { browserContextId } = await send('Target.createBrowserContext');
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId, width: 1366, height: 1024 });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const page = new Page((method, params) => send(method, params, sessionId), targetId, browserContextId);
      listeners.set(sessionId, ({ method, params }) => {
        if (method === 'Runtime.exceptionThrown') {
          page.errors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text);
        }
      });
      await page.send('Runtime.enable');
      await page.send('Page.enable');
      const setup = native ? `(${installHost})(${JSON.stringify({ disk, launch })})` : "localStorage.setItem('paperpad.onboarded', '1')";
      await page.send('Page.addScriptToEvaluateOnNewDocument', { source: setup });
      await page.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
      await page.waitFor(() => Boolean(window.__paperApp && window.__paperBridge));
      if (launch !== 'none') await page.waitFor(() => window.__paperApp._allowAutoSave);
      return page;
    },
    closePage: (page) => send('Target.disposeBrowserContext', { browserContextId: page.contextId }),
    async close() {
      ws.close();
      proc.removeAllListeners('exit');
      const exited = new Promise((resolve) => proc.once('exit', resolve));
      proc.kill();
      await Promise.race([exited, sleep(5000)]);
      server.closeAllConnections();
      server.close();
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    }
  };
}
