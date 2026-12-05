# Forks and the MGM name

This page is for anyone who wants to fork MGM, change it, or run a changed copy for other people. It says where the licence terms are, which notices to keep, how to give a fork its own look, and what the project asks about names.

It is not legal advice, and it is not the licence. The licence is the [Eclipse Public License 2.0](https://github.com/Nearly-Free-Energy/mgm/blob/main/LICENSE) (EPL-2.0), and where this page and the licence differ, the licence is right.

## What the licence lets a fork do

MGM is free software under EPL-2.0, and it is itself a fork of an earlier project under the same licence ([`NOTICE`](https://github.com/Nearly-Free-Energy/mgm/blob/main/NOTICE) names it). The [README's licence section](https://github.com/Nearly-Free-Energy/mgm/blob/main/README.md#licence) sets out what the licence means for MGM. For a fork, it covers:

| If you | The README section says |
|---|---|
| Distribute changes to MGM's own files | Their source code must be made available under EPL-2.0. |
| Host MGM as a service, changed or not | What applies to code that runs only on the server, and what applies to the code sent to browsers, including the statement a host accompanies it with. |
| Write or bundle a plugin | When a plugin carries its author's own licence, and when it is a change to MGM. |
| Want to combine MGM with GPL code | No Secondary Licence is designated, so MGM's code is not available under the GPL. |

Read the section itself, and the licence, before you rely on any row: the table only says where to look.

## Keep the notices

A fork keeps the files that say where the code came from and under what terms:

- [`LICENSE`](https://github.com/Nearly-Free-Energy/mgm/blob/main/LICENSE), the licence text.
- [`NOTICE`](https://github.com/Nearly-Free-Energy/mgm/blob/main/NOTICE), which carries the copyright notice of the MGM contributors and the attribution to the project MGM is derived from. The repository's own [check on names](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/__tests__/no-legacy-names.test.ts) records the reason that attribution stays: EPL-2.0 section 3.3 does not allow it to be removed.

The copyright in each file belongs to the people who wrote it, so a fork adds its own notice for its own changes and leaves the existing ones in place.

Third-party packages bundled into a release are listed, with their licence texts, in the `mgm-third-party-notices` file published beside each release asset ([Releasing and deploying](/releasing)). A fork that publishes its own builds is responsible for its own list.

## Give a fork its own look

MGM's interface takes its brand colour from one CSS variable, `--brand-hue`, in [`src/styles/tokens.css`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/styles/tokens.css). That file calls it the single fork-rebrand variable:

```css
:root {
  --brand-hue: 262;
}
```

| | |
|---|---|
| What it is | A hue in degrees, in the OKLCH colour space |
| Default | 262 (indigo) |
| Safe range | 200 to 340 |
| What it changes | The primary and accent colours, their text colours, and the focus ring |
| What it does not change | The success, warning and destructive colours, and the colours that mark energy data (solar, battery, grid, load). Their hues are fixed, so a brand colour cannot be mistaken for a status or for data. |

Inside the safe range, the repository's test `design-tokens.test.ts` checks, in both the light and the dark palette, that text on the primary and accent colours and the focus ring keep enough contrast. Outside it, the brand colour runs into the fixed ones: below 200 it meets the battery and success colours, and between 0 and 130 the destructive, warning and solar colours.

If a fork needs a hue outside the range, `tokens.css` says to override the success, warning, destructive and energy colours in the fork's own `:root`, and to keep them well separated in hue and chroma, because colour-blind users rely on that separation.

The setup guide documents no setting for the product's name or logo. Changing those is a change to the source files.

## What the project asks about names

This is a request, not a legal claim. The project makes no statement here about trademark rights, and the licence, not this page, decides what you may do with the code.

The request is that people can tell whose software and whose service they are using:

- **A fork** should not present itself as MGM's official release. MGM's releases are the ones published on the [releases page](https://github.com/Nearly-Free-Energy/mgm/releases) of the Nearly-Free-Energy/mgm repository. A fork with its own name, or one that says plainly it is a fork of MGM, avoids the confusion.
- **A hosted installation**, changed or not, should not present itself as run by Nearly Free Energy, or as endorsed by it, unless it is.
- **Saying what is true is welcome**: that your software is based on MGM, that your installation runs MGM, or that your plugin works with MGM.

If a fork fixes something MGM also has wrong, a pull request back is welcome ([Contribute](/community/contributing)). If it fixes a security weakness, please [report it privately](/community/security) rather than in public.

[How the project is run](/community/governance#mgm-and-nearly-free-energy) says how MGM and Nearly Free Energy relate.
