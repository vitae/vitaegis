import type { Metadata } from 'next';
import Link from 'next/link';
import ContactForm from './ContactForm';

export const metadata: Metadata = {
  title: 'Join | VITAEGIS',
  description: 'Tell Vitaegis who you are and stay in the loop.',
};

export default function FormPage() {
  return (
    <main
      className="nav-clear fixed inset-0 z-10 w-full overflow-y-auto overflow-x-hidden overscroll-contain bg-black text-left text-white"
      style={{ fontFamily: "'Jost', sans-serif", WebkitOverflowScrolling: 'touch' }}
    >
      <div className="mx-auto max-w-2xl px-4 pb-32 pt-10 sm:px-6">
        <Link
          href="/"
          className="text-[11px] font-semibold uppercase tracking-[0.25em] text-vitae-green hover:text-white"
        >
          ← Vitaegis
        </Link>
        <header className="pb-8 pt-12">
          <h1
            className="text-4xl font-bold uppercase tracking-[0.12em] text-vitae-green sm:text-5xl"
            style={{ textShadow: '0 0 24px rgba(0,255,0,0.45)' }}
          >
            Join
          </h1>
          <p className="mt-6 text-lg font-light leading-relaxed text-white/70">
            Tell us about yourself. Name and email are required, the rest is up to you.
          </p>
        </header>
        <div className="rounded-2xl border border-vitae-green/25 bg-white/[0.03] p-6 backdrop-blur-lg sm:p-10">
          <ContactForm />
        </div>
      </div>
    </main>
  );
}
