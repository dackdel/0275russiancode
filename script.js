// =========================
//  CONSTANTS & STATE
// =========================

const DAYS = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
const PHI = (1 + Math.sqrt(5)) / 2; // the golden ratio, 1.618

// If you later want to switch modes dynamically, change this back to `let`.
const secondsMode = "highFreq"; // "smooth" | "tick1" | "tick2" | "highFreq"

// Where the hands are, for shader.js, which lets the rain show through them. The
// angle is the time, in degrees. intro.js adds a turn to it and a size below 1.
const handPoses = (window.DackdelHands = {
  hour:   { angle: 0, turn: 0, size: 1 },
  minute: { angle: 0, turn: 0, size: 1 },
  second: { angle: 0, turn: 0, size: 1 },
});

let rafId = null;
let onClockFrame = null; // intro.js moves the hands here, before shader.js draws the rain
let secondsAngle = 0;
let lastHourDeg = null;
let lastMinuteDeg = null;
let lastSecondsAngle = null;
let lastDateText = null;
let transitionsCleared = false;

// DOM references (filled on DOMContentLoaded)
let hourMarksContainer;
let accentMarksContainer;
let sweepRotator;
let clockFace;
let hourHand;
let minuteHand;
let secondHandContainer;
let secondHandShadow;
let dateDisplay;
let timezoneDisplay;

// =========================
//  INIT
// =========================
document.addEventListener("DOMContentLoaded", () => {
  hourMarksContainer   = document.getElementById("clock-hour-marks");
  accentMarksContainer = document.getElementById("clock-hour-marks-accent");
  sweepRotator         = document.getElementById("sweep-rotator");
  clockFace            = document.querySelector(".glass-clock-face");
  hourHand             = document.getElementById("hour-hand");
  minuteHand           = document.getElementById("minute-hand");
  secondHandContainer  = document.getElementById("second-hand-container");
  secondHandShadow     = document.getElementById("second-hand-shadow");
  dateDisplay          = document.getElementById("clock-date");
  timezoneDisplay      = document.getElementById("clock-timezone");

  initDarkMode();
  buildDialMarks();
  startClock();

  document.addEventListener("visibilitychange", handleVisibilityChange);

  // iOS Safari only applies :active styles on tap when a touch listener
  // is registered on the element (otherwise it treats it as non-interactive).
  if (clockFace) {
    clockFace.addEventListener("touchstart", () => {}, { passive: true });
  }
});

// =========================
//  CLOCK FACE / GLASS
// =========================
// The dial radius (50) divided by a power of the golden ratio.
function goldenStep(power) {
  return 50 / Math.pow(PHI, power);
}

function buildDialMarks() {
  if (!hourMarksContainer) return;

  // Positions are percentages of the clock face, so the dial scales with it
  // (no resize handling needed). The numbers sit where the minute hand ends.
  const radius = goldenStep(0.5); // 39.31

  hourMarksContainer.appendChild(buildDialMarkings());

  for (let hourIndex = 0; hourIndex < 12; hourIndex++) {
    const numberEl = document.createElement("div");
    numberEl.className = "clock-number";

    const angleRad = (hourIndex * 30 * Math.PI) / 180;

    numberEl.style.left = `${50 + Math.sin(angleRad) * radius}%`;
    numberEl.style.top  = `${50 - Math.cos(angleRad) * radius}%`;

    // Numbers counterclockwise: 12, 11, ..., 1
    numberEl.textContent = hourIndex === 0 ? "12" : (12 - hourIndex).toString();

    hourMarksContainer.appendChild(numberEl);

    if (accentMarksContainer) {
      accentMarksContainer.appendChild(numberEl.cloneNode(true));
    }
  }
}

