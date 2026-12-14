import { useState } from 'react';
import { cn } from '../../utils/cn';

export function Avatar({ name, src, size = 32, className }: { name: string; src?: string | null; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  const initials = name
    .split(/\s+/)
    .map((p) => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
  const style = { width: size, height: size };
  if (src && !failed) {
    return (
      <img
        src={src}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        style={style}
        className={cn('shrink-0 rounded-full object-cover', className)}
      />
    );
  }
  return (
    <span style={style} className={cn('inline-flex shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent', className)} aria-hidden>
      {initials || '?'}
    </span>
  );
}
