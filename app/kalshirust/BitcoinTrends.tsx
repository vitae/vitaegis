'use client';

// Bitcoin Trends: what the chart data gathered so far says, and the bot rule each finding decides.
// Numbers come from the replay harness and the Supabase quote record (STRATEGY.md, Nov 2 to Dec 7).

interface Trend {
  title: string;
  evidence: string;
  rule: string;
}

const TRENDS: Trend[] = [
  {
    title: 'Near the strike the window is a coin flip',
    evidence:
      'Over 273 windows (7 days) the chart call was right about half the time whenever BTC sat within a tenth of a percent of the strike. The call only earns its keep once BTC is clearly past the strike.',
    rule: 'No rule buys on the chart alone near the strike. The chart rule needs a 10c gap with 8+ minutes left; the leader ideas need BTC 0.20% past the strike.',
  },
  {
    title: 'This week leaned UP',
    evidence:
      'UP calls were right 73–77% of the time, DOWN calls 58–64%, while BTC ran from $43.6k to $47k. Side-symmetric rules inherit the week’s drift.',
    rule: 'The hour’s trend gates the favourite, and the comeback skips a side when BTC sits in the top fifth of the hour’s range against it.',
  },
  {
    title: 'The late leader almost always holds',
    evidence:
      'With under 2 minutes left, the leader at 50–60c won 82% and at 60–70c won 87%. Two or more 15-minute sigmas past the strike with 75 s to 4 min left, 99.5% of 2,547 held.',
    rule: 'The late idea buys that leader up to 98c. At 97c a single loss costs about 170 wins, so it only goes live when the walk still pays after the fee.',
  },
  {
    title: 'Real turns come with three signs',
    evidence:
      'The trailing side at 10–29c is worth buying when the last three one-minute closes ran its way, or BTC sits in the bottom fifth of the hour’s range, or volatility is calming (15-min against 60-min under 0.8). On the test half those 43 entries won 51% at about 20c (+$370); the Dec 7 16:45 and 17:00 UTC windows paid +$131 and +$114.',
    rule: 'The comeback stakes x3 on one sign and x5 on two, but only within 0.30% of the strike: farther out the signs did not help.',
  },
  {
    title: 'Winning comeback windows end at 4–6 legs',
    evidence:
      'Once BTC crosses the strike the ask leaves the 10–29c band on its own. The four windows that hit the cap of 8 a side lost every leg (−$166). Buying both sides of one window gave back $35.69 of a $105 win on Dec 7.',
    rule: 'Cap 8 a side, 15 s between legs, and never an entry against the side already held in the window.',
  },
  {
    title: 'Noon to 4 pm Hawaii is dead time',
    evidence:
      '22:00–01:59 UTC the comeback lost on both halves of the replay: 36 legs, 17% won, −$116. Skipping them was +$108 on the training half and +$9 on the test half.',
    rule: 'The comeback sleeps those four hours. The favourite also skips 12–18 UTC.',
  },
  {
    title: 'Do not buy the 15-minute extreme',
    evidence:
      'The leader bought while BTC printed the top tenth of its 15-minute range lost on both halves (−$47 on 234, −$120 on 238). Off the extreme it made +$33 on 166 and +$19 on 258.',
    rule: 'The pullback idea only buys the leader below the top tenth of its range.',
  },
  {
    title: 'The ask is sharper than the chart',
    evidence:
      'Buying the leader where the chart rated it above the ask lost 1–2c a contract against the ask’s own price. Out of sample the chart rule won 65.2% at 65.5c against 68.1% needed and lost $25.',
    rule: 'The chart’s win chance decides stake tiers (x2 from 75%, x3 from 85%) but never overrides the fee: an entry must pay after the fee to go live.',
  },
  {
    title: 'Fees set the bar',
    evidence:
      'Kalshi takes 7% of price × (1 − price) a contract. At 50c that is 1.75c, so a trade must win 53.5%; at 20c it must win 21.1%; at 97c it must win 97.2%.',
    rule: 'Every entry is scored after the fee, and repeat entries are allowed only while the walk still gives the ask 1c or more after it.',
  },
  {
    title: 'Repeats multiply the edge, whatever its sign',
    evidence:
      'The lead idea bought every 30 s: 408 of 629 won (65%) for −$258 because a 65% win rate at 70c loses after fees and the entries piled up in the 22 windows where BTC crossed back.',
    rule: 'Multi-entry windows are kept only where each entry’s edge is positive, and watched by comparing wins against the chart’s expected win rate.',
  },
];

export default function BitcoinTrends() {
  return (
    <ol className="grid gap-4 md:grid-cols-2">
      {TRENDS.map((t, i) => (
        <li key={t.title} className="glass-panel rounded-2xl p-4 text-sm leading-relaxed">
          <h3 className="flex items-baseline gap-2 text-white">
            <span className="text-xs text-vitae-cyan">{String(i + 1).padStart(2, '0')}</span>
            <span className="font-medium">{t.title}</span>
          </h3>
          <p className="mt-2 text-white/75">{t.evidence}</p>
          <p className="mt-2 text-white/90">
            <span className="mr-1.5 text-xs uppercase tracking-[0.2em] text-vitae-magenta">
              Rule
            </span>
            {t.rule}
          </p>
        </li>
      ))}
    </ol>
  );
}
