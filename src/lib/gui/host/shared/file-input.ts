/**
 * The checks the host makes on a file before it sends an action that takes
 * one (FileInput in ../../contract.ts, ADR-006 decision 12): the kit's form
 * when the person picks the file, and invoke (../client/invoke.ts) again
 * before the bytes go. The route checks the type and size again and stays
 * the authority.
 */
import type { FileInput } from "../../contract";

/** "2 MB", "1.5 MB", "300 KB": a size as a person reads it. */
export function sizeText(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Why `file` cannot be sent as the file `declared` describes, or null when
 * it can: none chosen, a media type the route does not accept, or larger
 * than it accepts.
 */
export function fileProblem(declared: FileInput, file: Blob | null | undefined): { code: string; message: string } | null {
  if (!file) return { code: "gui_file_missing", message: "Choose a file." };
  if (!declared.accept.includes(file.type)) {
    return { code: "gui_file_type", message: `This type of file is not accepted. Choose one of: ${declared.accept.join(", ")}.` };
  }
  if (file.size > declared.maxBytes) {
    return { code: "gui_file_too_large", message: `This file is too large. The largest accepted is ${sizeText(declared.maxBytes)}.` };
  }
  return null;
}
