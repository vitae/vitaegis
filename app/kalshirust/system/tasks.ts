export type NodeInfo = {
  id: string;
  name: string;
  color: string;
  does: string;
  tasks: string[];
};

export const TASKS_UPDATED = 'Dec 21, 2026';
export const TASKS_SOURCE = 'Drafted from the project’s own test results. Hermes refresh is proposed, not running yet.';

export const NODE_INFO: NodeInfo[] = [
  {
    id: 'bot',
    name: 'BOT SERVER',
    color: '#00ff00',
    does: 'Runs kalshi_btc_bot, a Rust program on an AWS Lightsail server. It reads every exchange feed, re-checks every rule 10 times a second, sizes each stake, places and manages Kalshi orders, and logs a tick every second plus every trade to Supabase. Live and paper accounts run side by side, and each window locks to one side, UP or DOWN.',
    tasks: [
      'Keep the near-strike skip: no entries within $25 of strike with 5+ minutes left.',
      'Add a real-money daily loss stop; today only the $100 total stop exists.',
      'Cut taker fees by testing the post-only maker loop on paper first.',
      'Promote a paper rule to real money only after 20+ paper trades at 75%+ wins.',
    ],
  },
  {
    id: 'hermes',
    name: 'HERMES SERVER',
    color: '#ffff00',
    does: 'A separate server from the bot. Hermes reviews every losing trade, proposes paper-only skips that must lose on both earlier and later days of past data, and writes an optimization report at 6 AM and 6 PM HST that goes to Signal. It reads Supabase and reaches the bot over SSH for losses and skips.',
    tasks: [
      'Refresh this task list from each optimization report so it stays current.',
      'Rank skip ideas by dollars saved per month, not by loss count.',
      'Flag any live rule whose win rate falls under its estimate for 20+ trades.',
      'Check the Anthropic credit balance before each report so it cannot silently stop again.',
    ],
  },
  {
    id: 'feeds',
    name: 'PRICE FEEDS',
    color: '#00ffff',
    does: 'Live Bitcoin data from Coinbase, Kraken, Bitstamp, Gemini and Hyperliquid: trades, order books and buy/sell flow. The bot uses them to estimate where the settlement price will land and how far it is from the strike.',
    tasks: [
      'Test each new signal against Kalshi’s own price before it can touch a rule.',
      'Drop any feed that adds no edge to cut logging cost.',
      'Add a news calendar and implied volatility as paper-only trials.',
    ],
  },
  {
    id: 'kalshi',
    name: 'KALSHI API',
    color: '#ffffff',
    does: 'The exchange. It posts each 15-minute KXBTC15M window with a strike, an order book, and settles winners at $1. The bot sends orders and reads fills here.',
    tasks: [
      'Compare every fill against the quoted price to measure slippage.',
      'Avoid 60-69c entries with 3-7 minutes left, which tested as losers.',
      'Track fees per trade so edge is always measured after fees.',
    ],
  },
  {
    id: 'supabase',
    name: 'SUPABASE',
    color: '#00ff00',
    does: 'The shared database and live feed. It stores kalshirust_ticks_1s, kalshirust_events and the trade tables, and broadcasts changes through Realtime so the HUD updates without refreshing.',
    tasks: [
      'Keep per-second writes batched so disk use stays under the Medium plan limit.',
      'Keep the 60-day retention so the data Hermes studies stays fast to query.',
      'Backfill any gap in trades after an outage before the next report runs.',
    ],
  },
  {
    id: 'vercel',
    name: 'VERCEL HUD',
    color: '#ffffff',
    does: 'Hosts vitaegis.com. /kalshirust is your own HUD: balance, win rate, the window now, the trade list with expected earnings, and the chart model against Kalshi’s price. It deploys every time main changes.',
    tasks: [
      'Show each rule’s win rate against its own estimate, so overconfident rules stand out.',
      'Show Hermes’s latest report and skips beside the trades they affect.',
      'Show real-money and paper profit per rule per week.',
    ],
  },
  {
    id: 'github',
    name: 'GITHUB',
    color: '#ffffff',
    does: 'Holds the code of record in vitae/vitaegis. Merging to main deploys the HUD on Vercel. The bot deploy job is meant to ship the bot to the server, but it has not been running; deploys go from your PC over SSH instead.',
    tasks: [
      'Turn the deploy job back on with accuracy guards, in the deploy-pipeline thread.',
      'Run typecheck and tests on every change to agent/lib and the bot rules.',
      'Make sure the server never runs code that is not on main.',
    ],
  },
  {
    id: 'tailscale',
    name: 'TAILSCALE MESH',
    color: '#0080ff',
    does: 'A private encrypted network joining your PC, the bot server and the Hermes server. It lets you deploy and restart over SSH without open public ports.',
    tasks: [
      'Alert when the PC drops off the mesh, since restarts then stall.',
      'Give Hermes a narrow SSH key limited to read and skip commands.',
    ],
  },
  {
    id: 'pc',
    name: 'YOUR WINDOWS PC',
    color: '#ffffff',
    does: 'Your working copy at C:\\VITAEGIS\\kalshiRUST with git, PowerShell and the Rust toolchain. Bot builds and restarts run from here over Tailscale.',
    tasks: [
      'Keep the PC, GitHub and server copies identical after every restart.',
      'Move the Kalshi API key out of shell history and rotate it.',
    ],
  },
  {
    id: 'claude',
    name: 'CLAUDE CODE',
    color: '#ff00ff',
    does: 'Writes and edits the bot and HUD code, queries Supabase and Vercel through MCP, and replays past data to test a rule before it goes anywhere near real money.',
    tasks: [
      'Replay every rule change on data since Nov 2 and keep it only if it wins in all three periods.',
      'Ship paper first, real money only on your typed go-ahead.',
    ],
  },
  {
    id: 'gemini',
    name: 'GEMINI',
    color: '#ff8000',
    does: 'Drafts strategy ideas and research prompts that you hand to Claude Code. It does not touch the bot or trade.',
    tasks: [
      'Bring new rule ideas as a testable statement with entry price, time left and distance from strike.',
      'Never skip the replay test, however good an idea sounds.',
    ],
  },
];
