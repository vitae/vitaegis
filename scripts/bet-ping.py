#!/usr/bin/env python3
import json, os, sys, time, urllib.request, urllib.parse
from datetime import datetime, timezone

SUPA = "https://fsrxacvcqftelbjdqlnm.supabase.co"
KEY = os.environ.get("BETPING_SUPABASE_KEY", "")
STATE = os.path.expanduser("~/.bet-ping-state")
ENV = os.path.expanduser("~/.hermes/.env")


def env_vars():
    out = {}
    for line in open(ENV):
        line = line.strip()
        if "=" in line and not line.startswith("#"):
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def get(path):
    req = urllib.request.Request(SUPA + path, headers={"apikey": KEY, "Authorization": "Bearer " + KEY})
    return json.load(urllib.request.urlopen(req, timeout=20))


def send(text):
    e = env_vars()
    body = {"jsonrpc": "2.0", "id": 1, "method": "send", "params": {"account": e["SIGNAL_ACCOUNT"], "recipient": [e["SIGNAL_HOME_CHANNEL"]], "message": text}}
    req = urllib.request.Request("http://127.0.0.1:8080/api/v1/rpc", data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    urllib.request.urlopen(req, timeout=20).read()


def fmt(r):
    cid = r.get("client_order_id") or ""
    kind = "PAPER" if cid.startswith("sim-") else "REAL"
    rule = (r.get("message") or "").split(" |")[0].replace("sim ", "", 1)
    side = (r.get("side") or "").upper()
    price = float(r.get("price_cents") or 0)
    count = float(r.get("count") or 0)
    cost = price * count / 100.0
    fee = float(r.get("fee_cents") or 0) / 100.0
    win = count * (100 - price) / 100.0 - fee
    py = r.get("model_prob")
    p = None if py is None else (float(py) if side == "YES" else 1 - float(py))
    exp = None if p is None else p * win - (1 - p) * (cost + fee)
    spot, strike = r.get("spot"), r.get("strike")
    dist = "" if not spot or not strike else " | BTC $%.0f vs strike $%.0f (%+.0f)" % (spot, strike, spot - strike)
    secs = r.get("seconds_to_close")
    chance = "" if p is None else " | win chance %.0f%%" % (p * 100)
    expected = "" if exp is None else " | expected %+.2f" % exp
    return "%s BET %s %s x%d @ %.0fc | cost $%.2f | win +$%.2f | lose -$%.2f%s%s%s | %ss left | %s" % (
        kind, rule, side, count, price, cost, win, cost + fee, chance, expected, dist, secs if secs is not None else "?", (r.get("ticker") or "")[-12:])


def fmt_settle(r):
    cid = r.get("client_order_id") or ""
    kind = "PAPER" if cid.startswith("sim-") else "REAL"
    rule = (r.get("message") or "").split(" |")[0].replace("sim ", "", 1) or cid.split("-")[1:2] and cid.split("-")[1]
    side = (r.get("side") or "").upper()
    head = "%s %s %s @ %.0fc" % (kind, rule, side, float(r.get("price_cents") or 0))
    pnl = float(r.get("pnl_cents") or 0) / 100.0
    return "%s WON +$%.2f" % (head, pnl) if pnl > 0 else "%s LOST" % head


def settles():
    state = STATE + "-settle"
    if not os.path.exists(state):
        open(state, "w").write(datetime.now(timezone.utc).isoformat())
        return
    last = open(state).read().strip()
    q = "/rest/v1/kalshirust_events?select=*&kind=eq.settle&created_at=gt.%s&order=created_at.asc&limit=50&client_order_id=not.like.shadow-*&client_order_id=not.like.manual-*" % urllib.parse.quote(last)
    for r in get(q):
        if r.get("client_order_id") and r.get("pnl_cents") is not None and float(r.get("cost_cents") or 0) > 0:
            try:
                send(fmt_settle(r))
            except Exception as ex:
                print("send failed", type(ex).__name__)
                break
            time.sleep(1)
        last = r["created_at"]
    open(state, "w").write(last)


def main():
    if not KEY:
        sys.exit("BETPING_SUPABASE_KEY missing")
    if not os.path.exists(STATE):
        open(STATE, "w").write(datetime.now(timezone.utc).isoformat())
        settles()
        return
    last = open(STATE).read().strip()
    q = "/rest/v1/kalshirust_events?select=*&kind=eq.signal&created_at=gt.%s&order=created_at.asc&limit=50&client_order_id=not.like.shadow-*&client_order_id=not.like.manual-*" % urllib.parse.quote(last)
    rows = get(q)
    for r in rows:
        if not r.get("client_order_id") or not r.get("count"):
            last = r["created_at"]
            continue
        try:
            send(fmt(r))
        except Exception as ex:
            print("send failed", type(ex).__name__)
            break
        last = r["created_at"]
        time.sleep(1)
    open(STATE, "w").write(last)
    settles()


main()
