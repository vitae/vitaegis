'use client';

// Trading video studies: four YouTube lessons read from their captions on Dec 13 2026, restated in
// our own words, with how each idea maps to Kalshi's 15-minute Bitcoin windows. Study notes only:
// nothing here changes a bot rule. Ideas worth testing are listed as paper trials.

import { ExternalLink, Paper, SubHead } from './ui';

interface Source {
  title: string;
  creator: string;
  url: string;
  length: string;
  published: string;
}

interface Study {
  id: string;
  name: string;
  sources: Source[];
  core: string;
  steps?: { title: string; steps: string[] };
  blocks: { title: string; points: string[] }[];
  mapping: string[];
  caveats: string[];
}

const GLOSSARY: [string, string][] = [
  [
    'Swing point',
    'Three candles where the middle one has the lowest low (or highest high). All four teachers start here: price cannot turn without one.',
  ],
  [
    'C1, C2, C3, C4',
    'Candle 1 is the range that gets swept, candle 2 is the swing candle, candle 3 the first candle after it, candle 4 the continuation if the turn was real.',
  ],
  [
    'C2 closure',
    'Candle 2 runs past candle 1’s high or low, then closes back inside candle 1’s range. Read as a turn.',
  ],
  [
    'C3 closure',
    'No C2 closure, so wait: candle 3 must close beyond candle 2’s opening price before the turn counts, and candle 4 is traded.',
  ],
  [
    'C2 reversal into expansion',
    'A swing candle with a small wick that turns and runs in the same candle, so reversal and expansion print together.',
  ],
  [
    'CISD (change in state of delivery)',
    'A close through the opening price of the run of candles that made the high or low. The lower-timeframe proof that a turn happened.',
  ],
  [
    'Gap (fair value gap, FVG)',
    'Three candles where the wicks of the first and third do not overlap. Read as institutional push, and the place a continuation should launch from.',
  ],
  [
    'IRL / ERL',
    'Internal range liquidity (gaps inside a range) and external range liquidity (the range’s highs and lows). Price is framed as moving from one to the other.',
  ],
  ['Key level', 'Only swings and gaps. A swing that forms anywhere else is not trusted.'],
  [
    'Draw on liquidity',
    'The far side of the range price is expected to reach. A continuation lives until the draw is hit.',
  ],
  [
    'Equilibrium (EQ)',
    'The 50% line of the previous candle’s range. A continuation should not retrace past it.',
  ],
  [
    'Protraction / expansion',
    'The two phases inside a candle: protraction builds the wick against the move, expansion builds the body with it.',
  ],
  [
    'OHLC / OLHC',
    'The order a candle prints. A bearish day opens, makes its high, then its low, then closes (OHLC). A bullish one opens, lows, highs, closes (OLHC).',
  ],
  [
    'SMT',
    'Divergence between correlated markets at a key level: one makes a new high or low, the other does not.',
  ],
  [
    'PSP (precision swing point)',
    'The same candle closes bullish on one correlated market and bearish on another at the level. A divergence in closes.',
  ],
  ['Two-stage', 'Two divergences at the same turn, for example an SMT and then a PSP.'],
  [
    'Strength switch / asset sync',
    'The market that looked stronger turns weaker so the lagging market can catch up to a high or low the leader already took.',
  ],
  [
    'Failure swing',
    'A high or low that price turned from without first sweeping liquidity beyond it. A red flag for trading a turn.',
  ],
  [
    'V-shape signature',
    'On the lower timeframe, a real turn runs into the level and straight back out with gaps. Chop at the level is not a turn.',
  ],
  [
    'T-spot',
    'TTrades’ zone inside the higher-timeframe candle where its wick is expected to form.',
  ],
];

