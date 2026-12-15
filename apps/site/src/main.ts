import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { SplitText } from "gsap/SplitText";
import Lenis from "lenis";

gsap.registerPlugin(ScrollTrigger, SplitText);
ScrollTrigger.config({ ignoreMobileResize: true });
gsap.defaults({ ease: "expo.out", duration: 0.9 });

const all = (selector: string) => gsap.utils.toArray<HTMLElement>(selector);
const on = (trigger: string | Element, start = "top 80%") => ({ trigger, start, once: true });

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
      gsap.from(".hero-side > *, .title > p", { y: 22, autoAlpha: 0, duration: 0.7, stagger: 0.08, delay: 0.35 });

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

function home(pinned: boolean, wide: boolean) {
  gsap.from(".hero img", { scale: 1.12, transformOrigin: "75% 80%", duration: 1.8 });
  if (wide)
    gsap.to(".hero picture", {
      yPercent: 14,
      ease: "none",
      scrollTrigger: { trigger: ".hero", start: "top top", end: "bottom top", scrub: true },
    });

  if (pinned) traceBack();
  else {
    for (const item of all(".axis .suspect, .axis .suspect ~ li"))
      gsap.fromTo(
        item,
        { "--drawn": 0 },
        {
          "--drawn": 1,
          ease: "none",
          scrollTrigger: { trigger: item, start: "top 70%", end: "bottom 70%", scrub: true },
        },
      );
    for (const item of all(".told li"))
      gsap.from(item, { x: 36, autoAlpha: 0, duration: 0.8, scrollTrigger: on(item, "top 88%") });
  }

  gsap.from(".reads figure", {
    clipPath: "inset(0 100% 0 0)",
    duration: 1.3,
    scrollTrigger: on(".reads", "top 65%"),
  });
  gsap.fromTo(
    ".reads img",
    { scale: 1.18 },
    {
      scale: 1,
      ease: "none",
      scrollTrigger: { trigger: ".reads", start: "top bottom", end: "bottom bottom", scrub: true },
    },
  );
  heading("#reads-title");
  // The row being read is at full strength, the ones waiting are not.
  for (const row of all(".reads dl > div"))
    gsap.from(row, {
      opacity: 0.65,
      x: wide ? 48 : 0,
      ease: "none",
      scrollTrigger: { trigger: row, start: "top 92%", end: "top 62%", scrub: true },
    });

  heading("#report-title");
  for (const sheet of all(".sheet > div")) {
    gsap.from(sheet, {
      clipPath: "inset(0 0 100% 0)",
      duration: 1.5,
      ease: "expo.inOut",
      scrollTrigger: on(sheet, "top 78%"),
    });
  }
  if (wide)
    gsap.fromTo(
      ".sheet.two",
      { y: 90 },
      {
        y: -50,
        ease: "none",
        scrollTrigger: { trigger: ".sheet.two", start: "top bottom", end: "bottom top", scrub: true },
      },
    );
  gsap.from(".tested", { y: 30, autoAlpha: 0, scrollTrigger: on(".tested", "top 88%") });

  heading("#acts-title");
  for (const row of all(".acts li")) {
    gsap
      .timeline({ scrollTrigger: on(row, "top 90%") })
      .fromTo(row, { "--pull": 0 }, { "--pull": 1, duration: 1.1 })
      .from(row.children, { xPercent: -8, autoAlpha: 0, stagger: 0.08 }, 0.1);
  }

  // Waiting words stay dark enough to read, and the paragraph is still one sentence to a screen reader.
  SplitText.create(".early p", {
    type: "words",
    tag: "span",
    aria: "none",
    autoSplit: true,
    onSplit: (self) =>
      gsap.from(self.words, {
        opacity: 0.62,
        stagger: 0.1,
        ease: "none",
        scrollTrigger: { trigger: ".early", start: "top 60%", end: "bottom 75%", scrub: true },
      }),
  });

  gsap.from(".close img", {
    scale: 1.35,
    transformOrigin: "70% 45%",
    ease: "none",
    scrollTrigger: { trigger: ".close", start: "top bottom", end: "top top", scrub: true },
  });
  heading(".close h2");
}

/** The set piece: scrolling forward pulls the cord back in time, from the ticket to the change. */
function traceBack() {
  const stage = document.querySelector<HTMLElement>(".stage");
  if (!stage) return;
  stage.classList.add("told-live");
  const told = all(".told li");
  const at = (key: string) => `.axis [data-e="${key}"]`;
  const reach = (column: number) => `inset(0% 12.5% 0% ${column * 12.5}%)`;

  gsap.set(told.slice(1), { autoAlpha: 0 });
  gsap.set([at("t0"), at("s1"), at("s2"), at("126"), at("101"), at("106"), at("102")], { opacity: 0 });
  gsap.set(".axis-box .cord", { clipPath: "inset(0% 12.5% 0% 87.5%)" });

  const tl = gsap.timeline({
    defaults: { duration: 1, ease: "power2.inOut" },
    scrollTrigger: {
      trigger: stage,
      start: "top top",
      end: () => `+=${innerHeight * 3.2}`,
      pin: true,
      pinType: "transform",
      scrub: 0.6,
      invalidateOnRefresh: true,
    },
  });
  const say = (index: number) => {
    tl.to(told[index - 1] ?? [], { autoAlpha: 0, yPercent: -25, duration: 0.45, ease: "power2.in" }, `s${index}`);
    tl.fromTo(
      told[index] ?? [],
      { autoAlpha: 0, yPercent: 30 },
      { autoAlpha: 1, yPercent: 0, duration: 0.6, ease: "power2.out" },
      `s${index}+=0.45`,
    );
  };

  tl.addLabel("s1", 0.6);
  say(1);
  tl.to(".axis-box .cord", { clipPath: reach(5) }, "s1")
    .to([at("s2"), at("s1")], { opacity: 1, stagger: 0.3, duration: 0.5 }, "s1+=0.3")
    .addLabel("s2", "+=0.7");
  say(2);
  tl.to(".axis-box .cord", { clipPath: reach(4) }, "s2")
    .to(at("t0"), { opacity: 1, duration: 0.5 }, "s2+=0.5")
    .addLabel("s3", "+=0.7");
  say(3);
  tl.to([at("106"), at("102"), at("101"), at("126")], { opacity: 1, stagger: 0.2, duration: 0.5 }, "s3").addLabel(
    "s4",
    "+=0.8",
  );
  say(4);
  tl.to(".axis-box .cord", { clipPath: reach(2), duration: 1.2, ease: "expo.inOut" }, "s4")
    .to([at("126"), at("101")], { opacity: 0.35 }, "s4")
    .to(at("106"), { opacity: 0 }, "s4")
    .to(at("102"), { scale: 1.5, transformOrigin: "7px 50%", duration: 0.9, ease: "power3.out" }, "s4+=0.8")
    .to({}, { duration: 0.9 });
}

function heading(selector: string) {
  SplitText.create(selector, {
    type: "lines",
    mask: "lines",
    linesClass: "cut",
    autoSplit: true,
    onSplit: (self) =>
      gsap.from(self.lines, { yPercent: 125, duration: 1.05, stagger: 0.1, scrollTrigger: on(selector, "top 85%") }),
  });
}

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
