// =========================
//  CONSTANTS & STATE
// =========================

const DAYS = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];

// If you later want to switch modes dynamically, change this back to `let`.
const secondsMode = "highFreq"; // "smooth" | "tick1" | "tick2" | "highFreq"
window.DackdelSound?.setMode(secondsMode);

let rafId = null;
let secondsAngle = 0;
let lastHourDeg = null;
let lastMinuteDeg = null;
let lastSecondsAngle = null;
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
  return 50 / Math.pow((1 + Math.sqrt(5)) / 2, power);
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

// Outer ring, inner ring and dotted circle, as one SVG.
// Units are cqi (dial radius = 50). Sizes step down from the radius by powers
// of the golden ratio, the same ladder the hands use in style.css.
function buildDialMarkings() {
  const step = goldenStep;

  const secondHand = step(0.25);             // 44.33, its length
  const ringOuter  = secondHand + secondHand / 50 * step(5); // 48.33, one arrowhead further out
  const innerRing  = step(0.75);             // 34.85, outside the date and city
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

  let major = "", minor = "", fine = "", innerMajor = "", innerMinor = "";
  for (let i = 0; i < 300; i++) {
    const deg = i * 1.2; // five steps per minute
    if (i % 25 === 0) {
      major      += line(deg, ringOuter, ringOuter - longTick);
      innerMajor += line(deg, innerRing, innerRing - mediumTick);
    } else if (i % 5 === 0) {
      minor      += line(deg, ringOuter, ringOuter - mediumTick);
      innerMinor += line(deg, innerRing, innerRing - shortTick);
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
    "circle": circle(ringOuter) + circle(innerRing),
    "fine": fine,
    "minor": minor,
    "major": major,
    "inner-minor": innerMinor,
    "inner-major": innerMajor,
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
    startClock();
  }
}

function clockFrame() {
  rafId = null;
  if (document.hidden) return;

  updateClock(false);
  rafId = requestAnimationFrame(clockFrame);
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

  // Date: only set once
  if (dateDisplay && !dateDisplay.textContent) {
    dateDisplay.textContent = `${DAYS[now.getDay()]} ${now.getDate()}`;
  }

  // Timezone: only set once
  if (timezoneDisplay && !timezoneDisplay.hasAttribute("data-initialized")) {
    const tzName = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const city   = tzName.split("/").pop().replace(/_/g, " ");
    timezoneDisplay.textContent = city;
    fitCityName();
    // Measure again once Inter has loaded; the fallback font is a different width.
    document.fonts?.load("500 16px Inter").then(fitCityName, () => {});
    timezoneDisplay.setAttribute("data-initialized", "true");
  }
}

// Shrink a wide city name so its lower corners clear the inner ring's ticks.
function fitCityName() {
  const maxWidth  = 20; // cqi
  const faceWidth = clockFace.getBoundingClientRect().width;
  if (!faceWidth) return;

  timezoneDisplay.style.removeProperty("--fit");
  const text = document.createRange();
  text.selectNodeContents(timezoneDisplay);
  const width = (text.getBoundingClientRect().width / faceWidth) * 100;
  if (width > maxWidth) {
    timezoneDisplay.style.setProperty("--fit", maxWidth / width);
  }
}

// =========================
//  DARK MODE
// =========================
function initDarkMode() {
  const toggle = document.getElementById("dark-mode-toggle");
  const saved  = localStorage.getItem("theme");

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
  localStorage.setItem("theme", theme);
}
