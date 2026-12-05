import React from 'react';
import { cn } from '../../lib/utils';

interface SkeletonProps extends React.HTMLAttributes<HTMLDivElement> {}

/** Base shimmer skeleton block using design tokens. */
export const Skeleton: React.FC<SkeletonProps> = ({ className, ...props }) => (
  <div aria-hidden="true" className={cn('ae-skeleton rounded-md', className)} {...props} />
);

/** Structured mini-artboard skeleton for Home artifact cards and list rows. */
export const ThumbnailSkeleton: React.FC<{ compact?: boolean; className?: string }> = ({
  compact = false,
  className,
}) => {
  if (compact) {
    return (
      <div
        aria-hidden="true"
        className={cn(
          'flex h-full w-full flex-col justify-between bg-surface p-1.5',
          className,
        )}
      >
        <Skeleton className="h-1.5 w-2/3 rounded-[3px]" />
        <div className="flex flex-1 gap-1 pt-1">
          <Skeleton className="h-full w-1/3 rounded-[3px]" />
          <Skeleton className="h-full flex-1 rounded-[3px]" />
        </div>
      </div>
    );
  }

  return (
    <div
      aria-hidden="true"
      className={cn(
        'flex h-full w-full flex-col gap-2.5 bg-surface/90 p-3.5',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/70 pb-2">
        <div className="flex items-center gap-1.5">
          <Skeleton className="h-2 w-2 rounded-full" />
          <Skeleton className="h-2.5 w-20 rounded" />
        </div>
        <div className="flex items-center gap-1.5">
          <Skeleton className="h-2.5 w-8 rounded" />
          <Skeleton className="h-2.5 w-10 rounded" />
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-12 gap-2.5">
        <div className="col-span-3 flex flex-col gap-1.5 rounded-lg border border-border/60 bg-surface-elevated/60 p-2">
          <Skeleton className="h-2 w-4/5 rounded" />
          <Skeleton className="h-2 w-full rounded" />
          <Skeleton className="h-2 w-3/4 rounded" />
          <Skeleton className="mt-auto h-2 w-2/3 rounded" />
        </div>
        <div className="col-span-9 flex flex-col gap-2">
          <Skeleton className="h-11 w-full rounded-lg" />
          <div className="grid flex-1 grid-cols-2 gap-2">
            <Skeleton className="h-full w-full rounded-lg" />
            <Skeleton className="h-full w-full rounded-lg" />
          </div>
        </div>
      </div>
    </div>
  );
};

/** Full Home workspace skeleton shown during initial startup. */
export const HomeSkeleton: React.FC = () => (
  <div
    aria-label="Loading workspace"
    className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground"
  >
    <header className="ae-drag-region flex h-[54px] shrink-0 items-center justify-between gap-4 pl-[84px] pr-5">
      <div className="flex items-center gap-3">
        <Skeleton className="h-5 w-36 rounded-md" />
        <Skeleton className="h-6 w-20 rounded-full" />
      </div>
      <div className="flex items-center gap-2">
        <Skeleton className="h-8.5 w-32 rounded-[10px]" />
        <Skeleton className="h-8.5 w-20 rounded-[10px]" />
        <Skeleton className="h-8.5 w-18 rounded-[10px]" />
      </div>
    </header>

    <main className="mx-2.5 mb-2.5 flex min-h-0 flex-1 flex-col overflow-hidden rounded-[18px] border border-border bg-surface shadow-[0_1px_2px_rgba(17,19,24,0.03),0_18px_44px_rgba(17,19,24,0.055)]">
      <div className="min-h-0 flex-1 overflow-hidden px-8 py-6">
        <div className="mx-auto max-w-[1320px]">
          <div className="mb-6 flex items-center justify-between gap-3">
            <div className="flex items-baseline gap-3">
              <Skeleton className="h-6 w-24 rounded-md" />
              <Skeleton className="h-4 w-36 rounded-md" />
            </div>
            <div className="flex items-center gap-2">
              <Skeleton className="h-9 w-9 rounded-[10px]" />
              <Skeleton className="h-9 w-9 rounded-[10px]" />
              <Skeleton className="h-9 w-[76px] rounded-[11px]" />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div
                key={idx}
                className="rounded-[14px] border border-border bg-surface p-3 shadow-[0_1px_2px_rgba(17,19,24,0.025),0_6px_18px_rgba(17,19,24,0.04)]"
              >
                <div className="aspect-[16/10] overflow-hidden rounded-[9px] border border-black/[0.06] bg-surface-elevated">
                  <ThumbnailSkeleton />
                </div>
                <div className="px-1 pt-3 pb-0.5">
                  <Skeleton className="h-4.5 w-3/5 rounded-md" />
                  <Skeleton className="mt-2 h-3.5 w-2/5 rounded-md" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </main>
  </div>
);
