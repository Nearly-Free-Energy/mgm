import type { Theme } from "vitepress";
import DefaultTheme from "vitepress/theme";
import CardGrid from "./CardGrid.vue";
import DocCard from "./DocCard.vue";
import PluginCatalogue from "./PluginCatalogue.vue";
import PluginFacts from "./PluginFacts.vue";
import "./custom.css";

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component("CardGrid", CardGrid);
    app.component("DocCard", DocCard);
    app.component("PluginCatalogue", PluginCatalogue);
    app.component("PluginFacts", PluginFacts);
  },
} satisfies Theme;
