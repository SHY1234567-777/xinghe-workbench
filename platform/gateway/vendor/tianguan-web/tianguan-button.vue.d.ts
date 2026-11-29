/**
 * 天关登录按钮 <tianguan-button> 在 Vue 3 模板里的类型（vue-tsc / Volar）。
 * 和 tianguan-button.d.ts 一起放进 src/，tsconfig 包含它即可。
 * 另外要在 vite.config 里告诉 Vue 这是自定义元素：
 *   vue({ template: { compilerOptions: { isCustomElement: (tag) => tag.startsWith("tianguan-") } } })
 */
import type { DefineComponent } from "vue";
import type { TianguanButtonAttributes } from "./tianguan-button";

/** Vue 把模板里的 return-to、icon-only 规整成驼峰名再检查，两种写法都认。 */
type VueProps = Omit<TianguanButtonAttributes, "return-to" | "icon-only"> & { returnTo?: string; iconOnly?: boolean };

declare module "vue" {
  interface GlobalComponents {
    TianguanButton: DefineComponent<VueProps>;
  }
}
