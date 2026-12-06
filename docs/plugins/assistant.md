---
plugin: assistant
category: Assistance
summary: Lets a person's own assistant read marked views of an organization, and lets MGM's own assistant work on an investigation.
outbound: The person's own assistant's model provider; for assisted investigations, Anthropic (api.anthropic.com)
---

# Assistant

<PluginFacts />

This page is for an organization manager deciding whether to turn the assistant on, and for the operator of the installation. Turning it on is the organization's consent to data leaving the installation, so this page sets out what leaves and to whom. The description above is the text a manager reads in Settings, then Plugins; this page says the same thing as a list.

## What it does

The switch covers two things. There is one switch for both, and no other setting.

**A person's own assistant, through MGM's assistant bridge.** A person can connect their own assistant (an MCP client) to MGM with the command line's `mgm mcp`. The bridge only reads. With the plugin on, that assistant can read the organization's places and the views and signals MGM has marked for an assistant and opened to the bridge. It can also read the organization's action catalog: the description of each action MGM offers in that organization, and whether it is available, with the reason when it is not, which can show whether one of the organization's plugins is on. The catalog is given for the organization as a whole, never for one record such as a tenant, a bill, a payment or a person, and the assistant cannot prepare or send an action. Today the list of marked views opens three to the bridge: a tenant's own home and usage pages (by month and by day), for an assistant signed in as that tenant. Its other entries are read only inside MGM, in a person's own session. What it reads goes to that assistant's model provider, which the person chose and MGM does not control.

**MGM's own assistant, on an investigation.** With [Investigations](/plugins/operations) on as well, an investigation's page offers Ask the assistant. When the installation holds a model key, a run sends that investigation's data to Anthropic (`api.anthropic.com`) with that key.

Nothing is sent to Anthropic until a person confirms a run. The confirmation names the provider, the model and what is sent.

### What an assisted run sends to Anthropic

A run sends:

- MGM's fixed instructions and tool definitions, and the conversation so far.
- The investigation's readings, including each tenant meter's counter readings, by device id, and values calculated from them.
- Closed codes and citations.
- Device types, dates and the time zone.
- The ids of the organization, community, microgrid, edges and devices.
- The ids of the investigation and its evidence records.
- OpenEMS edge and component ids.

A run may include the names of the organization, community, microgrid and edges. Devices go by id only.

A run never sends:

- Device names.
- Tenant names, ids or contact details.
- Billing or payment data.
- The EMS address or user name.
- Staff ids.
- Anything a person typed.
- Any credential.

Anthropic also sees the installation's address, the time and size of each call and the model requested. Anthropic's own terms govern how long it keeps a call. The repository has not verified those terms; it notes, as unverified, that content Anthropic's safety systems flag may be kept longer, up to two years.

MGM stores only a closed record of each run, never what was sent or answered.

## Turning it on and off

The assistant is off for an organization until an organization manager turns it on. It needs no other plugin and no other plugin depends on it. See [Turn plugins on and off](/operate/plugins).

The installation decides what the switch can reach:

| The installation has | Then, for an organization with the assistant on |
|---|---|
| The assistant bridge listed as a client | A person's own assistant can read through `mgm mcp` |
| `MGM_ANTHROPIC_API_KEY` set | Ask the assistant sends a confirmed run to Anthropic |
| No key set, or a model name that is not usable | Ask the assistant runs a scripted stand-in inside MGM, and its confirmation says nothing is sent |

Setting the key sends nothing for any organization. See [Setup, "The assistant's model"](/setup#the-assistants-model) and ["Clients that are not a browser"](/setup#clients-that-are-not-a-browser).

While the assistant is off for an organization, MGM refuses every assistant step about it (`assistant_disabled`): the bridge lists none of its places, and Ask the assistant is not offered. Turning it off during a run ends the run at its next model call.

## What it keeps

Nothing of its own: it has no table, page or route. The record of an assisted run belongs to Investigations and holds counts, a status and a trace of closed codes.

## Things to know

- **One switch, two destinations.** An organization that wants a person's own assistant but never MGM's own cannot say so with this switch. What protects it is the confirmation: its data goes to Anthropic only when one of its people reads that step and confirms.
- **The confirmation is enforced.** The route that starts a run requires the digest of the step the person was shown. A request without it is refused and starts nothing, and a request whose step has since changed (another model, for example) is refused and shown the new step.
- **A run has limits.** At most 120 seconds, 12 model calls, 8 tool calls, 500,000 tokens and a cost of 1.00 US dollars, with one run per investigation and 50 runs per organization in 24 hours. The token and cost figures are starting values, and a run can pass either by the one call that crossed it. Set a spend limit on the key at the provider as well: it is the one budget that does not rest on MGM's counting.
- **An assistant reads only what the person can already read, and less.** A mark on a view grants nothing; it lets an assistant read part of what the signed-in person could read there. The marked views and signals are listed in one code-owned file. Billing and payment views are never marked.
- **The switch is MGM's, at its routes and at the bridge, which reads only through them.** At the database API, a bridge token runs as a role of its own, `mgm_agent`, narrower than the person's and granted no write. It reads the places of an organization only where the assistant is on, and a person's own units only where the assistant and the tenant app are both on; the person's own role rows and the id and name of the organizations they reach it reads whatever the switch says. The [command line's README](https://github.com/Nearly-Free-Energy/mgm/blob/main/packages/mgm-cli/README.md#where-what-it-reads-goes) lists what the role reads, and [ADR-008](/adr/ADR-008-sign-in-for-clients-that-are-not-a-browser) decisions 7 and 8 record why. An installation that wants no bridge at all leaves the assistant bridge out of its table of clients, and `MGM_CLIENT_TOKENS=off` refuses every client that is not a browser.

::: info Status
ADR-009, which sets out the harness, the outbound data and the run limits, has the status Proposed. MGM is pre-0.1 and this plugin may change between pre-releases.
:::

## Learn more

- [ADR-007](/adr/ADR-007-agentic-operation-and-model-data-boundary): what may reach a model, and why the plugin is off by default.
- [ADR-008](/adr/ADR-008-sign-in-for-clients-that-are-not-a-browser): how the bridge signs in and what its token may read.
- [ADR-009](/adr/ADR-009-assistant-harness-outbound-data-and-run-limits): the harness, what leaves the installation and the run limits.
- [Setup and configuration](/setup#the-assistants-model): the model key and the model setting.
- [Command line](/reference/cli) and the [command line's README](https://github.com/Nearly-Free-Energy/mgm/blob/main/packages/mgm-cli/README.md): the assistant bridge, `mgm mcp`.
- [Agent evaluation](/agent-evaluation): how the assisted run is evaluated.
- Source: [`src/lib/assistant`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/assistant), [`src/lib/assistant-models`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/assistant-models) and the list of marked views, [`src/lib/gui/assistant-reads.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/gui/assistant-reads.ts).
