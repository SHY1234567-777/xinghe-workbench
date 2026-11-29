/**
 * 天关登录按钮 <tianguan-button> 的类型声明。
 *
 * 放在 tianguan-button.js 旁边；用 import "./tianguan-button.js" 引入时自动生效。
 * 覆盖原生 DOM（document.querySelector、addEventListener）和 React 18 / 19 的 JSX。
 * Vue 3 项目再把 tianguan-button.vue.d.ts 放进 src/，模板里的属性也有检查和提示。
 */

/** 按钮的 HTML 属性。 */
export interface TianguanButtonAttributes {
  /** 本系统后端的登录入口，默认 /auth/login。 */
  href?: string;
  /** 登录后回到本系统的哪个页面，追加为 ?return_to=。 */
  "return-to"?: string;
  /** 实心（默认）或描边。 */
  variant?: "solid" | "outline";
  /** 36 / 44（默认）/ 52 像素高。 */
  size?: "sm" | "md" | "lg";
  /** 圆角（默认）或胶囊。 */
  shape?: "rect" | "pill";
  /** 撑满父元素的宽度。 */
  block?: boolean;
  /** 只显示天关标志。 */
  "icon-only"?: boolean;
  /** 按钮文字，默认「使用天关登录」。 */
  label?: string;
  /** 不填时跟随系统的浅色、深色。 */
  theme?: "light" | "dark";
  /** 跳转中（转圈、不能再点）。点击后按钮自己会设上。 */
  loading?: boolean;
}

/** tianguan-click 事件的内容。 */
export interface TianguanClickDetail {
  /** 点击后要去的地址。 */
  href: string;
}

export type TianguanClickEvent = CustomEvent<TianguanClickDetail>;

export interface TianguanButtonElement extends HTMLElement {
  href: string;
  returnTo: string;
  label: string;
  /** 点击后要去的地址：href 加上 ?return_to=。 */
  readonly target: string;
  /** 恢复成可以点的样子。 */
  reset(): void;
  addEventListener<K extends keyof HTMLElementEventMap>(
    type: K,
    listener: (this: TianguanButtonElement, ev: HTMLElementEventMap[K]) => unknown,
    options?: boolean | AddEventListenerOptions,
  ): void;
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
}

/** React 里多出来的写法：ref、className、style、key。 */
interface ReactExtras {
  ref?: unknown;
  key?: string | number | null;
  class?: string;
  className?: string;
  style?: unknown;
  id?: string;
  children?: unknown;
}

declare global {
  interface HTMLElementTagNameMap {
    "tianguan-button": TianguanButtonElement;
  }
  interface HTMLElementEventMap {
    "tianguan-click": TianguanClickEvent;
  }
  // React 18 及以前的全局 JSX
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      "tianguan-button": TianguanButtonAttributes & ReactExtras;
    }
  }
}

// React 19 的 JSX 在 react 模块里
declare module "react" {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      "tianguan-button": TianguanButtonAttributes & ReactExtras & {
        /** React 19：tianguan-click 事件。React 18 用 ref.addEventListener。 */
        "ontianguan-click"?: (event: TianguanClickEvent) => void;
      };
    }
  }
}

// Vue 3 的模板类型在 tianguan-button.vue.d.ts（要引用 vue 的类型，单独放，免得没装 Vue 的项目编译报错）
