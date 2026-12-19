import type { Metadata } from 'next';
import Link from 'next/link';
import ScanGrader from './ScanGrader';
import './dentalexam.css';

const title = 'Dental Exam · Scan Grading | VITAEGIS';
const description =
  'Design for software that grades a dental student’s filling from two STL scans of a mannequin tooth: 3D prototype, adjustable exam parameters, hardware route, system schematic and the common exam criteria a scan can measure.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/dentalexam' },
  openGraph: { title, description, type: 'website' },
};

type Row = [string, string, string, 'yes' | 'part' | 'no', string];

const PREP: Row[] = [
  ['Pulpal floor depth', 'Deep enough for the material, not into the pulp', '1.0–3.0 mm acceptable', 'yes', 'Floor height against the margin'],
  ['Isthmus width', 'Narrow enough to keep the cusps strong', '1.0–2.0 mm, up to ⅓ of intercuspal width', 'yes', 'Width across the cavity'],
  ['Outline form and extension', 'Smooth outline, marginal ridge not undermined', 'Marginal ridge wider than 1.0 mm', 'yes', 'Outline against the target shape'],
  ['Proximal and gingival clearance (Class II)', 'Box just clears the neighboring tooth', 'Up to 1.0 mm', 'yes', 'Gap to the neighbor'],
  ['Axial wall depth (Class II)', 'Box depth from the margin', 'Up to 2.0 mm on molars, 1.5 mm on premolars', 'yes', 'Wall position against the margin'],
  ['Wall angle and cavosurface margin', 'Walls near 90°, no unsupported enamel', 'Set by faculty', 'yes', 'Angle of each wall'],
  ['Floor and wall smoothness', 'Flat floor, defined line angles', 'Set by faculty', 'yes', 'Surface variation on the floor'],
  ['Damage to the neighboring tooth', 'No nicks from the bur', 'None beyond what polishing removes', 'yes', 'Neighbor compared before and after'],
  ['Caries removal, pulp exposure', 'Decay fully removed, no exposure', 'Critical error', 'no', 'Examiner checks by hand'],
];

const REST: Row[] = [
  ['Marginal excess (overhang, flash)', 'Filling flush with the tooth at the margin', 'Up to 0.5 mm tolerated; above 1.0 mm is the worst tier', 'yes', 'Positive deviation at the margin'],
  ['Marginal deficiency, open margin, voids', 'No gaps, pits or ditching at the margin', 'Up to 0.5 mm; open margin fails', 'yes', 'Negative deviation at the margin'],
  ['Anatomic contour', 'Cusps, grooves and ridge rebuilt to the original shape', 'Set by faculty', 'yes', 'Deviation map against the reference tooth'],
  ['Occlusion', 'No high spot when the teeth close', 'Hyper-occlusion needs adjustment', 'part', 'Height against the reference; a bite scan confirms'],
  ['Interproximal contact (Class II)', 'Contact closed, floss passes with resistance', 'Open contact fails', 'part', 'Gap visible in the scan; floss feel is manual'],
  ['Surface finish', 'Smooth, polished surface', 'Set by faculty', 'part', 'Roughness down to scanner resolution'],
  ['Bonding, fracture, internal voids', 'Filling solid and attached', 'Critical error', 'no', 'Examiner checks by hand'],
  ['Soft tissue damage', 'Gum not damaged', 'Gross damage fails', 'no', 'Examiner checks by hand'],
];

const MARK = { yes: ['dx-yes', '● Yes'], part: ['dx-part', '◐ Partly'], no: ['dx-no', '○ No'] } as const;

const SOURCES: [string, string][] = [
  ['ADEX posterior composite preparation criteria, 2026–27', 'https://adextesting.org/wp-content/uploads/2026/08/2026.8-DT-RES_POS1-Preparation_20260521.pdf'],
  ['ADEX posterior composite restoration criteria, 2025', 'https://adextesting.org/wp-content/uploads/2024/10/D-RES-POS_Comp-2025.pdf'],
  ['Dai et al., self-assessment software vs faculty grading (tolerance study)', 'https://www.arxiv.org/abs/2404.05865'],
  ['Algorithm vs expert grading of cavity preparations, Int J Dent 2024', 'https://pmc.ncbi.nlm.nih.gov/articles/PMC11330331'],
  ['Visual vs digital grading with three intraoral scanners', 'https://pmc.ncbi.nlm.nih.gov/articles/PMC11402004'],
];