// Outer ring and dotted circle, as one SVG.
// Units are cqi (dial radius = 50). Sizes step down from the radius by powers
// of the golden ratio, the same ladder the hands use in style.css.
function buildDialMarkings() {
  const step = goldenStep;

  const secondHand = step(0.25);             // 44.33, its length
  const ringOuter  = secondHand + secondHand / 50 * step(5); // 48.33, one arrowhead further out
  const dotCircle  = step(1.5);              // 24.29, path of the hour hand's tip
  const longTick   = step(5.5);              // 3.54
  const mediumTick = step(6.5);              // 2.19
  const shortTick  = step(8.5);              // 0.84

  const point = (deg, r) => {
    const a = (deg * Math.PI) / 180;
    return `${(Math.sin(a) * r).toFixed(3)} ${(-Math.cos(a) * r).toFixed(3)}`;
  };
  const line   = (deg, from, to) => `M${point(deg, from)}L${point(deg, to)}`;
  const circle = (r) => `M0 ${-r}A${r} ${r} 0 1 1 0 ${r}A${r} ${r} 0 1 1 0 ${-r}`;

  let major = "", minor = "", fine = "";
  for (let i = 0; i < 300; i++) {
    const deg = i * 1.2; // five steps per minute
    if (i % 25 === 0) {
      major += line(deg, ringOuter, ringOuter - longTick);
    } else if (i % 5 === 0) {
      minor += line(deg, ringOuter, ringOuter - mediumTick);
    } else {
      fine += line(deg, ringOuter, ringOuter - shortTick);
    }
  }

  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("class", "dial-markings");
  svg.setAttribute("viewBox", "-50 -50 100 100");
  svg.setAttribute("aria-hidden", "true");

  const shapes = {
    "circle": circle(ringOuter),
    "fine": fine,
    "minor": minor,
    "major": major,
    "dots": circle(dotCircle),
  };
  for (const [name, d] of Object.entries(shapes)) {
    const path = document.createElementNS(svgNS, "path");
    path.setAttribute("class", `mark-${name}`);
    path.setAttribute("d", d);
    if (name === "dots") path.setAttribute("pathLength", "120");
    svg.appendChild(path);
  }
  return svg;
}

// =========================
//  CLOCK LOGIC (shared RAF)
// =========================
function startClock() {
  if (!hourHand || !minuteHand || !secondHandContainer) return;
  if (rafId != null) return;

  ensureTransitionsOff();
  // Snap immediately so resume-from-hidden doesn't wait a frame.
  updateClock(true);
  rafId = requestAnimationFrame(clockFrame);
}

