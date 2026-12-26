"use client";

/**
 * Gridtop's form for `erpnext.save-mapping`, reading input version 1. Every
 * component Gridtop's entry names reaches the interface layout's first load
 * (the (gui) layout hands INSTALLED_GUIS' forms to the client host), so this
 * wrapper loads the form (./form.tsx) as a chunk of its own the first time
 * it opens.
 */
import { lazy, Suspense } from "react";
import type { FormProps } from "@/lib/gui/contract";
import type { SyncNode } from "@/lib/gui/contract-react";

const MappingForm = lazy(() => import("./form"));

export function ErpnextMappingForm(props: FormProps): SyncNode {
  return (
    <Suspense fallback={null}>
      <MappingForm {...props} />
    </Suspense>
  );
}
