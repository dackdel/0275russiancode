// =========================
//  INTRO
//  On the first visit the second hand draws the clock: it makes one turn, and
//  whatever it passes appears behind it. Then the minute hand makes a turn, then
//  the hour hand. After that the city, the date and the name melt into place. Once
//  the clock is complete, a wisp runs along the edges of the numbers, one after
//  another, the way the clock turns.
//
//  Later visits only swing the hands to the time. Press and hold the clock to see
//  the intro again.
//
//  TIMELINE says when everything happens, and playIntro() draws all of it.
//
//  The clock runs underneath all the time. The intro only adds to it, with the
//  CSS `rotate` and `scale` properties on top of the hands' own transforms, so
//  the hands are on the live time when it ends.
// =========================

(function () {
  "use strict";

  // Every length but the wisp's is a power of the golden ratio, in ms:
  // -3: 236, -2: 382, -1: 618, 0: 1000, 1: 1618, 2: 2618, 3: 4236
  const at = (power) => 1000 * PHI ** power;

  // The hands come one after another, each with a whole turn. Each turn is shorter
  // than the one before by the ratio: 1618, 1000, 618.
  const SECOND = at(0);           // the dial is open
  const MINUTE = SECOND + at(1);  // at(2)
  const HOUR   = MINUTE + at(0);
  const LANDED = HOUR + at(-1);   // at(3), the hour hand is in place

  // Then the lines of text. The first letter of a line shows up together with the
  // last letter of the line before, while that one is still slimming down.
  const CITY  = LANDED;
  const DATE  = CITY + at(-1);
  const NAME  = DATE + at(-1);
  const DRAWN = NAME + MELD_TIME; // the clock is complete

  // From when to when, in ms since the start
  const TIMELINE = {
    cap:     [0, at(-1)],                //    0 to   618, an orange ball grows
    dial:    [0, at(0)],                 //    0 to  1000, the dial grows out from under it,
                                         //    then style.css fades in its shadow until 1382
    dot:     [at(-2), at(0)],            //  382 to  1000, the ball shrinks to the dot in the cap
    second:  [SECOND, MINUTE],           // 1000 to  2618, the second hand draws marks and numbers
    minute:  [MINUTE, HOUR],             // 2618 to  3618
    hour:    [HOUR, LANDED],             // 3618 to  4236
    buttons: [LANDED - at(-2), LANDED],  // 3854 to  4236, style.css fades them in
    city:    [CITY, CITY + MELD_TIME],   // 4236 to  5854, the lines of text melt into place
    date:    [DATE, DATE + MELD_TIME],   // 4854 to  6472
    name:    [NAME, DRAWN],              // 5472 to  7090
    wisp:    [DRAWN, DRAWN * PHI],       // 7090 to 11472, one lap, 365 per number. The clock
                                         //    is complete at 61.8% of the whole
  };

  const NUMBER_TIME = at(-1);    // a number takes this long to appear
  const NUMBER_TINT = PHI ** -4; // 0.146, share of orange in a number the second hand passes
  const SWING_TIME  = at(-1);
  const HOLD_TIME   = at(0);
  const SLICES      = 24;        // the wisp cuts a number into these
  const STORAGE_KEY = "intro";

  const root = document.documentElement;
  const lerp = (a, b, t) => a + (b - a) * t;
  const wantsLessMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Speeds up until 38.2% of the way, then slows down for the rest.
  function goldenEase(p) {
    const peak = PHI ** -2;
    return p < peak
      ? peak * (p / peak) ** PHI
      : 1 - (1 - peak) * ((1 - p) / (1 - peak)) ** PHI;
  }

  // Calls draw(ms) every frame, right after the clock has moved. There is one
  // animation at a time: a new one takes the place of the one before.
  function play(duration, draw) {
    let start = null;
    onClockFrame = (now) => {
      start ??= now;
      const ms = Math.min(now - start, duration);
      if (ms === duration) onClockFrame = null;
      draw(ms);
    };
    draw(0);
  }

  // Turns a hand away from the time, in degrees, and sizes it, from 0 to 1.
  function poseHand(name, turn = 0, size = 1) {
    const elements = {
      second: [secondHandContainer, secondHandShadow],
      minute: [minuteHand],
      hour:   [hourHand],
    }[name];
    Object.assign(handPoses[name], { turn, size });
    for (const { style } of elements) {
      style.rotate = turn ? `${turn}deg` : "";
      style.scale  = size < 1 ? size : "";
    }
  }

  function playIntro() {
    moveWisp(null);
    root.classList.remove("intro");
    root.classList.add("drawing", "drawing-dial", "drawing-numbers", "drawing-buttons");

    const cap   = clockFace.querySelector(".clock-center-dot");
    const marks = clockFace.querySelector(".dial-markings");
    const hands = ["second", "minute", "hour"];
    const numbers = [...hourMarksContainer.querySelectorAll(".clock-number")].map((el, i) => ({
      el,
      angle: i * 30,
      weight: Number(getComputedStyle(el).fontWeight),
      start: null, // when the second hand passes it
    }));
    const melds = Object.entries({
      city: timezoneDisplay,
      date: dateDisplay,
      name: clockFace.querySelector(".logo-subtext"),
    }).map(([part, line]) => ({ part, meld: createMeld(line, measureLetters(line)) }));
    let sweepFrom = null; // where the second hand was when it set off

    play(TIMELINE.wisp[1], (ms) => {
      // How far along a part of the timeline is, from 0 to 1
      const linear = (part) => {
        const [from, to] = TIMELINE[part];
        return clamp01((ms - from) / (to - from));
      };
      const eased = (part) => goldenEase(linear(part));

      if (ms >= DRAWN) {
        if (root.classList.contains("drawing")) cleanUp();
        const lap = 12 * linear("wisp");
        // The numbers stand clockwise as 12, 11, 10; the wisp goes 12, 1, 2.
        moveWisp(lap > 0 && lap < 12 ? (12 - Math.floor(lap)) % 12 : null);
        drawWisp(lap % 1);
        return;
      }

      cap.style.scale = eased("cap");
      cap.style.setProperty("--dot-scale", lerp(PHI ** 1.5, 1, eased("dot")));

      const dialGrows = linear("dial") < 1;
      root.classList.toggle("drawing-dial", dialGrows);
      clockFace.style.clipPath = dialGrows ? `circle(${50 * eased("dial")}%)` : "";

      // A hand grows where it belongs and makes one turn, back to the live time.
      for (const hand of hands) {
        poseHand(hand, 360 * (1 - eased(hand)), goldenEase(clamp01(linear(hand) / PHI ** -3)));
      }

      // The marks and numbers appear where the second hand has been. The clock
      // itself also moves on, by 6 degrees per second.
      if (ms >= SECOND) sweepFrom ??= secondsAngle;
      const swept = sweepFrom == null
        ? 0
        : Math.min(360 * eased("second") + (6 * (ms - SECOND)) / 1000, 360);
      marks.style.clipPath = wedge((sweepFrom ?? 0) - swept, swept);

      // A number grows from a hairline, with a hint of orange, and stops at its own
      // weight. It never gets bolder than that.
      for (const number of numbers) {
        if (sweepFrom != null) {
          const distance = (((sweepFrom - number.angle) % 360) + 360) % 360;
          if (swept >= distance - 4) number.start ??= ms;
        }
        const t    = number.start == null ? 0 : clamp01((ms - number.start) / NUMBER_TIME);
        const tint = 100 * NUMBER_TINT * (1 - goldenEase(t));
        setWeight(number.el, lerp(100, number.weight, goldenEase(t)));
        number.el.style.opacity = goldenEase(clamp01(t / PHI ** -3));
        number.el.style.color   =
          `color-mix(in srgb, var(--second-hand-color) ${tint}%, var(--number-ink))`;
      }

      // The lines of text appear like a date change does.
      for (const { part, meld } of melds) {
        if (linear(part) < 1) meld.draw(linear(part));
        else meld.remove();
      }

      root.classList.toggle("drawing-numbers", ms < LANDED);
      root.classList.toggle("drawing-buttons", linear("buttons") === 0);
    });

    // The clock is complete: nothing of the drawing stays behind.
    function cleanUp() {
      hands.forEach((hand) => poseHand(hand));
      const drawn = [clockFace, cap, marks, ...numbers.map(({ el }) => el)];
      for (const { style } of drawn) {
        for (const property of ["scale", "clip-path", "opacity", "color", "font-weight", "--dot-scale"]) {
          style.removeProperty(property);
        }
      }
      melds.forEach(({ meld }) => meld.remove());
      root.classList.remove("drawing", "drawing-dial", "drawing-numbers", "drawing-buttons");
    }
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

  // ----- The wisp -----
  // The edge of a number is moved by the font alone: it swells to a heavier weight
  // and thins out to a hairline. The number is cut into slices that do this one
  // after another, so the change runs through it like a wave.
  let wisp = null; // the number it is at: { place, el, rest, stage }

  // `place` counts the numbers clockwise from 12. null takes the wisp away.
  function moveWisp(place) {
    if (wisp?.place === place) return;
    if (wisp) {
      wisp.stage.remove();
      wisp.el.classList.remove("melding");
      wisp = null;
    }
    if (place == null) return;
    const el    = hourMarksContainer.querySelectorAll(".clock-number")[place];
    const rest  = Number(getComputedStyle(el).fontWeight);
    const stage = sliceNumber(el, place * 30);
    el.classList.add("melding");
    el.appendChild(stage);
    wisp = { place, el, rest, stage };
  }

  // t runs from 0 to 1 for each number. The last slice starts at 38.2% of it.
  function drawWisp(t) {
    if (!wisp) return;
    [...wisp.stage.children].forEach((slice, i) => {
      const delay = (PHI ** -2 * i) / (SLICES - 1);
      setWeight(slice, wispWeight(wisp.rest, clamp01((t - delay) / PHI ** -1)));
    });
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

  // ----- When it plays -----

  // Later visits: the clock is there at once. The hour and minute hand start behind
  // the time by golden parts of a circle and, running counterclockwise, catch up.
  function swingHands() {
    play(SWING_TIME, (ms) => {
      const behind = 360 * (1 - goldenEase(ms / SWING_TIME));
      poseHand("hour", behind * PHI ** -4);   // from 53
      poseHand("minute", behind * PHI ** -3); // from 85
    });
  }

  async function firstVisit() {
    // The numbers need their font, but don't wait for it forever.
    await Promise.race([
      document.fonts.load("500 16px Inter").catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, at(0))),
    ]);
    // The page was so slow that style.css shows the clock already. Don't wipe it: the
    // intro plays on the next visit.
    if (getComputedStyle(clockFace).visibility === "visible") {
      root.classList.remove("intro");
      return;
    }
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
    const cancel = () => clearTimeout(timer);
    clockFace.addEventListener("pointerdown", (event) => {
      cancel();
      touch = event.pointerType === "touch";
      // Ctrl-click opens the menu on a Mac.
      if (event.button !== 0 || event.ctrlKey || !event.isPrimary) return;
      timer = setTimeout(() => {
        // The date also melts at midnight.
        const busy = root.classList.contains("drawing") || dateDisplay.classList.contains("melding");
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
