import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  buildMessages,
  ChatQueue,
  isWorthAnswering,
  trimReply,
  type ChatMessage,
} from '../lib/rmtp/chat';

function env(k: string, d: string): string;
function env(k: string): string | undefined;
function env(k: string, d?: string) {
  return process.env[k] ?? d;
}
const PLATFORM = env('STREAM_PLATFORM', 'twitch');
const OLLAMA = env('OLLAMA_HOST', 'http://127.0.0.1:11434');
const MODEL = env('OLLAMA_MODEL', 'llama3.1:8b');
const SITE = env('STATS_URL', 'https://www.vitaegis.com/api/bot-status');
const VOICE = env('ELEVENLABS_VOICE_ID');
const XI_KEY = env('ELEVENLABS_API_KEY');
const XI_MODEL = env('ELEVENLABS_MODEL', 'eleven_flash_v2_5');
const OUT = env('STREAM_AUDIO_DIR', join(process.cwd(), 'stream', 'out'));
const BOT_NAMES = env('STREAM_IGNORE_USERS', 'nightbot,streamelements').split(',');

const queue = new ChatQueue();

async function stats(): Promise<string | null> {
  try {
    const r = await fetch(SITE, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return null;
    return JSON.stringify(await r.json()).slice(0, 2500);
  } catch {
    return null;
  }
}

async function think(msg: ChatMessage): Promise<string> {
  const r = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      stream: false,
      messages: buildMessages(msg, await stats()),
      options: { temperature: 0.4, num_predict: 120 },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) throw new Error(`ollama ${r.status}`);
  const j = (await r.json()) as { message?: { content?: string } };
  return trimReply(j.message?.content ?? '');
}

async function speak(text: string, n: number): Promise<string> {
  if (!VOICE || !XI_KEY) throw new Error('ELEVENLABS_VOICE_ID and ELEVENLABS_API_KEY are required');
  const r = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${VOICE}?output_format=mp3_44100_64`,
    {
      method: 'POST',
      headers: { 'xi-api-key': XI_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ text, model_id: XI_MODEL }),
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (!r.ok) throw new Error(`elevenlabs ${r.status}`);
  await mkdir(OUT, { recursive: true });
  const file = join(OUT, `reply-${n}.mp3`);
  await writeFile(file, Buffer.from(await r.arrayBuffer()));
  return file;
}

function play(file: string): Promise<void> {
  return new Promise((resolve) => {
    const p = spawn('ffplay', ['-nodisp', '-autoexit', '-loglevel', 'quiet', file], {
      stdio: 'ignore',
    });
    p.on('error', () => resolve());
    p.on('close', () => resolve());
  });
}

async function loop() {
  let n = 0;
  for (;;) {
    const msg = queue.next();
    if (!msg) {
      await new Promise((r) => setTimeout(r, 400));
      continue;
    }
    try {
      const reply = await think(msg);
      if (!reply) continue;
      console.log(`${msg.user}: ${msg.text}\n  -> ${reply}`);
      await play(await speak(reply, n++ % 20));
    } catch (e) {
      console.error('reply failed:', e instanceof Error ? e.message : e);
    }
  }
}

function onChat(msg: ChatMessage) {
  if (isWorthAnswering(msg, BOT_NAMES)) queue.push(msg);
}

function twitch() {
  const channel = env('TWITCH_CHANNEL');
  if (!channel) throw new Error('TWITCH_CHANNEL is required');
  const ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
  ws.addEventListener('open', () => {
    ws.send('PASS SCHMOOPIIE');
    ws.send(`NICK justinfan${Math.floor(Math.random() * 80000 + 1000)}`);
    ws.send(`JOIN #${channel.toLowerCase()}`);
  });
  ws.addEventListener('message', (ev) => {
    for (const line of String(ev.data).split('\r\n')) {
      if (line.startsWith('PING')) ws.send('PONG :tmi.twitch.tv');
      const m = /^:([^!]+)![^ ]+ PRIVMSG #[^ ]+ :(.*)$/.exec(line);
      if (m) onChat({ user: m[1], text: m[2] });
    }
  });
  ws.addEventListener('close', () => {
    console.error('twitch chat closed, reconnecting in 5 s');
    setTimeout(twitch, 5000);
  });
}

async function youtube() {
  const key = env('YOUTUBE_API_KEY');
  const videoId = env('YOUTUBE_VIDEO_ID');
  if (!key || !videoId) throw new Error('YOUTUBE_API_KEY and YOUTUBE_VIDEO_ID are required');
  const v = await fetch(
    `https://www.googleapis.com/youtube/v3/videos?part=liveStreamingDetails&id=${videoId}&key=${key}`,
  ).then(
    (r) =>
      r.json() as Promise<{ items?: { liveStreamingDetails?: { activeLiveChatId?: string } }[] }>,
  );
  const chatId = v.items?.[0]?.liveStreamingDetails?.activeLiveChatId;
  if (!chatId) throw new Error('no active live chat on that video');
  let token = '';
  let first = true;
  for (;;) {
    const q = `part=snippet,authorDetails&liveChatId=${chatId}&key=${key}${token ? `&pageToken=${token}` : ''}`;
    const r = (await fetch(`https://www.googleapis.com/youtube/v3/liveChat/messages?${q}`).then(
      (x) => x.json(),
    )) as {
      nextPageToken?: string;
      pollingIntervalMillis?: number;
      items?: { snippet: { displayMessage?: string }; authorDetails: { displayName: string } }[];
    };
    if (!first) {
      for (const i of r.items ?? [])
        onChat({ user: i.authorDetails.displayName, text: i.snippet.displayMessage ?? '' });
    }
    first = false;
    token = r.nextPageToken ?? token;
    await new Promise((res) => setTimeout(res, Math.max(r.pollingIntervalMillis ?? 6000, 5000)));
  }
}

function stdin() {
  process.stdin.setEncoding('utf8');
  let buf = '';
  process.stdin.on('data', (d: string) => {
    buf += d;
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const l of lines)
      onChat({ user: 'tester' + Math.random().toString(36).slice(2, 6), text: l });
  });
}

console.log(`stream chat bot: ${PLATFORM} -> ${MODEL} @ ${OLLAMA} -> ElevenLabs ${XI_MODEL}`);
if (PLATFORM === 'twitch') twitch();
else if (PLATFORM === 'youtube')
  youtube().catch((e) => {
    console.error(e);
    process.exit(1);
  });
else if (PLATFORM === 'stdin') stdin();
else throw new Error(`unknown STREAM_PLATFORM ${PLATFORM}`);
void loop();