const STUDIES: Study[] = [
  {
    id: 'ttrades',
    name: 'TTrades Fractal Model (TTFM)',
    sources: [
      {
        title: 'TTrades Playbook | Fractal Model Fundamentals (TTFM)',
        creator: 'TTrades',
        url: 'https://www.youtube.com/watch?v=TNybDCtwBnc',
        length: '19:54',
        published: 'Jul 19, 2025',
      },
      {
        title: 'Intro To TTrades Fractal Model [Indicator & Settings]',
        creator: 'TTrades',
        url: 'https://www.youtube.com/watch?v=CqMIh-Vvhbg',
        length: '19:35',
        published: 'TTrades channel',
      },
    ],
    core: 'One three-step sequence repeated on any pair of timeframes: a higher-timeframe candle closure sets a one-sided bias, a lower-timeframe change in state of delivery confirms the swing, and the trade is the open-high-low-close of the next higher-timeframe candle. Daily with hourly, hourly with 5-minute, 15-minute with 1-minute: the same steps.',
    steps: {
      title: 'The playbook, in order',
      steps: [
        'Daily bias from closures only. A close below the previous day’s low expects more downside; a sweep of the previous day’s low that fails to close below it expects a turn up. Mirror for highs. No bias, no trade: he does not drop to the hourly without one.',
        'On the hourly, go to the daily swing candle (C2) and check it holds a change in state of delivery in the bias direction. Closure plus CISD together, or nothing.',
        'Find a point of interest in the right half of the previous day’s range: the lower half to buy, the upper half to sell. Gaps, protected highs and lows, and consolidation lows that can be swept.',
        'Wait for an hourly candle closure at that point of interest, the same C2 logic as the daily: it sweeps the prior hour and closes back inside.',
        'Drop to the 5-minute and wait for its own CISD. Only then are entries valid, in candle 3 of the hourly pattern.',
        'Stop on the protected swing (a low that came out of a gap, or one that did not trade past half of the opposing candles). Target 2R, the −1 standard deviation projection of the manipulation leg, or a higher-timeframe level.',
      ],
    },
    blocks: [
      {
        title: 'Rules and fine points',
        points: [
          'The best case for a bearish expansion candle: it opens, makes its high first, gets back inside, then runs lower. If it runs lower first, sweeps lows and comes back, treat it with suspicion. That was his losing example.',
          'If the higher-timeframe candle closes through your point of interest, either drop the bias or cut the target: a big wick means less body is left.',
          'Expansion met with expansion (a hard run one way answered by a hard run the other) is read as a turn.',
          'In a consolidation, expect the side opposite your bias to be swept first, then the move.',
          'Take the entry on the low timeframe but the target from the high timeframe. His example went from 2R to 5.63R by aiming at the hourly target instead of the 5-minute one.',
          'He wants at least 2R per trade, which breaks even at about a 34% win rate.',
          'Hourly candle 2 closing through the previous candle lets candle 3 expand too: one closure sets up the next.',
        ],
      },
      {
        title: 'What his indicator marks (and why it matters)',
        points: [
          'C2, C3 and C4 labels for each higher-timeframe closure. Grey: the setup held through candle 4. Red: it failed in the first candle after. Orange: it failed in the second candle after. A built-in scorecard of whether the closure worked.',
          'The T-spot: the box inside the higher-timeframe candle where its wick should form. For a short, price should push into the box, wick, and leave.',
          'Projections drawn from the bodies of the CISD candles, as targets.',
          'Formation liquidity: the prior candle’s low (or high) that has not yet been taken, drawn as a dotted line. The first target.',
          'Kill-zone filters (for example New York 8:00 to 11:30) that hide setups outside chosen hours, and a table with the time left until the higher-timeframe candle closes.',
          'Stacking: run one copy on daily and hourly and a second on hourly and 5-minute, then trade where the hourly T-spot overlaps the 5-minute one.',
        ],
      },
      {
        title: 'His own numbers',
        points: [
          'Five back-tested trades in the playbook video: 4 won, 1 lost, average 2.79R. He says plainly that five trades is not a sample and the win rate will be lower over more.',
        ],
      },
    ],
    mapping: [
      'A Kalshi window is one 15-minute candle. Its strike is set at the window’s start, so an UP window is, near enough, a 15-minute candle that closes above its open. TTrades’ whole question, will this candle close up or down, is exactly the contract.',
      'Fractal pair for us: the hourly candle closure sets bias, the 15-minute window is the candle we bet, and the 1-minute chart supplies the CISD. Or one step down: the previous 15-minute window’s closure sets bias, the 1-minute confirms.',
      'His OLHC idea gives a timing read inside the window: on an UP window the low should come early, near the open, and the rest of the window builds the body. A window that is still making new lows against an UP bet with 6 minutes left has a big wick and little time for a body.',
      'His red, orange and grey scoring is a test we can run: label every 15-minute C2 closure in our BTC record since Nov 2 and count how often the next window settled in the closure’s direction, against what Kalshi was charging.',
      'His 2R rule translates to price: a binary bought at 33c wins $0.67 for $0.33 risked, about 2R, and breaks even near a 33% win rate plus fees. Our favourites at 70c to 95c are the opposite trade, under 0.5R, and need 70% to 95% wins.',
    ],
    caveats: [
      'Shown on index futures, gold and forex with stops and targets. Kalshi has no stop: the stake is the stop and settlement is the target.',
      'Discretionary. Points of interest and protected lows are judgement calls, so a bot version needs exact definitions before it can be tested.',
    ],
  },
  {
    id: 'afyz',
    name: 'Afyz: Advanced MMXM Logic, Continuations',
    sources: [
      {
        title: 'Advanced MMXM Logic: Continuations',
        creator: 'Afyz',
        url: 'https://www.youtube.com/watch?v=3eTG_b5NTgw',
        length: '1:04:30',
        published: 'Apr 11, 2026',
      },
    ],
    core: 'Stop trying to catch the turn; trade away from it once a candle closure has confirmed it. A confirmed swing needs less evidence to trade from than an unconfirmed one, and each step away from the true reversal needs one less divergence between correlated markets.',
    steps: {
      title: 'Order of operations',
      steps: [
        'Expansion needs a swing, which is a C2 and C3 formation.',
        'Swings only count at key levels: swings or gaps (external or internal range liquidity), on the daily range, a 4-hour gap or an hourly order-paired range. Candle range theory applied to every random candle is rejected outright.',
        'Filter the swing candle with divergence between correlated markets (he calls it cracks in correlation, CIC), the key level, and the candle’s profile (wick size, timing, displacement).',
        'Once the swing candle closes, trade candle 3 and later toward the opposite side of the range, until that side is reached.',
      ],
    },
    blocks: [
      {
        title: 'True reversal versus mechanical reversal',
        points: [
          'A true reversal: two-stage divergence, a key level, the right wick size and displacement, all present while the candle is still printing. That is when you may trade the turn itself.',
          'A mechanical reversal: any candle that closes as a C2. Even without the true-reversal evidence, the close prints an invalidation level you can trade continuation from.',
          'An invalidation, defined: a swing that price will not return to before it delivers the opposite side of the range.',
          'Every true swing delivers the far side of its range. A swing that fails to is a false one, and is usually swept before the real move.',
          'Ranges exist because of the spacing between swings. Proximity decides which low is the real far side of the range and which is just a short-term low on the way.',
        ],
      },
      {
        title: 'Red flags: do not trade the turn, wait for candle 3',
        points: [
          'Failure swings at the level, the biggest one. No liquidity was taken, so there is nothing to reverse from.',
          'Lower-timeframe chop or slow accumulation at the level: a failure to manipulate.',
          'No two-stage divergence at the extreme.',
          'An exaggerated protraction phase, judged in time as well as price: a long wick with 3 hours left is forgivable, the same wick with 1 hour left is not. The deeper the wick, the smaller the body that can follow.',
        ],
      },
      {
        title: 'Where a continuation may launch',
        points: [
          'Continuation does not retrace deeply. Look for gaps in the half of the previous candle’s range nearest the new candle’s open, never near the previous candle’s own open. Equilibrium filters both time and price.',
          'Swing grading: on the way to the draw there will be failure swings against you. Expect continuation signatures there, not turns.',
          'The fundamental signature: a turn on the lower timeframe is a V, into the level and straight out with gaps. Time spent lingering below the level lowers the odds. Consolidation at a key level usually means the next candle opens, sweeps that consolidation to make its wick, and then expands. He says most of his students’ losses come from buying consolidation at key levels.',
        ],
      },
      {
        title: 'Two continuation types',
        points: [
          'Type 1, preferred: expansion away from the true reversal, a retracement into a gap, then expansion again. He says this is the same model others teach as internal-to-external range liquidity (the MMXM trader), liquidity sweep plus structure break plus gap (ICT’s 2022 model), and Garrett’s GxT universal sequence.',
          'Type 2, harder: an order-paired range. Expansion, then consolidation, a sweep of one side, and a run to the internal draw, which is always a failure-swing high. Harder because in a strong market the range low may never be swept.',
        ],
      },
      {
        title: 'The n minus 1 rule',
        points: [
          'Divergences needed to trust a swing: 2 at a true reversal, 1 at a higher-timeframe continuation (the gap), 0 on the entry timeframe.',
          'Reason: the further price has moved from the turn, the more structure has already confirmed it. By the entry timeframe only the V-shape matters; he never looks for a 1- or 3-minute divergence.',
          'Three ways the one divergence shows at a continuation gap: an SMT fill AT the gap (one market fills it, the other does not); a PSP IN the gap (the weakest single form on its own); or both, AT and IN.',
          'Only two ways a swing ever forms: candle 1 runs into a key level and candle 2 turns, or candle 1 creates the key level and candle 2 turns from it.',
        ],
      },
    ],
    mapping: [
      'Our correlated pair is BTC and ETH: the bot has logged ETH every second since Dec 10, so an SMT or PSP check between them at the previous window’s high or low can be measured, not guessed.',
      'Our losses cluster near the strike: all four of Dec 10’s losses were under 0.35 sigmas from it, and 381 of 418 losing favourite buys were under 0.6 sigmas. Afyz’s warning about consolidation at a key level describes those windows: the strike is the level, price chops around it, and the turn has not shown a V. The near-strike skip already in force is close to his rule.',
      'His protraction-in-time point matches Kalshi pricing: a deep move against the side with 10 minutes left can still recover; the same move with 2 minutes left mostly cannot.',
      'The n minus 1 rule suggests where to look for confirmation: on the hour, not on the 1-minute. A 1-minute divergence inside a 15-minute window is noise by his logic.',
    ],
    caveats: [
      'A live class recording: much of it is recall questions to students, and several pieces (asset synchronization, strength switching, gap selection) are deferred to later lectures not covered here.',
      'No win rates or sample sizes are given; “highest probability” is his claim, not a measured number.',
    ],
  },
  {
    id: 'gxt',
    name: 'GxT Universal Sequence, structured approach',
    sources: [
      {
        title: 'The GxT “Universal Sequence” - Structured Approach',
        creator: 'Garrett (GxTradez)',
        url: 'https://www.youtube.com/watch?v=oucPinjDdlk',
        length: '1:27:40',
        published: 'Nov 21, 2025',
      },
    ],
    core: 'A mechanical continuation method built entirely on gaps. Let the turn happen, let it leave a gap, and trade the return to that gap once a divergence between correlated markets confirms it. The same if-then repeats from the weekly candle down to the 3-minute.',
    steps: {
      title: 'The universal sequence',
      steps: [
        'Frame a universal model: price runs from a key level to a draw. Internal to external (gap to range high) or external to internal (range-high sweep back into a gap).',
        'Confirm the turn at the key level with one of three swing formations: a C2 closure, a C3 closure (candle 3 closes past candle 2’s open), or a small-wick C2 reversal into expansion.',
        'Set the invalidation at the previous candle’s equilibrium. After a reversal candle with a large wick, measure the wick; after an expansion candle, measure the whole range. The next candle’s wick should form in the half nearest the move.',
        'Refine to a gap inside that half, close to the higher-timeframe candle’s open. Timeframe alignment: weekly candle, daily gap; daily candle, 4-hour gap; 4-hour candle, 1-hour or 30-minute gap; 1-hour or 30-minute candle, 5- or 3-minute gap. In fast markets he also uses 15-minute gaps for hourly candles.',
        'When price returns to that gap, demand a divergence sequence there (SMT fill, or a PSP), then look for the lower-timeframe V-shape with a close through the opposing candle.',
        'Enter on the first close through, on the gap, or on the order block that forms off the gap. Target the draw. Only take it while the draw is still open.',
      ],
    },
    blocks: [
      {
        title: 'Time: the if-then statements',
        points: [
          'If the previous candle reversed, the next should continue. Weekly: a Tuesday turn sets up a Wednesday continuation. Intraday: an Asia turn sets up London; a London turn sets up New York.',
          'After expansion runs into old highs or lows against the draw, expect a new phase of price (retracement or consolidation), not a turn. Those levels should fail.',
          'After three sessions in one direction, expect a New York retracement: price will not expand in every session.',
          'A deep retracement with no low printed yet before a scheduled news release: expect the release to sweep the low first, then look for the divergence there.',
          'Lagging markets often wait for 10:30 or 12:00 New York to catch up.',
        ],
      },
      {
        title: 'Divergence sequences, his ranking',
        points: [
          'SMT fill: one market trades into the gap, the other does not. The non-filler is the stronger one; trade the weaker one when you can.',
          'Both markets reach the gap: then you need the PSP, a difference in closes on the same candle.',
          'When the strongest market’s divergent candle is not itself a reversal candle, expect a second stage (a two-stage PSP) before the move.',
          'His favourite: the continuation PSP, where the gap-forming candle is itself the PSP, on the most recent gap.',
          'Strength switch: when the leading market reaches its draw, the lagging market switches to weaker to catch up. Trade the lagger to the level the leader already took.',
          'If every correlated market expanded away from the first divergence together, they will usually all reach the same draw, so a fresh divergence near it is likely to break.',
        ],
      },
      {
        title: 'What he admits',
        points: [
          'He closed a winning gold trade early out of fear while price sat in a gap, and it ran about 10R without him. His lesson: do not let moves against the higher-timeframe direction spook you out; they should fail.',
          'He took a loss the same day on the same sequence (a 15-minute SMT fill that failed). Losses come with any model.',
          'A 50% win rate with a decent reward to risk is his realistic target. Expecting 80% from the start is not.',
        ],
      },
    ],
    mapping: [
      'His alignment table puts our window inside the 1-hour candle: the 15-minute window is one quarter of an hour, and his entry gaps for an hourly candle are 5- or 3-minute gaps. A window that opens in the right half of the previous hour’s range, near a 5-minute gap, is the GxT picture of where a continuation hour should launch.',
      'The if-then rule is directly testable on our record: when the previous 15-minute window turned (C2 closure), did the next window continue in that direction more often than its Kalshi price implied?',
      'His “only while the draw is open” rule is a reason to skip: if BTC has already hit the obvious target (the previous window’s high for an UP read) before we enter, the move he trades is spent.',
      'The news point matches the trial already running: since Dec 13 05:00 UTC the paper account skips windows with US high-impact news. He would rather trade the sweep after the release than skip it; our data will say which pays.',
      'Session timing in Hawaii time (winter): London opens about 10 PM HST, the New York stock open is 4:30 AM HST, and his 10:30 and noon New York checkpoints are 5:30 and 7 AM HST.',
    ],
    caveats: [
      'Forex, gold, silver and index futures, read with three or four correlated markets at once. Crypto’s correlated set is thinner (BTC, ETH, perhaps Coinbase versus Hyperliquid futures).',
      'Most examples are his own taken trades, chosen for the lecture. There is no full record of every setup, so the “highest probable” claims are untested here.',
    ],
  },
  {
    id: 'howell',
    name: 'Rande Howell: trading psychology',
    sources: [
      {
        title: 'Master Trading Psychology in UNDER 83 Minutes with Rande Howell',
        creator: 'Words of Rizdom podcast',
        url: 'https://www.youtube.com/watch?v=ICeHYLSXgYI',
        length: '1:22:12',
        published: 'Jul 10, 2025',
      },
    ],
    core: 'The brain traders bring is a survival brain that cannot tell a financial loss from a threat to life. In a game of probability, not certainty, that brain hijacks decisions. The job is to perform the plan, not to win the trade, and to train the body and mind that make performing possible.',
    blocks: [
      {
        title: 'Principles',
        points: [
          'About 95% of daily decisions never pass through deliberate thought. Fear of loss and the rush of a big reward are the same old circuitry, and over-trading is that reward circuit blinding itself to risk.',
          'You do not have emotions; they have you. Breathing and muscle tension are part of the emotion, and past a threshold it takes the thinking mind offline.',
          'The successful trader is an expert at losing: protect the small amounts, keep losses as small as possible, and be ready for the few trades that run.',
          'Trading is about performing, not winning or losing. Execute the plan every time and you extract more than you give back.',
          'Giving a losing trade more room is gambling. His example: a trader exited at a small loss when his own markers were not met, the trade later ran, and to him that was simply the rules working.',
          'The second demon is success. A run of wins feels like a drug, convinces you that you have it, and wrecks a good trading mind. You never have it.',
          'Perfectionism has to go. It is anxiety about being wrong, and it makes you miss trades while gathering more data.',
          'Greed, shame and fear are not bad in themselves; they need managing. Failure teaches, success only reinforces the habit it rewards.',
          'Self-limiting beliefs about money and worth set a ceiling. His example: a trader who kept losing back below $1 million for ten years.',
          'He estimates 2–3% of traders become consistently profitable, and says about 30% of his own clients get there.',
        ],
      },
      {
        title: 'Practices',
        points: [
          'Learn a method on paper until it makes money, then go small when real money starts, because the moment money is added everything changes.',
          'Point a mirror or camera at yourself while trading and notice the tension in face, shoulders and hands, and the held breath.',
          'Breathe from the diaphragm while trading. A heart-rate monitor shows breathing and heart rate settling together.',
          'Set an alert every 10 to 15 minutes to check whether your mind is still in the right state. He says an aggressive trader’s focus lasts about 5 minutes and a typical one’s about 15.',
          'Take a break about every hour, 15 minutes of not thinking. Heavy decision-making burns through focus in an hour to an hour and a half.',
          'After a heavy loss, exercise first to burn the chemistry off, then go back to it.',
          'Mindfulness: notice what you notice as it builds, not afterwards. Then observe the observer: what makes this trader tick, without making it personal.',
          'Find a symbol of discipline that means something to you (his is a Roman centurion) and learn to feel it in the body before trading.',
          'Day trading costs far more than swing trading; anyone day trading needs rest built in.',
        ],
      },
      {
        title: 'After every loss, three questions',
        points: [
          'Was it a method mistake? Then look at the rule, and decide if it still delivers.',
          'Was it a psychological mistake? Then the loss exposed something to work on.',
          'Neither: the plan was followed and it lost. Then it was probability, there is nothing to fix, and he counts that as success.',
        ],
      },
    ],
    mapping: [
      'The three-question loss triage is exactly what the bot needs before any rule change: a loss inside a rule that is winning at its expected rate is probability, not a reason to retune. Our standard, 20 or more paper trades before judging a rule, is that question asked with numbers.',
      'Manual bets (magenta on this page) are where the old brain gets a vote, because the bot has rules and a person clicking has a mood. His alert every 10–15 minutes and hourly break are the human rules for that column.',
      'Paper first, then small real money, then size up only on a proven record, is his advice almost word for word, and it is how the $10,000 paper account and the real-money $5 bets are set up.',
      'Success euphoria fits the pattern after a strong paper run: the urge to raise stakes. His advice is to treat a winning streak as the moment to check the plan, not to add size.',
    ],
    caveats: [
      'A podcast interview, not a lecture: the advice is his experience as a trading psychologist, with few measured numbers. The 30% client success rate is his own figure.',
      'Sponsor segments in the episode were skipped.',
    ],
  },
  {
    id: 'creamer',
    name: 'Chris Creamer: order-flow day trading (Robbins Cup)',
    sources: [
      {
        title:
          'Trading WORLD CHAMPION Reveals the Orderflow Strategy That Won the Robbins Cup (Step-by-Step)',
        creator: 'IQCapital, with Chris Creamer',
        url: 'https://www.youtube.com/watch?v=PL7LKUsCgIQ',
        length: '58:00',
        published: 'Aug 11, 2026',
      },
    ],
    core: 'The setup is only the last 5–10% of a trade. The market is an auction: in balance both sides build positions calmly, and when one side gets aggressive the other is forced to defend, add or exit. He trades the moment that forced push fails and leaves its traders trapped on the wrong side. He won the July micro day-trading division with +100%, trading only the first 90 minutes of the New York open on 5-minute MNQ candles.',
    steps: {
      title: 'His four steps, in order',
      steps: [
        'Environment, before the open. Higher-timeframe structure (value building up, down or sideways across the week) and the options gamma regime. Positive gamma: dealers sell rips and buy dips, so volatility is damped and breakouts fail. Negative gamma: dealers buy rips and sell dips, so moves are bigger and faster. Green does not mean long and red does not mean short. He also marks the call wall, put wall and gamma flip.',
        'Location. Trade with the structure and only from discount (below value area in an up-structure, never buying premium). Discount is the 0.705 / 0.788 / 0.886 Fibonacci zone of the last swing, and it must sit outside the value area. He wants a swing or sweep inside the pullback first, and prefers zones price passed through quickly on low volume. Below the 0.886 without buyers taking over, the idea is dead.',
        'Confirmation from order flow. Absorption: heavy aggressive selling (negative delta, volume and point of control in the lower wick) with no price result. Absorption alone is not a reversal. He waits for the candle to flip bullish with buy imbalances of 400%+ on the ask, then for the next candle to pull back and the sellers to fail a second time, higher up. He enters on that second failure.',
        'Management. Stop just beyond the failed sellers. Buyers must get back into value; if they push and stay below it, move to breakeven or cut. Targets are swing points, clusters of resting orders at round numbers, or the point of control, trailing the stop behind buyer aggression. His typical result is 1.5–2R at a 60–65% win rate, profit factor about 1.8.',
      ],
    },
    blocks: [
      {
        title: 'When he does not trade',
        points: [
          'Under 20,000 MNQ contracts per 5-minute candle: participation is dying, usually into lunch.',
          'Slow grinds on falling volume, news due just before price reaches the zone, a zone inside value, or price already below the 0.886.',
          'Selective participation is a trader’s biggest edge. He uses order flow mostly to filter trades out: many days have zero, one or two trades.',
        ],
      },
      {
        title: 'Discipline: fix the back end',
        points: [
          'Grade sessions A, B or C by execution, not P&L. Consistency comes from removing C sessions, the bad losses, not from finding more A setups.',
          'A good loss is the plan executed exactly (no hesitation, no chasing, not early) that still lost: variance. A bad loss is a bent rule, like buying discount just because it is discount. A bad trade that wins is still bad, because it trains the habit.',
          '“Don’t overtrade” is not a rule. A rule is a specific action at your own breaking point, found in your trade data: a P&L figure, a number of losses, or overconfidence after wins.',
          'His own rules: a hard stop about 90 minutes after the open, stop after two losses in a row (at three he is 50/50 to start making bad decisions), and shut down after any rule-breaking mistake.',
          'When he tilted, the cause was never the big losing trade but something earlier in the sequence. Find it and build a rule there.',
          'His turning point, after losing his savings and going into debt: one micro contract on a prop account for a month, judging only execution. Size down until it is almost insulting.',
          'Pick one strategy that suits your personality and stay with it. Hopping between YouTube setups leaves you with rules that contradict each other.',
        ],
      },
    ],
    mapping: [
      'Environment maps to our volatility regime: 15-minute against 60-minute sigma, and the Deribit implied-volatility index logged since Dec 13. His positive-gamma chop is the back-and-forth at the strike where most of our losses sit.',
      'Location maps to price: never paying premium in an up-structure is the same lesson as Bitcoin Trends #7 (do not buy the 15-minute extreme) and the 60–69c skip.',
      'Confirmation can be measured: the bot logs Coinbase, Kraken, Bitstamp and Gemini buy and sell volume and the Coinbase book every second, so heavy aggressive selling with no new low, then a second, higher failure, can be defined exactly.',
      'His 20,000-contract gate suggests a minimum-volume skip: no entries when BTC trading volume over the last 5 minutes is in its quietest band.',
      'Two losses in a row then stop is a rule the paper account could be scored against, and a human rule for manual bets (magenta).',
    ],
    caveats: [
      'A one-month competition win and his own stated numbers (60–65% win rate, about 1.8 profit factor); no audited record is shown. The video is produced by a prop firm that sells challenges.',
      'Built for MNQ futures with options-market gamma data. Bitcoin has its own options market (Deribit), but naive GEX for BTC was not discussed.',
    ],
  },
];

