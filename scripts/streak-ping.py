#!/usr/bin/env python3
# Signal alert when the KalshiRUST win gauge enters or leaves the win-streak zone. Reads the public gauge API; trades nothing.
import json, os, time, urllib.request

URL = "https://www.vitaegis.com/api/kalshirust/gauge"
STATE = os.path.expanduser("~/.streak-ping-state")
ENV = os.path.expanduser("~/.hermes/.env")
STALE_SECS = 1800

ENTER = (
    "WIN-STREAK ZONE ON | Forecast paper has won %d in a row and BTC is calm (5 min at %.2fx the hour). "
    "Dec 10-24 replay: Forecast bets placed in this zone won 70 of 77 (91%%) against 27 of 37 (73%%) outside it. "
    "How long it lasts: 25 zones, half gave 1 win or none, 4 in 10 gave 3 or more, 1 in 8 gave 5 or more, longest 13. "
    "It ends on the first Forecast loss or when BTC stops being calm. "
    "Now: %s leads by %.2f sigma, %d%% measured chance, %s."
)


def env_vars():
    out = {}
    for line in open(ENV):
        line = line.strip()
        if "=" in line and not line.startswith("#"):
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def send(text):
    e = env_vars()
    body = {"jsonrpc": "2.0", "id": 1, "method": "send", "params": {"account": e["SIGNAL_ACCOUNT"], "recipient": [e["SIGNAL_HOME_CHANNEL"]], "message": text}}
    req = urllib.request.Request("http://127.0.0.1:8080/api/v1/rpc", data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    urllib.request.urlopen(req, timeout=20).read()


def load():
    try:
        return json.load(open(STATE))
    except Exception:
        return {"on": False, "since": 0, "seen": 0}


def main():
    st = load()
    now = int(time.time())
    g = json.load(urllib.request.urlopen(URL, timeout=20)).get("now")
    if g is None:
        if st["on"] and now - st.get("seen", 0) > STALE_SECS:
            send("WIN-STREAK ZONE: no reading from the bot for 30 minutes, treating the zone as over.")
            st = {"on": False, "since": 0, "seen": now}
            json.dump(st, open(STATE, "w"))
        return
    zone = bool(g.get("streak_zone"))
    if zone and not st["on"]:
        side = "UP" if g.get("side") == "yes" else "DOWN"
        send(ENTER % (g.get("streak", 0), g.get("vol_ratio", 0), side, g.get("sigma", 0), round(100 * g.get("win_chance", 0)), "TRADE zone" if g.get("zone") == "trade" else "SKIP zone, under the Forecast line"))
        st = {"on": True, "since": now, "off": 0}
    elif not zone and st["on"]:
        st["off"] = st.get("off", 0) + 1
        if st["off"] >= 3:
            why = "Forecast paper lost" if g.get("streak", 0) < 2 else "BTC is no longer calm (5 min at %.2fx the hour)" % g.get("vol_ratio", 0)
            send("WIN-STREAK ZONE OFF after %d min | %s." % ((now - st["since"]) // 60, why))
            st = {"on": False, "since": 0}
    elif zone:
        st["off"] = 0
    st["seen"] = now
    json.dump(st, open(STATE, "w"))


main()
