import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg text-[13.5px] font-medium transition-colors duration-150 select-none cursor-pointer disabled:pointer-events-none disabled:opacity-45 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent',
  {
    variants: {
      variant: {
        default:
          'border border-border bg-surface-elevated text-foreground hover:border-border-strong hover:bg-surface-hover',
        primary:
          'border border-transparent bg-accent text-accent-foreground hover:brightness-110',
        ghost:
          'border border-transparent bg-transparent text-muted-foreground hover:bg-surface-hover hover:text-foreground',
        outline:
          'border border-border bg-transparent text-muted-foreground hover:border-border-strong hover:text-foreground',
        active:
          'border border-accent/55 bg-accent-soft text-accent',
        danger:
          'border border-danger/35 bg-danger-soft text-danger hover:border-danger/60',
      },
      size: {
        default: 'h-9 px-3.5',
        xs: 'h-7 px-2.5 text-[12px]',
        sm: 'h-8 px-3 text-[13px]',
        icon: 'h-9 w-9 p-0',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, type = 'button', ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  ),
);
Button.displayName = 'Button';
