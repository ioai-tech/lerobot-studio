import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/ui';

export interface TimeFieldProps {
  label: string;
  /** Formatted time of the stored value. */
  value: string;
  disabled?: boolean;
  /** Render the label above the input (used in sidebar property sheets). */
  stacked?: boolean;
  /** Parse and apply; return an error text to keep the typed value marked, or null when applied. */
  onCommit: (text: string) => string | null;
  /** Optional notification on every keystroke (e.g. for dialog Save buttons). */
  onTextChange?: (text: string) => void;
}

/**
 * A masked `m:ss.cc` time input: selects everything on focus, applies on
 * Enter or blur, reverts on Escape, and keeps a refused value visible and
 * marked with the reason.
 */
export const TimeField: React.FC<TimeFieldProps> = ({
  label,
  value,
  disabled,
  stacked = false,
  onCommit,
  onTextChange,
}) => {
  const { t } = useTranslation();
  const id = useId();
  const [text, setText] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const editingRef = useRef(false);
  /** Set by Escape so the synchronous blur that follows never commits the reverted text. */
  const skipBlurRef = useRef(false);

  useEffect(() => {
    if (!editingRef.current) {
      setText(value);
      setError(null);
    }
  }, [value]);

  const commit = () => {
    if (skipBlurRef.current) {
      skipBlurRef.current = false;
      return;
    }
    editingRef.current = false;
    if (text.trim() === value) {
      setText(value);
      setError(null);
      return;
    }
    const failure = onCommit(text);
    setError(failure);
    if (failure) editingRef.current = true;
  };

  const inputEl = (
    <input
      id={id}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      spellCheck={false}
      className={cn(
        'h-7 rounded-md border border-input bg-background px-1.5 font-mono text-xs text-foreground tabular-nums transition-colors',
        stacked ? 'min-w-0 flex-1' : 'w-[5.25rem]',
        'focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none',
        'disabled:opacity-60',
        error && 'border-destructive ring-1 ring-destructive/40',
      )}
      value={text}
      disabled={disabled}
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? `${id}-error` : undefined}
      onFocus={(event) => {
        skipBlurRef.current = false;
        event.currentTarget.select();
      }}
      onChange={(event) => {
        editingRef.current = true;
        setText(event.target.value);
        onTextChange?.(event.target.value);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          event.nativeEvent.stopImmediatePropagation?.();
          skipBlurRef.current = true;
          editingRef.current = false;
          setText(value);
          setError(null);
          onTextChange?.(value);
          event.currentTarget.blur();
        }
      }}
      placeholder={t('segments.inspector.timePlaceholder')}
    />
  );

  if (stacked) {
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <label className="text-[11px] font-medium text-muted-foreground" htmlFor={id}>
          {label}
        </label>
        <div className="flex min-w-0 items-center gap-1">{inputEl}</div>
        {error ? (
          <span
            id={`${id}-error`}
            role="alert"
            className="text-[11px] leading-tight text-destructive"
          >
            {error}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <span className="inline-flex flex-col">
      <label className="inline-flex items-center gap-1 text-xs text-muted-foreground" htmlFor={id}>
        {label}
        {inputEl}
      </label>
      {error ? (
        <span id={`${id}-error`} role="alert" className="max-w-56 text-[11px] text-destructive">
          {error}
        </span>
      ) : null}
    </span>
  );
};
