import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { SplitText } from "gsap/SplitText";
import Lenis from "lenis";
import { home } from "./home";
import { all, heading, on } from "./motion";

gsap.registerPlugin(ScrollTrigger, SplitText);
ScrollTrigger.config({ ignoreMobileResize: true });
gsap.defaults({ ease: "expo.out", duration: 0.9 });

/** Everything is readable without this file. Each block below moves something that is already in place. */
gsap
  .matchMedia()
  .add(
    { motion: "(prefers-reduced-motion: no-preference)", wide: "(min-width: 800px)", tall: "(min-height: 620px)" },
    (context) => {
      const { motion, wide, tall } = context.conditions as { motion: boolean; wide: boolean; tall: boolean };
      if (!motion) return;

      const lenis = new Lenis({ lerp: 0.11, anchors: true, autoRaf: false });
      const tick = (time: number) => lenis.raf(time * 1000);
      lenis.on("scroll", ScrollTrigger.update);
      gsap.ticker.add(tick);
      gsap.ticker.lagSmoothing(0);

      gsap.from("h1 .line > span", { yPercent: 125, duration: 1.05, stagger: 0.09 });
      gsap.from(".title > p", { y: 22, autoAlpha: 0, duration: 0.7, stagger: 0.08, delay: 0.35 });

      if (document.querySelector(".home")) home(wide && tall, wide);
      else inner();

      gsap.from(".foot .cord", {
        scaleX: 0,
        ease: "none",
        scrollTrigger: { trigger: ".foot", start: "top bottom", end: "bottom bottom", scrub: true },
      });

      return () => {
        gsap.ticker.remove(tick);
        lenis.destroy();
        document.querySelector(".stage")?.classList.remove("told-live");
      };
    },
  );

function inner() {
  for (const step of all(".steps li")) {
    gsap.fromTo(
      step,
      { "--drawn": 0 },
      {
        "--drawn": 1,
        ease: "none",
        scrollTrigger: { trigger: step, start: "top 70%", end: "bottom 70%", scrub: true },
      },
    );
    gsap.from(step.children, { x: 40, autoAlpha: 0, stagger: 0.08, scrollTrigger: on(step) });
  }
  if (document.querySelector(".answers"))
    gsap.from(".answers details", {
      clipPath: "inset(0 100% 0 0)",
      stagger: 0.07,
      duration: 1,
      scrollTrigger: on(".answers", "top 90%"),
    });
  for (const part of all(".policy section"))
    gsap.fromTo(part, { "--pull": 0 }, { "--pull": 1, duration: 1.2, scrollTrigger: on(part, "top 92%") });
  for (const title of all(".policy h2"))
    gsap.from(title, { yPercent: 60, autoAlpha: 0, scrollTrigger: on(title, "top 92%") });
  for (const track of all(".track")) {
    gsap.from(track.querySelector("h2"), { yPercent: 50, autoAlpha: 0, scrollTrigger: on(track, "top 85%") });
    gsap.from(track.querySelectorAll("p"), {
      y: 16,
      autoAlpha: 0,
      stagger: 0.08,
      delay: 0.1,
      scrollTrigger: on(track, "top 85%"),
    });
  }
  if (document.querySelector(".after h2")) heading(".after h2");
}

/** The settings page lives at a fixed address on every site, so a site name is all a judge needs to reach it. */
const SETTINGS_PATH =
  "/jira/settings/apps/configure/8665af71-3b7f-4e57-b751-6521e50059ec/72691424-c966-484a-8870-4a9d5439ec05/static/traceline-settings/72691424-c966-484a-8870-4a9d5439ec05";

for (const form of document.querySelectorAll<HTMLFormElement>("form[data-settings-link]")) {
  const input = form.querySelector("input");
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!input) return;
    const site = input.value
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/\.atlassian\.net.*$/, "")
      .replace(/\/.*$/, "");
    if (!/^[a-z0-9][a-z0-9-]*$/.test(site)) {
      input.setCustomValidity("Type the part before .atlassian.net, for example your-company.");
      input.reportValidity();
      return;
    }
    window.open(`https://${site}.atlassian.net${SETTINGS_PATH}`, "_blank", "noopener");
  });
  input?.addEventListener("input", () => input.setCustomValidity(""));
}
