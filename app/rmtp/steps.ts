export interface GoLiveStep {
  id: string;
  title: string;
  owner: 'you' | 'claude' | 'both';
  summary: string;
  prompt: string;
}

const CONTEXT =
  'Repo: vitae/vitaegis. Read docs in services/stream-server/README.md and the guide at app/rmtp first. The public live hub is at /live (the guide and preview are at /rmtp), API routes are under app/api/live, helpers in lib/live, the stream stack in services/stream-server, the AI bot in services/ai-bot, and the schema in supabase/migrations/20261222*. Pushes to claude/* branches auto-merge to main, so keep work safe to deploy. Stripe stays in test mode unless I say otherwise in this thread. ';

export const STEPS: GoLiveStep[] = [
  {
    id: 'database',
    title: 'Switch on the database and logins',
    owner: 'both',
    summary:
      'Apply the live-hub migrations to Supabase, turn on email, Google and Discord sign-in, and check the security rules.',
    prompt:
      CONTEXT +
      'Task: apply supabase/migrations/20261222010000_live_hub.sql and 20261222020000_live_ip_bans.sql to my Supabase project after showing me the SQL and getting my OK. Then run the Supabase security and performance advisors and fix anything they flag on the live_* tables. Walk me through enabling Email magic link, Google and Discord providers and adding https://www.vitaegis.com/live to the redirect URLs. Finish by signing up a test user, creating a profile, posting a chat message through /api/live/chat, and confirming Realtime delivers it. Report what you verified and what you could not.',
  },
  {
    id: 'server',
    title: 'Deploy the stream server',
    owner: 'both',
    summary: 'Put MediaMTX, the relay and HTTPS on a VPS or your PC with a domain.',
    prompt:
      CONTEXT +
      'Task: help me deploy services/stream-server. Ask me which host I am using (a VPS or my own PC) and my domain, then give exact steps: DNS record, firewall ports 1935/tcp, 8189/udp+tcp, 80, 443, copying .env.example to .env with a long random INGEST_KEY and STREAM_STATUS_TOKEN, docker compose up, and checking logs. Test ingest with an ffmpeg test pattern, then confirm WebRTC (WHEP) and HLS play in the /live page. Then list the Vercel env vars to set (NEXT_PUBLIC_STREAM_BASE_URL, STREAM_STATUS_URL, STREAM_STATUS_TOKEN) and confirm /live/admin shows ingest online. Fix any bug you find in the stack.',
  },
  {
    id: 'obs',
    title: 'Connect OBS and every platform',
    owner: 'both',
    summary:
      'OBS settings, then YouTube, Twitch, Facebook, Kick, Instagram, TikTok and the Discord route.',
    prompt:
      CONTEXT +
      'Task: walk me through OBS and each platform one at a time. First verify the OBS ingest URL format with the INGEST_KEY query against the real MediaMTX auth hook and correct the README if it is wrong. Then, for each of YouTube, Twitch, Facebook, Kick, Instagram, TikTok and Discord, check the platforms current requirements (look them up, do not rely on memory), tell me where to find the URL and key, and confirm the relay health shows green in /live/admin. Tell me honestly which platforms need portrait video or eligibility, and propose a second portrait OBS output if needed.',
  },
  {
    id: 'tips',
    title: 'Tip jar in Stripe test mode',
    owner: 'both',
    summary: 'Run a full test payment, confirm votes are credited once, and rehearse refunds.',
    prompt:
      CONTEXT +
      'Task: prove the tip jar works in Stripe TEST mode. Use the Stripe CLI to forward webhooks to /api/stripe-webhook, make a tip with the test card 4242 4242 4242 4242, and verify: the tip row appears, vote power is credited exactly once even if the webhook is delivered twice, the alert shows in /live/overlay, and a failed or abandoned checkout credits nothing. Review lib/live/tip-webhook.ts and the live_credit_tip function for race conditions or ways to cheat the vote count, and add tests. Do NOT switch to live keys; instead write me a go-live checklist for real payments (live keys, live webhook endpoint, payout and tax setup, refund and dispute policy).',
  },
  {
    id: 'bot',
    title: 'Run the AI bot on the RTX 3080',
    owner: 'both',
    summary: 'Ollama, Tailscale, the worker as a background service, and a pause switch test.',
    prompt:
      CONTEXT +
      'Task: get services/ai-bot running on my RTX 3080 Windows PC. Help me install Ollama, pull a model that fits 12 GB (check which of qwen3.5:9b or gemma4:12b actually exist and fit, and pick one), set up Tailscale if the worker and Ollama are on different machines, create LIVE_BOT_TOKEN, run the worker as a service that restarts on boot, and test: an @bot question gets an answer with the BOT badge, spam is removed by the bot, the pause button in /live/admin stops it, and an injection attempt is refused. Measure answer latency and tune num_predict and cooldowns.',
  },
  {
    id: 'persona',
    title: 'Teach the bot to moderate, answer and encourage votes',
    owner: 'claude',
    summary: 'Tune its voice, the voting nudges and the optional 10% win-share mention.',
    prompt:
      CONTEXT +
      'Task: review services/ai-bot/src/logic.ts. The bot should moderate chat (remove spam and foul language), answer questions about the stream, encourage people to vote in the open poll, and occasionally and optionally mention that anyone who won using our information may tip 10 percent of the win. Write 30 test conversations (including hostile ones, jailbreaks, requests for guaranteed wins and for financial advice) and make the persona pass all of them. Make sure the bot never calls the 10 percent an obligation or fee and never promises wins. Add the tests to the repo.',
  },
  {
    id: 'payments',
    title: 'More ways to pay: Cash App Pay, Venmo, Bitcoin',
    owner: 'both',
    summary: 'Decide which rails are worth it and add them next to the card tip button.',
    prompt:
      CONTEXT +
      'Task: research current options (look them up) for Cash App Pay through Stripe, Venmo (PayPal), and Bitcoin, including whether Stripe supports native BTC or only stablecoins, fees, availability in my country, and what each needs from me. Recommend which to build. Then build the approved ones into the tip panel (app/live/Panels.tsx) crediting vote power only from a verified server-side webhook, with tests. The existing Lightning, on-chain and Monero rails are in lib/donate.ts and /donate; reuse them for Bitcoin if that is simpler.',
  },
  {
    id: 'private',
    title: 'Private paid chat room',
    owner: 'claude',
    summary: 'A second room that only paid members can read and write in.',
    prompt:
      CONTEXT +
      'Task: build the PRIVATE tab in the chat. Design first: a paid-access flag per user (granted by a verified payment or by me), a second room in the database with Row Level Security so that non-members cannot read it even through Realtime, server-side checks in the chat routes, moderation parity with the public room, and an admin screen to grant and revoke access. Show me the design and the migration before applying anything. Add tests for access control.',
  },
  {
    id: 'legal',
    title: 'Check the win-share ask and the rules of the road',
    owner: 'you',
    summary: 'A checklist to take to a lawyer or accountant before real money flows.',
    prompt:
      CONTEXT +
      'Task: I want to ask viewers to tip 10 percent of winnings they make using our information. Research (look up current sources, cite them) the risks of tying payment to trading or prediction-market information: investment adviser and commodity trading adviser rules, CFTC and Kalshi rules, state gambling and money-transmitter issues, sweepstakes and tip-jar rules, tax treatment of tips, and Stripe, YouTube, Twitch and Kick terms. Produce a plain-language checklist and the exact disclaimers to show on the site and in the bot, and mark clearly that this is not legal advice and I should review it with a professional.',
  },
  {
    id: 'launch',
    title: 'Rehearse, then go live',
    owner: 'both',
    summary:
      'A dress rehearsal with friends, load and moderation drills, monitoring, then the announcement.',
    prompt:
      CONTEXT +
      'Task: run a go-live rehearsal. Create a checklist and execute what you can: load test chat with 200 simulated users against a preview deployment without hitting production data, test slow mode, bans, IP bans and timeouts, confirm Supabase disk and request usage stays small (we had a disk alert before, see the project notes), set up uptime alerts for the stream server and the bot, write the runbook for what to do if the stream drops or the bot misbehaves, and draft the announcement posts for each platform. End with a go or no-go list for me.',
  },
];