function stopClock() {
  if (rafId != null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

function handleVisibilityChange() {
  if (document.hidden) {
    stopClock();
  } else {
    // Force a write on resume even if angles match cached values.
    lastHourDeg = null;
    lastMinuteDeg = null;
    lastSecondsAngle = null;
    // A tab that loaded in the background still has a frame waiting. Drop it, so
    // the time and date are written now, before the intro draws them.
    stopClock();
    startClock();
  }
}

function clockFrame(now) {
  rafId = null;
  if (document.hidden) return;

  rafId = requestAnimationFrame(clockFrame);
  updateClock(false);
  onClockFrame?.(now);
}

function ensureTransitionsOff() {
  if (transitionsCleared) return;
  if (secondHandContainer) secondHandContainer.style.transition = "none";
  if (secondHandShadow) secondHandShadow.style.transition = "none";
  transitionsCleared = true;
}

function ticksPerSecondForMode() {
  switch (secondsMode) {
    case "tick1":    return 1;
    case "tick2":    return 2;
    case "highFreq": return 10;
    case "smooth":
    default:         return 0; // continuous
  }
}

function computeSecondsAngle(seconds, milliseconds) {
  const ticksPerSecond = ticksPerSecondForMode();

  if (ticksPerSecond === 0) {
    // Smooth: 6° per second + fractional ms
    return -(seconds * 6 + (milliseconds / 1000) * 6);
  }

  const intervalMs           = 1000 / ticksPerSecond;
  const timeInMs             = seconds * 1000 + milliseconds;
  const tickIndex            = Math.floor(timeInMs / intervalMs);
  const totalTicksInRotation = ticksPerSecond * 60;
  const currentTick          = tickIndex % totalTicksInRotation;

  return -(currentTick * (360 / totalTicksInRotation));
}

function updateSweepMask() {
  if (!sweepRotator || !accentMarksContainer) return;
  sweepRotator.style.transform         = `rotate(${secondsAngle}deg)`;
  accentMarksContainer.style.transform = `rotate(${-secondsAngle}deg)`;
}

function updateClock(force) {
  const now          = new Date();
  const hours        = now.getHours() % 12;
  const minutes      = now.getMinutes();
  const seconds      = now.getSeconds();
  const milliseconds = now.getMilliseconds();

  const hoursDegrees = -(
    hours * 30 +
    (minutes / 60) * 30 +
    (seconds / 3600) * 30
  );
  const minutesDegrees = -(
    minutes * 6 +
    (seconds / 60) * 6
  );

  secondsAngle = computeSecondsAngle(seconds, milliseconds);

  handPoses.hour.angle   = hoursDegrees;
  handPoses.minute.angle = minutesDegrees;
  handPoses.second.angle = secondsAngle;

  if (force || hoursDegrees !== lastHourDeg) {
    hourHand.style.transform = `rotate(${hoursDegrees}deg)`;
    lastHourDeg = hoursDegrees;
  }

  if (force || minutesDegrees !== lastMinuteDeg) {
    minuteHand.style.transform = `rotate(${minutesDegrees}deg)`;
    lastMinuteDeg = minutesDegrees;
  }

  if (force || secondsAngle !== lastSecondsAngle) {
    secondHandContainer.style.transform = `rotate(${secondsAngle}deg)`;

    if (secondHandShadow) {
      secondHandShadow.style.transform = `rotate(${secondsAngle - 0.5}deg)`;
    }

    updateSweepMask();
    lastSecondsAngle = secondsAngle;
  }

  // Date: only written when the day changes. It waits while the intro draws it,
  // and doesn't melt while the clock is still hidden before the intro.
  const dateText = `${DAYS[now.getDay()]} ${now.getDate()}`;
  const { classList } = document.documentElement;
  if (dateDisplay && dateText !== lastDateText && !classList.contains("drawing")) {
    if (lastDateText && !classList.contains("intro")) meldDate(lastDateText, dateText);
    else dateDisplay.textContent = dateText;
    lastDateText = dateText;
  }

  // Timezone: only set once
  if (timezoneDisplay && !timezoneDisplay.hasAttribute("data-initialized")) {
    const tzName = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const city   = tzName.split("/").pop().replace(/_/g, " ");
    timezoneDisplay.textContent = city;
    timezoneDisplay.setAttribute("data-initialized", "true");
  }
}

// =========================
//  DATE CHANGE
// =========================
// A wave of weight runs through the date, left to right like the second hand
// passing below. Each letter swells on Inter's weight axis until its edges run
// into its neighbors, and slims down again as the new letter.
//
// Every number is a power of the golden ratio, like the dial's sizes.
const MELD_TIME     = 1000 * PHI;       // ms; each letter takes 1000 of them
const MELD_WAVE     = PHI ** -2;        // 0.382, share of the time before the last letter starts
const MELD_PEAK     = PHI ** -2;        // 0.382, a letter swells faster than it slims down
const MELD_TURN     = [PHI ** -3, PHI ** -1]; // 0.236 to 0.618, old letter becomes new
// How much heavier a letter gets at the top of the wave, by its weight at rest
const MELD_SWELL    = { 400: PHI ** 1.5, 500: PHI }; // to 823 (date), 809 (city, name)
const MELD_BLUR     = PHI ** -6;        // 0.056em
const MELD_CONTRAST = PHI ** 6;         // 17.9, sharpens as much as the blur softens
const MELD_EDGE     = PHI ** -2;        // 0.382, how solid a spot must be to count as letter

const clamp01 = (n) => Math.min(Math.max(n, 0), 1);

// Every new weight makes the browser shape a letter again, which is most of the
// work in these animations. In steps of 10, about a tenth of a pixel, letters can
// share those shapes. The weights they have at rest are all such steps.
function setWeight({ style }, weight) {
  const step = String(Math.round(weight / 10) * 10);
  if (style.fontWeight !== step) style.fontWeight = step;
}

let meldFrame = null;
let dateMeld = null;

function meldDate(oldText, newText) {
  cancelAnimationFrame(meldFrame);
  dateMeld?.remove();
  const from = measureDate(oldText);
  const to   = measureDate(newText); // leaves the new date in place
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  dateMeld = createMeld(dateDisplay, to, from);
  let start = null;

  const draw = (now) => {
    start ??= now;
    const time = Math.min((now - start) / MELD_TIME, 1);
    dateMeld.draw(time);
    if (time < 1) meldFrame = requestAnimationFrame(draw);
    else dateMeld.remove();
  };
  meldFrame = requestAnimationFrame(draw);
}

// Puts a date like "Thu 24" on the dial and returns its five letters. A one-digit
// date gets an empty letter in the middle of its digit, so 9 can split into 10
// and 31 can close up to 1.
function measureDate(text) {
  dateDisplay.textContent = text;
  const letters = measureLetters(dateDisplay);
  if (letters.length < 5) {
    const digit = letters[3];
    letters.splice(3, 0, { char: "", left: digit.left + digit.width / 2 });
  }
  return letters;
}

// ----- Melting letters, shared with intro.js -----

// The letters of a line of text, with their left edge and width in em.
function measureLetters(line) {
  const style    = getComputedStyle(line);
  const fontSize = parseFloat(style.fontSize);
  const box      = line.getBoundingClientRect();
  const scale    = box.width / parseFloat(style.width); // the clock shrinks while pressed
  const range    = document.createRange();

  return [...line.textContent].map((char, i) => {
    range.setStart(line.firstChild, i);
    range.setEnd(line.firstChild, i + 1);
    const rect = range.getBoundingClientRect();
    const em   = (px) => px / scale / fontSize;
    return { char, left: em(rect.left - box.left), width: em(rect.width) };
  }).filter(({ char }) => char !== " ");
}

// Lays the letters of a line on top of it, ready to melt. They come out of the
// letters in `from`, or out of nothing in the intro. Each line has a filter of its
// own, so lines can melt at different times.
let meldCount = 0;

function createMeld(line, to, from) {
  const template = document.getElementById("meld");
  const filter   = template.cloneNode(true);
  filter.id = `meld-${++meldCount}`;
  template.after(filter);

  const stage = document.createElement("div");
  stage.className = "meld-letters";
  stage.style.filter = `url(#${filter.id})`;
  stage.setAttribute("aria-hidden", "true");
  const addLetter = (char) => {
    const el = document.createElement("span");
    el.textContent = char;
    stage.appendChild(el);
    return el;
  };
  const letters = to.map(({ char }, i) => ({
    pair: [addLetter(from ? from[i].char : ""), addLetter(char)],
  }));
  line.appendChild(stage);
  line.classList.add("melding");

  // The middle of each letter before and after, in em. The letters are measured
  // on their own here, because kerning tightens pairs like AT in the line.
  const middle = (el, left) => {
    const style = getComputedStyle(el);
    return left + parseFloat(style.width) / parseFloat(style.fontSize) / 2;
  };
  letters.forEach((letter, i) => {
    letter.x1 = middle(letter.pair[1], to[i].left);
    letter.x0 = from ? middle(letter.pair[0], from[i].left) : letter.x1;
  });

  // Each letter follows sooner than the last: the gaps shrink by the ratio.
  const delays = letters.map((_, i) => 1 - PHI ** -i);
  const lastDelay = delays[delays.length - 1] || 1;
  const weight   = Number(getComputedStyle(line).fontWeight);
  const heaviest = weight * MELD_SWELL[weight];
  const fontSize = parseFloat(getComputedStyle(line).fontSize);

  return {
    // time runs from 0 to 1
    draw(time) {
      setMelt(filter, time, fontSize);
      letters.forEach(({ pair, x0, x1 }, i) => {
        const delay = (delays[i] / lastDelay) * MELD_WAVE;
        const t     = clamp01((time - delay) / (1 - MELD_WAVE));
        const phase = t < MELD_PEAK ? t / MELD_PEAK / 2 : 1 - (1 - t) / (1 - MELD_PEAK) / 2;
        const swell = Math.sin(Math.PI * phase) ** PHI;
        const turn  = clamp01((t - MELD_TURN[0]) / (MELD_TURN[1] - MELD_TURN[0]));
        const mix   = turn * turn * (3 - 2 * turn);
        pair.forEach((el, isNew) => {
          el.style.left       = `${x0 + (x1 - x0) * mix}em`;
          setWeight(el, weight + (heaviest - weight) * swell);
          el.style.opacity    = isNew ? mix : 1 - mix;
        });
      });
    },
    remove() {
      filter.remove();
      stage.remove();
      line.classList.remove("melding");
    },
  };
}

// Joins the edges of melting letters: blur, then raise the contrast of the alpha
// so they are sharp again. At time 0 and 1 it leaves the letters as they are.
function setMelt(filter, time, fontSize) {
  const melt     = Math.min(PHI * Math.sin(Math.PI * time), 1);
  const contrast = 1 + (MELD_CONTRAST - 1) * melt;
  const middle   = 0.5 + (MELD_EDGE - 0.5) * melt;
  const [blur, edge] = filter.children;
  blur.setAttribute("stdDeviation", MELD_BLUR * fontSize * melt);
  edge.setAttribute(
    "values",
    `1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 ${contrast} ${0.5 - contrast * middle}`
  );
}

// =========================
//  DARK MODE
// =========================
function initDarkMode() {
  const toggle = document.getElementById("dark-mode-toggle");
  let saved = null;
  try {
    saved = localStorage.getItem("theme");
  } catch (e) { /* storage is blocked: start in light mode */ }

  if (saved === "dark") {
    document.body.classList.add("dark-mode");
  }

  if (toggle) {
    toggle.addEventListener("click", handleDarkModeToggle);
  }
}

function handleDarkModeToggle() {
  document.body.classList.toggle("dark-mode");
  const theme = document.body.classList.contains("dark-mode") ? "dark" : "light";
  try {
    localStorage.setItem("theme", theme);
  } catch (e) { /* storage is blocked: not remembered */ }
}
