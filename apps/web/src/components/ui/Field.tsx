import {
  forwardRef,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { inputClassName } from "./field-styles.js";

export interface FormFieldProps {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
  labelExtra?: ReactNode;
  children: (ariaProps: {
    id: string;
    "aria-invalid"?: true;
    "aria-describedby"?: string;
  }) => ReactNode;
}

export function FormField({
  id,
  label,
  hint,
  error,
  required,
  labelExtra,
  children,
}: FormFieldProps) {
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-1">
          <label htmlFor={id} className="block text-sm font-medium text-ink">
            {label}
          </label>
          {required ? (
            <span className="text-sm font-medium text-danger" aria-hidden="true">
              *
            </span>
          ) : null}
        </div>
        {labelExtra}
      </div>
      {children({
        id,
        ...(error ? { "aria-invalid": true as const } : {}),
        ...(describedBy ? { "aria-describedby": describedBy } : {}),
      })}
      {hint ? (
        <p id={`${id}-hint`} className="text-xs leading-relaxed text-ink-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs font-medium text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export const TextInput = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement> & { hasError?: boolean }
>(function TextInput({ hasError = false, className = "", ...rest }, ref) {
  return <input ref={ref} className={inputClassName(hasError, className)} {...rest} />;
});

export const TextArea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement> & { hasError?: boolean }
>(function TextArea({ hasError = false, className = "", ...rest }, ref) {
  return <textarea ref={ref} className={inputClassName(hasError, className)} {...rest} />;
});

export const Select = forwardRef<
  HTMLSelectElement,
  SelectHTMLAttributes<HTMLSelectElement> & { hasError?: boolean }
>(function Select({ hasError = false, className = "", children, ...rest }, ref) {
  return (
    <select ref={ref} className={inputClassName(hasError, className)} {...rest}>
      {children}
    </select>
  );
});
