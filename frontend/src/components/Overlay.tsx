import React, { useEffect, useRef } from 'react';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]';
const open: HTMLElement[] = [];

/**
 * Backdrop of every dialog: moves focus inside, keeps Tab there, closes on
 * Escape and gives focus back, so the counter never needs a mouse.
 */
export const Overlay: React.FC<React.HTMLAttributes<HTMLDivElement> & { onClose?: () => void }> = ({ onClose, children, ...props }) => {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  // Read during render: React applies autoFocus before effects run.
  const opener = useRef(typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null));
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const box = ref.current!;
    open.push(box);
    const items = () => [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(el => el.offsetParent !== null);
    if (!box.contains(document.activeElement)) (box.querySelector<HTMLElement>('[data-autofocus]') ?? items()[0] ?? box).focus();
    const onKey = (e: KeyboardEvent) => {
      if (open.at(-1) !== box) return;
      if (e.key === 'Escape') {
        close.current?.();
      } else if (e.key === 'Tab') {
        const list = items();
        const edge = e.shiftKey ? list[0] : list.at(-1);
        if (!box.contains(document.activeElement) || document.activeElement === edge) {
          e.preventDefault();
          (e.shiftKey ? list.at(-1) : list[0])?.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      open.splice(open.indexOf(box), 1);
      opener.current?.focus();
    };
  }, []);
  return (
    <div ref={ref} role="dialog" aria-modal="true" tabIndex={-1} {...props}>
      {children}
    </div>
  );
};
