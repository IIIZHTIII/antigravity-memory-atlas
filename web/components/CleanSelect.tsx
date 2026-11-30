import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
  dot?: string;
  hint?: string;
}

interface CleanSelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  size?: 'sm' | 'md';
  disabled?: boolean;
  style?: React.CSSProperties;
  minMenuWidth?: number;
}

export const CleanSelect: React.FC<CleanSelectProps> = ({
  value,
  options,
  onChange,
  placeholder = '请选择…',
  size = 'md',
  disabled = false,
  style,
  minMenuWidth,
}) => {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{
    left: number;
    top: number;
    width: number;
    maxHeight: number;
    openUp: boolean;
  } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const selected = options.find((o) => o.value === value);

  const computePos = () => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.max(rect.width, minMenuWidth ?? (size === 'sm' ? 148 : 180));
    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(280, openUp ? spaceAbove - 6 : spaceBelow - 6));
    const left = Math.max(8, Math.min(rect.left, vw - width - 8));
    const top = openUp ? rect.top - 5 : rect.bottom + 5;
    setMenuPos({ left, top, width, maxHeight, openUp });
  };

  useLayoutEffect(() => {
    if (open) computePos();
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onScrollOrResize = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        className={`ma-cselect-trigger ${size === 'sm' ? 'sm' : ''} ${open ? 'open' : ''}`}
        style={style}
        onClick={() => !disabled && setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="ma-cselect-val">
          {selected?.dot && (
            <span className="ma-chip-dot" style={{ background: selected.dot }} />
          )}
          <span className="ma-cselect-text">
            {selected ? selected.label : <span className="ma-cselect-ph">{placeholder}</span>}
          </span>
        </span>
        <ChevronDown
          size={size === 'sm' ? 12 : 13}
          className={`ma-cselect-chev ${open ? 'rot' : ''}`}
        />
      </button>

      {open &&
        menuPos &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            className="ma-cselect-menu"
            style={{
              left: menuPos.left,
              top: menuPos.top,
              width: menuPos.width,
              maxHeight: menuPos.maxHeight,
              transform: menuPos.openUp ? 'translateY(-100%)' : 'none',
            }}
          >
            {options.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`ma-cselect-item ${isSelected ? 'selected' : ''}`}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                >
                  <span className="ma-cselect-item-main">
                    {opt.dot && (
                      <span className="ma-chip-dot" style={{ background: opt.dot }} />
                    )}
                    <span className="ma-cselect-item-label">{opt.label}</span>
                  </span>
                  {opt.hint && <span className="ma-cselect-item-hint">{opt.hint}</span>}
                  {isSelected && <Check size={12} className="ma-cselect-check" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
};
