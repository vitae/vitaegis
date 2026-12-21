import { execFile } from 'node:child_process';
import { createInterface } from 'node:readline';

const DIR = 'C:\\VITAEGIS\\kalshiRUST\\SYNC\\';
const tools = [
  { name: 'ask_gemini', script: 'ask-gemini.ps1', extra: ['-Mode', 'text'], desc: 'Ask Gemini a text question. Returns the path of the saved reply file.' },
  { name: 'generate_image', script: 'ask-gemini.ps1', extra: ['-Mode', 'image'], desc: 'Generate an image with Gemini (Nano Banana). Returns saved file paths.' },
  { name: 'ask_claude', script: 'ask-claude.ps1', extra: [], desc: 'Ask Claude (Sonnet, no file edits). Returns the path of the saved reply file.' },
];
const schema = { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] };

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
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: tools.map((t) => ({ name: t.name, description: t.desc, inputSchema: schema })) } });
  if (m.method === 'tools/call') {
    const t = tools.find((x) => x.name === m.params?.name);
    if (!t) return send({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'unknown tool' } });
    return send({ jsonrpc: '2.0', id: m.id, result: await run(t, String(m.params.arguments?.prompt ?? '')) });
  }
  send({ jsonrpc: '2.0', id: m.id, result: {} });
});
