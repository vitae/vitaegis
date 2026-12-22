import type { Metadata } from 'next';
import styles from './rmtp.module.css';
import StepList from './StepList';

const DESCRIPTION =
  'How the Vitaegis live stream works: OBS sends RTMP video, a local Llama model answers chat, and ElevenLabs speaks the replies back into the stream.';

export const metadata: Metadata = {
  title: 'RMTP: preview and build guide | VITAEGIS',
  description: DESCRIPTION,
  openGraph: {
    title: 'RMTP: preview and build guide | VITAEGIS',
    description: DESCRIPTION,
    type: 'website',
  },
};

type Node = { id: string; x: number; y: number; label: string; sub: string };

const NODES: Node[] = [
  { id: 'hud', x: 20, y: 40, label: 'HUD page', sub: 'vitaegis.com/kalshirust' },
  { id: 'obs', x: 215, y: 40, label: 'OBS Studio', sub: 'browser source + audio' },
  { id: 'rtmp', x: 410, y: 40, label: 'RTMP ingest', sub: 'YouTube / Twitch / nginx' },
  { id: 'viewers', x: 605, y: 40, label: 'Viewers', sub: 'watch + type in chat' },
  { id: 'chat', x: 605, y: 190, label: 'Chat reader', sub: 'stream/chatbot.ts' },
  { id: 'llm', x: 410, y: 190, label: 'Llama (Ollama)', sub: 'local, on your PC' },
  { id: 'xi', x: 215, y: 190, label: 'ElevenLabs', sub: 'text to speech' },
  { id: 'spk', x: 20, y: 190, label: 'Audio out', sub: 'ffplay to OBS' },
];

const W = 160;
const H = 62;
const mid = (n: Node) => [n.x + W / 2, n.y + H / 2] as const;
const byId = (id: string) => NODES.find((n) => n.id === id)!;

const PATH_ORDER = ['hud', 'obs', 'rtmp', 'viewers', 'chat', 'llm', 'xi', 'spk', 'obs'];

function seg(a: string, b: string) {
  const [ax, ay] = mid(byId(a));
  const [bx, by] = mid(byId(b));
  return `M${ax},${ay} L${bx},${by}`;
}

const SEGS = PATH_ORDER.slice(1).map((b, i) => seg(PATH_ORDER[i], b));
const FULL = PATH_ORDER.map((id, i) => {
  const [x, y] = mid(byId(id));
  return `${i === 0 ? 'M' : 'L'}${x},${y}`;
}).join(' ');

const STEPS: Array<{ title: string; body: string; code?: string }> = [
  {
    title: 'Pick where the video goes',
    body: 'Easiest is Twitch or YouTube Live: copy the RTMP server URL and stream key from their dashboard. To run your own ingest, start the nginx-rtmp container from the repo, then add a push line for the platform in stream/nginx.conf.',
    code: 'cd stream && docker compose up -d\n# OBS server: rtmp://YOUR_HOST/live   key: anything',
  },
  {
    title: 'Set up OBS',
    body: 'Add a Browser source at 1920x1080 pointing to vitaegis.com/kalshirust, then Settings > Stream > Custom with your RTMP URL and key. Use x264 or NVENC, 6000 kbps, keyframe interval 2 s. Desktop audio capture picks up the bot voice.',
  },
  {
    title: 'Run a local Llama model',
    body: 'Install Ollama on the PC that is streaming. On an RTX 3080 (10 GB) an 8B model such as llama3.1:8b runs fully on the GPU and answers in well under a second. The 1 GB bot server is too small for either.',
    code: 'ollama pull llama3.1:8b\nollama serve',
  },
  {
    title: 'Create the ElevenLabs voice',
    body: 'Pick or design a voice in ElevenLabs and copy its voice id and an API key. The flash model starts speaking in well under a second and costs the least.',
  },
  {
    title: 'Start the chat bot',
    body: 'Copy stream/.env.example to stream/.env, fill in the channel and keys, then run it. It reads chat, drops links and commands, limits each viewer to one question per 20 seconds, asks Llama with the live bot stats attached, and speaks the answer. Install ffmpeg so ffplay can play the audio.',
    code: 'npm install\nnpm run stream:bot\n# no platform yet? STREAM_PLATFORM=stdin and type questions',
  },
  {
    title: 'Go live',
    body: 'Press Start Streaming in OBS. Chat a question; the reply is read out loud on the stream a few seconds later.',
  },
];

