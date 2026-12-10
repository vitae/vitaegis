'use client';

// The bot's learning log: what its hourly tuner and Hermes's tune loop changed, the evidence behind each change,
// and how every rule is scoring on the bot's own record. Fed by the bot's `learn` rows.

import { signedDollars } from '@/lib/kalshirust';
import { PROVEN_WINDOWS, type Learning, type LearnTopic } from '@/lib/kalshirust-learning';
import { cents, hst, pct, Stat, SubHead, Td, Th, tone } from './ui';

const TOPIC: Record<LearnTopic, string> = {
  tuner: 'Tuner',
  proven: 'Proven',
  hermes: 'Hermes',
  rules: 'Rules',
  pullback: 'Hermes',
  finding: 'Hermes',
};
const LOG_ROWS = 60;

export default function Hermes({ learning }: { learning: Learning }) {
  const { notes, decisions, rules, scorecard, tune, findings, pullbackTune } = learning;
  const proven = scorecard.filter((s) => s.proven).length;
  const real = scorecard.filter((s) => s.real);
  const realNet = real.reduce((sum, s) => sum + s.pnlCents, 0);

  if (notes.length === 0 && scorecard.length === 0) {
    return (
      <p className="text-sm text-white/60">
        Nothing learned on this record yet. The bot reports its rules at the next window, the tuner
        rescoring every rule each hour, and Hermes each time it puts a new tune in force.
      </p>
    );
  }

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-2 gap-2 sm:gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat
          label="Windows studied"
          value={learning.windowsReplayed?.toLocaleString('en-US') ?? '—'}
          sub={
            learning.scorecardAt
              ? 'tuner last ran ' + hst(learning.scorecardAt)
              : 'the tuner has not run yet'
          }
        />
        <Stat
          label="Rules proven"
          value={scorecard.length ? proven + ' of ' + scorecard.length : '—'}
          sub={PROVEN_WINDOWS + '+ windows and a positive worst case'}
        />
        <Stat
          label="Real-money rules, net"
          value={real.length ? signedDollars(realNet) : '—'}
          toneClass={tone(real.length ? realNet : null)}
          sub={real.length + ' rules trading for real'}
        />
        <Stat
          label="Hermes tune in force"
          value={<span className="text-base">{tune?.version ?? '—'}</span>}
          sub={tune ? 'since ' + hst(tune.at) : 'no tune reported yet'}
        />
        <Stat
          label="Last change"
          value={<span className="text-base">{notes[0] ? hst(notes[0].at) : '—'}</span>}
          sub={notes[0]?.headline}
        />
      </div>

      <div>
        <SubHead>Hermes&apos;s latest findings</SubHead>
        {findings.length > 0 ? (
          <>
            <p className="mt-1 text-[11px] text-white/50">
              From its research run reported {hst(findings[0].at)}. Hermes studies the bot&apos;s
              quotes and trades every 12 hours.
            </p>
            <ul className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
              {findings.map((f) => (
                <li key={f.id} className="glass-panel rounded-lg px-3 py-2">
                  <div className="text-white/90">{f.headline}</div>
                  {f.evidence && <div className="mt-1 text-xs text-white/60">{f.evidence}</div>}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="mt-2 text-sm text-white/60">
            Hermes has not reported a run on this record yet. Its findings appear here after each
            12-hour research run.
          </p>
        )}
        <p className="mt-3 text-xs text-white/60">
          {pullbackTune
            ? pullbackTune.headline + ' (' + hst(pullbackTune.at) + '). ' + pullbackTune.evidence
            : 'Hermes has not changed the live pullback: the bot runs its built-in numbers. Hermes may move the lead (0.25% to 0.45%), the highest ask (80c to 90c) and the latest entry (2 to 5 minutes left) when a change passes the replay gates.'}
        </p>
      </div>

      {rules.length > 0 && (
        <div>
          <SubHead>Rules in force now</SubHead>
          <ul className="mt-3 grid gap-2 text-sm text-white/80 sm:grid-cols-2">
            {rules.map((r) => (
              <li key={r} className="glass-panel rounded-lg px-3 py-2">
                {r}
              </li>
            ))}
          </ul>
        </div>
      )}

      {decisions.length > 0 && (
        <div>
          <SubHead>What the tuner has decided, and why</SubHead>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-white/60">
                <tr>
                  <Th>Decision</Th>
                  <Th>Evidence</Th>
                  <Th right>Since (HST)</Th>
                </tr>
              </thead>
              <tbody>
                {decisions.map((d) => (
                  <tr key={d.id} className="border-t border-white/5">
                    <Td>
                      <span
                        className={
                          / off$/.test(d.headline)
                            ? 'text-vitae-red'
                            : / on$/.test(d.headline)
                              ? 'text-vitae-green'
                              : 'text-white'
                        }
                      >
                        {d.headline}
                      </span>
                    </Td>
                    <Td>{d.evidence || '—'}</Td>
                    <Td right>{hst(d.at)}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {scorecard.length > 0 && (
        <div>
          <SubHead>Every rule, scored on the bot&apos;s own record</SubHead>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-white/60">
                <tr>
                  <Th>Rule</Th>
                  <Th>Money</Th>
                  <Th right>Entries</Th>
                  <Th right>Windows</Th>
                  <Th right>Won</Th>
                  <Th right>Avg price</Th>
                  <Th right>Net</Th>
                  <Th right>Worst case / window</Th>
                  <Th right>Status</Th>
                </tr>
              </thead>
              <tbody>
                {scorecard.map((s) => (
                  <tr
                    key={s.rule + (s.real ? '-live' : '-paper')}
                    className="border-t border-white/5"
                  >
                    <Td>{s.rule}</Td>
                    <Td className={s.real ? undefined : 'text-vitae-cyan'}>
                      {s.real ? 'real' : 'paper'}
                    </Td>
                    <Td right>{s.entries}</Td>
                    <Td right>{s.windows}</Td>
                    <Td right>{pct(s.winRate)}</Td>
                    <Td right>{cents(s.avgPriceCents)}</Td>
                    <Td right>
                      <span className={tone(s.pnlCents)}>{signedDollars(s.pnlCents)}</span>
                    </Td>
                    <Td right>
                      {s.windowNetLower == null ? (
                        '—'
                      ) : (
                        <span className={tone(s.windowNetLower)}>
                          {signedDollars(Math.round(s.windowNetLower * 100))}
                        </span>
                      )}
                    </Td>
                    <Td right>
                      {s.proven ? (
                        <span className="text-vitae-green">proven</span>
                      ) : s.windows < PROVEN_WINDOWS ? (
                        s.windows + ' of ' + PROVEN_WINDOWS + ' windows'
                      ) : (
                        'not paying yet'
                      )}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[11px] text-white/50">
            Worst case is the low end of what a window of the rule has netted. A rule is proven once
            it has {PROVEN_WINDOWS} windows and that low end is still above zero.
          </p>
        </div>
      )}

      {tune && tune.params.length > 0 && (
        <div>
          <SubHead>Hermes&apos;s tune {tune.version}</SubHead>
          <dl className="mt-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2 lg:grid-cols-3">
            {tune.params.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3 border-b border-white/5 py-1">
                <dt className="text-white/60">{k}</dt>
                <dd className="text-white">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      <div>
        <SubHead>Log, newest first</SubHead>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-white/60">
              <tr>
                <Th>When (HST)</Th>
                <Th>From</Th>
                <Th>What changed</Th>
                <Th>Evidence</Th>
              </tr>
            </thead>
            <tbody>
              {notes.slice(0, LOG_ROWS).map((n) => (
                <tr key={n.id} className="border-t border-white/5">
                  <Td>{hst(n.at)}</Td>
                  <Td>{TOPIC[n.topic]}</Td>
                  <Td>{n.headline}</Td>
                  <Td>{n.evidence || '—'}</Td>
                </tr>
              ))}
            </tbody>
          </table>
          {notes.length > LOG_ROWS && (
            <p className="mt-2 text-[11px] text-white/50">
              Showing the latest {LOG_ROWS} of {notes.length}.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
