import Link from 'next/link';
import { supabaseAdmin } from '@/lib/supabase';
import { cleanSystemTasks } from '@/lib/kalshirust-system-tasks';
import s from './system.module.css';
import { NODE_INFO, TASKS_SOURCE, TASKS_UPDATED } from './tasks';

type Node = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  title: string;
  sub: string;
  lines: string[];
};

const NODES: Node[] = [
  { id: 'gemini', x: 40, y: 40, w: 300, h: 150, color: '#ff8000', title: 'GEMINI', sub: 'Strategy and prompt drafting', lines: ['Rule ideas and research prompts', 'Handed to Claude Code by you'] },
  { id: 'claude', x: 40, y: 290, w: 300, h: 150, color: '#ff00ff', title: 'CLAUDE CODE', sub: 'Builds and edits the code', lines: ['MCP: Supabase, Vercel, GitHub', 'Reads and writes the repo'] },
  { id: 'pc', x: 40, y: 530, w: 300, h: 220, color: '#ffffff', title: 'YOUR WINDOWS PC', sub: 'C:\\VITAEGIS\\kalshiRUST', lines: ['git, PowerShell, Rust toolchain', 'CLAUDE.md project rules', 'Runs deploys and restarts over SSH', 'Source of truth for the bot code'] },
  { id: 'github', x: 470, y: 40, w: 260, h: 130, color: '#ffffff', title: 'GITHUB', sub: 'vitae/vitaegis', lines: ['main branch is the code of record', 'VPS deploy job: on (tests, then restart)'] },
  { id: 'tailscale', x: 470, y: 470, w: 260, h: 150, color: '#0080ff', title: 'TAILSCALE MESH', sub: 'Private encrypted tunnel', lines: ['PC to both servers over SSH', 'No public ports needed'] },
  { id: 'vercel', x: 470, y: 760, w: 260, h: 150, color: '#ffffff', title: 'VERCEL', sub: 'vitaegis.com, Next.js', lines: ['/kalshirust is your HUD', 'Deploys from main on every merge'] },
  { id: 'bot', x: 850, y: 40, w: 340, h: 345, color: '#00ff00', title: 'BOT SERVER', sub: 'AWS Lightsail, kalshi_btc_bot', lines: ['1  Ingest exchange feeds, every tick', '2  100 ms loop in Rust checks every rule', '3  Models the strike, stake and edge', '4  Places and manages Kalshi orders', '5  Logs 1 s ticks and every trade', 'Live and paper accounts side by side'] },
  { id: 'hermes', x: 850, y: 490, w: 340, h: 215, color: '#ffff00', title: 'HERMES SERVER', sub: 'Separate server from the bot', lines: ['Reviews every losing trade', 'Optimization report 6 AM and 6 PM HST', 'Sends the report to Signal', 'Reads trades from Supabase', 'Reaches the bot by SSH, paper skips only'] },
  { id: 'signal', x: 850, y: 750, w: 340, h: 70, color: '#00ffff', title: 'SIGNAL', sub: 'Reports land on your phone', lines: [] },
  { id: 'feeds', x: 1280, y: 40, w: 290, h: 210, color: '#00ffff', title: 'PRICE FEEDS', sub: 'Live Bitcoin data', lines: ['Coinbase  trades and order book', 'Kraken  Bitstamp  Gemini', 'Hyperliquid futures', 'Buy and sell flow, every second'] },
  { id: 'kalshi', x: 1280, y: 285, w: 290, h: 110, color: '#ffffff', title: 'KALSHI API', sub: 'KXBTC15M, 15-minute Bitcoin', lines: ['Strike, order book, orders, fills'] },
  { id: 'supabase', x: 1280, y: 440, w: 290, h: 250, color: '#00ff00', title: 'SUPABASE', sub: 'Postgres and Realtime', lines: ['kalshirust_ticks_1s', 'kalshirust_events', 'market_windows  trade_executions', 'Realtime broadcast to the HUD'] },
];

type Flow = { id: string; d: string; color: string; label?: string; lx?: number; ly?: number; bi?: boolean; dead?: boolean; dur?: number };

