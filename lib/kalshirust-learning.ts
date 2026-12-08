import type { KalshirustEvent } from './kalshirust';

/** What a `kind: 'learn'` row is about: the bot writes one whenever what it has learned changes. */
export type LearnTopic = 'tuner' | 'proven' | 'hermes' | 'rules' | 'pullback' | 'finding';

export interface LearnNote {
  id: string;
  at: string;
  topic: LearnTopic;
  headline: string;
  evidence: string;
}

/** One rule on the tuner's scorecard, rebuilt every hour from the bot's own record. */
export interface RuleScore {
  rule: string;
  real: boolean;
  entries: number;
  windows: number;
  winRate: number;
  avgPriceCents: number;
  pnlCents: number;
  /** Lower bound on the rule's net per window, dollars; null with too few windows to bound. */
  windowNetLower: number | null;
  proven: boolean;
}

export interface Learning {
  /** Every change the bot reported, newest first. */
  notes: LearnNote[];
  /** The tuner's switches as they stand now, one per subject. */
  decisions: LearnNote[];
  rules: string[];
  rulesAt: string | null;
  scorecard: RuleScore[];
  scorecardAt: string | null;
  windowsReplayed: number | null;
  tune: { version: string; at: string; params: [string, string][] } | null;
  /** What Hermes reported on its latest research run, in its own order. */
  findings: LearnNote[];
  /** Hermes's tune of the live pullback, when one is in force. */
  pullbackTune: LearnNote | null;
}

/** Windows of its own record a rule needs before the tuner will call it proven. */
export const PROVEN_WINDOWS = 50;

const TOPICS: LearnTopic[] = ['tuner', 'proven', 'hermes', 'rules', 'pullback', 'finding'];
/** Findings from one run reach the table within seconds of each other. */
const FINDINGS_BATCH_MS = 5 * 60_000;
const subject = (headline: string) => headline.replace(/ (on|off)$/, '');

function parse(text: string | null): unknown {
  try {
    return JSON.parse(text ?? '');
  } catch {
    return null;
  }
}

function scoreOf(raw: unknown): RuleScore | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (typeof s.rule !== 'string') return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    rule: s.rule,
    real: s.kind === 'live',
    entries: num(s.entries),
    windows: num(s.windows),
    winRate: num(s.win_rate),
    avgPriceCents: Math.round(num(s.avg_price) * 100),
    pnlCents: Math.round(num(s.pnl) * 100),
    windowNetLower: typeof s.window_net_lower === 'number' ? s.window_net_lower : null,
    proven: s.proven === true,
  };
}

function paramsOf(text: string | null): [string, string][] {
  const params = parse(text);
  return params && typeof params === 'object'
    ? Object.entries(params as Record<string, unknown>).map(([k, v]) => [
        k,
        Array.isArray(v) ? v.join(', ') : String(v),
      ])
    : [];
}

/** The bot's learning log from its `learn` rows: what changed, what stands now, and how each rule is scoring. */
export function learningLog(events: KalshirustEvent[]): Learning {
  const rows = events
    .filter((e) => e.kind === 'learn')
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const notes: LearnNote[] = rows
    .filter((e) => TOPICS.includes(e.title as LearnTopic))
    .map((e) => ({
      id: e.id,
      at: e.created_at,
      topic: e.title as LearnTopic,
      headline: e.subtitle ?? '',
      evidence:
        e.title === 'hermes'
          ? paramsOf(e.message)
              .map(([k, v]) => k + ' ' + v)
              .join(', ')
          : (e.message ?? '').replaceAll(' | ', '; '),
    }));

  const seen = new Set<string>();
  const decisions = notes.filter((n) => {
    if (n.topic !== 'tuner' || seen.has(subject(n.headline))) return false;
    seen.add(subject(n.headline));
    return true;
  });

  const card = rows.find((e) => e.title === 'scorecard');
  const cardRows = parse(card?.message ?? null);
  const windows = Number.parseInt(card?.subtitle ?? '', 10);
  const rulesRow = rows.find((e) => e.title === 'rules');
  const tuneRow = rows.find((e) => e.title === 'hermes');
  const version = tuneRow?.subtitle?.match(/tune (\S+) in force/)?.[1];
  const found = notes.filter((n) => n.topic === 'finding');
  const latest = found[0] ? Date.parse(found[0].at) : 0;

  return {
    notes,
    decisions,
    rules: (rulesRow?.message ?? '').split(' | ').filter(Boolean),
    rulesAt: rulesRow?.created_at ?? null,
    scorecard: Array.isArray(cardRows)
      ? cardRows.map(scoreOf).filter((s): s is RuleScore => s !== null)
      : [],
    scorecardAt: card?.created_at ?? null,
    windowsReplayed: Number.isFinite(windows) ? windows : null,
    tune:
      tuneRow && version
        ? { version, at: tuneRow.created_at, params: paramsOf(tuneRow.message) }
        : null,
    findings: found.filter((n) => latest - Date.parse(n.at) <= FINDINGS_BATCH_MS).reverse(),
    pullbackTune: notes.find((n) => n.topic === 'pullback') ?? null,
  };
}
