import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { SplitText } from "gsap/SplitText";
import { all, heading, on } from "./motion";

/*
  Motion thesis: time tells this story. Clocks move as you read, evidence lands like a notification on a phone,
  and the cord is pulled back from the ticket to the change. Everything below moves content that is already in place.
*/
export function home(pinned: boolean, wide: boolean) {
  page();
  why();
  hunt(wide);
  turn();
  if (pinned) traceBack();
  else traceStacked();
  answer(wide);
  reads(wide);
  acts();
  morning();
  honest();
  close();
}

const clockText = (minutes: number) => {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
const minutesOf = (text: string) => {
  const [h = 0, m = 0] = text.split(":").map(Number);
  return h * 60 + m;
};

/** 02:14: the clock lands first, then the headline, and the ticket arrives on the phone. */
function page() {
  gsap.from(".page img", { scale: 1.1, transformOrigin: "80% 80%", duration: 1.9 });
  gsap.from(".page .clock-face", { yPercent: 40, autoAlpha: 0, duration: 1.1 });
  gsap.from(".page-side > *", { y: 22, autoAlpha: 0, duration: 0.7, stagger: 0.08, delay: 0.45 });
  gsap
    .timeline({ delay: 1.05 })
    .from(".ping", { y: -26, scale: 0.94, autoAlpha: 0, duration: 0.55, ease: "back.out(1.6)" })
    .to(".ping", { x: 3, duration: 0.07, repeat: 5, yoyo: true, ease: "none" }, "+=0.1")
    .to(".ping", { x: 0, duration: 0.07 });
  gsap.to(".page picture", {
    yPercent: 12,
    ease: "none",
    scrollTrigger: { trigger: ".page", start: "top top", end: "bottom top", scrub: true },
  });
}

/** The statement reads itself as you scroll, word by word. */
function why() {
  SplitText.create(".why-text", {
    type: "words",
    tag: "span",
    aria: "none",
    autoSplit: true,
    onSplit: (self) =>
      gsap.from(self.words, {
        opacity: 0.22,
        stagger: 0.1,
        ease: "none",
        scrollTrigger: { trigger: ".why", start: "top 70%", end: "bottom 70%", scrub: true },
      }),
  });
}

/** The hunt: the clock runs as each tab opens, and nothing gets resolved. */
function hunt(wide: boolean) {
  const face = document.querySelector<HTMLElement>("[data-clock]");
  const steps = all(".hunt-steps > li");
  let shown = face?.textContent ?? "02:16";
  const show = (time: string) => {
    if (!face || time === shown) return;
    const counter = { m: minutesOf(shown) };
    shown = time;
    gsap.to(counter, {
      m: minutesOf(time),
      duration: 0.6,
      ease: "power2.out",
      overwrite: true,
      onUpdate: () => {
        face.textContent = clockText(counter.m);
      },
    });
  };
  steps.forEach((step, index) => {
    const time = step.dataset.time ?? "02:16";
    const previous = steps[index - 1]?.dataset.time ?? "02:16";
    ScrollTrigger.create({
      trigger: step,
      start: wide ? "top 55%" : "top 75%",
      onEnter: () => show(time),
      onLeaveBack: () => show(previous),
    });
    gsap.from(step.querySelector(".say"), {
      y: 30,
      autoAlpha: 0,
      duration: 0.8,
      scrollTrigger: { trigger: step, start: wide ? "top 60%" : "top 85%", toggleActions: "play none none reverse" },
    });
    const prop = step.querySelector(".prop");
    if (prop)
      gsap.from(prop, {
        y: -40,
        rotate: index % 2 ? 7 : -7,
        scale: 0.94,
        autoAlpha: 0,
        duration: 0.7,
        ease: "back.out(1.4)",
        delay: 0.2,
        scrollTrigger: { trigger: step, start: wide ? "top 50%" : "top 75%", toggleActions: "play none none reverse" },
      });
  });
  // The longer it goes on, the darker the desk.
  gsap.fromTo(
    ".hunt-photo img",
    { scale: 1.12, opacity: 0.55 },
    {
      scale: 1,
      opacity: 0.28,
      ease: "none",
      scrollTrigger: { trigger: ".hunt", start: "top top", end: "bottom bottom", scrub: true },
    },
  );
  heading("#hunt-title");
}

/** Same night, same ticket: the clock runs back from 03:40 to 02:14 as you scroll. */
function turn() {
  const face = document.querySelector<HTMLElement>("[data-rewind]");
  if (face) {
    const counter = { m: minutesOf("03:40") };
    face.textContent = "03:40";
    gsap.to(counter, {
      m: minutesOf("02:14"),
      ease: "power1.inOut",
      onUpdate: () => {
        face.textContent = clockText(counter.m);
      },
      scrollTrigger: { trigger: ".turn", start: "top 75%", end: "center 55%", scrub: 0.4 },
    });
  }
  heading("#turn-title");
  gsap.from(".turn-text", { x: -30, autoAlpha: 0, duration: 0.9, scrollTrigger: on(".turn", "top 45%") });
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

/** Without the pin, the cord draws down the list as each row scrolls past. */
function traceStacked() {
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
  heading("#trace-title");
}

/** The report opens like a sheet pulled up, the key sentence is marked, then the removed lines appear one by one. */
function answer(wide: boolean) {
  heading("#answer-title");
  gsap.from(".answer header p", { y: 20, autoAlpha: 0, scrollTrigger: on(".answer header", "top 75%") });
  gsap.from(".shot-frame", {
    clipPath: "inset(0 0 100% 0)",
    duration: 1.5,
    ease: "expo.inOut",
    scrollTrigger: on(".shot", "top 78%"),
  });
  gsap.fromTo(
    ".verdict mark",
    { "--mark": "0%" },
    { "--mark": "100%", duration: 1.1, ease: "power2.inOut", scrollTrigger: on(".verdict", "top 80%") },
  );
  gsap.from(".diff code > span", {
    x: -14,
    autoAlpha: 0,
    duration: 0.45,
    stagger: 0.06,
    ease: "power2.out",
    scrollTrigger: on(".diff", "top 78%"),
  });
  for (const reason of all(".because li"))
    gsap.from(reason, {
      x: wide ? 40 : 0,
      y: wide ? 0 : 20,
      autoAlpha: 0,
      duration: 0.8,
      scrollTrigger: on(reason, "top 90%"),
    });
}

function reads(wide: boolean) {
  gsap.from(".reads figure", { clipPath: "inset(0 100% 0 0)", duration: 1.3, scrollTrigger: on(".reads", "top 65%") });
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
  gsap.from(".reads-lead", { y: 18, autoAlpha: 0, scrollTrigger: on(".reads-lead", "top 85%") });
  // The row being read is at full strength, the ones waiting are not.
  for (const row of all(".reads dl > div"))
    gsap.from(row, {
      opacity: 0.6,
      x: wide ? 48 : 0,
      ease: "none",
      scrollTrigger: { trigger: row, start: "top 92%", end: "top 62%", scrub: true },
    });
}

function acts() {
  heading("#acts-title");
  for (const row of all(".acts li")) {
    gsap
      .timeline({ scrollTrigger: on(row, "top 90%") })
      .fromTo(row, { "--pull": 0 }, { "--pull": 1, duration: 1.1 })
      .from(row.children, { xPercent: -8, autoAlpha: 0, stagger: 0.08 }, 0.1);
  }
}

/** Morning: the light comes up, and the clock runs from 07:00 to 07:30 as the page settles. */
function morning() {
  gsap.fromTo(
    ".morning-photo img",
    { scale: 1.2, filter: "brightness(0.55)" },
    {
      scale: 1,
      filter: "brightness(1)",
      ease: "none",
      scrollTrigger: { trigger: ".morning", start: "top bottom", end: "center center", scrub: true },
    },
  );
  const face = document.querySelector<HTMLElement>(".morning-clock .clock-face");
  if (face) {
    const counter = { m: minutesOf("07:00") };
    gsap.to(counter, {
      m: minutesOf("07:30"),
      duration: 1.6,
      ease: "power3.out",
      onUpdate: () => {
        face.textContent = clockText(counter.m);
      },
      scrollTrigger: on(".morning", "top 40%"),
    });
  }
  heading("#morning-title");
  gsap.from(".morning-copy p:not(.morning-clock)", {
    y: 24,
    autoAlpha: 0,
    duration: 0.9,
    stagger: 0.18,
    scrollTrigger: on(".morning-copy", "top 50%"),
  });
}

function honest() {
  heading("#honest-title");
  for (const paragraph of all(".honest p"))
    gsap.from(paragraph, {
      clipPath: "inset(0 100% 0 0)",
      duration: 1.1,
      ease: "expo.inOut",
      scrollTrigger: on(paragraph, "top 88%"),
    });
}

function close() {
  gsap.from(".close img", {
    scale: 1.35,
    transformOrigin: "70% 45%",
    ease: "none",
    scrollTrigger: { trigger: ".close", start: "top bottom", end: "top top", scrub: true },
  });
  heading(".close h2");
  gsap.from(".close p, .close .button", { y: 20, autoAlpha: 0, stagger: 0.1, scrollTrigger: on(".close", "top 40%") });
}
