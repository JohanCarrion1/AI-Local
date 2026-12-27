/* The welcome and conversation views share the same kitten artwork. */
(() => {
  "use strict";

  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  function create(placement) {
    const kitten = document.createElement("button");
    kitten.type = "button";
    kitten.className = "milo-kitten milo-kitten-" + placement;
    kitten.setAttribute("aria-label", "Acariciar a Milo");

    const portrait = document.createElement("img");
    portrait.src = "milo-kitten.webp";
    portrait.alt = "";
    portrait.draggable = false;
    const motion = document.createElement("span");
    motion.className = "kitten-motion";
    motion.append(portrait);
    kitten.append(motion);

    let reaction;
    kitten.addEventListener("click", () => {
      if (reducedMotion.matches) return;
      reaction?.cancel();
      reaction = portrait.animate(
        [
          { transform: "none" },
          { transform: "translateY(-5px) rotate(-6deg) scale(1.035)", offset: 0.38 },
          { transform: "translateY(-2px) rotate(2deg)", offset: 0.73 },
          { transform: "none" },
        ],
        { duration: 700, easing: "ease-in-out" },
      );
    });
    reducedMotion.addEventListener("change", () => {
      if (reducedMotion.matches) reaction?.cancel();
    });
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
