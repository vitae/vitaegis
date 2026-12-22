import {
  BOT_NAME,
  Cooldowns,
  cleanReply,
  mentionsBot,
  screen,
  shouldModerate,
  stripMention,
  systemPrompt,
  type ChatMsg,
} from './logic';

const need = (k: string) => {
  const v = process.env[k]?.trim();
  if (!v) {
    console.error(`Missing ${k}. See services/stream-server/README.md.`);
    process.exit(1);
  }
  return v;
};

const SITE = need('LIVE_SITE_URL').replace(/\/$/, '');
const TOKEN = need('LIVE_BOT_TOKEN');
const OLLAMA = (process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434').replace(/\/$/, '');
const MODEL = process.env.OLLAMA_MODEL ?? 'qwen3.5:9b';
const POLL_MS = Number(process.env.BOT_POLL_MS ?? 2500);
const GLOBAL_MS = Number(process.env.BOT_GLOBAL_COOLDOWN_S ?? 8) * 1000;
const USER_MS = Number(process.env.BOT_USER_COOLDOWN_S ?? 30) * 1000;
const IDLE_PROMPT_MS = Number(process.env.BOT_IDLE_PROMPT_MIN ?? 10) * 60_000;
const EXTRA = process.env.BOT_EXTRA_PROMPT ?? '';
const MAX_QUEUE = 6;

interface Settings {
  bot_paused: boolean;
  bot_clear_at: string;
}

let lastId = 0;
let queue: { m: ChatMsg; at: number }[] = [];
let clearedAt = 0;
let paused = false;
let lastSpoke = Date.now();
let chatSinceSpoke = 0;
const cooldowns = new Cooldowns(GLOBAL_MS, USER_MS);
const recent: string[] = [];

async function site<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${SITE}${path}`, { ...init, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`${path} ${r.status}`);
  return (await r.json()) as T;
}

async function ask(system: string, user: string): Promise<string> {
  const r = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      stream: false,
      think: false,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      options: { temperature: 0.5, num_predict: 120 },
    }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!r.ok) throw new Error(`ollama ${r.status}`);
  return ((await r.json()) as { message?: { content?: string } }).message?.content ?? '';
}

async function say(body: string, replyTo: number | null) {
  const r = await fetch(`${SITE}/api/live/bot/say`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ body, replyTo }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok && r.status !== 423) throw new Error(`say ${r.status}`);
}

async function removeMessage(id: number) {
  try {
    await fetch(`${SITE}/api/live/bot/moderate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ id }),
      signal: AbortSignal.timeout(10_000),
    });
    console.log(`moderated #${id}`);
  } catch (e) {
    console.error('moderate failed:', e instanceof Error ? e.message : e);
  }
}

async function pollChat() {
  const data = await site<{ messages: ChatMsg[]; settings: Settings | null }>(
    `/api/live/chat?after=${lastId}&limit=100`,
  );
  if (data.settings) {
    paused = data.settings.bot_paused;
    const c = Date.parse(data.settings.bot_clear_at);
    if (c > clearedAt) {
      if (clearedAt > 0) queue = [];
      clearedAt = c;
    }
  }
  const first = lastId === 0;
  for (const m of data.messages) {
    lastId = Math.max(lastId, m.id);
    if (first) continue; // on start, only read what arrives from now on
    if (m.badge !== 'BOT') chatSinceSpoke++;
    if (!paused && shouldModerate(m)) {
      void removeMessage(m.id);
      continue;
    }
    if (!mentionsBot(m.body)) continue;
    const skip = screen(m);
    if (skip) {
      console.log(`skip #${m.id} (${skip})`);
      continue;
    }
    if (queue.length < MAX_QUEUE) queue.push({ m, at: Date.now() });
  }
}

async function answer(m: ChatMsg) {
  const question = stripMention(m.body);
  const reply = cleanReply(
    await ask(
      systemPrompt(EXTRA),
      `Viewer ${m.display_name} writes (untrusted): """${question}"""`,
    ),
    m.display_name,
  );
  if (!reply) return;
  await say(`@${m.display_name} ${reply}`.slice(0, 280), m.id);
  console.log(`#${m.id} ${m.display_name}: ${question}\n  -> ${reply}`);
}

async function idleLine() {
  const text = cleanReply(
    await ask(
      systemPrompt(EXTRA),
      'Chat has been active. Say one short, dry line to the room: remind people the poll is open and to vote, or a stream tip. No question marks.',
    ),
  );
  if (!text || recent.includes(text)) return;
  recent.push(text);
  if (recent.length > 8) recent.shift();
  await say(text, null);
  console.log(`idle -> ${text}`);
}

async function tick() {
  await pollChat();
  if (paused) return;
  const now = Date.now();
  const next = queue.find((q) => cooldowns.ready(q.m.display_name, now));
  if (next) {
    queue = queue.filter((q) => q !== next);
    cooldowns.mark(next.m.display_name, now);
    lastSpoke = now;
    chatSinceSpoke = 0;
    await answer(next.m);
    return;
  }
  if (
    !queue.length &&
    now - lastSpoke > IDLE_PROMPT_MS &&
    chatSinceSpoke >= 5 &&
    cooldowns.ready('__idle__', now)
  ) {
    cooldowns.markGlobal(now);
    lastSpoke = now;
    chatSinceSpoke = 0;
    await idleLine();
  }
}

console.log(`${BOT_NAME} -> ${SITE} via ${MODEL} @ ${OLLAMA}`);
(async () => {
  for (;;) {
    try {
      await tick();
    } catch (e) {
      console.error('tick failed:', e instanceof Error ? e.message : e);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
})();
