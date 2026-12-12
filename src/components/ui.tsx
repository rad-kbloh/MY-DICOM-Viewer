import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';

export function Dropdown({
  renderButton,
  children,
  minWidth = 210,
}: {
  renderButton: (p: { open: boolean; toggle: () => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  minWidth?: number;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const btnRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const toggle = () => {
    const r = btnRef.current!.getBoundingClientRect();
    setPos({ x: Math.max(4, Math.min(r.left, window.innerWidth - minWidth - 8)), y: r.bottom + 1 });
    setOpen((o) => !o);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !btnRef.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  return (
    <div ref={btnRef} className="inline-flex">
      {renderButton({ open, toggle })}
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="fixed z-[60] max-h-[80vh] overflow-y-auto rounded-sm border border-[#4a5260] bg-[#2b3038] py-1 text-[12.5px] text-gray-200 shadow-2xl shadow-black/60"
            style={{ left: pos.x, top: pos.y, minWidth }}
          >
            {children(() => setOpen(false))}
          </div>,
          document.body
        )}
    </div>
  );
}

export function MenuItem({
  icon,
  label,
  shortcut,
  checked,
  onClick,
  disabled,
  radio,
}: {
  icon?: ReactNode;
  label: ReactNode;
  shortcut?: string;
  checked?: boolean;
  radio?: boolean;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-center gap-2 px-3 py-[5px] text-left hover:bg-[#3d8bfd] hover:text-white disabled:opacity-40 disabled:hover:bg-transparent"
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center text-gray-300">
        {checked ? radio ? <span className="h-1.5 w-1.5 rounded-full bg-current" /> : <Check size={13} /> : icon}
      </span>
      <span className="flex-1 whitespace-nowrap">{label}</span>
      {shortcut && <span className="pl-4 text-[11px] text-gray-400">{shortcut}</span>}
    </button>
  );
}

export const MenuSep = () => <div className="my-1 h-px bg-[#444b57]" />;
export const MenuHeader = ({ children }: { children: ReactNode }) => (
  <div className="px-3 pb-0.5 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500">{children}</div>
);

export function Dialog({
  title,
  onClose,
  children,
  width = 560,
  footer,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  footer?: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 p-4" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="flex max-h-[90vh] flex-col rounded border border-[#4a5260] bg-[#2a2f37] text-gray-200 shadow-2xl shadow-black" style={{ width, maxWidth: '100%' }}>
        <div className="flex items-center justify-between border-b border-[#3c434e] bg-[#323843] px-3 py-2">
          <span className="text-[13px] font-semibold">{title}</span>
          <button onClick={onClose} className="rounded p-0.5 text-gray-400 hover:bg-[#4a5260] hover:text-white">
            <X size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-4 text-[13px]">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-[#3c434e] px-3 py-2">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}

export function Btn({
  children,
  onClick,
  primary,
  disabled,
  className = '',
  ariaLabel,
  title,
  pressed,
}: {
  children: ReactNode;
  onClick?: () => void;
  primary?: boolean;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
  title?: string;
  pressed?: boolean;
}) {
  return (
    <button
      disabled={disabled}
      onClick={onClick}
      aria-label={ariaLabel}
      title={title}
      aria-pressed={pressed}
      className={`rounded-sm border px-3 py-1 text-[12.5px] disabled:opacity-40 ${
        primary ? 'border-[#3d8bfd] bg-[#3d8bfd] text-white hover:bg-[#5a9dff]' : 'border-[#4a5260] bg-[#3a414c] text-gray-200 hover:bg-[#4a5260]'
      } ${className}`}
    >
      {children}
    </button>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-4 py-1.5">
      <span>{label}</span>
      <span
        onClick={() => onChange(!checked)}
        className={`relative h-5 w-9 rounded-full transition-colors ${checked ? 'bg-[#3d8bfd]' : 'bg-[#4a5260]'}`}
      >
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${checked ? 'left-[18px]' : 'left-0.5'}`} />
      </span>
    </label>
  );
}