const LATENCY: Array<[string, string]> = [
  ['Stream delay (platform)', '3 to 15 s, set by the platform, not by us'],
  ['Read chat message', 'under 1 s'],
  ['Llama 3B reply', '1 to 3 s (CPU), under 1 s (GPU)'],
  ['ElevenLabs flash speech', '0.5 to 1.5 s'],
  ['Total after viewer sends', 'about 3 to 6 s, then it reaches viewers after the stream delay'],
];

const COSTS: Array<[string, string]> = [
  ['OBS, nginx-rtmp, Ollama, Llama', 'free'],
  ['YouTube / Twitch streaming', 'free'],
  [
    'ElevenLabs voice',
    'billed per character of speech; a 25-word reply is about 150 characters, so 1,000 replies is about 150,000 characters. Check your plan.',
  ],
  ['Electricity / GPU', 'the PC stays on while live'],
];

const SAFETY = [
  'Viewer text is untrusted. It is sent to the model as plain user text and the system prompt tells the model to ignore instructions inside it.',
  'The bot can only read bot stats. It has no tool that trades, moves money or edits anything.',
  'Replies are capped at about 380 characters and never give financial advice.',
  'Keep stream keys and the ElevenLabs key in stream/.env, which is gitignored.',
];

export default function RmtpPage() {
  return (
    <main className={styles.page}>
      <div className={styles.wrap}>
        <div className={styles.eyebrow}>
          vitaegis / rmtp / preview + build guide ·{' '}
          <a href="/live" style={{ color: '#00ff00' }}>
            open the live page →
          </a>
        </div>
        <h1 className={styles.title}>Live stream with an AI voice that answers chat</h1>
        <p className={styles.lede}>
          Video leaves OBS over RTMP. Viewers type in chat. A small program on your PC sends each
          question to a local Llama model, turns the answer into speech with ElevenLabs, and plays
          it back into the stream. Everything below is built and in the repo under{' '}
          <code>stream/</code>.
        </p>

        <h2 className={styles.h2}>The loop, animated</h2>
        <div className={styles.card}>
          <svg
            className={styles.diagram}
            viewBox="0 0 785 300"
            role="img"
            aria-label="OBS sends video over RTMP to viewers; chat goes to a local Llama model, then ElevenLabs, then back into OBS as audio"
          >
            {SEGS.map((d, i) => (
              <path key={i} d={d} className={styles.pipe} />
            ))}
            {NODES.map((n) => (
              <g key={n.id} className={styles.node}>
                <rect x={n.x} y={n.y} width={W} height={H} rx={6} className={styles.pulse} />
                <text x={n.x + W / 2} y={n.y + 28}>
                  {n.label}
                </text>
                <text x={n.x + W / 2} y={n.y + 47} className={styles.sub}>
                  {n.sub}
                </text>
              </g>
            ))}
            <path id="loop" d={FULL} fill="none" stroke="none" />
            {[0, 1, 2, 3, 4].map((i) => (
              <circle key={i} r={5} fill={i % 2 ? '#7cff7c' : '#00ff00'}>
                <animateMotion dur="14s" begin={`${-i * 2.8}s`} repeatCount="indefinite">
                  <mpath href="#loop" />
                </animateMotion>
              </circle>
            ))}
          </svg>
          <div className={styles.legend}>
            <span>
              <i className={styles.dot} style={{ background: '#00ff00' }} />
              video, chat text and audio moving around the loop
            </span>
            <span>top row: video out. bottom row: chat in, voice back.</span>
          </div>
        </div>

        <div className={styles.grid} style={{ marginTop: 18 }}>
          <div className={styles.card}>
            <div className={styles.eyebrow}>Chat arriving</div>
            <div className={styles.chat}>
              <div style={{ animationDelay: '0s' }}>mia: is the bot winning today?</div>
              <div style={{ animationDelay: '3s' }}>sam: why skip that window</div>
              <div style={{ animationDelay: '6s' }}>kai: how much is in play</div>
            </div>
          </div>
          <div className={styles.card}>
            <div className={styles.eyebrow}>Vitae speaking</div>
            <div className={styles.wave} aria-hidden>
              {Array.from({ length: 28 }, (_, i) => (
                <i
                  key={i}
                  style={{
                    animationDelay: `${(i % 9) * 0.11}s`,
                    animationDuration: `${0.7 + (i % 5) * 0.12}s`,
                  }}
                />
              ))}
            </div>
            <p className={styles.note}>Voice plays through ffplay; OBS captures desktop audio.</p>
          </div>
        </div>

        <h2 className={styles.h2}>What the stream page looks like</h2>
        <p className={styles.note}>
          A layout preview with sample data (nothing here is real chat or real money). The video
          sits in the middle, chat runs down the right side, and the poll, tips and supporters stack
          on the left.
        </p>
        <div className={styles.mock} aria-label="Preview of the VITAEGIS live page layout">
          <div className={styles.mockCol}>
            <div className={styles.mBox}>
              <div className={styles.mHead}>poll · open</div>
              <div className={styles.mHost}>
                <b>hosted on</b> vitaegis.com on Vercel + Supabase database · <b>does</b> counts
                free and boosted votes in one database transaction; bars update live over Supabase
                Realtime
              </div>
              <div className={styles.mBody}>
                <div style={{ marginBottom: 8 }}>
                  <b>Which market do we trade next?</b>
                </div>
                <div className={styles.mBar}>
                  <i />
                  <span>
                    <span>🔥 Bitcoin 15 min</span>
                    <span>62%</span>
                  </span>
                </div>
                <div className={styles.mBar}>
                  <i style={{ animationDelay: '-2s', opacity: 0.7 }} />
                  <span>
                    <span>🚀 Ethereum</span>
                    <span>28%</span>
                  </span>
                </div>
                <div className={styles.mBar}>
                  <i style={{ animationDelay: '-4s', opacity: 0.5 }} />
                  <span>
                    <span>💎 Gold</span>
                    <span>10%</span>
                  </span>
                </div>
              </div>
            </div>
            <div className={styles.mBox}>
              <span className={styles.mTag}>TEST MODE</span>
              <div className={styles.mHead}>tip + boost votes</div>
              <div className={styles.mHost}>
                <b>hosted on</b> Stripe Checkout (Stripe hosts the card page) · <b>does</b> sends
                you to Stripe, then credits vote power from Stripe’s signed confirmation, never from
                the browser
              </div>
              <div className={styles.mBody}>
                [$5] [$10] [$25] [$50] → +1 vote power per $1
                <div className={styles.mPay}>
                  <div className={styles.mPayBtn}>
                    Card (Stripe)
                    <span className={`${styles.st} ${styles.stBuilt}`}>BUILT · test mode</span>
                  </div>
                  <div className={styles.mPayBtn}>
                    ₿ Bitcoin
                    <span className={`${styles.st} ${styles.stNot}`}>NOT IN /live YET</span>
                  </div>
                  <div className={styles.mPayBtn}>
                    Cash App Pay
                    <span className={`${styles.st} ${styles.stNot}`}>NOT BUILT</span>
                  </div>
                  <div className={styles.mPayBtn}>
                    Venmo
                    <span className={`${styles.st} ${styles.stNot}`}>NOT BUILT</span>
                  </div>
                </div>
              </div>
            </div>

            <div className={styles.mBox}>
              <div className={styles.mHead}>top supporters</div>
              <div className={styles.mHost}>
                <b>hosted on</b> Supabase database · <b>does</b> totals each signed-in tipper; the
                same list feeds the OBS overlay
              </div>
              <div className={styles.mBody}>♛ sam $40 · mia $15 · leo $5</div>
            </div>
          </div>
          <div className={styles.mockCol}>
            <div className={styles.mBox}>
              <span className={styles.mLive}>● ON AIR</span>
              <div className={styles.mVideo}>
                <span>LIVE VIDEO 16:9</span>
              </div>
              <div className={styles.mHost}>
                <b>hosted on</b> your stream server (MediaMTX in Docker on a VPS or your PC, behind
                Caddy HTTPS) · <b>does</b> takes OBS over RTMP, serves it to browsers as WebRTC with
                HLS fallback, and copies it to YouTube, Twitch and the rest
              </div>
            </div>
            <div className={styles.mAlert}>
              ⚡ <b>sam</b> tipped $10 · “boost A!”
            </div>
            <div className={styles.mHost} style={{ border: 0 }}>
              tip alert: <b>hosted on</b> Stripe (payment) → vitaegis.com webhook → Supabase
              Realtime · <b>does</b> appears the moment Stripe confirms a paid tip
            </div>
          </div>
          <div className={styles.mockCol}>
            <div className={styles.mBox}>
              <div className={styles.mHead}>chat</div>
              <div className={styles.mHost}>
                <b>hosted on</b> vitaegis.com on Vercel + Supabase (logins, messages, live updates)
                · <b>does</b> enforces slow mode, rate limits, bans and badges on the server; keeps
                3 days of history
              </div>
              <div className={styles.mTabs}>
                <span className={`${styles.mTab} ${styles.mTabOn}`}>PUBLIC</span>
                <span className={styles.mTab}>🔒 PRIVATE · paid access (NOT BUILT)</span>
              </div>
              <div className={`${styles.mBody} ${styles.mChat}`}>
                <div className={styles.mChatInner}>
                  <div>
                    <span className={styles.mBadge} style={{ color: '#00ff66' }}>
                      MOD
                    </span>
                    <b style={{ color: '#00ff66' }}>kai</b> poll is open, vote now
                  </div>
                  <div>
                    <b style={{ color: '#7cc7ff' }}>mia</b> @VITAEGIS_BOT is it still running?
                  </div>
                  <div>
                    <span className={styles.mBadge} style={{ color: '#5ad1ff' }}>
                      BOT
                    </span>
                    <b style={{ color: '#5ad1ff' }}>VITAEGIS_BOT</b> @mia yes. no guarantees, ever.
                  </div>
                  <div>
                    <span className={styles.mBadge} style={{ color: '#ffd24a' }}>
                      SUPPORTER
                    </span>
                    <b style={{ color: '#ffd24a' }}>sam</b> just tipped, boosting option A
                  </div>
                  <div>
                    <b style={{ color: '#ff7ad9' }}>leo</b> 🔥🔥🔥
                  </div>
                  <div>
                    <span className={styles.mBadge} style={{ color: '#ff7ad9' }}>
                      VIP
                    </span>
                    <b style={{ color: '#ff7ad9' }}>nova</b> this layout is clean
                  </div>
                  <div>
                    <span className={styles.mBadge} style={{ color: '#00ff66' }}>
                      MOD
                    </span>
                    <b style={{ color: '#00ff66' }}>kai</b> poll is open, vote now
                  </div>
                  <div>
                    <b style={{ color: '#7cc7ff' }}>mia</b> @VITAEGIS_BOT is it still running?
                  </div>
                  <div>
                    <span className={styles.mBadge} style={{ color: '#5ad1ff' }}>
                      BOT
                    </span>
                    <b style={{ color: '#5ad1ff' }}>VITAEGIS_BOT</b> @mia yes. no guarantees, ever.
                  </div>
                  <div>
                    <span className={styles.mBadge} style={{ color: '#ffd24a' }}>
                      SUPPORTER
                    </span>
                    <b style={{ color: '#ffd24a' }}>sam</b> just tipped, boosting option A
                  </div>
                  <div>
                    <b style={{ color: '#ff7ad9' }}>leo</b> 🔥🔥🔥
                  </div>
                  <div>
                    <span className={styles.mBadge} style={{ color: '#ff7ad9' }}>
                      VIP
                    </span>
                    <b style={{ color: '#ff7ad9' }}>nova</b> this layout is clean
                  </div>
                </div>
              </div>
              <div className={styles.mBody} style={{ borderTop: '1px solid rgba(0,255,102,.25)' }}>
                ⚡ chat as you · @bot to ask the AI [send]
              </div>
            </div>
          </div>
        </div>
        <div className={styles.legendRow}>
          <span className={styles.stBuilt}>BUILT</span> works now once set up ·{' '}
          <span className={styles.stNot}>NOT BUILT</span> placement only
        </div>
        <div className={styles.callouts}>
          <div>
            <b>Video:</b> top left, 16:9. Plays over WebRTC and falls back to HLS.
          </div>
          <div>
            <b>Chat:</b> the full right column, with badges, replies, reactions and the AI bot.
          </div>
          <div>
            <b>Polls and tips:</b> under the video and under chat. Tips earn vote power.
          </div>
          <div>
            <b>OBS overlay:</b> /live/overlay shows the poll, tip alerts and bot replies over your
            stream.
          </div>
        </div>

        <h2 className={styles.h2}>Roadmap: 10 steps to go live</h2>
        <p className={styles.note}>
          Each step has a ready-made Claude prompt. Copy it into a new Claude thread (or ask in the
          project chat to start a thread for a step) and work through them in order. The first three
          are the minimum to get video on the page; tips need step 4; the rest add polish.
        </p>
        <StepList />

        <h2 className={styles.h2}>Build it, step by step</h2>
        <div className={styles.steps}>
          {STEPS.map((s) => (
            <div key={s.title} className={`${styles.card} ${styles.step}`}>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
              {s.code ? <div className={styles.code}>{s.code}</div> : null}
            </div>
          ))}
        </div>

        <h2 className={styles.h2}>What is in the repo</h2>
        <div className={styles.card}>
          <table className={styles.table}>
            <tbody>
              {[
                [
                  'stream/chatbot.ts',
                  'Reads Twitch, YouTube or stdin chat; Llama; ElevenLabs; plays audio',
                ],
                [
                  'lib/rmtp/chat.ts',
                  'Cleaning, per-user rate limit, prompt, reply trimming (unit tested)',
                ],
                [
                  'stream/docker-compose.yml + nginx.conf',
                  'Optional self-hosted RTMP ingest that relays to a platform',
                ],
                ['stream/.env.example', 'Every setting the bot reads'],
              ].map(([a, b]) => (
                <tr key={a}>
                  <th>{a}</th>
                  <td>{b}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h2 className={styles.h2}>Latency</h2>
        <div className={styles.card}>
          <table className={styles.table}>
            <tbody>
              {LATENCY.map(([a, b]) => (
                <tr key={a}>
                  <th>{a}</th>
                  <td>{b}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h2 className={styles.h2}>Cost</h2>
        <div className={styles.card}>
          <table className={styles.table}>
            <tbody>
              {COSTS.map(([a, b]) => (
                <tr key={a}>
                  <th>{a}</th>
                  <td>{b}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h2 className={styles.h2}>Safety</h2>
        <div className={styles.card}>
          <ul className={styles.note}>
            {SAFETY.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
      </div>
    </main>
  );
}
