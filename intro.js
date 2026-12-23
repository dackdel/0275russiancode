// =========================
//  INTRO
//  On the first visit the second hand draws the clock: it makes one turn, and
//  whatever it passes appears behind it. Then the minute hand makes a turn, then
//  the hour hand. Once the clock is complete, a wisp runs along the edges of the
//  numbers, one after another, the way the clock turns.
//
//  Later visits only swing the hands to the time. Press and hold the clock to see
//  the intro again.
//
//  The clock runs underneath all the time. The intro only adds to it, with the
//  CSS `rotate` and `scale` properties on top of the hands' own transforms, so
//  the hands are on the live time when it ends.
// =========================

(function () {
  "use strict";

  // Every moment is a power of the golden ratio, in ms:
  // -3: 236, -2: 382, -1: 618, 0: 1000, 1: 1618, 2: 2618
  const at = (power) => 1000 * PHI ** power;

  // The hands come one after another, each with a whole turn.
  const SECOND_START = at(-2);
  const SECOND_END   = SECOND_START + at(0); // 1382
  const MINUTE_END   = SECOND_END + at(-1);  // 2000
  const INTRO_END    = MINUTE_END + at(-1);  // 2618, the hour hand is in place
  const TEXT_START   = INTRO_END - MELD_TIME; // 1000
  const NUMBER_TIME  = at(-1);
  const NUMBER_TINT  = PHI ** -4; // 0.146, share of orange in a number the second hand passes
  const WISP_TIME    = at(4.5) / 12; // 727 per number, 8.7 seconds for the lap
  const HOLD_TIME    = at(0);
  const STORAGE_KEY  = "intro";

  const root = document.documentElement;
  let frame = null;

  // Speeds up until 38.2% of the way, then slows down for the rest.
  function goldenEase(p) {
    const peak = PHI ** -2;
    return p < peak
      ? peak * (p / peak) ** PHI
      : 1 - (1 - peak) * ((1 - p) / (1 - peak)) ** PHI;
  }

  const during = (ms, from, to) => goldenEase(clamp01((ms - from) / (to - from)));
  const lerp   = (a, b, t) => a + (b - a) * t;

  const wantsLessMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  function run(duration, draw, finish) {
    let start = null;
    const step = (now) => {
      start ??= now;
      if (now - start >= duration) {
        frame = null;
        finish();
        return;
      }
      draw(now - start);
      frame = requestAnimationFrame(step);
    };
    draw(0);
    frame = requestAnimationFrame(step);
  }

  // A hand grows where it belongs and makes one turn, back to the live time.
  function sweep(parts, ms, from, to) {
    const turn = during(ms, from, to);
    for (const { style } of parts) {
      style.scale  = during(ms, from, lerp(from, to, PHI ** -3));
      style.rotate = `${360 * (1 - turn)}deg`;
    }
    return turn;
  }

  // The part of the dial from one angle to another, clockwise.
  function wedge(from, degrees) {
    const points = ["50% 50%"];
    const steps = Math.max(Math.ceil(degrees / 30), 1);
    for (let i = 0; i <= steps; i++) {
      const a = ((from + (degrees * i) / steps) * Math.PI) / 180;
      points.push(`${50 + 60 * Math.sin(a)}% ${50 - 60 * Math.cos(a)}%`);
    }
    return `polygon(${points.join(", ")})`;
  }

  function playIntro() {
    stopWisp();
    const cap         = clockFace.querySelector(".clock-center-dot");
    const marks       = clockFace.querySelector(".dial-markings");
    const secondParts = [secondHandContainer, secondHandShadow];

    const numbers = [...hourMarksContainer.querySelectorAll(".clock-number")].map((el, i) => ({
      el,
      angle: i * 30,
      weight: Number(getComputedStyle(el).fontWeight),
      start: null,
    }));

    const lines    = [clockFace.querySelector(".logo-subtext"), dateDisplay, timezoneDisplay];
    const melds    = lines.map((line) => createMeld(line, measureLetters(line)));
    const fontSize = parseFloat(getComputedStyle(dateDisplay).fontSize);

    let sweepFrom = null; // where the second hand was when it set off

    // A number grows from a hairline, with a hint of orange, and stops at its own
    // weight. It never gets bolder than that.
    function drawNumber(number, ms) {
      const t = number.start == null ? 0 : clamp01((ms - number.start) / NUMBER_TIME);
      setWeight(number.el, lerp(100, number.weight, goldenEase(t)));
      number.el.style.opacity    = clamp01(t / PHI ** -3);
      number.el.style.color      =
        `color-mix(in srgb, var(--second-hand-color) ${100 * NUMBER_TINT * (1 - goldenEase(t))}%, var(--number-ink))`;
    }

    function draw(ms) {
      // An orange ball grows, and shrinks to the dot in the middle of the cap.
      cap.style.scale = during(ms, 0, at(-2));
      cap.style.setProperty("--dot-scale", lerp(PHI ** 1.5, 1, during(ms, at(-3), at(-1))));

      // The dial grows out from under it.
      root.classList.toggle("drawing-dial", ms < at(-1));
      clockFace.style.clipPath = ms < at(-1) ? `circle(${50 * during(ms, 0, at(-1))}%)` : "";

      // One hand after another.
      const turn = sweep(secondParts, ms, SECOND_START, SECOND_END);
      sweep([minuteHand], ms, SECOND_END, MINUTE_END);
      sweep([hourHand], ms, MINUTE_END, INTRO_END);

      // The second hand draws the dial.
      if (sweepFrom == null && ms >= SECOND_START) sweepFrom = secondsAngle;

      let swept = 0;
      if (sweepFrom != null) {
        // The clock itself also moves on, by 6 degrees per second.
        swept = Math.min(360 * turn + (6 * (ms - SECOND_START)) / 1000, 360);
        for (const number of numbers) {
          const distance = (((sweepFrom - number.angle) % 360) + 360) % 360;
          if (number.start == null && swept >= distance - 4) number.start = ms;
        }
      }
      marks.style.clipPath = wedge((sweepFrom ?? 0) - swept, swept);
      numbers.forEach((number) => drawNumber(number, ms));

      // The name, date and city appear like a date change does.
      const textTime = clamp01((ms - TEXT_START) / MELD_TIME);
      melds.forEach((meld) => meld.draw(textTime));
      setMelt(textTime, fontSize);

      handAngles.open = 0;
      root.classList.toggle("drawing-buttons", ms < INTRO_END - at(-2));
    }

    function finish() {
      const drawn = [clockFace, cap, marks, hourHand, minuteHand, ...secondParts, ...numbers.map(({ el }) => el)];
      for (const { style } of drawn) {
        for (const property of ["scale", "rotate", "clip-path", "opacity", "color", "font-weight", "--dot-scale"]) {
          style.removeProperty(property);
        }
      }
      melds.forEach((meld) => meld.remove());
      setMelt(0, fontSize);
      root.classList.remove("drawing", "drawing-dial", "drawing-buttons");
      // The rain comes into the hands now that all of them are in place.
      run(
        at(-3),
        (ms) => { handAngles.open = ms / at(-3); },
        () => {
          handAngles.open = 1;
          runWisp();
        }
      );
    }

    root.classList.remove("intro");
    root.classList.add("drawing", "drawing-dial", "drawing-buttons");
    run(INTRO_END, draw, finish);
  }

  // ----- Part two -----
  // The edge of a number is moved by the font alone: it swells to a heavier weight
  // and thins out to a hairline. The number is cut into slices that do this one
  // after another, so the change runs through it like a wave.
  const SLICES = 24;
  let wisp = null; // the slices of the number it is at

  function stopWisp() {
    if (!wisp) return;
    wisp.parentElement.classList.remove("melding");
    wisp.remove();
    wisp = null;
    handAngles.wisp = null;
  }

  // `angle` is the number's place on the dial, in degrees clockwise from 12.
  function sliceNumber(el, angle) {
    const stage = document.createElement("div");
    stage.className = "number-slices";
    stage.setAttribute("aria-hidden", "true");

    // The slices follow each other counterclockwise around the dial.
    const x = -Math.cos((angle * Math.PI) / 180);
    const y = -Math.sin((angle * Math.PI) / 180);
    const fontSize = parseFloat(getComputedStyle(el).fontSize);
    const reach = (Math.abs(x) * el.offsetWidth) / fontSize / 2 + Math.abs(y) * 0.37; // em
    const point = (along, across) =>
      `calc(50% + ${x * along - y * across}em) calc(50% + ${y * along + x * across}em)`;

    const text = el.textContent;
    for (let i = 0; i < SLICES; i++) {
      const from = i === 0 ? -2 : lerp(-reach, reach, i / SLICES);
      const to   = i === SLICES - 1 ? 2 : lerp(-reach, reach, (i + 1) / SLICES);
      const slice = document.createElement("span");
      slice.textContent = text;
      slice.style.clipPath =
        `polygon(${point(from, -2)}, ${point(to, -2)}, ${point(to, 2)}, ${point(from, 2)})`;
      stage.appendChild(slice);
    }
    return stage;
  }

  // Heaviest at 23.6% of the time, thinnest at 61.8%, and back at rest at the end.
  function wispWeight(rest, t) {
    const smooth = (p) => p * p * (3 - 2 * p);
    const heavy  = Math.min(rest * PHI, 900); // the font stops there
    const thin   = rest * PHI ** -2;
    const peak   = PHI ** -3;
    const low    = PHI ** -1;
    if (t < peak) return lerp(rest, heavy, smooth(t / peak));
    if (t < low) return lerp(heavy, thin, smooth((t - peak) / (low - peak)));
    return lerp(thin, rest, smooth((t - low) / (1 - low)));
  }

  async function runWisp() {
    const numbers = [...hourMarksContainer.querySelectorAll(".clock-number")];
    // They stand clockwise on the dial as 12, 11, 10; the wisp goes 12, 1, 2.
    for (let i = 0; i < 12; i++) {
      const place = (12 - i) % 12;
      const el    = numbers[place];
      const rest  = Number(getComputedStyle(el).fontWeight);
      const stage = sliceNumber(el, place * 30);
      el.classList.add("melding");
      el.appendChild(stage);
      wisp = stage;
      const start = performance.now();
      // The rain stays out of this number, it would fill its usual shape.
      handAngles.wisp = { angle: place * 30, start, time: WISP_TIME };

      const slices = [...stage.children];
      await new Promise((resolve) => {
        const step = (now) => {
          const time = (now - start) / WISP_TIME;
          if (wisp !== stage || time >= 1) {
            resolve();
            return;
          }
          slices.forEach((slice, n) => {
            const delay = (PHI ** -2 * n) / (SLICES - 1);
            setWeight(slice, wispWeight(rest, clamp01((time - delay) / PHI ** -1)));
          });
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      if (wisp !== stage) return; // the intro was started again
      stopWisp();
    }
  }

  // Later visits: the clock is there at once. The hour and minute hand start ahead
  // by golden parts of a circle and, running counterclockwise, fall into place.
  function swingHands() {
    run(
      at(-1),
      (ms) => {
        const ahead = 360 * (1 - during(ms, 0, at(-1)));
        hourHand.style.rotate   = `${ahead * PHI ** -4}deg`; // 53
        minuteHand.style.rotate = `${ahead * PHI ** -3}deg`; // 85
      },
      () => {
        hourHand.style.removeProperty("rotate");
        minuteHand.style.removeProperty("rotate");
      }
    );
  }

  async function firstVisit() {
    // The numbers need their font, but don't wait for it forever.
    await Promise.race([
      document.fonts.load("500 16px Inter").catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, at(0))),
    ]);
    // A tab opened in the background waits until someone is looking.
    if (document.hidden) {
      await new Promise((resolve) => {
        document.addEventListener("visibilitychange", resolve, { once: true });
      });
    }
    try {
      localStorage.setItem(STORAGE_KEY, "seen");
    } catch (e) { /* storage is full: it plays again next time */ }
    playIntro();
  }

  function replayOnHold() {
    let timer = null;
    let touch = false;
    const cancel = () => {
      clearTimeout(timer);
      timer = null;
    };
    clockFace.addEventListener("pointerdown", (event) => {
      cancel();
      touch = event.pointerType === "touch";
      // Ctrl-click opens the menu on a Mac.
      if (event.button !== 0 || event.ctrlKey || !event.isPrimary) return;
      timer = setTimeout(() => {
        timer = null;
        const busy = frame != null || dateDisplay.classList.contains("melding");
        if (!busy && !wantsLessMotion()) playIntro();
      }, HOLD_TIME);
    });
    for (const type of ["pointerup", "pointercancel", "pointerleave"]) {
      clockFace.addEventListener(type, cancel);
    }
    // Touchscreens open a menu during or after a long press.
    clockFace.addEventListener("contextmenu", (event) => {
      if (touch) event.preventDefault();
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    if (!clockFace) return;
    replayOnHold();

    if (wantsLessMotion()) root.classList.remove("intro");
    else if (root.classList.contains("intro")) firstVisit();
    else swingHands();
  });
})();
