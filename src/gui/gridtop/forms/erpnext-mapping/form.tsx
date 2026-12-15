"use client";

/**
 * Gridtop's form for `erpnext.save-mapping` (RFC #494 § 7; ADR-012 D26):
 * each name is picked from the organization's books' own list, read live on
 * the mapping page and handed over in its `erpnext.mapping@1` ext, and each
 * microgrid's cost centre is picked against the microgrid's name, not typed
 * against its id as the kit's form would ask.
 *
 *   - A name field is a select of its list, with "None" where the name is
 *     optional. A saved name the list does not hold is kept, and marked, so
 *     saving the form unchanged sends what is saved. Where a list is cut at
 *     its 500, "Type a name…" switches the field to text; where a list is
 *     empty, or the lists could not be read, the name is typed. The
 *     connection test checks each against the books.
 *   - With quantity lines the energy item and a tier's item are picked from
 *     the items sold in kWh in units that take fractions, since each tier's
 *     kWh, to three decimals, is the line's quantity; with amount lines,
 *     from every item, as the connection test checks (mapping-check.ts
 *     holds the unit only for quantity lines). An item sold in kWh whose
 *     unit must be a whole number is not offered, and the field says so,
 *     rather than leaving an empty list unexplained. The service charge
 *     item is picked from every item.
 *   - Tier items are rows of a tier (1 to 20) and its item, added and
 *     removed. Lines are by quantity or by amount; contact details off or
 *     on.
 *   - Save hands the whole body to the kit (`submit`), which runs the write;
 *     a refusal comes back as `error`, shown above the buttons, with its
 *     field marked.
 *
 * A model with no ext this form reads (another view, or a version it does
 * not read) gets the kit's form. One column at any width; every control is
 * 44 px tall on a touch screen, and its text 16 px there.
 */
import { useId, useState, type FormEvent, type ReactNode } from "react";
import type { FormProps, Json } from "@/lib/gui/contract";
import type { SyncNode } from "@/lib/gui/contract-react";
import { ActionForm } from "@/lib/gui/kit";
import { cx } from "../../ui/cx";
import { readMappingExt, type List, type MappingFormData } from "./ext";

const TIERS = 20;
const TYPE = "__type__";

const CONTROL =
  "gt:h-9 gt:w-full gt:rounded-md gt:border gt:border-border gt:bg-card gt:px-3 gt:text-body gt:text-foreground " +
  "gt:pointer-coarse:min-h-11 gt:focus-visible:outline-2 gt:focus-visible:outline-ring gt:disabled:opacity-60";
const BUTTON =
  "gt:inline-flex gt:h-9 gt:items-center gt:justify-center gt:rounded-md gt:border gt:px-4 gt:text-dense gt:font-medium " +
  "gt:pointer-coarse:min-h-11 gt:focus-visible:outline-2 gt:focus-visible:outline-ring gt:disabled:cursor-not-allowed gt:disabled:opacity-60";
const QUIET = "gt:border-border gt:bg-card gt:text-foreground gt:hover:bg-muted";
const PRIMARY = "gt:border-transparent gt:bg-primary gt:text-primary-foreground";

type Values = {
  receivable_account: string;
  income_account: string;
  tax_account: string;
  energy_item: string;
  service_charge_item: string;
  line_shape: "quantity" | "amount";
  customer_group: string;
  territory: string;
  customer_contact: boolean;
  costCenters: Record<string, string>;
  tiers: { key: number; tier: string; item: string }[];
};

const NAMES = ["receivable_account", "income_account", "tax_account", "energy_item", "service_charge_item", "customer_group", "territory"] as const;

const isObject = (v: Json | null | undefined): v is { [key: string]: Json } => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: Json | undefined) => (typeof v === "string" ? v : "");

