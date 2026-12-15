// @vitest-environment jsdom
/**
 * Gridtop's form for `erpnext.save-mapping`: its selects filled from the
 * mapping page's `erpnext.mapping@1` ext, a saved name the books' list does
 * not hold kept and marked, the typed fallback where a list is cut or the
 * lists were not read, the whole body handed to the kit, a refusal shown,
 * the kit's form where the model carries no ext it reads, and the wrapper
 * that loads the form as a chunk of its own. Models are written here, since
 * a GUI's tests import no capability (gui-boundary.test.ts).
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormProps, Json, ModelOf } from "@/lib/gui/contract";
import { GridtopGui } from "..";
import { GRIDTOP_FORMS } from "../forms";
import MappingForm, { bodyOf, startOf } from "../forms/erpnext-mapping/form";

afterEach(cleanup);

const MG = [
  { id: "00000000-0000-4000-8000-0000000000a1", name: "Hillside" },
  { id: "00000000-0000-4000-8000-0000000000a2", name: "Lakeside" },
];
const list = (names: string[], complete = true, extra: Record<string, Json> = {}) => ({
  options: names.map((name) => ({ name, ...extra })),
  complete,
});
const LISTS: { [key: string]: Json } = {
  receivableAccounts: list(["Debtors - EE"]),
  incomeAccounts: list(["Sales - EE", "Other Income - EE"]),
  taxAccounts: list(["VAT - EE"]),
  items: { options: [{ name: "ELEC", label: "Electricity", kwh: true }, { name: "ELEC-T2", kwh: true }, { name: "SERVICE" }], complete: true },
  costCenters: list(["Hillside - EE", "Lakeside - EE"]),
  customerGroups: list(["Residential"]),
  territories: list(["Uganda"], false),
};

function model(lists: Json | null, state = "read"): ModelOf<"record"> {
  return {
    type: "view",
    view: "erpnext.mapping",
    kind: "record",
    title: "Account mapping",
    org: "o1",
    trail: [],
    body: { sections: [] },
    actions: [],
    links: [],
    attached: [],
    ext: { schema: "erpnext.mapping@1", data: { read: { state, error: state === "failed" ? "erpnext_timeout" : null }, lists, microgrids: MG } },
  };
}

const SAVED = {
  receivable_account: "Debtors - EE",
  income_account: "Old Sales - EE",
  energy_item: "ELEC",
  line_shape: "quantity",
  customer_contact: false,
  cost_centers: [{ microgrid_id: MG[0].id, cost_center: "Hillside - EE" }],
  tier_items: [{ tier: 2, item: "ELEC-T2" }],
};

function draw(over: Partial<FormProps> = {}) {
  const submit = vi.fn<FormProps["submit"]>();
  const cancel = vi.fn();
  const props: FormProps = {
    spec: { type: "spec", id: "erpnext.save-mapping", title: "Save the ERPNext account mapping", confirm: "none", inputVersion: 1, input: { type: "object", properties: {} } },
    actionRef: { action: "erpnext.save-mapping", params: { id: "o1" }, label: "Change mapping", enabled: true },
    model: model(LISTS),
    initial: SAVED,
    busy: false,
    error: null,
    submit,
    cancel,
    ...over,
  };
  render(<MappingForm {...props} />);
  return { submit, cancel };
}

describe("Gridtop's ERPNext mapping form", () => {
  it("is Gridtop's form for the action's version 1, loaded as a chunk of its own", () => {
    expect(GridtopGui.forms).toBe(GRIDTOP_FORMS);
    expect(GRIDTOP_FORMS["erpnext.save-mapping"].reads).toEqual([1]);
    // The wrapper is not the form itself: it loads it lazily.
    expect(GRIDTOP_FORMS["erpnext.save-mapping"].Component).not.toBe(MappingForm);
  });

  it("fills each select from the books' lists, keeps and marks a saved name they do not list, and offers kWh items for energy", () => {
    draw();
    const receivable = screen.getByLabelText("Receivable account") as HTMLSelectElement;
    expect(receivable.value).toBe("Debtors - EE");
    const income = screen.getByLabelText("Income account") as HTMLSelectElement;
    expect(income.value).toBe("Old Sales - EE");
    expect(within(income).getByRole("option", { name: "Old Sales - EE (not in the books' list)" })).toBeTruthy();
    const energy = screen.getByLabelText("Energy item") as HTMLSelectElement;
    expect([...energy.options].map((o) => o.value)).toEqual(["", "ELEC", "ELEC-T2"]);
    expect((screen.getByLabelText("Hillside") as HTMLSelectElement).value).toBe("Hillside - EE");
    expect((screen.getByLabelText("Lakeside") as HTMLSelectElement).value).toBe("");
    // A list cut at its 500 offers typing.
    const territory = screen.getByLabelText("Territory") as HTMLSelectElement;
    fireEvent.change(territory, { target: { value: "__type__" } });
    expect((screen.getByLabelText("Territory") as HTMLElement).tagName).toBe("INPUT");
  });

  it("picks the energy and tier items from every item with amount lines, and only from kWh items with quantity lines", () => {
    draw({ initial: { ...SAVED, energy_item: "SERVICE" } });
    const options = (label: string) => [...(screen.getByLabelText(label) as HTMLSelectElement).options].map((o) => o.textContent);
    // Quantity lines: a saved item that is in the books but not sold in kWh is marked as such.
    expect(options("Energy item")).toEqual(["Choose…", "SERVICE (not sold in kWh)", "Electricity (ELEC)", "ELEC-T2"]);
    expect(screen.getByText("Sold in kWh, in a unit that takes fractions, since each tier's kWh is its quantity.")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Each tier's amount as MGM calculated it"));
    expect(options("Energy item")).toEqual(["Choose…", "Electricity (ELEC)", "ELEC-T2", "SERVICE"]);
    expect(options("Tier 2's item")).toEqual(["Choose…", "Electricity (ELEC)", "ELEC-T2", "SERVICE"]);
    expect(screen.getByText("Any sales item: each tier's line is its amount.")).toBeTruthy();
  });

  it("types the energy item, and says why, when the books hold no item sold in kWh", () => {
    draw({ model: model({ ...LISTS, items: list(["SERVICE"]) }), initial: { line_shape: "quantity", customer_contact: false, cost_centers: [], tier_items: [] } });
    expect((screen.getByLabelText("Energy item") as HTMLElement).tagName).toBe("INPUT");
    expect(screen.getByText(/The books hold no sales item sold in kWh/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Each tier's amount as MGM calculated it"));
    expect([...(screen.getByLabelText("Energy item") as HTMLSelectElement).options].map((o) => o.value)).toEqual(["", "SERVICE"]);
  });

  it("says why an item sold in kWh cannot be picked when its unit must be a whole number", () => {
    const items: { options: { [key: string]: Json }[]; complete: boolean } = {
      options: [{ name: "ELEC-WHOLE", whole: true }, { name: "SERVICE" }],
      complete: true,
    };
    draw({ model: model({ ...LISTS, items }), initial: { ...SAVED, energy_item: "ELEC-WHOLE", tier_items: [] } });
    // None a quantity line can use: the name is typed, and the hint says why and what to do.
    expect((screen.getByLabelText("Energy item") as HTMLElement).tagName).toBe("INPUT");
    expect(screen.getByText(/in a unit marked "Must be whole number", which these lines cannot use/)).toBeTruthy();
    cleanup();
    // Beside an item that can be picked, the saved one is marked with the reason.
    draw({ model: model({ ...LISTS, items: { ...items, options: [...items.options, { name: "ELEC", kwh: true }] } }), initial: { ...SAVED, energy_item: "ELEC-WHOLE", tier_items: [] } });
    const options = [...(screen.getByLabelText("Energy item") as HTMLSelectElement).options].map((o) => o.textContent);
    expect(options).toEqual(["Choose…", "ELEC-WHOLE (its kWh unit must be a whole number)", "ELEC"]);
  });

  it("sends the whole mapping unchanged, and what is picked", () => {
    const { submit } = draw();
    fireEvent.click(screen.getByRole("button", { name: "Save mapping" }));
    expect(submit).toHaveBeenLastCalledWith(SAVED);
    fireEvent.change(screen.getByLabelText("Lakeside"), { target: { value: "Lakeside - EE" } });
    fireEvent.change(screen.getByLabelText("Tax account"), { target: { value: "VAT - EE" } });
    fireEvent.click(screen.getByLabelText("Each tier's amount as MGM calculated it"));
    fireEvent.click(screen.getByRole("button", { name: "Remove tier 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Save mapping" }));
    expect(submit).toHaveBeenLastCalledWith({
      ...SAVED,
      tax_account: "VAT - EE",
      line_shape: "amount",
      cost_centers: [
        { microgrid_id: MG[0].id, cost_center: "Hillside - EE" },
        { microgrid_id: MG[1].id, cost_center: "Lakeside - EE" },
      ],
      tier_items: [],
    });
  });

  it("types every name when the lists were not read, and shows a refusal with its field", () => {
    draw({ model: model(null, "failed"), error: { message: "Enter the energy item's name, 1 to 140 characters.", field: "energy_item" } });
    expect(screen.getByText(/could not be read, so each name is typed/)).toBeTruthy();
    const energy = screen.getByLabelText("Energy item") as HTMLInputElement;
    expect(energy.tagName).toBe("INPUT");
    expect(energy.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe("Enter the energy item's name, 1 to 140 characters.");
  });

  it("refuses a tier listed twice before sending, and cancels", () => {
    const { submit, cancel } = draw({ initial: { ...SAVED, tier_items: [{ tier: 2, item: "ELEC-T2" }, { tier: 2, item: "ELEC" }] } });
    fireEvent.click(screen.getByRole("button", { name: "Save mapping" }));
    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("Tier 2 is listed twice.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("is the kit's form when the model carries no ext it reads", () => {
    draw({ model: { ...model(LISTS), ext: { schema: "erpnext.mapping@2", data: {} } } });
    expect(screen.queryByRole("button", { name: "Save mapping" })).toBeNull();
  });

  it("starts from the defaults with nothing saved, and leaves blank optional names out", () => {
    const start = startOf({ line_shape: "quantity", customer_contact: false, cost_centers: [], tier_items: [] });
    expect(bodyOf(start)).toEqual({
      body: { receivable_account: "", income_account: "", energy_item: "", line_shape: "quantity", customer_contact: false, cost_centers: [], tier_items: [] },
    });
  });
});
