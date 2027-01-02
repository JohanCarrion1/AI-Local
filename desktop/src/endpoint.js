"use strict";

// Endpoint de un servidor compatible con OpenAI: solo HTTPS o HTTP en este equipo.
function endpoint(address, suffix) {
  const u = new URL(String(address).trim().replace(/\/+$/, ""));
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  if (u.username || u.password || u.search || u.hash || !(u.protocol === "https:" || (u.protocol === "http:" && loopback)))
    throw new Error("Utiliza localhost o HTTPS, sin credenciales en la URL.");
  let url = u.href.replace(/\/+$/, "");
  for (const tail of ["/chat/completions", "/models"]) if (url.endsWith(tail)) url = url.slice(0, -tail.length);
  return new URL(url + (url.endsWith("/v1") ? "" : "/v1") + suffix);
}

module.exports = { endpoint };
