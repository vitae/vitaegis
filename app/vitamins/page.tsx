import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'Daily Stack | VITAEGIS VITALITY',
  description:
    'The Vitaegis Vitality daily stack: twelve supplements ranked by evidence, with benefits, dosage, timing, and food sources.',
  openGraph: {
    title: 'Daily Stack | VITAEGIS VITALITY',
    description: 'Twelve supplements ranked by evidence, with benefits, dosage, and timing.',
    type: 'article',
  },
};

type Item = {
  n: string;
  name: string;
  tier: string;
  product: string;
  dose: string;
  why: string;
  when: string;
  food: string;
  note?: string;
};

const schedule: { slot: string; hint: string; items: string[] }[] = [
  {
    slot: 'Morning',
    hint: 'With a breakfast that has fat',
    items: [
      'Omega-3 1 g EPA+DHA',
      'Vitamin D3 + K2',
      'Zinc 15 to 25 mg',
      'B-Right',
      'Ubiquinol + PQQ',
      'Acetyl-L-carnitine',
      'Alpha lipoic acid',
      'Alpha-GPC',
    ],
  },
  { slot: 'Any time', hint: 'Same time each day helps', items: ['Creatine 3 to 5 g'] },
  {
    slot: 'Evening',
    hint: 'One to two hours before bed',
    items: ['Magnesium 200 to 400 mg'],
  },
];

const tiers: { name: string; body: string }[] = [
  {
    name: 'Proven',
    body: 'Strong human evidence in healthy adults. You can expect to notice it.',
  },
  {
    name: 'Works if low',
    body: 'Fixes a shortfall. Does a lot when your level or intake is low and almost nothing when it is not.',
  },
  {
    name: 'Subtle',
    body: 'Plausible mechanism and some human data. Effects are small and hard to feel.',
  },
  {
    name: 'Speculative',
    body: 'Mostly animal data or small trials. Optional.',
  },
];

const rules: { title: string; body: string }[] = [
  {
    title: 'Fat with fat',
    body: 'Omega-3, D3, K2, and ubiquinol are fat soluble. Take them with the meal, never on an empty stomach.',
  },
  {
    title: 'Consistency wins',
    body: 'Creatine and magnesium work by saturation. Daily for weeks beats perfect timing for days.',
  },
  {
    title: 'Test, do not guess',
    body: 'A 25-OH vitamin D blood test once or twice a year confirms whether your vitamin D dose is right.',
  },
  {
    title: 'One at a time',
    body: 'Add one item every two to three weeks and track something objective. Start everything at once and you cannot tell what is working.',
  },
  {
    title: 'Stimulating ones early',
    body: 'Acetyl-L-carnitine, alpha-GPC, and PQQ can disturb sleep. Keep them in the morning.',
  },
  {
    title: 'Keep it lean',
    body: 'Review the stack every six months. Anything without a clear reason to stay gets cut.',
  },
];

