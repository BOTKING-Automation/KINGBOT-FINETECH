/* KINGBOT FINETECH — low-cost, accessible snowfall for the public landing hero. */
(() => {
  "use strict";

  const host = document.querySelector(".kb-christmas-atmosphere");
  const canvas = host?.querySelector(".kb-christmas-snow");
  const energyCanvas = host?.querySelector(".kb-christmas-energy");
  if (!host || !canvas) return;

  const context = canvas.getContext("2d", { alpha: true });
  const energyContext = energyCanvas?.getContext("2d", { alpha: true }) || null;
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
  const frameInterval = 1000 / 24;

  const makeFlake = (randomY = true) => ({
    x: Math.random() * width,
    y: randomY ? Math.random() * height : -8,
    radius: 0.85 + Math.random() * 2.15,
    speed: 0.32 + Math.random() * 0.78,
    drift: 0.12 + Math.random() * 0.5,
    phase: Math.random() * Math.PI * 2,
    alpha: 0.62 + Math.random() * 0.36
  });

  function paintSnow(time = 0, animate = false) {
    context.clearRect(0, 0, width, height);
    const step = animate ? Math.min(2.5, Math.max(0.5, (time - lastFrame) / 16.67 || 1)) : 0;

    const small = [];
    const medium = [];
    const large = [];

    for (const flake of flakes) {
      if (animate) {
        flake.y += flake.speed * step;
        flake.x += Math.sin(time * 0.00035 + flake.phase) * flake.drift * step;
        if (flake.y > height + 8) {
          flake.y = -8;
          flake.x = Math.random() * width;
        }
        if (flake.x < -8) flake.x = width + 8;
        if (flake.x > width + 8) flake.x = -8;
      }

      const dot = { x: flake.x, y: flake.y, r: flake.radius };
      if (flake.radius < 1.65) small.push(dot);
      else if (flake.radius < 2.65) medium.push(dot);
      else large.push(dot);
    }

    const drawGroup = (group, alpha) => {
      if (!group.length) return;
      context.beginPath();
      for (const dot of group) {
        context.moveTo(dot.x + dot.r, dot.y);
        context.arc(dot.x, dot.y, dot.r, 0, Math.PI * 2);
      }
      context.globalAlpha = alpha;
      context.fillStyle = "#ffffff";
      context.fill();
    };

    drawGroup(small, 0.74);
    drawGroup(medium, 0.88);
    drawGroup(large, 1);
    context.globalAlpha = 1;
  }

  function paintEnergy(time = 2400) {
    if (!energyContext || !energyCanvas) return;

    const ctx = energyContext;
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const streams = [
      { color: "#42ddf4", core: "rgba(222,251,255,.86)", base: 0.25, amplitude: 0.095, phase: 0.4, speed: 0.00013, width: 2.0 },
      { color: "#9477ff", core: "rgba(229,222,255,.82)", base: 0.53, amplitude: 0.085, phase: 2.1, speed: 0.000105, width: 1.8 },
      { color: "#41d9b1", core: "rgba(220,255,245,.78)", base: 0.78, amplitude: 0.065, phase: 4.0, speed: 0.000115, width: 1.7 }
    ];

    function pointOnCurve(t, p0, p1, p2, p3) {
      const u = 1 - t;
      const uu = u * u;
      const tt = t * t;
      return {
        x: uu * u * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + tt * t * p3.x,
        y: uu * u * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + tt * t * p3.y
      };
    }

    for (let index = 0; index < streams.length; index += 1) {
      const stream = streams[index];
      const wave = Math.sin(time * 0.00018 + stream.phase) * height * 0.014;
      const p0 = { x: -width * 0.06, y: height * stream.base + wave };
      const p1 = { x: width * 0.25, y: height * (stream.base - stream.amplitude) - wave * 0.4 };
      const p2 = { x: width * 0.7, y: height * (stream.base + stream.amplitude) + wave * 0.45 };
      const p3 = { x: width * 1.06, y: height * stream.base - wave * 0.2 };

      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);

      const gradient = ctx.createLinearGradient(0, 0, width, height * 0.1);
      gradient.addColorStop(0, "rgba(255,255,255,0)");
      gradient.addColorStop(0.28, stream.color);
      gradient.addColorStop(0.58, stream.core);
      gradient.addColorStop(0.82, stream.color);
      gradient.addColorStop(1, "rgba(255,255,255,0)");

      const shimmer = 0.62 + 0.2 * Math.sin(time * 0.0008 + stream.phase);
      ctx.globalAlpha = shimmer;
      ctx.strokeStyle = gradient;
      ctx.lineWidth = stream.width * 5.5;
      ctx.stroke();

      ctx.globalAlpha = Math.min(1, shimmer + 0.16);
      ctx.strokeStyle = stream.core;
      ctx.lineWidth = 1.15;
      ctx.stroke();

      for (let pulse = 0; pulse < 2; pulse += 1) {
        const travel = (time * stream.speed + stream.phase * 0.12 + pulse * 0.5) % 1;
        const point = pointOnCurve(travel, p0, p1, p2, p3);

        ctx.globalAlpha = 0.24;
        ctx.beginPath();
        ctx.arc(point.x, point.y, 10, 0, Math.PI * 2);
        ctx.fillStyle = stream.color;
        ctx.fill();

        ctx.globalAlpha = 0.96;
        ctx.beginPath();
        ctx.arc(point.x, point.y, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
      }
    }

    ctx.globalAlpha = 1;
    ctx.restore();
  }

  function animate(time) {
    animationFrame = 0;
    if (document.hidden || !isVisible || reducedMotion) return;
    if (lastFrame && time - lastFrame < frameInterval) {
      animationFrame = window.requestAnimationFrame(animate);
      return;
    }
    paintEnergy(time);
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
    const pixelCap = window.innerWidth <= 720 ? 0.85 : 1;
    pixelRatio = Math.min(window.devicePixelRatio || 1, pixelCap);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    if (energyCanvas && energyContext) {
      energyCanvas.width = Math.round(width * pixelRatio);
      energyCanvas.height = Math.round(height * pixelRatio);
      energyContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    }

    const count = Math.min(105, Math.max(36, Math.round((width * height) / 14500)));
    flakes = Array.from({ length: count }, () => makeFlake());
    paintEnergy(2400);
    paintSnow(0, false);
    if (reducedMotion) stop();
    else start();
  }

  function updateMotionPreference(event) {
    reducedMotion = event.matches;
    stop();
    paintEnergy(2400);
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
