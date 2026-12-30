/**
 * The postings page's query (`show`, `after`): which filter, and where a
 * page starts. A cursor is `<change time>~<posting id>`, the time exactly as
 * the database wrote it, microseconds included, since a JavaScript Date
 * would drop them and skip or repeat a posting. A value that is not one of
 * these gives the first page of attention. Pure.
 */
import { POSTING_FILTERS, type PostingCursor, type PostingFilter } from "../repository";

export const DEFAULT_FILTER: PostingFilter = "attention";

const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseShow(value: string | null): PostingFilter {
  return value !== null && Object.hasOwn(POSTING_FILTERS, value) ? (value as PostingFilter) : DEFAULT_FILTER;
}

export function encodeCursor(cursor: PostingCursor): string {
  return `${cursor.updatedAt}~${cursor.id}`;
}

export function parseCursor(value: string | null): PostingCursor | null {
  if (!value) return null;
  const at = value.lastIndexOf("~");
  if (at < 0) return null;
  const updatedAt = value.slice(0, at);
  const id = value.slice(at + 1);
  return TIMESTAMP_RE.test(updatedAt) && UUID_RE.test(id) ? { updatedAt, id } : null;
}
