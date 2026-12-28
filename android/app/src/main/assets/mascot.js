/* Milo is drawn on a pixel grid. All poses share the same colors and joints. */
(() => {
  "use strict";

  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let motionEnabled = true;
  const controllers = [];
  const blocked = () => !motionEnabled || motion.matches;
  const actions = [
    { name: "walk", duration: 1760 },
    { name: "turn", duration: 1080 },
    { name: "jump", duration: 980 },
    { name: "play", duration: 1620 },
  ];
  const width = 58, height = 40, floor = 34;
  const fur = "#e98b46", light = "#ffad63", shade = "#ba5a34";
  const stripe = "#9f462c", cream = "#ffe2ae", ink = "#422b27";
  const round = Math.round;

  function artist(canvas) {
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    const block = (color, x, y, w, h) => {
      ctx.fillStyle = color;
      ctx.fillRect(round(x), round(y), w, h);
    };

    // Rasterize each joint on the same grid as the body.
    function limb(color, x, y, tipX, tipY, size, paint) {
      const dx = tipX - x, dy = tipY - y;
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy))));
      for (let i = 0; i <= steps; i++) {
        const part = i / steps;
        paint(color, x + dx * part, y + dy * part, size, size);
      }
    }

    function tail(time, x, y, paint) {
      const twitch = Math.sin(time / 410);
      const tip = [x - 11 + 2 * twitch, y - 11 - twitch];
      limb(shade, x, y, x - 6, y - 1, 4, paint);
      limb(fur, x - 6, y - 1, x - 10, y - 4, 4, paint);
      limb(fur, x - 10, y - 4, tip[0], tip[1], 4, paint);
      paint(stripe, x - 9, y - 6, 4, 2);
      paint(stripe, tip[0], tip[1], 4, 3);
      paint(light, tip[0] + 1, tip[1], 2, 1);
    }

    function face(time, turn, rear, blink, paint) {
      paint(shade, -8, -24, 4, 8);
      paint(fur, -7, -25, 3, 7);
      paint(light, -6, -23, 2, 4);
      paint(shade, 5, -24, 4, 8);
      paint(fur, 6, -25, 2, 7);
      paint(light, 6, -23, 2, 4);
      paint(shade, -9, -19, 19, 10);
      paint(fur, -8, -20, 17, 10);
      paint(light, -6, -20, 13, 3);
      paint(fur, -6, -11, 13, 3);
      paint(stripe, -1, -20, 2, 4);
      paint(stripe, -7, -18, 3, 1);
      paint(stripe, 5, -18, 3, 1);

      if (!rear) {
        paint(cream, -5, -13, 11, 3);
        paint(cream, -3, -10, 7, 2);
        const shift = turn + (Math.sin(time / 850) > .7 ? 1 : 0);
        paint(ink, -5 + shift, -16, 2, blink ? 1 : 3);
        paint(ink, 4 + shift, -16, 2, blink ? 1 : 3);
        if (!blink) paint(cream, 4 + shift, -16, 1, 1);
        paint(ink, 0, -13, 2, 1);
        paint(shade, -9, -13, 4, 1);
        paint(shade, 7, -13, 3, 1);
      }
    }

    function seated(time, rear) {
      const paint = (color, x, y, w, h) => block(color, width / 2 + x, floor + y, w, h);
      const blink = time % 3800 > 3600;
      tail(time, -5, -4, paint);
      paint(shade, -6, -12, 14, 11);
      paint(fur, -5, -11, 12, 8);
      paint(rear ? fur : cream, -3, -10, 8, 7);
      paint(stripe, -6, -6, 3, 1);
      paint(stripe, 6, -6, 2, 1);
      paint(shade, -7, -4, 6, 4);
      paint(shade, 3, -4, 6, 4);
      paint(light, -6, -2, 5, 2);
      paint(light, 3, -2, 5, 2);
      face(time, 0, rear, blink, paint);
    }

    function profile(time, { x = 0, lift = 0, facing = 1, step = null,
      crouch = 0, reach = 0, tucked = 0 } = {}) {
      const paint = (color, atX, y, w, h) => {
        const start = facing === 1 ? atX : -atX - w;
        block(color, width / 2 + x + start, floor - lift + y, w, h);
      };
      const legs = [
        { hip: 5, offset: Math.PI, color: shade },
        { hip: -8, offset: 0, color: shade },
        { hip: -10, offset: Math.PI, color: fur },
        { hip: 7, offset: 0, color: light },
      ];
      function drawLeg(leg) {
        const angle = (step ?? 0) + leg.offset;
        const swing = step === null ? 0 : Math.sin(angle) * 3;
        const offGround = step === null ? 0 : Math.max(0, Math.cos(angle)) * 2.5;
        const pawX = leg.hip + swing + (leg.hip > 0 ? reach : 0) - tucked;
        const pawY = -2 - offGround - tucked - (leg.hip > 0 ? reach / 2 : 0);
        const jointY = -8 + crouch;
        const bendX = (leg.hip + pawX) / 2 + (leg.hip < 0 ? 2 : -1);
        limb(leg.color, leg.hip, jointY, bendX, (jointY + pawY) / 2, 3, paint);
        limb(leg.color, bendX, (jointY + pawY) / 2, pawX, pawY, 3, paint);
        paint(leg.color === shade ? shade : cream, pawX, pawY, 4, 2);
      }

      tail(time, -10, -9 + crouch, paint);
      legs.slice(0, 2).forEach(drawLeg);
      paint(shade, -11, -12 + crouch, 21, 8);
      paint(fur, -10, -13 + crouch, 19, 8);
      paint(light, -9, -13 + crouch, 16, 2);
      for (const x of [-8, -3, 2]) paint(stripe, x, -13 + crouch, 2, 3);
      legs.slice(2).forEach(drawLeg);

      const head = -18 + crouch + (step === null ? 0 : round(Math.sin(step) * .7));
      paint(shade, 4, head - 5, 4, 6);
      paint(fur, 9, head - 5, 3, 5);
      paint(light, 5, head - 4, 2, 3);
      paint(shade, 4, head - 1, 11, 9);
      paint(fur, 3, head, 11, 7);
      paint(light, 4, head, 9, 2);
      paint(stripe, 6, head, 2, 3);
      paint(cream, 10, head + 4, 6, 3);
      paint(ink, 10, head + 2, 2, 2);
      paint(ink, 15, head + 4, 1, 1);
    }

    return function draw(time, action, progress) {
      ctx.clearRect(0, 0, width, height);
      block("rgba(35, 18, 12, .22)", 15, floor, 28, 2);
      if (action === "walk") {
        const goingBack = progress >= .5;
        const trip = goingBack ? (1 - progress) * 2 : progress * 2;
        profile(time, { x: trip * 10 - 5, facing: goingBack ? -1 : 1, step: progress * Math.PI * 12 });
      } else if (action === "turn") {
        const quarter = Math.min(4, Math.floor(progress * 5));
        if (quarter === 1 || quarter === 3) profile(time, { facing: quarter === 1 ? 1 : -1 });
        else seated(time, quarter === 2);
      } else if (action === "jump") {
        const airborne = Math.max(0, Math.min(1, (progress - .17) / .64));
        const arc = 4 * airborne * (1 - airborne);
        const crouch = progress < .17 ? 2 : progress > .81 && progress < .92 ? 2 : 0;
        profile(time, { x: -5 + airborne * 11, lift: arc * 9, tucked: arc * 3, reach: arc * 2, crouch });
      } else if (action === "play") {
        const pounce = Math.max(0, Math.sin(progress * Math.PI * 2 - Math.PI / 2));
        profile(time, { x: -4 + progress * 4, lift: pounce * 3, crouch: 2, reach: pounce * 5 });
        block("#ba675a", 44 + progress * 5, floor - 4 - pounce * 3, 3, 4);
        block("#ffd0a5", 45 + progress * 5, floor - 4 - pounce * 3, 2, 1);
      } else {
        seated(time, false);
      }
    };
  }

  function create(placement) {
    const kitten = document.createElement("button");
    kitten.type = "button";
    kitten.className = "milo-kitten milo-kitten-" + placement;
    kitten.setAttribute("aria-label", "Jugar con Milo");
    const drawing = document.createElement("canvas");
    drawing.width = width;
    drawing.height = height;
    drawing.setAttribute("aria-hidden", "true");
    kitten.append(drawing);

    const draw = artist(drawing);
    let nextAction = 0;
    let action = null;
    let started = 0;
    let nextIdle = 0;
    let frame = 0;
    let lastPaint = 0;

    function play(now) {
      if (blocked() || document.hidden || action || !kitten.getClientRects().length) return;
      action = actions[nextAction];
      nextAction = (nextAction + 1) % actions.length;
      started = now;
      kitten.dataset.action = action.name;
    }

    function tick(now) {
      if (blocked() || document.hidden || !kitten.getClientRects().length) {
        stop();
        return;
      }
      if (now - lastPaint >= 62) {
        lastPaint = now;
        if (action && now - started >= action.duration) {
          action = null;
          delete kitten.dataset.action;
          nextIdle = now + 9500;
        }
        if (!action && now >= nextIdle) play(now);
        draw(now, action?.name, action ? (now - started) / action.duration : 0);
      }
      frame = requestAnimationFrame(tick);
    }

    function stop() {
      cancelAnimationFrame(frame);
      frame = 0;
      action = null;
      delete kitten.dataset.action;
      draw(0, null, 0);
    }

    function start() {
      if (frame || blocked() || document.hidden || !kitten.getClientRects().length) return;
      nextIdle = performance.now() + (placement === "welcome" ? 6000 : 10500);
      frame = requestAnimationFrame(tick);
    }

    kitten.addEventListener("click", () => play(performance.now()));
    const visibility = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) start();
      else stop();
    });
    visibility.observe(kitten);
    document.addEventListener("visibilitychange", () => document.hidden ? stop() : start());
    motion.addEventListener("change", () => blocked() ? stop() : start());
    controllers.push({ start, stop });
    draw(0, null, 0);
    return kitten;
  }

  let welcome;
  let companion;
  function syncCompanion(isWelcome) {
    const slot = document.getElementById("kitten-companion");
    slot.hidden = isWelcome;
    if (!isWelcome && !companion) {
      companion = create("compact");
      slot.append(companion);
    }
  }

  window.MiloCat = {
    welcome: () => (welcome ??= create("welcome")),
    syncCompanion,
    setMotionEnabled(enabled) {
      motionEnabled = enabled;
      for (const controller of controllers) enabled ? controller.start() : controller.stop();
    },
  };
})();