const SYNTHESIS: { step: string; teachers: string; window: string }[] = [
  {
    step: 'Bias from a closure',
    teachers:
      'TTrades and GxT: a higher-timeframe candle that sweeps the previous candle and closes back inside (C2) sets a one-sided bias. No closure, no bias, no trade.',
    window:
      'Read the last hourly candle (and the last 15-minute window) at the window’s open. A sweep-and-close-back sets the side to favour.',
  },
  {
    step: 'Only at a key level',
    teachers: 'All three: swings form at old highs and lows or at gaps, never at random prices.',
    window:
      'The levels that matter to a window: the previous window’s high and low, the hour’s high and low, and 1–5-minute gaps near the strike.',
  },
  {
    step: 'Respect equilibrium',
    teachers:
      'TTrades, Afyz, GxT: a continuation candle forms its wick in the half of the previous candle nearest the move.',
    window:
      'An UP window should hold the upper half of the previous window’s range; trading below that 50% line early is the warning.',
  },
  {
    step: 'Confirm with divergence, fewer each step',
    teachers:
      'Afyz’s n minus 1: two divergences at the turn, one at the continuation gap, none on the entry chart. GxT: SMT fill, PSP or both at the gap.',
    window:
      'BTC against ETH at the window’s key level, judged on the 15-minute and hourly candles, not the 1-minute.',
  },
  {
    step: 'See the V, not the chop',
    teachers:
      'Afyz and GxT: a real turn is a V out of the level with gaps; consolidation at the level gets swept first.',
    window:
      'BTC grinding back and forth at the strike is the chop. The near-strike skip already keeps the bot out of most of it.',
  },
  {
    step: 'Mind time inside the candle',
    teachers:
      'TTrades’ open-high-low-close and Afyz’s protraction in time: the wick should come early, the body needs time.',
    window:
      'Minutes left matter as much as distance from the strike: a deep move against the side with 2 minutes left leaves no time for the body.',
  },
  {
    step: 'Perform the plan, triage the loss',
    teachers:
      'Howell: perform, do not chase wins; ask method, psychology or probability after each loss.',
    window:
      'Judge rules on 20+ trades, not one window, and keep manual bets apart from the bot’s record.',
  },
];

