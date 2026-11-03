"use client";

import React, { useId, useRef, useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select";

export interface AppSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface AppSelectProps {
  options: readonly AppSelectOption[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  id?: string;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  placeholder?: string;
  "aria-label"?: string;
}

export function AppSelect({ options, value, defaultValue, onValueChange, id, name, required, disabled, placeholder, "aria-label": ariaLabel }: AppSelectProps) {
  const generatedId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [invalid, setInvalid] = useState(false);
  const [internalValue, setInternalValue] = useState(defaultValue ?? options[0]?.value ?? "");
  const selectedValue = value ?? internalValue;
  const selected = options.find(option => option.value === selectedValue);
  const emptyItem = `${generatedId}-empty`;
  function change(next: string) {
    const decoded = next === emptyItem ? "" : next;
    setInvalid(false);
    setInternalValue(decoded);
    onValueChange?.(decoded);
  }
  return <span className="app-select" onInvalidCapture={event => {
    event.preventDefault();
    trigger.current?.focus();
    setInvalid(true);
  }}>
    <Select name={name} value={selectedValue} onValueChange={change} required={required} disabled={disabled}>
      <SelectTrigger ref={trigger} id={id ?? generatedId} aria-label={ariaLabel} aria-invalid={invalid || undefined} aria-describedby={invalid ? `${generatedId}-error` : undefined}>
        <SelectValue placeholder={selected?.label ?? placeholder}>{selected?.label ?? placeholder}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map(option => <SelectItem key={option.value} value={option.value || emptyItem} disabled={option.disabled}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
    {invalid && <span id={`${generatedId}-error`} className="error" role="alert">Seleccioná una opción.</span>}
  </span>;
}
