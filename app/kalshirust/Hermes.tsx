'use client';

import { useMemo } from 'react';
import { signedDollars, sideLabel, type Trade } from '@/lib/kalshirust';
import {
  hermesByTune,
  hermesRecord,
  hermesTrades,
  hermesTune,
  isSettled,
} from '@/lib/kalshirust-patterns';
import { Stat, SubHead, Td, Th, TickerLink, hst, tone } from './ui';

const pct = (x: number | null) => (x != null ? Math.round(x * 100) + '%' : '—');
const field = (note: string | null, re: RegExp) => note?.match(re)?.[1] ?? '—';

export default function Hermes({ trades }: { trades: Trade[] }) {
  const all = useMemo(() => hermesTrades(trades), [trades]);
  const settled = useMemo(() => all.filter(isSettled), [all]);
  const record = useMemo(() => hermesRecord(trades), [trades]);
  const tunes = useMemo(() => hermesByTune(trades), [trades]);
  const open = record.trades - record.settled;

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat
          label="Settled paper trades"
          value={String(record.settled)}
          sub={open ? open + ' more still open' : 'none open right now'}
        />
        <Stat
          label="Won"
          value={record.settled ? record.wins + ' of ' + record.settled : '—'}
          sub={record.winRate != null ? pct(record.winRate) + ' so far' : 'no settled trade yet'}
        />
        <Stat
          label="Chart's win chance"
          value={pct(record.expectedWinRate)}
          sub="what the chart gave the sides it bought, on average"
        />
        <Stat
          label="Net after fees"
          value={record.settled ? signedDollars(record.pnlCents) : '—'}
          toneClass={tone(record.settled ? record.pnlCents : null)}
          sub="paper money, $5 a trade, more on a strong turn"
        />
        <Stat
          label="Latest tune traded"
          value={<span className="text-base">{tunes[0]?.tune ?? '—'}</span>}
          sub="the tune its most recent paper trade ran under"
        />
      </div>

      {tunes.length > 0 && (
        <div>
          <SubHead>By tune, latest first</SubHead>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-white/60">
                <tr>
                  <Th>Tune</Th>
                  <Th right>Trades</Th>
                  <Th right>Settled</Th>
                  <Th right>Won</Th>
                  <Th right>Chart expected</Th>
                  <Th right>Net</Th>
                </tr>
              </thead>
              <tbody>
                {tunes.map((r) => (
                  <tr key={r.tune} className="border-t border-white/5">
                    <Td>{r.tune}</Td>
                    <Td right>{r.trades}</Td>
                    <Td right>{r.settled}</Td>
                    <Td right>{r.settled ? r.wins + ' (' + pct(r.winRate) + ')' : '—'}</Td>
                    <Td right>{pct(r.expectedWinRate)}</Td>
                    <Td right>
                      <span className={tone(r.settled ? r.pnlCents : null)}>
                        {r.settled ? signedDollars(r.pnlCents) : '—'}
                      </span>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div>
        <SubHead>Settled trades, newest first</SubHead>
        {settled.length === 0 ? (
          <p className="mt-3 text-sm text-white/60">
            {open
              ? open + ' open. Each one lands here when its 15-minute window settles.'
              : 'None yet. The rule started on Dec 7 and fires in about one window in six; each trade lands here when its window settles.'}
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
                  <Th>Tune</Th>
                  <Th right>Stake</Th>
                  <Th right>Result</Th>
                </tr>
              </thead>
              <tbody>
                {settled.slice(0, 100).map((t) => (
                  <tr key={t.id} className="border-t border-white/5">
                    <Td>{hst(t.at, true)}</Td>
                    <Td>{t.ticker ? <TickerLink ticker={t.ticker} /> : '—'}</Td>
                    <Td>{sideLabel(t.side, t.ticker)}</Td>
                    <Td right>{t.priceCents != null ? t.priceCents + '¢' : '—'}</Td>
                    <Td right>{field(t.note, /gives it (\d+%)/)}</Td>
                    <Td right>{field(t.note, /BTC ([+-][\d.]+%) from the strike/)}</Td>
                    <Td right>{field(t.note, /turned ([+-][\d.]+%)/)}</Td>
                    <Td>{hermesTune(t) ?? '—'}</Td>
                    <Td right>
                      {field(t.note, /stake (x[\d.]+)/) === '—'
                        ? 'x1'
                        : field(t.note, /stake (x[\d.]+)/)}
                    </Td>
                    <Td right>
                      <span className={tone(t.pnlCents)}>
                        {(t.pnlCents ?? 0) > 0 ? 'won ' : 'lost '}
                        {signedDollars(t.pnlCents ?? 0)}
                      </span>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
            {settled.length > 100 && (
              <p className="mt-2 text-[11px] text-white/50">
                Showing the latest 100 of {settled.length}.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
