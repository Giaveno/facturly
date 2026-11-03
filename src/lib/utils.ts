import { cn as mergeClassNames, type ClassValue } from "cn";

export function cn(...inputs: ClassValue[]) {
  return mergeClassNames(...inputs);
}
