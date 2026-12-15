import gsap from "gsap";
import { SplitText } from "gsap/SplitText";

export const all = (selector: string) => gsap.utils.toArray<HTMLElement>(selector);
export const on = (trigger: string | Element, start = "top 80%") => ({ trigger, start, once: true });

/** A heading rises line by line from behind its own baseline. */
export function heading(selector: string) {
  SplitText.create(selector, {
    type: "lines",
    mask: "lines",
    linesClass: "cut",
    autoSplit: true,
    onSplit: (self) =>
      gsap.from(self.lines, { yPercent: 125, duration: 1.05, stagger: 0.1, scrollTrigger: on(selector, "top 85%") }),
  });
}
