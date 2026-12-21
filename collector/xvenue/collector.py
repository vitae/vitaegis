#!/usr/bin/env python3
"""Cross-venue collector: Binance, Bybit and OKX perpetual futures plus the Polymarket 15-minute BTC up price.

Runs on a non-US server (those venues block US addresses), aggregates to one row per second and writes
kalshirust_xvenue_1s in Supabase. Logging only: nothing reads the table until the walk-forward test.
Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment (never committed).
"""
import asyncio
import json
import os
import sys
import time
import urllib.request

import websockets

BATCH_SECS = 30
TABLE = "kalshirust_xvenue_1s"
TOP_LEVELS = 10


def book_depth(bids, asks, levels):
    """Sum of quantity over the best `levels` bid and ask levels; each side is [(price, qty), ...]."""
    b = sorted(bids, key=lambda x: -x[0])[:levels]
    a = sorted(asks, key=lambda x: x[0])[:levels]
    return sum(q for _, q in b), sum(q for _, q in a)


class Venue:
    """Per-second accumulator for one venue."""

    def __init__(self, name):
        self.name = name
        self.px = None
        self.buy = 0.0
        self.sell = 0.0
        self.n = 0
        self.liq_long = 0.0
        self.liq_short = 0.0
        self.bid_depth = None
        self.ask_depth = None
        self.funding = None
        self.mark = None
        self.msgs = 0

    def trade(self, price, qty, taker_buy):
        self.px = price
        self.n += 1
        if taker_buy:
            self.buy += qty
        else:
            self.sell += qty

    def liquidation(self, usd, long_liquidated):
        if long_liquidated:
            self.liq_long += usd
        else:
            self.liq_short += usd

    def snapshot(self):
        row = {"px": self.px, "buy": self.buy, "sell": self.sell, "n": self.n, "bid": self.bid_depth, "ask": self.ask_depth,
               "liq_long": self.liq_long, "liq_short": self.liq_short, "funding": self.funding, "mark": self.mark}
        self.buy = self.sell = self.liq_long = self.liq_short = 0.0
        self.n = 0
        return row


def parse_binance(v, msg):
    d = msg.get("data", msg)
    e = d.get("e")
    v.msgs += 1
    if e == "aggTrade":
        v.trade(float(d["p"]), float(d["q"]), not d["m"])
    elif e == "forceOrder":
        o = d["o"]
        usd = float(o.get("ap") or o["p"]) * float(o.get("z") or o["q"])
        v.liquidation(usd, o["S"] == "SELL")
    elif e == "markPriceUpdate":
        v.mark = float(d["p"])
        v.funding = float(d["r"])
    elif "b" in d and "a" in d and e in (None, "depthUpdate"):
        v.bid_depth, v.ask_depth = book_depth([(float(p), float(q)) for p, q in d["b"]], [(float(p), float(q)) for p, q in d["a"]], TOP_LEVELS)


class BybitBook:
    def __init__(self):
        self.bids, self.asks = {}, {}

    def apply(self, data, snapshot):
        if snapshot:
            self.bids, self.asks = {}, {}
        for side, book in (("b", self.bids), ("a", self.asks)):
            for p, q in data.get(side, []):
                p, q = float(p), float(q)
                if q == 0:
                    book.pop(p, None)
                else:
                    book[p] = q


def parse_bybit(v, book, msg):
    topic = msg.get("topic", "")
    v.msgs += 1
    if topic.startswith("publicTrade"):
        for t in msg["data"]:
            v.trade(float(t["p"]), float(t["v"]), t["S"] == "Buy")
    elif topic.startswith("orderbook"):
        book.apply(msg["data"], msg.get("type") == "snapshot")
        v.bid_depth, v.ask_depth = book_depth(list(book.bids.items()), list(book.asks.items()), TOP_LEVELS)
    elif "iquidation" in topic:
        items = msg["data"] if isinstance(msg["data"], list) else [msg["data"]]
        for it in items:
            usd = float(it["price"]) * float(it["size"])
            v.liquidation(usd, it["side"] == "Buy")
    elif topic.startswith("tickers"):
        d = msg["data"]
        if d.get("fundingRate") not in (None, ""):
            v.funding = float(d["fundingRate"])
        if d.get("markPrice") not in (None, ""):
            v.mark = float(d["markPrice"])


OKX_CT_VAL = 0.01


def parse_okx(v, msg):
    ch = msg.get("arg", {}).get("channel", "")
    v.msgs += 1
    if ch == "trades":
        for t in msg["data"]:
            v.trade(float(t["px"]), float(t["sz"]) * OKX_CT_VAL, t["side"] == "buy")
    elif ch == "books5":
        d = msg["data"][0]
        v.bid_depth, v.ask_depth = book_depth([(float(x[0]), float(x[1]) * OKX_CT_VAL) for x in d["bids"]], [(float(x[0]), float(x[1]) * OKX_CT_VAL) for x in d["asks"]], 5)


