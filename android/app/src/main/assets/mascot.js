/* Milo is drawn on a pixel grid. All poses share the same colors and joints. */
(() => {
  "use strict";

  let motionEnabled = true;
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
        profile(time, { step: progress * Math.PI * 12 });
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

  // A single canvas moves independently of message scrolling and rerenders.
  const stage = document.getElementById("kitten-companion");
  const kitten = document.createElement("button");
  kitten.type = "button";
  kitten.setAttribute("aria-label", "Jugar con Milo");
  kitten.title = "Toca para jugar o arrastra a Milo";
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.setAttribute("aria-hidden", "true");
  kitten.append(canvas);
  stage.append(kitten);
  const draw = artist(canvas);
  let x = .5, y = .28, maxX = 0, maxY = 0;
  let action, index = 0, frame = 0, last = 0, drag;
  const clamp = v => Math.max(0, Math.min(1, v));
  function place() {
    kitten.style.transform = "translate3d(" + round(x * maxX) + "px," + round(y * maxY) + "px,0)";
  }
  function resize() {
    maxX = Math.max(0, stage.clientWidth - kitten.offsetWidth);
    maxY = Math.max(0, stage.clientHeight - kitten.offsetHeight);
    place();
    sync();
  }
  function play(now, requested) {
    if (!motionEnabled || drag) return;
    const pose = requested || actions[index++ % actions.length];
    let tx = x, ty = y;
    if (pose.name === "walk") tx = x > .5 ? .03 : .97;
    if (pose.name === "jump") {
      ty = y > .55 ? .05 + Math.random() * .3 : .7 + Math.random() * .26;
      tx = x > .5 ? .18 : .82;
    }
    action = {...pose, start:now, x, y, tx, ty};
    kitten.dataset.action = pose.name;
    canvas.style.transform = tx < x || (tx === x && x > .5) ? "scaleX(-1)" : "";
  }
  function tick(now) {
    frame = requestAnimationFrame(tick);
    if (drag || now - last < 33) return;
    last = now;
    if (!action || now >= action.start + action.duration) play(now);
    const t = clamp((now - action.start) / action.duration);
    const jump = action.name === "jump";
    const u = jump ? clamp((t - .17) / .64) : t;
    x = action.x + (action.tx - action.x) * u;
    y = action.y + (action.ty - action.y) * u;
    if (jump) y = clamp(y - Math.min(.24, action.y, action.ty) * 4 * u * (1-u));
    place();
    draw(now, action.name, t);
  }
  function sync() {
    if (motionEnabled && !document.hidden && stage.clientHeight && stage.clientWidth) {
      if (!frame) frame = requestAnimationFrame(tick);
    } else {
      cancelAnimationFrame(frame);
      frame = 0;
      action = drag = null;
      delete kitten.dataset.action;
      draw(0, null, 0);
    }
  }
  kitten.onpointerdown = e => {
    if (!e.isPrimary || e.button) return;
    kitten.setPointerCapture(e.pointerId);
    drag = {x, y, left:e.clientX, top:e.clientY, scale:stage.clientWidth/stage.getBoundingClientRect().width};
  };
  kitten.onpointermove = e => {
    if (!drag || !e.isPrimary) return;
    const dx = e.clientX - drag.left, dy = e.clientY - drag.top;
    if (!drag.moved && Math.hypot(dx,dy) < 5) return;
    drag.moved = true;
    x = clamp(drag.x + dx * drag.scale / Math.max(1,maxX));
    y = clamp(drag.y + dy * drag.scale / Math.max(1,maxY));
    place();
  };
  kitten.onlostpointercapture = () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = action = null;
    if (!moved) play(performance.now(), actions[3]);
  };
  kitten.onclick = e => { if (!e.detail) play(performance.now(), actions[3]); };
  new ResizeObserver(resize).observe(stage);
  document.addEventListener("visibilitychange", sync);
  draw(0, null, 0);
  window.MiloCat = {
    syncCompanion(welcome) {
      kitten.className = "milo-kitten milo-kitten-" + (welcome ? "welcome" : "compact");
      resize();
    },
    setMotionEnabled(enabled) {
      motionEnabled = enabled;
      sync();
    },
  };
})();