function Criteria({ name, rows }: { name: string; rows: Row[] }) {
  return (
    <>
      <tr className="grp">
        <td colSpan={5}>{name}</td>
      </tr>
      {rows.map(([c, what, limit, scan, how]) => (
        <tr key={c}>
          <td>{c}</td>
          <td>{what}</td>
          <td>{limit}</td>
          <td className={MARK[scan][0]}>{MARK[scan][1]}</td>
          <td>{how}</td>
        </tr>
      ))}
    </>
  );
}

export default function DentalExamPage() {
  return (
    <main
      className="dx-page nav-clear fixed inset-0 z-10 w-full overflow-y-auto overflow-x-hidden overscroll-contain bg-black text-left text-white"
      style={{ fontFamily: "'Jost', sans-serif", WebkitOverflowScrolling: 'touch' }}
    >
      <div className="dx-bg pointer-events-none absolute inset-x-0 top-0 h-[640px]" aria-hidden />
      <div className="relative mx-auto flex max-w-6xl flex-col gap-4 px-4 pb-32 pt-10 sm:px-6">
        <Link href="/" className="dx-label hover:text-white" style={{ textDecoration: 'none' }}>
          ← Vitaegis
        </Link>
        <header className="pb-4 pt-8">
          <p className="dx-label">Concept prototype · simulated scan data</p>
          <h1
            className="mt-4 text-4xl font-bold uppercase tracking-[0.12em] text-vitae-green sm:text-6xl"
            style={{ textShadow: '0 0 24px rgba(0,255,0,0.45)' }}
          >
            Dental Exam
          </h1>
          <p className="mt-4 text-lg">
            A student fills a cavity on a mannequin. Two 3D scans, before and after, are compared with the ideal
            tooth, and the software returns a grade against the standard the school sets.
          </p>
        </header>

        <ScanGrader />

        <section className="dx-glass dx-card">
          <p className="dx-label">Implementation</p>
          <h2 className="mt-2">A scanning station and a website</h2>
          <p className="mt-2">
            The grading software runs in a browser, so nothing is installed on school laptops. The only hardware
            is a scanner that can export STL files, connected to one laptop or PC that runs the scanner&rsquo;s
            own capture software. The heavy geometry work happens on a server.
          </p>
          <ol className="dx-flow">
            <li>
              <strong>Scan</strong>Typodont jaw goes in the scanner. Vendor software exports an STL.
              <small>Scanner + station PC</small>
            </li>
            <li>
              <strong>Upload</strong>Proctor drops before.stl and after.stl onto the candidate&rsquo;s number.
              <small>Browser · Next.js</small>
            </li>
            <li>
              <strong>Store</strong>Scans, candidates, rubrics and results are saved with an audit trail.
              <small>Supabase storage + Postgres</small>
            </li>
            <li>
              <strong>Align</strong>Scans are cleaned and locked together on unchanged surfaces.
              <small>Python worker · Open3D ICP</small>
            </li>
            <li>
              <strong>Measure</strong>Distance map against the reference tooth, plus depth, width and margins.
              <small>Python worker · trimesh</small>
            </li>
            <li>
              <strong>Grade</strong>Rubric turns measurements into a score. Examiner reviews and signs off.
              <small>Rubric engine · 3D report</small>
            </li>
          </ol>
        </section>

        <div className="dx-two">
          <section className="dx-glass dx-card">
            <p className="dx-label">Scanner route A</p>
            <h2 className="mt-2">
              Desktop model scanner<span className="dx-pick">BEST FOR EXAMS</span>
            </h2>
            <ul className="dx-list">
              <li>
                <b>How:</b> lift the typodont jaw out of the mannequin head, set it in the scanner, press one
                button.
              </li>
              <li>
                <b>Why:</b> every scan is captured the same way, so the grade reflects the filling and not how
                well someone waved a wand.
              </li>
              <li>
                <b>Accuracy:</b> lab scanners resolve a few microns, far finer than a 0.3 mm tolerance.
              </li>
              <li>
                <b>Trade-off:</b> the jaw has to come off the mannequin twice per student.
              </li>
            </ul>
          </section>
          <section className="dx-glass dx-card">
            <p className="dx-label">Scanner route B</p>
            <h2 className="mt-2">Intraoral scanner wand</h2>
            <ul className="dx-list">
              <li>
                <b>How:</b> scan the tooth inside the mannequin&rsquo;s mouth, the way it is done on patients.
              </li>
              <li>
                <b>Why:</b> many schools already own them, and students practice a clinical skill.
              </li>
              <li>
                <b>Trade-off:</b> scan quality depends on the operator, and units cost roughly $5,000 to
                $24,000.
              </li>
              <li>
                <b>Use it for:</b> daily practice and self-assessment. The software accepts its STL files the
                same way.
              </li>
            </ul>
          </section>
        </div>

        <section className="dx-glass dx-card">
          <p className="dx-label">Recommended route</p>
          <h2 className="mt-2">Build scanner-agnostic, start with one station</h2>
          <ul className="dx-list">
            <li>
              <b>Accept any STL.</b> Tie the product to a file format, not a scanner brand. Whatever the school
              owns today works, and so does whatever it buys later.
            </li>
            <li>
              <b>One reference per tooth.</b> Typodont teeth are mass-produced copies, so faculty scan each
              intact tooth once and every student is compared with it.
            </li>
            <li>
              <b>Three scans in exam mode.</b> Intact reference, prepared cavity, finished filling. The
              preparation and the restoration each get a grade.
            </li>
            <li>
              <b>The examiner stays in the loop.</b> The scan grades shape. A person still checks what a surface
              scan cannot see, then signs off.
            </li>
            <li>
              <b>Avoid hobby 3D scanners.</b> At about 0.1 mm accuracy they are too coarse to judge a 0.3 mm
              tolerance.
            </li>
          </ul>
          <ol className="dx-phases">
            <li>
              <b>1 · Real-scan pipeline</b>Upload two real STL files, align them, show the deviation map.
            </li>
            <li>
              <b>2 · Rubric builder</b>Faculty enter their parameters per procedure and tooth.
            </li>
            <li>
              <b>3 · Validation</b>Grade the same teeth by software and by calibrated faculty, then tune the
              tolerance until they agree.
            </li>
            <li>
              <b>4 · Exam mode</b>Anonymous candidate numbers, locked rubrics, audit log, PDF report.
            </li>
            <li>
              <b>5 · More procedures</b>Class II boxes, Class III and V, crown preparations.
            </li>
          </ol>
        </section>

        <section className="dx-glass dx-card">
          <p className="dx-label">Exam criteria</p>
          <h2 className="mt-2">What examiners grade, and what a scan can measure</h2>
          <p className="mt-2">
            Limits shown are drawn from the published ADEX licensure criteria and are starting points. A published
            study found that a 0.3 mm tolerance brought software grades within about two points of faculty grades.
            Confirm every number against the school&rsquo;s own rubric.
          </p>
          <div className="dx-scroll">
            <table className="dx-table">
              <thead>
                <tr>
                  <th>Criterion</th>
                  <th>What is checked</th>
                  <th>Common limit</th>
                  <th>From a scan</th>
                  <th>How</th>
                </tr>
              </thead>
              <tbody>
                <Criteria name="PREPARATION · BEFORE.STL" rows={PREP} />
                <Criteria name="RESTORATION · AFTER.STL" rows={REST} />
              </tbody>
            </table>
          </div>
        </section>

        <section className="dx-glass dx-card">
          <p className="dx-label">Sources</p>
          <ul className="dx-list">
            {SOURCES.map(([name, href]) => (
              <li key={href}>
                <a href={href} target="_blank" rel="noreferrer">
                  {name}
                </a>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}