const stack: Item[] = [
  {
    n: '01',
    name: 'Creatine monohydrate',
    tier: 'Proven',
    product: 'Plain monohydrate powder',
    dose: '3 to 5 g daily',
    why: 'Recycles ATP in muscle and brain. The most proven supplement there is: more power and volume on heavy lifts, more lean mass over time, and better mental stamina when short on sleep.',
    when: 'Any time of day. Consistency matters, timing does not. Expect 1 to 3 lb of water weight in muscle.',
    food: 'Red meat and fish hold 1 to 2 g per pound raw, so an effective dose is impractical to eat. The one item worth supplementing regardless of diet.',
  },
  {
    n: '02',
    name: 'Vitamin D3',
    tier: 'Works if low',
    product: '1000 to 2000 IU for most adults',
    dose: 'Daily, set by blood test',
    why: 'Bone strength, immune function, and muscle performance. Large trials show no added benefit once blood levels are already adequate.',
    when: 'With a fat-containing meal. Pair with K2.',
    food: 'Food is a poor source. Midday sun covers it for many people; darker skin needs longer exposure.',
    note: 'The NIH upper limit for adults is 4000 IU a day. Doses above that, such as 5000 IU, should be confirmed with a 25-OH vitamin D blood test.',
  },
  {
    n: '03',
    name: 'Magnesium',
    tier: 'Works if low',
    product: 'Glycinate, or Jarrow MagMind (threonate)',
    dose: '200 to 400 mg elemental daily',
    why: 'ATP only works when bound to magnesium. Supports energy metabolism, muscle relaxation, and sleep. Many diets fall short.',
    when: 'Evening, one to two hours before bed.',
    food: 'Pumpkin seeds, almonds, spinach, black beans, dark chocolate.',
    note: 'MagMind gives 144 mg of elemental magnesium per three capsules, below the 200 to 400 mg range. Its brain claims rest on small studies. Glycinate delivers more magnesium for less money.',
  },
  {
    n: '04',
    name: 'Omega-3 fish oil',
    tier: 'Works if low',
    product: 'Nordic Naturals Ultimate Omega',
    dose: 'About 1 g EPA+DHA daily',
    why: 'EPA and DHA lower triglycerides and are a structural part of mitochondrial and brain cell membranes. Heart protection in healthy people is mixed in the large trials.',
    when: 'With a meal that contains fat. Absorption drops sharply on an empty stomach.',
    food: 'Salmon, sardines, mackerel. Two servings a week roughly matches 1 g a day.',
    note: 'Go by the EPA+DHA figure on the label, not total fish oil. Doses above about 1 g a day slightly raise the chance of atrial fibrillation.',
  },
  {
    n: '05',
    name: 'Zinc',
    tier: 'Works if low',
    product: 'Picolinate or bisglycinate',
    dose: '15 to 25 mg daily',
    why: 'Immune function and healthy testosterone when intake is low, which is more likely on a diet light in meat and shellfish.',
    when: 'With food. Zinc on an empty stomach causes nausea.',
    food: 'Oysters, beef, crab, pumpkin seeds.',
    note: 'Long-term intake above 40 mg a day depletes copper.',
  },
  {
    n: '06',
    name: 'B-complex',
    tier: 'Works if low',
    product: 'Jarrow B-Right',
    dose: '1 capsule daily',
    why: 'Methylated B vitamins: the cofactors for the enzymes that turn food into ATP, plus nervous system function and homocysteine control. Covers biotin.',
    when: 'Morning, with food. Bright yellow urine afterward is excess riboflavin and is harmless.',
    food: 'Meat, eggs, fish, legumes, leafy greens. Liver covers nearly all of them.',
    note: 'Stop it two to three days before blood work, since biotin can skew thyroid and cardiac lab results. One capsule carries 35 mg of B6, so do not stack it with other B6 products.',
  },
  {
    n: '07',
    name: 'Ubiquinol (CoQ10)',
    tier: 'Subtle',
    product: 'Jarrow QH-Absorb',
    dose: '100 to 200 mg daily',
    why: 'The active form of CoQ10. Carries electrons through the mitochondrial transport chain and protects membranes from oxidation.',
    when: 'Morning, with a fat-containing meal.',
    food: 'Beef heart, sardines, beef. A typical diet supplies only 3 to 6 mg a day.',
    note: 'Evidence is strongest for people on statins and for older adults. CoQ10 can reduce the effect of warfarin.',
  },
  {
    n: '08',
    name: 'Vitamin K2',
    tier: 'Subtle',
    product: 'Jarrow MK-7',
    dose: '90 mcg daily, with D3',
    why: 'Activates the proteins that move calcium into bone and keep it out of arteries. The natural partner to vitamin D3.',
    when: 'Same meal as D3. Fat soluble.',
    food: 'Natto, aged cheese, egg yolks.',
    note: 'K2 interferes with warfarin and similar blood thinners.',
  },
  {
    n: '09',
    name: 'Acetyl-L-carnitine',
    tier: 'Subtle',
    product: 'ALCAR',
    dose: '500 to 1500 mg daily',
    why: 'Carries fatty acids into mitochondria to burn for energy and donates acetyl groups in the brain. Less mental fatigue, clearer in older adults.',
    when: 'Morning. It can disturb sleep if taken late.',
    food: 'Red meat, about 100 mg per 4 oz of beef. The body also makes its own.',
    note: 'Can cause stomach upset or a fishy body odor.',
  },
  {
    n: '10',
    name: 'Alpha lipoic acid',
    tier: 'Subtle',
    product: 'ALA, or R-ALA at half the dose',
    dose: '300 to 600 mg daily',
    why: 'Cofactor for two enzymes that feed the Krebs cycle. Improves glucose handling and recycles glutathione, vitamin C, and vitamin E.',
    when: 'Morning, away from hard training sessions.',
    food: 'Trace amounts in organ meats, spinach, and broccoli, far below the studied dose.',
    note: 'Lowers blood sugar, so it adds to glucose-lowering medication. It competes with biotin for absorption, which the B-complex offsets.',
  },
  {
    n: '11',
    name: 'Alpha-GPC',
    tier: 'Subtle',
    product: 'Alpha-GPC 50%',
    dose: '300 to 600 mg daily',
    why: 'Supplies choline for acetylcholine: focus and muscle contraction. Some people feel sharper within an hour; others feel nothing.',
    when: 'Morning, or before training.',
    food: 'Egg yolks and liver supply choline. Three eggs give about 450 mg.',
    note: 'A large observational study linked long-term use to higher stroke risk. Not proof of cause, but a reason to keep doses moderate.',
  },
  {
    n: '12',
    name: 'PQQ',
    tier: 'Speculative',
    product: 'Included in Jarrow QH-Absorb + PQQ',
    dose: '10 to 20 mg daily',
    why: 'Claimed to signal the growth of new mitochondria. Human evidence is limited to small trials on sleep and fatigue.',
    when: 'Morning, with the ubiquinol.',
    food: 'Natto, parsley, green tea, kiwi, in microgram amounts.',
  },
];

