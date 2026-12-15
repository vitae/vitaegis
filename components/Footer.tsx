import Link from 'next/link';

export default function Footer() {
  return (
    <footer className="w-full pb-6 pt-8 sm:pb-8 sm:pt-12">
      <p className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 border-t border-white/10 pt-5 text-center text-xs text-white/60">
        <span className="inline-flex min-h-[44px] items-center gap-1">
          © 2026
          <a href="#top" className="inline-flex items-center text-vitae-green">
            VITAEGIS
          </a>
        </span>
        <Link
          href="/privacy"
          className="inline-flex items-center transition-colors hover:text-vitae-green focus-visible:text-vitae-green active:text-vitae-green"
        >
          Privacy
        </Link>
        <Link
          href="/terms"
          className="inline-flex items-center transition-colors hover:text-vitae-green focus-visible:text-vitae-green active:text-vitae-green"
        >
          Terms
        </Link>
        <Link
          href="/ibkr/whitepaper"
          className="inline-flex items-center transition-colors hover:text-vitae-green focus-visible:text-vitae-green active:text-vitae-green"
        >
          IBKR WHITE PAPER
        </Link>
        <Link
          href="/donate"
          className="inline-flex items-center transition-colors hover:text-vitae-green focus-visible:text-vitae-green active:text-vitae-green"
        >
          Donate
        </Link>
      </p>
    </footer>
  );
}
