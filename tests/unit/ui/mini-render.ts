import { vi } from "vitest";
import type { ReactNode } from "react";

/** The slots behind the stubbed useState, in call order for one render pass. */
const state = { slots: [] as unknown[], at: 0 };

/**
 * A stand-in for "react" in node tests with no DOM: useState keeps its values between passes of `mount`, refs are
 * plain objects, effects do nothing and a context reads as its default.
 * Use as `vi.mock("react", async () => (await import("./mini-render")).reactMock())`.
 */
export async function reactMock() {
  const actual = await vi.importActual<typeof import("react")>("react");
  const stub = {
    ...actual,
    useState: (init: unknown) => {
      const i = state.at++;
      if (!(i in state.slots)) state.slots[i] = typeof init === "function" ? (init as () => unknown)() : init;
      const set = (v: unknown) => {
        state.slots[i] = typeof v === "function" ? (v as (p: unknown) => unknown)(state.slots[i]) : v;
      };
      return [state.slots[i], set];
    },
    useRef: (v: unknown) => ({ current: v ?? null }),
    useEffect: () => undefined,
    useId: () => ":r0:",
    // No providers here: a context reads as its default value (React keeps it on the context object).
    useContext: (context: { _currentValue?: unknown }) => context._currentValue,
  };
  return { ...stub, default: stub };
}

type El = { type: unknown; props: Record<string, unknown> & { children?: ReactNode } };
const isEl = (n: unknown): n is El => typeof n === "object" && n !== null && "props" in n && "type" in n;

/** The text under a node. Components that are not expanded count only by their children. */
export function textOf(n: ReactNode): string {
  if (n === null || n === undefined || typeof n === "boolean") return "";
  if (typeof n === "string" || typeof n === "number") return String(n);
  if (Array.isArray(n)) return n.map(textOf).join("");
  return isEl(n) ? textOf(n.props.children) : "";
}

/**
 * Renders a component without a DOM: the named components are called (their hooks use the stub above), everything
 * else stays an element to look at. `click` and `submit` call the handler and draw again.
 */
export function mount<P>(component: (p: P) => ReactNode, props: P, expand: string[]) {
  state.slots = [];
  let els: El[] = [];
  let strs: string[] = [];
  const walk = (n: ReactNode) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (typeof n === "string" || typeof n === "number") {
      strs.push(String(n));
      return;
    }
    if (!isEl(n)) return;
    if (typeof n.type === "function" && expand.includes(n.type.name)) return walk((n.type as (p: unknown) => ReactNode)(n.props));
    els.push(n);
    walk(n.props.children);
  };
  const draw = () => {
    state.at = 0;
    els = [];
    strs = [];
    walk(component(props));
  };
  draw();
  const handler = (name: "onClick" | "onSubmit", label: string | null): ((e: unknown) => void) => {
    const hit = els.find((e) => typeof e.props[name] === "function" && (label === null ? e.type === "form" : textOf(e.props.children).trim() === label));
    if (!hit) throw new Error(`No ${name} on "${label ?? "form"}". On screen: ${text()}`);
    return hit.props[name] as (e: unknown) => void;
  };
  const text = () => strs.join("");
  return {
    /** Every string drawn, joined. */
    text,
    elements: () => els,
    /** Draws again, after a handler other than click or submit ran. */
    redraw: draw,
    has: (label: string) => els.some((e) => typeof e.props.onClick === "function" && textOf(e.props.children).trim() === label),
    click: (label: string) => {
      handler("onClick", label)({});
      draw();
    },
    submit: () => {
      handler("onSubmit", null)({ preventDefault: () => undefined });
      draw();
    },
  };
}