const glass =
  'rounded-2xl border border-vitae-green/25 bg-white/[0.03] backdrop-blur-lg shadow-[0_0_40px_rgba(0,255,0,0.05)]';
const label = 'text-[11px] font-semibold uppercase tracking-[0.25em] text-vitae-green';

export default function VitaminsPage() {
  return (
    <main
      className="min-h-screen w-full bg-black text-left text-white"
      style={{ fontFamily: "'Jost', sans-serif" }}
    >
      <div className="mx-auto max-w-4xl px-4 pb-32 pt-10 sm:px-6">
        <Link href="/" className={`${label} hover:text-white`}>
          ← Vitaegis
        </Link>

        <header className="py-16 text-center">
          <p className={label}>Vitaegis Vitality</p>
          <h1
            className="mt-4 text-5xl font-bold uppercase tracking-[0.12em] text-vitae-green sm:text-7xl"
            style={{ textShadow: '0 0 24px rgba(0,255,0,0.45)' }}
          >
            Daily
            <br />
            Stack
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-lg font-light text-white/70">
            Twelve supplements ranked by evidence: what each one does, how much to take, and when.
          </p>
          <a
            href="/vitaegis-daily-stack.pdf"
            download
            className="mt-8 inline-block rounded-full border border-vitae-green px-8 py-3 text-sm font-semibold uppercase tracking-[0.2em] text-vitae-green transition hover:bg-vitae-green hover:text-black"
          >
            Download the PDF
          </a>
        </header>

        <section className={`${glass} p-6 sm:p-10`}>
          <h2 className={`${label} text-center`}>Daily schedule</h2>
          <div className="mt-6 grid gap-4 sm:grid-cols-3">
            {schedule.map((s) => (
              <div
                key={s.slot}
                className="rounded-xl border border-vitae-green/30 bg-vitae-green/[0.04] p-5"
              >
                <p className={label}>{s.slot}</p>
                <p className="mt-1 text-sm font-light text-white/60">{s.hint}</p>
                <ul className="mt-4 divide-y divide-white/10">
                  {s.items.map((i) => (
                    <li key={i} className="py-2 font-medium">
                      {i}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        <section className="mt-8 border-l-2 border-vitae-green pl-5">
          <h2 className={label}>Food base</h2>
          <p className="mt-3 font-light leading-relaxed text-white/75">
            Steak, chicken, eggs, cheese, and milk, with plenty of fruits and vegetables. That plate
            already delivers protein, zinc, B12, iron, and calcium. Add fatty fish twice a week and
            seeds or nuts daily and the zinc, B-complex, fish oil, and alpha-GPC become insurance
            rather than necessities. Creatine is the exception: the effective dose is impractical
            to eat.
          </p>
        </section>

        <section className="mt-10">
          <h2 className={label}>How the ranking works</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {tiers.map((t) => (
              <div
                key={t.name}
                className="rounded-xl border border-vitae-green/30 bg-vitae-green/[0.04] p-5"
              >
                <p className={label}>{t.name}</p>
                <p className="mt-2 font-light leading-relaxed text-white/80">{t.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="mt-10">
          <h2 className={label}>Ground rules</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {rules.map((r) => (
              <div
                key={r.title}
                className="rounded-xl border border-vitae-green/30 bg-vitae-green/[0.04] p-5"
              >
                <p className={label}>{r.title}</p>
                <p className="mt-2 font-light leading-relaxed text-white/80">{r.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section className={`${glass} mt-10 p-6 sm:p-10`}>
          <h2 className={`${label} text-center`}>The stack, ranked by effectiveness</h2>
          <ol className="mt-6 divide-y divide-vitae-green/20">
            {stack.map((item) => (
              <li key={item.n} className="grid grid-cols-[3rem_1fr] gap-x-3 py-7">
                <span className="text-3xl font-light leading-none text-vitae-green">{item.n}</span>
                <div>
                  <div className="flex flex-col gap-x-4 sm:flex-row sm:items-baseline sm:justify-between">
                    <h3 className="text-xl font-medium">{item.name}</h3>
                    <span className={label}>{item.dose}</span>
                  </div>
                  <p className="mt-1 text-white/60">
                    <span className="mr-2 text-vitae-green">{item.tier}</span>
                    {item.product}
                  </p>
                  <dl className="mt-4 space-y-2">
                    <div className="grid grid-cols-[3.5rem_1fr] gap-x-2">
                      <dt className={`${label} pt-1`}>Why</dt>
                      <dd className="font-light leading-relaxed text-white/85">{item.why}</dd>
                    </div>
                    <div className="grid grid-cols-[3.5rem_1fr] gap-x-2">
                      <dt className={`${label} pt-1`}>When</dt>
                      <dd className="font-light leading-relaxed text-white/85">{item.when}</dd>
                    </div>
                    <div className="grid grid-cols-[3.5rem_1fr] gap-x-2">
                      <dt className={`${label} pt-1`}>Food</dt>
                      <dd className="font-light leading-relaxed text-white/85">{item.food}</dd>
                    </div>
                  </dl>
                  {item.note && (
                    <p className="mt-4 border-l-2 border-red-600 pl-3 text-sm font-light leading-relaxed text-red-100">
                      <span className="mr-2 text-[10px] font-semibold uppercase tracking-[0.25em] text-red-500">
                        Note
                      </span>
                      {item.note}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </section>

        <p className="mt-10 text-center text-sm font-light leading-relaxed text-white/60">
          Personal reference, not medical advice. Doses are the ranges used in trials for healthy adults. Check with a doctor or
          pharmacist before copying it, especially with any prescription medication, a kidney
          condition, or blood thinners.
        </p>
      </div>
    </main>
  );
}
