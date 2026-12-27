/* Milo's seated pose is shared by the welcome and conversation views. */
(() => {
  "use strict";

  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let nextId = 0;

  function illustration() {
    const prefix = "kitten-" + ++nextId + "-";
    return `
      <svg class="kitten-art" viewBox="-94 -76 1357 1488" aria-hidden="true">
        <defs>
          <image id="@fur" href="milo-kitten.webp" width="1169" height="1346"/>
          <clipPath id="@head">
            <path d="M0 0H829V498L669 589Q531 682 319 638Q165 609 91 548H0Z"/>
          </clipPath>
          <clipPath id="@tail">
            <path d="M864 552H1169V1346H660V1211Q740 1190 772 1099Q850 973 864 552Z"/>
          </clipPath>
          <mask id="@body" maskUnits="userSpaceOnUse" x="0" y="0" width="1169" height="1346">
            <path fill="white" d="M0 0H1169V1346H0Z"/>
            <path fill="black" d="M0 0H829V484L652 562Q502 645 319 600Q163 577 91 526H0Z"/>
            <path fill="black" d="M880 540H1169V1346H743V1245Q850 1203 873 1080Z"/>
          </mask>
          <linearGradient id="@neck" x2="0" y2="1">
            <stop offset=".82" stop-color="white"/>
            <stop offset="1" stop-color="white" stop-opacity="0"/>
          </linearGradient>
          <mask id="@head-blend" maskUnits="userSpaceOnUse" x="0" y="0" width="829" height="645">
            <rect width="829" height="645" fill="url(#@neck)"/>
          </mask>
          <clipPath id="@lid-left">
            <path d="M334 330Q352 292 396 307Q427 317 432 368Q408 391 369 379Q340 370 334 330Z"/>
          </clipPath>
          <clipPath id="@lid-right">
            <path d="M519 375Q540 332 574 343Q607 348 602 393Q590 421 555 417Q529 410 519 375Z"/>
          </clipPath>
        </defs>
        <g class="kitten-tail">
          <use href="#@fur" clip-path="url(#@tail)"/>
        </g>
        <use href="#@fur" mask="url(#@body)"/>
        <g class="kitten-head">
          <g class="kitten-nuzzle">
            <use href="#@fur" clip-path="url(#@head)" mask="url(#@head-blend)"/>
            <g class="kitten-lids">
              <g clip-path="url(#@lid-left)">
                <use href="#@fur" transform="translate(0 75)"/>
                <path d="M338 340Q374 357 428 361" fill="none" stroke="#453128" stroke-width="7" stroke-linecap="round"/>
              </g>
              <g clip-path="url(#@lid-right)">
                <use href="#@fur" transform="translate(0 78)"/>
                <path d="M523 382Q556 395 598 381" fill="none" stroke="#453128" stroke-width="7" stroke-linecap="round"/>
              </g>
            </g>
          </g>
        </g>
      </svg>`.replaceAll("@", prefix);
  }

  // Each frame is a full-body pose. Timing and trajectory are separate so the
  // step sequence can repeat while the kitten crosses its little patch of floor.
  const actions = [
    { name: "walk", frames: [0,1,2,3,0,1,2,3,0,1,2,3], step: 118,
      track: [{ translate: "22% 0" }, { translate: "-34% 0" }], facing: -1 },
    { name: "turn", frames: [8,9,10,11,8], step: 155,
      track: [{ translate: "0 0" }, { translate: "0 0" }], facing: 1 },
    { name: "jump", frames: [4,5,6,7], step: 150,
      track: [{ translate: "-20% 0" }, { translate: "-5% -18%", offset: .46 },
        { translate: "14% 0" }], facing: 1 },
    { name: "play", frames: [12,13,12,13,14,15,15], step: 155,
      track: [{ translate: "-14% 0" }, { translate: "-14% 0", offset: .56 },
        { translate: "10% -9%", offset: .69 }, { translate: "14% 0" }], facing: 1 },
  ];

  const atlas = new Image();
  atlas.src = "milo-poses.webp";

  function create(placement) {
    const kitten = document.createElement("button");
    kitten.type = "button";
    kitten.className = "milo-kitten milo-kitten-" + placement;
    kitten.setAttribute("aria-label", "Jugar con Milo");
    kitten.innerHTML = illustration();

    const character = document.createElement("span");
    character.className = "kitten-poses";
    character.setAttribute("aria-hidden", "true");
    kitten.append(character);
    let nextAction = 0;
    let idleTimer;
    let renderFrame;
    let trajectory;

    function finish() {
      cancelAnimationFrame(renderFrame);
      trajectory?.cancel();
      delete kitten.dataset.action;
      schedule();
    }

    function schedule() {
      clearTimeout(idleTimer);
      if (!reducedMotion.matches)
        idleTimer = setTimeout(() => {
          if (!play()) schedule();
        }, placement === "welcome" ? 7500 : 13500);
    }

    function play() {
      if (reducedMotion.matches || document.hidden || !kitten.getClientRects().length ||
          !atlas.naturalWidth || kitten.dataset.action) return false;
      clearTimeout(idleTimer);
      const action = actions[nextAction];
      nextAction = (nextAction + 1) % actions.length;
      kitten.dataset.action = action.name;
      character.style.scale = action.facing + " 1";
      const duration = action.frames.length * action.step;
      const start = performance.now();
      trajectory = character.animate(action.track, {
        duration, easing: action.name === "walk" ? "linear" : "ease-in-out", fill: "both",
      });
      function frame(now) {
        const index = Math.min(action.frames.length - 1, Math.floor(Math.max(0, now - start) / action.step));
        const pose = action.frames[index];
        character.style.backgroundPosition = (pose % 4) * 100 / 3 + "% " + Math.floor(pose / 4) * 100 / 3 + "%";
        if (now - start >= duration || !kitten.getClientRects().length) {
          finish();
        } else {
          renderFrame = requestAnimationFrame(frame);
        }
      }
      frame(start);
      return true;
    }

    kitten.addEventListener("click", play);
    reducedMotion.addEventListener("change", finish);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) finish();
    });
    schedule();
    return kitten;
  }

  let welcome;
  let companion;
  function syncCompanion(isWelcome, isAnswering) {
    const slot = document.getElementById("kitten-companion");
    slot.hidden = isWelcome;
    if (!isWelcome && !companion) {
      companion = create("compact");
      slot.append(companion);
    }
    companion?.classList.toggle("responding", isAnswering);
  }

  window.MiloCat = {
    welcome: () => (welcome ??= create("welcome")),
    syncCompanion,
  };
})();