/** The form's starting values, from the prefill (the stored mapping, or the defaults). */
export function startOf(initial: Json | null): Values {
  const i = isObject(initial) ? initial : {};
  const costCenters: Record<string, string> = {};
  if (Array.isArray(i.cost_centers)) {
    for (const c of i.cost_centers) if (isObject(c) && typeof c.microgrid_id === "string") costCenters[c.microgrid_id] = str(c.cost_center);
  }
  const tiers: Values["tiers"] = [];
  if (Array.isArray(i.tier_items)) {
    for (const t of i.tier_items) if (isObject(t) && typeof t.tier === "number") tiers.push({ key: tiers.length, tier: String(t.tier), item: str(t.item) });
  }
  return {
    receivable_account: str(i.receivable_account),
    income_account: str(i.income_account),
    tax_account: str(i.tax_account),
    energy_item: str(i.energy_item),
    service_charge_item: str(i.service_charge_item),
    line_shape: i.line_shape === "amount" ? "amount" : "quantity",
    customer_group: str(i.customer_group),
    territory: str(i.territory),
    customer_contact: i.customer_contact === true,
    costCenters,
    tiers,
  };
}

/** The body the form sends: the whole mapping, optional names left out when blank. */
export function bodyOf(v: Values): { body: Json } | { problem: string } {
  const seen = new Set<string>();
  const tierItems: { tier: number; item: string }[] = [];
  for (const row of v.tiers) {
    if (!row.item.trim()) continue;
    if (seen.has(row.tier)) return { problem: `Tier ${row.tier} is listed twice.` };
    seen.add(row.tier);
    tierItems.push({ tier: Number(row.tier), item: row.item.trim() });
  }
  const body: { [key: string]: Json } = {};
  for (const name of NAMES) {
    const value = v[name].trim();
    if (value) body[name] = value;
  }
  body.receivable_account = v.receivable_account.trim();
  body.income_account = v.income_account.trim();
  body.energy_item = v.energy_item.trim();
  body.line_shape = v.line_shape;
  body.customer_contact = v.customer_contact;
  body.cost_centers = Object.entries(v.costCenters)
    .filter(([, cc]) => cc.trim())
    .map(([microgrid_id, cc]) => ({ microgrid_id, cost_center: cc.trim() }));
  body.tier_items = tierItems.sort((a, b) => a.tier - b.tier);
  return { body };
}

function Field({ id, label, hint, invalid, children }: { id: string; label: string; hint?: string; invalid?: boolean; children: ReactNode }) {
  return (
    <div className="gt:flex gt:flex-col gt:gap-1">
      <label htmlFor={id} className={cx("gt:text-dense gt:font-medium", invalid ? "gt:text-destructive-fg" : "gt:text-foreground")}>
        {label}
      </label>
      {children}
      {hint && <p className="gt:text-caption gt:text-muted-foreground">{hint}</p>}
    </div>
  );
}

/**
 * A name in the books: a select of its list, or text where the list could
 * not be read or the person chose to type one.
 */
function NameField({
  label,
  hint,
  list,
  value,
  onChange,
  none,
  invalid,
  unlisted = "not in the books' list",
}: {
  label: string;
  hint?: string;
  /** Null: the lists were not read. */
  list: List | null;
  value: string;
  onChange(value: string): void;
  /** The empty choice's words, for an optional name; absent for a required one. */
  none?: string;
  invalid?: boolean;
  /** How a saved name the list does not hold is marked. */
  unlisted?: string;
}) {
  const id = useId();
  const listed = list?.options.some((o) => o.name === value) ?? false;
  const [typing, setTyping] = useState(list === null);
  // An empty list offers nothing to pick, so its name is typed.
  if (typing || list === null || list.options.length === 0) {
    return (
      <Field id={id} label={label} hint={hint ?? (none ? `Leave blank for ${none.toLowerCase()}.` : undefined)} invalid={invalid}>
        <input id={id} className={CONTROL} value={value} maxLength={140} aria-invalid={invalid || undefined} onChange={(e) => onChange(e.target.value)} />
      </Field>
    );
  }
  return (
    <Field id={id} label={label} hint={hint} invalid={invalid}>
      <select
        id={id}
        className={CONTROL}
        value={value}
        aria-invalid={invalid || undefined}
        onChange={(e) => (e.target.value === TYPE ? setTyping(true) : onChange(e.target.value))}
      >
        <option value="">{none ?? "Choose…"}</option>
        {value && !listed && <option value={value}>{`${value} (${unlisted})`}</option>}
        {list.options.map((o) => (
          <option key={o.name} value={o.name}>
            {o.label && o.label !== o.name ? `${o.label} (${o.name})` : o.name}
          </option>
        ))}
        {!list.complete && <option value={TYPE}>Type a name…</option>}
      </select>
    </Field>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="gt:flex gt:flex-col gt:gap-3">
      <legend className="gt:mb-1 gt:text-body gt:font-semibold gt:text-foreground">{title}</legend>
      {children}
    </fieldset>
  );
}

