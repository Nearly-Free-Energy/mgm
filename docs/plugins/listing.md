# Get a plugin listed

This page is for someone who has written, or plans to write, an MGM plugin that is not bundled with MGM, and wants it to appear in the [plugin catalogue](/plugins/). It says what is true today and how to propose a listing for now.

## What is true today

- **No third-party plugins are listed.** Every plugin in the catalogue is bundled with MGM and kept in MGM's repository.
- **MGM loads only bundled plugins.** The catalogue is generated from the app's own plugin catalog ([`src/lib/plugins/bundled.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/plugins/bundled.ts)), and an installation refuses to change the state of a plugin that is not in it. There is no runtime installation of plugins and no install button.
- **An operator who wants another plugin builds it into their own build.** That means adding the plugin to the source, building MGM themselves, and reviewing the plugin's code as they would any code that runs with their installation's data and credentials.
- **MGM is pre-0.1.** The plugin interfaces are not stable: the GUI contract, for example, is version 0 and experimental ([ADR-006](/adr/ADR-006-gui-contract-v0)). A plugin built against one version may need changes for the next.

## Licence

The position is set out in the README's [Licence section](https://github.com/Nearly-Free-Energy/mgm/blob/main/README.md#licence). In short:

| Case | Licence |
|---|---|
| A plugin kept in MGM's repository | It is a contribution to MGM and is under EPL-2.0 ([contributing](/community/contributing)). |
| A plugin distributed separately, in files of its own | The licence its author chooses. |
| A plugin that alters MGM's files, or copies MGM code into its own files | It is a change to MGM, so EPL-2.0 applies to it. |
| A plugin distributed together with MGM, including in the same bundle | The terms of both licences must be able to be met at once. |

MGM designates no Secondary Licence, so GPL code cannot be combined with MGM, whether in the repository or in a bundle distributed with it. Keep that in mind when you choose your plugin's licence and its dependencies.

## How to propose a listing

For now, start a [discussion](https://github.com/Nearly-Free-Energy/mgm/discussions) or open an [issue](https://github.com/Nearly-Free-Energy/mgm/issues) on MGM's repository that says:

1. What the plugin does, and where its source is.
2. Its licence.
3. The MGM version it was built against.
4. Who maintains it.

If the plugin is a fix for, or depends on, a security problem in MGM, do not describe that in public: follow [Report a security problem](/community/security) instead.

## What a listing is, and is not

Listing criteria are not written yet; the work is tracked in [issue #253](https://github.com/Nearly-Free-Energy/mgm/issues/253). The plugin-author pages start at [Build a plugin](/build/), and [Shipping a plugin](/build/shipping) says what running a plugin MGM does not bundle takes today. Until criteria exist a proposal is a conversation, and nothing here promises that a plugin will be listed.

A listing is a pointer to a plugin someone else maintains. It is not an endorsement, and it is not a security review: an operator who builds a listed plugin into their installation still reviews it themselves.

## Learn more

- [Build a plugin](/build/), [Write your first plugin](/build/tutorial) and [Shipping a plugin](/build/shipping)
- [The Cordis runtime](/cordis-runtime)
- [Plugins](/plugins/), the catalogue of bundled plugins
