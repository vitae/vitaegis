# VITAEGIS_BOT worker

Runs on the RTX 3080 PC next to Ollama. It polls the site's chat, answers `@bot` mentions and posts an occasional idle line, as the `BOT` badge. Setup and env vars are in `../stream-server/README.md`.

```
cp .env.example .env   # fill LIVE_BOT_TOKEN
npm run live:bot       # from the repo root
```
