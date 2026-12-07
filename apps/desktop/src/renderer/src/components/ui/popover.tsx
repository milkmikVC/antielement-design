import * as React from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { cn } from '../../lib/utils';

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverAnchor = PopoverPrimitive.Anchor;

export const PopoverContent = React.forwardRef<
  React.ComponentRef<typeof PopoverPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content>
>(({ className, align = 'start', sideOffset = 8, ...props }, ref) => (
  <>
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Close
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.click();
        }}
        className="ae-no-drag fixed inset-0 z-40 m-0 cursor-default appearance-none border-0 bg-transparent p-0 outline-none"
      />
    </PopoverPrimitive.Portal>
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        ref={ref}
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'ae-pop-in z-50 w-80 rounded-xl border border-border-strong bg-surface/95 p-3 text-foreground shadow-[var(--ae-shadow-pop)] backdrop-blur-xl outline-none',
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  </>
));
PopoverContent.displayName = PopoverPrimitive.Content.displayName;
