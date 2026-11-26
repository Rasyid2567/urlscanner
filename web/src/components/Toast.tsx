export interface ToastMessage {
  id: number;
  text: string;
  tone?: 'neutral' | 'success' | 'error';
}

export function ToastContainer({ toasts }: { toasts: ToastMessage[] }) {
  if (toasts.length === 0) return null;
  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="floating-surface rounded-md px-3.5 py-2 text-[13px] font-medium text-[var(--text)]"
          style={{
            borderColor:
              t.tone === 'error'
                ? 'var(--negative)'
                : t.tone === 'success'
                  ? 'var(--positive)'
                  : 'var(--border)',
          }}
        >
          {t.text}
        </div>
      ))}
    </div>
  );
}
