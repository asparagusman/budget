"use client"

import * as React from "react"
import { Dialog as DialogPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/scroll-area.jsx"
import { XIcon } from "lucide-react"

/** @param {import("react").ComponentProps<typeof DialogPrimitive.Root>} props */
function Dialog({
  ...props
}) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

/** @param {import("react").ComponentProps<typeof DialogPrimitive.Trigger>} props */
function DialogTrigger({
  ...props
}) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

/** @param {import("react").ComponentProps<typeof DialogPrimitive.Portal>} props */
function DialogPortal({
  ...props
}) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

/** @param {import("react").ComponentProps<typeof DialogPrimitive.Close>} props */
function DialogClose({
  ...props
}) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

/** @param {import("react").ComponentProps<typeof DialogPrimitive.Overlay>} props */
function DialogOverlay({
  className,
  ...props
}) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className
      )}
      {...props} />
  );
}

/**
 * Never taller than the screen: the dialog is centred, so without the cap a
 * long form ran off both ends at once, with its title above the top edge, its
 * Save button below the bottom one, and no way to scroll to either. `dvh`, not
 * `vh`, because on a phone `vh` counts the space behind the address bar.
 *
 * The children scroll in a <ScrollArea>, with the padding inside it
 * (OverlayScrollbars zeroes its viewport's) so DialogFooter's negative margins
 * still reach the edges. The close button stays outside, so it is still there
 * once the body has scrolled, and is opaque so the fields passing under it don't
 * show through. `scrollable={false}` is for content that scrolls
 * a part of itself instead (the command palette's list): it gets the bare
 * children, no padding.
 *
 * @param {import("react").ComponentProps<typeof DialogPrimitive.Content> &
 *   { showCloseButton?: boolean, scrollable?: boolean }} props
 */
function DialogContent({
  className,
  children,
  showCloseButton = true,
  scrollable = true,
  ...props
}) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          "fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl bg-popover text-sm text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className
        )}
        {...props}>
        {scrollable ? (
          <ScrollArea className="min-h-0 flex-auto">
            <div className="grid gap-4 p-4">{children}</div>
          </ScrollArea>
        ) : (
          children
        )}
        {showCloseButton && (
          <DialogPrimitive.Close data-slot="dialog-close" asChild>
            <Button variant="ghost" className="absolute top-2 right-2 not-hover:bg-popover dark:hover:bg-muted" size="icon-sm">
              <XIcon />
              <span className="sr-only">Close</span>
            </Button>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

/** @param {import("react").ComponentProps<"div">} props */
function DialogHeader({
  className,
  ...props
}) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2", className)}
      {...props} />
  );
}

/** @param {import("react").ComponentProps<"div"> & { showCloseButton?: boolean }} props */
function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-end",
        className
      )}
      {...props}>
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  );
}

/** @param {import("react").ComponentProps<typeof DialogPrimitive.Title>} props */
function DialogTitle({
  className,
  ...props
}) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("font-heading text-base leading-none font-medium", className)}
      {...props} />
  );
}

/** @param {import("react").ComponentProps<typeof DialogPrimitive.Description>} props */
function DialogDescription({
  className,
  ...props
}) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props} />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