const FLOWS: Flow[] = [
  { id: 'f1', d: 'M190 190 L190 290', color: '#ff8000', label: 'Strategy', lx: 205, ly: 245 },
  { id: 'f2', d: 'M190 440 L190 530', color: '#ff00ff', label: 'Code edits', lx: 205, ly: 492, bi: true },
  { id: 'f3', d: 'M340 590 C 410 590, 410 105, 470 105', color: '#ffffff', label: 'git push', lx: 372, ly: 330 },
  { id: 'f4', d: 'M340 680 C 410 680, 410 545, 470 545', color: '#0080ff', label: 'SSH deploy and restart', lx: 352, ly: 668 },
  { id: 'f5', d: 'M730 500 C 800 500, 790 270, 850 270', color: '#0080ff', bi: true },
  { id: 'f6', d: 'M730 590 C 800 590, 790 600, 850 600', color: '#0080ff', bi: true, label: 'Tailscale', lx: 745, ly: 578 },
  { id: 'f7', d: 'M730 105 L800 105 L800 835 L730 835', color: '#ffffff', label: 'Merge to main deploys', lx: 806, ly: 800 },
  { id: 'f8', d: 'M1280 145 L1190 145', color: '#00ffff', label: 'Streams', lx: 1235, ly: 134 },
  { id: 'f9', d: 'M1190 340 L1280 340', color: '#ffffff', bi: true, label: 'Orders', lx: 1235, ly: 328 },
  { id: 'f10', d: 'M1190 360 L1235 360 L1235 520 L1280 520', color: '#00ff00', label: '1 s ticks, trades', lx: 1235, ly: 560 },
  { id: 'f11', d: 'M1190 620 L1280 620', color: '#ffff00', bi: true, label: 'Reviews', lx: 1235, ly: 608 },
  { id: 'f14', d: 'M1020 705 L1020 750', color: '#ffff00', label: 'Reports', lx: 1032, ly: 733 },
  { id: 'f15', d: 'M1020 490 L1020 385', color: '#ffff00', bi: true, label: 'ssh: losses, skips', lx: 1032, ly: 445 },
  { id: 'f12', d: 'M1425 690 L1425 860 L730 860', color: '#00ff00', label: 'Realtime to the HUD', lx: 1000, ly: 850 },
  { id: 'f13', d: 'M730 135 L765 135 L765 240 L850 240', color: '#00ff00', label: 'Deploy job: on', lx: 772, ly: 262 },
];

function Dots({ f }: { f: Flow }) {
  if (f.dead) return null;
  const dur = f.dur ?? 3.2;
  const n = 3;
  const dots = [];
  for (let i = 0; i < n; i++) {
    dots.push(
      <circle key={i} r="4.5" fill={f.color} className={s.dot} style={{ filter: `drop-shadow(0 0 5px ${f.color})` }}>
        <animateMotion dur={`${dur}s`} begin={`${(-dur * i) / n}s`} repeatCount="indefinite">
          <mpath href={`#${f.id}`} />
        </animateMotion>
      </circle>,
    );
    if (f.bi) {
      dots.push(
        <circle key={`r${i}`} r="4.5" fill={f.color} className={s.dot} style={{ filter: `drop-shadow(0 0 5px ${f.color})` }}>
          <animateMotion dur={`${dur}s`} begin={`${(-dur * i) / n - dur / 6}s`} repeatCount="indefinite" keyPoints="1;0" keyTimes="0;1" calcMode="linear">
            <mpath href={`#${f.id}`} />
          </animateMotion>
        </circle>,
      );
    }
  }
  return <>{dots}</>;
}

async function hermesTasks(): Promise<{ tasks: Record<string, string[]>; updatedAt: string | null }> {
  try {
    const db = supabaseAdmin();
    if (!db) return { tasks: {}, updatedAt: null };
    const { data } = await db.from('kalshirust_system_tasks').select('tasks, updated_at').eq('id', 1).maybeSingle();
    return { tasks: cleanSystemTasks(data?.tasks), updatedAt: data?.updated_at ?? null };
  } catch {
    return { tasks: {}, updatedAt: null };
  }
}