const TRIALS: { name: string; test: string; why: string }[] = [
  {
    name: 'C2 closure bias',
    test: 'In the BTC record since Nov 2, mark every 15-minute window that swept the previous window’s high or low and closed back inside, and every hourly candle that did the same. Count how often the next window settled the other way from the sweep, against the price Kalshi was charging at 14, 10 and 5 minutes left.',
    why: 'The core claim of TTrades and GxT, and the easiest to state exactly.',
  },
  {
    name: 'BTC and ETH divergence at the window’s level',
    test: 'At the previous window’s high and low, flag windows where BTC made a new extreme and ETH did not (or the reverse), and windows where the same candle closed one colour on BTC and the other on ETH. Score the next window against Kalshi’s price.',
    why: 'Afyz and GxT both demand a divergence; the per-second ETH feed has run since Dec 10.',
  },
  {
    name: 'Equilibrium skip',
    test: 'Skip an UP entry when BTC is below the 50% line of the previous window’s range in the first 5 minutes of the window (mirror for DOWN). Replay it on every rule’s past entries and keep it only if it removes more losses than wins on both earlier and later days.',
    why: 'The shared continuation filter in all three structure videos, and a candidate explanation for some near-strike losses.',
  },
];

function SourceLine({ s }: { s: Source }) {
  return (
    <li className="text-sm text-white/75">
      <ExternalLink href={s.url}>{s.title}</ExternalLink>
      <span className="text-white/50">
        {' '}
        · {s.creator} · {s.length} · {s.published}
      </span>
    </li>
  );
}

