/**
 * Gridtop, the default interface: its metadata, its frame, the kit's view
 * renderer (told when the window bar draws the header, ./page-view.tsx), and
 * its bespoke renderers and forms. The host links its stylesheet
 * (GuiMeta.styles).
 */
import type { GuiPlugin } from "@/lib/gui/contract-react";
import { GRIDTOP_FORMS } from "./forms";
import { GRIDTOP_META } from "./meta";
import { GridtopView } from "./page-view";
import { GRIDTOP_RENDERERS } from "./renderers";
import { GridtopShell } from "./shell/shell";

export const GridtopGui = {
  ...GRIDTOP_META,
  Shell: GridtopShell,
  View: GridtopView,
  renderers: GRIDTOP_RENDERERS,
  forms: GRIDTOP_FORMS,
} satisfies GuiPlugin;
