import styles from './live.module.css';

const PLANETS = ['☉', '☽', '☿', '♀', '♂', '♃', '♄'];

/** Decorative alchemical seal behind the stream page header: slow-turning rings, planetary glyphs. */
export default function Sigil() {
  return (
    <div className={styles.sigil} aria-hidden>
      <svg viewBox="0 0 200 200" className={styles.sigilSvg}>
        <g fill="none" stroke="currentColor" strokeWidth="0.6">
          <circle cx="100" cy="100" r="96" />
          <circle cx="100" cy="100" r="88" strokeDasharray="2 4" />
          <circle cx="100" cy="100" r="62" />
          <polygon points="100,26 164,137 36,137" />
          <polygon points="100,174 36,63 164,63" />
          <circle cx="100" cy="100" r="14" />
        </g>
        <g className={styles.sigilTurn} fill="currentColor" fontSize="9" textAnchor="middle">
          {PLANETS.map((g, i) => {
            const a = (i / PLANETS.length) * Math.PI * 2 - Math.PI / 2;
            return (
              <text key={g} x={100 + Math.cos(a) * 92} y={103 + Math.sin(a) * 92}>
                {g}
              </text>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
