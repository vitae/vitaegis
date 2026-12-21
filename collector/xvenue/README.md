# xvenue collector

Logs Binance, Bybit and OKX perpetual-futures flow, book depth and liquidations, plus the Polymarket 15-minute BTC up
price, one row per second, into Supabase `kalshirust_xvenue_1s`. Logging only: no bot rule reads it.
Run it on a small **non-US** server (Binance, Bybit and OKX block US addresses). Not on the bot's Lightsail box.

## Set up (any Ubuntu 22.04+ box outside the US, 1 vCPU / 1 GB is plenty)

    sudo apt update && sudo apt install -y python3-pip git
    git clone https://github.com/vitae/vitaegis.git && cd vitaegis/collector/xvenue
    pip3 install websockets
    sudo cp xvenue-collector.service /etc/systemd/system/
    sudo nano /etc/xvenue.env        # two lines, see below; never commit this file
    sudo systemctl daemon-reload && sudo systemctl enable --now xvenue-collector
    journalctl -u xvenue-collector -f   # a [health] line every minute; each feed should say "connected"

`/etc/xvenue.env`:

    SUPABASE_URL=https://fsrxacvcqftelbjdqlnm.supabase.co
    SUPABASE_SERVICE_ROLE_KEY=<the service role key from Supabase, Project Settings > API>

Check: `select count(*), max(ts) from kalshirust_xvenue_1s;` should grow by about 60 rows a minute.
Tests: `python3 -m unittest test_collector`.

Columns: `*_buy` / `*_sell` taker volume in BTC that second, `*_bid10` / `*_ask10` BTC resting in the best 10 levels
(OKX best 5), `*_liq_long` / `*_liq_short` USD liquidated, `*_funding`, `pm_up` the Polymarket Up token mid (null when
the market is not found; the slug format is a guess to confirm from the first rows).
