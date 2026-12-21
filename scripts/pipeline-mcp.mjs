import { execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';

const DIR = 'C:\\VITAEGIS\\kalshiRUST\\SYNC\\';
const tools = [
  { name: 'ask_gemini', script: 'ask-gemini.ps1', extra: ['-Mode', 'text'], desc: 'Ask Gemini a text question. Returns the path of the saved reply file.' },
  { name: 'generate_image', script: 'ask-gemini.ps1', extra: ['-Mode', 'image'], desc: 'Generate an image with Gemini (Nano Banana). Returns saved file paths.' },
  { name: 'ask_claude', script: 'ask-claude.ps1', extra: [], desc: 'Ask Claude (Sonnet, no file edits). Returns the path of the saved reply file.' },
];
const statusTool = { name: 'infra_status', desc: 'Show heartbeat status of the bot VPS and Hermes box from Supabase (infra_status view).' };
const schema = { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] };

async function infraStatus() {
  try {
    const env = Object.fromEntries(readFileSync(process.env.USERPROFILE + '\\.vitaegis\\supabase.env', 'utf8').split(/\r?\n/).filter(Boolean).map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1)]));
    const r = await fetch(env.SUPABASE_URL + '/rest/v1/infra_status?select=component,host,effective_status,age_s', { headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY } });
    return { content: [{ type: 'text', text: await r.text() }] };
  } catch (e) { return { isError: true, content: [{ type: 'text', text: String(e.message).slice(0, 300) }] }; }
}

function run(t, prompt) {
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-File', DIR + t.script, ...t.extra, '-Prompt', prompt],
      { timeout: 170000, maxBuffer: 1 << 24 },
      (err, stdout) => {
        const paths = String(stdout).split(/\r?\n/).map((s) => s.trim()).filter((s) => /\.(md|png)$/i.test(s));
        if (err && !paths.length) return resolve({ isError: true, content: [{ type: 'text', text: String(err.message).slice(0, 500) }] });
        resolve({ content: [{ type: 'text', text: paths.join('\n') || 'no output' }] });
      });
  });
}

const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
createInterface({ input: process.stdin }).on('line', async (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return;
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'vitaegis-pipeline', version: '1.0.0' } } });
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: [...tools.map((t) => ({ name: t.name, description: t.desc, inputSchema: schema })), { name: statusTool.name, description: statusTool.desc, inputSchema: { type: 'object', properties: {} } }] } });
  if (m.method === 'tools/call') {
    if (m.params?.name === 'infra_status') return send({ jsonrpc: '2.0', id: m.id, result: await infraStatus() });
    const t = tools.find((x) => x.name === m.params?.name);
    if (!t) return send({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'unknown tool' } });
    return send({ jsonrpc: '2.0', id: m.id, result: await run(t, String(m.params.arguments?.prompt ?? '')) });
  }
  send({ jsonrpc: '2.0', id: m.id, result: {} });
});
