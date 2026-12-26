/* Mascota de la sección Code: "Bit", un robot original dibujado en SVG.
   Estados: reposo (flota, parpadea, sigue el dedo con la mirada), escribiendo
   (mira al cuadro de texto y teclea), pensando (mientras Auren genera) y contento (al tocarlo). */
(() => {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const bots = new Set();
  let pointer = null,
    pointerAt = 0,
    typingUntil = 0,
    thinking = false,
    lastFrame = 0,
    raf = 0;

  const SVG = `
<svg viewBox="0 0 160 170" xmlns="${NS}" role="img" aria-label="Bit, la mascota de Auren Code">
  <defs>
    <radialGradient id="@glow" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="currentColor" stop-opacity=".55"/>
      <stop offset="1" stop-color="currentColor" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="@shell" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#4a504a"/>
      <stop offset="1" stop-color="#252925"/>
    </linearGradient>
    <linearGradient id="@body" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#3a3f3a"/>
      <stop offset="1" stop-color="#1e211e"/>
    </linearGradient>
  </defs>
  <ellipse class="b-glow" cx="80" cy="88" rx="72" ry="66" fill="url(#@glow)"/>
  <ellipse class="b-shadow" cx="80" cy="160" rx="34" ry="5" fill="#000" opacity=".35"/>
  <g class="b-ring-back" transform="rotate(-16 80 98)">
    <path d="M12 98 A68 18 0 0 1 148 98" fill="none" stroke="currentColor" stroke-opacity=".28" stroke-width="2" stroke-linecap="round" stroke-dasharray="2 6"/>
  </g>
  <g class="b-float">
    <g class="b-arm-l"><circle cx="52" cy="124" r="7" fill="url(#@body)" stroke="#5b625b" stroke-width="1.2"/></g>
    <g class="b-arm-r"><circle cx="108" cy="124" r="7" fill="url(#@body)" stroke="#5b625b" stroke-width="1.2"/></g>
    <rect x="56" y="102" width="48" height="40" rx="16" fill="url(#@body)" stroke="#5b625b" stroke-width="1.2"/>
    <path class="b-chest" d="M72 120 l-6 5 6 5 M88 120 l6 5 -6 5 M83 118 l-6 14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    <g class="b-head">
      <line x1="80" y1="40" x2="80" y2="24" stroke="#6a716a" stroke-width="3" stroke-linecap="round"/>
      <circle class="b-bulb" cx="80" cy="20" r="5.5" fill="currentColor"/>
      <rect x="38" y="62" width="8" height="22" rx="4" fill="#3a3f3a" stroke="#5b625b" stroke-width="1.2"/>
      <rect x="114" y="62" width="8" height="22" rx="4" fill="#3a3f3a" stroke="#5b625b" stroke-width="1.2"/>
      <rect x="42" y="38" width="76" height="68" rx="26" fill="url(#@shell)" stroke="#6a716a" stroke-width="1.4"/>
      <path d="M56 46 Q80 40 104 46" fill="none" stroke="#fff" stroke-opacity=".18" stroke-width="3" stroke-linecap="round"/>
      <rect x="50" y="56" width="60" height="40" rx="18" fill="#080b08"/>
      <g class="b-eyes">
        <g class="b-eye b-eye-l"><ellipse cx="68" cy="76" rx="7.5" ry="9" fill="currentColor"/><ellipse cx="65.5" cy="72" rx="2.2" ry="2.8" fill="#fff" opacity=".8"/></g>
        <g class="b-eye b-eye-r"><ellipse cx="92" cy="76" rx="7.5" ry="9" fill="currentColor"/><ellipse cx="89.5" cy="72" rx="2.2" ry="2.8" fill="#fff" opacity=".8"/></g>
        <path class="b-smile" d="M70 86 Q80 93 90 86" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" opacity="0"/>
      </g>
    </g>
  </g>
  <g class="b-ring-front" transform="rotate(-16 80 98)">
    <path d="M12 98 A68 18 0 0 0 148 98" fill="none" stroke="currentColor" stroke-opacity=".7" stroke-width="2.4" stroke-linecap="round"/>
    <circle class="b-dot" r="5" fill="currentColor"/>
  </g>
</svg>`;

  let uid = 0;
  function create(size = 150) {
    const id = "bot" + ++uid;
    const root = document.createElement("div");
    root.className = "bot";
    root.style.width = size + "px";
    root.innerHTML = SVG.replace(/@/g, id + "-");
    const q = (s) => root.querySelector(s);
    const bot = {
      root,
      t: Math.random() * 10,
      look: { x: 0, y: 0 },
      blinkAt: performance.now() + 1500 + Math.random() * 2500,
      blinkEnd: 0,
      happyUntil: 0,
      glanceAt: 0,
      glance: { x: 0, y: 0 },
      front: q(".b-ring-front"),
      back: q(".b-ring-back"),
      dot: q(".b-dot"),
      float: q(".b-float"),
      shadow: q(".b-shadow"),
      eyes: q(".b-eyes"),
      eyeL: q(".b-eye-l"),
      eyeR: q(".b-eye-r"),
      smile: q(".b-smile"),
      head: q(".b-head"),
      armL: q(".b-arm-l"),
      armR: q(".b-arm-r"),
      bulb: q(".b-bulb"),
      glow: q(".b-glow"),
      ang: Math.random() * 6.28,
    };
    root.addEventListener("pointerdown", () => {
      bot.happyUntil = performance.now() + 1100;
      if (navigator.vibrate) try { navigator.vibrate(12); } catch (e) {}
    });
    bots.add(bot);
    start();
    return root;
  }

  function frame(now) {
    raf = 0;
    const gap = now - lastFrame;
    if (gap < 30) {
      if (bots.size && !document.hidden) raf = requestAnimationFrame(frame);
      return;
    }
    lastFrame = now;
    for (const b of bots) {
      if (!b.root.isConnected) {
        bots.delete(b);
        continue;
      }
      step(b, now);
    }
    if (bots.size && !document.hidden) raf = requestAnimationFrame(frame);
  }
  function start() {
    if (reduced) {
      for (const b of bots) step(b, performance.now());
      return;
    }
    if (!raf && bots.size) raf = requestAnimationFrame(frame);
  }

  function step(b, now) {
    const dt = 0.033;
    b.t += dt;
    const happy = now < b.happyUntil;
    const typing = now < typingUntil;
    const speed = thinking ? 2.6 : 0.7;
    // flotar
    const bob = Math.sin(b.t * (thinking ? 3.2 : 1.6)) * (thinking ? 3 : 5);
    const jump = happy ? -Math.abs(Math.sin((b.happyUntil - now) / 1100 * Math.PI * 3)) * 16 : 0;
    b.float.setAttribute("transform", `translate(0 ${(bob + jump).toFixed(2)})`);
    const sc = 1 - (bob + jump) / 90;
    b.shadow.setAttribute("transform", `translate(80 160) scale(${sc.toFixed(3)} 1) translate(-80 -160)`);
    b.shadow.setAttribute("opacity", (0.3 + (bob + jump) / 60).toFixed(2));
    // anillo orbital
    b.ang += dt * speed * 2.2;
    const x = 80 + 68 * Math.cos(b.ang),
      y = 98 + 18 * Math.sin(b.ang);
    b.dot.setAttribute("cx", x.toFixed(2));
    b.dot.setAttribute("cy", y.toFixed(2));
    const wantFront = Math.sin(b.ang) > 0;
    const host = wantFront ? b.front : b.back;
    if (b.dot.parentNode !== host) host.appendChild(b.dot);
    // mirada
    let tx = 0, ty = 0;
    if (typing) {
      tx = -1.5; ty = 4;
    } else if (thinking) {
      tx = Math.sin(b.t * 2.4) * 4.2; ty = -2.2;
    } else if (pointer && now - pointerAt < 4000) {
      const r = b.root.getBoundingClientRect();
      const dx = pointer.x - (r.left + r.width / 2),
        dy = pointer.y - (r.top + r.height * 0.45);
      const d = Math.hypot(dx, dy) || 1;
      const k = Math.min(1, d / 160);
      tx = (dx / d) * 4.4 * k;
      ty = (dy / d) * 3.2 * k;
    } else {
      if (now > b.glanceAt) {
        b.glanceAt = now + 1500 + Math.random() * 2800;
        b.glance = { x: (Math.random() - 0.5) * 8, y: (Math.random() - 0.5) * 4 };
      }
      tx = b.glance.x; ty = b.glance.y;
    }
    b.look.x += (tx - b.look.x) * 0.14;
    b.look.y += (ty - b.look.y) * 0.14;
    // parpadeo
    let blink = 1;
    if (now > b.blinkAt) {
      b.blinkEnd = now + 140;
      b.blinkAt = now + 2200 + Math.random() * 3800;
    }
    if (now < b.blinkEnd) blink = 0.1;
    const squint = thinking ? 0.72 : 1;
    const ey = happy ? 0.18 : blink * squint;
    for (const e of [b.eyeL, b.eyeR]) {
      const cx = e === b.eyeL ? 68 : 92;
      e.setAttribute(
        "transform",
        `translate(${cx} 76) scale(1 ${ey.toFixed(3)}) translate(${-cx} -76)`,
      );
    }
    b.eyes.setAttribute("transform", `translate(${b.look.x.toFixed(2)} ${b.look.y.toFixed(2)})`);
    b.smile.setAttribute("opacity", happy ? "1" : "0");
    // cabeza se inclina un poco hacia donde mira
    b.head.setAttribute("transform", `rotate(${(b.look.x * 0.5).toFixed(2)} 80 104)`);
    // manos: teclean al escribir o pensar
    const typeAmp = typing || thinking ? 6 : 0;
    const w = b.t * (thinking ? 20 : 15);
    b.armL.setAttribute("transform", `translate(${typeAmp ? 6 : 0} ${(Math.sin(w) * typeAmp * 0.6).toFixed(2)})`);
    b.armR.setAttribute("transform", `translate(${typeAmp ? -6 : 0} ${(Math.sin(w + 2) * typeAmp * 0.6).toFixed(2)})`);
    if (happy) {
      b.armL.setAttribute("transform", `translate(-6 ${(-14 + Math.sin(b.t * 18) * 3).toFixed(1)})`);
      b.armR.setAttribute("transform", `translate(6 ${(-14 + Math.cos(b.t * 18) * 3).toFixed(1)})`);
    }
    // antena y halo
    const pulse = thinking ? 0.55 + 0.45 * Math.sin(b.t * 9) : 0.8 + 0.2 * Math.sin(b.t * 2.2);
    b.bulb.setAttribute("opacity", pulse.toFixed(2));
    b.glow.setAttribute("opacity", (thinking ? 0.9 : 0.55 + 0.15 * Math.sin(b.t * 1.6)).toFixed(2));
  }

  const track = (e) => {
    const p = e.touches ? e.touches[0] : e;
    if (!p) return;
    pointer = { x: p.clientX, y: p.clientY };
    pointerAt = performance.now();
  };
  addEventListener("pointermove", track, { passive: true });
  addEventListener("pointerdown", track, { passive: true });
  addEventListener("touchmove", track, { passive: true });
  document.addEventListener(
    "input",
    (e) => {
      if (e.target && e.target.id === "prompt") typingUntil = performance.now() + 900;
    },
    true,
  );
  document.addEventListener("visibilitychange", start);

  // Mascota pequeña que acompaña mientras Auren genera en la sección Code.
  let dock = null;
  function updateDock() {
    const stop = document.getElementById("stop");
    const busy = !!stop && !stop.classList.contains("hidden");
    thinking = busy;
    const inCode = !!document.querySelector('[data-section="code"].current');
    const msgs = document.getElementById("messages");
    const welcome = msgs && msgs.classList.contains("empty-state");
    const show = busy && inCode && !welcome;
    if (show && !dock) {
      dock = document.createElement("div");
      dock.className = "bot-dock";
      dock.append(create(58));
      const area = document.querySelector(".composer-area");
      if (area) area.prepend(dock);
    }
    if (dock) dock.classList.toggle("show", show);
    if (!show && dock && !busy) {
      dock.remove();
      dock = null;
    }
    start();
  }
  addEventListener("DOMContentLoaded", () => {
    const stop = document.getElementById("stop");
    if (stop)
      new MutationObserver(updateDock).observe(stop, {
        attributes: true,
        attributeFilter: ["class"],
      });
    const msgs = document.getElementById("messages");
    if (msgs)
      new MutationObserver(updateDock).observe(msgs, {
        attributes: true,
        attributeFilter: ["class"],
      });
    updateDock();
  });

  window.AurenBot = { create };
})();
