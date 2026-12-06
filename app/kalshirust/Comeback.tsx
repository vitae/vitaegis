'use client';

// The comeback idea: its trades as they land, its record against the win rate the chart predicted,
// and the day-by-day book for real trades, paper trades and the idea itself.

import { useMemo } from 'react';
import { signedDollars, sideLabel, type Trade } from '@/lib/kalshirust';
import { comebackRecord, comebackTrades, dailyRecord } from '@/lib/kalshirust-patterns';
import { Stat, SubHead, Td, Th, TickerLink, hst, tone } from './ui';

const HST = 'Pacific/Honolulu';
const dayKey = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: HST });
const dayLabel = (key: string) =>
  new Date(key + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const pctOf = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : '—');
const field = (note: string | null, re: RegExp) => note?.match(re)?.[1] ?? '—';

export default function Comeback({ trades }: { trades: Trade[] }) {
  const list = useMemo(() => comebackTrades(trades), [trades]);
  const record = useMemo(() => comebackRecord(trades), [trades]);
  const days = useMemo(() => dailyRecord(trades, dayKey), [trades]);
  const pending = record.trades - record.settled;

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat
          label="Comeback trades"
          value={String(record.trades)}
          sub={`${record.live} real, ${record.trades - record.live} paper${pending ? `, ${pending} open` : ''}`}
        />
        <Stat
          label="Won"
          value={record.settled ? `${record.wins} of ${record.settled}` : '—'}
          sub={
            record.winRate != null
              ? `${Math.round(record.winRate * 100)}% so far`
              : 'no settled trade yet'
          }
        />
        <Stat
          label="Chart's win chance"
          value={
            record.expectedWinRate != null ? `${Math.round(record.expectedWinRate * 100)}%` : '—'
          }
          sub="what the chart gave the sides it bought, on average"
        />
        <Stat
          label="Net after fees"
          value={record.settled ? signedDollars(record.pnlCents) : '—'}
          toneClass={tone(record.settled ? record.pnlCents : null)}
          sub="backtest: about +$1.60 a trade at $5"
        />
        <Stat
          label="Status"
          value={record.live ? 'Live' : 'Paper'}
          sub="real orders start on their own once the account holds $5"
        />
      </div>

      <div className="glass-panel rounded-2xl p-4 text-sm leading-relaxed text-white/80">
        <SubHead>Why it fires more than once a window</SubHead>
        <p className="mt-3">
          Each re-entry comes 15 seconds later at a fresh quote, so while the trailing side’s ask is
          still 10¢ or more under the chart’s number, the second and third buys carry the same edge
          as the first. In the backtest the 15-second cadence took the test half from +$185 with one
          entry a window to +$851 at the same win rate: the repeats added profit without diluting
          it, and 8 a side is where they stopped adding anything.
        </p>
        <p className="mt-2">
          The caveat is that repeats inside one window are the same bet taken several times, not
          independent bets: when the window goes against it, every entry loses together. Repeats
          multiply the edge per entry, so they helped here (positive edge) and hurt the retired lead
          idea (negative edge). The check is the daily table below: “Comeback won” should stay close
          to “Chart expected”. If that gap opens for several days, the cadence is the first dial to
          turn down.
        </p>
      </div>

      <div>
        <SubHead>Comeback trades, newest first</SubHead>
        {list.length === 0 ? (
          <p className="mt-3 text-sm text-white/60">
            None yet. It fires in about one window in six, two entries at a time, most often 07:00
            to 14:00 UTC (21:00 to 04:00 HST). The first ones appear here the moment the bot logs
            them.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-white/60">
                <tr>
                  <Th>When (HST)</Th>
                  <Th>Window</Th>
                  <Th>Bet</Th>
                  <Th right>Ask</Th>
                  <Th right>Chart</Th>
                  <Th right>BTC vs strike</Th>
                  <Th right>Turn</Th>
                  <Th>Kind</Th>
                  <Th right>Result</Th>
                </tr>
              </thead>
              <tbody>
                {list.slice(0, 60).map((t) => (
                  <tr key={t.id} className="border-t border-white/5">
                    <Td>{hst(t.at, true)}</Td>
                    <Td>{t.ticker ? <TickerLink ticker={t.ticker} /> : '—'}</Td>
                    <Td>{sideLabel(t.side, t.ticker)}</Td>
                    <Td right>{t.priceCents != null ? `${t.priceCents}¢` : '—'}</Td>
                    <Td right>{field(t.note, /gives it (\d+%)/)}</Td>
                    <Td right>{field(t.note, /BTC ([+-][\d.]+%) from the strike/)}</Td>
                    <Td right>{field(t.note, /turned ([+-][\d.]+%)/)}</Td>
                    <Td>{t.live ? 'real' : 'paper'}</Td>
                    <Td right>
                      {t.pnlCents == null ? (
                        <span className="text-white/50">open</span>
                      ) : (
                        <span className={tone(t.pnlCents)}>
                          {t.pnlCents > 0 ? 'won ' : 'lost '}
                          {signedDollars(t.pnlCents)}
                        </span>
                      )}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div>
        <SubHead>Day by day (HST), settled trades after fees</SubHead>
        {days.length === 0 ? (
          <p className="mt-3 text-sm text-white/60">No settled trade yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-white/60">
                <tr>
                  <Th>Day</Th>
                  <Th right>Real trades</Th>
                  <Th right>Real won</Th>
                  <Th right>Real net</Th>
                  <Th right>Paper trades</Th>
                  <Th right>Paper won</Th>
                  <Th right>Paper net</Th>
                  <Th right>Comeback</Th>
                  <Th right>Comeback won</Th>
                  <Th right>Chart expected</Th>
                  <Th right>Comeback net</Th>
                </tr>
              </thead>
              <tbody>
                {days.map((d) => (
                  <tr key={d.day} className="border-t border-white/5">
                    <Td>{dayLabel(d.day)}</Td>
                    <Td right>{d.real.trades || '—'}</Td>
                    <Td right>
                      {d.real.trades
                        ? `${d.real.wins} (${pctOf(d.real.wins, d.real.trades)})`
                        : '—'}
                    </Td>
                    <Td right>
                      <span className={tone(d.real.trades ? d.real.pnlCents : null)}>
                        {d.real.trades ? signedDollars(d.real.pnlCents) : '—'}
                      </span>
                    </Td>
                    <Td right>{d.paper.trades || '—'}</Td>
                    <Td right>
                      {d.paper.trades
                        ? `${d.paper.wins} (${pctOf(d.paper.wins, d.paper.trades)})`
                        : '—'}
                    </Td>
                    <Td right>
                      <span className={tone(d.paper.trades ? d.paper.pnlCents : null)}>
                        {d.paper.trades ? signedDollars(d.paper.pnlCents) : '—'}
                      </span>
                    </Td>
                    <Td right>{d.comeback.trades || '—'}</Td>
                    <Td right>
                      {d.comeback.trades
                        ? `${d.comeback.wins} (${pctOf(d.comeback.wins, d.comeback.trades)})`
                        : '—'}
                    </Td>
                    <Td right>
                      {d.comeback.trades ? pctOf(d.comeback.expectedWins, d.comeback.trades) : '—'}
                    </Td>
                    <Td right>
                      <span className={tone(d.comeback.trades ? d.comeback.pnlCents : null)}>
                        {d.comeback.trades ? signedDollars(d.comeback.pnlCents) : '—'}
                      </span>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-[11px] text-white/50">
              “Chart expected” is the win rate the chart gave the comeback’s entries that day; the
              idea is working when “won” keeps up with it. Paper columns count every paper idea, the
              comeback included.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
