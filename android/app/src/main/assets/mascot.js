/* Both Code placements share the same illustration and animation. */
(() => {
  "use strict";

  const art = `
<svg viewBox="0 0 160 170" role="img" aria-label="El gato de Milo Code">
  <ellipse cx="80" cy="148" rx="47" ry="4" fill="#d3b38e" opacity=".16"/>
  <g class="cat-breath">
    <path class="cat-tail" d="M105 132 C130 142 146 128 141 110 C139 102 133 98 129 98"
      fill="none" stroke="#9b8267" stroke-width="7" stroke-linecap="round"/>
    <path d="M73 87 C57 98 53 120 56 137 C59 146 111 148 115 137 C119 120 102 94 91 88Z"
      fill="#252329" stroke="#796653" stroke-width="1.4"/>
    <path d="M71 101 C64 117 65 136 72 142 M91 108 C86 123 89 135 96 142"
      fill="none" stroke="#a48b71" stroke-width="1.6" stroke-linecap="round"/>
    <g class="cat-head">
      <path d="M38 28 L61 47 Q80 43 99 46 L123 27 L119 72 Q113 94 82 107 Q50 95 41 75Z"
        fill="#212126" stroke="#ae977d" stroke-width="1.4" stroke-linejoin="round"/>
      <path d="M38 28 L61 47 Q44 53 43 68Z M123 27 L99 46 L117 66Z" fill="#4c423a"/>
      <path d="M42 73 Q49 46 82 47 Q105 44 123 27 Q114 55 90 61 Q62 65 42 73Z" fill="#c4a685"/>
      <path d="M43 74 Q56 88 82 107 Q55 101 45 86Z" fill="#4f4540"/>
      <path d="M117 73 Q111 94 82 107 Q103 91 117 73Z" fill="#8b7058"/>
      <g class="cat-gaze">
        <g class="cat-eyes" fill="#ffe3b7">
          <path d="M53 72 Q66 70 73 82 Q61 81 53 72Z"/>
          <path d="M89 82 Q96 70 109 72 Q101 81 89 82Z"/>
        </g>
      </g>
    </g>
  </g>
</svg>`;

  function create(size) {
    const cat = document.createElement("div");
    cat.className = "bot milo-cat";
    cat.innerHTML = art;
    cat.querySelector("svg").setAttribute("width", size);
    cat.querySelector("svg").setAttribute("height", size);
    return cat;
  }

  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  function lookAt(event) {
    if (reduced.matches) return;
    for (const cat of document.querySelectorAll(".milo-cat")) {
      const rect = cat.getBoundingClientRect();
      const x = Math.max(-4, Math.min(4, (event.clientX - rect.left - rect.width / 2) / 50));
      const y = Math.max(-3, Math.min(3, (event.clientY - rect.top - rect.height / 2) / 65));
      cat.style.setProperty("--cat-x", x + "px");
      cat.style.setProperty("--cat-y", y + "px");
    }
  }
  addEventListener("pointermove", lookAt, { passive: true });
  addEventListener("pointerdown", lookAt, { passive: true });

  addEventListener("DOMContentLoaded", () => {
    const stop = document.getElementById("stop");
    const messages = document.getElementById("messages");
    const code = document.querySelector('[data-section="code"]');
    const composer = document.querySelector(".composer-area");
    let dock;
    function updateDock() {
      const show = code.classList.contains("current") &&
        !stop.classList.contains("hidden") && !messages.classList.contains("empty-state");
      if (show && !dock) {
        dock = document.createElement("div");
        dock.className = "bot-dock show";
        dock.append(create(58));
        composer.prepend(dock);
      } else if (!show && dock) {
        dock.remove();
        dock = null;
      }
    }
    const observer = new MutationObserver(updateDock);
    for (const element of [stop, code, messages]) {
      observer.observe(element, { attributes: true, attributeFilter: ["class"] });
    }
    updateDock();
  });

  window.MiloCat = { create };
})();
