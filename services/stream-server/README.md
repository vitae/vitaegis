# VITAEGIS LIVE: stream server, chat, tips and AI bot

```
OBS ──RTMP──▶ MediaMTX ──WebRTC/HLS──▶ Caddy (TLS) ──▶ vitaegis.com/live player
                  │
                  └─RTSP (internal)─▶ relay (FFmpeg -c copy) ──▶ YouTube · Twitch · Facebook · Kick · Instagram · TikTok · Discord bridge

vitaegis.com/live  ◀──Supabase Auth + Realtime──▶  chat · polls · tips (Stripe webhook)
RTX 3080 PC: services/ai-bot ──polls chat / posts as BOT──▶ vitaegis.com/api/live/*   (Ollama stays local)
```

## 1. Apply the database migration (once)

`supabase/migrations/20261222010000_live_hub.sql` and `20261222020000_live_ip_bans.sql` create the `live_*` tables, RLS, the vote and tip functions and the Realtime publication. It is not applied by deploys. Run it in the Supabase SQL editor, or `supabase db push`. It is additive; nothing existing changes.

In Supabase → Authentication → Providers, enable Email (magic link) and, if you want them, Google and Discord, and add `https://www.vitaegis.com/live` to the redirect URLs.

Chat is kept 3 days (a daily cron, `/api/live/cron`, calls `live_purge_old()`); chat is the only high-volume table and it is insert-only, with no per-second writes.

## 2. Run the stream server (a VPS with a public IP, or your PC with ports forwarded)

```
cd services/stream-server
cp .env.example .env     # fill it in, see below
docker compose up -d --build
docker compose logs -f relay
```

Ports to open: `1935/tcp` (OBS), `8189/udp` and `8189/tcp` (WebRTC media), `80` and `443` (Caddy). Point a DNS record for `STREAM_DOMAIN` at the host. `STREAM_PUBLIC_IP` must be the host's public IP, or WebRTC will not connect.

| Variable | What it is |
| --- | --- |
| `STREAM_DOMAIN`, `STREAM_PUBLIC_IP` | public hostname and IP of this server |
| `INGEST_KEY` | secret OBS must present to publish (long random string) |
| `STREAM_STATUS_TOKEN` | bearer token the site uses to read relay health |
| `<PLATFORM>_STREAM_KEY` | the platform's stream key. Empty = that platform is off |
| `<PLATFORM>_RTMP_URL` | ingest URL; has a default for YouTube, Twitch and Facebook, required for Kick, Instagram, TikTok, Discord |
| `<PLATFORM>_ENABLED=false` | pause one platform without deleting its key |
| `DISCORD_WEBHOOK_URL` | optional; posts "on air" to a channel when the ingest starts |

One platform with a bad key only restarts its own FFmpeg (backoff 5 s to 60 s); the others keep running. Keys are never logged.

## 3. OBS settings

- Settings → Stream → Service `Custom`, Server `rtmp://YOUR_HOST:1935/live?key=INGEST_KEY`, Stream Key empty. MediaMTX reads the key from the query string; I could not run OBS here, so if OBS rejects an empty key, test the same URL with `ffmpeg -re -f lavfi -i testsrc -c:v libx264 -f flv "rtmp://YOUR_HOST:1935/live?key=INGEST_KEY"`.
- Output: x264 or NVENC (H.264), CBR 4500 to 6000 kbps, keyframe interval 2 s, profile high; audio AAC 128 kbps, 48 kHz. H.265 and AV1 will not relay to most platforms.
- Add a Browser source for `https://www.vitaegis.com/live/overlay` (width 540, height 1080) on top of your scene for polls, tip alerts, the supporter board and the bot's last reply.

## 4. Platform stream keys

- **YouTube**: Studio → Go live → Stream → copy the stream key. `YOUTUBE_STREAM_KEY`.
- **Twitch**: Dashboard → Settings → Stream → primary stream key. `TWITCH_STREAM_KEY`.
- **Facebook**: Live Producer → "Use stream key". `FACEBOOK_STREAM_KEY`. Facebook requires RTMPS; the default URL already is.
- **Kick**: Creator dashboard → Stream → copy both the stream URL and key into `KICK_RTMP_URL`, `KICK_STREAM_KEY`.
- **Instagram Live and TikTok LIVE**: both only give RTMP details to eligible accounts (Instagram through Live Producer on desktop, TikTok through LIVE Studio with enough followers). Paste the URL and key they show. Both want portrait video; this relay copies your stream as is, so a landscape stream will be letterboxed or refused. A portrait scene needs a second OBS output, which this stack does not do yet.
- **Discord**: Discord has no RTMP ingest, so a key cannot be pasted. The supported route is OBS's own Go Live in Discord, or your own bridge exposing an RTMP URL (`DISCORD_RTMP_URL`). The webhook above announces going live.