function StudyCard({ study, index }: { study: Study; index: number }) {
  return (
    <article id={`study-${study.id}`} className="glass-panel scroll-mt-20 rounded-2xl p-4 sm:p-6">
      <h3 className="flex items-baseline gap-3 text-white">
        <span className="text-xs font-semibold tracking-[0.2em] text-vitae-green">
          {String(index + 1).padStart(2, '0')}
        </span>
        <span className="text-base font-semibold sm:text-lg">{study.name}</span>
      </h3>
      <ul className="mt-2 space-y-1">
        {study.sources.map((s) => (
          <SourceLine key={s.url} s={s} />
        ))}
      </ul>
      <p className="mt-4 max-w-4xl text-sm leading-relaxed text-white/90">{study.core}</p>

      {study.steps && (
        <div className="mt-5">
          <SubHead>{study.steps.title}</SubHead>
          <ol className="mt-3 space-y-2">
            {study.steps.steps.map((s, i) => (
              <li key={s} className="flex gap-3 text-sm leading-relaxed text-white/80">
                <span className="mt-0.5 shrink-0 text-xs font-semibold text-vitae-green">
                  {i + 1}
                </span>
                <span>{s}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        {study.blocks.map((b) => (
          <div key={b.title}>
            <SubHead>{b.title}</SubHead>
            <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-white/75 marker:text-white/30">
              {b.points.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <div className="mt-6 rounded-xl border border-white/15 bg-white/[0.03] p-4">
        <h4 className="text-[11px] font-semibold uppercase tracking-[0.2em] text-white">
          Our reading: the 15-minute BTC window
        </h4>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-white/85 marker:text-white/30">
          {study.mapping.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      </div>

      <div className="mt-4">
        <SubHead>Limits of this source</SubHead>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-relaxed text-white/55 marker:text-white/25">
          {study.caveats.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      </div>
    </article>
  );
}

export default function Studies() {
  return (
    <div className="space-y-6">
      <div className="glass-panel rounded-2xl p-4 text-sm leading-relaxed text-white/75 sm:p-5">
        <p>
          Five YouTube lessons, each read in full from its captions on Dec 13, 2026, and restated
          here in our own words with credit and a link to the creator. Where a point is the
          creator&apos;s claim it is written as theirs; the boxes headed{' '}
          <span className="font-semibold text-white">Our reading</span> are our own inference about
          Kalshi&apos;s 15-minute Bitcoin windows and have not been tested. Nothing on this panel
          changes a bot rule; ideas worth testing are listed at the end as <Paper /> trials.
        </p>
        <nav aria-label="Studies" className="mt-3 flex flex-wrap gap-2 text-xs">
          {STUDIES.map((s, i) => (
            <a
              key={s.id}
              href={`#study-${s.id}`}
              className="rounded-md border border-white/15 px-2.5 py-1 text-white/70 hover:border-vitae-green/50 hover:text-vitae-green"
            >
              <span className="mr-1 text-vitae-green">{String(i + 1).padStart(2, '0')}</span>
              {s.name}
            </a>
          ))}
        </nav>
      </div>

      <details className="glass-panel rounded-2xl p-4 sm:p-5">
        <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-[0.2em] text-white/70">
          Shared vocabulary ({GLOSSARY.length} terms)
        </summary>
        <dl className="mt-4 grid gap-x-6 gap-y-3 text-sm md:grid-cols-2">
          {GLOSSARY.map(([term, def]) => (
            <div key={term}>
              <dt className="font-medium text-white">{term}</dt>
              <dd className="mt-0.5 leading-relaxed text-white/65">{def}</dd>
            </div>
          ))}
        </dl>
      </details>

      {STUDIES.map((s, i) => (
        <StudyCard key={s.id} study={s} index={i} />
      ))}

      <div className="glass-panel rounded-2xl p-4 sm:p-6">
        <h3 className="text-base font-semibold text-white sm:text-lg">One sequence, four voices</h3>
        <p className="mt-2 max-w-4xl text-sm leading-relaxed text-white/70">
          Afyz says outright that his type 1 continuation, the MMXM internal-to-external model and
          GxT&apos;s universal sequence are the same idea. Read side by side, TTrades&apos; fractal
          model is too. Here is the shared sequence, and our reading of each step for a 15-minute
          window.
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="text-[11px] uppercase tracking-[0.16em] text-white/50">
              <tr className="border-b border-white/10">
                <th className="py-2 pr-3 font-medium">Step</th>
                <th className="py-2 pr-3 font-medium">What the videos teach</th>
                <th className="py-2 font-medium">Our reading for the window</th>
              </tr>
            </thead>
            <tbody>
              {SYNTHESIS.map((r) => (
                <tr key={r.step} className="border-b border-white/5 align-top">
                  <td className="py-2.5 pr-3 font-medium text-white">{r.step}</td>
                  <td className="py-2.5 pr-3 leading-relaxed text-white/70">{r.teachers}</td>
                  <td className="py-2.5 leading-relaxed text-white/85">{r.window}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-5">
          <SubHead>What does not carry over</SubHead>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-white/70 marker:text-white/30">
            <li>
              The videos trade with stops and targets. A Kalshi contract pays $1 or nothing at the
              window&apos;s close, so reward to risk is set by the price paid and there is no exit
              to manage unless we sell.
            </li>
            <li>
              The methods are discretionary and the creators publish no full records. The sample
              sizes on screen are small (TTrades: five trades) or hand-picked examples.
            </li>
            <li>
              Kalshi&apos;s market makers see the same chart. Our Dec 9 and Dec 12 tests found no
              signal that beat Kalshi&apos;s own price at calling UP or DOWN, so any structure rule
              must beat the price, not just be right often.
            </li>
          </ul>
        </div>
      </div>

      <div className="glass-panel rounded-2xl border border-vitae-cyan/30 p-4 sm:p-6">
        <h3 className="text-base font-semibold text-vitae-cyan sm:text-lg">
          Ideas to test on paper
        </h3>
        <p className="mt-2 max-w-4xl text-sm leading-relaxed text-white/70">
          Proposed, not running. Each would be replayed on the past record first and only then tried
          on the <Paper /> account. None touches real money.
        </p>
        <ol className="mt-4 grid gap-4 md:grid-cols-3">
          {TRIALS.map((t, i) => (
            <li key={t.name} className="rounded-xl border border-vitae-cyan/20 p-4 text-sm">
              <p className="flex items-baseline gap-2 font-medium text-white">
                <span className="text-xs text-vitae-cyan">{String(i + 1).padStart(2, '0')}</span>
                {t.name}
              </p>
              <p className="mt-2 leading-relaxed text-white/75">{t.test}</p>
              <p className="mt-2 text-xs leading-relaxed text-white/55">{t.why}</p>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