export default async function SystemMap() {
  const hermes = await hermesTasks();
  return (
    <main className={s.page}>
      <div className={s.head}>
        <Link href="/kalshirust" className={s.back}>
          ← Back to the HUD
        </Link>
        <h1 className={s.title}>VITAEGIS // KALSHIRUST SYSTEM MAP</h1>
        <p className={s.sub}>How code, data and money move between your PC, the bot, Hermes, Kalshi, Supabase and this site.</p>
      </div>

      <div className={s.stage}>
        <svg className={s.svg} viewBox="0 0 1610 950" role="img" aria-label="System map of the Vitaegis Kalshi Bitcoin bot">
          <defs>
            <filter id="blur" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="22" />
            </filter>
            <linearGradient id="glass" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#fff" stopOpacity="0.16" />
              <stop offset="0.5" stopColor="#fff" stopOpacity="0.04" />
              <stop offset="1" stopColor="#fff" stopOpacity="0.08" />
            </linearGradient>
            <linearGradient id="spec" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#fff" stopOpacity="0.35" />
              <stop offset="0.4" stopColor="#fff" stopOpacity="0" />
            </linearGradient>
            {NODES.map((n) => (
              <clipPath key={n.id} id={`clip-${n.id}`}>
                <rect x={n.x} y={n.y} width={n.w} height={n.h} rx="22" />
              </clipPath>
            ))}
            <pattern id="gridp" width="40" height="40" patternUnits="userSpaceOnUse">
              <path d="M40 0H0V40" className={s.grid} fill="none" />
            </pattern>
          </defs>

          <rect width="1610" height="950" fill="url(#gridp)" />

          {FLOWS.map((f) => (
            <path key={f.id} id={f.id} d={f.d} stroke={f.color} className={`${s.flow} ${f.dead ? s.flowDead : ''}`} style={f.dead ? undefined : { filter: `drop-shadow(0 0 4px ${f.color})` }} />
          ))}
          {FLOWS.map((f) => (
            <Dots key={`d-${f.id}`} f={f} />
          ))}

          {NODES.map((n, i) => (
            <g key={n.id} className={s.lens} style={{ animationDelay: `${i * 0.35}s` }}>
              <rect x={n.x} y={n.y} width={n.w} height={n.h} rx="22" fill={n.color} opacity="0.28" filter="url(#blur)" />
              <rect x={n.x} y={n.y} width={n.w} height={n.h} rx="22" fill="rgba(0,0,0,0.55)" />
              <rect x={n.x} y={n.y} width={n.w} height={n.h} rx="22" fill="url(#glass)" stroke={n.color} strokeOpacity="0.85" strokeWidth="1.6" />
              <g clipPath={`url(#clip-${n.id})`}>
                <ellipse cx={n.x + n.w * 0.28} cy={n.y - n.h * 0.18} rx={n.w * 0.7} ry={n.h * 0.42} fill="url(#spec)" />
                <rect x={n.x + 1} y={n.y + n.h - 3} width={n.w - 2} height="3" fill={n.color} opacity="0.5" />
              </g>
              <text x={n.x + 20} y={n.y + 34} className={s.nodeTitle} fill={n.color}>
                {n.title}
              </text>
              <text x={n.x + 20} y={n.y + 56} className={s.nodeSub}>
                {n.sub}
              </text>
              {n.lines.map((l, j) => (
                <text key={j} x={n.x + 20} y={n.y + 86 + j * 23} className={s.nodeLine}>
                  {l}
                </text>
              ))}
            </g>
          ))}

          {FLOWS.filter((f) => f.label).map((f) => (
            <text key={`l-${f.id}`} x={f.lx} y={f.ly} className={f.dead ? `${s.flowLabel} ${s.note}` : s.flowLabel} textAnchor={f.id === 'f10' || f.id === 'f12' ? 'middle' : 'start'}>
              {f.label}
            </text>
          ))}
        </svg>
      </div>

      <div className={s.legend}>
        <div className={s.card}>
          <h3 style={{ color: '#00ff00' }}>THE 15-MINUTE LOOP</h3>
          <p>Feeds flow into the bot server. Its Rust loop checks every rule 10 times a second, sends orders to Kalshi, and writes ticks and trades to Supabase. Your HUD reads them back live.</p>
        </div>
        <div className={s.card}>
          <h3 style={{ color: '#0080ff' }}>HOW CODE SHIPS</h3>
          <p>You and Claude Code edit on the PC. Merging to main on GitHub deploys the HUD on Vercel. Bot and Hermes updates go from the PC over SSH on Tailscale, and the GitHub deploy job (tests, build, restart outside the last 2 minutes of a window) also pushes kalshiRUST changes from main.</p>
        </div>
        <div className={s.card}>
          <h3 style={{ color: '#ffff00' }}>HERMES IS SEPARATE</h3>
          <p>Hermes runs on its own server, apart from the bot. It studies losing trades, writes the twice-daily optimization report, and sends it to Signal. It reads trades from Supabase, reaches the bot over SSH for losses and paper skips, and sends reports to Signal.</p>
        </div>
        <div className={s.card}>
          <h3 style={{ color: '#ffffff' }}>THE CHART</h3>
          <p>The live chart is your own HUD at vitaegis.com/kalshirust, built on Supabase Realtime. It is not TradingView.</p>
        </div>
      </div>

      <section className={s.detail} aria-label="What each part does">
        <h2 className={s.detailTitle}>WHAT EACH PART DOES, AND WHAT WOULD MAKE IT MORE PROFITABLE</h2>
        <p className={s.sub}>
          {hermes.updatedAt ? `Tasks refreshed by Hermes on ${new Date(hermes.updatedAt).toLocaleDateString('en-US', { timeZone: 'Pacific/Honolulu', dateStyle: 'medium' })}. Nodes Hermes has not covered show the starter list.` : `Starter tasks, ${TASKS_UPDATED}. ${TASKS_SOURCE}`}
        </p>
        <div className={s.detailGrid}>
          {NODE_INFO.map((n) => (
            <article key={n.id} className={s.card} style={{ borderColor: n.color }}>
              <h3 style={{ color: n.color }}>{n.name}</h3>
              <p>{n.does}</p>
              <h4 className={s.tasksHead}>PROFIT TASKS</h4>
              <ul className={s.tasks}>
                {(hermes.tasks[n.id] ?? n.tasks).map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </section>
    </main>
  );
}