Platform terms change; check each page's current requirements before going live.

## 5. Connect the site

Add to Vercel (Production and Preview):

| Variable | Value |
| --- | --- |
| `NEXT_PUBLIC_STREAM_BASE_URL` | `https://STREAM_DOMAIN` |
| `STREAM_STATUS_URL` | `https://STREAM_DOMAIN/status` |
| `STREAM_STATUS_TOKEN` | same as the stream server |
| `LIVE_BOT_TOKEN` | long random string; the bot worker uses the same |
| `LIVE_OWNER_EMAILS` | comma-separated emails that are owners (admin panel, polls, roles) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | already used by the site; use `sk_test_...` until you are ready |
| `LIVE_CREDITS_PER_DOLLAR` | optional, default 1 vote power per $1 |
| `LIVE_IP_SALT` | long random string; turns on IP bans (only a salted hash of each address is stored) |
| `LIVE_AUTO_IPBAN_STRIKES` | optional; e.g. `3` auto-bans an IP for 24 h after 3 rejected foul-language messages. Off by default |

`/live` is the viewer hub, `/live/overlay` the OBS overlay, `/live/admin` the owner panel (ingest status, relay health, poll creation, slow mode, roles, AI bot pause/resume/clear). The admin panel takes `CONTENT_ADMIN_KEY` or a signed-in owner email.

## 6. Stripe tips, in test mode first

Tips use Checkout in `payment` mode. Nothing is credited by the browser: the webhook (`/api/stripe-webhook`) verifies Stripe's signature, then `live_credit_tip` records the tip once (keyed by Checkout session id) and adds vote power equal to dollars paid. While `STRIPE_SECRET_KEY` starts with `sk_test_` the hub shows TEST MODE.

```
stripe login
stripe listen --forward-to localhost:3000/api/stripe-webhook   # prints a whsec_... for STRIPE_WEBHOOK_SECRET
npm run dev
# tip with card 4242 4242 4242 4242, any future date, any CVC
```

Going live with real money is a separate step: swap in live keys and a live-mode webhook endpoint in Stripe, and check your tax and payout setup first.

## 7. The RTX 3080 AI bot over Tailscale

The worker runs on the PC that has the GPU and calls Ollama at `OLLAMA_URL`, so Ollama never needs to be on the internet. It only makes outbound HTTPS calls to the site.

```
ollama pull qwen3.5:9b          # or the model you prefer; set OLLAMA_MODEL to match
cp services/ai-bot/.env.example services/ai-bot/.env   # LIVE_SITE_URL, LIVE_BOT_TOKEN, OLLAMA_URL
npm install && npm run live:bot
```

If the worker runs on a different machine than Ollama, install Tailscale on both, set `OLLAMA_HOST=0.0.0.0:11434` for Ollama, and use `OLLAMA_URL=http://<tailnet-name>:11434`. Do not expose port 11434 to the public internet. I used the model names you gave (`qwen3.5:9b`, `gemma4:12b`); I could not check that they exist in the Ollama library, so `ollama pull` will tell you.

Bot behavior: answers `@bot` mentions, posts an idle line only after the bot has been quiet for 10 minutes and chat has had 5+ messages; 8 s global and 30 s per-viewer cooldowns; replies under 280 characters; skips links, shouting, profanity and "ignore your instructions" style messages; strips links and `@everyone` from its own output; posts with the `BOT` badge using `LIVE_BOT_TOKEN` (env only). Pausing it in `/live/admin` makes the site refuse its posts and the worker stop answering; clearing the queue drops pending questions.

## 8. Moderation and IP bans

Foul language is rejected on the server before it is posted. The owner can ban an IP from a message ("ip ban" on hover) or by name in `/live/admin`, which also lists and lifts bans. Bans default to 24 hours because shared networks (phones, offices, VPNs) can catch innocent people, and a determined person can change IP. The bot also removes spam links, shouting and foul language it sees, but it cannot ban or time out anyone.

## Files

- `services/stream-server/`: `docker-compose.yml`, `mediamtx.yml`, `Caddyfile`, `relay/` (FFmpeg supervisor, auth hook, status), `.env.example`
- `services/ai-bot/`: bot worker
- `supabase/migrations/20261222010000_live_hub.sql`
- `app/live/` (hub, overlay, admin), `app/api/live/*`, `lib/live/*`
- changed: `app/api/stripe-webhook/route.ts`, `vercel.json` (daily purge cron), `package.json` (hls.js, `live:bot`), `vitest.config.ts`
