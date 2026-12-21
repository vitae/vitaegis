import unittest

import collector as c


class Parse(unittest.TestCase):
    def test_binance_trade_side_and_liquidation(self):
        v = c.Venue("binance")
        c.parse_binance(v, {"data": {"e": "aggTrade", "p": "100000.0", "q": "0.5", "m": False}})
        c.parse_binance(v, {"data": {"e": "aggTrade", "p": "99999.0", "q": "0.2", "m": True}})
        c.parse_binance(v, {"data": {"e": "forceOrder", "o": {"S": "SELL", "p": "99000", "ap": "99100", "q": "2", "z": "1.5"}}})
        c.parse_binance(v, {"data": {"e": "markPriceUpdate", "p": "100001.5", "r": "0.0001"}})
        s = v.snapshot()
        self.assertEqual((s["buy"], s["sell"], s["n"], s["px"]), (0.5, 0.2, 2, 99999.0))
        self.assertAlmostEqual(s["liq_long"], 99100 * 1.5)
        self.assertEqual((s["mark"], s["funding"]), (100001.5, 0.0001))
        self.assertEqual(v.snapshot()["buy"], 0.0, "a snapshot resets the second")

    def test_binance_depth_top_levels(self):
        v = c.Venue("binance")
        bids = [[str(100000 - i), "1"] for i in range(20)]
        asks = [[str(100001 + i), "2"] for i in range(20)]
        c.parse_binance(v, {"data": {"e": "depthUpdate", "b": bids, "a": asks}})
        self.assertEqual((v.bid_depth, v.ask_depth), (10.0, 20.0))

    def test_bybit_book_snapshot_then_delta_and_trades(self):
        v, book = c.Venue("bybit"), c.BybitBook()
        c.parse_bybit(v, book, {"topic": "orderbook.50.BTCUSDT", "type": "snapshot", "data": {"b": [["100", "3"], ["99", "2"]], "a": [["101", "1"]]}})
        c.parse_bybit(v, book, {"topic": "orderbook.50.BTCUSDT", "type": "delta", "data": {"b": [["99", "0"], ["98", "5"]], "a": []}})
        self.assertEqual((v.bid_depth, v.ask_depth), (8.0, 1.0))
        c.parse_bybit(v, book, {"topic": "publicTrade.BTCUSDT", "data": [{"p": "100", "v": "0.3", "S": "Buy"}, {"p": "99", "v": "0.1", "S": "Sell"}]})
        c.parse_bybit(v, book, {"topic": "allLiquidation.BTCUSDT", "data": [{"price": "100", "size": "2", "side": "Buy"}]})
        s = v.snapshot()
        self.assertEqual((s["buy"], s["sell"], s["liq_long"]), (0.3, 0.1, 200.0))

    def test_okx_contracts_become_btc(self):
        v = c.Venue("okx")
        c.parse_okx(v, {"arg": {"channel": "trades"}, "data": [{"px": "100000", "sz": "50", "side": "buy"}, {"px": "99990", "sz": "10", "side": "sell"}]})
        c.parse_okx(v, {"arg": {"channel": "books5"}, "data": [{"bids": [["99999", "100", "0", "1"]], "asks": [["100001", "200", "0", "1"]]}]})
        s = v.snapshot()
        self.assertEqual((s["buy"], s["sell"]), (0.5, 0.1))
        self.assertEqual((s["bid"], s["ask"]), (1.0, 2.0))

    def test_row_has_every_table_column(self):
        bn, by, okx = c.Venue("a"), c.Venue("b"), c.Venue("c")
        row = c.row_for(1_800_000_000, bn, by, okx, {"up": 0.55, "slug": "btc-updown-15m-1"})
        self.assertEqual(len(row), 28)
        self.assertEqual(row["ts"], "2027-01-15T08:00:00Z")
        self.assertEqual(row["pm_up"], 0.55)

    def test_polymarket_slug_is_the_window_start(self):
        self.assertEqual(c.polymarket_slug(1_800_000_899), "btc-updown-15m-1800000000")


if __name__ == "__main__":
    unittest.main()
