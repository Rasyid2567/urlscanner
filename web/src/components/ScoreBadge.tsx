export function ScoreBadge({ score }: { score: number }) {
  let bg = 'var(--pill-info-bg)';
  let ink = 'var(--pill-info-ink)';

  if (score >= 70) {
    bg = 'var(--pill-negative-bg)';
    ink = 'var(--pill-negative-ink)';
  } else if (score >= 40) {
    bg = 'var(--pill-warning-bg)';
    ink = 'var(--pill-warning-ink)';
  }

  return (
    <span
      className="num inline-flex min-w-[38px] items-center justify-center rounded-md px-2 py-0.5 text-[12px] font-semibold"
      style={{ backgroundColor: bg, color: ink }}
      title={`Score: ${score}/100`}
    >
      {score}
    </span>
  );
}
