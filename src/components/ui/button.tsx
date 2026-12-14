import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";
import { Slot } from "radix-ui";
import styles from "./ui-primitives.module.css";

const buttonVariants = cva(styles.button, {
  variants: {
    variant: { default: styles.primary, destructive: styles.destructive, outline: styles.outline, secondary: styles.secondary, ghost: styles.ghost, link: styles.link },
    size: { default: styles.defaultSize, xs: styles.xs, sm: styles.sm, lg: styles.lg, icon: styles.icon, "icon-xs": styles.iconXs, "icon-sm": styles.iconSm, "icon-lg": styles.iconLg },
  },
  defaultVariants: { variant: "default", size: "default" },
});

function Button({ className, variant = "default", size = "default", asChild = false, ...props }: React.ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "button";
  return <Comp data-slot="button" data-variant={variant} data-size={size} className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}

export { Button, buttonVariants };
