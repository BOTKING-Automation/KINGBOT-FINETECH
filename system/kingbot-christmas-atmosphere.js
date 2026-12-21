/* KINGBOT FINETECH — low-cost, accessible snowfall for the public landing hero. */
(() => {
  "use strict";

  const host = document.querySelector(".kb-christmas-atmosphere");
  const canvas = host?.querySelector(".kb-christmas-snow");
  if (!host || !canvas) return;

  const context = canvas.getContext("2d", { alpha: true });
  if (!context) return;

  const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
  let width = 0;
  let height = 0;
  let pixelRatio = 1;
  let flakes = [];
  let animationFrame = 0;
  let lastFrame = 0;
  let isVisible = true;
  let reducedMotion = motionPreference.matches;

  const makeFlake = (randomY = true) => ({
    x: Math.random() * width,
    y: randomY ? Math.random() * height : -8,
    radius: 0.9 + Math.random() * 2.7,
    speed: 0.38 + Math.random() * 0.96,
    drift: 0.12 + Math.random() * 0.5,
    phase: Math.random() * Math.PI * 2,
    alpha: 0.48 + Math.random() * 0.48
  });

  function paintSnow(time = 0, animate = false) {
    context.clearRect(0, 0, width, height);
    const step = animate ? Math.min(2, Math.max(0.5, (time - lastFrame) / 16.67 || 1)) : 0;

    for (const flake of flakes) {
      if (animate) {
        flake.y += flake.speed * step;
        flake.x += Math.sin(time * 0.00042 + flake.phase) * flake.drift * step;

        if (flake.y > height + 8) {
          flake.y = -8;
          flake.x = Math.random() * width;
        }
        if (flake.x < -8) flake.x = width + 8;
        if (flake.x > width + 8) flake.x = -8;
      }

      context.beginPath();
      context.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
      context.fillStyle = "rgba(255,255,255," + flake.alpha + ")";
      context.shadowBlur = flake.radius > 2.4 ? 14 : flake.radius > 1.5 ? 9 : 5;
      context.shadowColor = "rgba(255,255,255,.98)";
      context.fill();
    }

    context.shadowBlur = 0;
  }

  function animate(time) {
    animationFrame = 0;
    if (document.hidden || !isVisible || reducedMotion) return;
    paintSnow(time, true);
    lastFrame = time;
    animationFrame = window.requestAnimationFrame(animate);
  }

  function stop() {
    if (animationFrame) window.cancelAnimationFrame(animationFrame);
    animationFrame = 0;
  }

  function start() {
    if (animationFrame || document.hidden || !isVisible || reducedMotion) return;
    lastFrame = 0;
    animationFrame = window.requestAnimationFrame(animate);
  }

  function resize() {
    const bounds = host.getBoundingClientRect();
    width = Math.max(1, bounds.width);
    height = Math.max(1, bounds.height);
    pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

    const count = Math.min(210, Math.max(70, Math.round((width * height) / 7600)));
    flakes = Array.from({ length: count }, () => makeFlake());
    paintSnow(0, false);
    if (reducedMotion) stop();
    else start();
  }

  function updateMotionPreference(event) {
    reducedMotion = event.matches;
    stop();
    paintSnow(0, false);
    if (!reducedMotion) start();
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop();
    else start();
  });
  window.addEventListener("resize", resize, { passive: true });

  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(resize);
    observer.observe(host);
  }

  if (typeof IntersectionObserver !== "undefined") {
    const observer = new IntersectionObserver((entries) => {
      isVisible = entries.some((entry) => entry.isIntersecting);
      if (isVisible) start();
      else stop();
    }, { threshold: 0 });
    observer.observe(host);
  }

  if (typeof motionPreference.addEventListener === "function") {
    motionPreference.addEventListener("change", updateMotionPreference);
  } else if (typeof motionPreference.addListener === "function") {
    motionPreference.addListener(updateMotionPreference);
  }

  resize();
})();