function MappingForm({ data, initial, busy, error, submit, cancel }: FormProps & { data: MappingFormData }) {
  const [values, setValues] = useState<Values>(() => startOf(initial));
  const [problem, setProblem] = useState<string | null>(null);
  const errorId = useId();
  const set = <K extends keyof Values>(key: K) => (value: Values[K]) => setValues((v) => ({ ...v, [key]: value }));
  const lists = data.lists;
  const quantity = values.line_shape === "quantity";
  // Quantity lines take an item sold in kWh; amount lines any sales item.
  const itemList: List | null = lists
    ? quantity
      ? { options: lists.items.options.filter((o) => o.kwh), complete: lists.items.complete }
      : lists.items
    : null;
  const itemOf = (name: string) => lists?.items.options.find((o) => o.name === name);
  const itemUnlisted = (name: string) => {
    const item = itemOf(name);
    if (!quantity || !item) return undefined;
    return item.whole ? "its kWh unit must be a whole number" : "not sold in kWh";
  };
  const wholeOnly = (lists?.items.options.some((o) => o.whole) ?? false) && itemList?.options.length === 0;
  const itemHint = quantity
    ? itemList && itemList.options.length === 0
      ? wholeOnly
        ? 'The books\' items sold in kWh are in a unit marked "Must be whole number", which these lines cannot use: untick it on that unit (UOM) in ERPNext and reload, or choose lines by amount.'
        : "The books hold no sales item sold in kWh: create one in ERPNext (unit kWh) and reload, type its name, or choose lines by amount."
      : "Sold in kWh, in a unit that takes fractions, since each tier's kWh is its quantity."
    : "Any sales item: each tier's line is its amount.";
  const field = error?.field;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const out = bodyOf(values);
    if ("problem" in out) {
      setProblem(out.problem);
      return;
    }
    setProblem(null);
    submit(out.body);
  };
  const used = new Set(values.tiers.map((t) => t.tier));
  const nextTier = Array.from({ length: TIERS }, (_, i) => String(i + 1)).find((t) => !used.has(t));
  const shown = problem ?? error?.message ?? null;

  return (
    <form className="gt:flex gt:flex-col gt:gap-5 gt:px-6 gt:pb-6" onSubmit={onSubmit} aria-describedby={shown ? errorId : undefined} noValidate>
      {!lists && (
        <p className="gt:text-dense gt:text-muted-foreground">{"The books' lists could not be read, so each name is typed. The connection test checks them."}</p>
      )}
      <Section title="Accounts">
        <NameField label="Receivable account" list={lists?.receivableAccounts ?? null} value={values.receivable_account} onChange={set("receivable_account")} invalid={field === "receivable_account"} />
        <NameField label="Income account" list={lists?.incomeAccounts ?? null} value={values.income_account} onChange={set("income_account")} invalid={field === "income_account"} />
        <NameField label="Tax account" list={lists?.taxAccounts ?? null} value={values.tax_account} onChange={set("tax_account")} none="None: a bill with tax is held" invalid={field === "tax_account"} />
      </Section>
      <Section title="Items">
        <NameField
          key={`energy-${values.line_shape}`}
          label="Energy item"
          hint={itemHint}
          list={itemList}
          value={values.energy_item}
          onChange={set("energy_item")}
          invalid={field === "energy_item"}
          unlisted={itemUnlisted(values.energy_item)}
        />
        <NameField label="Service charge item" list={lists?.items ?? null} value={values.service_charge_item} onChange={set("service_charge_item")} none="None: a bill with a service charge is held" invalid={field === "service_charge_item"} />
      </Section>
      <Section title="Tiers with their own item">
        {values.tiers.length === 0 && <p className="gt:text-dense gt:text-muted-foreground">Every tier is sold as the energy item.</p>}
        {values.tiers.map((row, n) => (
          <div key={row.key} className="gt:flex gt:flex-col gt:gap-2 gt:rounded-md gt:border gt:border-border gt:p-3">
            <TierSelect
              value={row.tier}
              taken={used}
              onChange={(tier) => setValues((v) => ({ ...v, tiers: v.tiers.map((t, i) => (i === n ? { ...t, tier } : t)) }))}
            />
            <NameField
              key={`item-${values.line_shape}`}
              label={`Tier ${row.tier}'s item`}
              list={itemList}
              unlisted={itemUnlisted(row.item)}
              value={row.item}
              invalid={field === "tier_items"}
              onChange={(item) => setValues((v) => ({ ...v, tiers: v.tiers.map((t, i) => (i === n ? { ...t, item } : t)) }))}
            />
            <button type="button" className={cx(BUTTON, QUIET, "gt:self-start")} onClick={() => setValues((v) => ({ ...v, tiers: v.tiers.filter((_, i) => i !== n) }))}>
              Remove tier {row.tier}
            </button>
          </div>
        ))}
        {nextTier && (
          <button
            type="button"
            className={cx(BUTTON, QUIET, "gt:self-start")}
            onClick={() => setValues((v) => ({ ...v, tiers: [...v.tiers, { key: Math.max(-1, ...v.tiers.map((t) => t.key)) + 1, tier: nextTier, item: "" }] }))}
          >
            {"Add a tier's item"}
          </button>
        )}
      </Section>
      <Section title="Tier lines">
        {(["quantity", "amount"] as const).map((shape) => (
          <label key={shape} className="gt:flex gt:items-center gt:gap-2 gt:text-dense gt:text-foreground gt:pointer-coarse:min-h-11">
            <input type="radio" name="line_shape" checked={values.line_shape === shape} onChange={() => set("line_shape")(shape)} />
            {shape === "quantity" ? "Each tier's kWh at its rate" : "Each tier's amount as MGM calculated it"}
          </label>
        ))}
      </Section>
      <Section title="Customers MGM creates">
        <NameField label="Customer group" list={lists?.customerGroups ?? null} value={values.customer_group} onChange={set("customer_group")} none="The books' default" invalid={field === "customer_group"} />
        <NameField label="Territory" list={lists?.territories ?? null} value={values.territory} onChange={set("territory")} none="The books' default" invalid={field === "territory"} />
        <label className="gt:flex gt:items-center gt:gap-2 gt:text-dense gt:text-foreground gt:pointer-coarse:min-h-11">
          <input type="checkbox" checked={values.customer_contact} onChange={(e) => set("customer_contact")(e.target.checked)} />
          {"Send each customer's email and phone with their name"}
        </label>
      </Section>
      <Section title="Cost centres">
        {data.microgrids.length === 0 && <p className="gt:text-dense gt:text-muted-foreground">This organization has no microgrid yet.</p>}
        {data.microgrids.map((g) => (
          <NameField
            key={g.id}
            label={g.name}
            list={lists?.costCenters ?? null}
            value={values.costCenters[g.id] ?? ""}
            none="None: its bills are held"
            invalid={field === "cost_centers"}
            onChange={(cc) => setValues((v) => ({ ...v, costCenters: { ...v.costCenters, [g.id]: cc } }))}
          />
        ))}
      </Section>
      {shown && (
        <p id={errorId} role="alert" className="gt:text-dense gt:text-destructive-fg">
          {shown}
        </p>
      )}
      <div className="gt:flex gt:flex-wrap gt:justify-end gt:gap-2">
        <button type="button" className={cx(BUTTON, QUIET)} onClick={cancel}>
          Cancel
        </button>
        <button type="submit" className={cx(BUTTON, PRIMARY)} disabled={busy}>
          Save mapping
        </button>
      </div>
    </form>
  );
}

function TierSelect({ value, taken, onChange }: { value: string; taken: ReadonlySet<string>; onChange(tier: string): void }) {
  const id = useId();
  return (
    <Field id={id} label="Tier">
      <select id={id} className={CONTROL} value={value} onChange={(e) => onChange(e.target.value)}>
        {Array.from({ length: TIERS }, (_, i) => String(i + 1)).map((t) => (
          <option key={t} value={t} disabled={t !== value && taken.has(t)}>
            {`Tier ${t}`}
          </option>
        ))}
      </select>
    </Field>
  );
}

export default function ErpnextMappingFormView(props: FormProps): SyncNode {
  const data = readMappingExt(props.model);
  if (!data) return <ActionForm {...props} />;
  return <MappingForm {...props} data={data} />;
}
