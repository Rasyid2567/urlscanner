import { useEffect } from 'react';
import type { TriageStatus } from '../types';

interface UseKeyboardTriageOptions {
  enabled: boolean;
  itemCount: number;
  selectedIndex: number;
  onSelectIndex: (idx: number) => void;
  onCopyClaim: () => void;
  onOpenTab: () => void;
  onSetStatus: (status: TriageStatus) => void;
  onOpenDetail: () => void;
  onToggleHelp: () => void;
}

export function useKeyboardTriage(opts: UseKeyboardTriageOptions): void {
  useEffect(() => {
    if (!opts.enabled) return;

    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key.toLowerCase();
      if (key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        if (opts.itemCount > 0) {
          opts.onSelectIndex(Math.min(opts.itemCount - 1, opts.selectedIndex + 1));
        }
      } else if (key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (opts.itemCount > 0) {
          opts.onSelectIndex(Math.max(0, opts.selectedIndex - 1));
        }
      } else if (key === 'c') {
        e.preventDefault();
        opts.onCopyClaim();
      } else if (key === 'o') {
        e.preventDefault();
        opts.onOpenTab();
      } else if (key === 's') {
        e.preventDefault();
        opts.onSetStatus('submitted');
      } else if (key === 'v') {
        e.preventDefault();
        opts.onSetStatus('valid');
      } else if (key === 'd') {
        e.preventDefault();
        opts.onSetStatus('duplicate');
      } else if (key === 'r') {
        e.preventDefault();
        opts.onSetStatus('rejected');
      } else if (e.key === 'Enter') {
        e.preventDefault();
        opts.onOpenDetail();
      } else if (e.key === '?') {
        e.preventDefault();
        opts.onToggleHelp();
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [opts]);
}
