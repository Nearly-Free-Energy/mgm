/**
 * The actions Gridtop draws with a bespoke form, each with the input
 * versions it reads: the table the entry (../index.ts) hands the host, which
 * uses a form only for a `none` or `confirm` action whose prepared input
 * version it lists (flowOf in src/lib/gui/host/client/action-host.tsx), and
 * the kit's form otherwise. Each Component is a small "use client" wrapper
 * that loads its form as a chunk of its own, so this table costs the shell's
 * first load only the wrappers, as the renderers' table does.
 */
import type { GuiPlugin } from "@/lib/gui/contract-react";
import { ErpnextMappingForm } from "./erpnext-mapping";

export const GRIDTOP_FORMS = {
  "erpnext.save-mapping": { reads: [1], Component: ErpnextMappingForm },
} satisfies NonNullable<GuiPlugin["forms"]>;
