#!/usr/bin/env node
/**
 * Zero-dependency JSON-RPC 2.0 stdio MCP bridge for Paper for iPad (port 4318).
 * Passes the per-session Bearer token shown in Paper for iPad's "MCP live" modal.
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

const TOOLS = [
  {
    name: 'paper_get_tree',
    description: 'Inspect the live DOM layer tree and artboards currently open on Paper for iPad.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'paper_get_selection',
    description: 'Inspect the exact node currently selected, force-drilled, or hovered by Apple Pencil 2 on Paper for iPad, including computed CSS styles and 3D hover telemetry.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'paper_write_html',
    description: 'Create or update an artboard on the Paper for iPad canvas using sanitized HTML & inline CSS.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Stable artboard ID (updates existing artboard if matched)' },
        name: { type: 'string', description: 'Artboard title shown above the frame' },
        html: { type: 'string', description: 'HTML/CSS markup rendered live on the iPad DOM canvas' }
      },
      required: ['name', 'html']
    }
  },
  {
    name: 'paper_update_styles',
    description: 'Apply CSS style overrides (camelCase JS style keys) to an explicit nodeId on the Paper for iPad canvas.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', description: 'Target nodeId from paper_get_tree or paper_get_selection' },
        styles: { type: 'object', description: 'CSS style properties, e.g. {"gap":"12px","borderRadius":"20px"}' }
      },
      required: ['nodeId', 'styles']
    }
  },
  {
    name: 'paper_apply_shader',
    description: 'Attach one of the 8 zero-dependency WebGL2 Paper shaders to an explicit nodeId on the iPad canvas.',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        shader: {
          type: 'string',
          enum: ['fluted-glass', 'liquid-metal', 'mesh-gradient', 'halftone-dither', 'grain-gradient', 'halftone-cmyk', 'god-rays', 'paper-texture', 'none']
        },
        angle: { type: 'number', description: 'Angle in degrees (0-360)' },
        tilt: { type: 'number', description: 'Tilt/refraction intensity (0-100)' }
      },
      required: ['nodeId', 'shader']
    }
  }
];

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function callIpad(path, method = 'GET', payload = null) {
  const headers = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (payload) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: payload ? JSON.stringify(payload) : undefined,
    signal: AbortSignal.timeout(15000)
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text}`);
  return text;
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  const { id, method, params } = req;
  // JSON-RPC 2.0: never reply to notifications (requests without an `id`)
  if (id === undefined || id === null || (typeof method === 'string' && method.startsWith('notifications/'))) return;

  try {
    if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'paper-ipad-mcp', version: '0.3.0' }
        }
      });
      return;
    }

    if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const name = params?.name;
      const args = params?.arguments || {};
      let resultText = '';
      if (name === 'paper_get_tree') {
        resultText = await callIpad('/mcp/tree', 'GET');
      } else if (name === 'paper_get_selection') {
        resultText = await callIpad('/mcp/selection', 'GET');
      } else if (name === 'paper_write_html') {
        resultText = await callIpad('/mcp/write_html', 'POST', args);
      } else if (name === 'paper_update_styles') {
        resultText = await callIpad('/mcp/update_styles', 'POST', args);
      } else if (name === 'paper_apply_shader') {
        resultText = await callIpad('/mcp/apply_shader', 'POST', args);
      } else {
        throw new Error(`Unknown tool: ${name}`);
      }
      send({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: resultText }] }
      });
      return;
    }

    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (err) {
    send({
      jsonrpc: '2.0',
      id,
      result: { isError: true, content: [{ type: 'text', text: String(err.message || err) }] }
    });
  }
});
