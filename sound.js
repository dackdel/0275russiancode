// =========================
//  CHIMES
//  A soft bell every five minutes and a low one on the hour, made from pure sine
//  tones. No samples.
//
//  Pitches, volumes and times are powers of the golden ratio. Pitches are steps
//  up or down from 1000 Hz. A bell is three tones, each two steps above the last,
//  which is wide enough to stay clean: tones packed closer together sound like
//  metal. A tone that is higher by some steps rings shorter by as many, so the
//  lowest one is left at the end. It has a quiet twin that is slightly sharp. The
//  two drift in and out of step, which makes the bell swell slowly.
// =========================

(function () {
  "use strict";

  const PHI = (1 + Math.sqrt(5)) / 2; // script.js has it too, but loads later

  // pitch: steps from 1000 Hz. ring: seconds until the bell is gone.
  const FIVE_MINUTES = { pitch: -2, ring: PHI ** 3, level: PHI ** -4.5 }; // 382 Hz, 4.2 s
  const HOUR         = { pitch: -5, ring: PHI ** 5, level: PHI ** -0.5 }; // 90 Hz, 11.1 s

  // The tones of a bell: steps above its pitch, how loud, and how many Hz sharp.
  const TONES = [
    [0, 1, 0],
    [0, PHI ** -3, PHI ** -1], // the twin, 0.618 Hz sharp: one swell in 1.618 s
    [2, PHI ** -2, 0],
    [4, PHI ** -5, 0],
  ];

  const SWELL        = PHI;         // vibrations until a tone is at its loudest
  const GONE         = PHI ** -19;  // 79 dB down
  const STRENGTH     = PHI ** -6;   // 0.056, how much one strike differs from the next
  const VOLUME       = PHI ** -2;   // 0.382, leaves room for bells that overlap
  const PREVIEW_GAP  = PHI ** -0.5; // s, 0.786 between the two bells
  const PREVIEW_REST = 1000 * PHI;  // ms before a click plays them again

  let ctx = null;
  let master = null;
  let armed = false;
  let timer = null;
  let scheduledMark = null;
  let suppressUntil = 0;

  function openMaster() {
    master = ctx.createGain();
    master.gain.value = VOLUME;
    master.connect(ctx.destination);
  }

  function ensure() {
    if (!ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return false;
      ctx = new AudioCtx({ latencyHint: "interactive" });
      openMaster();
    }
    if (ctx.state !== "running") ctx.resume(); // "interrupted" on iPhones, after a call
    return ctx.state !== "closed";
  }

  function strike(t, { pitch, ring, level }) {
    const force = level * (1 + (Math.random() * 2 - 1) * STRENGTH);
    for (const [steps, share, sharp] of TONES) {
      const freq = 1000 * PHI ** (pitch + steps) + sharp;
      const top  = t + SWELL / freq;
      const end  = top + ring * PHI ** -steps;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(force * share, top);
      gain.gain.exponentialRampToValueAtTime(force * share * GONE, end);
      gain.connect(master);

      const osc = ctx.createOscillator();
      osc.frequency.value = freq;
      osc.connect(gain);
      osc.start(t);
      osc.stop(end);
      osc.onended = () => gain.disconnect();
    }
  }

  function playPreview() {
    if (!ctx || Date.now() < suppressUntil) return;
    const t = ctx.currentTime + 0.05;
    strike(t, FIVE_MINUTES);
    strike(t + PREVIEW_GAP, HOUR);
    suppressUntil = Date.now() + PREVIEW_REST;
    scheduledMark = null;
  }

  function fiveMinuteMark(now) {
    const date = new Date(now);
    const minutes = date.getMinutes();
    const into = date.getSeconds() * 1000 + date.getMilliseconds();
    const remainder = minutes % 5;
    const add = remainder === 0 && into <= 80 ? 0 : (5 - remainder) % 5 || 5;
    const mark = new Date(date.getTime());
    mark.setSeconds(0, 0);
    mark.setMinutes(minutes + add);
    return mark.getTime();
  }

  function scheduleAhead() {
    if (!ctx || ctx.state !== "running") return;

    const now = Date.now();
    if (now < suppressUntil) {
      scheduledMark = null;
      return;
    }

    const mark = fiveMinuteMark(now);
    if (scheduledMark === mark || mark - now > 200) return;

    const date = new Date(mark);
    const delay = Math.max(0.005, (mark - now) / 1000);
    const t = ctx.currentTime + delay;
    strike(t, date.getMinutes() === 0 ? HOUR : FIVE_MINUTES);
    scheduledMark = mark;
  }

  function start() {
    if (timer != null || !armed) return;
    const loop = () => {
      timer = null;
      if (!armed || document.hidden) return;
      scheduleAhead();
      timer = setTimeout(loop, 40);
    };
    timer = setTimeout(loop, 40);
  }

  function stop() {
    if (timer != null) {
      clearTimeout(timer);
      timer = null;
    }
    scheduledMark = null;
    // Fade out what is still ringing. On a master of its own, so that it doesn't
    // come back with the next bell.
    if (!ctx) return;
    master.gain.setTargetAtTime(0, ctx.currentTime, PHI ** -5); // 0.09 s
    openMaster();
  }

  function onPointerDown(event) {
    if (!ensure()) return;
    const target = event.target;
    const onFace = target instanceof Element && target.closest(".glass-clock-face");
    if (!armed) {
      armed = true;
      playPreview();
      start();
      return;
    }
    // Bells for a clock that stands still would pile up and all sound at once.
    if (onFace && ctx.state === "running") playPreview();
  }

  document.addEventListener("pointerdown", onPointerDown, true);
  // A touch only gives permission to play sound once it ends in a click.
  document.addEventListener("click", () => { if (ctx) ensure(); }, true);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop();
    else if (armed) start();
  });
})();
