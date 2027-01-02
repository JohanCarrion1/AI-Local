"use strict";
// Versión de llama.cpp incluida. Los archivos se eligen por nombre y se verifican con el SHA-256
// que publica GitHub para cada asset de la versión.
const TAG = "b13735";

const PATTERNS = {
  win32: {
    cpu: /^llama-.*-bin-win-cpu-x64\.zip$/,
    vulkan: /^llama-.*-bin-win-vulkan-x64\.zip$/,
    cuda: /^llama-.*-bin-win-cuda-(\d+(?:\.\d+)*)-x64\.zip$/,
    cudart: /^cudart-llama-bin-win-cuda-(\d+(?:\.\d+)*)-x64\.zip$/,
  },
  linux: {
    cpu: /^llama-.*-bin-ubuntu-x64\.(?:tar\.gz|zip)$/,
    vulkan: /^llama-.*-bin-ubuntu-vulkan-x64\.(?:tar\.gz|zip)$/,
  },
};

function version(name, regex) {
  const m = regex.exec(name);
  return m && m[1] ? m[1].split(".").map(Number) : [0];
}
function newest(list, regex) {
  return list
    .map((a) => ({ a, v: version(a.name, regex) }))
    .sort((x, y) => {
      for (let i = 0; i < Math.max(x.v.length, y.v.length); i++) {
        const d = (y.v[i] || 0) - (x.v[i] || 0);
        if (d) return d;
      }
      return 0;
    })[0]?.a;
}

// Devuelve los assets de un release para una plataforma y variante (cpu, vulkan, cuda).
function pick(assets, platform, variant) {
  const table = PATTERNS[platform];
  if (!table || !table[variant]) return [];
  const main = newest(assets.filter((a) => table[variant].test(a.name)), table[variant]);
  if (!main) return [];
  const result = [main];
  if (variant === "cuda" && table.cudart) {
    const v = version(main.name, table.cuda).join(".");
    const runtime = assets.find((a) => table.cudart.test(a.name) && version(a.name, table.cudart).join(".") === v);
    if (runtime) result.push(runtime);
  }
  return result;
}

const LABELS = { cpu: "CPU", vulkan: "GPU · Vulkan (NVIDIA, AMD, Intel)", cuda: "GPU · CUDA (NVIDIA)" };

module.exports = { TAG, PATTERNS, pick, LABELS };
