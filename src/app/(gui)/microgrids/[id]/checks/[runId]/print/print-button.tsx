"use client";

/** Opens the browser's print dialog for the print view. */
export function PrintButton() {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 py-2 text-body font-medium text-primary-foreground hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-ring"
    >
      Print
    </button>
  );
}