def row_for(ts, bn, by, okx, pm):
    b, y, o = bn.snapshot(), by.snapshot(), okx.snapshot()
    return {
        "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts)),
        "bn_px": b["px"], "bn_buy": b["buy"], "bn_sell": b["sell"], "bn_n": b["n"], "bn_bid10": b["bid"], "bn_ask10": b["ask"],
        "bn_liq_long": b["liq_long"], "bn_liq_short": b["liq_short"], "bn_funding": b["funding"], "bn_mark": b["mark"],
        "by_px": y["px"], "by_buy": y["buy"], "by_sell": y["sell"], "by_n": y["n"], "by_bid10": y["bid"], "by_ask10": y["ask"],
        "by_liq_long": y["liq_long"], "by_liq_short": y["liq_short"], "by_funding": y["funding"],
        "okx_px": o["px"], "okx_buy": o["buy"], "okx_sell": o["sell"], "okx_n": o["n"], "okx_bid5": o["bid"], "okx_ask5": o["ask"],
        "pm_up": pm.get("up"), "pm_slug": pm.get("slug"),
    }


def post_rows(rows):
    url = os.environ["SUPABASE_URL"].rstrip("/") + f"/rest/v1/{TABLE}?on_conflict=ts"
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    req = urllib.request.Request(url, data=json.dumps(rows).encode(), method="POST", headers={
        "apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json",
        "Prefer": "resolution=ignore-duplicates,return=minimal"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.status


def http_json(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "xvenue-collector"}), timeout=10) as r:
        return json.loads(r.read())


def polymarket_slug(now):
    return f"btc-updown-15m-{int(now // 900 * 900)}"


def polymarket_up(slug):
    """Mid of the Up token of the current 15-minute market, or None when the market is not found."""
    m = http_json(f"https://gamma-api.polymarket.com/markets?slug={slug}")
    if not m:
        return None
    m = m[0]
    outcomes = json.loads(m["outcomes"]) if isinstance(m["outcomes"], str) else m["outcomes"]
    tokens = json.loads(m["clobTokenIds"]) if isinstance(m["clobTokenIds"], str) else m["clobTokenIds"]
    up = tokens[[o.lower() for o in outcomes].index("up")]
    return float(http_json(f"https://clob.polymarket.com/midpoint?token_id={up}")["mid"])


async def ws_loop(name, url, subscribe, handler, stats):
    while True:
        try:
            async with websockets.connect(url, ping_interval=20, max_size=2**22) as ws:
                for s in subscribe:
                    await ws.send(json.dumps(s))
                stats[name] = "connected"
                async for raw in ws:
                    try:
                        handler(json.loads(raw))
                    except Exception as e:  # one bad message must not drop the feed
                        stats[name + "_err"] = repr(e)
        except Exception as e:
            stats[name] = f"down: {e!r}"
            await asyncio.sleep(3)


async def pm_loop(pm):
    while True:
        slug = polymarket_slug(time.time())
        try:
            pm["up"] = await asyncio.get_running_loop().run_in_executor(None, polymarket_up, slug)
            pm["slug"] = slug
        except Exception as e:
            pm["up"], pm["slug"] = None, slug
            pm["err"] = repr(e)
        await asyncio.sleep(5)


async def main():
    for k in ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"):
        if not os.environ.get(k):
            sys.exit(f"{k} is not set")
    bn, by, okx = Venue("binance"), Venue("bybit"), Venue("okx")
    bybit_book = BybitBook()
    pm, stats, pending = {}, {}, []
    tasks = [
        ws_loop("binance", "wss://fstream.binance.com/stream?streams=btcusdt@aggTrade/btcusdt@depth20@100ms/btcusdt@forceOrder/btcusdt@markPrice@1s",
                [], lambda m: parse_binance(bn, m), stats),
        ws_loop("bybit", "wss://stream.bybit.com/v5/public/linear",
                [{"op": "subscribe", "args": ["publicTrade.BTCUSDT", "orderbook.50.BTCUSDT", "allLiquidation.BTCUSDT", "tickers.BTCUSDT"]}],
                lambda m: parse_bybit(by, bybit_book, m) if "topic" in m else None, stats),
        ws_loop("okx", "wss://ws.okx.com:8443/ws/v5/public",
                [{"op": "subscribe", "args": [{"channel": "trades", "instId": "BTC-USDT-SWAP"}, {"channel": "books5", "instId": "BTC-USDT-SWAP"}]}],
                lambda m: parse_okx(okx, m) if "data" in m else None, stats),
        pm_loop(pm),
    ]
    runners = [asyncio.ensure_future(t) for t in tasks]
    last_flush, last_health = time.time(), time.time()
    next_tick = int(time.time()) + 1
    while True:
        await asyncio.sleep(max(0.0, next_tick - time.time()))
        pending.append(row_for(next_tick - 1, bn, by, okx, pm))
        next_tick += 1
        now = time.time()
        if now - last_flush >= BATCH_SECS and pending:
            batch, pending = pending, []
            try:
                await asyncio.get_running_loop().run_in_executor(None, post_rows, batch)
            except Exception as e:
                print(f"[!] write failed ({len(batch)} rows kept for retry): {e!r}", flush=True)
                pending = batch + pending
                pending = pending[-600:]
            last_flush = now
        if now - last_health >= 60:
            print(f"[health] {time.strftime('%H:%M:%S', time.gmtime())} msgs binance={bn.msgs} bybit={by.msgs} okx={okx.msgs} "
                  f"pm_up={pm.get('up')} pending={len(pending)} stats={stats} pm_err={pm.get('err')}", flush=True)
            last_health = now
        for r in runners:
            if r.done():
                raise r.exception() or RuntimeError("a feed task ended")


if __name__ == "__main__":
    asyncio.run(main())
