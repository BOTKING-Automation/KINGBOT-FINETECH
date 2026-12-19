/* KINGBOT FINETECH — lightweight seasonal landing-page decoration. */
(function () {
  "use strict";

  var body = document.body;
  if (!body || !body.classList.contains("kb-public-landing")) return;
  if (body.querySelector(".kb-christmas-layer")) return;

  var layer = document.createElement("div");
  layer.className = "kb-christmas-layer";
  layer.setAttribute("aria-hidden", "true");

  var reducedMotion = window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (!reducedMotion) {
    var count = window.matchMedia && window.matchMedia("(max-width: 600px)").matches ? 18 : 32;

    for (var index = 0; index < count; index += 1) {
      var flake = document.createElement("span");
      var duration = 17 + Math.random() * 19;

      flake.className = "kb-christmas-snowflake";
      flake.style.setProperty("--kb-x", (Math.random() * 100).toFixed(2) + "%");
      flake.style.setProperty("--kb-size", (2 + Math.random() * 3.5).toFixed(1) + "px");
      flake.style.setProperty("--kb-opacity", (0.34 + Math.random() * 0.48).toFixed(2));
      flake.style.setProperty("--kb-duration", duration.toFixed(1) + "s");
      flake.style.setProperty("--kb-delay", (-Math.random() * duration).toFixed(1) + "s");
      flake.style.setProperty("--kb-drift", (-60 + Math.random() * 120).toFixed(0) + "px");
      layer.appendChild(flake);
    }
  }

  body.insertBefore(layer, body.firstChild);
})();
